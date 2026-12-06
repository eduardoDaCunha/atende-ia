/** Atende.IA — alertas de segurança: ponto único que o server.js chama.
 *
 *  - Telegram (opcional): SECURITY_TELEGRAM_ENABLED=1 e o mesmo bot dos avisos (TELEGRAM_BOT_TOKEN e
 *    TELEGRAM_CHAT_ID, validados pelo aviso.js). Mensagem imediata só quando uma conta de administrador
 *    é travada (sem o nome da conta, no máximo 1 por minuto) e resumo a cada 15 min só com contagens.
 *  - WhatsApp (opcional): repassa ao createSecurityAlerts do whatsapp.js, que não muda; as categorias
 *    de login viram login_limit e a varredura não vai para lá.
 *  - Sensor de varredura: muitos 404 de rota inexistente do mesmo visitante. Só alerta, nunca bloqueia.
 *  Contagens e tabela de visitantes só na memória: nada em disco e nada de IP, usuário, URL ou
 *  mensagem nos textos ou no log. Sem dependências novas. Textos com acento só como escapes.
 */
'use strict';
const aviso = require('./aviso');
const { semSegredos } = require('./sanitizar');

const CATEGORIAS = ['admin_trava', 'conta_trava', 'mfa_trava', 'senha_trava', 'ip_spraying', 'tentativa_barrada',
  'login_limite', 'falhas_login', 'varredura', 'rate_limit', 'overload', 'payload_limit'];
const ROTULOS = {
  admin_trava: 'Travas em contas de administrador',
  conta_trava: 'Contas travadas por senha incorreta no login',
  mfa_trava: 'Códigos da verificação em duas etapas travados',
  senha_trava: 'Senhas atuais travadas na troca de senha ou ativação do MFA',
  ip_spraying: 'IPs bloqueados por tentar muitos usuários',
  tentativa_barrada: 'Tentativas durante um bloqueio já ativo',
  login_limite: 'Logins acima do limite por endereço',
  falhas_login: 'Picos de falhas de login no sistema todo',
  varredura: 'Varreduras (muitas páginas inexistentes)',
  rate_limit: 'Requisições acima do limite',
  overload: 'Servidor ocupado',
  payload_limit: 'Envios grandes demais recusados',
};
// Canal WhatsApp: mesmo modelo aprovado da Meta, só com as 4 categorias antigas.
const PARA_WHATSAPP = { conta_trava: 'login_limit', mfa_trava: 'login_limit', senha_trava: 'login_limit', ip_spraying: 'login_limit',
  tentativa_barrada: 'login_limit', login_limite: 'login_limit', falhas_login: 'login_limit',
  rate_limit: 'rate_limit', overload: 'overload', payload_limit: 'payload_limit' };
const TIPOS_ADMIN = { conta_trava: 'senha no login', mfa_trava: 'código da verificação em duas etapas', senha_trava: 'senha atual' };
const JANELA_RESUMO = 15 * 60_000, INTERVALO_IMEDIATA = 60_000, TETO = 1_000_000;
const VARREDURA = { limite: 30, janelaMs: 5 * 60_000, maxChaves: 4096 };
const INDISPONIVEL = 'Alerta de segurança indisponível';

/** Conta 404 por visitante numa janela fixa. Devolve true uma única vez por janela, ao chegar no limite. */
function criarSensorVarredura({ limite = VARREDURA.limite, janelaMs = VARREDURA.janelaMs, maxChaves = VARREDURA.maxChaves, now = Date.now } = {}) {
  const tabela = new Map(); // visitante -> {expira, contagem, contou}
  function registrar(chave) {
    const t = now();
    let e = tabela.get(chave);
    if (e && t >= e.expira) { tabela.delete(chave); e = null; }
    if (!e) {
      // Tabela cheia: saem as vencidas e, se ainda faltar espaço, as ~10% mais antigas.
      if (tabela.size >= maxChaves) {
        for (const [k, v] of tabela) if (t >= v.expira) tabela.delete(k);
        let sobra = tabela.size - maxChaves + Math.ceil(maxChaves / 10);
        if (tabela.size >= maxChaves) for (const k of tabela.keys()) { if (sobra-- <= 0) break; tabela.delete(k); }
      }
      e = { expira: t + janelaMs, contagem: 0, contou: false };
      tabela.set(chave, e);
    }
    if (e.contou) return false;
    e.contagem++;
    if (e.contagem >= limite) { e.contou = true; return true; }
    return false;
  }
  return { registrar, tamanho: () => tabela.size };
}

function montarResumo(contagens, quandoIso) {
  const linhas = CATEGORIAS.filter(k => contagens[k] > 0).map(k => `${ROTULOS[k]}: ${contagens[k]}`);
  return semSegredos(['Resumo de segurança dos últimos 15 minutos (não confirma invasão):', ...linhas, `Hora: ${aviso.quando(quandoIso)}`].join('\n'));
}
function montarImediata(categoria, quandoIso) {
  return semSegredos(`Alerta de segurança: tentativas incorretas em uma conta de administrador acionaram uma trava temporária (tipo: ${TIPOS_ADMIN[categoria]}). Hora: ${aviso.quando(quandoIso)}.`);
}

/** whatsapp: o objeto do whatsapp.createSecurityAlerts (ou null). enviar(token, chat, texto): troca nos testes. */
function criarAlertasSeguranca({ whatsapp = null, env = process.env, enviar = aviso.enviar, now = Date.now, log = console } = {}) {
  const pedido = env.SECURITY_TELEGRAM_ENABLED === '1';
  const cfg = aviso.configuracao(env);
  const telegram = pedido && cfg.ativo;
  const motivo = telegram ? 'Alertas de segurança por Telegram: ligado.'
    : !pedido ? 'Alertas de segurança por Telegram: desligado (SECURITY_TELEGRAM_ENABLED não é 1).'
    : 'Alertas de segurança por Telegram: DESLIGADO, configure TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID.';
  const wpp = whatsapp && whatsapp.enabled ? whatsapp : null;
  const vazio = () => Object.fromEntries(CATEGORIAS.map(k => [k, 0]));
  let contagens = vazio(), proximoResumo = now() + JANELA_RESUMO, proximaImediata = 0, resumindo = false, tickando = false;
  const sensor = telegram ? criarSensorVarredura({ now }) : null;
  const somar = (k, n) => { contagens[k] = Math.min(contagens[k] + n, TETO); };
  const falhou = () => { try { log.error(INDISPONIVEL); } catch {} };

  // Envio sem await no caminho da requisição; erro (inclusive síncrono) vira uma linha de log sem detalhes.
  function imediata(categoria) {
    const t = now();
    if (t < proximaImediata) return;
    proximaImediata = t + INTERVALO_IMEDIATA;
    const texto = montarImediata(categoria, new Date(t).toISOString());
    Promise.resolve().then(() => enviar(cfg.token, cfg.chat, texto)).catch(falhou);
  }

  /** Resumo da janela de 15 min. Não roda em paralelo; falha devolve as contagens para o próximo. */
  async function resumo() {
    if (!telegram || resumindo || now() < proximoResumo) return false;
    const t = now();
    proximoResumo = t + JANELA_RESUMO;
    const foto = contagens;
    if (!CATEGORIAS.some(k => foto[k] > 0)) return false;
    contagens = vazio(); resumindo = true;
    try { await enviar(cfg.token, cfg.chat, montarResumo(foto, new Date(t).toISOString())); return true; }
    catch { for (const k of CATEGORIAS) somar(k, foto[k]); falhou(); return false; }
    finally { resumindo = false; }
  }

  /** Síncrono, nunca lança. admin:true só nas travas (conta, MFA, senha) de uma conta com papel admin. */
  function record(categoria, { admin = false } = {}) {
    try {
      if (wpp && PARA_WHATSAPP[categoria]) wpp.record(PARA_WHATSAPP[categoria]);
      if (!telegram || !CATEGORIAS.includes(categoria) || categoria === 'admin_trava') return;
      // Janela vencida: o resumo leva a foto atual (tirada antes deste evento) sem esperar o timer.
      if (now() >= proximoResumo) void resumo();
      somar(categoria, 1);
      if (admin === true && TIPOS_ADMIN[categoria]) { somar('admin_trava', 1); imediata(categoria); }
    } catch {}
  }

  /** 404 de rota inexistente. Só conta; nunca bloqueia nem muda a resposta. */
  function varredura(chave) {
    try { if (sensor && sensor.registrar(String(chave))) record('varredura'); } catch {}
  }

  /** Timer de 60 s do server.js: WhatsApp (regras próprias) e resumo do Telegram. Uma execução por vez. */
  async function tick() {
    if (tickando) return;
    tickando = true;
    try { await Promise.all([wpp ? Promise.resolve().then(() => wpp.flush()).catch(() => false) : false, resumo()]); }
    catch {} finally { tickando = false; }
  }

  return { record, varredura, tick, resumo, ativo: telegram || Boolean(wpp), telegram, motivo };
}

module.exports = { criarAlertasSeguranca, criarSensorVarredura, montarResumo, montarImediata, CATEGORIAS, ROTULOS };
