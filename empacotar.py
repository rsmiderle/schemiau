"""Monta o zip de distribuição: python empacotar.py <pasta do projeto> <saida.zip>
O Schemiau.exe compilado precisa estar na pasta do projeto."""
import os, sys, zipfile
src, out = sys.argv[1], sys.argv[2]
top = ["Schemiau.exe", "README.md", "LICENSE"]
fonte = ["Cargo.toml", "Cargo.lock", "build.rs", "empacotar.py", "README.md", "LICENSE", "src/main.rs",
         "assets/gerar_icone.py", "assets/gatinho.ico", "assets/gatinho64.rgba", "assets/gatinho256.png"]
fonte += ["static/" + f for f in sorted(os.listdir(os.path.join(src, "static")))]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for f in top:
        z.write(os.path.join(src, f), "schemiau/" + f)
    for f in fonte:
        z.write(os.path.join(src, f), "schemiau/fonte/" + f)
    z.writestr("schemiau/projetos/", "")
print(out, os.path.getsize(out), "bytes")
for i in zipfile.ZipFile(out).infolist():
    print(" ", i.filename, i.file_size)
