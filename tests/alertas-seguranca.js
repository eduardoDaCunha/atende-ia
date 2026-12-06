'use strict';
// Alertas de segurança: canal WhatsApp (whatsapp.js) e canal Telegram com sensores (alertas.js).
// Nenhuma mensagem real é enviada: envio trocado por função falsa ou pelo Telegram falso (tests/telegram-falso.mjs).
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const {createSecurityAlerts}=require('../whatsapp');
const {criarAlertasSeguranca,criarSensorVarredura}=require('../alertas');
const root=path.resolve(__dirname,'..');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const microtarefas=()=>new Promise(r=>setImmediate(r));
const TOKEN='123456789:'+'TokenFicticioDeTeste_'.repeat(2),CHAT='-1000000000001';
const ENV_TG={SECURITY_TELEGRAM_ENABLED:'1',TELEGRAM_BOT_TOKEN:TOKEN,TELEGRAM_CHAT_ID:CHAT};
const QUINZE=15*60_000;
const IP=/\b\d{1,3}(?:\.\d{1,3}){3}\b/;

async function canalWhatsApp(){
  let time=0,sends=[];
  const env={SECURITY_WHATSAPP_ENABLED:'1',SECURITY_WHATSAPP_TO:'5548999990001',SECURITY_WHATSAPP_TEMPLATE:'alerta_teste'};
  const options={env,now:()=>time,log:{log(){},error(){}},send:async(c,p)=>sends.push(p)};
  assert.throws(()=>createSecurityAlerts(null,options),/configure/);
  assert.throws(()=>createSecurityAlerts({}, {...options,env:{...env,SECURITY_WHATSAPP_TO:'554899990001'}}),/configure/);
  const off=createSecurityAlerts(null,{env:{}});off.record('rate_limit');assert.equal(await off.flush(),false);
  const alerts=createSecurityAlerts({},options);
  for(let i=0;i<19;i++)alerts.record('rate_limit');
  assert.equal(await alerts.flush(),false,'Poucos eventos não enviam alerta');
  alerts.record('login_limit');
  assert.equal(await alerts.flush(),true);
  assert.equal(sends.length,1);
  assert.equal(sends[0].type,'template');
  assert.equal(sends[0].to,env.SECURITY_WHATSAPP_TO);
  assert.match(sends[0].template.components[0].parameters[0].text,/Requisições limitadas: 19; login limitado: 1/);
  for(let i=0;i<10000;i++)alerts.record('rate_limit');
  assert.equal(await alerts.flush(),false,'Ataque não cria notificações em sequência');
  time+=300000;
  assert.equal(await alerts.flush(),true);
  assert.equal(sends.length,2);
  assert.match(sends[1].template.components[0].parameters[0].text,/10000/);
  let attempts=0;
  const failing=createSecurityAlerts({}, {...options,send:async()=>{attempts++;throw new Error('segredo que não pode ser logado');}});
  for(let i=0;i<20;i++)failing.record('overload');
  assert.equal(await failing.flush(),false);
  assert.equal(await failing.flush(),false);assert.equal(attempts,1);
  time+=300000;await failing.flush();assert.equal(attempts,2,'Falha aguarda intervalo e mantém contagens');
  let finish;
  const slow=createSecurityAlerts({}, {...options,send:()=>new Promise(r=>{finish=r;})});
  for(let i=0;i<20;i++)slow.record('payload_limit');
  const first=slow.flush();time+=300000;
  for(let i=0;i<20;i++)slow.record('payload_limit');
  assert.equal(await slow.flush(),false,'Um envio em andamento por vez');
  finish();await first;
}

/** Alertas com relógio e envio falsos. enviar(texto) pode ser trocado por teste. */
function montar(env,extra={}){
  const s={t:0,enviados:[],erros:[],enviar:async texto=>{s.enviados.push(texto);}};
  s.a=criarAlertasSeguranca({env,now:()=>s.t,log:{log(){},error:m=>s.erros.push(m)},enviar:(tok,chat,texto)=>{assert.equal(tok,TOKEN);assert.equal(chat,CHAT);return s.enviar(texto);},...extra});
  return s;
}

async function canalTelegram(){
  // 1. Desligado por padrão: nada é enviado; motivo sem valores.
  for(const env of [{},{TELEGRAM_BOT_TOKEN:TOKEN,TELEGRAM_CHAT_ID:CHAT},{SECURITY_TELEGRAM_ENABLED:'1'},{SECURITY_TELEGRAM_ENABLED:'1',TELEGRAM_BOT_TOKEN:TOKEN,TELEGRAM_CHAT_ID:'abc'}]){
    const s=montar(env);
    assert.equal(s.a.telegram,false);assert.equal(s.a.ativo,false);
    assert.ok(!s.a.motivo.includes(TOKEN)&&!s.a.motivo.includes(CHAT),'Motivo sem valores');
    s.a.record('conta_trava',{admin:true});s.a.record('rate_limit');s.a.varredura('203.0.113.1');
    s.t+=QUINZE;await s.a.tick();await microtarefas();
    assert.equal(s.enviados.length,0,'Desligado: nada enviado');
  }
  assert.match(montar({SECURITY_TELEGRAM_ENABLED:'1'}).a.motivo,/DESLIGADO/);
  assert.match(montar({}).a.motivo,/desligado/);
  assert.match(montar(ENV_TG).a.motivo,/ligado\./);

  // 2. Admin travado: 1 imediata sem nome; a segunda em menos de 1 min só no resumo.
  {
    const s=montar(ENV_TG);
    s.a.record('conta_trava',{admin:true});await microtarefas();
    assert.equal(s.enviados.length,1,'Imediata enviada');
    assert.match(s.enviados[0],/^Alerta de segurança: tentativas incorretas em uma conta de administrador acionaram uma trava temporária \(tipo: senha no login\)\. Hora: .+\.$/);
    assert.ok(!/admin\.teste|Admin Fictício/.test(s.enviados[0])&&!IP.test(s.enviados[0]),'Sem nome da conta nem IP');
    s.t+=30_000;s.a.record('mfa_trava',{admin:true});await microtarefas();
    assert.equal(s.enviados.length,1,'Segunda em menos de 1 min não sai na hora');
    s.a.record('conta_trava');await microtarefas();
    assert.equal(s.enviados.length,1,'Trava de conta que não é admin não gera imediata');
    s.t=QUINZE;await s.a.tick();
    assert.equal(s.enviados.length,2,'Resumo enviado');
    const r=s.enviados[1];
    assert.match(r,/não confirma invasão/);
    assert.match(r,/Travas em contas de administrador: 2/);
    assert.match(r,/Contas travadas por senha incorreta no login: 2/);
    assert.match(r,/Códigos da verificação em duas etapas travados: 1/);
    s.t+=60_000;s.a.record('senha_trava',{admin:true});await microtarefas();
    assert.equal(s.enviados.length,3,'Depois de 1 min, nova imediata');
    assert.match(s.enviados[2],/tipo: senha atual/);
  }

  // 3. Resumo com várias categorias: só as que tiveram evento; nada sem evento na janela.
  {
    const s=montar(ENV_TG);
    for(let i=0;i<3;i++)s.a.record('rate_limit');
    s.a.record('ip_spraying');s.a.record('ip_spraying');s.a.record('tentativa_barrada');s.a.record('falhas_login');s.a.record('login_limite');
    s.a.record('categoria_inventada');s.a.record('admin_trava');
    s.t=QUINZE;await s.a.tick();
    assert.equal(s.enviados.length,1);
    const linhas=s.enviados[0].split('\n');
    assert.equal(linhas[0],'Resumo de segurança dos últimos 15 minutos (não confirma invasão):');
    assert.deepEqual(linhas.slice(1,-1),['IPs bloqueados por tentar muitos usuários: 2','Tentativas durante um bloqueio já ativo: 1','Logins acima do limite por endereço: 1',
      'Picos de falhas de login no sistema todo: 1','Requisições acima do limite: 3'],'Só categorias com evento, em português');
    assert.match(linhas.at(-1),/^Hora: /);
    assert.ok(!IP.test(s.enviados[0]),'Sem IP');
    s.t+=QUINZE;await s.a.tick();
    assert.equal(s.enviados.length,1,'Janela sem eventos: nenhum resumo');
  }

  // 4. Varredura: 30 404s do mesmo visitante contam 1, uma vez por janela; outro visitante não é afetado.
  {
    let t=0;const sensor=criarSensorVarredura({now:()=>t});
    const A='203.0.113.10',B='203.0.113.11';
    for(let i=1;i<30;i++)assert.equal(sensor.registrar(A),false);
    assert.equal(sensor.registrar(A),true,'30º 404 em 5 min: 1 varredura');
    for(let i=0;i<50;i++)assert.equal(sensor.registrar(A),false,'Uma por janela');
    for(let i=0;i<29;i++)assert.equal(sensor.registrar(B),false,'Outro visitante com 29: nada');
    t+=5*60_000;
    let contou=0;for(let i=0;i<30;i++)if(sensor.registrar(A))contou++;
    assert.equal(contou,1,'Janela nova conta de novo');
    const pequeno=criarSensorVarredura({now:()=>t,maxChaves:16});
    for(let i=0;i<100;i++)pequeno.registrar('198.51.100.'+i);
    assert.ok(pequeno.tamanho()<=16,'Tabela de tamanho limitado');
    const s=montar(ENV_TG);
    for(let i=0;i<40;i++)s.a.varredura(A);
    for(let i=0;i<10;i++)s.a.varredura(B);
    s.t=QUINZE;await s.a.tick();
    assert.equal(s.enviados.length,1);
    assert.match(s.enviados[0],/Varreduras \(muitas páginas inexistentes\): 1/);
    assert.ok(!s.enviados[0].includes(A)&&!s.enviados[0].includes(B),'Sem IP');
  }

  // 5. Falha do envio: nada quebra, log genérico, contagens voltam no próximo resumo; sem execução paralela.
  {
    const s=montar(ENV_TG);let falhar=true;
    s.enviar=async texto=>{if(falhar)throw new Error('segredo-que-nao-pode-ir-para-o-log');s.enviados.push(texto);};
    s.a.record('conta_trava',{admin:true});await microtarefas();
    for(let i=0;i<4;i++)s.a.record('overload');
    s.t=QUINZE;await s.a.tick();
    assert.equal(s.enviados.length,0);
    assert.ok(s.erros.length>=2&&s.erros.every(m=>m==='Alerta de segurança indisponível'),'Log curto e sem detalhes');
    falhar=false;s.a.record('overload');
    s.t+=QUINZE;await s.a.tick();
    assert.equal(s.enviados.length,1);
    assert.match(s.enviados[0],/Servidor ocupado: 5/,'Contagens devolvidas');
    assert.match(s.enviados[0],/Travas em contas de administrador: 1/);
    const sinc=montar(ENV_TG,{enviar:()=>{throw new Error('falha síncrona');}});
    assert.doesNotThrow(()=>sinc.a.record('mfa_trava',{admin:true}));await microtarefas();
    let chamadas=0,terminar;
    const lento=montar(ENV_TG,{enviar:()=>{chamadas++;return new Promise(r=>{terminar=r;});}});
    lento.a.record('payload_limit');lento.t=QUINZE;
    const primeiro=lento.a.tick();
    await lento.a.tick();assert.equal(await lento.a.resumo(),false);
    lento.t+=QUINZE;lento.a.record('payload_limit');await microtarefas();
    assert.equal(chamadas,1,'Um resumo por vez');
    terminar();await primeiro;
  }

  // Ponte com o WhatsApp: categorias de login viram login_limit; varredura não vai para lá.
  {
    const cats=[];let flushes=0;
    const a=criarAlertasSeguranca({env:{},whatsapp:{enabled:true,record:c=>cats.push(c),flush:async()=>{flushes++;return false;}},log:{log(){},error(){}}});
    assert.equal(a.ativo,true);assert.equal(a.telegram,false);
    for(const c of ['conta_trava','mfa_trava','senha_trava','ip_spraying','tentativa_barrada','login_limite','falhas_login','varredura','rate_limit','overload','payload_limit'])a.record(c);
    assert.deepEqual(cats,[...Array(7).fill('login_limit'),'rate_limit','overload','payload_limit']);
    await a.tick();assert.equal(flushes,1);
  }
}

// 6. Servidor de verdade: varredura só alerta (página continua 200), imediata de admin sem nome, resumo sem IP.
async function servidor(){
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'atende-alertas-')),data=path.join(base,'data');
  await require('./arquivos-servidor').copiar(root,base);
  await fs.cp(path.join(root,'site'),path.join(base,'site'),{recursive:true});
  await fs.mkdir(data);
  const {hashPassword}=require(path.join(base,'auth.js'));
  const senha='Senha-Ficticia-2026!',relogio=path.join(base,'relogio.txt'),registro=path.join(base,'telegram.jsonl');
  await fs.writeFile(relogio,'0');
  await fs.writeFile(path.join(data,'usuarios.json'),JSON.stringify([{id:crypto.randomUUID(),username:'admin.teste',name:'Admin Fictício',role:'admin',companyId:null,active:true,mustChangePassword:false,createdAt:new Date().toISOString(),...hashPassword(senha)}]));
  const port=38000+Math.floor(Math.random()*1500),origin=`http://127.0.0.1:${port}`;
  const env={...process.env,ATENDE_DATA_DIR:data,PORT:String(port),GEMINI_API_KEY:'',TAILSCALE_HOST:'',SITE_ORIGIN:'',ATENDE_PROXY_CONFIAVEL:'1',TESTE_RELOGIO:relogio,TESTE_TELEGRAM_REGISTRO:registro};
  for(const k of Object.keys(env))if(k.startsWith('WHATSAPP_')||k.startsWith('SECURITY_WHATSAPP_')||k.startsWith('TELEGRAM_'))delete env[k];
  Object.assign(env,ENV_TG);
  const imports=['telegram-falso.mjs','relogio-falso.mjs'].flatMap(f=>['--import',pathToFileURL(path.join(__dirname,f)).href]);
  const server=spawn(process.execPath,[...imports,'server.js'],{cwd:base,stdio:['ignore','pipe','pipe'],env});
  let log='';server.stdout.on('data',d=>{log+=d;});server.stderr.on('data',d=>{log+=d;});
  const pedir=async(rota,ip,opcoes={})=>{const r=await fetch(origin+rota,{...opcoes,headers:{'X-Forwarded-For':ip,Accept:'text/html',...(opcoes.headers||{})}});await r.text();return r.status;};
  const login=(ip,password)=>pedir('/api/auth/login',ip,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({username:'admin.teste',password})});
  async function mensagens(n,ms=4000){
    for(let t=0;;t+=50){
      const l=(await fs.readFile(registro,'utf8').catch(()=>'')).split('\n').filter(Boolean).map(x=>JSON.parse(JSON.parse(x).corpo).text);
      if(l.length>=n||t>=ms)return l;
      await wait(50);
    }
  }
  try {
    let pronto=false;for(let i=0;i<100&&!pronto;i++){await wait(100);try{pronto=(await fetch(origin+'/api/status')).ok;}catch{}}
    assert.ok(pronto,'Servidor de teste no ar');
    assert.match(log,/por Telegram: ligado\./,'Uma linha na partida');
    assert.ok(!log.includes(TOKEN)&&!log.includes(CHAT),'Partida sem valores');
    const A='203.0.113.41',B='203.0.113.42',C='203.0.113.43';
    for(let i=0;i<35;i++)assert.equal(await pedir('/wp-admin/teste-'+i+'.php',A),404);
    assert.equal(await pedir('/',A),200,'Varredura não bloqueia: página normal 200');
    assert.equal(await pedir('/',B),200,'Outro visitante não é afetado');
    assert.equal(await pedir('/api/nao-existe',B),404);
    // 5 senhas erradas do admin: trava usuário + IP e 1 mensagem imediata, sem o nome da conta.
    for(let i=0;i<5;i++)assert.equal(await login(A,'errada-'+i),401);
    assert.equal(await login(A,'errada-5'),429,'Bloqueio do login segue igual');
    let msgs=await mensagens(1);
    assert.equal(msgs.length,1,'Uma mensagem imediata');
    assert.match(msgs[0],/tentativas incorretas em uma conta de administrador acionaram uma trava temporária \(tipo: senha no login\)/);
    assert.ok(!/admin\.teste|Admin Fictício/.test(msgs[0])&&!IP.test(msgs[0]),'Imediata sem conta nem IP');
    // 15 min depois, o próximo evento (outra varredura) dispara o resumo da janela anterior.
    await fs.writeFile(relogio,String(QUINZE+1000));await wait(300);
    for(let i=0;i<30;i++)await pedir('/nao-existe-'+i,C);
    msgs=await mensagens(2);
    assert.equal(msgs.length,2,'Resumo enviado');
    const r=msgs[1];
    assert.match(r,/não confirma invasão/);
    assert.match(r,/Varreduras \(muitas páginas inexistentes\): 1/);
    assert.match(r,/Travas em contas de administrador: 1/);
    assert.match(r,/Contas travadas por senha incorreta no login: 1/);
    assert.match(r,/Tentativas durante um bloqueio já ativo: 1/);
    assert.ok(!IP.test(r)&&!/admin\.teste|wp-admin|nao-existe|errada/.test(r),'Resumo sem IP, usuário, URL ou senha');
    assert.ok(!/203\.0\.113|errada|wp-admin/.test(log),'Log sem IP, senha ou URL');
  } finally {
    server.kill();await wait(200);await fs.rm(base,{recursive:true,force:true}).catch(()=>{});
  }
}

(async()=>{
  await canalWhatsApp();
  await canalTelegram();
  await servidor();
  console.log('OK: WhatsApp (agrupamento, intervalo, falhas, envio único) e Telegram (desligado por padrão, imediata de admin sem nome e no máximo 1 por minuto, resumo só com contagens, varredura sem bloqueio, falha devolve contagens); nenhuma mensagem real enviada.');
})().catch(e=>{console.error(e);process.exitCode=1;});
