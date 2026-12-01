// Edge Function: detectar-palmas
// Recebe a URL de uma foto do bucket "fotos" e devolve as palmas encontradas:
// { palmas: [{ x, y, w, h, etiqueta }] } com coordenadas de 0 a 1.
//
// Deploy:  supabase functions deploy detectar-palmas
// Segredo: supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
// (opcional) supabase secrets set ANTHROPIC_MODEL=claude-sonnet-5-5

import { encodeBase64 } from "jsr:@std/encoding@1/base64";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const PROMPT = `Você está vendo uma foto, tirada de cima, de palmas (pencas) de banana à venda numa banca.
Encontre CADA palma separada (um conjunto de bananas presas ao mesmo talo). Não marque bananas soltas
nem divida uma palma em duas. Para cada palma, dê o retângulo que a envolve.

Use coordenadas numa escala de 0 a 1000 relativas à imagem inteira:
x = borda esquerda, y = borda de cima, w = largura, h = altura.

Algumas palmas podem ter uma etiqueta colada com o nome de quem já reservou (papel colorido com
um nome escrito). Se houver, coloque o nome lido em "etiqueta"; senão use null.

Responda APENAS com JSON, sem texto antes ou depois, neste formato:
{"palmas":[{"x":120,"y":80,"w":230,"h":210,"etiqueta":null}]}
Ordene da esquerda para a direita, de cima para baixo.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return json({ error: "ANTHROPIC_API_KEY não configurada na função." }, 500);
  const model = Deno.env.get("ANTHROPIC_MODEL") ?? "claude-sonnet-5-5";

  let imageUrl = "";
  try { ({ image_url: imageUrl } = await req.json()); } catch { /* corpo inválido */ }

  // Só aceita fotos do próprio bucket (evita que a função vire um proxy aberto).
  const base = `${Deno.env.get("SUPABASE_URL")}/storage/v1/object/public/fotos/`;
  if (!imageUrl || !imageUrl.startsWith(base)) return json({ error: "Foto inválida." }, 400);

  const img = await fetch(imageUrl);
  if (!img.ok) return json({ error: "Não consegui baixar a foto." }, 400);
  const mediaType = (img.headers.get("content-type") ?? "image/jpeg").split(";")[0];
  const data = encodeBase64(new Uint8Array(await img.arrayBuffer()));

  const resp = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model,
      max_tokens: 2000,
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mediaType, data } },
          { type: "text", text: PROMPT },
        ],
      }],
    }),
  });
  if (!resp.ok) return json({ error: `IA respondeu ${resp.status}: ${(await resp.text()).slice(0, 300)}` }, 502);

  const out = await resp.json();
  const texto: string = (out.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
  const bruto = texto.slice(texto.indexOf("{"), texto.lastIndexOf("}") + 1);

  let palmas: Array<Record<string, unknown>> = [];
  try { palmas = JSON.parse(bruto).palmas ?? []; } catch { return json({ error: "A IA não devolveu um JSON válido." }, 502); }

  const n = (v: unknown) => Math.min(1, Math.max(0, Number(v) / 1000 || 0));
  const resultado = palmas
    .map((p) => ({
      x: n(p.x), y: n(p.y), w: n(p.w), h: n(p.h),
      etiqueta: typeof p.etiqueta === "string" && p.etiqueta.trim() ? p.etiqueta.trim().slice(0, 60) : null,
    }))
    .filter((p) => p.w > 0.02 && p.h > 0.02);

  return json({ palmas: resultado });
});
