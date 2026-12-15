-- Despesas na planilha de backup (issue #66): a fila public.sheet_outbox passa a levar também o envio das despesas.
-- Execute depois de 20261216120000_sales_single_table_outbox.sql e de 20261214120000_payroll_close.sql.
-- Pode ser executado mais de uma vez.
--
-- As despesas não são linhas de uma tabela: as lançadas ficam no JSON de dashboard_states (área 'finance'), as
-- parcelas de notas de entrada em dashboard_states (área 'invoice') e as contas pagas em bill_reminders. Por isso
-- a fila guarda UM item "expenses" por vez (sem sale_id): ao ser enviado, o servidor monta o retrato completo das
-- despesas (api/_lib/expenses.js), compara com a aba e manda só a diferença.
--
--   * entity: 'sale' (como antes) ou 'expenses'.
--   * summary: resultado do envio de despesas ({ added, updated, removed, total }); a tela Fila da planilha mostra.
--   * enqueue_sheet_expenses(): mantém um único item pendente e o empurra para 1 minuto depois do último gatilho
--     (uma rajada de edições vira um envio só). Um item em envio não bloqueia: entra outro, com o estado mais novo.
--   * claim_sheet_expenses(): o worker pega só o item mais novo e nunca dois envios ao mesmo tempo.
--   * claim_sheet_outbox() fica só das vendas: o worker antigo (antes do deploy) nunca pega item de despesas.

alter table public.sheet_outbox add column if not exists entity text not null default 'sale';
alter table public.sheet_outbox add column if not exists summary jsonb;
alter table public.sheet_outbox alter column sale_id drop not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'sheet_outbox_entity_check' and conrelid = 'public.sheet_outbox'::regclass) then
    alter table public.sheet_outbox
      add constraint sheet_outbox_entity_check
      check (entity in ('sale', 'expenses') and (entity = 'expenses' or sale_id is not null));
  end if;
end $$;

create index if not exists sheet_outbox_entity_idx on public.sheet_outbox (entity, id desc);

-- ---------- Um item pendente de despesas, com espera de 1 minuto ----------
create or replace function public.enqueue_sheet_expenses(p_reason text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payload jsonb := case when p_reason is null then '{}'::jsonb else jsonb_build_object('reason', p_reason) end;
begin
  -- Só empurra a espera de um item que ainda não falhou: um item em espera de nova tentativa (1/5/30/120 min) mantém
  -- o seu prazo, senão quem edita despesas durante uma queda da planilha gastaria as 5 tentativas em minutos.
  update public.sheet_outbox
     set next_try_at = case when attempts = 0 then now() + interval '1 minute' else next_try_at end,
         payload = payload || v_payload,
         updated_at = now()
   where entity = 'expenses' and status = 'pending';
  if not found then
    insert into public.sheet_outbox (entity, op, payload, next_try_at)
    values ('expenses', 'upsert', v_payload, now() + interval '1 minute');
  end if;
end;
$$;

-- ---------- Gatilhos ----------
-- Quem grava (o painel, direto em bill_reminders, e save_dashboard_state) não tem permissão na fila: as funções
-- de gatilho rodam como o dono (security definer) e não ficam expostas na API.
create or replace function public.sheet_expenses_from_state()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.enqueue_sheet_expenses();
  return new;
end;
$$;

-- Primeira gravação de uma área que tem despesas.
drop trigger if exists sheet_expenses_state_insert on public.dashboard_states;
create trigger sheet_expenses_state_insert after insert on public.dashboard_states
  for each row when (new.area in ('finance', 'invoice'))
  execute function public.sheet_expenses_from_state();

-- Só o que muda despesa conta: lançadas, ajustes e ligações (finance); notas de entrada lançadas (invoice).
-- Emitir nota ou registrar recebimento mexe no payload da área invoice sem mudar nenhuma despesa.
drop trigger if exists sheet_expenses_state_update on public.dashboard_states;
create trigger sheet_expenses_state_update after update on public.dashboard_states
  for each row
  when (
    (new.area = 'finance' and (
      (new.payload #> '{datasets,expenses}', new.payload -> 'expenseOverrides', new.payload -> 'billLinks')
      is distinct from
      (old.payload #> '{datasets,expenses}', old.payload -> 'expenseOverrides', old.payload -> 'billLinks')))
    or
    (new.area = 'invoice' and (new.payload -> 'incoming') is distinct from (old.payload -> 'incoming'))
  )
  execute function public.sheet_expenses_from_state();

-- Contas: só importa conta paga (ou que deixou de ser paga) e o que aparece na despesa dela.
create or replace function public.sheet_expenses_from_bill()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.paid_at is not null then perform public.enqueue_sheet_expenses(); end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.paid_at is not null then perform public.enqueue_sheet_expenses(); end if;
    return new;
  end if;
  -- "kind" (folha) só existe depois de 20261214120000_payroll_close.sql: lido pelo jsonb, a migração não depende da ordem.
  if (old.paid_at is not null or new.paid_at is not null)
     and (old.paid_at, old.paid_on, old.paid_amount, old.amount, old.title, to_jsonb(old) ->> 'kind')
         is distinct from (new.paid_at, new.paid_on, new.paid_amount, new.amount, new.title, to_jsonb(new) ->> 'kind') then
    perform public.enqueue_sheet_expenses();
  end if;
  return new;
end;
$$;

drop trigger if exists sheet_expenses_bill on public.bill_reminders;
create trigger sheet_expenses_bill after insert or update or delete on public.bill_reminders
  for each row execute function public.sheet_expenses_from_bill();

-- ---------- Pegar itens da fila ----------
-- claim_sheet_outbox continua sendo só das vendas (o worker antigo, ainda em produção, chama só ela e não conhece
-- despesas): assim esta migração pode ir antes do deploy do painel. O envio de despesas tem a sua própria função.
create or replace function public.claim_sheet_outbox(p_limit integer default 100, p_lease_seconds integer default 120)
returns setof public.sheet_outbox
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.sheet_outbox o
     set status = 'superseded', updated_at = now()
   where o.status = 'pending'
     and o.entity = 'sale'
     and exists (
       select 1 from public.sheet_outbox n
        where n.sale_id = o.sale_id and n.id > o.id and n.status in ('pending', 'processing')
     );

  return query
  with picked as (
    select id from public.sheet_outbox
     where entity = 'sale'
       and ((status = 'pending' and next_try_at <= now())
         or (status = 'processing' and locked_until < now()))
     order by id
     limit greatest(1, least(p_limit, 500))
     for update skip locked
  )
  update public.sheet_outbox o
     set status = 'processing',
         locked_until = now() + make_interval(secs => greatest(10, p_lease_seconds)),
         updated_at = now()
    from picked
   where o.id = picked.id
  returning o.*;
end;
$$;

-- Despesas: cada item vale o retrato inteiro, então só o mais novo é enviado (os pendentes mais velhos saem como
-- 'superseded'), e nunca dois envios ao mesmo tempo: enquanto um está em andamento (prazo de bloqueio válido) o
-- próximo espera. Devolve no máximo um item.
create or replace function public.claim_sheet_expenses(p_lease_seconds integer default 120)
returns setof public.sheet_outbox
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.sheet_outbox o
     set status = 'superseded', updated_at = now()
   where o.status = 'pending'
     and o.entity = 'expenses'
     and exists (
       select 1 from public.sheet_outbox n
        where n.entity = 'expenses' and n.id > o.id and n.status in ('pending', 'processing')
     );

  if exists (select 1 from public.sheet_outbox where entity = 'expenses' and status = 'processing' and locked_until >= now()) then
    return;
  end if;

  return query
  with picked as (
    select id from public.sheet_outbox
     where entity = 'expenses'
       and ((status = 'pending' and next_try_at <= now())
         or (status = 'processing' and locked_until < now()))
     order by id desc
     limit 1
     for update skip locked
  )
  update public.sheet_outbox o
     set status = 'processing',
         locked_until = now() + make_interval(secs => greatest(10, p_lease_seconds)),
         updated_at = now()
    from picked
   where o.id = picked.id
  returning o.*;
end;
$$;

-- ---------- Permissões ----------
revoke all on function public.enqueue_sheet_expenses(text) from public, anon, authenticated;
revoke all on function public.sheet_expenses_from_state() from public, anon, authenticated;
revoke all on function public.sheet_expenses_from_bill() from public, anon, authenticated;
revoke all on function public.claim_sheet_outbox(integer, integer) from public, anon, authenticated;
revoke all on function public.claim_sheet_expenses(integer) from public, anon, authenticated;
grant execute on function public.enqueue_sheet_expenses(text) to service_role;
grant execute on function public.claim_sheet_outbox(integer, integer) to service_role;
grant execute on function public.claim_sheet_expenses(integer) to service_role;

-- ---------- Carga inicial ----------
-- Um envio de todas as despesas que já existem. Fica esperando na fila até o worker novo entrar no ar.
select public.enqueue_sheet_expenses('initial');
