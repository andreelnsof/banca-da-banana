import { SUPABASE_URL, SUPABASE_ANON_KEY, NOME_DA_BANCA } from "./config.js";
import { criarBackendDemo } from "./backend-demo.js";
import { gerarPixCopiaECola } from "./pix.js";
import { qrDataUrl } from "./vendor/qrcode.js";

/* =====================================================================
   Estado global
   ===================================================================== */
let api = null;
let vendedor = null;            // {id, email} quando logado
let geracao = 0;                // invalida telas assíncronas antigas
let limpar = [];                // funções de limpeza da tela atual
let pararAvisos = null;
let naoVistos = 0;
const ouvintesVendedor = new Set();
const codigosCriadosAqui = new Set();
const autoDetectar = new Set(); // ids de fotos recém-enviadas
const app = document.getElementById("app");

/* =====================================================================
   Utilidades
   ===================================================================== */
function h(tag, props, ...filhos) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const f of filhos.flat(Infinity)) {
    if (f == null || f === false) continue;
    el.append(f instanceof Node ? f : document.createTextNode(String(f)));
  }
  return el;
}

const store = {
  get(k, padrao) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : padrao; } catch { return padrao; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const brl = (v) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : "id-" + Date.now() + "-" + Math.random().toString(16).slice(2));
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

function dataHora(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}
function haQuanto(iso) {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "agora";
  if (m < 60) return `há ${m} min`;
  if (m < 24 * 60) return `há ${Math.floor(m / 60)} h`;
  return dataHora(iso);
}
function falta(iso) {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "0:00";
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  if (hh >= 24) return dataHora(iso);
  return hh ? `${hh}h ${String(mm).padStart(2, "0")}min` : `${mm}:${String(ss).padStart(2, "0")}`;
}
function paraInputLocal(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const deInputLocal = (v) => (v ? new Date(v).toISOString() : null);

function estadoSessao(s) {
  if (s.status !== "aberta") return "encerrada";
  if (s.expira_em && new Date(s.expira_em).getTime() < Date.now()) return "vencida";
  return "aberta";
}
const ROTULO_SESSAO = { aberta: "Aberta", encerrada: "Encerrada", vencida: "Validade vencida" };
const ROTULO_PALMA = { disponivel: "Disponível", reservada: "Reservada", vendida: "Vendida" };
const ROTULO_TICKET = { pendente: "Pendente", pago: "Pago", entregue: "Entregue", cancelado: "Cancelado", expirado: "Expirado" };
const ROTULO_METODO = { pix: "Pix", na_hora: "Pagar na hora" };

/* ---- telefone e entrega */
function soDigitos(t) { return String(t || "").replace(/\D/g, ""); }
function telValido(t) { const d = soDigitos(t); return d.length === 10 || d.length === 11 || ((d.length === 12 || d.length === 13) && d.startsWith("55")); }
function mascaraTel(v) {
  let d = soDigitos(v);
  if (d.length > 11 && d.startsWith("55")) d = d.slice(2);
  d = d.slice(0, 11);
  if (d.length <= 2) return d ? `(${d}` : "";
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}
const fmtTel = (t) => (t ? mascaraTel(t) : "");
function linkMapa(lat, lng) { return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`; }
function fmtJanela(ini, fim) {
  if (!ini && !fim) return "";
  const base = new Date(ini || fim);
  const hoje = new Date(); const amanha = new Date(Date.now() + 86400000);
  const mesmoDia = (a, b) => a.toDateString() === b.toDateString();
  const dia = mesmoDia(base, hoje) ? "Hoje" : mesmoDia(base, amanha) ? "Amanhã"
    : base.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" });
  const hm = (iso) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  if (ini && fim) return `${dia}, ${hm(ini)}–${hm(fim)}`;
  return ini ? `${dia}, a partir das ${hm(ini)}` : `${dia}, até ${hm(fim)}`;
}
const temEntrega = (t) => !!(t.entrega_endereco || t.entrega_lat != null || t.entrega_inicio || t.entrega_fim);

/** Bloco opcional de entrega no formulário de reserva. */
function blocoEntrega(salvo = {}) {
  let loc = null; // {lat, lng, precisao}
  const endereco = h("textarea", { rows: "2", maxlength: "300", placeholder: "Rua, número, bairro e ponto de referência" }, salvo.endereco || "");
  const statusLoc = h("div", { class: "status-loc" });
  const btLoc = h("button", { class: "btn btn-pequeno", type: "button", onclick: pegarLocal }, "📍 Usar minha localização");
  const hojeStr = paraInputLocal(new Date().toISOString()).slice(0, 10);
  const data = h("input", { type: "date", min: hojeStr, value: hojeStr, "aria-label": "Dia da entrega" });
  const de = h("input", { type: "time", step: "900", "aria-label": "A partir de" });
  const ate = h("input", { type: "time", step: "900", "aria-label": "Até" });
  const atalho = (txt, diasMais, a, b) => h("button", { class: "chip-palma chip-pequeno", type: "button", onclick: () => {
    data.value = paraInputLocal(new Date(Date.now() + diasMais * 86400000).toISOString()).slice(0, 10); de.value = a; ate.value = b;
  } }, txt);

  function desenharLoc() {
    trocar(statusLoc, loc ? h("span", {}, `✓ Localização anexada (±${Math.round(loc.precisao)} m) · `,
      h("a", { href: linkMapa(loc.lat, loc.lng), target: "_blank", rel: "noopener" }, "ver no mapa"), " · ",
      h("button", { class: "link", type: "button", onclick: () => { loc = null; desenharLoc(); } }, "remover")) : "");
    btLoc.hidden = !!loc;
  }
  function pegarLocal() {
    if (!navigator.geolocation) { statusLoc.textContent = "Este navegador não compartilha localização. Descreva o endereço acima."; return; }
    btLoc.disabled = true; btLoc.textContent = "Localizando…";
    navigator.geolocation.getCurrentPosition(
      (p) => { loc = { lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6), precisao: p.coords.accuracy || 0 }; btLoc.disabled = false; btLoc.textContent = "📍 Usar minha localização"; desenharLoc(); },
      () => { btLoc.disabled = false; btLoc.textContent = "📍 Usar minha localização"; statusLoc.textContent = "Não foi possível pegar a localização. Descreva o endereço acima."; },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
  }

  const el = h("details", { class: "entrega" },
    h("summary", {}, h("strong", {}, "🚚 Quero receber por entrega"), h("small", {}, "opcional")),
    h("div", { class: "entrega-corpo" },
      h("label", { class: "campo" }, h("span", {}, "Endereço"), endereco),
      h("div", {}, btLoc, statusLoc),
      h("div", { class: "campo" }, h("span", {}, "Horário em que pode receber"),
        h("div", { class: "janela" }, data, h("span", {}, "das"), de, h("span", {}, "às"), ate),
        h("div", { class: "lista-chips" }, atalho("Hoje à tarde", 0, "14:00", "17:00"), atalho("Hoje à noite", 0, "18:00", "20:00"), atalho("Amanhã cedo", 1, "08:00", "11:00")))));

  function ler() {
    if (!el.open) return {};
    const r = { endereco: endereco.value.trim() || null, lat: loc?.lat ?? null, lng: loc?.lng ?? null, entrega_inicio: null, entrega_fim: null };
    if ((de.value || ate.value) && !data.value) throw new Error("Escolha o dia da entrega.");
    if (de.value) r.entrega_inicio = new Date(`${data.value}T${de.value}`).toISOString();
    if (ate.value) r.entrega_fim = new Date(`${data.value}T${ate.value}`).toISOString();
    if (r.entrega_inicio && r.entrega_fim && r.entrega_fim <= r.entrega_inicio) throw new Error("O horário final da entrega precisa ser depois do inicial.");
    const ref = r.entrega_fim || r.entrega_inicio;
    if (ref && new Date(ref).getTime() < Date.now()) throw new Error("Esse horário de entrega já passou.");
    if (!r.endereco && r.lat == null) throw new Error("Para entrega, informe o endereço ou use sua localização.");
    return r;
  }
  desenharLoc();
  return { el, ler };
}

/** Resumo da entrega (ticket e painel). */
function infoEntrega(t, compacto = false) {
  if (!temEntrega(t)) return null;
  return h("div", { class: "info-entrega" + (compacto ? " compacto" : "") },
    h("strong", {}, "🚚 Entrega"),
    t.entrega_inicio || t.entrega_fim ? h("span", { class: "janela-txt" }, fmtJanela(t.entrega_inicio, t.entrega_fim)) : null,
    t.entrega_endereco ? h("span", {}, t.entrega_endereco) : null,
    t.entrega_lat != null ? h("a", { href: linkMapa(t.entrega_lat, t.entrega_lng), target: "_blank", rel: "noopener" }, "📍 Abrir localização no mapa") : null);
}

/** replaceChildren que ignora null/false/"" (evita aparecer "null" na tela). */
function trocar(el, ...nos) {
  el.replaceChildren(...nos.flat(Infinity).filter((n) => n != null && n !== false && n !== ""));
}

function pill(texto, tipo) { return h("span", { class: `pill pill-${tipo}` }, texto); }

function linkCliente(id) {
  return location.href.split("#")[0] + "#/s/" + id;
}
function linkWhats(tel, texto) {
  let d = String(tel || "").replace(/\D/g, "");
  if (!d) return null;
  if (d.length <= 11) d = "55" + d;
  return `https://wa.me/${d}?text=${encodeURIComponent(texto)}`;
}

async function copiar(texto, aviso = "Copiado!") {
  try { await navigator.clipboard.writeText(texto); toast(aviso, "ok"); }
  catch {
    const t = h("textarea", { style: { position: "fixed", opacity: "0" } }); t.value = texto;
    document.body.append(t); t.select();
    try { document.execCommand("copy"); toast(aviso, "ok"); } catch { toast("Não consegui copiar. Selecione e copie manualmente.", "erro"); }
    t.remove();
  }
}

/* ---- toast */
function toast(msg, tipo = "info", acao) {
  let box = document.getElementById("toasts");
  if (!box) { box = h("div", { id: "toasts", "aria-live": "polite" }); document.body.append(box); }
  const el = h("div", { class: `toast toast-${tipo}` }, h("span", {}, msg),
    acao ? h("button", { class: "toast-acao", onclick: () => { acao.fn(); el.remove(); } }, acao.texto) : null);
  box.append(el);
  setTimeout(() => el.classList.add("sai"), tipo === "novo" ? 9000 : 3500);
  setTimeout(() => el.remove(), tipo === "novo" ? 9500 : 4000);
}

/* ---- modal */
function modal(titulo, corpo, { aoFechar } = {}) {
  const fundo = h("div", { class: "modal-fundo", onclick: (e) => { if (e.target === fundo) fechar(); } });
  const caixa = h("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": titulo },
    h("div", { class: "modal-cab" }, h("h2", {}, titulo), h("button", { class: "fechar", "aria-label": "Fechar", onclick: () => fechar() }, "×")),
    corpo);
  fundo.append(caixa);
  document.body.append(fundo);
  document.body.classList.add("travado");
  const esc = (e) => { if (e.key === "Escape") fechar(); };
  document.addEventListener("keydown", esc);
  function fechar() {
    if (!fundo.isConnected) return;
    fundo.remove();
    document.removeEventListener("keydown", esc);
    if (!document.querySelector(".modal-fundo")) document.body.classList.remove("travado");
    aoFechar && aoFechar();
  }
  return fechar;
}
function fecharModais() {
  document.querySelectorAll(".modal-fundo").forEach((m) => m.remove());
  document.body.classList.remove("travado");
}
function confirmar(titulo, texto, ok = "Confirmar", perigo = false) {
  return new Promise((res) => {
    let resposta = false;
    const fechar = modal(titulo, h("div", { class: "modal-corpo" },
      h("p", {}, texto),
      h("div", { class: "linha-botoes" },
        h("button", { class: "btn", onclick: () => fechar() }, "Voltar"),
        h("button", { class: perigo ? "btn btn-perigo" : "btn btn-primario", onclick: () => { resposta = true; fechar(); } }, ok))),
      { aoFechar: () => res(resposta) });
  });
}

/* ---- recorte de uma palma dentro da foto */
function recorte(fotoUrl, palma, larg, alt) {
  const img = h("img", { src: fotoUrl, alt: `Palma ${palma.rotulo}`, draggable: "false" });
  const box = h("div", { class: "recorte" }, img);
  const aplicar = (W, H) => {
    box.style.aspectRatio = `${(palma.w * W) / (palma.h * H)}`;
    Object.assign(img.style, {
      width: `${100 / palma.w}%`, height: `${100 / palma.h}%`,
      left: `${(-palma.x / palma.w) * 100}%`, top: `${(-palma.y / palma.h) * 100}%`,
    });
  };
  if (larg && alt) aplicar(larg, alt);
  else { aplicar(1, 1); img.addEventListener("load", () => aplicar(img.naturalWidth, img.naturalHeight)); }
  return box;
}

/* ---- imagens: reduz antes de enviar */
async function prepararImagem(file) {
  const max = api.modo === "demo" ? 1100 : 1600;
  let fonte;
  try { fonte = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch {
    fonte = new Image(); fonte.src = URL.createObjectURL(file); await fonte.decode();
  }
  const W = fonte.width, H = fonte.height, k = Math.min(1, max / Math.max(W, H));
  const c = h("canvas", { width: Math.round(W * k), height: Math.round(H * k) });
  c.getContext("2d").drawImage(fonte, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", api.modo === "demo" ? 0.78 : 0.85));
  return { blob, largura: c.width, altura: c.height };
}

/* ---- avisos sonoros / notificações para o vendedor */
let audioCtx = null;
document.addEventListener("pointerdown", () => {
  if (!audioCtx) { try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch {} }
}, { once: true });
function bip() {
  try {
    const ctx = audioCtx || (audioCtx = new (window.AudioContext || window.webkitAudioContext)());
    [0, 0.18].forEach((t, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = i ? 1046 : 784; o.type = "sine";
      g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.16);
      o.connect(g).connect(ctx.destination); o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.18);
    });
  } catch {}
}
function atualizarBadge() {
  const b = document.getElementById("badge-vendedor");
  if (b) { b.textContent = naoVistos ? String(naoVistos) : ""; b.hidden = !naoVistos; }
  document.title = (naoVistos ? `(${naoVistos}) ` : "") + NOME_DA_BANCA;
}
async function avisarNovaReserva(t) {
  const palma = await api.getPalma(t.palma_id).catch(() => null);
  const rot = palma?.rotulo || "Palma";
  naoVistos++; atualizarBadge();
  const texto = `${rot} reservada por ${t.comprador_nome} · ${ROTULO_METODO[t.metodo]} · ${brl(t.valor)}`;
  toast("🍌 Nova reserva! " + texto, "novo", { texto: "Ver", fn: () => { location.hash = `#/vendedor/s/${t.sessao_id}/tickets`; } });
  bip();
  try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch {}
  try {
    if ("Notification" in window && Notification.permission === "granted")
      new Notification("🍌 Nova reserva — " + t.codigo, { body: texto, tag: t.codigo });
  } catch {}
}
function iniciarAvisosVendedor() {
  if (pararAvisos) { pararAvisos(); pararAvisos = null; }
  if (!vendedor) return;
  pararAvisos = api.subscribeVendedor((e) => setTimeout(() => {
    const naAreaVendedor = location.hash.startsWith("#/vendedor");
    if (e.tipo === "ticket_novo" && !codigosCriadosAqui.has(e.ticket.codigo)) {
      if (naAreaVendedor) avisarNovaReserva(e.ticket);
      else { naoVistos++; atualizarBadge(); }
    }
    ouvintesVendedor.forEach((fn) => fn(e));
  }, 0));
}

/* ---- "meus tickets" (comprador) */
function guardarMeuTicket(t) {
  const lista = store.get("banana-meus-tickets", []).filter((x) => x.codigo !== t.codigo);
  lista.unshift(t);
  store.set("banana-meus-tickets", lista.slice(0, 50));
}

/* =====================================================================
   Roteador
   ===================================================================== */
function render(...nos) { trocar(app, ...nos); }
function vivo(g) { return g === geracao; }

function marcarNav(sec) {
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("ativo", a.dataset.nav === sec));
}

async function rota() {
  limpar.forEach((f) => { try { f(); } catch {} });
  limpar = [];
  fecharModais();
  const g = ++geracao;
  const partes = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const sec = partes[0] === "vendedor" ? "vendedor" : partes[0] === "meus" || partes[0] === "t" ? "meus" : "comprar";
  marcarNav(sec);
  window.scrollTo(0, 0);
  render(h("div", { class: "carregando" }, h("span", { class: "spinner" }), "Carregando…"));
  try {
    if (!partes.length) return await telaInicio(g);
    if (partes[0] === "s" && partes[1]) return await telaSessao(g, partes[1]);
    if (partes[0] === "t" && partes[1] && partes[2]) return await telaTicket(g, partes[1], partes[2]);
    if (partes[0] === "meus") return await telaMeusTickets(g);
    if (partes[0] === "vendedor") {
      if (!vendedor) return telaLogin(g);
      if (partes[1] === "nova") return telaNovaSessao(g);
      if (partes[1] === "s" && partes[2]) return await telaVendedorSessao(g, partes[2], partes[3] || "palmas");
      return await telaPainel(g);
    }
    render(vazio("Página não encontrada.", h("a", { class: "btn", href: "#/" }, "Voltar ao início")));
  } catch (e) {
    console.error(e);
    if (vivo(g)) render(vazio("Algo deu errado: " + e.message, h("button", { class: "btn", onclick: rota }, "Tentar de novo")));
  }
}

function vazio(texto, ...extra) {
  return h("div", { class: "vazio" }, h("div", { class: "vazio-icone" }, "🍌"), h("p", {}, texto), ...extra);
}

/* =====================================================================
   COMPRADOR — lista de vendas abertas
   ===================================================================== */
async function telaInicio(g) {
  const sessoes = (await api.listSessions()).filter((s) => estadoSessao(s) === "aberta");
  if (!vivo(g)) return;
  const cards = sessoes.map((s) => {
    const disp = s.palmas_status.filter((x) => x === "disponivel").length;
    return h("a", { class: "card-sessao", href: `#/s/${s.id}` },
      s.capa_url ? h("div", { class: "capa", style: { backgroundImage: `url("${encodeURI(s.capa_url)}")` } }) : h("div", { class: "capa capa-vazia" }, "🍌"),
      h("div", { class: "card-info" },
        h("h3", {}, s.titulo),
        h("p", { class: "mudo" }, `${brl(s.preco_padrao)} por palma`, s.expira_em ? ` · até ${dataHora(s.expira_em)}` : ""),
        h("p", {}, disp ? pill(`${disp} disponíve${disp > 1 ? "is" : "l"}`, "verde") : pill("Esgotado", "cinza"))));
  });
  render(
    h("section", { class: "hero" },
      h("h1", {}, NOME_DA_BANCA),
      h("p", {}, "Escolha sua palma na foto, reserve na hora e pague por Pix ou na retirada.")),
    sessoes.length ? h("div", { class: "grade" }, cards) : vazio("Nenhuma venda aberta agora. Volte mais tarde!"));
}

/* =====================================================================
   COMPRADOR — sessão com fotos e palmas clicáveis
   ===================================================================== */
async function telaSessao(g, id) {
  await api.liberarVencidas().catch(() => {});
  let dados = await api.getSession(id);
  if (!vivo(g)) return;
  if (!dados) return render(vazio("Essa venda não existe mais.", h("a", { class: "btn", href: "#/" }, "Ver vendas abertas")));

  let reservaAberta = null; // {palmaId, avisar()}
  const refs = { camadas: new Map() };

  const titulo = h("h1", {});
  const descricao = h("p", { class: "mudo" });
  const chips = h("div", { class: "chips" });
  const banner = h("div", {});
  const resumo = h("div", { class: "resumo" });
  const listaDisp = h("div", { class: "lista-chips" });
  const meus = h("div", {});

  const fotosEls = dados.fotos.map((f) => {
    const camada = h("div", { class: "camada" });
    refs.camadas.set(f.id, camada);
    return h("figure", { class: "foto" },
      h("div", { class: "palco" }, h("img", { src: f.url, alt: "Foto das bananas", loading: "lazy", draggable: "false" }), camada));
  });

  function atualizar() {
    const { sessao, palmas, fotos } = dados;
    const est = estadoSessao(sessao);
    const aberta = est === "aberta";
    titulo.textContent = sessao.titulo;
    descricao.textContent = sessao.descricao || "";
    trocar(chips, ...[
      pill(ROTULO_SESSAO[est], aberta ? "verde" : "cinza"),
      h("span", { class: "chip" }, `${brl(sessao.preco_padrao)} por palma`),
      sessao.expira_em ? h("span", { class: "chip" }, `Válido até ${dataHora(sessao.expira_em)}`) : null,
      aberta && sessao.minutos_reserva > 0 && sessao.pix_chave ? h("span", { class: "chip" }, `Pix: ${sessao.minutos_reserva} min para pagar`) : null,
      h("span", { class: "chip" }, sessao.entrega_ativa !== false ? "🚚 Retirada ou entrega" : "Só retirada")].filter(Boolean));
    trocar(banner, aberta ? "" : h("div", { class: "aviso aviso-cinza" },
      est === "vencida" ? "A validade deste lote terminou. Não é mais possível reservar." : "Esta venda foi encerrada pelo vendedor."));

    const n = (st) => palmas.filter((p) => p.status === st).length;
    trocar(resumo, 
      h("strong", {}, `${n("disponivel")} de ${palmas.length}`), " palmas disponíveis",
      n("reservada") ? ` · ${n("reservada")} reservadas` : "", n("vendida") ? ` · ${n("vendida")} vendidas` : "");

    for (const f of fotos) {
      const camada = refs.camadas.get(f.id);
      if (!camada) continue;
      trocar(camada, ...palmas.filter((p) => p.foto_id === f.id).map((p) => {
        const livre = p.status === "disponivel" && aberta;
        return h("button", {
          class: `caixa st-${p.status}${livre ? "" : " travada"}`,
          style: { left: p.x * 100 + "%", top: p.y * 100 + "%", width: p.w * 100 + "%", height: p.h * 100 + "%" },
          "aria-label": `${p.rotulo}: ${ROTULO_PALMA[p.status]}${p.status === "disponivel" ? ", " + brl(p.preco) : ""}`,
          disabled: !livre,
          onclick: () => abrirReserva(p, f),
        },
        h("span", { class: "rot" }, p.rotulo),
        p.status !== "disponivel" ? h("span", { class: "selo" }, p.status === "vendida" ? "Vendida" : "🔒 Reservada") : null);
      }));
    }

    const livres = palmas.filter((p) => p.status === "disponivel").sort((a, b) => a.rotulo.localeCompare(b.rotulo, "pt", { numeric: true }));
    trocar(listaDisp, ...(aberta && livres.length ? livres.map((p) =>
      h("button", { class: "chip-palma", onclick: () => abrirReserva(p, fotos.find((f) => f.id === p.foto_id)) }, `${p.rotulo} · ${brl(p.preco)}`))
      : [h("p", { class: "mudo" }, aberta ? "Todas as palmas já foram reservadas." : "—")]));

    const meusAqui = store.get("banana-meus-tickets", []).filter((t) => t.sessao_id === id);
    trocar(meus, meusAqui.length ? h("div", { class: "bloco" },
      h("h3", {}, "Seus tickets nesta venda"),
      h("div", { class: "lista-chips" }, meusAqui.map((t) => h("a", { class: "chip-palma chip-ticket", href: `#/t/${t.codigo}/${t.token}` }, `🎟 ${t.codigo} · ${t.rotulo}`)))) : "");

    if (reservaAberta) {
      const p = palmas.find((x) => x.id === reservaAberta.palmaId);
      if (!p || p.status !== "disponivel" || !aberta) reservaAberta.avisar();
    }
  }

  function abrirReserva(palma, foto) {
    const comprador = store.get("banana-comprador", {});
    const erroEl = h("p", { class: "erro", role: "alert" });
    const nome = h("input", { name: "nome", required: true, maxlength: "60", autocomplete: "name", placeholder: "Seu nome", value: comprador.nome || "" });
    const tel = h("input", { name: "tel", type: "tel", inputmode: "tel", maxlength: "16", required: true, autocomplete: "tel", placeholder: "(92) 99999-9999", value: mascaraTel(comprador.telefone || ""), oninput: (e) => { e.target.value = mascaraTel(e.target.value); } });
    const aceitaEntrega = dados.sessao.entrega_ativa !== false;
    const entrega = aceitaEntrega ? blocoEntrega(comprador) : null;
    const temPix = !!dados.sessao.pix_chave;
    const opcao = (valor, tituloOp, sub, marcado) => h("label", { class: "opcao" },
      h("input", { type: "radio", name: "metodo", value: valor, checked: marcado }),
      h("span", {}, h("strong", {}, tituloOp), h("small", {}, sub)));
    const botao = h("button", { class: "btn btn-primario btn-grande", type: "submit" }, `Reservar ${palma.rotulo} · ${brl(palma.preco)}`);
    const form = h("form", { class: "modal-corpo form", novalidate: true, onsubmit: enviar },
      h("div", { class: "reserva-topo" },
        recorte(foto.url, palma, foto.largura, foto.altura),
        h("div", {}, h("div", { class: "rot-grande" }, palma.rotulo), h("div", { class: "preco" }, brl(palma.preco)),
          dados.sessao.minutos_reserva > 0 && temPix ? h("p", { class: "mudo pequeno" }, `No Pix, a palma fica guardada por ${dados.sessao.minutos_reserva} min até o pagamento.`) : null)),
      h("label", { class: "campo" }, h("span", {}, "Nome"), nome),
      h("label", { class: "campo" }, h("span", {}, "WhatsApp"), tel, h("small", {}, "O ticket fica ligado a este número. O vendedor usa para combinar com você.")),
      entrega ? entrega.el : h("p", { class: "mudo pequeno" }, "Esta venda é só para retirada na banca."),
      h("fieldset", { class: "opcoes" }, h("legend", {}, "Como vai pagar?"),
        temPix ? opcao("pix", "Pix agora", "Gera o QR Code e o Copia e Cola", true) : null,
        opcao("na_hora", "Pagar na hora", aceitaEntrega ? "Dinheiro, cartão ou Pix na retirada ou na entrega" : "Dinheiro, cartão ou Pix na retirada", !temPix)),
      erroEl, botao);
    const fechar = modal("Reservar palma", form, { aoFechar: () => { reservaAberta = null; } });
    reservaAberta = {
      palmaId: palma.id,
      avisar() {
        erroEl.textContent = "Ops! Alguém acabou de reservar essa palma. Escolha outra.";
        botao.disabled = true;
      },
    };
    setTimeout(() => (nome.value ? botao : nome).focus(), 50);

    async function enviar(e) {
      e.preventDefault();
      erroEl.textContent = "";
      if (!nome.value.trim()) { erroEl.textContent = "Informe seu nome."; nome.focus(); return; }
      if (!telValido(tel.value)) { erroEl.textContent = "Informe seu WhatsApp com DDD, ex.: (92) 99123-4567."; tel.focus(); return; }
      let dadosEntrega = {};
      try { dadosEntrega = entrega ? entrega.ler() : {}; } catch (err) { erroEl.textContent = err.message; return; }
      const metodo = form.querySelector("input[name=metodo]:checked").value;
      botao.disabled = true; botao.textContent = "Reservando…";
      try {
        store.set("banana-comprador", { nome: nome.value.trim(), telefone: soDigitos(tel.value), endereco: dadosEntrega.endereco || comprador.endereco || "" });
        const r = await api.reservar(palma.id, { nome: nome.value.trim(), telefone: soDigitos(tel.value), metodo, ...dadosEntrega });
        guardarMeuTicket({ codigo: r.codigo, token: r.token, sessao_id: id, rotulo: palma.rotulo, titulo: dados.sessao.titulo, criado_em: new Date().toISOString() });
        if (vendedor && dados.sessao.vendedor_id === vendedor.id) codigosCriadosAqui.add(r.codigo);
        reservaAberta = null;
        fechar();
        location.hash = `#/t/${r.codigo}/${r.token}`;
      } catch (err) {
        erroEl.textContent = err.message;
        botao.disabled = false; botao.textContent = `Reservar ${palma.rotulo} · ${brl(palma.preco)}`;
        recarregar();
      }
    }
  }

  async function recarregar() {
    const novo = await api.getSession(id).catch(() => null);
    if (!novo || !vivo(g)) return;
    const fotosMudaram = novo.fotos.map((f) => f.id).join() !== dados.fotos.map((f) => f.id).join();
    dados = novo;
    if (fotosMudaram) return rota();
    atualizar();
  }

  let pendente = null;
  limpar.push(api.subscribeSessao(id, () => { clearTimeout(pendente); pendente = setTimeout(recarregar, 150); }));
  const relogio = setInterval(recarregar, 60000); // libera reservas vencidas / validade
  limpar.push(() => clearInterval(relogio));

  render(
    h("a", { class: "voltar", href: "#/" }, "← Vendas abertas"),
    h("section", { class: "cab-sessao" }, titulo, descricao, chips),
    banner,
    h("div", { class: "legenda" },
      h("span", {}, h("i", { class: "q q-disp" }), "Disponível — toque para reservar"),
      h("span", {}, h("i", { class: "q q-res" }), "Reservada"),
      h("span", {}, h("i", { class: "q q-vend" }), "Vendida")),
    resumo,
    h("div", { class: "fotos" }, fotosEls.length ? fotosEls : vazio("O vendedor ainda não publicou fotos.")),
    h("div", { class: "bloco" }, h("h3", {}, "Palmas disponíveis"), listaDisp),
    meus);
  atualizar();
}

/* =====================================================================
   COMPRADOR — ticket
   ===================================================================== */
async function telaTicket(g, codigo, token) {
  let t = await api.verTicket(codigo, token);
  if (!vivo(g)) return;
  guardarMeuTicket({ codigo: t.codigo, token, sessao_id: t.sessao.id, rotulo: t.palma.rotulo, titulo: t.sessao.titulo, criado_em: t.criado_em });

  const area = h("div", {});
  let ultimoStatus = null;
  const contador = h("span", { class: "contador" });

  function montar() {
    ultimoStatus = t.status;
    const pendente = t.status === "pendente";
    const statusTxt = {
      pendente: t.metodo === "pix" ? "Aguardando pagamento" : temEntrega(t) ? "Reservado — pague na entrega" : "Reservado — pague na retirada",
      pago: "Pagamento confirmado", entregue: "Entregue", cancelado: "Cancelado", expirado: "Reserva expirada",
    }[t.status];
    const tipo = { pendente: "amarelo", pago: "verde", entregue: "verde", cancelado: "cinza", expirado: "cinza" }[t.status];

    let pagamento = null;
    if (pendente && t.metodo === "pix") {
      let copia = null, erroPix = null;
      try {
        copia = gerarPixCopiaECola({ chave: t.sessao.pix_chave, nome: t.sessao.pix_nome, cidade: t.sessao.pix_cidade, valor: Number(t.valor), txid: t.codigo });
      } catch (e) { erroPix = e.message; }
      const qr = h("div", { class: "qr" }, h("span", { class: "spinner" }));
      if (copia) {
        try { trocar(qr, h("img", { src: qrDataUrl(copia, 260), alt: "QR Code Pix" })); }
        catch { trocar(qr, h("p", { class: "mudo pequeno" }, "QR indisponível — use o Copia e Cola abaixo.")); }
      }
      pagamento = copia ? h("div", { class: "pix" },
        h("h3", {}, "Pague com Pix"),
        qr,
        h("p", { class: "mudo pequeno" }, "Pix Copia e Cola"),
        h("textarea", { class: "copia", readonly: true, rows: "3", onclick: (e) => e.target.select() }, copia),
        h("button", { class: "btn btn-primario btn-grande", onclick: () => copiar(copia, "Código Pix copiado!") }, "Copiar código Pix"),
        h("p", { class: "mudo pequeno" }, `Favorecido: ${t.sessao.pix_nome || "—"}. Depois de pagar, mostre este ticket ao vendedor. O vendedor confirma o pagamento e o status muda aqui.`))
        : h("div", { class: "aviso" }, "O vendedor ainda não cadastrou a chave Pix. Pague na retirada mostrando este código.", erroPix ? "" : "");
    } else if (pendente) {
      pagamento = h("div", { class: "aviso" }, temEntrega(t)
        ? "Pague na entrega (dinheiro, cartão ou Pix) e mostre este código ao vendedor."
        : "Mostre este código ao vendedor e pague na retirada (dinheiro, cartão ou Pix).");
    } else if (t.status === "pago") {
      pagamento = h("div", { class: "aviso aviso-verde" }, "✅ Pagamento confirmado! Mostre este código para retirar sua palma.");
    } else if (t.status === "entregue") {
      pagamento = h("div", { class: "aviso aviso-verde" }, "Palma entregue. Bom proveito! 🍌");
    } else {
      pagamento = h("div", { class: "aviso aviso-cinza" },
        t.status === "expirado" ? "O prazo da reserva acabou e a palma voltou a ficar disponível." : "Este ticket foi cancelado pelo vendedor.",
        " ", h("a", { href: `#/s/${t.sessao.id}` }, "Escolher outra palma"));
    }

    trocar(area, 
      h("article", { class: `ticket ticket-${t.status}` },
        h("div", { class: "ticket-cab" },
          h("div", {}, h("small", {}, "TICKET"), h("div", { class: "codigo" }, t.codigo)),
          pill(statusTxt, tipo)),
        h("div", { class: "ticket-corpo" },
          recorte(t.foto_url, t.palma, t.foto_largura, t.foto_altura),
          h("dl", {},
            h("dt", {}, "Palma"), h("dd", {}, t.palma.rotulo),
            h("dt", {}, "Valor"), h("dd", { class: "preco" }, brl(t.valor)),
            h("dt", {}, "Pagamento"), h("dd", {}, ROTULO_METODO[t.metodo]),
            h("dt", {}, "Nome"), h("dd", {}, t.comprador_nome),
            t.comprador_telefone ? [h("dt", {}, "WhatsApp"), h("dd", {}, fmtTel(t.comprador_telefone))] : null,
            h("dt", {}, "Venda"), h("dd", {}, t.sessao.titulo),
            pendente && t.expira_em ? [h("dt", {}, "Reserva vale"), h("dd", {}, contador)] : null)),
        temEntrega(t) ? h("div", { class: "ticket-entrega" }, infoEntrega(t)) : null,
        h("div", { class: "picote" }),
        pagamento),
      h("div", { class: "linha-botoes" },
        h("button", { class: "btn", onclick: () => copiar(location.href, "Link do ticket copiado — guarde-o!") }, "Copiar link do ticket"),
        h("a", { class: "btn", href: `#/s/${t.sessao.id}` }, "Ver a venda")));
    tique();
  }

  function tique() {
    if (t.status === "pendente" && t.expira_em) contador.textContent = falta(t.expira_em);
  }

  async function atualizarStatus() {
    try {
      const novo = await api.verTicket(codigo, token);
      if (!vivo(g)) return;
      const mudou = novo.status !== ultimoStatus;
      t = novo;
      if (mudou) { montar(); if (novo.status === "pago") toast("Pagamento confirmado!", "ok"); }
    } catch {}
  }

  const i1 = setInterval(tique, 1000);
  const i2 = setInterval(() => { if (["pendente", "pago"].includes(t.status)) atualizarStatus(); }, 8000);
  limpar.push(() => { clearInterval(i1); clearInterval(i2); });
  limpar.push(api.subscribeSessao(t.sessao.id, () => atualizarStatus()));

  render(area);
  montar();
}

/* =====================================================================
   COMPRADOR — meus tickets
   ===================================================================== */
async function telaMeusTickets(g) {
  const lista = store.get("banana-meus-tickets", []);
  if (!lista.length) return render(vazio("Você ainda não tem tickets neste aparelho.", h("a", { class: "btn btn-primario", href: "#/" }, "Escolher bananas")));
  const status = await Promise.all(lista.map((t) => api.verTicket(t.codigo, t.token).then((x) => x.status).catch(() => null)));
  if (!vivo(g)) return;
  render(
    h("h1", {}, "Meus tickets"),
    h("p", { class: "mudo" }, "Ficam salvos neste aparelho. Guarde o link de cada ticket se for trocar de celular."),
    h("div", { class: "lista" }, lista.map((t, i) => h("a", { class: "linha-ticket", href: `#/t/${t.codigo}/${t.token}` },
      h("div", {}, h("strong", { class: "mono" }, t.codigo), h("div", { class: "mudo pequeno" }, `${t.rotulo} · ${t.titulo || ""}`)),
      status[i] ? pill(ROTULO_TICKET[status[i]], { pendente: "amarelo", pago: "verde", entregue: "verde" }[status[i]] || "cinza") : pill("Indisponível", "cinza")))));
}

/* =====================================================================
   VENDEDOR — login
   ===================================================================== */
function telaLogin() {
  const erroEl = h("p", { class: "erro", role: "alert" });
  const email = h("input", { type: "email", required: true, autocomplete: "email", placeholder: "voce@email.com" });
  const senha = h("input", { type: "password", required: true, minlength: "6", autocomplete: "current-password", placeholder: "mínimo 6 caracteres" });
  async function ir(criar) {
    erroEl.textContent = "";
    if (!email.value || senha.value.length < 6) { erroEl.textContent = "Preencha e-mail e senha (mínimo 6 caracteres)."; return; }
    try {
      criar ? await api.signUp(email.value, senha.value) : await api.signIn(email.value, senha.value);
      vendedor = await api.getSeller();
      iniciarAvisosVendedor();
      rota();
    } catch (e) { erroEl.textContent = e.message; }
  }
  render(h("form", { class: "cartao form estreito", onsubmit: (e) => { e.preventDefault(); ir(false); } },
    h("h1", {}, "Área do vendedor"),
    h("p", { class: "mudo" }, "Entre para publicar fotos, acompanhar reservas e confirmar pagamentos."),
    h("label", { class: "campo" }, h("span", {}, "E-mail"), email),
    h("label", { class: "campo" }, h("span", {}, "Senha"), senha),
    erroEl,
    h("div", { class: "linha-botoes" },
      h("button", { class: "btn btn-primario", type: "submit" }, "Entrar"),
      h("button", { class: "btn", type: "button", onclick: () => ir(true) }, "Criar conta"))));
}

/* =====================================================================
   VENDEDOR — painel
   ===================================================================== */
function cardTicketVendedor(t, aoMudar) {
  const acoes = [];
  const agir = async (status) => {
    if (status === "cancelado" && !(await confirmar("Cancelar ticket?", `A palma ${t.rotulo} volta a ficar disponível para outras pessoas.`, "Cancelar ticket", true))) return;
    try {
      await api.atualizarTicket(t.id, status);
      toast({ pago: "Pagamento confirmado", entregue: "Marcado como entregue", cancelado: "Ticket cancelado" }[status], "ok");
      aoMudar && aoMudar();
    } catch (e) { toast(e.message, "erro"); }
  };
  if (t.status === "pendente") acoes.push(
    h("button", { class: "btn btn-primario", onclick: () => agir("pago") }, "✓ Pagamento recebido"),
    h("button", { class: "btn btn-texto", onclick: () => agir("cancelado") }, "Cancelar"));
  if (t.status === "pago") acoes.push(
    h("button", { class: "btn btn-primario", onclick: () => agir("entregue") }, "Entregue"),
    h("button", { class: "btn btn-texto", onclick: () => agir("cancelado") }, "Cancelar"));
  const wa = linkWhats(t.comprador_telefone, `Olá ${t.comprador_nome}! Sobre seu ticket ${t.codigo} (palma ${t.rotulo}) 🍌${temEntrega(t) ? " — entrega " + fmtJanela(t.entrega_inicio, t.entrega_fim) : ""}`);
  const tipo = { pendente: "amarelo", pago: "verde", entregue: "azul" }[t.status] || "cinza";
  return h("div", { class: `tk tk-${t.status}` },
    h("div", { class: "tk-topo" },
      h("span", { class: "tk-rot" }, t.rotulo),
      h("div", { class: "tk-meio" },
        h("div", {}, h("strong", {}, t.comprador_nome), " ", h("span", { class: "mono mudo" }, t.codigo)),
        t.comprador_telefone ? h("div", { class: "pequeno" }, "📱 ", fmtTel(t.comprador_telefone)) : h("div", { class: "pequeno mudo" }, "sem telefone (reserva feita pelo vendedor)"),
        h("div", { class: "mudo pequeno" },
          `${ROTULO_METODO[t.metodo]} · ${brl(t.valor)} · ${haQuanto(t.criado_em)}`,
          t.status === "pendente" && t.expira_em ? ` · expira em ${falta(t.expira_em)}` : "",
          t.sessao_titulo ? ` · ${t.sessao_titulo}` : "")),
      pill(ROTULO_TICKET[t.status], tipo)),
    infoEntrega(t, true),
    acoes.length || wa ? h("div", { class: "tk-acoes" }, acoes, wa ? h("a", { class: "btn btn-texto", href: wa, target: "_blank", rel: "noopener" }, "WhatsApp") : null) : null);
}

async function telaPainel(g) {
  const sessoes = await api.listSessions({ mine: true });
  if (!vivo(g)) return;

  const resultado = h("div", {});
  const codigo = h("input", { placeholder: "BAN-XXXXX ou telefone", maxlength: "20", autocapitalize: "characters", "aria-label": "Código do ticket ou telefone" });
  async function conferir(e) {
    e && e.preventDefault();
    const bruto = codigo.value.trim();
    if (!bruto) return;
    // Só letras/números curtos → código; muitos dígitos → telefone.
    const compacto = bruto.toUpperCase().replace(/\s/g, "");
    const pareceCodigo = /^BAN-?[A-Z0-9]{5}$/.test(compacto) || (/^[A-Z0-9]{5}$/.test(compacto) && /[A-Z]/.test(compacto));
    const termo = pareceCodigo ? "BAN-" + compacto.replace(/^BAN-?/, "") : soDigitos(bruto);
    if (!pareceCodigo && termo.length < 4) { trocar(resultado, h("p", { class: "erro" }, "Digite o código (BAN-XXXXX) ou pelo menos 4 dígitos do telefone.")); return; }
    const lista = await api.buscarTickets(termo).catch(() => []);
    trocar(resultado, lista.length
      ? h("div", { class: "lista" }, lista.length > 1 ? h("p", { class: "mudo pequeno" }, `${lista.length} tickets encontrados`) : null, lista.map((t) => cardTicketVendedor(t, conferir)))
      : h("p", { class: "erro" }, pareceCodigo ? `Nenhum ticket ${termo} nas suas vendas.` : `Nenhum ticket com telefone ${fmtTel(termo) || termo} nas suas vendas.`));
  }

  const notif = "Notification" in window && Notification.permission === "default"
    ? h("div", { class: "aviso" }, "Quer receber alerta quando alguém reservar? ",
      h("button", { class: "btn btn-pequeno", onclick: async (e) => {
        try { await Notification.requestPermission(); } catch {}
        e.target.closest(".aviso").remove();
        toast(Notification.permission === "granted" ? "Alertas ativados" : "Alertas não permitidos neste navegador", "info");
      } }, "Ativar alertas"))
    : null;

  const grade = h("div", {});
  function desenharLista(lista) {
    const cards = lista.map((s) => {
      const est = estadoSessao(s);
      const st = s.palmas_status;
      const c = (x) => st.filter((y) => y === x).length;
      return h("a", { class: "card-sessao", href: `#/vendedor/s/${s.id}` },
        s.capa_url ? h("div", { class: "capa", style: { backgroundImage: `url("${encodeURI(s.capa_url)}")` } }) : h("div", { class: "capa capa-vazia" }, "🍌"),
        h("div", { class: "card-info" },
          h("h3", {}, s.titulo),
          h("p", {}, pill(ROTULO_SESSAO[est], est === "aberta" ? "verde" : "cinza")),
          h("p", { class: "mudo pequeno" }, `${c("disponivel")} disponíveis · ${c("reservada")} reservadas · ${c("vendida")} vendidas`),
          s.expira_em ? h("p", { class: "mudo pequeno" }, `Validade: ${dataHora(s.expira_em)}`) : null));
    });
    trocar(grade, lista.length ? h("div", { class: "grade" }, cards) : vazio("Nenhuma venda ainda. Tire uma foto das bananas e crie a primeira!"));
  }
  desenharLista(sessoes);

  let tm = null;
  const ouvir = () => {
    clearTimeout(tm);
    tm = setTimeout(async () => { const l = await api.listSessions({ mine: true }).catch(() => null); if (l && vivo(g)) desenharLista(l); }, 400);
  };
  ouvintesVendedor.add(ouvir);
  limpar.push(() => ouvintesVendedor.delete(ouvir));

  render(
    h("div", { class: "cab-painel" },
      h("div", {}, h("h1", {}, "Painel do vendedor"), h("p", { class: "mudo" }, vendedor.email)),
      h("div", { class: "linha-botoes" },
        h("a", { class: "btn btn-primario", href: "#/vendedor/nova" }, "+ Nova venda"),
        api.modo === "supabase" ? h("button", { class: "btn btn-texto", onclick: async () => { await api.signOut(); vendedor = null; iniciarAvisosVendedor(); rota(); } }, "Sair") : null)),
    notif,
    h("form", { class: "cartao conferir", onsubmit: conferir },
      h("h3", {}, "Conferir ticket"),
      h("p", { class: "mudo pequeno" }, "Digite o código que o cliente mostrar — ou o telefone dele — para confirmar pagamento ou entrega."),
      h("div", { class: "linha" }, codigo, h("button", { class: "btn", type: "submit" }, "Conferir")),
      resultado),
    h("h2", {}, "Minhas vendas"),
    grade,
    api.modo === "demo" ? h("p", { class: "centro" }, h("button", { class: "btn btn-texto", onclick: async () => {
      if (await confirmar("Restaurar exemplo?", "Apaga tudo que foi feito no modo demonstração e volta aos dados iniciais.", "Restaurar", true)) {
        await api.resetDemo(); store.set("banana-meus-tickets", []); rota();
      }
    } }, "Restaurar dados de exemplo")) : null);
}

/* =====================================================================
   VENDEDOR — nova sessão
   ===================================================================== */
function camposSessao(s = {}) {
  const padrao = store.get("banana-ultima-sessao", {});
  const amanha = new Date(Date.now() + 86400000); amanha.setHours(18, 0, 0, 0);
  const campos = {
    titulo: h("input", { required: true, maxlength: "80", value: s.titulo ?? `Bananas — ${new Date().toLocaleDateString("pt-BR")}` }),
    descricao: h("textarea", { rows: "2", maxlength: "300", placeholder: "Ex.: prata madura, retirada na banca até 18h" }, s.descricao ?? ""),
    preco_padrao: h("input", { type: "number", min: "0", step: "0.50", inputmode: "decimal", value: s.preco_padrao ?? padrao.preco_padrao ?? 12 }),
    expira_em: h("input", { type: "datetime-local", value: paraInputLocal(s.expira_em ?? (s.id ? null : amanha.toISOString())) }),
    minutos_reserva: h("input", { type: "number", min: "0", step: "5", value: s.minutos_reserva ?? padrao.minutos_reserva ?? 30 }),
    pix_chave: h("input", { maxlength: "77", placeholder: "CPF, e-mail, +5592999999999 ou chave aleatória", value: s.pix_chave ?? padrao.pix_chave ?? "" }),
    pix_nome: h("input", { maxlength: "25", placeholder: "Nome do recebedor", value: s.pix_nome ?? padrao.pix_nome ?? "" }),
    pix_cidade: h("input", { maxlength: "15", value: s.pix_cidade ?? padrao.pix_cidade ?? "Manaus" }),
    entrega_ativa: h("input", { type: "checkbox", checked: (s.entrega_ativa ?? padrao.entrega_ativa ?? true) !== false }),
  };
  const ler = () => ({
    titulo: campos.titulo.value.trim(),
    descricao: campos.descricao.value.trim() || null,
    preco_padrao: Number(campos.preco_padrao.value) || 0,
    expira_em: deInputLocal(campos.expira_em.value),
    minutos_reserva: Math.max(0, parseInt(campos.minutos_reserva.value, 10) || 0),
    pix_chave: campos.pix_chave.value.trim() || null,
    pix_nome: campos.pix_nome.value.trim() || null,
    pix_cidade: campos.pix_cidade.value.trim() || null,
    entrega_ativa: campos.entrega_ativa.checked,
  });
  const c = (rotulo, el, dica) => h("label", { class: "campo" }, h("span", {}, rotulo), el, dica ? h("small", {}, dica) : null);
  const els = [
    c("Título da venda", campos.titulo),
    c("Descrição", campos.descricao),
    h("div", { class: "duas" },
      c("Preço por palma (R$)", campos.preco_padrao),
      c("Bananas válidas até", campos.expira_em, "Depois disso ninguém mais reserva")),
    c("Tempo para pagar o Pix (min)", campos.minutos_reserva, "Se o Pix não for confirmado nesse prazo, a palma volta a ficar disponível. 0 = não expira. “Pagar na hora” não expira: cancele se o cliente não aparecer."),
    h("label", { class: "check" }, campos.entrega_ativa,
      h("span", {}, h("strong", {}, "Faço entregas"), h("small", {}, "O cliente pode informar endereço, localização e horário para receber. Desmarque para só retirada."))),
    h("fieldset", { class: "grupo" }, h("legend", {}, "Pix (para o QR Code do ticket)"),
      c("Chave Pix", campos.pix_chave),
      h("div", { class: "duas" }, c("Nome do recebedor", campos.pix_nome), c("Cidade", campos.pix_cidade))),
  ];
  return { els, ler };
}

function telaNovaSessao(g) {
  const { els, ler } = camposSessao();
  const arquivos = [];
  let usarExemplo = false;
  const previas = h("div", { class: "previas" });
  const entrada = h("input", { type: "file", accept: "image/*", multiple: true, hidden: true, onchange: (e) => { arquivos.push(...e.target.files); e.target.value = ""; desenhar(); } });
  const camera = h("input", { type: "file", accept: "image/*", capture: "environment", hidden: true, onchange: (e) => { arquivos.push(...e.target.files); e.target.value = ""; desenhar(); } });
  const erroEl = h("p", { class: "erro", role: "alert" });
  const botao = h("button", { class: "btn btn-primario btn-grande", type: "submit" }, "Criar venda e marcar palmas");

  function desenhar() {
    trocar(previas, ...[
      ...arquivos.map((f, i) => {
        const url = URL.createObjectURL(f);
        return h("div", { class: "previa" }, h("img", { src: url, alt: "" }), h("button", { type: "button", "aria-label": "Remover", onclick: () => { arquivos.splice(i, 1); desenhar(); } }, "×"));
      }),
      usarExemplo ? h("div", { class: "previa" }, h("img", { src: api.fotoExemplo, alt: "" }), h("button", { type: "button", onclick: () => { usarExemplo = false; desenhar(); } }, "×")) : null].filter(Boolean));
  }

  async function criar(e) {
    e.preventDefault();
    erroEl.textContent = "";
    const dados = ler();
    if (!dados.titulo) { erroEl.textContent = "Dê um título para a venda."; return; }
    if (!arquivos.length && !usarExemplo) { erroEl.textContent = "Adicione pelo menos uma foto das bananas."; return; }
    botao.disabled = true;
    try {
      store.set("banana-ultima-sessao", { entrega_ativa: dados.entrega_ativa, preco_padrao: dados.preco_padrao, minutos_reserva: dados.minutos_reserva, pix_chave: dados.pix_chave, pix_nome: dados.pix_nome, pix_cidade: dados.pix_cidade });
      botao.textContent = "Criando venda…";
      const s = await api.createSession(dados);
      if (usarExemplo) {
        const f = await api.uploadPhoto(s.id, null, { caminho: api.fotoExemplo, largura: 900, altura: 1600 });
        autoDetectar.add(f.id);
      }
      for (let i = 0; i < arquivos.length; i++) {
        botao.textContent = `Enviando foto ${i + 1} de ${arquivos.length}…`;
        const img = await prepararImagem(arquivos[i]);
        const f = await api.uploadPhoto(s.id, img.blob, img);
        autoDetectar.add(f.id);
      }
      location.hash = `#/vendedor/s/${s.id}/palmas`;
    } catch (err) {
      erroEl.textContent = err.message;
      botao.disabled = false; botao.textContent = "Criar venda e marcar palmas";
    }
  }

  render(
    h("a", { class: "voltar", href: "#/vendedor" }, "← Painel"),
    h("form", { class: "cartao form", onsubmit: criar },
      h("h1", {}, "Nova venda"),
      h("fieldset", { class: "grupo" }, h("legend", {}, "Fotos das bananas"),
        h("p", { class: "mudo pequeno" }, "Fotografe as palmas de cima, separadas umas das outras. Depois a IA marca cada palma e você ajusta."),
        previas,
        h("div", { class: "linha-botoes" },
          h("button", { class: "btn", type: "button", onclick: () => camera.click() }, "📷 Tirar foto"),
          h("button", { class: "btn", type: "button", onclick: () => entrada.click() }, "🖼 Escolher fotos"),
          api.temFotoExemplo ? h("button", { class: "btn btn-texto", type: "button", onclick: () => { usarExemplo = true; desenhar(); } }, "Usar foto de exemplo") : null),
        entrada, camera),
      els, erroEl, botao));
}

/* =====================================================================
   VENDEDOR — sessão (abas: palmas, tickets, ajustes)
   ===================================================================== */
async function telaVendedorSessao(g, id, aba) {
  let dados = await api.getSession(id);
  if (!vivo(g)) return;
  if (!dados) return render(vazio("Venda não encontrada.", h("a", { class: "btn", href: "#/vendedor" }, "Voltar ao painel")));
  if (dados.sessao.vendedor_id !== vendedor.id) return render(vazio("Essa venda pertence a outro vendedor."));

  let tickets = await api.listTickets(id);
  if (!vivo(g)) return;
  if (aba === "tickets") { naoVistos = 0; atualizarBadge(); }

  const conteudo = h("div", {});
  const cab = h("div", {});
  let editores = [];

  function desenharCab() {
    const s = dados.sessao, est = estadoSessao(s);
    const pend = tickets.filter((t) => t.status === "pendente").length;
    const aba_ = (chave, texto, extra) => h("a", { class: "aba" + (aba === chave ? " ativa" : ""), href: `#/vendedor/s/${id}/${chave}` }, texto, extra);
    trocar(cab, 
      h("a", { class: "voltar", href: "#/vendedor" }, "← Minhas vendas"),
      h("div", { class: "cab-painel" },
        h("div", {}, h("h1", {}, s.titulo), h("p", {}, pill(ROTULO_SESSAO[est], est === "aberta" ? "verde" : "cinza"),
          s.expira_em ? h("span", { class: "mudo pequeno" }, `  validade ${dataHora(s.expira_em)}`) : null)),
        h("div", { class: "linha-botoes" },
          h("button", { class: "btn", onclick: () => copiar(linkCliente(id), "Link para clientes copiado!") }, "🔗 Copiar link para clientes"),
          h("a", { class: "btn btn-texto", href: `#/s/${id}`, target: api.modo === "demo" ? null : "_blank" }, "Ver como cliente"))),
      h("nav", { class: "abas" },
        aba_("palmas", "Palmas"),
        aba_("tickets", "Tickets", pend ? h("span", { class: "contagem" }, String(pend)) : null),
        aba_("ajustes", "Ajustes")));
  }

  async function recarregar({ manterEditor = true } = {}) {
    const [d, t] = await Promise.all([api.getSession(id), api.listTickets(id)]);
    if (!vivo(g) || !d) return;
    const fotosMudaram = d.fotos.map((f) => f.id).join() !== dados.fotos.map((f) => f.id).join();
    dados = d; tickets = t;
    desenharCab();
    if (aba === "palmas") {
      if (fotosMudaram || !manterEditor) desenharAba();
      else editores.forEach((ed) => ed.sincronizar(dados.palmas));
    } else if (aba === "tickets") desenharAba();
  }

  function desenharAba() {
    editores = [];
    if (aba === "palmas") trocar(conteudo, abaPalmas());
    else if (aba === "tickets") trocar(conteudo, abaTickets());
    else trocar(conteudo, abaAjustes());
  }

  // ---------- aba Palmas
  function abaPalmas() {
    let maxN = 0;
    const usados = () => dados.palmas.map((p) => p.rotulo).concat(editores.flatMap((e) => e.rotulos()));
    const novoRotulo = () => {
      for (const r of usados()) { const n = parseInt(String(r).replace(/\D/g, ""), 10); if (n > maxN) maxN = n; }
      return "P" + ++maxN;
    };
    const ctx = { sessao: dados.sessao, novoRotulo, detectar: (f) => api.detectPalmas(f), aoSalvar: () => recarregar({ manterEditor: false }) };
    editores = dados.fotos.map((f) => criarEditor(f, dados.palmas.filter((p) => p.foto_id === f.id), ctx));

    const entrada = h("input", { type: "file", accept: "image/*", multiple: true, hidden: true, onchange: async (e) => {
      const files = [...e.target.files]; e.target.value = "";
      for (const [i, file] of files.entries()) {
        toast(`Enviando foto ${i + 1} de ${files.length}…`);
        try { const img = await prepararImagem(file); const f = await api.uploadPhoto(id, img.blob, img); autoDetectar.add(f.id); }
        catch (err) { toast(err.message, "erro"); }
      }
      recarregar({ manterEditor: false });
    } });
    const n = (st) => dados.palmas.filter((p) => p.status === st).length;
    return h("div", {},
      h("div", { class: "resumo" }, h("strong", {}, `${dados.palmas.length} palmas`), ` · ${n("disponivel")} disponíveis · ${n("reservada")} reservadas · ${n("vendida")} vendidas`),
      h("p", { class: "mudo pequeno" }, "Arraste sobre a foto para marcar uma palma. Toque numa palma para mudar preço, reservar para alguém ou excluir. Palmas reservadas ficam travadas."),
      editores.map((e) => e.el),
      h("div", { class: "linha-botoes" },
        h("button", { class: "btn", onclick: () => entrada.click() }, "+ Adicionar fotos"),
        api.temFotoExemplo ? h("button", { class: "btn btn-texto", onclick: async () => {
          const f = await api.uploadPhoto(id, null, { caminho: api.fotoExemplo, largura: 900, altura: 1600 }); autoDetectar.add(f.id); recarregar({ manterEditor: false });
        } }, "Adicionar foto de exemplo") : null),
      entrada);
  }

  // ---------- aba Tickets
  let filtro = "ativos";
  function abaTickets() {
    const box = h("div", {});
    const desenhar = () => {
      const ativos = tickets.filter((t) => ["pendente", "pago"].includes(t.status));
      const entregas = ativos.filter(temEntrega).sort((a, b) =>
        String(a.entrega_inicio || a.entrega_fim || "9999").localeCompare(String(b.entrega_inicio || b.entrega_fim || "9999")));
      const lista = filtro === "ativos" ? ativos : filtro === "entregas" ? entregas : tickets;
      const soma = (sts) => tickets.filter((t) => sts.includes(t.status)).reduce((a, t) => a + Number(t.valor), 0);
      trocar(box, 
        h("div", { class: "totais" },
          h("div", {}, h("small", {}, "A receber"), h("strong", {}, brl(soma(["pendente"])))),
          h("div", {}, h("small", {}, "Recebido"), h("strong", {}, brl(soma(["pago", "entregue"])))),
          h("div", {}, h("small", {}, "Entregues"), h("strong", {}, String(tickets.filter((t) => t.status === "entregue").length)))),
        h("div", { class: "filtros" },
          h("button", { class: "btn btn-pequeno" + (filtro === "ativos" ? " ativo" : ""), onclick: () => { filtro = "ativos"; desenhar(); } }, "Ativos"),
          h("button", { class: "btn btn-pequeno" + (filtro === "entregas" ? " ativo" : ""), onclick: () => { filtro = "entregas"; desenhar(); } }, `🚚 Entregas${entregas.length ? ` (${entregas.length})` : ""}`),
          h("button", { class: "btn btn-pequeno" + (filtro === "todos" ? " ativo" : ""), onclick: () => { filtro = "todos"; desenhar(); } }, "Todos")),
        filtro === "entregas" && entregas.length ? h("p", { class: "mudo pequeno" }, "Entregas pendentes, na ordem do horário combinado.") : null,
        lista.length ? h("div", { class: "lista" }, lista.map((t) => cardTicketVendedor(t, () => recarregar())))
          : vazio({ ativos: "Nenhuma reserva ativa no momento.", entregas: "Nenhuma entrega pendente.", todos: "Nenhum ticket ainda." }[filtro]));
    };
    desenhar();
    return box;
  }

  // ---------- aba Ajustes
  function abaAjustes() {
    const s = dados.sessao, est = estadoSessao(s);
    const { els, ler } = camposSessao(s);
    const erroEl = h("p", { class: "erro", role: "alert" });
    const salvar = h("button", { class: "btn btn-primario", type: "submit" }, "Salvar ajustes");
    async function enviar(e) {
      e.preventDefault(); erroEl.textContent = "";
      const d = ler();
      if (!d.titulo) { erroEl.textContent = "O título não pode ficar vazio."; return; }
      salvar.disabled = true;
      try { await api.updateSession(id, d); toast("Ajustes salvos", "ok"); await recarregar(); desenharAba(); }
      catch (err) { erroEl.textContent = err.message; }
      salvar.disabled = false;
    }
    async function aplicarPreco() {
      const preco = Number(ler().preco_padrao) || 0;
      if (!(await confirmar("Aplicar preço?", `Todas as palmas disponíveis passam a custar ${brl(preco)}. Reservas já feitas mantêm o valor.`, "Aplicar"))) return;
      for (const f of dados.fotos) {
        const lista = dados.palmas.filter((p) => p.foto_id === f.id && p.status === "disponivel").map((p) => ({ ...p, preco }));
        await api.savePalmas(id, f.id, lista);
      }
      toast("Preço aplicado", "ok"); recarregar();
    }
    async function encerrar() {
      const pend = tickets.filter((t) => t.status === "pendente").length;
      if (!(await confirmar("Encerrar esta venda?", `Ninguém mais poderá reservar.${pend ? ` Os ${pend} tickets pendentes continuam na aba Tickets para você resolver.` : ""}`, "Encerrar venda", true))) return;
      await api.updateSession(id, { status: "encerrada" }); toast("Venda encerrada", "ok"); await recarregar(); desenharAba();
    }
    async function reabrir() {
      const venc = s.expira_em && new Date(s.expira_em).getTime() < Date.now();
      await api.updateSession(id, { status: "aberta", ...(venc ? { expira_em: new Date(Date.now() + 86400000).toISOString() } : {}) });
      toast(venc ? "Venda reaberta com validade de mais 24 h" : "Venda reaberta", "ok"); await recarregar(); desenharAba();
    }
    return h("div", {},
      h("form", { class: "cartao form", onsubmit: enviar }, els, erroEl,
        h("div", { class: "linha-botoes" }, salvar, h("button", { class: "btn btn-texto", type: "button", onclick: aplicarPreco }, "Aplicar preço às palmas disponíveis"))),
      h("div", { class: "cartao zona" },
        h("h3", {}, "Encerrar ou reabrir"),
        h("p", { class: "mudo pequeno" }, "As bananas têm validade: encerre a venda quando o lote acabar ou passar do ponto. A venda também fecha sozinha na data de validade."),
        est === "aberta"
          ? h("button", { class: "btn btn-perigo", onclick: encerrar }, "Encerrar venda agora")
          : h("button", { class: "btn btn-primario", onclick: reabrir }, est === "vencida" ? "Reabrir por mais 24 h" : "Reabrir venda")));
  }

  // ---------- tempo real
  let tm = null;
  const agendar = () => { clearTimeout(tm); tm = setTimeout(() => recarregar(), 250); };
  limpar.push(api.subscribeSessao(id, agendar));
  ouvintesVendedor.add(agendar);
  limpar.push(() => ouvintesVendedor.delete(agendar));
  const antesDeSair = (e) => { if (editores.some((ed) => ed.sujo())) { e.preventDefault(); e.returnValue = ""; } };
  window.addEventListener("beforeunload", antesDeSair);
  limpar.push(() => window.removeEventListener("beforeunload", antesDeSair));

  desenharCab();
  desenharAba();
  render(cab, conteudo);
}

/* =====================================================================
   Editor de palmas (uma foto)
   ===================================================================== */
function criarEditor(foto, palmasIniciais, ctx) {
  const MIN = 0.03;
  let caixas = palmasIniciais.map((p) => ({ ...p }));
  let sel = null, sujo = false, acao = null, ocupado = false;
  const editavel = (c) => c.status === "disponivel";
  const achar = (cid) => caixas.find((c) => c.id === cid);

  const img = h("img", { src: foto.url, alt: "Foto das bananas", draggable: "false" });
  const camada = h("div", { class: "camada" });
  const palco = h("div", { class: "palco editor" }, img, camada);
  const painel = h("div", { class: "painel-palma" });
  const estado = h("span", { class: "estado-editor" });
  const btDetectar = h("button", { class: "btn", onclick: detectar }, "✨ Detectar palmas (IA)");
  const btSalvar = h("button", { class: "btn btn-primario", onclick: salvar }, "Salvar e publicar");
  const btDescartar = h("button", { class: "btn btn-texto", onclick: descartar }, "Descartar");
  const btRemoverFoto = h("button", { class: "btn btn-texto perigo", onclick: removerFoto }, "Remover foto");

  const el = h("section", { class: "editor-foto cartao" },
    h("div", { class: "barra" }, btDetectar, btSalvar, btDescartar, estado, h("span", { class: "espaco" }), btRemoverFoto),
    palco, painel);

  function marcarSujo(v = true) { sujo = v; desenhar(); }

  function desenhar() {
    trocar(camada, ...caixas.map((c) => h("div", {
      class: `caixa st-${c.status}${sel === c.id ? " sel" : ""}${c.reservarPara ? " etq" : ""}${c.nova ? " nova" : ""}`,
      "data-id": c.id,
      style: { left: c.x * 100 + "%", top: c.y * 100 + "%", width: c.w * 100 + "%", height: c.h * 100 + "%" },
    },
    h("span", { class: "rot" }, c.rotulo || ""),
    c.status !== "disponivel" ? h("span", { class: "selo" }, c.status === "vendida" ? "Vendida" : "🔒 Reservada") : null,
    c.reservarPara ? h("span", { class: "selo selo-etq" }, "🏷 " + c.reservarPara) : null,
    editavel(c) && sel === c.id ? h("span", { class: "alca", "aria-hidden": "true" }) : null)));

    btSalvar.disabled = !sujo || ocupado;
    btDescartar.hidden = !sujo;
    btDetectar.disabled = ocupado;
    estado.textContent = ocupado ? "" : sujo ? "Alterações não publicadas" : caixas.length ? "Publicado ✓" : "";
    estado.className = "estado-editor" + (sujo ? " sujo" : "");
    desenharPainel();
  }

  function desenharPainel() {
    const c = sel && achar(sel);
    if (!c) { trocar(painel, h("p", { class: "mudo pequeno" }, caixas.length ? `${caixas.length} palmas nesta foto.` : "Nenhuma palma marcada ainda. Use a IA ou arraste sobre a foto.")); return; }
    if (!editavel(c)) {
      trocar(painel, h("div", { class: "linha" }, h("strong", {}, c.rotulo), pill(ROTULO_PALMA[c.status], c.status === "vendida" ? "azul" : "amarelo"),
        h("span", { class: "mudo pequeno" }, "Travada. Gerencie pela aba Tickets."),
        h("a", { class: "btn btn-pequeno", href: `#/vendedor/s/${ctx.sessao.id}/tickets` }, "Ver tickets")));
      return;
    }
    const preco = h("input", { type: "number", min: "0", step: "0.50", class: "curto", value: c.preco, oninput: (e) => { c.preco = Number(e.target.value) || 0; sujo = true; estado.textContent = "Alterações não publicadas"; estado.className = "estado-editor sujo"; btSalvar.disabled = false; btDescartar.hidden = false; } });
    const nome = h("input", { placeholder: "Nome de quem já pediu", maxlength: "60", value: c.reservarPara || "", oninput: (e) => { c.reservarPara = e.target.value.trim() || null; sujo = true; } , onchange: () => desenhar() });
    trocar(painel, h("div", { class: "linha linha-quebra" },
      h("strong", { class: "rot-grande" }, c.rotulo),
      h("label", { class: "inline" }, "R$ ", preco),
      h("label", { class: "inline cresce" }, "Reservar para ", nome),
      h("button", { class: "btn btn-texto perigo", onclick: () => { caixas = caixas.filter((x) => x.id !== c.id); sel = null; marcarSujo(); } }, "Excluir palma")));
  }

  // ---- interação (mouse e toque)
  const pos = (e) => { const r = palco.getBoundingClientRect(); return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) }; };
  palco.addEventListener("pointerdown", (e) => {
    if (e.button > 0 || ocupado) return;
    const p = pos(e);
    const alvo = e.target.closest("[data-id]");
    if (alvo && e.target.classList.contains("alca")) {
      const c = achar(alvo.dataset.id); acao = { tipo: "redim", c, ini: p, orig: { ...c } };
    } else if (alvo) {
      const c = achar(alvo.dataset.id);
      sel = c.id;
      acao = editavel(c) ? { tipo: "mover", c, ini: p, orig: { ...c } } : null;
      desenhar();
    } else {
      const c = { id: uid(), rotulo: "", x: p.x, y: p.y, w: 0, h: 0, preco: ctx.sessao.preco_padrao, status: "disponivel", nova: true };
      caixas.push(c);
      acao = { tipo: "desenhar", c, ini: p };
    }
    if (acao) { palco.setPointerCapture(e.pointerId); e.preventDefault(); }
  });
  palco.addEventListener("pointermove", (e) => {
    if (!acao) return;
    const p = pos(e), { c, ini, orig } = acao;
    const dx = p.x - ini.x, dy = p.y - ini.y;
    if (Math.abs(dx) + Math.abs(dy) > 0.004) acao.moveu = true;
    if (acao.tipo === "desenhar") {
      c.x = Math.min(ini.x, p.x); c.y = Math.min(ini.y, p.y); c.w = Math.abs(dx); c.h = Math.abs(dy);
    } else if (acao.tipo === "mover") {
      c.x = clamp(orig.x + dx, 0, 1 - c.w); c.y = clamp(orig.y + dy, 0, 1 - c.h);
    } else {
      c.w = clamp(orig.w + dx, MIN, 1 - c.x); c.h = clamp(orig.h + dy, MIN, 1 - c.y);
    }
    desenharRapido(c);
  });
  const soltar = () => {
    if (!acao) return;
    const { tipo, c, moveu } = acao;
    acao = null;
    if (tipo === "desenhar") {
      if (c.w < MIN || c.h < MIN) { caixas = caixas.filter((x) => x !== c); sel = null; desenhar(); return; }
      c.rotulo = ctx.novoRotulo(); sel = c.id; marcarSujo(); return;
    }
    if (moveu) marcarSujo(); else desenhar();
  };
  palco.addEventListener("pointerup", soltar);
  palco.addEventListener("pointercancel", soltar);

  function desenharRapido(c) {
    const node = camada.querySelector(`[data-id="${c.id}"]`);
    if (!node) return desenhar();
    Object.assign(node.style, { left: c.x * 100 + "%", top: c.y * 100 + "%", width: c.w * 100 + "%", height: c.h * 100 + "%" });
  }

  // ---- ações
  function iou(a, b) {
    const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y), x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
    const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    return inter / (a.w * a.h + b.w * b.h - inter || 1);
  }

  async function detectar() {
    ocupado = true; btDetectar.textContent = "Procurando palmas…"; desenhar();
    try {
      const achadas = await ctx.detectar(foto);
      let novas = 0, etiquetas = 0;
      for (const a of achadas) {
        const b = { x: clamp(a.x), y: clamp(a.y), w: clamp(a.w, MIN, 1), h: clamp(a.h, MIN, 1) };
        b.w = Math.min(b.w, 1 - b.x); b.h = Math.min(b.h, 1 - b.y);
        if (caixas.some((c) => iou(c, b) > 0.35)) continue;
        caixas.push({ id: uid(), rotulo: ctx.novoRotulo(), ...b, preco: ctx.sessao.preco_padrao, status: "disponivel", nova: true, reservarPara: a.etiqueta || null });
        novas++; if (a.etiqueta) etiquetas++;
      }
      if (novas) sujo = true;
      toast(novas ? `${novas} palmas encontradas${etiquetas ? ` — ${etiquetas} com etiqueta de nome serão reservadas ao publicar` : ""}. Confira e toque em “Salvar e publicar”.` : "Nenhuma palma nova encontrada.", novas ? "ok" : "info");
    } catch (e) { toast(e.message, "erro"); }
    ocupado = false; btDetectar.textContent = "✨ Detectar palmas (IA)"; desenhar();
  }

  async function salvar() {
    ocupado = true; btSalvar.textContent = "Publicando…"; desenhar();
    try {
      const editaveis = caixas.filter(editavel);
      await api.savePalmas(ctx.sessao.id, foto.id, editaveis.map((c) => ({ id: c.id, rotulo: c.rotulo, x: c.x, y: c.y, w: c.w, h: c.h, preco: c.preco })));
      for (const c of editaveis.filter((x) => x.reservarPara)) {
        try {
          const r = await api.reservar(c.id, { nome: c.reservarPara, telefone: "", metodo: "na_hora" }, { porVendedor: true });
          codigosCriadosAqui.add(r.codigo);
        } catch (e) { toast(`${c.rotulo}: ${e.message}`, "erro"); }
      }
      sujo = false;
      toast("Palmas publicadas — clientes já podem reservar", "ok");
      ctx.aoSalvar();
    } catch (e) { toast(e.message, "erro"); }
    ocupado = false; btSalvar.textContent = "Salvar e publicar"; desenhar();
  }

  function descartar() {
    caixas = palmasIniciais.map((p) => ({ ...p }));
    sel = null; marcarSujo(false);
  }

  async function removerFoto() {
    if (!(await confirmar("Remover esta foto?", "As palmas marcadas nela também somem. Fotos com palmas reservadas não podem ser removidas.", "Remover foto", true))) return;
    try { await api.deletePhoto(foto.id); toast("Foto removida", "ok"); ctx.aoSalvar(); }
    catch (e) { toast(e.message, "erro"); }
  }

  // atualiza status vindos do servidor sem perder a edição
  function sincronizar(palmasServidor) {
    const daFoto = palmasServidor.filter((p) => p.foto_id === foto.id);
    palmasIniciais = daFoto;
    if (!sujo && !acao) { caixas = daFoto.map((p) => ({ ...p })); if (sel && !achar(sel)) sel = null; desenhar(); return; }
    for (const c of caixas) {
      const s = daFoto.find((p) => p.id === c.id);
      if (s && s.status !== c.status) { c.status = s.status; if (s.status !== "disponivel") c.reservarPara = null; }
    }
    desenhar();
  }

  desenhar();
  if (autoDetectar.has(foto.id) && !caixas.length) {
    autoDetectar.delete(foto.id);
    setTimeout(detectar, 300);
  }

  return { el, sujo: () => sujo, rotulos: () => caixas.map((c) => c.rotulo).filter(Boolean), sincronizar };
}

/* =====================================================================
   Inicialização
   ===================================================================== */
async function iniciar() {
  document.querySelectorAll("[data-nome-banca]").forEach((e) => (e.textContent = NOME_DA_BANCA));
  document.title = NOME_DA_BANCA;
  try {
    if (SUPABASE_URL && SUPABASE_ANON_KEY) {
      const { criarBackendSupabase } = await import("./backend-supabase.js");
      api = await criarBackendSupabase(SUPABASE_URL, SUPABASE_ANON_KEY);
    } else {
      api = criarBackendDemo();
      document.getElementById("faixa-demo").hidden = false;
    }
    await api.init();
    vendedor = await api.getSeller();
  } catch (e) {
    render(vazio("Não foi possível conectar: " + e.message));
    return;
  }
  api.onAuth(async (u) => {
    const antes = vendedor?.id;
    vendedor = u ? { id: u.id, email: u.email } : null;
    if (antes !== vendedor?.id) { iniciarAvisosVendedor(); if (location.hash.startsWith("#/vendedor")) rota(); }
  });
  iniciarAvisosVendedor();
  window.addEventListener("hashchange", rota);
  rota();
}

iniciar();
