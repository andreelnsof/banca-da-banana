// Backend de DEMONSTRAÇÃO: guarda tudo no navegador (localStorage) e sincroniza
// abas abertas com BroadcastChannel. Mesma interface do backend Supabase.

const CHAVE = "banana-checker-demo-v1";
const VENDEDOR = { id: "vendedor-demo", email: "vendedor@demo" };
const FOTO_EXEMPLO = "demo/bananas.jpg";

// Palmas da foto de exemplo (o que a IA devolveria), coordenadas de 0 a 1.
const DETECCAO_EXEMPLO = [
  { x: 0.172, y: 0.116, w: 0.228, h: 0.222 },
  { x: 0.378, y: 0.013, w: 0.305, h: 0.170 },
  { x: 0.344, y: 0.188, w: 0.383, h: 0.166 },
  { x: 0.683, y: 0.056, w: 0.317, h: 0.275, etiqueta: "Aurice" },
  { x: 0.206, y: 0.359, w: 0.244, h: 0.203 },
  { x: 0.411, y: 0.312, w: 0.311, h: 0.262, etiqueta: "Ricardo" },
  { x: 0.678, y: 0.328, w: 0.317, h: 0.238 },
  { x: 0.189, y: 0.569, w: 0.256, h: 0.231 },
  { x: 0.428, y: 0.572, w: 0.272, h: 0.247 },
  { x: 0.694, y: 0.584, w: 0.306, h: 0.219 },
  { x: 0.228, y: 0.778, w: 0.328, h: 0.222 },
  { x: 0.511, y: 0.794, w: 0.478, h: 0.181 },
];

let memoria = null; // usado se o localStorage estiver bloqueado
const ouvintes = new Set();
let canal = null;
try { canal = new BroadcastChannel("banana-checker-demo"); } catch { canal = null; }
if (canal) canal.onmessage = (e) => ouvintes.forEach((fn) => fn({ ...e.data, local: false }));

function avisar(evento) {
  try { canal && canal.postMessage(evento); } catch {}
  ouvintes.forEach((fn) => fn({ ...evento, local: true }));
}

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
const agora = () => new Date().toISOString();

function ler() {
  let db = null;
  try { const raw = localStorage.getItem(CHAVE); if (raw) db = JSON.parse(raw); } catch {}
  if (!db) db = memoria;
  if (!db) { db = semear(); gravar(db); }
  return db;
}
function gravar(db) {
  memoria = db;
  try { localStorage.setItem(CHAVE, JSON.stringify(db)); } catch {}
}

function semear() {
  const db = { sessoes: [], fotos: [], palmas: [], tickets: [] };
  const s = {
    id: uid(), vendedor_id: VENDEDOR.id, titulo: "Bananas prata — lote de hoje",
    descricao: "Palmas maduras, colhidas ontem. Retirada na banca até 18h.",
    preco_padrao: 12, pix_chave: "bananas@exemplo.com", pix_nome: "Banca Demo", pix_cidade: "Manaus",
    minutos_reserva: 30, entrega_ativa: true, status: "aberta",
    expira_em: new Date(Date.now() + 2 * 86400000).toISOString(), criado_em: agora(),
  };
  const f = { id: uid(), sessao_id: s.id, caminho: FOTO_EXEMPLO, largura: 900, altura: 1600, ordem: 0, criado_em: agora() };
  db.sessoes.push(s); db.fotos.push(f);
  DETECCAO_EXEMPLO.forEach((b, i) => {
    const p = { id: uid(), sessao_id: s.id, foto_id: f.id, rotulo: "P" + (i + 1), x: b.x, y: b.y, w: b.w, h: b.h, preco: 12, status: "disponivel" };
    db.palmas.push(p);
    if (b.etiqueta) {
      p.status = "reservada";
      db.tickets.push(novoTicket(s, p, { nome: b.etiqueta, telefone: "", metodo: "na_hora" }, false));
    }
  });
  return db;
}

function gerarCodigo(db) {
  const a = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let c;
  do { c = "BAN-" + Array.from({ length: 5 }, () => a[Math.floor(Math.random() * a.length)]).join(""); }
  while (db && db.tickets.some((t) => t.codigo === c));
  return c;
}

export function normalizarTelefone(t) {
  const d = String(t || "").replace(/\D/g, "");
  return d.length === 10 || d.length === 11 ? "55" + d : d;
}

function novoTicket(s, p, dados, comPrazo = true, db = null) {
  const { nome, telefone, metodo } = dados;
  return {
    id: uid(), codigo: gerarCodigo(db), token: uid(), sessao_id: s.id, palma_id: p.id,
    comprador_nome: String(nome).trim().slice(0, 60), comprador_telefone: normalizarTelefone(telefone) || null,
    metodo, valor: p.preco, status: "pendente",
    entrega_endereco: String(dados.endereco || "").trim().slice(0, 300) || null,
    entrega_lat: dados.lat ?? null, entrega_lng: dados.lng ?? null,
    entrega_inicio: dados.entrega_inicio || null, entrega_fim: dados.entrega_fim || null,
    expira_em: comPrazo && metodo === "pix" && s.minutos_reserva > 0 ? new Date(Date.now() + s.minutos_reserva * 60000).toISOString() : null,
    criado_em: agora(), pago_em: null, entregue_em: null,
  };
}

function liberarVencidas(db) {
  let n = 0;
  const t0 = Date.now();
  for (const t of db.tickets) {
    if (t.status === "pendente" && t.expira_em && new Date(t.expira_em).getTime() < t0) {
      t.status = "expirado";
      const p = db.palmas.find((x) => x.id === t.palma_id);
      if (p && p.status === "reservada") p.status = "disponivel";
      n++;
    }
  }
  return n;
}

function sessaoAberta(s) {
  return s.status === "aberta" && (!s.expira_em || new Date(s.expira_em).getTime() > Date.now());
}

function comUrl(f) { return { ...f, url: f.caminho }; }

export function criarBackendDemo() {
  return {
    modo: "demo",
    async init() { ler(); },

    // ---- autenticação (no demo o vendedor já está "logado")
    async getSeller() { return VENDEDOR; },
    async signIn() { return VENDEDOR; },
    async signUp() { return VENDEDOR; },
    async signOut() {},
    onAuth() { return () => {}; },

    fotoUrl: (c) => c,
    temFotoExemplo: true,
    fotoExemplo: FOTO_EXEMPLO,

    // ---- sessões
    async listSessions({ mine } = {}) {
      const db = ler();
      if (liberarVencidas(db)) gravar(db);
      return db.sessoes
        .filter((s) => (mine ? s.vendedor_id === VENDEDOR.id : s.status === "aberta"))
        .sort((a, b) => b.criado_em.localeCompare(a.criado_em))
        .map((s) => {
          const fotos = db.fotos.filter((f) => f.sessao_id === s.id).sort((a, b) => a.ordem - b.ordem);
          const palmas = db.palmas.filter((p) => p.sessao_id === s.id);
          return { ...s, capa_url: fotos[0]?.caminho || null, palmas_status: palmas.map((p) => p.status) };
        });
    },

    async getSession(id) {
      const db = ler();
      if (liberarVencidas(db)) gravar(db);
      const sessao = db.sessoes.find((s) => s.id === id);
      if (!sessao) return null;
      return {
        sessao: { ...sessao },
        fotos: db.fotos.filter((f) => f.sessao_id === id).sort((a, b) => a.ordem - b.ordem).map(comUrl),
        palmas: db.palmas.filter((p) => p.sessao_id === id).map((p) => ({ ...p })),
      };
    },

    async getPalma(id) {
      const p = ler().palmas.find((x) => x.id === id);
      return p ? { ...p } : null;
    },

    async createSession(dados) {
      const db = ler();
      const s = { id: uid(), vendedor_id: VENDEDOR.id, status: "aberta", criado_em: agora(), ...dados };
      db.sessoes.push(s); gravar(db);
      avisar({ tipo: "sessao", sessao_id: s.id });
      return { ...s };
    },

    async updateSession(id, patch) {
      const db = ler();
      const s = db.sessoes.find((x) => x.id === id);
      if (!s) throw new Error("Sessão não encontrada.");
      Object.assign(s, patch, { atualizado_em: agora() });
      gravar(db);
      avisar({ tipo: "sessao", sessao_id: id });
      return { ...s };
    },

    // ---- fotos
    async uploadPhoto(sessaoId, blob, { largura, altura, caminho } = {}) {
      const db = ler();
      let c = caminho;
      if (!c) {
        c = await new Promise((res, rej) => {
          const r = new FileReader();
          r.onload = () => res(r.result);
          r.onerror = rej;
          r.readAsDataURL(blob);
        });
      }
      const ordem = db.fotos.filter((f) => f.sessao_id === sessaoId).length;
      const f = { id: uid(), sessao_id: sessaoId, caminho: c, largura, altura, ordem, criado_em: agora() };
      db.fotos.push(f);
      gravar(db);
      if (memoria === db && c.startsWith("data:")) {
        // localStorage cheio? avisa (a foto fica só na memória desta aba)
        try { localStorage.setItem(CHAVE, JSON.stringify(db)); } catch { console.warn("Foto grande demais para o localStorage do demo."); }
      }
      avisar({ tipo: "palmas", sessao_id: sessaoId });
      return comUrl(f);
    },

    async deletePhoto(fotoId) {
      const db = ler();
      const f = db.fotos.find((x) => x.id === fotoId);
      if (!f) return;
      if (db.palmas.some((p) => p.foto_id === fotoId && p.status !== "disponivel"))
        throw new Error("Há palmas reservadas ou vendidas nesta foto.");
      db.palmas = db.palmas.filter((p) => p.foto_id !== fotoId);
      db.fotos = db.fotos.filter((x) => x.id !== fotoId);
      gravar(db);
      avisar({ tipo: "palmas", sessao_id: f.sessao_id });
    },

    // ---- palmas
    async savePalmas(sessaoId, fotoId, lista) {
      const db = ler();
      const ids = new Set(lista.map((b) => b.id));
      // remove as que saíram (só se ainda estiverem disponíveis)
      db.palmas = db.palmas.filter((p) => !(p.foto_id === fotoId && !ids.has(p.id) && p.status === "disponivel"));
      for (const b of lista) {
        const p = db.palmas.find((x) => x.id === b.id);
        const campos = { rotulo: b.rotulo, x: b.x, y: b.y, w: b.w, h: b.h, preco: Number(b.preco) || 0 };
        if (p) Object.assign(p, campos);
        else db.palmas.push({ id: b.id, sessao_id: sessaoId, foto_id: fotoId, status: "disponivel", ...campos });
      }
      gravar(db);
      avisar({ tipo: "palmas", sessao_id: sessaoId });
    },

    async detectPalmas(foto) {
      await new Promise((r) => setTimeout(r, 900)); // simula a chamada à IA
      if (foto.caminho === FOTO_EXEMPLO) return DETECCAO_EXEMPLO.map((b) => ({ ...b }));
      throw new Error("No modo demonstração a IA só reconhece a foto de exemplo. Marque as palmas arrastando o dedo sobre a foto — ou configure o Supabase para usar a detecção de verdade.");
    },

    // ---- reserva (atômica: tudo síncrono entre ler e gravar)
    async reservar(palmaId, dados, { porVendedor = false } = {}) {
      const { nome, telefone, metodo } = dados;
      if (!String(nome || "").trim()) throw new Error("Informe seu nome.");
      if (!["pix", "na_hora"].includes(metodo)) throw new Error("Forma de pagamento inválida.");
      const tel = normalizarTelefone(telefone);
      if (!porVendedor && (tel.length < 12 || tel.length > 13)) throw new Error("Informe um WhatsApp válido, com DDD.");
      const db = ler();
      liberarVencidas(db);
      const p = db.palmas.find((x) => x.id === palmaId);
      if (!p) throw new Error("Palma não encontrada.");
      const s = db.sessoes.find((x) => x.id === p.sessao_id);
      const querEntrega = dados.endereco || dados.lat != null || dados.entrega_inicio || dados.entrega_fim;
      if (querEntrega && s.entrega_ativa === false && !porVendedor) throw new Error("Esta venda não está fazendo entregas — só retirada.");
      if (dados.entrega_inicio && dados.entrega_fim && new Date(dados.entrega_fim) <= new Date(dados.entrega_inicio))
        throw new Error("O horário final da entrega precisa ser depois do inicial.");
      if (!sessaoAberta(s)) throw new Error("Esta sessão de venda já foi encerrada.");
      if (p.status !== "disponivel") throw new Error("Essa palma acabou de ser reservada por outra pessoa.");
      const t = novoTicket(s, p, dados, true, db);
      db.tickets.push(t);
      p.status = "reservada";
      gravar(db);
      avisar({ tipo: "palmas", sessao_id: s.id });
      avisar({ tipo: "ticket_novo", sessao_id: s.id, ticket: { ...t } });
      return { codigo: t.codigo, token: t.token };
    },

    async verTicket(codigo, token) {
      const db = ler();
      if (liberarVencidas(db)) gravar(db);
      const t = db.tickets.find((x) => x.codigo === String(codigo).toUpperCase().trim() && x.token === token);
      if (!t) throw new Error("Ticket não encontrado.");
      const p = db.palmas.find((x) => x.id === t.palma_id);
      const f = db.fotos.find((x) => x.id === p.foto_id);
      const s = db.sessoes.find((x) => x.id === t.sessao_id);
      return {
        id: t.id, codigo: t.codigo, status: t.status, metodo: t.metodo, valor: t.valor,
        expira_em: t.expira_em, criado_em: t.criado_em, comprador_nome: t.comprador_nome,
        comprador_telefone: t.comprador_telefone, entrega_endereco: t.entrega_endereco,
        entrega_lat: t.entrega_lat, entrega_lng: t.entrega_lng, entrega_inicio: t.entrega_inicio, entrega_fim: t.entrega_fim,
        palma: { id: p.id, rotulo: p.rotulo, x: p.x, y: p.y, w: p.w, h: p.h },
        foto_caminho: f.caminho, foto_url: f.caminho, foto_largura: f.largura, foto_altura: f.altura,
        sessao: { id: s.id, titulo: s.titulo, pix_chave: s.pix_chave, pix_nome: s.pix_nome, pix_cidade: s.pix_cidade },
      };
    },

    // ---- tickets (vendedor)
    async listTickets(sessaoId) {
      const db = ler();
      if (liberarVencidas(db)) gravar(db);
      return db.tickets
        .filter((t) => t.sessao_id === sessaoId)
        .sort((a, b) => b.criado_em.localeCompare(a.criado_em))
        .map((t) => ({ ...t, rotulo: db.palmas.find((p) => p.id === t.palma_id)?.rotulo || "?" }));
    },

    // Busca por código (BAN-XXXXX) ou por parte do telefone.
    async buscarTickets(termo) {
      const db = ler();
      if (liberarVencidas(db)) gravar(db);
      const q = String(termo).toUpperCase().trim();
      const digitos = q.replace(/\D/g, "");
      const achados = q.startsWith("BAN-")
        ? db.tickets.filter((x) => x.codigo === q)
        : digitos.length >= 4 ? db.tickets.filter((x) => (x.comprador_telefone || "").includes(digitos)) : [];
      return achados
        .sort((a, b) => b.criado_em.localeCompare(a.criado_em))
        .map((t) => ({ ...t, rotulo: db.palmas.find((p) => p.id === t.palma_id)?.rotulo || "?", sessao_titulo: db.sessoes.find((s) => s.id === t.sessao_id)?.titulo || "" }));
    },

    async atualizarTicket(id, status) {
      if (!["pago", "entregue", "cancelado"].includes(status)) throw new Error("Status inválido.");
      const db = ler();
      const t = db.tickets.find((x) => x.id === id);
      if (!t) throw new Error("Ticket não encontrado.");
      if (["cancelado", "expirado"].includes(t.status)) throw new Error("Este ticket não está mais ativo.");
      t.status = status;
      if (status === "pago" || status === "entregue") t.pago_em = t.pago_em || agora();
      if (status === "entregue") t.entregue_em = agora();
      const p = db.palmas.find((x) => x.id === t.palma_id);
      if (p) p.status = status === "cancelado" ? "disponivel" : "vendida";
      gravar(db);
      avisar({ tipo: "palmas", sessao_id: t.sessao_id });
      avisar({ tipo: "ticket_atualizado", sessao_id: t.sessao_id, ticket: { ...t } });
    },

    async liberarVencidas() {
      const db = ler();
      const n = liberarVencidas(db);
      if (n) { gravar(db); avisar({ tipo: "palmas" }); }
      return n;
    },

    // ---- tempo real
    subscribeSessao(sessaoId, cb) {
      const fn = (e) => {
        if ((e.tipo === "palmas" || e.tipo === "sessao" || e.tipo === "ticket_atualizado") && (!e.sessao_id || e.sessao_id === sessaoId)) cb(e);
      };
      ouvintes.add(fn);
      return () => ouvintes.delete(fn);
    },

    subscribeVendedor(cb) {
      const fn = (e) => {
        if (e.tipo === "ticket_novo" || e.tipo === "ticket_atualizado") cb(e);
      };
      ouvintes.add(fn);
      return () => ouvintes.delete(fn);
    },

    async resetDemo() {
      try { localStorage.removeItem(CHAVE); } catch {}
      memoria = null;
      ler();
      avisar({ tipo: "palmas" });
    },
  };
}
