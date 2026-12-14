// ManyChat próprio, VÁRIAS CONTAS — comentário com palavra-chave -> DM automática + resposta pública.
// Um app do Meta, um Worker, N contas do Instagram. Cada conta tem token, palavras e link próprios.
//
// Segredos (salvos com `wrangler secret put`):
//   APP_SECRET            chave secreta do app (valida a assinatura do webhook) — uma só
//   VERIFY_TOKEN          texto do webhook — um só
//   IG_TOKEN              token da @sua_conta
//
// Apps novos usam "login unificado": graph.facebook.com + token de usuário do sistema (não vence).

const API = (env) => `https://${env.GRAPH_HOST || "graph.facebook.com"}/${env.GRAPH || "v23.0"}`;
const RESP_PUB = ["Enviado na sua DM, confere lá! 💌", "Te mandei na DM, confere lá! 📩", "Já está na sua DM, confere lá! ✨"];

// ig: ID da conta (aparece em Casos de uso > API do Instagram > passo 2). Pode ser trocado no KV "contas" sem deploy.
const CONTAS_PADRAO = [
  {
    nome: "minha_loja",
    ig: "SEU_IG_USER_ID",
    segredo: "IG_TOKEN",
    regras: [
      {
        palavras: ["quero", "link", "preço", "eu quero"],
        cartao: {
          titulo: "Seu produto aqui",
          subtitulo: "Descrição curta da oferta.",
          imagem: "https://exemplo.com/capa.jpg",
          botao: "VER AGORA",
          url: "https://exemplo.com/?utm_source=ig&utm_medium=dm",
        },
        dm: "Oi! Aqui está o link que você pediu:\n👉 https://exemplo.com/?utm_source=ig&utm_medium=dm",
      },
    ],
  },
];

const norm = (s) => (s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
const casa = (texto, regra) => {
  if (regra.desligada) return false;
  const limpo = norm(texto).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  const t = " " + limpo + " ";
  if (regra.palavras.some((p) => t.includes(" " + norm(p) + " "))) return true;
  if (regra.regex && regra.regex.test(limpo)) return true;
  const curto = limpo.split(" ").filter(Boolean).length <= 4;
  return curto && (regra.curtas || []).some((p) => t.includes(" " + norm(p) + " "));
};

// Mensagem "bonitinha": cartão com foto + botão. Se o Meta recusar, cai para botão simples e depois texto.
function formatos(regra) {
  const c = regra.cartao, f = [];
  if (c) {
    f.push({ attachment: { type: "template", payload: { template_type: "generic", elements: [{ title: c.titulo.slice(0, 80), subtitle: c.subtitulo.slice(0, 80), image_url: c.imagem, default_action: { type: "web_url", url: c.url }, buttons: [{ type: "web_url", url: c.url, title: c.botao.slice(0, 20) }] }] } } });
    f.push({ attachment: { type: "template", payload: { template_type: "button", text: `${c.titulo}
${c.subtitulo}`.slice(0, 640), buttons: [{ type: "web_url", url: c.url, title: c.botao.slice(0, 20) }] } } });
  }
  f.push({ text: regra.dm });
  return f;
}

async function enviarDM(env, conta, recipient, regra) {
  for (const [i, message] of formatos(regra).entries()) {
    if (await post(env, conta, `${conta.ig}/messages`, { recipient, message })) { await contar(env, conta, `formato_${i}`); return true; }
  }
  return false;
}

async function contas(env) {
  const kv = env.KV && (await env.KV.get("contas", "json"));
  return Array.isArray(kv) && kv.length ? kv : CONTAS_PADRAO;
}
const tokenDe = (env, conta) => env[conta.segredo] || null;

async function post(env, conta, path, body) {
  const r = await fetch(`${API(env)}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenDe(env, conta)}` },
    body: JSON.stringify(body),
  });
  const txt = await r.text();
  if (!r.ok) {
    console.log("graph erro", conta.nome, path, r.status, txt.slice(0, 300));
    if (env.KV) await env.KV.put(`ultimo_erro:${conta.nome}`, `${new Date().toISOString()} ${path} ${r.status} ${txt.slice(0, 300)}`, { expirationTtl: 60 * 60 * 24 * 30 });
  }
  return r.ok;
}

async function assinaturaOk(req, raw, env) {
  const sig = req.headers.get("x-hub-signature-256") || "";
  if (!env.APP_SECRET || !sig.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.APP_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("") === sig.slice(7);
}

async function contar(env, conta, chave) {
  if (!env.KV) return;
  const k = `stat:${new Date().toISOString().slice(0, 10)}:${conta.nome}:${chave}`;
  await env.KV.put(k, String(parseInt((await env.KV.get(k)) || "0", 10) + 1), { expirationTtl: 60 * 60 * 24 * 120 });
}

// Nunca enviar nada para quem pediu para sair. Por @usuário ou id.
const BLOQUEADOS = new Set([]) // usuários bloqueados: preencha no deploy;

async function tratarComentario(env, conta, v) {
  const id = v.id, de = v.from && v.from.id;
  if (!id || !de || de === conta.ig) return; // ignora a própria conta
  if (BLOQUEADOS.has(de) || BLOQUEADOS.has((v.from.username || "").toLowerCase())) return;
  if (env.KV && (await env.KV.get(`c:${id}`))) return; // o Meta reenvia eventos
  const regra = conta.regras.find((r) => (!r.posts || r.posts.includes(v.media && v.media.id)) && casa(v.text, r));
  if (!regra) return;
  if (env.KV) await env.KV.put(`c:${id}`, "1", { expirationTtl: 60 * 60 * 24 * 8 });
  // Resposta privada: 1 por comentário, até 7 dias depois dele.
  const ok = await enviarDM(env, conta, { comment_id: id }, regra);
  await contar(env, conta, ok ? "dm_ok" : "dm_falha");
  // Lembra quem recebeu o kit: se a pessoa responder no direct, abre a janela de 24 h e ela entra no lembrete.
  if (ok && regra.followup && env.KV) await env.KV.put(`cm:${conta.nome}:${de}`, "1", { expirationTtl: 60 * 60 * 24 * 8 });
  if (ok && regra.resposta_publica && regra.resposta_publica.length) {
    await post(env, conta, `${id}/replies`, { message: regra.resposta_publica[Math.floor(Math.random() * regra.resposta_publica.length)] });
  }
}

async function tratarDM(env, conta, m) {
  // Pessoa escreveu no direct: dentro da janela de 24 h podemos responder.
  const de = m.sender && m.sender.id, txt = m.message && m.message.text;
  if (!de || !txt || de === conta.ig || m.message.is_echo) return;
  if (BLOQUEADOS.has(de)) return;
  const regra = conta.regras.find((r) => casa(txt, r));
  // Agenda o lembrete: conta a partir da ÚLTIMA mensagem da pessoa (a janela de 24 h do Meta é contada daí).
  const recebeuKit = env.KV && (await env.KV.get(`cm:${conta.nome}:${de}`));
  if (env.KV && (recebeuKit || (regra && regra.followup)) && !(await env.KV.get(`fs:${conta.nome}:${de}`))) {
    await env.KV.put(`fu:${conta.nome}:${de}`, String(Date.now()), { expirationTtl: 60 * 60 * 26 });
  }
  if (!regra) return;
  const ok = await enviarDM(env, conta, { id: de }, regra);
  await contar(env, conta, ok ? "direct_ok" : "direct_falha");
}

// Lembrete único, ~20 h depois da última mensagem da pessoa (antes de fechar a janela de 24 h). Máx. 1 a cada 7 dias.
const FOLLOWUP = {
  // minha_loja: "Oi! Conseguiu ver a oferta? Qualquer dúvida, me responde aqui.",
};
async function lembretes(env) {
  if (!env.KV) return;
  const agora = Date.now();
  for (const conta of await contas(env)) {
    const texto = FOLLOWUP[conta.nome];
    if (!texto || !tokenDe(env, conta)) continue;
    let cursor;
    do {
      const pg = await env.KV.list({ prefix: `fu:${conta.nome}:`, cursor });
      for (const k of pg.keys) {
        const ts = parseInt((await env.KV.get(k.name)) || "0", 10), idade = agora - ts;
        const de = k.name.slice(`fu:${conta.nome}:`.length);
        if (idade < 20 * 3600e3) continue; // ainda cedo
        await env.KV.delete(k.name);
        if (idade > 23 * 3600e3) { await contar(env, conta, "followup_perdido"); continue; } // janela quase fechada: não arrisca
        if (await env.KV.get(`fs:${conta.nome}:${de}`)) continue;
        const ok = await post(env, conta, `${conta.ig}/messages`, { recipient: { id: de }, message: { text: texto } });
        await env.KV.put(`fs:${conta.nome}:${de}`, "1", { expirationTtl: 60 * 60 * 24 * 7 });
        await contar(env, conta, ok ? "followup_ok" : "followup_falha");
      }
      cursor = pg.list_complete ? null : pg.cursor;
    } while (cursor);
  }
}

const PRIVACIDADE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Privacidade</title>
<body style="font-family:system-ui;max-width:640px;margin:40px auto;padding:0 16px;line-height:1.5">
<h1>Política de privacidade</h1>
<p>Este serviço responde automaticamente, por mensagem direta no Instagram, a quem comenta palavras-chave nos posts das nossas próprias contas. Usamos apenas o identificador do comentário e da conta que comentou, pelo tempo necessário para enviar a resposta (até 8 dias), para não enviar a mesma mensagem duas vezes. Não vendemos nem compartilhamos dados.</p>
<p>Na página do Desafio 5 Dias Sem Tela, quem quiser pode deixar o e-mail para receber o desafio e novidades do Kit Férias Sem Tela. Guardamos só o e-mail, a data e de onde a pessoa veio. Os e-mails são enviados pela Brevo (nossa ferramenta de envio); não vendemos nem compartilhamos com mais ninguém. Todo e-mail tem um link para sair da lista.</p>
<h2>Exclusão de dados</h2><p>Para pedir a exclusão, envie uma mensagem direta à conta com a palavra "EXCLUIR" (ou responda qualquer e-mail nosso pedindo a exclusão). Os registros de comentários expiram sozinhos em até 8 dias.</p></body>`;

// Captura de e-mail da página do desafio. Só aceita o nosso site; guarda no KV como lead:<email>.
const ORIGENS = ["https://exemplo.com"];
async function lead(req, env) {
  const origem = req.headers.get("Origin") || "";
  const cors = { "Access-Control-Allow-Origin": ORIGENS.includes(origem) ? origem : ORIGENS[0], "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type", Vary: "Origin" };
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST" || !ORIGENS.includes(origem)) return new Response("forbidden", { status: 403, headers: cors });
  let d;
  try { d = await req.json(); } catch { return new Response("json", { status: 400, headers: cors }); }
  const email = String(d.email || "").trim().toLowerCase().slice(0, 120);
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email) || d.site) return new Response("email", { status: 400, headers: cors }); // d.site = honeypot
  const k = `lead:${email}`;
  if (env.KV && !(await env.KV.get(k))) {
    await env.KV.put(k, JSON.stringify({ em: new Date().toISOString(), origem: String(d.origem || "").slice(0, 200), lista: "desafio5" }));
    const dia = new Date().toISOString().slice(0, 10);
    const s = `stat:${dia}:minha_loja:leads`;
    await env.KV.put(s, String(parseInt((await env.KV.get(s)) || "0", 10) + 1), { expirationTtl: 60 * 60 * 24 * 120 });
  }
  // Repassa ao formulário público do Brevo (lista "Desafio 5 Dias" #3) — dispara a sequência diária. Sem chave de API.
  try {
    const r = await fetch(BREVO_FORM + "?isAjax=1", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ EMAIL: email, email_address_check: "", locale: "pt" }) });
    if (!r.ok && env.KV) await env.KV.put("ultimo_erro:brevo", `${new Date().toISOString()} ${r.status} ${(await r.text()).slice(0, 200)}`);
  } catch (e) { if (env.KV) await env.KV.put("ultimo_erro:brevo", `${new Date().toISOString()} ${e}`); }
  return new Response("ok", { headers: cors });
}
const BREVO_FORM = "URL_DO_SEU_FORMULARIO_BREVO";

async function setup(env, url) {
  const dia = new Date().toISOString().slice(0, 10);
  const out = { app_secret: !!env.APP_SECRET, contas: [] };
  for (const c of await contas(env)) {
    const o = { nome: c.nome, ig: c.ig || null, token: !!tokenDe(env, c) };
    if (c.ig && o.token) {
      // inscreve a conta no webhook (idempotente)
      const r = await fetch(`${API(env)}/${c.ig}/subscribed_apps?subscribed_fields=comments,messages`, { method: "POST", headers: { Authorization: `Bearer ${tokenDe(env, c)}` } });
      o.inscrita = r.ok ? "sim" : `${r.status} ${(await r.text()).slice(0, 150)}`;
    }
    if (env.KV) {
      for (const k of ["eventos", "dm_ok", "dm_falha", "direct_ok", "direct_falha", "formato_0", "formato_1", "formato_2", "leads", "followup_ok", "followup_falha", "followup_perdido"]) o[k + "_hoje"] = (await env.KV.get(`stat:${dia}:${c.nome}:${k}`)) || "0";
      o.ultimo_erro = (await env.KV.get(`ultimo_erro:${c.nome}`)) || null;
    }
    out.contas.push(o);
  }
  // diagnóstico só leitura: /setup?k=..&conta=nome&get=caminho
  const g = url.searchParams.get("get"), cn = url.searchParams.get("conta");
  if (g && cn && !/access_token/i.test(g)) {
    const c = (await contas(env)).find((x) => x.nome === cn);
    if (c && tokenDe(env, c)) out.get = (await (await fetch(`${API(env)}/${g}`, { headers: { Authorization: `Bearer ${tokenDe(env, c)}` } })).text()).slice(0, 6000);
  }
  return Response.json(out);
}

export default {
  async scheduled(evt, env, ctx) {
    ctx.waitUntil(lembretes(env));
  },
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/privacidade" || url.pathname === "/exclusao-dados") {
      return new Response(PRIVACIDADE, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    if (url.pathname === "/setup") {
      if (!env.VERIFY_TOKEN || url.searchParams.get("k") !== env.VERIFY_TOKEN) return new Response("forbidden", { status: 403 });
      return setup(env, url);
    }
    // Reenvio manual protegido (04/12): /enviar?k=..&conta=nome&palavra=kit&comment=<id> ou &para=<igsid>
    if (url.pathname === "/enviar") {
      if (!env.VERIFY_TOKEN || url.searchParams.get("k") !== env.VERIFY_TOKEN) return new Response("forbidden", { status: 403 });
      const c = (await contas(env)).find((x) => x.nome === url.searchParams.get("conta"));
      const regra = c && c.regras.find((r) => casa(url.searchParams.get("palavra") || "", r));
      const cm = url.searchParams.get("comment"), para = url.searchParams.get("para");
      if (!c || !regra || (!cm && !para)) return Response.json({ ok: false, erro: "conta/palavra/destino" });
      // Só os formatos bonitos (cartão, depois botão); nunca cai pro texto puro aqui.
      let ok = false, fmt = null;
      for (const [i, message] of formatos(regra).slice(0, 2).entries()) {
        if (await post(env, c, `${c.ig}/messages`, { recipient: cm ? { comment_id: cm } : { id: para }, message })) { ok = true; fmt = i; break; }
      }
      return Response.json({ ok, fmt, ultimo_erro: env.KV ? await env.KV.get(`ultimo_erro:${c.nome}`) : null });
    }
    if (url.pathname === "/lead") return lead(req, env);
    if (url.pathname !== "/webhook") return new Response("ok");

    if (req.method === "GET") {
      const ok = url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === env.VERIFY_TOKEN;
      return ok ? new Response(url.searchParams.get("hub.challenge")) : new Response("forbidden", { status: 403 });
    }
    if (req.method !== "POST") return new Response("method", { status: 405 });

    const raw = await req.text();
    if (!(await assinaturaOk(req, raw, env))) return new Response("assinatura", { status: 401 });
    let body;
    try { body = JSON.parse(raw); } catch { return new Response("json", { status: 400 }); }

    const lista = await contas(env);
    const tarefas = [];
    for (const e of body.entry || []) {
      const conta = lista.find((c) => c.ig && c.ig === String(e.id)); // entry.id = conta do Instagram que recebeu
      if (!conta || !tokenDe(env, conta)) { console.log("evento de conta não configurada", e.id); continue; }
      tarefas.push(contar(env, conta, "eventos"));
      for (const c of e.changes || []) if (c.field === "comments" && c.value) tarefas.push(tratarComentario(env, conta, c.value));
      for (const m of e.messaging || []) tarefas.push(tratarDM(env, conta, m));
    }
    await Promise.allSettled(tarefas);
    return new Response("EVENT_RECEIVED");
  },
};
