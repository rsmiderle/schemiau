# Schemiau 🐱

Visualizador local de XML Schema (XSD), em **Rust**. É um único executável com janela própria:
não usa servidor HTTP, não abre porta de rede e não precisa de Python nem de instalação.

## Baixar

Baixe o [schemiau.zip](https://github.com/rsmiderle/schemiau/releases/latest/download/schemiau.zip) ou só o [Schemiau.exe](https://github.com/rsmiderle/schemiau/releases/latest/download/Schemiau.exe) da [versão mais recente](https://github.com/rsmiderle/schemiau/releases/latest).

## Telas

Os exemplos usam os schemas públicos do padrão TISS, da ANS.

### Diagrama

O schema como um mapa de cards. Bordas tracejadas são elementos opcionais, cards empilhados se repetem, e a caixa agrupa os filhos de um tipo nomeado.

![Diagrama da guia SP-SADT, com os tipos agrupados em caixas e o painel de detalhes à direita](https://raw.githubusercontent.com/rsmiderle/schemiau/main/docs/diagrama.png)

### Comparação no diagrama

Compara duas versões do schema na própria estrutura: **verde** é novo, **laranja** é alterado e o ponto laranja indica que algo dentro do elemento mudou. À direita, o que mudou: aqui, 144 valores incluídos em `dm_tipoGlosa`.

![Diagrama comparando a TISS 4.02 com a 4.03: tipoGlosa alterado, centroConsumo e observacao novos, e os demais elementos sem marcação](https://raw.githubusercontent.com/rsmiderle/schemiau/main/docs/comparacao-diagrama.png)

Com **Só diferenças**, ficam apenas os elementos que mudaram e o caminho até eles:

![O mesmo trecho do diagrama mostrando só os elementos novos e alterados e os que levam até eles](https://raw.githubusercontent.com/rsmiderle/schemiau/main/docs/comparacao-diagrama-so-diferencas.png)

### Comparação na árvore e no código

![Árvore da comparação com elementos novos em verde e alterados em laranja](https://raw.githubusercontent.com/rsmiderle/schemiau/main/docs/comparacao-arvore.png)

![Código do arquivo novo com as linhas antigas encaixadas e o trecho alterado destacado](https://raw.githubusercontent.com/rsmiderle/schemiau/main/docs/comparacao-codigo.png)

### Árvore e busca

![Árvore com tipo, cardinalidade, obrigatoriedade e relação, posicionada num resultado da busca](https://raw.githubusercontent.com/rsmiderle/schemiau/main/docs/arvore.png)

### Validação de XML

![Lista de erros de um XML com linha, coluna e caminho, e o trecho do XML com a linha destacada](https://raw.githubusercontent.com/rsmiderle/schemiau/main/docs/validar.png)

## Executar

Dê dois cliques em `Schemiau.exe`. Se quiser, crie um atalho na área de trabalho
(botão direito, "Enviar para" e "Área de trabalho").

Requisito: Windows 10 ou 11 com o **WebView2**, que já vem no Windows 11 e na maioria dos Windows 10 atualizados.

### Aviso "O Windows protegeu o computador" (SmartScreen)

O executável não tem assinatura digital. Por isso o Windows mostra esse aviso na primeira vez quando o arquivo veio da internet ou de um anexo. Para evitar:

- **Antes de descompactar:** clique com o botão direito no `schemiau.zip`, vá em **Propriedades**, marque **Desbloquear** e clique em OK.
  Se preferir o PowerShell, rode `Unblock-File .\schemiau.zip`. O `.exe` extraído abre direto.
- **Se o aviso já apareceu:** clique em **Mais informações** e depois em **Executar assim mesmo**. O Windows só pergunta uma vez.

### Atualizar do XSD Viewer

Até a versão 2.5, o Schemiau se chamava XSD Viewer. Para atualizar, feche o app, coloque o `Schemiau.exe` na mesma pasta do `XsdViewer.exe` (ao lado de `projetos`) e apague o executável antigo. Os projetos e as preferências são mantidos.

## Projetos

Ao criar um projeto (botão **+**), escolha um destes dois tipos:

- **Enviar arquivos para o projeto:** o app guarda uma cópia dos XSD em `projetos\<nome>\`, ao lado do executável.
  Para adicionar arquivos, arraste `.xsd` ou um `.zip` (os XSD de dentro são extraídos).
  Se a pasta do executável não for gravável, o app usa `%LOCALAPPDATA%\Schemiau\projetos`.
- **Ler de uma pasta:** o projeto aponta para uma pasta sua, que você informa ou escolhe em "Escolher…". O app não faz cópia e sempre lê os arquivos atuais da pasta, inclusive das subpastas.
  - Ao voltar para a janela do app, ele relê a pasta e atualiza o que mudou. O botão **Recarregar** força a releitura.
  - **Trocar pasta…** aponta o projeto para outra pasta.
  - O app nunca altera essa pasta. Remover o projeto apaga só o vínculo, não os arquivos.

Em ambos os tipos:

- Ao reabrir o app, os projetos aparecem na lateral e o último aberto carrega sozinho.
- As referências (import/include) são resolvidas entre todos os arquivos do projeto.
- Para levar os projetos para outra máquina, copie a pasta `projetos`.

## Árvore e Diagrama

- **Árvore:** abre recolhida nas raízes. Mostra o tipo, a cardinalidade, a obrigatoriedade e a relação (sequence, choice, all, list, union, extensão, recursivo).
- **Diagrama:** mapa horizontal de cards. A caixa do tipo nomeado agrupa os filhos. Os símbolos de sequence e choice ligam os nós. Opcionais aparecem tracejados e os que se repetem aparecem empilhados.
  - `+` / `−` expande e recolhe. Com Shift+clique, abre 3 níveis.
  - Arraste o fundo para mover o diagrama. Use Ctrl+roda para o zoom.
  - No painel de detalhes, "Abrir no diagrama a partir daqui" foca num nó.

## Busca

Ctrl+F foca a busca. Enter vai para a próxima ocorrência e Shift+Enter para a anterior. Marque **buscar no tipo** ou **buscar na documentação** para procurar também no nome do tipo ou no texto das anotações.
Clicar numa ocorrência abre a árvore ou o diagrama até ela.

## Código

A aba **Código** mostra o texto original dos XSD, com cores, números de linha e dobras. É só leitura.

- **Para abrir:** use a aba, clique num arquivo na lateral, ou use **Ver no código** e **Ver o tipo no código** no painel de detalhes.
- **Ir para a definição:** clique num nome sublinhado (`type`, `ref`, `base`, `schemaLocation` etc.). **←** e **→** (Alt+setas) voltam e avançam.
- **Ver na árvore:** clique numa linha e depois neste botão para abrir o nó correspondente.
- **Busca no texto:** Ctrl+F, no arquivo ou em todos os arquivos. `:120` vai para a linha 120.
- **Formatar:** indenta só na tela; liga sozinho em arquivos sem quebras de linha.
- **Na comparação:** mostra o arquivo novo inteiro com as linhas removidas e alteradas do antigo no lugar (`+` nova, `−` removida, `~` alterada, com o trecho que mudou destacado). **Só diferenças** deixa apenas as linhas alteradas e as tags que levam até elas, e F8 / Shift+F8 vão de um trecho alterado ao outro. Espaços, indentação e linhas em branco não contam.

## Validar XML

A aba **Validar XML** confere um XML contra os schemas do projeto aberto.

- **Para validar:** clique em **Abrir XML…**, arraste o arquivo para a área do validador ou use **Colar XML**.
- **Erros:** cada erro aparece com linha, coluna e caminho. Clique nele para ver o trecho do XML com a linha destacada e a definição do elemento no painel da direita. **Ver no schema** abre o nó na árvore.
- **Validar de novo:** confere o mesmo XML com os schemas atuais. Trocar de projeto também valida de novo.
- **O que é conferido:** estrutura e cardinalidade (sequence, choice, all, grupos, any, substitutionGroup), atributos, tipos nativos, facets (pattern, enumeration, tamanho, dígitos, mínimo e máximo), list, union, `xsi:type` e `xsi:nil`.
- **O que não é conferido:** `xs:key`, `xs:unique` e `xs:keyref`, a unicidade de ID e regras fora do XSD, como o hash da TISS.

## Comparar projetos

O botão **⇄**, ao lado de Projetos, compara os schemas de dois projetos (por exemplo, TISS 4.02 e TISS 4.03).

- **Pares de arquivos:** são comparados os arquivos com o mesmo nome, ou com o mesmo prefixo e só o sufixo de versão diferente (`tissGuiasV4_02_00.xsd` com `tissGuiasV4_03_00.xsd`).
- **Estrutura completa:** a comparação abre com a mesma árvore e o mesmo diagrama da visão normal. Todos os elementos aparecem, inclusive os que não mudaram, e só as diferenças ficam destacadas.
- **Lista lateral:** mostra cada par de arquivos com a contagem de novos (+), removidos (−) e alterados (~). Clique num par para ver só aquele arquivo, ou em "Estrutura completa" para voltar.
- **Marcações:** a árvore e o diagrama marcam os nós **novos** (verde), **removidos** (vermelho, riscados) e **alterados** (laranja). Um ponto laranja indica que algo dentro do nó mudou.
- **Alterado:** quer dizer que mudou o tipo, a cardinalidade, a obrigatoriedade, o default ou fixed, as restrições ou os valores permitidos. Mudanças só na documentação aparecem no painel de detalhes, mas não contam como diferença.
- **Navegação:** **Só diferenças** esconde o que não mudou. **Próxima ↓** e **↑ Anterior** (F8 e Shift+F8) posicionam a árvore ou o diagrama em cada diferença.
- **Detalhes:** o painel de detalhes mostra o valor antigo e o novo de cada propriedade, e os valores incluídos e excluídos de cada enumeration.

## Manual e Sobre

O botão **Manual** (ou a tecla **F1**) abre o manual completo dentro do app. O botão **Sobre** mostra a versão e a descrição.
Feito por Rafael Smiderle com ajuda de IA (Claude, da Anthropic).

## Compilar

No zip de distribuição, os fontes ficam na pasta `fonte`. No repositório, ficam na raiz, e o executável não é versionado.

Pré-requisitos: Rust (rustup, toolchain MSVC) e Visual Studio Build Tools com C++.

```
cargo build --release
```

O executável é gerado em `target\release\Schemiau.exe`. A interface (`static\`) e o ícone (`assets\`) ficam embutidos nele.
Para publicar uma versão, atualize `version` no `Cargo.toml` e envie uma tag `v<versão>`: o GitHub Actions compila e cria a release com o executável e o zip.
Para regenerar o ícone, rode `python assets\gerar_icone.py`.
Para depurar, rode com a variável `SCHEMIAU_DEBUG_PORT=9333`: isso habilita o DevTools e a depuração remota do WebView2.

## Licença

MIT. Veja o arquivo [LICENSE](LICENSE).
