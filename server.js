/* ============================================================
   ÁLIBI — Servidor multiplayer (MVP)
   Node + WebSocket. Salas, canais privados por jogador,
   estado autoritativo no servidor, Diretor de IA (swappable).
   Deploy: Render (Web Service). Porta vem de process.env.PORT.
   ============================================================ */
const http = require("http");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 3000;

/* ---------- Provedor de IA (trocável por variável de ambiente) ----------
   Padrão: Google Gemini Flash. Para trocar, mude AI_PROVIDER/AI_MODEL.
   A chave NUNCA fica no código: vem de AI_API_KEY (no Render).
   Se não houver chave ou a chamada falhar, cai no texto pré-escrito. */
const AI_PROVIDER = process.env.AI_PROVIDER || "gemini";
const AI_MODEL = process.env.AI_MODEL || "gemini-1.5-flash-latest";
const AI_API_KEY = process.env.AI_API_KEY || "";

async function callAI(prompt) {
  if (!AI_API_KEY) return null; // sem chave -> usa fallback
  try {
    if (AI_PROVIDER === "gemini") {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${AI_MODEL}:generateContent?key=${AI_API_KEY}`;
      const r = await fetchWithTimeout(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
      }, 12000);
      const j = await r.json();
      const txt = j?.candidates?.[0]?.content?.parts?.[0]?.text;
      return txt ? String(txt).trim() : null;
    }
    if (AI_PROVIDER === "openai") {
      const r = await fetchWithTimeout("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${AI_API_KEY}` },
        body: JSON.stringify({ model: AI_MODEL, messages: [{ role: "user", content: prompt }] }),
      }, 12000);
      const j = await r.json();
      const txt = j?.choices?.[0]?.message?.content;
      return txt ? String(txt).trim() : null;
    }
    return null;
  } catch (e) {
    console.error("AI error:", e.message);
    return null;
  }
}
function fetchWithTimeout(url, opts, ms) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(id));
}

/* ---------- O caso (conteúdo; trocável por outro gênero depois) ---------- */
const CASE = {
  title: "A Última Story",
  culprit: "bruna",
  beats: 3,
  roles: {
    diego: { name: "Diego", objective: "Tire o foco de você (o ex-ciumento) e descubra quem mexia no dinheiro." },
    bruna: { name: "Bruna", objective: "(CULPADA) Sobreviva à votação. Jogue a suspeita no Diego ou no Rafa." },
    rafa: { name: "Rafa", objective: "Esconda que você falsificou um contrato. Não seja o mais votado." },
    camila: { name: "Camila", objective: "Você filmou tudo. Use a informação como poder, sem se expor." },
    anderson: { name: "Anderson", objective: "Você viu a Bruna na piscina. Tem medo. Decida se fala, e pra quem." },
  },
};
const ROLE_KEYS = Object.keys(CASE.roles);

/* Sussurros de reserva (quando a IA não está disponível) */
const FALLBACK = [
  { diego: "Jogue a pressão no Rafa — some dinheiro, lembra? Isso tira o foco de você.", bruna: "Chore um pouco. Diga que a Marina era sua irmã. Ninguém acusa quem está de luto.", rafa: "Se tocarem no contrato, mude de assunto pra festa. Não gagueje.", camila: "Solte que você 'viu umas coisas'. Deixe todos com medo do seu celular.", anderson: "Fique quieto. Se te apertarem, diga que estava no portão." },
  { diego: "O Anderson sabe de algo. Puxe ele pra falar na frente de todos.", bruna: "O Diego está te olhando. Plante a ideia de que o ex é instável.", rafa: "A Camila está te chantageando. Desmascare-a ou pague o preço.", camila: "Cobre agora: faça o Rafa te defender em público, ou fale do contrato.", anderson: "Vão te forçar a falar. Se falar, fale só o que viu — e olhe a reação dela." },
  { diego: "Última chance: aponte o dedo com convicção pra quem tiver mais suspeita.", bruna: "A votação vem aí. Faça um discurso culpando o mais fragilizado. Agora.", rafa: "Garanta aliados antes do voto. Prometa o que precisar.", camila: "Escolha um lado e venda caro. Fique com quem vai ganhar.", anderson: "Se você viu a Bruna, é agora ou nunca." },
];

/* ---------- Salas ---------- */
const rooms = new Map();
function code4() { let c; do { c = Math.random().toString(36).slice(2, 6).toUpperCase(); } while (rooms.has(c)); return c; }
function room(c) { return rooms.get(c); }
function send(ws, obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function broadcast(r, obj) { for (const p of r.players.values()) send(p.ws, obj); }
function publicPlayers(r) { return [...r.players.values()].map(p => ({ id: p.id, name: p.name, isHost: p.id === r.hostId })); }

async function generateWhispers(r) {
  const beat = r.beat;
  const assigned = r.assign; // roleKey -> playerId|null
  const state = ROLE_KEYS.map(k => `${CASE.roles[k].name}: suspeita ${r.susp[k]}`).join("; ");
  const prompt = `Você é o MESTRE DE JOGO de uma noite de investigação social (todos são suspeitos da morte de Marina). Culpada secreta: ${CASE.roles[CASE.culprit].name}. NUNCA revele quem é.
Escreva UM sussurro privado curto (1 frase, 2a pessoa, tom cúmplice) para CADA personagem, diferente e específico, empurrando o objetivo dele e reagindo ao estado. Ato ${beat + 1}/${CASE.beats}.
OBJETIVOS: ${ROLE_KEYS.map(k => CASE.roles[k].name + " -> " + CASE.roles[k].objective).join(" | ")}
ESTADO: ${state}
Responda SOMENTE uma linha por personagem no formato NOME: sussurro.`;
  const txt = await callAI(prompt);
  const fb = FALLBACK[Math.min(beat, FALLBACK.length - 1)];
  if (!txt) { r.aiCalls += 0; return fb; }
  r.aiCalls++;
  const out = {};
  const map = { DIEGO: "diego", BRUNA: "bruna", RAFA: "rafa", CAMILA: "camila", ANDERSON: "anderson" };
  txt.split("\n").forEach(l => { const m = l.match(/^\s*([A-Za-zÁ-ÿ]+)\s*:\s*(.+)$/); if (m && map[m[1].toUpperCase()]) out[map[m[1].toUpperCase()]] = m[2].trim(); });
  const merged = {}; ROLE_KEYS.forEach(k => merged[k] = out[k] || fb[k]);
  return merged;
}

function startRoom(r) {
  // embaralha papéis entre jogadores; sobra vira IA
  const ids = [...r.players.keys()];
  const shuffledRoles = [...ROLE_KEYS].sort(() => Math.random() - 0.5);
  r.assign = {}; r.roleOf = {};
  shuffledRoles.forEach((rk, i) => { const pid = ids[i] || null; r.assign[rk] = pid; if (pid) r.roleOf[pid] = rk; });
  r.susp = {}; ROLE_KEYS.forEach(k => r.susp[k] = 20); r.susp[CASE.culprit] = 15;
  r.beat = 0; r.phase = "playing"; r.feed = []; r.aiCalls = 0; r.votes = {};
  // manda cada humano seu papel privado
  for (const p of r.players.values()) {
    const rk = r.roleOf[p.id];
    send(p.ws, { type: "role", role: CASE.roles[rk].name, roleKey: rk, objective: CASE.roles[rk].objective, isCulprit: rk === CASE.culprit });
  }
  broadcast(r, { type: "phase", phase: "playing", beat: 0, beats: CASE.beats });
  runBeat(r);
}

async function runBeat(r) {
  broadcast(r, { type: "status", text: "O Diretor está preparando os sussurros…" });
  const whispers = await generateWhispers(r);
  r.curWhispers = whispers;
  // sussurro PRIVADO pra cada humano (canal separado por jogador)
  for (const p of r.players.values()) {
    const rk = r.roleOf[p.id];
    send(p.ws, { type: "whisper", beat: r.beat, text: whispers[rk] });
  }
  // papéis de IA agem no feed público
  ROLE_KEYS.forEach(rk => {
    if (!r.assign[rk]) {
      const line = aiTableAction(rk, r.beat);
      r.feed.push({ who: CASE.roles[rk].name, text: line, ai: true });
      if (rk === "bruna") deflect(r);
    }
  });
  broadcast(r, { type: "feed", feed: r.feed.slice(-10), beat: r.beat, beats: CASE.beats, aiCalls: r.aiCalls });
  broadcast(r, { type: "phase", phase: "playing", beat: r.beat, beats: CASE.beats });
}
const AI_ACTIONS = {
  bruna: ["enxuga uma lágrima: não aguenta ver isso virar circo", "deixa escapar que o Diego 'sempre foi obcecado' pela Marina", "sugere que o Rafa andava estranho com dinheiro"],
  rafa: ["desconversa quando tocam no contrato", "diz que todo mundo ali tinha mais motivo que ele", "tenta puxar a Camila pro seu lado"],
  camila: ["ergue o celular: 'eu filmei a noite toda, viu?'", "solta uma indireta sobre 'documentos assinados'", "finge indiferença, mas observa tudo"],
  anderson: ["evita o olhar e murmura que só trabalha ali", "começa a falar da piscina e para no meio", "diz que viu 'um vulto' por volta de uma hora"],
  diego: ["jura que foi embora cedo", "se irrita com as acusações", "aponta o dedo pro Rafa"],
};
function aiTableAction(rk, beat) { const pool = AI_ACTIONS[rk] || ["observa em silêncio"]; return pool[Math.min(beat, pool.length - 1)]; }
function deflect(r) { const t = r.susp.diego <= r.susp.rafa ? "diego" : "rafa"; r.susp[t] = Math.min(100, r.susp[t] + 10); r.susp.bruna = Math.max(0, r.susp.bruna - 4); }

function playerAction(r, p, text) {
  r.feed.push({ who: p.name, text, ai: false });
  // efeito leve: acusar alguém pelo nome sobe a suspeita dele
  const low = text.toLowerCase();
  ROLE_KEYS.forEach(rk => { if (low.includes(CASE.roles[rk].name.toLowerCase())) r.susp[rk] = Math.min(100, r.susp[rk] + 8); });
  broadcast(r, { type: "feed", feed: r.feed.slice(-10), beat: r.beat, beats: CASE.beats, aiCalls: r.aiCalls });
}

function nextBeat(r) {
  if (r.phase !== "playing") return;
  r.beat++;
  if (r.beat >= CASE.beats) { startVote(r); return; }
  runBeat(r);
}
function startVote(r) { r.phase = "voting"; r.votes = {}; broadcast(r, { type: "vote_start", roles: ROLE_KEYS.map(k => ({ key: k, name: CASE.roles[k].name })) }); }
function castVote(r, p, targetRole) {
  if (r.phase !== "voting") return;
  r.votes[p.id] = targetRole;
  const humans = [...r.players.keys()];
  if (Object.keys(r.votes).length >= humans.length) resolve(r);
  else broadcast(r, { type: "status", text: `Votos: ${Object.keys(r.votes).length}/${humans.length}` });
}
function resolve(r) {
  r.phase = "over";
  const tally = {}; Object.values(r.votes).forEach(v => tally[v] = (tally[v] || 0) + 1);
  // soma suspeita como desempate/para preencher ausências
  let accused = ROLE_KEYS[0];
  ROLE_KEYS.forEach(k => { const score = (tally[k] || 0) * 1000 + r.susp[k]; const cur = (tally[accused] || 0) * 1000 + r.susp[accused]; if (score > cur) accused = k; });
  const correct = accused === CASE.culprit;
  broadcast(r, {
    type: "result", accused: CASE.roles[accused].name, correct,
    culprit: CASE.roles[CASE.culprit].name, aiCalls: r.aiCalls,
    truth: "Bruna devia a um agiota e desviava das publis da Marina. Confrontada na festa, empurrou Marina na piscina, pegou o celular e apagou a última story.",
  });
}

/* ---------- Cliente de teste (servido na raiz) ---------- */
const CLIENT = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Álibi — teste</title>
<style>body{margin:0;background:#0b0c0f;color:#eef0f4;font-family:system-ui,sans-serif;line-height:1.5}.w{max-width:560px;margin:0 auto;padding:18px}
h1{font-size:22px}.b{background:#e0a74e;color:#1a140a;border:none;border-radius:10px;padding:12px 16px;font-size:15px;font-weight:600;cursor:pointer}
.g{background:#1c1f26;border:1px solid #2a2e38;border-radius:10px;padding:10px 12px;color:#eef0f4;font-size:15px;width:100%;box-sizing:border-box;margin:6px 0}
.card{background:#15171c;border:1px solid #2a2e38;border-radius:12px;padding:14px;margin:10px 0}
.wh{background:#12161c;border-left:3px solid #e0a74e;padding:10px 12px;border-radius:0 10px 10px 0;margin:8px 0}
.f{border-top:1px solid #2a2e38;padding:8px 0;font-size:14px}.muted{color:#9aa0ad;font-size:13px}.hide{display:none}
.vote{display:block;width:100%;text-align:left;background:#1c1f26;border:1px solid #2a2e38;color:#eef0f4;border-radius:10px;padding:11px;margin:6px 0;cursor:pointer}</style></head>
<body><div class="w">
<h1>Álibi <span class="muted">· cliente de teste</span></h1>
<div id="join"><div class="card"><input class="g" id="name" placeholder="Seu nome"><button class="b" onclick="create()">Criar sala</button>
<div style="margin-top:12px"><input class="g" id="code" placeholder="Código da sala" style="text-transform:uppercase"><button class="b" onclick="join()">Entrar</button></div></div></div>
<div id="lobby" class="hide"><div class="card"><div>Sala: <b id="rc"></b> <span class="muted">(compartilhe o código)</span></div><div id="plist" class="muted"></div>
<button class="b" id="startBtn hide" onclick="start()" style="margin-top:10px">Começar (só o host)</button></div></div>
<div id="game" class="hide"><div class="card"><div class="muted">Seu papel secreto</div><div id="role"><b>—</b></div></div>
<div id="whisper" class="wh hide"></div>
<div class="card"><input class="g" id="act" placeholder="O que você faz/diz na mesa…"><button class="b" onclick="act()">Enviar ação</button>
<button class="b" id="next" onclick="next()" style="background:#2a2e38;color:#eef0f4;margin-left:6px">Próximo ato (host)</button></div>
<div class="card"><div class="muted">Na mesa</div><div id="feed"></div></div></div>
<div id="vote" class="hide"><div class="card"><div>Quem é o culpado?</div><div id="votes"></div></div></div>
<div id="result" class="hide"><div class="card" id="rbox"></div></div>
<p class="muted" id="status"></p>
</div><script>
let ws, you={host:false};
function wsurl(){return (location.protocol==="https:"?"wss://":"ws://")+location.host;}
function conn(cb){ws=new WebSocket(wsurl());ws.onopen=cb;ws.onmessage=e=>handle(JSON.parse(e.data));ws.onclose=()=>st("Conexão caiu. Recarregue.");}
function snd(o){ws.send(JSON.stringify(o));}
function st(t){document.getElementById('status').textContent=t;}
function show(id){['join','lobby','game','vote','result'].forEach(x=>document.getElementById(x).classList.toggle('hide',x!==id&&!(id==='game'&&(x==='vote'||x==='result'))));}
function create(){const n=document.getElementById('name').value||'Host';conn(()=>snd({type:'create',name:n}));}
function join(){const n=document.getElementById('name').value||'Jogador';const c=document.getElementById('code').value.toUpperCase();conn(()=>snd({type:'join',code:c,name:n}));}
function start(){snd({type:'start'});}
function act(){const t=document.getElementById('act').value.trim();if(t){snd({type:'action',text:t});document.getElementById('act').value='';}}
function next(){snd({type:'next'});}
function handle(m){
 if(m.type==='joined'){you.id=m.you;you.host=m.isHost;document.getElementById('rc').textContent=m.code;show('lobby');document.getElementById('next').style.display=you.host?'inline-block':'none';}
 if(m.type==='lobby'){document.getElementById('plist').textContent=m.players.map(p=>p.name+(p.isHost?' (host)':'')).join(', ');const sb=document.querySelector('#lobby .b[onclick="start()"]')||document.getElementById('startBtn');}
 if(m.type==='role'){document.getElementById('role').innerHTML='<b>'+m.role+'</b><div class="muted">'+m.objective+'</div>'+(m.isCulprit?'<div style="color:#d9524c">⚠ você é a culpada</div>':'');show('game');}
 if(m.type==='whisper'){const w=document.getElementById('whisper');w.textContent='🤫 '+m.text;w.classList.remove('hide');}
 if(m.type==='feed'){document.getElementById('feed').innerHTML=m.feed.map(f=>'<div class="f"><b>'+f.who+':</b> '+f.text+'</div>').join('');st('Ato '+(m.beat+1)+'/'+m.beats+' · IA: '+m.aiCalls+' chamadas');}
 if(m.type==='vote_start'){show('vote');document.getElementById('votes').innerHTML=m.roles.map(r=>'<button class="vote" onclick="sndVote(\\''+r.key+'\\')">'+r.name+'</button>').join('');}
 if(m.type==='result'){show('result');document.getElementById('rbox').innerHTML='<h3>'+(m.correct?'Culpada pega!':'A culpada escapou')+'</h3><p>O grupo votou em <b>'+m.accused+'</b>. A culpada era <b>'+m.culprit+'</b>.</p><p class="muted">'+m.truth+'</p><p class="muted">IA: '+m.aiCalls+' chamadas.</p>';}
 if(m.type==='status')st(m.text);
 if(m.type==='error')st('Erro: '+m.msg);
}
function sndVote(k){snd({type:'vote',target:k});st('Voto registrado.');}
</script></body></html>`;

/* ---------- HTTP + WebSocket ---------- */
const server = http.createServer((req, res) => {
  if (req.url === "/" || req.url === "/index.html") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(CLIENT); return; }
  if (req.url === "/health") { res.writeHead(200); res.end("ok"); return; }
  res.writeHead(404); res.end("not found");
});
const wss = new WebSocketServer({ server });
wss.on("connection", (ws) => {
  ws.id = crypto.randomUUID();
  ws.on("message", async (buf) => {
    let m; try { m = JSON.parse(buf.toString()); } catch { return; }
    try {
      if (m.type === "create") {
        const c = code4(); const r = { code: c, hostId: ws.id, players: new Map(), phase: "lobby" };
        r.players.set(ws.id, { id: ws.id, name: (m.name || "Host").slice(0, 20), ws });
        rooms.set(c, r); ws.roomCode = c;
        send(ws, { type: "joined", code: c, you: ws.id, isHost: true });
        broadcast(r, { type: "lobby", players: publicPlayers(r) });
      } else if (m.type === "join") {
        const r = room((m.code || "").toUpperCase());
        if (!r) return send(ws, { type: "error", msg: "Sala não encontrada" });
        if (r.phase !== "lobby") return send(ws, { type: "error", msg: "Partida já começou" });
        if (r.players.size >= ROLE_KEYS.length) return send(ws, { type: "error", msg: "Sala cheia" });
        r.players.set(ws.id, { id: ws.id, name: (m.name || "Jogador").slice(0, 20), ws }); ws.roomCode = r.code;
        send(ws, { type: "joined", code: r.code, you: ws.id, isHost: false });
        broadcast(r, { type: "lobby", players: publicPlayers(r) });
      } else if (m.type === "start") {
        const r = room(ws.roomCode); if (r && ws.id === r.hostId && r.phase === "lobby") startRoom(r);
      } else if (m.type === "action") {
        const r = room(ws.roomCode); const p = r && r.players.get(ws.id); if (r && p && r.phase === "playing") playerAction(r, p, String(m.text || "").slice(0, 200));
      } else if (m.type === "next") {
        const r = room(ws.roomCode); if (r && ws.id === r.hostId) nextBeat(r);
      } else if (m.type === "vote") {
        const r = room(ws.roomCode); const p = r && r.players.get(ws.id); if (r && p) castVote(r, p, m.target);
      }
    } catch (e) { console.error(e); send(ws, { type: "error", msg: "erro interno" }); }
  });
  ws.on("close", () => {
    const r = room(ws.roomCode); if (!r) return;
    r.players.delete(ws.id);
    if (r.players.size === 0) { rooms.delete(r.code); return; }
    if (ws.id === r.hostId) r.hostId = [...r.players.keys()][0];
    broadcast(r, { type: "lobby", players: publicPlayers(r) });
  });
});
server.listen(PORT, () => console.log("Álibi server on :" + PORT + " | IA: " + (AI_API_KEY ? AI_PROVIDER + "/" + AI_MODEL : "fallback (sem chave)")));
