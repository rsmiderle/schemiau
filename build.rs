// Embute o ícone de gatinho e os dados de versão no XsdViewer.exe.
fn main() {
    println!("cargo:rerun-if-changed=assets/gatinho.ico");
    #[cfg(windows)]
    {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("assets/gatinho.ico")
            .set("ProductName", "XSD Viewer")
            .set("FileDescription", "XSD Viewer - visualizador de XML Schema");
        if let Err(e) = res.compile() {
            println!("cargo:warning=ícone não embutido: {e}");
        }
    }
}
