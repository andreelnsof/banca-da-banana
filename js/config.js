// Configuração do app.
//
// Os valores NÃO ficam no repositório: vêm de js/env.js, que é gerado
//   - no seu computador, a partir do arquivo .env:   node scripts/build.mjs
//   - no GitHub Pages, a partir dos Secrets do repositório (workflow deploy.yml).
// js/env.js está no .gitignore. Sem ele, o app roda em MODO DEMONSTRAÇÃO.

let env = {};
try {
  env = (await import("./env.js")).default || {};
} catch {
  // sem env.js → modo demonstração
}

export const SUPABASE_URL = env.SUPABASE_URL || "";
export const SUPABASE_ANON_KEY = env.SUPABASE_ANON_KEY || "";
export const NOME_DA_BANCA = env.NOME_DA_BANCA || "Banca de Bananas";
