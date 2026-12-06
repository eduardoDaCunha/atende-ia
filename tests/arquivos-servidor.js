'use strict';
// Lista única dos arquivos que os testes copiam para subir o servidor numa pasta temporária.
// Ao criar um módulo novo usado pelo server.js, inclua-o SÓ aqui.
const fs = require('node:fs/promises');
const path = require('node:path');
// O servidor de teste nunca herda ATENDE_MFA_ADMIN de quem roda os testes (sobra de teste manual).
// As suítes montam o env com ...process.env depois de carregar este módulo; tests/mfa.js define a sua.
delete process.env.ATENDE_MFA_ADMIN;
// Nem o bot real do Telegram (achado B1): as suítes que testam o Telegram usam token e chat fictícios.
for (const k of ['SECURITY_TELEGRAM_ENABLED','TELEGRAM_BOT_TOKEN','TELEGRAM_CHAT_ID']) delete process.env[k];
const ARQUIVOS = ['package.json','server.js','auth.js','store.js','resposta.js','whatsapp.js','conversas.js','diagnostico.js','sanitizar.js','aviso.js','alertas.js','ferramentas.js','catalogo.js','negocio.js','setup-admin.js','empresa.json'];
const PASTAS = ['dados'];
async function copiar(origem, destino) {
  await fs.mkdir(destino, { recursive: true });
  for (const nome of ARQUIVOS) await fs.copyFile(path.join(origem, nome), path.join(destino, nome));
  for (const nome of PASTAS) await fs.cp(path.join(origem, nome), path.join(destino, nome), { recursive: true });
  // Pacotes instalados (driver do PostgreSQL): link em vez de cópia. 'junction' funciona no Windows sem permissão de administrador.
  const pacotes = path.join(origem, 'node_modules');
  if (await fs.stat(pacotes).then(() => true, () => false)) await fs.symlink(path.resolve(pacotes), path.join(destino, 'node_modules'), 'junction').catch(() => {});
}
module.exports = { ARQUIVOS, PASTAS, copiar };
