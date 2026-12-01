#!/usr/bin/env node
// Gera js/env.js a partir do .env (local) ou das variáveis de ambiente (GitHub Actions).
//
//   node scripts/build.mjs          → só gera js/env.js (para rodar localmente)
//   node scripts/build.mjs --dist   → gera também a pasta dist/ pronta para o GitHub Pages
//
// Sem dependências: só Node 18+.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const emCI = process.env.CI === "true";
const gerarDist = process.argv.includes("--dist");

// ---- 1. lê o .env (se existir); variáveis de ambiente reais têm prioridade
function lerDotEnv(arquivo) {
  if (!fs.existsSync(arquivo)) return {};
  const vars = {};
  for (const linha of fs.readFileSync(arquivo, "utf8").split(/\r?\n/)) {
    const m = linha.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || linha.trim().startsWith("#")) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, "");
    vars[m[1]] = v;
  }
  return vars;
}
const arquivo = lerDotEnv(path.join(raiz, ".env"));
const pegar = (nome) => (process.env[nome] ?? arquivo[nome] ?? "").trim();

const env = {
  SUPABASE_URL: pegar("SUPABASE_URL").replace(/\/+$/, ""),
  SUPABASE_ANON_KEY: pegar("SUPABASE_ANON_KEY"),
  NOME_DA_BANCA: pegar("NOME_DA_BANCA") || "Banca de Bananas",
};

// ---- 2. validações (falham o build em vez de publicar algo errado)
const erros = [];
const temUrl = !!env.SUPABASE_URL, temChave = !!env.SUPABASE_ANON_KEY;

if (temUrl !== temChave) erros.push("Defina SUPABASE_URL e SUPABASE_ANON_KEY juntas (ou nenhuma, para o modo demo).");
if (temUrl && !/^https:\/\/[^\s/]+$/.test(env.SUPABASE_URL)) erros.push("SUPABASE_URL deve ser algo como https://xxxx.supabase.co");

if (temChave) {
  const k = env.SUPABASE_ANON_KEY;
  // Chave secreta no front-end daria acesso total ao banco, ignorando o RLS. Nunca!
  if (k.startsWith("sb_secret_")) erros.push("SUPABASE_ANON_KEY é uma chave SECRETA (sb_secret_…). Use a publishable/anon.");
  const partes = k.split(".");
  if (partes.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(partes[1], "base64url").toString("utf8"));
      if (payload.role === "service_role") erros.push("SUPABASE_ANON_KEY é a service_role. Use a chave anon/publishable.");
    } catch { /* não é JWT legível: segue */ }
  } else if (!k.startsWith("sb_publishable_") && !k.startsWith("sb_secret_")) {
    console.warn("⚠️  SUPABASE_ANON_KEY não parece uma chave anon (JWT) nem publishable (sb_publishable_…). Confira.");
  }
}

if (emCI && !temChave && process.env.PERMITIR_DEMO !== "true") {
  erros.push("Secrets SUPABASE_URL / SUPABASE_ANON_KEY não encontrados no GitHub. Cadastre-os ou defina a variável PERMITIR_DEMO=true para publicar o modo demonstração.");
}

if (erros.length) {
  for (const e of erros) console.error("❌ " + e);
  process.exit(1);
}

// ---- 3. escreve js/env.js
const conteudo =
  "// Gerado por scripts/build.mjs — NÃO commite este arquivo.\n" +
  "export default " + JSON.stringify(temChave ? env : { NOME_DA_BANCA: env.NOME_DA_BANCA }, null, 2).replace(/</g, "\\u003c") + ";\n";

function escrever(destino) {
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.writeFileSync(destino, conteudo);
}
escrever(path.join(raiz, "js", "env.js"));
console.log(temChave
  ? `✅ js/env.js gerado (Supabase: ${env.SUPABASE_URL})`
  : "ℹ️  Sem Supabase configurado: js/env.js gerado em modo demonstração.");

// ---- 4. monta dist/ só com o que o site precisa (sem supabase/, scripts/, .env…)
if (gerarDist) {
  const dist = path.join(raiz, "dist");
  fs.rmSync(dist, { recursive: true, force: true });
  const publicar = ["index.html", "css", "js", "demo"];
  for (const item of publicar) {
    const origem = path.join(raiz, item);
    if (fs.existsSync(origem)) fs.cpSync(origem, path.join(dist, item), { recursive: true });
  }
  escrever(path.join(dist, "js", "env.js"));
  fs.writeFileSync(path.join(dist, ".nojekyll"), ""); // GitHub Pages serve os arquivos como estão
  console.log("✅ dist/ pronto para publicar");
}
