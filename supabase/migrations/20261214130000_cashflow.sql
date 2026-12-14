-- Fluxo de caixa (Financeiro): saldo informado e prazo padrão das vendas á receber.
-- Pode ser executado mais de uma vez.
--
-- cashflow_balances: uma linha por saldo informado (histórico). O saldo vigente é o mais recente.
-- cashflow_settings: uma única linha com o prazo padrão (dias) usado nas vendas á receber, que não têm vencimento.
-- Sem políticas: com RLS ligado, ninguém acessa pelo navegador. Só o servidor (service_role), que confere o acesso ao Financeiro.

create table if not exists public.cashflow_balances (
  id uuid primary key default gen_random_uuid(),
  amount numeric(14, 2) not null check (amount between -100000000000 and 100000000000),
  balance_date date not null check (balance_date between date '2000-01-01' and date '2100-12-31'),
  set_by uuid,
  set_by_name text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists cashflow_balances_latest_idx on public.cashflow_balances (balance_date desc, created_at desc);

create table if not exists public.cashflow_settings (
  id boolean primary key default true check (id),
  receivable_days integer not null default 30 check (receivable_days between 0 and 365),
  updated_by_name text not null default '',
  updated_at timestamptz not null default now()
);

insert into public.cashflow_settings (id) values (true) on conflict (id) do nothing;

alter table public.cashflow_balances enable row level security;
alter table public.cashflow_settings enable row level security;
revoke all on public.cashflow_balances from anon, authenticated;
revoke all on public.cashflow_settings from anon, authenticated;
grant select, insert, update, delete on public.cashflow_balances to service_role;
grant select, insert, update, delete on public.cashflow_settings to service_role;
