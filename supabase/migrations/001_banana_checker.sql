-- =====================================================================
-- Banana Checker — esquema do banco (Supabase / Postgres)
-- Rode no SQL Editor do Supabase ou com `supabase db push`.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------

-- Uma sessão de venda = um lote de fotos com palmas à venda.
create table if not exists public.sessoes (
  id              uuid primary key default gen_random_uuid(),
  vendedor_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  titulo          text not null,
  descricao       text,
  preco_padrao    numeric(10,2) not null default 0,
  pix_chave       text,
  pix_nome        text,
  pix_cidade      text,
  minutos_reserva int  not null default 30 check (minutos_reserva >= 0), -- 0 = reserva não expira
  status          text not null default 'aberta' check (status in ('aberta','encerrada')),
  expira_em       timestamptz,                                           -- validade das bananas
  criado_em       timestamptz not null default now(),
  atualizado_em   timestamptz not null default now()
);

create table if not exists public.fotos (
  id         uuid primary key default gen_random_uuid(),
  sessao_id  uuid not null references public.sessoes(id) on delete cascade,
  caminho    text not null,          -- caminho no bucket "fotos"
  largura    int,
  altura     int,
  ordem      int not null default 0,
  criado_em  timestamptz not null default now()
);

-- Cada palma é um retângulo na foto (coordenadas de 0 a 1).
create table if not exists public.palmas (
  id             uuid primary key default gen_random_uuid(),
  sessao_id      uuid not null references public.sessoes(id) on delete cascade,
  foto_id        uuid not null references public.fotos(id) on delete cascade,
  rotulo         text not null,      -- P1, P2, ...
  x real not null, y real not null, w real not null, h real not null,
  preco          numeric(10,2) not null default 0,
  status         text not null default 'disponivel'
                 check (status in ('disponivel','reservada','vendida')),
  atualizado_em  timestamptz not null default now()
);

create table if not exists public.tickets (
  id                 uuid primary key default gen_random_uuid(),
  codigo             text not null unique,            -- ex.: BAN-7KQ2M
  token              uuid not null default gen_random_uuid(), -- segredo do comprador
  sessao_id          uuid not null references public.sessoes(id) on delete cascade,
  palma_id           uuid not null references public.palmas(id) on delete cascade,
  comprador_nome     text not null,
  comprador_telefone text,
  metodo             text not null check (metodo in ('pix','na_hora')),
  valor              numeric(10,2) not null,
  status             text not null default 'pendente'
                     check (status in ('pendente','pago','entregue','cancelado','expirado')),
  expira_em          timestamptz,
  criado_em          timestamptz not null default now(),
  pago_em            timestamptz,
  entregue_em        timestamptz
);

-- Garantia final contra venda dupla: só um ticket ativo por palma.
create unique index if not exists tickets_um_ativo_por_palma
  on public.tickets(palma_id) where status in ('pendente','pago','entregue');

create index if not exists palmas_sessao_idx  on public.palmas(sessao_id);
create index if not exists fotos_sessao_idx   on public.fotos(sessao_id);
create index if not exists tickets_sessao_idx on public.tickets(sessao_id);

-- ---------------------------------------------------------------------
-- Funções auxiliares
-- ---------------------------------------------------------------------

create or replace function public.eh_dono(p_sessao uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from sessoes where id = p_sessao and vendedor_id = auth.uid());
$$;

create or replace function public.gerar_codigo()
returns text language plpgsql set search_path = public as $$
declare
  alfabeto text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  c text;
begin
  loop
    c := 'BAN-';
    for i in 1..5 loop
      c := c || substr(alfabeto, 1 + floor(random() * length(alfabeto))::int, 1);
    end loop;
    exit when not exists (select 1 from tickets where codigo = c);
  end loop;
  return c;
end $$;

-- Libera palmas cujas reservas pendentes passaram do prazo.
create or replace function public.liberar_vencidas()
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  with vencidos as (
    update tickets set status = 'expirado'
     where status = 'pendente' and expira_em is not null and expira_em < now()
     returning palma_id
  )
  update palmas p set status = 'disponivel', atualizado_em = now()
    from vencidos v
   where p.id = v.palma_id and p.status = 'reservada';
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------------------------------------------------------------------
-- RPC: reservar uma palma (atômico — trava a linha com FOR UPDATE)
-- Pode ser chamada por qualquer pessoa (anon) e pelo vendedor.
-- ---------------------------------------------------------------------
create or replace function public.reservar_palma(
  p_palma_id uuid, p_nome text, p_telefone text, p_metodo text
) returns json language plpgsql security definer set search_path = public as $$
declare
  v_palma  palmas;
  v_sessao sessoes;
  v_codigo text;
  v_token  uuid;
  v_exp    timestamptz;
begin
  if coalesce(trim(p_nome), '') = '' then
    raise exception 'Informe seu nome.';
  end if;
  if p_metodo not in ('pix', 'na_hora') then
    raise exception 'Forma de pagamento inválida.';
  end if;

  perform liberar_vencidas();

  select * into v_palma from palmas where id = p_palma_id for update;
  if not found then
    raise exception 'Palma não encontrada.';
  end if;

  select * into v_sessao from sessoes where id = v_palma.sessao_id;
  if v_sessao.status <> 'aberta'
     or (v_sessao.expira_em is not null and v_sessao.expira_em < now()) then
    raise exception 'Esta sessão de venda já foi encerrada.';
  end if;

  if v_palma.status <> 'disponivel' then
    raise exception 'Essa palma acabou de ser reservada por outra pessoa.';
  end if;

  if v_sessao.minutos_reserva > 0 then
    v_exp := now() + make_interval(mins => v_sessao.minutos_reserva);
  end if;

  v_codigo := gerar_codigo();

  insert into tickets (codigo, sessao_id, palma_id, comprador_nome, comprador_telefone,
                       metodo, valor, expira_em)
  values (v_codigo, v_sessao.id, v_palma.id, left(trim(p_nome), 60),
          left(coalesce(p_telefone, ''), 20), p_metodo, v_palma.preco, v_exp)
  returning token into v_token;

  update palmas set status = 'reservada', atualizado_em = now() where id = v_palma.id;

  return json_build_object('codigo', v_codigo, 'token', v_token);
end $$;

-- ---------------------------------------------------------------------
-- RPC: o comprador vê o próprio ticket (precisa do código + token)
-- ---------------------------------------------------------------------
create or replace function public.ver_ticket(p_codigo text, p_token uuid)
returns json language plpgsql security definer set search_path = public as $$
declare r json;
begin
  perform liberar_vencidas();
  select json_build_object(
    'id', t.id, 'codigo', t.codigo, 'status', t.status, 'metodo', t.metodo,
    'valor', t.valor, 'expira_em', t.expira_em, 'criado_em', t.criado_em,
    'comprador_nome', t.comprador_nome,
    'palma', json_build_object('id', p.id, 'rotulo', p.rotulo,
                               'x', p.x, 'y', p.y, 'w', p.w, 'h', p.h),
    'foto_caminho', f.caminho,
    'sessao', json_build_object('id', s.id, 'titulo', s.titulo,
                                'pix_chave', s.pix_chave, 'pix_nome', s.pix_nome,
                                'pix_cidade', s.pix_cidade)
  ) into r
  from tickets t
  join palmas p  on p.id = t.palma_id
  join fotos f   on f.id = p.foto_id
  join sessoes s on s.id = t.sessao_id
  where t.codigo = upper(trim(p_codigo)) and t.token = p_token;

  if r is null then
    raise exception 'Ticket não encontrado.';
  end if;
  return r;
end $$;

-- ---------------------------------------------------------------------
-- RPC: vendedor muda o status de um ticket (mantém a palma coerente)
-- ---------------------------------------------------------------------
create or replace function public.atualizar_ticket(p_ticket_id uuid, p_status text)
returns void language plpgsql security definer set search_path = public as $$
declare v tickets;
begin
  select * into v from tickets where id = p_ticket_id for update;
  if not found or not eh_dono(v.sessao_id) then
    raise exception 'Ticket não encontrado.';
  end if;
  if p_status not in ('pago', 'entregue', 'cancelado') then
    raise exception 'Status inválido.';
  end if;
  if v.status in ('cancelado', 'expirado') then
    raise exception 'Este ticket não está mais ativo.';
  end if;

  update tickets set
    status      = p_status,
    pago_em     = case when p_status in ('pago','entregue') then coalesce(pago_em, now()) else pago_em end,
    entregue_em = case when p_status = 'entregue' then now() else entregue_em end
  where id = v.id;

  update palmas set
    status = case when p_status = 'cancelado' then 'disponivel' else 'vendida' end,
    atualizado_em = now()
  where id = v.palma_id;
end $$;

grant execute on function public.reservar_palma(uuid, text, text, text) to anon, authenticated;
grant execute on function public.ver_ticket(text, uuid)                 to anon, authenticated;
grant execute on function public.liberar_vencidas()                      to anon, authenticated;
grant execute on function public.atualizar_ticket(uuid, text)            to authenticated;

-- ---------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------
alter table public.sessoes enable row level security;
alter table public.fotos   enable row level security;
alter table public.palmas  enable row level security;
alter table public.tickets enable row level security;

-- Qualquer pessoa com o link vê sessões, fotos e palmas (sem dados pessoais).
create policy "sessoes: leitura publica" on public.sessoes for select using (true);
create policy "sessoes: dono cria"       on public.sessoes for insert to authenticated with check (vendedor_id = auth.uid());
create policy "sessoes: dono altera"     on public.sessoes for update to authenticated using (vendedor_id = auth.uid()) with check (vendedor_id = auth.uid());
create policy "sessoes: dono apaga"      on public.sessoes for delete to authenticated using (vendedor_id = auth.uid());

create policy "fotos: leitura publica" on public.fotos for select using (true);
create policy "fotos: dono escreve"    on public.fotos for all to authenticated
  using (eh_dono(sessao_id)) with check (eh_dono(sessao_id));

create policy "palmas: leitura publica" on public.palmas for select using (true);
create policy "palmas: dono escreve"    on public.palmas for all to authenticated
  using (eh_dono(sessao_id)) with check (eh_dono(sessao_id));

-- Tickets têm nome/telefone: só o vendedor dono lê. Compradores usam ver_ticket().
-- Inserção só pela RPC reservar_palma (security definer).
create policy "tickets: dono le" on public.tickets for select to authenticated using (eh_dono(sessao_id));

-- ---------------------------------------------------------------------
-- Realtime (bloqueio instantâneo para compradores + aviso ao vendedor)
-- ---------------------------------------------------------------------
alter table public.palmas  replica identity full;
alter table public.tickets replica identity full;
alter publication supabase_realtime add table public.palmas, public.tickets, public.sessoes;

-- ---------------------------------------------------------------------
-- Storage: bucket público para as fotos
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('fotos', 'fotos', true)
on conflict (id) do nothing;

create policy "fotos: vendedor envia" on storage.objects for insert to authenticated
  with check (bucket_id = 'fotos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "fotos: vendedor apaga" on storage.objects for delete to authenticated
  using (bucket_id = 'fotos' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------------------------------------------------------------------
-- (Opcional) liberar reservas vencidas a cada minuto com pg_cron.
-- Ative a extensão pg_cron em Database > Extensions e descomente:
-- select cron.schedule('liberar-vencidas', '* * * * *', $$select public.liberar_vencidas()$$);
-- ---------------------------------------------------------------------
