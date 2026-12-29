//! Schemiau — aplicativo desktop (sem servidor HTTP).
//!
//! Abre uma janela com o WebView2 do Windows. A interface (static/) fica embutida no
//! executável e conversa com este código por um protocolo interno da janela (`app://`),
//! que trata os projetos e arquivos gravados em `projetos\` ao lado do executável.
#![windows_subsystem = "windows"]

use std::borrow::Cow;
use std::fs;
use std::io::{self, Cursor, Read};
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::WindowBuilder;
use wry::http::{header::CONTENT_TYPE, Method, Request, Response, StatusCode};
use wry::{WebContext, WebViewBuilder};

const INDEX_HTML: &str = include_str!("../static/index.html");
const APP_JS: &str = include_str!("../static/app.js");
const XSD_JS: &str = include_str!("../static/xsd.js");
const VALIDATE_JS: &str = include_str!("../static/validate.js");
const DIFF_JS: &str = include_str!("../static/diff.js");
const CODE_JS: &str = include_str!("../static/code.js");
const STYLE_CSS: &str = include_str!("../static/style.css");
const CAT_PNG: &[u8] = include_bytes!("../assets/gatinho256.png");
const CAT_RGBA_64: &[u8] = include_bytes!("../assets/gatinho64.rgba");

const SCHEMA_EXT: [&str; 3] = [".xsd", ".xml", ".wsdl"];
const MAX_UPLOAD: usize = 200 * 1024 * 1024;

type Resp = Response<Cow<'static, [u8]>>;

struct ApiError(StatusCode, String);
type ApiResult<T> = Result<T, ApiError>;

fn err<T>(status: StatusCode, msg: impl Into<String>) -> ApiResult<T> {
    Err(ApiError(status, msg.into()))
}
impl From<io::Error> for ApiError {
    fn from(e: io::Error) -> Self {
        ApiError(StatusCode::INTERNAL_SERVER_ERROR, format!("Erro de arquivo: {e}"))
    }
}

// ---------------------------------------------------------------- caminhos

fn data_dir() -> PathBuf {
    if let Ok(d) = std::env::var("SCHEMIAU_DATA") {
        return PathBuf::from(d);
    }
    let exe = std::env::current_exe().unwrap_or_default();
    let base = exe.parent().map(Path::to_path_buf).unwrap_or_default();
    let d = base.join("projetos");
    // se a pasta do executável não for gravável, usa o perfil do usuário
    if fs::create_dir_all(&d).is_ok() && fs::metadata(&d).map(|m| !m.permissions().readonly()).unwrap_or(false) {
        let probe = d.join(".w");
        if fs::write(&probe, b"").is_ok() {
            let _ = fs::remove_file(probe);
            return d;
        }
    }
    local_app_dir().join("projetos")
}

/// Pasta de dados no perfil do usuário. Até a versão 2.5 o app se chamava XSD Viewer:
/// na primeira execução a pasta antiga é renomeada, para manter preferências e projetos.
fn local_app_dir() -> PathBuf {
    static DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    DIR.get_or_init(|| {
        let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
        let (new, old) = (base.join("Schemiau"), base.join("XsdViewer"));
        // se a pasta antiga estiver em uso (versão antiga aberta), continua nela desta vez
        if !new.exists() && old.is_dir() && fs::rename(&old, &new).is_err() {
            return old;
        }
        new
    })
    .clone()
}

fn valid_name(name: &str) -> bool {
    let n = name.chars().count();
    n > 0
        && n <= 80
        && !name.starts_with('.')
        && !name.ends_with('.')
        && !name.ends_with(' ')
        && !name.chars().any(|c| c.is_control() || "\\/:*?\"<>|".contains(c))
}

fn project_dir(root: &Path, name: &str, must_exist: bool) -> ApiResult<PathBuf> {
    let name = name.trim();
    if !valid_name(name) {
        return err(StatusCode::BAD_REQUEST, "Nome de projeto inválido");
    }
    let d = root.join(name);
    if must_exist && !d.is_dir() {
        return err(StatusCode::NOT_FOUND, "Projeto não encontrado");
    }
    Ok(d)
}

/// Junta um caminho relativo ("a/b.xsd") à pasta, recusando ".." e afins.
fn safe_join(root: &Path, rel: &str) -> ApiResult<PathBuf> {
    let rel = rel.replace('\\', "/");
    let rel = rel.trim_start_matches('/');
    let mut p = root.to_path_buf();
    if rel.is_empty() {
        return err(StatusCode::BAD_REQUEST, "Caminho inválido");
    }
    for seg in rel.split('/') {
        if seg.is_empty()
            || seg == "."
            || seg == ".."
            || seg.chars().any(|c| c.is_control() || "\\/:*?\"<>|".contains(c))
        {
            return err(StatusCode::BAD_REQUEST, "Caminho inválido");
        }
        p.push(seg);
    }
    Ok(p)
}

fn is_schema(name: &str) -> bool {
    let l = name.to_lowercase();
    SCHEMA_EXT.iter().any(|e| l.ends_with(e))
}

const MAX_LIST_FILES: usize = 5000;
const MAX_LIST_DEPTH: usize = 10;
/// Arquivo dentro da pasta do projeto que o vincula a uma pasta externa.
const LINK_FILE: &str = ".schemiau-pasta.json";
/// Nome do mesmo arquivo até a versão 2.5; continua sendo lido.
const OLD_LINK_FILE: &str = ".xsdviewer-pasta.json";

fn list_files(d: &Path) -> Vec<Value> {
    fn walk(base: &Path, cur: &Path, depth: usize, out: &mut Vec<(String, u64, u64)>) {
        if depth > MAX_LIST_DEPTH || out.len() >= MAX_LIST_FILES {
            return;
        }
        let Ok(rd) = fs::read_dir(cur) else { return };
        for e in rd.flatten() {
            let Ok(ft) = e.file_type() else { continue };
            let p = e.path();
            if ft.is_dir() {
                walk(base, &p, depth + 1, out); // file_type não segue links: sem laços
            } else if is_schema(&e.file_name().to_string_lossy()) {
                let rel = p.strip_prefix(base).unwrap_or(&p).to_string_lossy().replace('\\', "/");
                let md = e.metadata().ok();
                let size = md.as_ref().map(|m| m.len()).unwrap_or(0);
                let mtime = md
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                out.push((rel, size, mtime));
                if out.len() >= MAX_LIST_FILES {
                    return;
                }
            }
        }
    }
    let mut v = Vec::new();
    walk(d, d, 0, &mut v);
    v.sort_by_key(|(p, _, _)| p.to_lowercase());
    v.into_iter().map(|(path, size, mtime)| json!({ "path": path, "size": size, "mtime": mtime })).collect()
}

/// Pasta externa vinculada ao projeto, se houver.
fn linked_source(project: &Path) -> Option<PathBuf> {
    let txt = fs::read_to_string(project.join(LINK_FILE)).or_else(|_| fs::read_to_string(project.join(OLD_LINK_FILE))).ok()?;
    let v: Value = serde_json::from_str(&txt).ok()?;
    v["source"].as_str().filter(|s| !s.is_empty()).map(PathBuf::from)
}

/// Pasta de onde os arquivos do projeto são lidos (a vinculada ou a própria).
fn files_root(project: &Path) -> PathBuf {
    linked_source(project).unwrap_or_else(|| project.to_path_buf())
}

fn set_link(project: &Path, source: &str) -> ApiResult<String> {
    let src = PathBuf::from(source.trim());
    if !src.is_absolute() || !src.is_dir() {
        return err(StatusCode::BAD_REQUEST, "Pasta não encontrada");
    }
    let src = src.canonicalize().unwrap_or(src);
    let s = src.to_string_lossy().trim_start_matches(r"\\?\").to_string();
    fs::write(project.join(LINK_FILE), json!({ "source": s }).to_string())?;
    let _ = fs::remove_file(project.join(OLD_LINK_FILE));
    Ok(s)
}

fn project_info(root: &Path, name: &str) -> Value {
    let d = root.join(name);
    match linked_source(&d) {
        Some(src) => json!({
            "name": name,
            "source": src.to_string_lossy(),
            "missing": !src.is_dir(),
            "files": if src.is_dir() { list_files(&src) } else { vec![] },
        }),
        None => json!({ "name": name, "source": null, "files": list_files(&d) }),
    }
}

fn list_projects(root: &Path) -> Value {
    let _ = fs::create_dir_all(root);
    let mut names: Vec<String> = fs::read_dir(root)
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.path().is_dir())
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| valid_name(n))
                .collect()
        })
        .unwrap_or_default();
    names.sort_by_key(|n| n.to_lowercase());
    Value::Array(names.iter().map(|n| project_info(root, n)).collect())
}

fn save_upload(d: &Path, rel: &str, data: &[u8]) -> ApiResult<Vec<String>> {
    if rel.to_lowercase().ends_with(".zip") {
        let mut zip = zip::ZipArchive::new(Cursor::new(data))
            .map_err(|_| ApiError(StatusCode::BAD_REQUEST, "Arquivo .zip inválido".into()))?;
        let mut names: Vec<(usize, Vec<String>)> = Vec::new();
        for i in 0..zip.len() {
            let f = zip.by_index(i).map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))?;
            let fname = f.name().map(|n| n.into_owned()).unwrap_or_default();
            if f.is_dir() || !is_schema(&fname) {
                continue;
            }
            if let Some(p) = f.enclosed_name() {
                let parts = p.to_string_lossy().replace('\\', "/").split('/').map(String::from).collect();
                names.push((i, parts));
            }
        }
        // remove pasta raiz comum
        let strip = if !names.is_empty()
            && names.iter().all(|(_, p)| p.len() > 1 && p[0] == names[0].1[0])
        {
            1
        } else {
            0
        };
        let mut saved = Vec::new();
        for (i, parts) in names {
            let target_rel = parts[strip..].join("/");
            let Ok(target) = safe_join(d, &target_rel) else { continue };
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut f = zip.by_index(i).map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))?;
            let mut buf = Vec::new();
            f.read_to_end(&mut buf)?;
            fs::write(&target, buf)?;
            saved.push(target_rel);
        }
        if saved.is_empty() {
            return err(StatusCode::BAD_REQUEST, "Nenhum .xsd encontrado no .zip");
        }
        return Ok(saved);
    }
    if !is_schema(rel) {
        return err(StatusCode::BAD_REQUEST, "Envie arquivos .xsd (ou .zip com .xsd)");
    }
    let target = safe_join(d, rel)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&target, data)?;
    Ok(vec![rel.to_string()])
}

fn prune_empty_dirs(root: &Path, start: &Path) {
    let mut cur = start.parent();
    while let Some(c) = cur {
        if c == root || !c.starts_with(root) || fs::remove_dir(c).is_err() {
            break;
        }
        cur = c.parent();
    }
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = |c: u8| (c as char).to_digit(16);
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn body_json(body: &[u8]) -> ApiResult<Value> {
    if body.is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_slice(body).map_err(|e| ApiError(StatusCode::BAD_REQUEST, format!("Requisição inválida: {e}")))
}

// ---------------------------------------------------------------- API

enum Out {
    Json(StatusCode, Value),
    Bytes(Vec<u8>),
}

fn api(root: &Path, method: &Method, segs: &[String], body: &[u8]) -> ApiResult<Out> {
    let ok = |v: Value| Ok(Out::Json(StatusCode::OK, v));
    if segs.first().map(String::as_str) != Some("projects") {
        return err(StatusCode::NOT_FOUND, "Rota inválida");
    }
    if segs.len() == 1 {
        return match *method {
            Method::GET => ok(list_projects(root)),
            Method::POST => {
                let b = body_json(body)?;
                let name = b["name"].as_str().unwrap_or("").trim().to_string();
                let source = b["source"].as_str().unwrap_or("").trim().to_string();
                let d = project_dir(root, &name, false)?;
                if d.exists() {
                    return err(StatusCode::CONFLICT, "Já existe um projeto com esse nome");
                }
                if !source.is_empty() && !Path::new(&source).is_dir() {
                    return err(StatusCode::BAD_REQUEST, "Pasta não encontrada");
                }
                fs::create_dir_all(&d)?;
                if !source.is_empty() {
                    if let Err(e) = set_link(&d, &source) {
                        let _ = fs::remove_dir_all(&d);
                        return Err(e);
                    }
                }
                Ok(Out::Json(StatusCode::CREATED, json!({ "name": name })))
            }
            _ => err(StatusCode::METHOD_NOT_ALLOWED, "Método não suportado"),
        };
    }
    let d = project_dir(root, &segs[1], true)?;
    if segs.len() == 2 {
        return match *method {
            Method::GET => ok(project_info(root, &segs[1])),
            Method::DELETE => {
                // projeto vinculado: apaga só o vínculo, nunca a pasta externa
                fs::remove_dir_all(&d)?;
                ok(json!({ "ok": true }))
            }
            Method::PATCH => {
                let b = body_json(body)?;
                if let Some(src) = b["source"].as_str() {
                    if linked_source(&d).is_none() {
                        return err(StatusCode::BAD_REQUEST, "Este projeto não é vinculado a uma pasta");
                    }
                    let s = set_link(&d, src)?;
                    return ok(json!({ "name": segs[1], "source": s }));
                }
                let name = b["name"].as_str().unwrap_or("").trim().to_string();
                let nd = project_dir(root, &name, false)?;
                if nd.exists() {
                    return err(StatusCode::CONFLICT, "Já existe um projeto com esse nome");
                }
                fs::rename(&d, &nd)?;
                ok(json!({ "name": name }))
            }
            _ => err(StatusCode::METHOD_NOT_ALLOWED, "Método não suportado"),
        };
    }
    if segs[2] != "files" {
        return err(StatusCode::NOT_FOUND, "Rota inválida");
    }
    let rel = segs[3..].join("/");
    let linked = linked_source(&d).is_some();
    if linked && *method != Method::GET {
        return err(
            StatusCode::FORBIDDEN,
            "Projeto vinculado a uma pasta: altere os arquivos direto na pasta",
        );
    }
    let d = files_root(&d);
    match *method {
        Method::PUT => {
            if body.len() > MAX_UPLOAD {
                return err(StatusCode::PAYLOAD_TOO_LARGE, "Arquivo muito grande");
            }
            ok(json!({ "saved": save_upload(&d, &rel, body)? }))
        }
        Method::GET => {
            let p = safe_join(&d, &rel)?;
            if !p.is_file() {
                return err(StatusCode::NOT_FOUND, "Arquivo não encontrado");
            }
            Ok(Out::Bytes(fs::read(p)?))
        }
        Method::DELETE => {
            let p = safe_join(&d, &rel)?;
            if !p.is_file() {
                return err(StatusCode::NOT_FOUND, "Arquivo não encontrado");
            }
            fs::remove_file(&p)?;
            prune_empty_dirs(&d, &p);
            ok(json!({ "ok": true }))
        }
        _ => err(StatusCode::METHOD_NOT_ALLOWED, "Método não suportado"),
    }
}

fn respond(status: StatusCode, ctype: &str, body: Vec<u8>) -> Resp {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, ctype)
        .header("Cache-Control", "no-store")
        .body(Cow::Owned(body))
        .unwrap()
}

fn handle(root: &Path, req: &Request<Vec<u8>>) -> Resp {
    let path = req.uri().path().to_string();
    if let Some(rest) = path.strip_prefix("/api/") {
        let segs: Vec<String> = rest.split('/').filter(|s| !s.is_empty()).map(percent_decode).collect();
        return match api(root, req.method(), &segs, req.body()) {
            Ok(Out::Json(st, v)) => respond(st, "application/json; charset=utf-8", v.to_string().into_bytes()),
            Ok(Out::Bytes(b)) => respond(StatusCode::OK, "application/octet-stream", b),
            Err(ApiError(st, msg)) => {
                respond(st, "application/json; charset=utf-8", json!({ "error": msg }).to_string().into_bytes())
            }
        };
    }
    if path == "/" || path == "/index.html" {
        let html = INDEX_HTML.replace("{{VERSION}}", env!("CARGO_PKG_VERSION"));
        return respond(StatusCode::OK, "text/html; charset=utf-8", html.into_bytes());
    }
    let (body, ctype) = match path.as_str() {
        "/app.js" => (APP_JS, "text/javascript; charset=utf-8"),
        "/xsd.js" => (XSD_JS, "text/javascript; charset=utf-8"),
        "/validate.js" => (VALIDATE_JS, "text/javascript; charset=utf-8"),
        "/code.js" => (CODE_JS, "text/javascript; charset=utf-8"),
        "/diff.js" => (DIFF_JS, "text/javascript; charset=utf-8"),
        "/style.css" => (STYLE_CSS, "text/css; charset=utf-8"),
        "/gatinho.png" => return respond(StatusCode::OK, "image/png", CAT_PNG.to_vec()),
        _ => return respond(StatusCode::NOT_FOUND, "text/plain", b"not found".to_vec()),
    };
    respond(StatusCode::OK, ctype, body.as_bytes().to_vec())
}

// ---------------------------------------------------------------- janela

fn main() -> wry::Result<()> {
    let root = data_dir();
    let _ = fs::create_dir_all(&root);

    let event_loop = EventLoopBuilder::new().build();
    let window = WindowBuilder::new()
        .with_title("Schemiau")
        .with_inner_size(LogicalSize::new(1400.0, 860.0))
        .with_maximized(true)
        .with_window_icon(tao::window::Icon::from_rgba(CAT_RGBA_64.to_vec(), 64, 64).ok())
        .build(&event_loop)
        .expect("falha ao criar a janela");

    // dados do WebView2 (localStorage etc.) fora da pasta do executável
    let debug_port = std::env::var("SCHEMIAU_DEBUG_PORT").ok().filter(|p| p.parse::<u16>().is_ok());
    // em depuração usa outra pasta de dados: se houver outra janela do app aberta,
    // o WebView2 compartilharia o processo dela e ignoraria a porta de depuração
    let mut ctx = WebContext::new(Some(local_app_dir().join(if debug_port.is_some() { "WebView2-debug" } else { "WebView2" })));
    let proto_root = root.clone();
    // manutenção: SCHEMIAU_DEBUG_PORT=9333 habilita DevTools e depuração remota
    #[allow(unused_mut)]
    let mut builder = WebViewBuilder::new_with_web_context(&mut ctx)
        .with_asynchronous_custom_protocol("app".into(), move |_id, req, responder| {
            if req.uri().path() == "/api/pick-folder" {
                // diálogo nativo em outra thread, para não travar a janela
                std::thread::spawn(move || {
                    let picked = rfd::FileDialog::new()
                        .set_title("Escolha a pasta com os XSD")
                        .pick_folder()
                        .map(|p| p.to_string_lossy().into_owned());
                    let body = json!({ "path": picked }).to_string().into_bytes();
                    responder.respond(respond(StatusCode::OK, "application/json; charset=utf-8", body));
                });
                return;
            }
            responder.respond(handle(&proto_root, &req));
        })
        // no Windows o WebView2 expõe o protocolo "app" como http://app.localhost (sem rede)
        .with_url(if cfg!(windows) { "http://app.localhost/" } else { "app://localhost/" })
        .with_devtools(cfg!(debug_assertions) || debug_port.is_some());
    #[cfg(windows)]
    if let Some(port) = &debug_port {
        use wry::WebViewBuilderExtWindows;
        builder = builder.with_additional_browser_args(format!(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={port}"
        ));
    }
    let _webview = builder.build(&window)?;

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        if let Event::WindowEvent { event: WindowEvent::CloseRequested, .. } = event {
            *control_flow = ControlFlow::Exit;
        }
    });
}
