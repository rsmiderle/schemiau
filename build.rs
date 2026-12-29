// Embute o ícone de gatinho e os dados de versão no Schemiau.exe.
fn main() {
    println!("cargo:rerun-if-changed=assets/gatinho.ico");
    #[cfg(windows)]
    {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("assets/gatinho.ico")
            .set("ProductName", "Schemiau")
            .set("FileDescription", "Schemiau - visualizador de XML Schema");
        if let Err(e) = res.compile() {
            println!("cargo:warning=ícone não embutido: {e}");
        }
    }
}
