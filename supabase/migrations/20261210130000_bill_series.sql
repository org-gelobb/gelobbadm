-- Contas recorrentes (etapa 2 da issue 8).
-- Execute depois de 20261210120000_bill_payment_details.sql. Pode ser executado mais de uma vez.
--
-- Cada série guarda a regra de repetição. As contas continuam em bill_reminders, ligadas à série
-- por series_id e numeradas por occurrence (1, 2, 3...). O painel calcula a data da próxima conta
-- (regra, dias úteis e feriados) e chama create_bill_occurrence, que cria a conta uma única vez:
-- a série fica travada durante a criação, então duas pessoas com o painel aberto não duplicam contas.
--
-- Mudar a regra vale da próxima conta em diante: o painel grava starts_on = dia seguinte ao último
-- vencimento e occurrence_offset = número da última conta, e a nova regra recomeça a contar dali.

create table if not exists public.bill_series (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  amount numeric(12, 2) check (amount is null or (amount >= 0 and amount < 10000000000)),
  rule jsonb not null check (
    jsonb_typeof(rule) = 'object'
    and rule->>'unit' in ('day', 'week', 'month', 'year')
    and jsonb_typeof(rule->'interval') = 'number'
    and (rule->>'interval')::numeric between 1 and 999
  ),
  starts_on date not null check (starts_on between date '2000-01-01' and date '2100-12-31'),
  ends_on date check (ends_on is null or ends_on between date '2000-01-01' and date '2100-12-31'),
  max_count integer check (max_count is null or max_count between 1 and 1000),
  occurrence_offset integer not null default 0 check (occurrence_offset >= 0),
  last_occurrence integer not null default 0 check (last_occurrence >= 0),
  last_due_on date,
  active boolean not null default true,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.bill_reminders add column if not exists series_id uuid references public.bill_series (id) on delete set null;
alter table public.bill_reminders add column if not exists occurrence integer;

alter table public.bill_reminders drop constraint if exists bill_reminders_occurrence_range;
alter table public.bill_reminders add constraint bill_reminders_occurrence_range
  check (occurrence is null or (series_id is not null and occurrence between 1 and 100000));

-- Trava: uma conta por número de ocorrência em cada série.
create unique index if not exists bill_reminders_series_occurrence_idx
  on public.bill_reminders (series_id, occurrence) where series_id is not null;

create or replace function public.touch_bill_series()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  new.created_by := old.created_by;
  new.created_at := old.created_at;
  return new;
end;
$$;

drop trigger if exists touch_bill_series on public.bill_series;
create trigger touch_bill_series
before update on public.bill_series
for each row execute function public.touch_bill_series();

alter table public.bill_series enable row level security;

drop policy if exists "Finance reads bill series" on public.bill_series;
create policy "Finance reads bill series"
on public.bill_series for select to authenticated
using (public.has_dashboard_access('finance'));

drop policy if exists "Finance creates bill series" on public.bill_series;
create policy "Finance creates bill series"
on public.bill_series for insert to authenticated
with check (public.has_dashboard_access('finance') and created_by = auth.uid());

drop policy if exists "Finance updates bill series" on public.bill_series;
create policy "Finance updates bill series"
on public.bill_series for update to authenticated
using (public.has_dashboard_access('finance'))
with check (public.has_dashboard_access('finance'));

drop policy if exists "Finance deletes bill series" on public.bill_series;
create policy "Finance deletes bill series"
on public.bill_series for delete to authenticated
using (public.has_dashboard_access('finance'));

revoke all on public.bill_series from anon, authenticated;
grant select, delete on public.bill_series to authenticated;
grant insert (title, amount, rule, starts_on, ends_on, max_count, occurrence_offset, last_occurrence, last_due_on, active)
  on public.bill_series to authenticated;
grant update (title, amount, rule, starts_on, ends_on, max_count, occurrence_offset, last_occurrence, last_due_on, active)
  on public.bill_series to authenticated;

grant insert (title, amount, due_date, paid_at, paid_on, paid_amount, series_id, occurrence) on public.bill_reminders to authenticated;
grant update (title, amount, due_date, paid_at, paid_on, paid_amount, series_id, occurrence) on public.bill_reminders to authenticated;

-- Cria a conta número p_occurrence da série, com vencimento p_due_date e o valor da conta anterior.
-- Devolve a conta criada, ou null se outra pessoa já criou essa ocorrência, se a série está parada
-- ou se a ocorrência passa do término. Roda com as permissões de quem chama (RLS vale normalmente).
create or replace function public.create_bill_occurrence(p_series_id uuid, p_occurrence integer, p_due_date date)
returns public.bill_reminders
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  series public.bill_series;
  previous public.bill_reminders;
  created public.bill_reminders;
  next_amount numeric(12, 2);
begin
  select * into series from public.bill_series where id = p_series_id for update;
  if not found then
    raise exception 'Série de contas não encontrada.';
  end if;
  if not series.active
     or p_occurrence <> series.last_occurrence + 1
     or (series.max_count is not null and p_occurrence > series.max_count)
     or (series.ends_on is not null and p_due_date > series.ends_on) then
    return null;
  end if;

  select * into previous from public.bill_reminders
  where series_id = p_series_id and occurrence < p_occurrence
  order by occurrence desc
  limit 1;
  next_amount := case when found then previous.amount else series.amount end;

  insert into public.bill_reminders (title, amount, due_date, series_id, occurrence)
  values (series.title, next_amount, p_due_date, p_series_id, p_occurrence)
  returning * into created;

  update public.bill_series
  set last_occurrence = p_occurrence, last_due_on = p_due_date
  where id = p_series_id;

  return created;
end;
$$;

revoke all on function public.create_bill_occurrence(uuid, integer, date) from public, anon;
grant execute on function public.create_bill_occurrence(uuid, integer, date) to authenticated;
