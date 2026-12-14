-- Fechamento da folha de pagamentos: cada mês fechado vira contas a pagar (uma por colaborador, ou duas no
-- adiantamento quinzenal). Execute depois de 20261210130000_bill_series.sql. Pode ser executado mais de uma vez.
--
-- As colunas novas de bill_reminders NÃO entram nos grants de insert/update do painel: só as funções
-- close_payroll_month e reopen_payroll_month gravam contas da folha. Uma trava no banco impede editar
-- valor, título ou vencimento (e excluir) uma conta da folha fora dessas funções; marcar como paga continua livre.

alter table public.bill_reminders add column if not exists kind text not null default 'bill';
alter table public.bill_reminders add column if not exists payroll_contract_id text;
alter table public.bill_reminders add column if not exists payroll_month date;
alter table public.bill_reminders add column if not exists payroll_part text;

alter table public.bill_reminders drop constraint if exists bill_reminders_kind_check;
alter table public.bill_reminders add constraint bill_reminders_kind_check check (kind in ('bill', 'payroll'));

alter table public.bill_reminders drop constraint if exists bill_reminders_payroll_fields;
alter table public.bill_reminders add constraint bill_reminders_payroll_fields check (
  (kind = 'payroll'
    and payroll_contract_id is not null
    and payroll_month is not null and payroll_month = date_trunc('month', payroll_month)::date
    and payroll_part is not null and payroll_part in ('full', 'advance', 'balance'))
  or (kind = 'bill'
    and payroll_contract_id is null and payroll_month is null and payroll_part is null)
);

-- Trava: uma conta por colaborador, mês e parcela.
create unique index if not exists bill_reminders_payroll_part_idx
  on public.bill_reminders (payroll_contract_id, payroll_month, payroll_part) where kind = 'payroll';
create index if not exists bill_reminders_payroll_month_idx
  on public.bill_reminders (payroll_month) where kind = 'payroll';

-- Fora das funções da folha, uma conta da folha só pode mudar os dados do pagamento.
create or replace function public.guard_payroll_bill()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if coalesce(current_setting('gelobb.payroll_rpc', true), '') = 'on' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    if old.kind = 'payroll' then
      raise exception 'Conta da folha de pagamentos: reabra o mês na folha para excluir.' using errcode = 'P0001';
    end if;
    return old;
  end if;
  if old.kind = 'payroll' or new.kind = 'payroll' then
    if (new.title, new.amount, new.due_date, new.kind, new.payroll_contract_id, new.payroll_month, new.payroll_part,
        new.series_id, new.occurrence)
       is distinct from
       (old.title, old.amount, old.due_date, old.kind, old.payroll_contract_id, old.payroll_month, old.payroll_part,
        old.series_id, old.occurrence) then
      raise exception 'Conta da folha de pagamentos: só o pagamento pode ser alterado. Reabra o mês na folha.' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists guard_payroll_bill on public.bill_reminders;
create trigger guard_payroll_bill
before update or delete on public.bill_reminders
for each row execute function public.guard_payroll_bill();

-- Fecha o mês: p_items é uma lista de { contract_id, part, title, amount, due_date }. Tudo ou nada.
-- Falha se o mês já tiver contas da folha (use reopen_payroll_month antes) ou se alguma parcela se repetir.
create or replace function public.close_payroll_month(p_month date, p_items jsonb)
returns setof public.bill_reminders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  item jsonb;
  month_start date := date_trunc('month', p_month)::date;
begin
  if not (public.has_dashboard_access('people') and public.has_dashboard_access('finance')) then
    raise exception 'Sem permissão para fechar a folha.' using errcode = '42501';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Nenhuma conta para gerar.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.bill_reminders where kind = 'payroll' and payroll_month = month_start) then
    raise exception 'Este mês já está fechado.' using errcode = 'P0001';
  end if;

  perform set_config('gelobb.payroll_rpc', 'on', true);
  for item in select * from jsonb_array_elements(p_items) loop
    if coalesce((item ->> 'amount')::numeric, 0) <= 0
       or coalesce(btrim(item ->> 'title'), '') = ''
       or coalesce(item ->> 'contract_id', '') = ''
       or coalesce(item ->> 'part', '') not in ('full', 'advance', 'balance')
       or item ->> 'due_date' is null then
      raise exception 'Item inválido na folha.' using errcode = 'P0001';
    end if;
    return query
    insert into public.bill_reminders (title, amount, due_date, kind, payroll_contract_id, payroll_month, payroll_part)
    values (
      left(btrim(item ->> 'title'), 120),
      (item ->> 'amount')::numeric(12, 2),
      (item ->> 'due_date')::date,
      'payroll',
      item ->> 'contract_id',
      month_start,
      item ->> 'part'
    )
    returning *;
  end loop;
  perform set_config('gelobb.payroll_rpc', 'off', true);
end;
$$;

-- Reabre o mês: apaga as contas da folha, desde que nenhuma esteja paga.
create or replace function public.reopen_payroll_month(p_month date)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  month_start date := date_trunc('month', p_month)::date;
  removed integer;
begin
  if not (public.has_dashboard_access('people') and public.has_dashboard_access('finance')) then
    raise exception 'Sem permissão para reabrir a folha.' using errcode = '42501';
  end if;
  if exists (select 1 from public.bill_reminders
             where kind = 'payroll' and payroll_month = month_start and paid_at is not null) then
    raise exception 'Há contas da folha já pagas. Desfaça os pagamentos antes de reabrir o mês.' using errcode = 'P0001';
  end if;
  perform set_config('gelobb.payroll_rpc', 'on', true);
  delete from public.bill_reminders where kind = 'payroll' and payroll_month = month_start;
  get diagnostics removed = row_count;
  perform set_config('gelobb.payroll_rpc', 'off', true);
  return removed;
end;
$$;

revoke all on function public.close_payroll_month(date, jsonb) from public, anon;
revoke all on function public.reopen_payroll_month(date) from public, anon;
grant execute on function public.close_payroll_month(date, jsonb) to authenticated;
grant execute on function public.reopen_payroll_month(date) to authenticated;
