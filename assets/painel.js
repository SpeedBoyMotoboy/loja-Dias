// Loja Dias: PAINEL DE VENDAS (16/12, Luan: "bem didático, simples, ver preço, ganho e vendas").
// 3 abas: Resumo (quanto entrou e quanto sobrou), Pedidos (o que fazer agora + ganho de cada um), Preços (preço x custo de cada peça).
// Vendas: Firestore vendas/{txid}, só a conta da loja lê (regras). Custo da Real: assets/custos.bin, CIFRADO
// (o repositório é público). A chave vem uma vez pelo link painel.html#chave=... e fica guardada só neste aparelho.
// Tudo que veio do celular do cliente é NÃO confiável: todo texto passa por esc().
const C = window.LOJA.config, P = window.LOJA.produtos, CID = C.cidades || [], IND = C.ind;
const DEMO = ["localhost", "127.0.0.1"].includes(location.hostname) && /[?&]demo=1/.test(location.search);  // teste no computador, pedidos de mentira
const box = document.querySelector("#painel");
const brl = v => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const pct = v => (Number(v) || 0).toLocaleString("pt-BR", { maximumFractionDigits: 0 }) + "%";
const esc = s => String(s ?? "").replace(/[<>&"']/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" }[c]));
const so = s => String(s ?? "").replace(/\D/g, "");
const r2 = v => Math.round(v * 100) / 100;
const PROD = new Map(P.map(p => [p.sku, p]));
const okRef = r => typeof r === "string" && /^[A-Z0-9]{3,12}$/.test(r);
// Custo do motoboy por viagem (cenário 26/11, mín–máx) e Luan: quase sempre vão 2 pedidos por viagem. É ESTIMATIVA.
const MOTOBOY = { "vila-velha": [25, 35], vitoria: [25, 40], cariacica: [35, 55], serra: [50, 70], viana: [50, 70] };
const motoboyEst = o => { if (o.entrega === "retirada") return 0; const m = MOTOBOY[o.cliente && o.cliente.cidade]; return m ? (m[0] + m[1]) / 2 / 2 : 0; };

const ETAPAS = { novo: "Esperando Pix", pix_caiu: "Pix caiu", saiu: "Saiu com motoboy", entregue: "Entregue", troca: "Troca", cancelado: "Cancelado" };
const COR = { novo: "#C62828", pix_caiu: "#1565C0", saiu: "#EF6C00", entregue: "#2E7D32", troca: "#6A1B9A", cancelado: "#616161" };
const PAGOS = ["pix_caiu", "saiu", "entregue", "troca"];
const pago = o => PAGOS.includes(o.status) || (!!o.pago_em && o.status !== "cancelado");

let CUSTO = null, CUSTO_DATA = "", VENDAS = [], aba = "resumo", periodo = "7", filtroPed = "fazer", busca = "", filtroPreco = "todas", ordem = "ganho_desc", mostrar = 60;
let auth = null, db = null, FS = null, parar = null;

// ---------- custo da Real (arquivo cifrado) ----------
function b64u(s) { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); }
async function sha(...partes) {
  const n = partes.reduce((a, p) => a + p.length, 0), u = new Uint8Array(n); let k = 0;
  for (const p of partes) { u.set(p, k); k += p.length; }
  return new Uint8Array(await crypto.subtle.digest("SHA-256", u));
}
async function abrirCustos() {
  const m = location.hash.match(/chave=([A-Za-z0-9_-]{40,})/);
  if (m) { try { localStorage.setItem("ld_chave", m[1]); } catch (e) {} history.replaceState(null, "", location.pathname + location.search); }
  let ch = ""; try { ch = localStorage.getItem("ld_chave") || ""; } catch (e) {}
  if (!ch) return "sem_chave";
  try {
    const key = b64u(ch), r = await fetch("assets/custos.bin", { cache: "no-store" });
    if (!r.ok) return "sem_arquivo";
    const buf = new Uint8Array(await r.arrayBuffer()), nonce = buf.slice(0, 16), conf = buf.slice(16, 24), dado = buf.slice(24);
    const ok = (await sha(key, new TextEncoder().encode("loja-dias-ok"))).slice(0, 8);
    if (ok.some((b, i) => b !== conf[i])) return "chave_errada";
    const blocos = Math.ceil(dado.length / 32), ks = await Promise.all(Array.from({ length: blocos }, (_, i) => sha(key, nonce, new Uint8Array([i >>> 24, (i >>> 16) & 255, (i >>> 8) & 255, i & 255]))));
    const out = new Uint8Array(dado.length);
    for (let i = 0; i < dado.length; i++) out[i] = dado[i] ^ ks[i >> 5][i & 31];
    const j = JSON.parse(new TextDecoder().decode(out));
    CUSTO = new Map(Object.entries(j.c)); CUSTO_DATA = j.gerado || "";
    return "ok";
  } catch (e) { return "chave_errada"; }
}
const custoDe = sku => { const c = CUSTO && CUSTO.get(String(sku)); return c ? c[0] : null; };
const estoqueDe = sku => { const c = CUSTO && CUSTO.get(String(sku)); return c ? c[1] : null; };

// ---------- conta de cada pedido ----------
function conta(o) {
  const itens = Array.isArray(o.itens) ? o.itens.filter(i => i && typeof i === "object") : [];
  let subCat = 0, custo = 0, semCusto = false, baseInd = 0;
  const linhas = itens.map(i => {
    const p = PROD.get(String(i.sku)), q = Math.max(0, Math.min(99, Number(i.qtd) | 0)), c = custoDe(i.sku);
    const preco = p ? p.preco : Number(i.preco) || 0;
    subCat += preco * q; if (p && p.ind) baseInd += preco * q;
    if (c == null) semCusto = true; else custo += c * q;
    return { sku: String(i.sku), nome: p ? p.nome : String(i.nome || "peça"), q, preco, custo: c };
  });
  const cid = CID.find(c => c.slug === (o.cliente && o.cliente.cidade));
  const freteCat = o.entrega === "retirada" || !cid ? 0 : (subCat >= (cid.gratis_acima || Infinity) ? 0 : cid.normal);
  const total = Number(o.total) || 0;
  const frete = typeof o.frete === "number" ? o.frete : freteCat;
  const pecas = r2(Math.max(0, total - frete));  // o que o cliente pagou pelas peças (já com desconto)
  const comissao = okRef(o.ref) && IND ? r2(baseInd * IND.comissao) : 0;
  const moto = motoboyEst(o);
  const ganhoPecas = r2(pecas - custo - comissao);
  return { linhas, total, frete, pecas, custo: r2(custo), comissao, moto, ganhoPecas, ganho: r2(ganhoPecas + frete - moto), semCusto: semCusto || !CUSTO, cidade: cid ? cid.nome : (o.entrega === "retirada" ? "Retirada" : "") };
}

// ---------- período ----------
const dataDe = o => o.criado && o.criado.toDate ? o.criado.toDate() : (o.criado instanceof Date ? o.criado : null);
function noPeriodo(o) {
  const d = dataDe(o); if (!d) return periodo === "hoje" || periodo === "tudo";
  const h = new Date(); h.setHours(0, 0, 0, 0);
  if (periodo === "hoje") return d >= h;
  if (periodo === "mes") return d.getMonth() === h.getMonth() && d.getFullYear() === h.getFullYear();
  if (periodo === "tudo") return true;
  const ini = new Date(h); ini.setDate(ini.getDate() - (Number(periodo) - 1)); return d >= ini;
}
const PERIODOS = [["hoje", "Hoje"], ["7", "7 dias"], ["30", "30 dias"], ["mes", "Este mês"], ["tudo", "Tudo"]];
const NOME_PER = { hoje: "hoje", 7: "nos últimos 7 dias", 30: "nos últimos 30 dias", mes: "neste mês", tudo: "desde o começo" };

// ---------- tela ----------
const fmt = d => d ? d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "agora";
const chip = s => `<span class="vchip" style="background:${COR[s] || "#616161"}">${esc(ETAPAS[s] || s)}</span>`;
const aviso = () => CUSTO ? "" : `<p class="valerta">Sem o custo da Real neste aparelho, o ganho não aparece. Abra uma vez o link do painel que o Claude mandou no chat (ele tem a chave).</p>`;

function desenhar() {
  const abas = [["resumo", "📊 Resumo"], ["pedidos", "📦 Pedidos"], ["precos", "🏷️ Preços"]];
  const esperando = VENDAS.filter(o => o.status === "novo").length;
  document.title = (esperando ? `(${esperando}) ` : "") + "Painel | Loja Dias";
  box.innerHTML = `<nav class="vabas">${abas.map(([k, t]) => `<button class="${k === aba ? "on" : ""}" data-aba="${k}">${t}${k === "pedidos" && esperando ? ` <b class="vbolha">${esperando}</b>` : ""}</button>`).join("")}</nav>
  <div id="vcorpo">${aba === "resumo" ? resumo() : aba === "pedidos" ? pedidos() : precos()}</div>
  <p class="note vrodape">${auth && auth.currentUser ? `Entrou como ${esc(auth.currentUser.email)} · <button class="vlink" id="vsair">Sair</button> · ` : ""}<a href="admin.html">Tela antiga de pedidos</a>${CUSTO_DATA ? ` · custos da Real de ${esc(CUSTO_DATA)}` : ""}</p>`;
  const sb = document.querySelector("#vsair"); if (sb) sb.onclick = () => FS && FS.signOut(auth);
  const bi = document.querySelector("#vbusca");
  if (bi) bi.oninput = () => { busca = bi.value; mostrar = 60; const pos = bi.selectionStart; desenhar(); const n = document.querySelector("#vbusca"); n.focus(); n.setSelectionRange(pos, pos); };
}

function resumo() {
  const doPer = VENDAS.filter(noPeriodo);
  const pagos = doPer.filter(pago), espera = doPer.filter(o => o.status === "novo"), canc = doPer.filter(o => o.status === "cancelado");
  const cs = pagos.map(o => ({ o, k: conta(o) }));
  const soma = f => r2(cs.reduce((a, x) => a + f(x.k), 0));
  const entrou = soma(k => k.total), custo = soma(k => k.custo), frete = soma(k => k.frete), moto = soma(k => k.moto), com = soma(k => k.comissao), ganho = soma(k => k.ganho);
  const media = pagos.length ? ganho / pagos.length : 0;
  // por dia (gráfico)
  const dias = periodo === "hoje" ? 1 : periodo === "7" ? 7 : periodo === "30" ? 30 : periodo === "mes" ? new Date().getDate() : Math.min(60, Math.max(7, (() => { const ds = pagos.map(dataDe).filter(Boolean); if (!ds.length) return 7; return Math.ceil((Date.now() - Math.min(...ds)) / 864e5) + 1; })()));
  const barras = [];
  for (let i = dias - 1; i >= 0; i--) {
    const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i);
    const nx = new Date(d); nx.setDate(nx.getDate() + 1);
    const ds = cs.filter(x => { const t = dataDe(x.o); return t && t >= d && t < nx; });
    barras.push({ d, v: ds.reduce((a, x) => a + x.k.total, 0), g: ds.reduce((a, x) => a + x.k.ganho, 0), n: ds.length });
  }
  // mais vendidas e cidades
  const top = new Map(), cid = new Map();
  for (const { o, k } of cs) {
    for (const l of k.linhas) { const t = top.get(l.sku) || { nome: l.nome, q: 0, g: 0 }; t.q += l.q; t.g += l.custo == null ? 0 : (l.preco - l.custo) * l.q; top.set(l.sku, t); }
    const c = cid.get(k.cidade || "?") || { n: 0, v: 0, g: 0 }; c.n++; c.v += k.total; c.g += k.ganho; cid.set(k.cidade || "?", c);
  }
  const tops = [...top.values()].sort((a, b) => b.q - a.q || b.g - a.g).slice(0, 10);
  const cids = [...cid.entries()].sort((a, b) => b[1].v - a[1].v);
  return `<div class="vper">${PERIODOS.map(([k, t]) => `<button class="${k === periodo ? "on" : ""}" data-per="${k}">${t}</button>`).join("")}</div>
  ${aviso()}
  ${espera.length ? `<button class="valerta vbtn" data-aba="pedidos">⏳ ${espera.length} pedido${espera.length > 1 ? "s" : ""} esperando o Pix (${brl(espera.reduce((a, o) => a + (Number(o.total) || 0), 0))}). Ainda não contam como venda. Toque para ver.</button>` : ""}
  <div class="vtiles">
    <div class="vtile"><span>Vendas ${esc(NOME_PER[periodo])}</span><b>${pagos.length}</b><small>pedidos com Pix recebido</small></div>
    <div class="vtile"><span>Dinheiro que entrou</span><b>${brl(entrou)}</b><small>soma dos Pix</small></div>
    <div class="vtile verde"><span>Seu ganho</span><b>${CUSTO ? brl(ganho) : "—"}</b><small>o que sobra no bolso</small></div>
    <div class="vtile"><span>Ganho por pedido</span><b>${CUSTO ? brl(media) : "—"}</b><small>média</small></div>
  </div>
  <section class="vbox"><h2>Para onde foi o dinheiro</h2>
    <div class="vconta">
      <div><span>💰 Entrou (Pix dos clientes)</span><b>${brl(entrou)}</b></div>
      <div class="menos"><span>🛒 Peças compradas na Real</span><b>− ${CUSTO ? brl(custo) : "?"}</b></div>
      <div class="menos"><span>🏍️ Motoboy <small>(estimado: metade da viagem por pedido)</small></span><b>− ${brl(moto)}</b></div>
      ${com ? `<div class="menos"><span>🤝 Comissão de indicação</span><b>− ${brl(com)}</b></div>` : ""}
      <div class="total"><span>✅ Sobrou para você</span><b>${CUSTO ? brl(ganho) : "?"}</b></div>
    </div>
    <p class="note">O frete que o cliente pagou (${brl(frete)}) já está dentro do "Entrou". O custo do motoboy é estimativa (Vitória e Vila Velha ~R$ 15, Cariacica ~R$ 22, Serra e Viana ~R$ 30 por pedido). Pedido cancelado ou esperando Pix não entra na conta${canc.length ? ` (${canc.length} cancelado${canc.length > 1 ? "s" : ""})` : ""}.</p>
  </section>
  ${dias > 1 ? `<section class="vbox"><h2>Vendas por dia</h2>${grafico(barras)}<p class="note"><i class="leg az"></i> vendido &nbsp; <i class="leg vd"></i> ganho</p></section>` : ""}
  <section class="vbox"><h2>Peças que mais vendem</h2>${tops.length ? `<table class="vtab"><tr><th>Peça</th><th>Qtd</th><th>Ganho</th></tr>${tops.map(t => `<tr><td>${esc(t.nome)}</td><td>${t.q}</td><td>${CUSTO ? brl(t.g) : "—"}</td></tr>`).join("")}</table>` : `<p class="note">Nenhuma venda paga ${esc(NOME_PER[periodo])}.</p>`}</section>
  <section class="vbox"><h2>Vendas por cidade</h2>${cids.length ? `<table class="vtab"><tr><th>Cidade</th><th>Pedidos</th><th>Vendido</th><th>Ganho</th></tr>${cids.map(([n, c]) => `<tr><td>${esc(n)}</td><td>${c.n}</td><td>${brl(c.v)}</td><td>${CUSTO ? brl(c.g) : "—"}</td></tr>`).join("")}</table>` : `<p class="note">Nada ainda.</p>`}</section>`;
}

function grafico(b) {
  const W = 320, H = 130, max = Math.max(1, ...b.map(x => x.v)), bw = W / b.length;
  const barras = b.map((x, i) => {
    const hv = x.v / max * (H - 18), hg = Math.max(0, x.g) / max * (H - 18), xx = i * bw;
    return `<g><title>${x.d.toLocaleDateString("pt-BR")}: ${x.n} venda(s), ${brl(x.v)} vendido, ${brl(x.g)} ganho</title>
      <rect x="${xx + bw * .12}" y="${H - 14 - hv}" width="${bw * .76}" height="${hv}" rx="2" fill="#002776"/>
      <rect x="${xx + bw * .3}" y="${H - 14 - hg}" width="${bw * .4}" height="${hg}" rx="2" fill="#2E7D32"/></g>`;
  }).join("");
  const rot = b.map((x, i) => (b.length <= 8 || i % Math.ceil(b.length / 7) === 0 || i === b.length - 1) ? `<text x="${i * bw + bw / 2}" y="${H - 2}" font-size="9" text-anchor="middle" fill="#666">${x.d.getDate()}/${x.d.getMonth() + 1}</text>` : "").join("");
  return `<svg class="vgraf" viewBox="0 0 ${W} ${H}" role="img" aria-label="Vendas por dia">${barras}${rot}<text x="2" y="10" font-size="9" fill="#666">máx ${brl(max)}</text></svg>`;
}

// ---------- pedidos ----------
function proximo(o) {
  if (!["novo", "pix_caiu", "saiu"].includes(o.status)) return null;
  const saiu = o.status === "saiu" || (Array.isArray(o.historico) && o.historico.some(h => h && h.s === "saiu"));
  if (o.entrega === "retirada") return pago(o) ? "entregue" : "pix_caiu";
  return !pago(o) ? "pix_caiu" : !saiu ? "saiu" : "entregue";
}
const BOTAO = { pix_caiu: "✓ O Pix caiu no banco", saiu: "🏍️ Saiu com o motoboy", entregue: "✓ Foi entregue" };
const FAZER = { pix_caiu: "Veja no app do banco se o Pix caiu. Print do cliente não vale.", saiu: "Pix recebido. Compre as peças na Real e mande o motoboy.", entregue: "Quando chegar no cliente, marque entregue." };
const GRUPOS = { fazer: ["novo", "pix_caiu", "saiu", "troca"], feitos: ["entregue"], cancelados: ["cancelado"], todos: Object.keys(ETAPAS) };

function pedidos() {
  const de = g => VENDAS.filter(o => GRUPOS[g].includes(o.status));
  const fs = [["fazer", "Para fazer"], ["feitos", "Entregues"], ["cancelados", "Cancelados"], ["todos", "Todos"]];
  let vis = de(filtroPed);
  if (filtroPed === "fazer") vis = vis.slice().reverse();  // mais antigo primeiro
  return `<div class="vper">${fs.map(([k, t]) => `<button class="${k === filtroPed ? "on" : ""}" data-fped="${k}">${t} (${de(k).length})</button>`).join("")}</div>
  ${aviso()}
  ${vis.map(cartao).join("") || `<p class="vvazio">${filtroPed === "fazer" ? "Nenhum pedido para fazer agora. 👍" : "Nenhum pedido aqui."}</p>`}`;
}

function cartao(o) {
  const k = conta(o), cli = o.cliente || {}, tel = so(cli.telefone), nx = proximo(o);
  const wa = tel.length >= 10 ? `https://wa.me/55${tel.replace(/^55(?=\d{10,11}$)/, "")}` : "";
  return `<article class="vped" data-id="${esc(o.txid)}">
  <div class="vtopo">${chip(o.status)}<span class="note">${fmt(dataDe(o))} · ${esc(k.cidade)}</span></div>
  <div class="vnome"><b>${esc(cli.nome) || "(sem nome)"}</b><b>${brl(k.total)}</b></div>
  <table class="vtab vit">${k.linhas.map(l => `<tr><td>${l.q}x ${esc(l.nome)}</td><td>${brl(l.preco * l.q)}</td></tr>`).join("")}
    <tr><td>Frete</td><td>${brl(k.frete)}</td></tr></table>
  ${CUSTO ? `<div class="vganho"><span>Seu ganho neste pedido</span><b>${brl(k.ganho)}</b><small>Peças ${brl(k.pecas)} − Real ${brl(k.custo)}${k.comissao ? ` − comissão ${brl(k.comissao)}` : ""} + frete ${brl(k.frete)} − motoboy ~${brl(k.moto)}</small></div>` : ""}
  ${nx ? `<p class="vfazer">${esc(FAZER[nx])}</p><button class="btn vgrande" data-st="${nx}">${BOTAO[nx]}</button>` : ""}
  <div class="vacoes">${wa ? `<a class="btn wa" href="${wa}" target="_blank" rel="noopener">WhatsApp do cliente</a>` : ""}${o.status === "novo" ? `<button class="btn ghost" data-st="cancelado">Cancelar</button>` : ""}</div>
</article>`;
}

async function mudar(id, st) {
  const o = VENDAS.find(v => v.txid === id); if (!o || !ETAPAS[st] || st === o.status) return;
  if (st === "pix_caiu" && !confirm("O Pix apareceu no app do banco da loja? (print do cliente não vale)")) return;
  if (st === "cancelado" && !confirm("Cancelar este pedido?")) return;
  const hist = (Array.isArray(o.historico) ? o.historico : []).concat([{ s: st, em: new Date() }]).slice(-40);
  if (DEMO) { o.status = st; o.historico = hist; if (st === "pix_caiu") o.pago_em = new Date(); return desenhar(); }
  const b = FS.writeBatch(db), up = { status: st, historico: hist, atualizado: FS.serverTimestamp() };
  // igual à tela antiga: 6º pedido com frete grátis conta 1 pedido pago no cliente com conta, só na primeira vez
  if (st === "pix_caiu" && !o.pago_em) {
    up.pago_em = FS.serverTimestamp();
    if (o.uid && typeof o.uid === "string") {
      try { if ((await FS.getDoc(FS.doc(db, "clientes", o.uid))).exists()) b.update(FS.doc(db, "clientes", o.uid), { pedidos_pagos: FS.increment(1) }); } catch (e) {}
    }
  }
  b.update(FS.doc(db, "vendas", id), up);
  try { await b.commit(); } catch (e) { alert("Não salvou. Confira a internet e tente de novo."); desenhar(); }
}

// ---------- preços ----------
function precos() {
  if (!CUSTO) return aviso() + `<p class="note">Sem a chave, esta aba só mostra o preço do site.</p>` + listaPrecos(P.map(p => ({ p, c: null, g: null, m: null, e: null })));
  const todas = P.map(p => { const c = custoDe(p.sku), g = c == null ? null : r2(p.preco - c); return { p, c, g, m: c ? g / p.preco * 100 : null, e: estoqueDe(p.sku) }; });
  const comC = todas.filter(x => x.g != null), baixo = comC.filter(x => x.g < 8);
  const media = comC.length ? comC.reduce((a, x) => a + x.g, 0) / comC.length : 0;
  return `<div class="vtiles">
    <div class="vtile"><span>Peças no site</span><b>${P.length}</b><small>${P.filter(p => p.tipo === "moto").length} de moto</small></div>
    <div class="vtile verde"><span>Ganho médio por peça</span><b>${brl(media)}</b><small>preço − custo na Real</small></div>
    <div class="vtile"><span>Ganho abaixo de R$ 8</span><b>${baixo.length}</b><small>só vendem junto com outra peça</small></div>
  </div>` + listaPrecos(todas);
}
function listaPrecos(todas) {
  const b = busca.trim().toLowerCase();
  const fs = [["todas", "Todas"], ["moto", "Moto"], ["carro", "Carro"], ["kit", "Kits"], ["baixo", "Ganho baixo"]];
  let l = todas.filter(x => filtroPreco === "todas" || (filtroPreco === "baixo" ? x.g != null && x.g < 8 : filtroPreco === "kit" ? x.p.categoria === "kit" : x.p.tipo === filtroPreco));
  if (b) l = l.filter(x => [x.p.nome, x.p.nome_real, x.p.sku, x.p.marca].join(" ").toLowerCase().includes(b));
  const ord = { ganho_desc: (a, z) => (z.g ?? -1e9) - (a.g ?? -1e9), ganho_asc: (a, z) => (a.g ?? 1e9) - (z.g ?? 1e9), preco_desc: (a, z) => z.p.preco - a.p.preco, preco_asc: (a, z) => a.p.preco - z.p.preco, nome: (a, z) => a.p.nome.localeCompare(z.p.nome, "pt-BR") };
  l.sort(ord[ordem]);
  return `<input id="vbusca" type="search" placeholder="🔎 Buscar peça, moto ou código" value="${esc(busca)}">
  <div class="vper">${fs.map(([k, t]) => `<button class="${k === filtroPreco ? "on" : ""}" data-fpreco="${k}">${t}</button>`).join("")}</div>
  <label class="vord">Ordem: <select id="vordem">${[["ganho_desc", "Maior ganho"], ["ganho_asc", "Menor ganho"], ["preco_desc", "Mais cara"], ["preco_asc", "Mais barata"], ["nome", "Nome A-Z"]].map(([k, t]) => `<option value="${k}"${k === ordem ? " selected" : ""}>${t}</option>`).join("")}</select></label>
  <p class="note">${l.length} peça${l.length === 1 ? "" : "s"}</p>
  ${l.slice(0, mostrar).map(({ p, c, g, m, e }) => `<div class="vpreco">
    <a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.nome)}</a><small class="mono">${esc(p.sku)} · ${esc(p.marca)}${e != null ? ` · Real tem ${e}` : ""}</small>
    <div class="vpnums"><span>Vende<b>${brl(p.preco)}</b></span><span>Paga na Real<b>${c == null ? "—" : brl(c)}</b></span><span class="${g == null ? "" : g < 8 ? "ruim" : "bom"}">Ganha<b>${g == null ? "—" : brl(g)}</b>${m == null ? "" : `<em>${pct(m)} do preço</em>`}</span></div>
  </div>`).join("")}
  ${l.length > mostrar ? `<button class="btn ghost vgrande" id="vmais">Mostrar mais ${Math.min(60, l.length - mostrar)}</button>` : ""}`;
}

// ---------- cliques ----------
box.addEventListener("click", e => {
  const t = e.target.closest("button,a"); if (!t) return;
  if (t.dataset.aba) { aba = t.dataset.aba; busca = ""; mostrar = 60; return desenhar(); }
  if (t.dataset.per) { periodo = t.dataset.per; return desenhar(); }
  if (t.dataset.fped) { filtroPed = t.dataset.fped; return desenhar(); }
  if (t.dataset.fpreco) { filtroPreco = t.dataset.fpreco; mostrar = 60; return desenhar(); }
  if (t.id === "vmais") { mostrar += 60; return desenhar(); }
  const card = t.closest(".vped");
  if (t.dataset.st && card) { t.disabled = true; return mudar(card.dataset.id, t.dataset.st); }
});
box.addEventListener("change", e => { if (e.target.id === "vordem") { ordem = e.target.value; desenhar(); } });

// ---------- entrar ----------
const dentroDeApp = /; wv\)|FBAN|FBAV|Instagram|Line\/|WhatsApp|GSA\//i.test(navigator.userAgent);
const MSG = {
  "auth/popup-closed-by-user": "A janela do Google fechou antes de terminar. Toque de novo em Entrar.",
  "auth/cancelled-popup-request": "Toque só uma vez em Entrar e espere a janela do Google.",
  "auth/network-request-failed": "Sem internet. Confira a conexão e tente de novo.",
  "auth/unauthorized-domain": "Este endereço não está liberado no login. Abra por lojadias.com.br/painel.html.",
  "auth/web-storage-unsupported": "Este navegador bloqueia o login. Abra no Chrome.",
  "auth/operation-not-supported-in-this-environment": "Este navegador bloqueia o login. Abra no Chrome."
};
function telaEntrar(erro) {
  const link = location.href.split("#")[0];
  box.innerHTML = `<div class="vlogin"><h2>Entrar no painel</h2>
    <p>Use a <b>conta Google da loja</b>. Outras contas não abrem as vendas.</p>
    ${dentroDeApp ? `<p class="valerta">Você abriu dentro de outro app. O Google não deixa entrar por aqui.</p>
      <a class="btn vgrande" href="intent://${esc(link.replace(/^https?:\/\//, ""))}#Intent;scheme=https;package=com.android.chrome;end">Abrir no Chrome</a>` : ""}
    <button class="btn vgrande" id="vlogin">Entrar com Google</button>
    ${erro ? `<p class="valerta">${esc(erro)}</p>` : ""}
    <p class="note">Dica: no celular, Chrome › ⋮ › Adicionar à tela inicial. Fica um ícone do painel.</p></div>`;
  document.querySelector("#vlogin").onclick = async e => {
    e.target.disabled = true; e.target.textContent = "Abrindo o Google…";
    const pv = new FS.GoogleAuthProvider(); pv.setCustomParameters({ prompt: "select_account" });
    try { await FS.signInWithPopup(auth, pv); }
    catch (err) {
      if (err && err.code === "auth/popup-blocked") { try { return await FS.signInWithRedirect(auth, pv); } catch (e2) { err = e2; } }
      telaEntrar(MSG[err && err.code] || `Não deu para entrar (${String(err && err.code || "erro").replace("auth/", "")}). Mande um print para o Claude.`);
    }
  };
}
function telaSemAcesso(u) {
  box.innerHTML = `<div class="vlogin"><h2>Essa conta não é da loja</h2><p>Você entrou com <b>${esc(u && u.email)}</b>. As vendas só abrem com a conta Google da loja.</p>
    <button class="btn vgrande" id="vtroca">Entrar com outra conta</button></div>`;
  document.querySelector("#vtroca").onclick = async () => { await FS.signOut(auth); telaEntrar(); };
}

function demo() {  // só no computador de teste (localhost ?demo=1)
  const ag = Date.now(), sk = P.filter(p => p.tipo === "moto" && p.categoria !== "kit").slice(0, 40), cs = ["vitoria", "vila-velha", "serra", "cariacica", "viana"];
  const st = ["entregue", "entregue", "entregue", "saiu", "pix_caiu", "novo", "cancelado", "entregue", "novo", "entregue"];
  VENDAS = Array.from({ length: 26 }, (_, i) => {
    const a = sk[i % sk.length], b = sk[(i * 7 + 3) % sk.length], itens = [{ sku: a.sku, qtd: 1 + (i % 2) }].concat(i % 3 ? [] : [{ sku: b.sku, qtd: 1 }]);
    const sub = itens.reduce((s, x) => s + PROD.get(x.sku).preco * x.qtd, 0), c = CID.find(x => x.slug === cs[i % 5]), fr = sub >= c.gratis_acima ? 0 : c.normal;
    return { txid: "LDDEMO" + String(i).padStart(4, "0"), criado: new Date(ag - i * 0.9 * 864e5 - i * 3e6), status: st[i % st.length], origem: "site", entrega: "motoboy", pagamento: "pix",
      cliente: { nome: ["João Silva", "Maria <b>Souza</b>", "Pedro", "Ana Paula", "Carlos"][i % 5], telefone: "27999990000", endereco: "Rua Teste, 10", cidade: c.slug }, itens, sub, frete: fr, total: r2(sub + fr), ...(i % 4 === 0 ? { ref: "AMIGO1" } : {}) };
  });
  desenhar();
}

(async () => {
  const est = await abrirCustos();
  if (est === "chave_errada") console.warn("painel: chave do custo não bate com o arquivo");
  if (DEMO) return demo();
  const [A, AC, AU, F] = await Promise.all([
    import("https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js"), import("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-check.js"),
    import("https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js"), import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js")]);
  FS = { ...AU, ...F };
  const app = A.initializeApp(C.firebase);
  if (C.appcheck) AC.initializeAppCheck(app, { provider: new AC.ReCaptchaEnterpriseProvider(C.appcheck), isTokenAutoRefreshEnabled: true });
  auth = AU.getAuth(app); db = F.getFirestore(app);
  AU.getRedirectResult(auth).catch(err => telaEntrar(MSG[err && err.code] || "Não deu para entrar. Tente de novo."));
  AU.onAuthStateChanged(auth, u => {
    if (parar) { parar(); parar = null; }
    if (!u) return telaEntrar();
    box.innerHTML = `<p class="note">Carregando vendas…</p>`;
    parar = F.onSnapshot(F.query(F.collection(db, "vendas"), F.orderBy("criado", "desc"), F.limit(1000)), snap => {
      VENDAS = snap.docs.map(d => ({ ...d.data(), txid: d.id }));
      if (document.activeElement && document.activeElement.id === "vbusca") return;  // não atrapalha quem está digitando
      desenhar();
    }, err => (err && err.code === "permission-denied") ? telaSemAcesso(u) : (box.innerHTML = `<p class="valerta">Não deu para carregar as vendas. Confira a internet e recarregue a página.</p>`));
  });
})();
