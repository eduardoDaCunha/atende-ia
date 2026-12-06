# Atende.IA — instruções para o agente

Atendimento com IA: site público (`site/publico`) e painel interno com perfis admin, atendimento e cliente (`site/interno`). Node.js 22+. Única dependência npm: `pg` (driver do PostgreSQL), usada só com `ATENDE_BANCO=postgres`; no Windows, instale com `npm.cmd install`.

## Executar
- Iniciar: `INICIAR-ATENDE.bat` (ou `node server.js`). Porta 3011, só em `127.0.0.1`.
- Primeiro admin: `CRIAR-ADMIN.bat`. Recuperar admin: `RECUPERAR-ADMIN.bat`. Importar dados antigos: `PREPARAR-DADOS.bat`.
- WhatsApp: sobe junto com o `server.js` quando `WHATSAPP_*` está no `config-local.bat`, na porta 3012. Passo a passo em `WHATSAPP-TESTE.md`.
- Testes: `bash rodar-testes.sh` (ou `RODAR-TESTES.bat`) roda tudo; `bash rodar-testes.sh --postgres` roda no banco. Suítes: `node tests/smoke.js`, `node tests/tailscale.js`, `node tests/dados-permanentes.js`, `node tests/atualizacoes-seguras.js`, `node tests/whatsapp.js`, `node tests/whatsapp-painel.js`, `node tests/cidades.js`, `node tests/agente-site.js`, `node tests/diagnostico.js`, `node tests/ferramentas.js`, `node tests/mcp.js`, `node tests/negocio.js`, `node tests/protecao-requisicoes.js`, `node tests/alertas-seguranca.js`, `node tests/dados-empresa.js`. Rode todos depois de mudar `server.js`, `auth.js`, `store.js`, `resposta.js`, `whatsapp.js`, `conversas.js`, `diagnostico.js`, `sanitizar.js`, `ferramentas.js`, `catalogo.js`, `mcp.js` ou `negocio.js`. Testes que sobem o servidor copiam os arquivos listados em `tests/arquivos-servidor.js`: ao criar um módulo novo usado pelo `server.js`, inclua-o SÓ ali. Um `EBUSY` na limpeza da pasta temporária no Windows é conhecido e não indica falha; vale a linha `OK:`.

## Estrutura
- `server.js`: rotas HTTP e API. `auth.js`: hash de senha e sessões. `store.js`: leitura e gravação JSON com trava (usado só pelo motor JSON).
- `dados/`: camada de dados única (ver `dados/LEIA-ME.md`). Motor JSON (local) ou PostgreSQL (produção, com RLS). Rotas e módulos acessam dados SÓ por ela. Mudança de esquema = novo arquivo em `dados/esquema/`.
- `implantacao/`: Dockerfile, compose, Caddy, backup e `PASSO-A-PASSO.md` para a VM de produção.
- `resposta.js`: respostas do agente (Gemini ou demonstração) para os canais `site` e `whatsapp`; só lê dados.
- `alertas.js`: alertas de segurança (Telegram com `SECURITY_TELEGRAM_ENABLED=1` e o alerta do WhatsApp); sensor de varredura só na memória, só alerta. Mudou? Rode todos os testes.
- `whatsapp.js`: webhook da WhatsApp Cloud API (servidor HTTP próprio, porta 3012, só `/webhook/whatsapp`); não grava arquivos.
- `conversas.js`: conversas do WhatsApp em `conversas-whatsapp.json`, modo robô/humano e janela de 24 h. Usa o `store.js`, cuja fila de gravação vale só dentro de um processo: por isso o webhook roda dentro do `server.js`, nunca em processo separado.
- `store.js` repete a troca do arquivo por alguns milissegundos em EPERM/EBUSY: no Windows, ler e gravar ao mesmo tempo falha por um instante.
- `diagnostico.js`: diagnóstico somente leitura (CLI e `/api/admin/diagnostico`); ver `DIAGNOSTICO.md`. Nunca leia arquivos de dados nem o `config-local.bat` nele, nunca exiba valores de variáveis e nunca faça chamadas externas sem `testarConexoes`; jamais envie mensagens.
- Ferramentas de integração: núcleo em `ferramentas.js`, catálogo em `catalogo.js`, limpeza de saída em `sanitizar.js`; ver `FERRAMENTAS.md`. Toda ferramenta nova entra pelo catálogo (nunca uma rota avulsa), com o menor nível e os menores perfis possíveis; ações exigem `previa` e confirmação.
- `mcp.js`: servidor MCP local por stdio (ver `MCP.md`). Nunca abra porta de rede nele, nunca escreva na saída padrão fora do protocolo e mantenha ações escondidas sem `ATENDE_MCP_ACOES=1`. Ele não grava nos JSON do servidor: ações futuras passam pela API do servidor em execução.
- `negocio.js`: ferramentas de leitura do negócio. Listas nunca trazem conteúdo, nome completo ou telefone (use iniciais e `***0001`); conteúdo só em ferramentas `sensivel` de admin marcadas com `dadosPessoais`, que o MCP esconde sem `ATENDE_MCP_DADOS_PESSOAIS=1`. Sempre filtre por empresa.
- Dados reais ficam fora do projeto, em `%LOCALAPPDATA%\AtendeIA\data` (ou `ATENDE_DATA_DIR`).
- `site/interno/painel.js` serve as quatro páginas internas pelo `data-page` do `<body>`; `empresas.js` só existe no admin e usa as funções globais de `painel.js`.

## Regras de segurança (obrigatórias)
- Nunca leia, copie, exiba ou versione o conteúdo de `%LOCALAPPDATA%\AtendeIA\data` nem de `config-local.bat`.
- Nunca grave senhas, chaves de API (`GEMINI_API_KEY`), tokens, hostnames `*.ts.net` reais ou dados pessoais em arquivos versionados. Use variáveis de ambiente, `config-local.bat` ou valores fictícios.
- Não troque o host para `0.0.0.0` e não habilite Tailscale Funnel. Em produção, o servidor continua em `127.0.0.1` e o Caddy (mesma VM) é o único serviço exposto.
- `ATENDE_PROXY_CONFIAVEL=1` só em produção, atrás do Caddy local: é o que permite ler o IP do visitante no `X-Forwarded-For`.
- Túneis públicos (Cloudflare etc.) apontam só para a porta do `whatsapp.js` (3012), nunca para a do painel (3011). O webhook deve continuar exigindo a assinatura `X-Hub-Signature-256` e expondo só `/webhook/whatsapp`.
- Tokens do WhatsApp (`WHATSAPP_*`) ficam só no `config-local.bat` (local) ou no `implantacao/.env` (servidor, nunca versionado). Logs nunca mostram número completo nem texto de mensagens.
- Monte DOM com `textContent`, nunca `innerHTML` com dados do usuário.
- Antes de cada commit, confira `git status` e `git diff --cached`; não use `git add` em arquivos ignorados.
- Ao mudar `painel.js` ou `painel.css`, atualize o `?v=` em todas as páginas de `site/interno`.

## Equipe de agentes
Regras e funcoes de cada agente: @EQUIPE-AGENTES.md
