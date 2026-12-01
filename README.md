# 🍌 Banana Checker

Checkout web para venda de palmas de banana por foto.

- O **vendedor** tira fotos das bananas e cria uma **sessão de venda**. A IA marca cada palma na foto (P1, P2, …) e ele ajusta se precisar.
- O **cliente** abre o link, toca na palma que quer e reserva. A palma **trava na hora para todo mundo** (tempo real).
- Cada palma reservada gera um **ticket** próprio (ex.: `BAN-7KQ2M`), **ligado ao WhatsApp do comprador** (obrigatório), para pagar **por Pix** (QR Code + Copia e Cola gerados no ticket) ou **na hora** da retirada/entrega.
- **Entrega opcional:** o comprador pode informar endereço, anexar a localização do celular (link para o mapa) e o horário em que pode receber. O vendedor vê tudo no ticket e tem um filtro "Entregas" ordenado pelo horário. Cada venda pode aceitar entrega ou ser só retirada.
- O vendedor é **notificado** (alerta na tela, som, vibração e notificação do navegador) e confirma pagamento e entrega pelo painel ou digitando o código do ticket.
- O vendedor pode **editar, encerrar ou reabrir** a sessão. Ela também fecha sozinha na data de validade das bananas.
- Palmas com **etiqueta de nome** na foto (reserva feita no papel) são detectadas pela IA e já entram como reservadas.

## Rodar agora (modo demonstração)

Sem configurar nada, o app roda em **modo demonstração**: os dados ficam no navegador e as abas se sincronizam entre si.

```bash
cd banana-checker
node scripts/build.mjs           # sem .env → modo demonstração
python3 -m http.server 8080      # ou: npx serve .
```

Abra `http://localhost:8080` em **duas abas**: numa reserve uma palma e veja a outra travar na hora; na aba do vendedor aparece o aviso.
(Precisa ser servido por HTTP — abrir o `index.html` direto do disco não carrega os módulos.)

## Colocar em produção com Supabase

1. **Crie um projeto** em supabase.com.
2. **Banco:** abra *SQL Editor* e rode, nesta ordem, `supabase/migrations/001_banana_checker.sql` e `002_telefone_entrega.sql` (ou `supabase db push`).
   Isso cria as tabelas, as regras de acesso (RLS), as funções de reserva atômica, o bucket de fotos e o tempo real.
3. **Login do vendedor:** em *Authentication > Providers* deixe *Email* ativo. Para testar mais rápido, desative "Confirm email".
   Depois de criar a sua conta pelo app, você pode desligar novos cadastros (*Authentication > Settings*) para ninguém mais virar vendedor.
4. **Chaves (local):** copie `.env.example` para `.env`, preencha com a *Project URL* e a chave *anon / publishable* (*Project Settings > API*) e rode `node scripts/build.mjs`. Isso gera `js/env.js`, que o app lê. Nem `.env` nem `js/env.js` vão para o Git.
5. **Detecção por IA** (opcional, mas recomendado):
   ```bash
   supabase functions deploy detectar-palmas
   supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
   ```
   Sem a função, o vendedor marca as palmas arrastando o dedo sobre a foto.
6. **(Opcional) liberar reservas vencidas a cada minuto:** ative a extensão `pg_cron` e rode a linha comentada no fim do SQL.
   Sem isso, as reservas vencidas são liberadas sempre que alguém abre a venda ou tenta reservar.
7. **Publicar o site:** veja "GitHub Pages" abaixo. Em outra hospedagem estática (Vercel, Netlify, Cloudflare Pages), use `node scripts/build.mjs --dist` como comando de build e `dist` como pasta de saída, com as mesmas variáveis cadastradas no painel deles.

## GitHub Pages com variáveis injetadas

O workflow `.github/workflows/deploy.yml` roda a cada push na `main`. Ele gera `js/env.js` a partir dos Secrets do repositório, monta `dist/` só com os arquivos do site e publica no Pages.

1. **Settings > Secrets and variables > Actions > Secrets:** crie `SUPABASE_URL` e `SUPABASE_ANON_KEY`.
2. **Mesma tela, aba Variables (opcional):** `NOME_DA_BANCA`. Para publicar sem Supabase (modo demo), crie `PERMITIR_DEMO=true`.
3. **Settings > Pages > Build and deployment > Source:** *GitHub Actions*.
4. Dê push na `main` (ou rode o workflow em *Actions > Deploy no GitHub Pages > Run workflow*).
5. **No Supabase**, em *Authentication > URL Configuration*, coloque o endereço do site (ex.: `https://seu-usuario.github.io/banana-checker/`) em *Site URL* e em *Redirect URLs*. Assim o link de confirmação de e-mail volta para o app.

O build **falha de propósito** se: faltar um dos dois secrets (a menos que `PERMITIR_DEMO=true`), a URL não for `https://…`, ou a chave for a `service_role` / `sb_secret_…`.

> ⚠️ **O que isso protege e o que não protege.** As chaves saem do repositório e dos logs. Mas a chave *anon/publishable* **sempre chega ao navegador**: qualquer pessoa pode lê-la em `js/env.js` no site publicado. Isso é esperado no Supabase — ela foi feita para ser pública, e quem protege os dados são as regras de RLS do `001`/`002`. O que nunca pode ir para o front-end é a `service_role`/`sb_secret_…` (o build bloqueia) e a `ANTHROPIC_API_KEY` (fica nos secrets da Edge Function).

## Como funciona

| Tela | Rota | Quem usa |
|---|---|---|
| Vendas abertas | `#/` | cliente |
| Fotos com palmas clicáveis | `#/s/<id-da-sessão>` | cliente (link que o vendedor compartilha) |
| Ticket com Pix | `#/t/<código>/<token>` | cliente |
| Meus tickets (salvos no aparelho) | `#/meus` | cliente |
| Painel, conferir ticket, minhas vendas | `#/vendedor` | vendedor |
| Nova venda | `#/vendedor/nova` | vendedor |
| Editor de palmas / tickets / ajustes | `#/vendedor/s/<id>/palmas\|tickets\|ajustes` | vendedor |

**Sem venda dupla:** a reserva roda na função `reservar_palma` do Postgres, que trava a linha da palma (`FOR UPDATE`) antes de checar e mudar o status. Além disso, um índice único impede dois tickets ativos para a mesma palma.

**Privacidade:** qualquer pessoa vê fotos e status das palmas, mas nome, telefone e endereço dos compradores só o vendedor dono da sessão lê. O cliente vê o próprio ticket com código + token secreto do link.

**Status**
- Palma: `disponivel` → `reservada` → `vendida` (ou volta a `disponivel` se o ticket for cancelado ou expirar).
- Ticket: `pendente` → `pago` → `entregue`, ou `cancelado` / `expirado`.
- Só reserva por **Pix** expira (prazo configurável na venda). "Pagar na hora" fica reservada até o vendedor confirmar ou cancelar — útil quando a entrega é marcada para mais tarde.

**Telefone:** guardado só com dígitos e o 55 na frente (ex.: `5592991234567`). O banco recusa reserva sem WhatsApp válido, exceto quando é o próprio vendedor reservando para alguém (etiqueta com nome na foto). No painel, "Conferir ticket" aceita o código ou parte do telefone.

## Limitações conhecidas e próximos passos

- **Confirmação do Pix é manual.** O QR Code é um Pix estático (padrão do Banco Central) com valor e o código do ticket como identificador; o vendedor confere no banco e toca em "Pagamento recebido". Para confirmação automática, troque por uma cobrança Pix de um PSP (Mercado Pago, Efí, Asaas…) e marque o ticket como pago no webhook.
- **Notificações com o app fechado** precisam de Web Push (service worker + VAPID) ou de um aviso por WhatsApp/Telegram disparado por um Database Webhook do Supabase. Hoje o alerta chega enquanto o painel do vendedor está aberto (inclusive em segundo plano, via notificação do navegador).
- A detecção por IA erra às vezes quando as palmas se encostam. O editor deixa mover, redimensionar, apagar e desenhar caixas.

## Estrutura

```
index.html
css/style.css
js/config.js              ← lê js/env.js (sem ele = demo)
js/env.js                 ← GERADO, fora do Git
scripts/build.mjs         ← gera js/env.js e dist/ a partir do .env ou dos Secrets
.github/workflows/deploy.yml ← deploy no GitHub Pages
.env.example              ← modelo do .env
js/app.js                 ← telas, roteador, editor de palmas, avisos
js/backend-supabase.js    ← acesso ao Supabase
js/backend-demo.js        ← mesmo contrato, em localStorage (demo)
js/pix.js                 ← Pix Copia e Cola (BR Code + CRC16)
js/vendor/qrcode.js       ← gerador de QR Code (MIT, Kazuhiko Arase)
demo/bananas.jpg          ← foto de exemplo do modo demo
supabase/migrations/001_banana_checker.sql
supabase/migrations/002_telefone_entrega.sql
supabase/functions/detectar-palmas/index.ts
```
