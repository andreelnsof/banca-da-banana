-- =====================================================================
-- Banana Checker — 002: telefone obrigatório + entrega opcional
-- Rode DEPOIS do 001 (ou use `supabase db push`, que aplica em ordem).
-- =====================================================================

-- Sessão: o vendedor escolhe se aceita entregas.
alter table public.sessoes add column if not exists entrega_ativa boolean not null default true;

-- Ticket: dados de entrega (todos opcionais). Telefone fica só com dígitos (ex.: 5592991234567).
alter table public.tickets
  add column if not exists entrega_endereco text,
  add column if not exists entrega_lat      double precision,
  add column if not exists entrega_lng      double precision,
  add column if not exists entrega_inicio   timestamptz,
  add column if not exists entrega_fim      timestamptz;

alter table public.tickets drop constraint if exists tickets_entrega_janela_ok;
alter table public.tickets add constraint tickets_entrega_janela_ok
  check (entrega_fim is null or entrega_inicio is null or entrega_fim > entrega_inicio);

create index if not exists tickets_telefone_idx on public.tickets(comprador_telefone);

-- Normaliza telefone brasileiro: só dígitos, com 55 na frente.
create or replace function public.normalizar_telefone(p text)
returns text language sql immutable as $$
  select case
    when length(d) in (10, 11) then '55' || d
    else d
  end
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x;
$$;

-- ---------------------------------------------------------------------
-- reservar_palma: agora exige WhatsApp (exceto quando é o próprio vendedor
-- reservando para alguém) e aceita os dados de entrega.
-- ---------------------------------------------------------------------
drop function if exists public.reservar_palma(uuid, text, text, text);

create or replace function public.reservar_palma(
  p_palma_id        uuid,
  p_nome            text,
  p_telefone        text,
  p_metodo          text,
  p_endereco        text        default null,
  p_lat             double precision default null,
  p_lng             double precision default null,
  p_entrega_inicio  timestamptz default null,
  p_entrega_fim     timestamptz default null
) returns json language plpgsql security definer set search_path = public as $$
declare
  v_palma   palmas;
  v_sessao  sessoes;
  v_codigo  text;
  v_token   uuid;
  v_exp     timestamptz;
  v_tel     text := normalizar_telefone(p_telefone);
  v_dono    boolean;
  v_entrega boolean;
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
  v_dono := (v_sessao.vendedor_id = auth.uid());

  if not v_dono and length(v_tel) not between 12 and 13 then
    raise exception 'Informe um WhatsApp válido, com DDD.';
  end if;
  if v_tel = '' then v_tel := null; end if;

  v_entrega := coalesce(trim(p_endereco), '') <> '' or p_lat is not null
               or p_entrega_inicio is not null or p_entrega_fim is not null;
  if v_entrega and not v_sessao.entrega_ativa and not v_dono then
    raise exception 'Esta venda não está fazendo entregas — só retirada.';
  end if;
  if p_entrega_inicio is not null and p_entrega_fim is not null and p_entrega_fim <= p_entrega_inicio then
    raise exception 'O horário final da entrega precisa ser depois do inicial.';
  end if;
  if (p_lat is null) <> (p_lng is null)
     or (p_lat is not null and (p_lat not between -90 and 90 or p_lng not between -180 and 180)) then
    raise exception 'Localização inválida.';
  end if;

  if v_sessao.status <> 'aberta'
     or (v_sessao.expira_em is not null and v_sessao.expira_em < now()) then
    raise exception 'Esta sessão de venda já foi encerrada.';
  end if;

  if v_palma.status <> 'disponivel' then
    raise exception 'Essa palma acabou de ser reservada por outra pessoa.';
  end if;

  -- Só a reserva via Pix tem prazo; "pagar na hora" fica até o vendedor resolver.
  if v_sessao.minutos_reserva > 0 and p_metodo = 'pix' then
    v_exp := now() + make_interval(mins => v_sessao.minutos_reserva);
  end if;

  v_codigo := gerar_codigo();

  insert into tickets (codigo, sessao_id, palma_id, comprador_nome, comprador_telefone,
                       metodo, valor, expira_em,
                       entrega_endereco, entrega_lat, entrega_lng, entrega_inicio, entrega_fim)
  values (v_codigo, v_sessao.id, v_palma.id, left(trim(p_nome), 60), v_tel,
          p_metodo, v_palma.preco, v_exp,
          nullif(left(trim(coalesce(p_endereco, '')), 300), ''), p_lat, p_lng, p_entrega_inicio, p_entrega_fim)
  returning token into v_token;

  update palmas set status = 'reservada', atualizado_em = now() where id = v_palma.id;

  return json_build_object('codigo', v_codigo, 'token', v_token);
end $$;

grant execute on function public.reservar_palma(uuid, text, text, text, text, double precision, double precision, timestamptz, timestamptz)
  to anon, authenticated;

-- ---------------------------------------------------------------------
-- ver_ticket: devolve também telefone e entrega (só para quem tem o token)
-- ---------------------------------------------------------------------
create or replace function public.ver_ticket(p_codigo text, p_token uuid)
returns json language plpgsql security definer set search_path = public as $$
declare r json;
begin
  perform liberar_vencidas();
  select json_build_object(
    'id', t.id, 'codigo', t.codigo, 'status', t.status, 'metodo', t.metodo,
    'valor', t.valor, 'expira_em', t.expira_em, 'criado_em', t.criado_em,
    'comprador_nome', t.comprador_nome, 'comprador_telefone', t.comprador_telefone,
    'entrega_endereco', t.entrega_endereco, 'entrega_lat', t.entrega_lat, 'entrega_lng', t.entrega_lng,
    'entrega_inicio', t.entrega_inicio, 'entrega_fim', t.entrega_fim,
    'palma', json_build_object('id', p.id, 'rotulo', p.rotulo,
                               'x', p.x, 'y', p.y, 'w', p.w, 'h', p.h),
    'foto_caminho', f.caminho, 'foto_largura', f.largura, 'foto_altura', f.altura,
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
