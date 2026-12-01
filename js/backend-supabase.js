// Backend real: Supabase (Postgres + Auth + Storage + Realtime + Edge Functions).

const BUCKET = "fotos";

function erro(e) {
  if (!e) return;
  const msg = e.message || String(e);
  throw new Error(msg.replace(/^.*?ERROR:\s*/, ""));
}

export async function criarBackendSupabase(url, anonKey) {
  const { createClient } = await import("https://esm.sh/@supabase/supabase-js@2");
  const sb = createClient(url, anonKey, { auth: { persistSession: true } });

  const fotoUrl = (caminho) => sb.storage.from(BUCKET).getPublicUrl(caminho).data.publicUrl;
  const comUrl = (f) => ({ ...f, url: fotoUrl(f.caminho) });
  const uid = () => crypto.randomUUID();

  async function usuario() {
    const { data } = await sb.auth.getSession();
    return data.session?.user || null;
  }

  return {
    modo: "supabase",
    client: sb,
    async init() {},
    fotoUrl,
    temFotoExemplo: false,

    // ---- autenticação do vendedor
    async getSeller() {
      const u = await usuario();
      return u ? { id: u.id, email: u.email } : null;
    },
    async signIn(email, senha) {
      const { data, error } = await sb.auth.signInWithPassword({ email, password: senha });
      erro(error);
      return data.user;
    },
    async signUp(email, senha) {
      // Volta para a mesma página (ex.: https://usuario.github.io/repo/) depois de confirmar o e-mail.
      const voltarPara = location.origin + location.pathname;
      const { data, error } = await sb.auth.signUp({ email, password: senha, options: { emailRedirectTo: voltarPara } });
      erro(error);
      if (!data.session) throw new Error("Conta criada! Confirme o e-mail que enviamos e depois entre.");
      return data.user;
    },
    async signOut() { await sb.auth.signOut(); },
    onAuth(cb) {
      const { data } = sb.auth.onAuthStateChange((_ev, session) => cb(session?.user || null));
      return () => data.subscription.unsubscribe();
    },

    // ---- sessões
    async listSessions({ mine } = {}) {
      let q = sb.from("sessoes").select("*, fotos(caminho, ordem), palmas(status)").order("criado_em", { ascending: false });
      if (mine) {
        const u = await usuario();
        if (!u) return [];
        q = q.eq("vendedor_id", u.id);
      } else {
        q = q.eq("status", "aberta");
      }
      const { data, error } = await q;
      erro(error);
      return data.map((s) => {
        const fotos = (s.fotos || []).sort((a, b) => a.ordem - b.ordem);
        return { ...s, capa_url: fotos[0] ? fotoUrl(fotos[0].caminho) : null, palmas_status: (s.palmas || []).map((p) => p.status) };
      });
    },

    async getSession(id) {
      await sb.rpc("liberar_vencidas");
      const [s, f, p] = await Promise.all([
        sb.from("sessoes").select("*").eq("id", id).maybeSingle(),
        sb.from("fotos").select("*").eq("sessao_id", id).order("ordem"),
        sb.from("palmas").select("*").eq("sessao_id", id),
      ]);
      erro(s.error || f.error || p.error);
      if (!s.data) return null;
      return { sessao: s.data, fotos: f.data.map(comUrl), palmas: p.data };
    },

    async getPalma(id) {
      const { data } = await sb.from("palmas").select("*").eq("id", id).maybeSingle();
      return data;
    },

    async createSession(dados) {
      const { data, error } = await sb.from("sessoes").insert(dados).select().single();
      erro(error);
      return data;
    },

    async updateSession(id, patch) {
      const { data, error } = await sb.from("sessoes").update({ ...patch, atualizado_em: new Date().toISOString() }).eq("id", id).select().single();
      erro(error);
      return data;
    },

    // ---- fotos
    async uploadPhoto(sessaoId, blob, { largura, altura } = {}) {
      const u = await usuario();
      if (!u) throw new Error("Entre como vendedor primeiro.");
      const caminho = `${u.id}/${sessaoId}/${uid()}.jpg`;
      const up = await sb.storage.from(BUCKET).upload(caminho, blob, { contentType: blob.type || "image/jpeg", upsert: false });
      erro(up.error);
      const { count } = await sb.from("fotos").select("id", { count: "exact", head: true }).eq("sessao_id", sessaoId);
      const { data, error } = await sb.from("fotos").insert({ sessao_id: sessaoId, caminho, largura, altura, ordem: count || 0 }).select().single();
      erro(error);
      return comUrl(data);
    },

    async deletePhoto(fotoId) {
      const { data: ocupadas } = await sb.from("palmas").select("id").eq("foto_id", fotoId).neq("status", "disponivel").limit(1);
      if (ocupadas && ocupadas.length) throw new Error("Há palmas reservadas ou vendidas nesta foto.");
      const { data: f } = await sb.from("fotos").select("caminho").eq("id", fotoId).maybeSingle();
      const { error } = await sb.from("fotos").delete().eq("id", fotoId);
      erro(error);
      if (f) await sb.storage.from(BUCKET).remove([f.caminho]);
    },

    // ---- palmas
    async savePalmas(sessaoId, fotoId, lista) {
      const { data: atuais, error: e1 } = await sb.from("palmas").select("id, status").eq("foto_id", fotoId);
      erro(e1);
      const ids = new Set(lista.map((b) => b.id));
      const remover = atuais.filter((p) => !ids.has(p.id) && p.status === "disponivel").map((p) => p.id);
      if (remover.length) {
        const { error } = await sb.from("palmas").delete().in("id", remover).eq("status", "disponivel");
        erro(error);
      }
      if (lista.length) {
        const linhas = lista.map((b) => ({
          id: b.id, sessao_id: sessaoId, foto_id: fotoId, rotulo: b.rotulo,
          x: b.x, y: b.y, w: b.w, h: b.h, preco: Number(b.preco) || 0,
        }));
        const { error } = await sb.from("palmas").upsert(linhas, { onConflict: "id" });
        erro(error);
      }
    },

    async detectPalmas(foto) {
      const { data, error } = await sb.functions.invoke("detectar-palmas", { body: { image_url: foto.url } });
      if (error) {
        let msg = error.message;
        try { const j = await error.context.json(); msg = j.error || msg; } catch {}
        throw new Error("Falha na detecção: " + msg);
      }
      return data.palmas || [];
    },

    // ---- reserva
    async reservar(palmaId, d) {
      // O banco decide se o telefone é obrigatório (só o dono da venda pode reservar sem).
      const { data, error } = await sb.rpc("reservar_palma", {
        p_palma_id: palmaId, p_nome: d.nome, p_telefone: d.telefone || "", p_metodo: d.metodo,
        p_endereco: d.endereco || null, p_lat: d.lat ?? null, p_lng: d.lng ?? null,
        p_entrega_inicio: d.entrega_inicio || null, p_entrega_fim: d.entrega_fim || null,
      });
      erro(error);
      return data;
    },

    async verTicket(codigo, token) {
      const { data, error } = await sb.rpc("ver_ticket", { p_codigo: codigo, p_token: token });
      erro(error);
      return { ...data, foto_url: fotoUrl(data.foto_caminho) };
    },

    // ---- tickets (vendedor)
    async listTickets(sessaoId) {
      await sb.rpc("liberar_vencidas");
      const { data, error } = await sb.from("tickets").select("*, palmas(rotulo)").eq("sessao_id", sessaoId).order("criado_em", { ascending: false });
      erro(error);
      return data.map((t) => ({ ...t, rotulo: t.palmas?.rotulo || "?" }));
    },

    // Busca por código (BAN-XXXXX) ou por parte do telefone. O RLS limita às vendas do vendedor.
    async buscarTickets(termo) {
      await sb.rpc("liberar_vencidas");
      const q = String(termo).toUpperCase().trim();
      const digitos = q.replace(/\D/g, "");
      let consulta = sb.from("tickets").select("*, palmas(rotulo), sessoes(titulo)").order("criado_em", { ascending: false }).limit(20);
      if (q.startsWith("BAN-")) consulta = consulta.eq("codigo", q);
      else if (digitos.length >= 4) consulta = consulta.like("comprador_telefone", `%${digitos}%`);
      else return [];
      const { data, error } = await consulta;
      erro(error);
      return data.map((t) => ({ ...t, rotulo: t.palmas?.rotulo || "?", sessao_titulo: t.sessoes?.titulo || "" }));
    },

    async atualizarTicket(id, status) {
      const { error } = await sb.rpc("atualizar_ticket", { p_ticket_id: id, p_status: status });
      erro(error);
    },

    async liberarVencidas() {
      const { data } = await sb.rpc("liberar_vencidas");
      return data || 0;
    },

    // ---- tempo real
    subscribeSessao(sessaoId, cb) {
      const ch = sb
        .channel("sessao-" + sessaoId + "-" + uid())
        .on("postgres_changes", { event: "*", schema: "public", table: "palmas", filter: `sessao_id=eq.${sessaoId}` }, (p) => cb({ tipo: "palmas", payload: p }))
        .on("postgres_changes", { event: "*", schema: "public", table: "sessoes", filter: `id=eq.${sessaoId}` }, (p) => cb({ tipo: "sessao", payload: p }))
        .subscribe();
      return () => sb.removeChannel(ch);
    },

    subscribeVendedor(cb) {
      // O RLS garante que o vendedor só recebe tickets das próprias sessões.
      const ch = sb
        .channel("vendedor-" + uid())
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "tickets" }, (p) => cb({ tipo: "ticket_novo", sessao_id: p.new.sessao_id, ticket: p.new, local: false }))
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "tickets" }, (p) => cb({ tipo: "ticket_atualizado", sessao_id: p.new.sessao_id, ticket: p.new, local: true }))
        .subscribe();
      return () => sb.removeChannel(ch);
    },
  };
}
