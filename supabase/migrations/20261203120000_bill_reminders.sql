-- Avisos de contas a pagar (sino do painel).
-- Execute depois de 20261202120000_google_only_hardening.sql. Pode ser executado mais de uma vez.
-- Só quem tem acesso ao Financeiro, numa sessão Google, lê ou altera as contas.

create table if not exists public.bill_reminders (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  amount numeric(12, 2) check (amount is null or (amount >= 0 and amount < 10000000000)),
  due_date date not null check (due_date between date '2000-01-01' and date '2100-12-31'),
  paid_at timestamptz,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists bill_reminders_due_date_idx on public.bill_reminders (due_date);

create or replace function public.touch_bill_reminder()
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

drop trigger if exists touch_bill_reminder on public.bill_reminders;
create trigger touch_bill_reminder
before update on public.bill_reminders
for each row execute function public.touch_bill_reminder();

alter table public.bill_reminders enable row level security;

drop policy if exists "Finance reads bill reminders" on public.bill_reminders;
create policy "Finance reads bill reminders"
on public.bill_reminders for select to authenticated
using (public.has_dashboard_access('finance'));

drop policy if exists "Finance creates bill reminders" on public.bill_reminders;
create policy "Finance creates bill reminders"
on public.bill_reminders for insert to authenticated
with check (public.has_dashboard_access('finance') and created_by = auth.uid());

drop policy if exists "Finance updates bill reminders" on public.bill_reminders;
create policy "Finance updates bill reminders"
on public.bill_reminders for update to authenticated
using (public.has_dashboard_access('finance'))
with check (public.has_dashboard_access('finance'));

drop policy if exists "Finance deletes bill reminders" on public.bill_reminders;
create policy "Finance deletes bill reminders"
on public.bill_reminders for delete to authenticated
using (public.has_dashboard_access('finance'));

revoke all on public.bill_reminders from anon, authenticated;
grant select, delete on public.bill_reminders to authenticated;
grant insert (title, amount, due_date, paid_at) on public.bill_reminders to authenticated;
grant update (title, amount, due_date, paid_at) on public.bill_reminders to authenticated;
