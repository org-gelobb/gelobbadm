-- Fechamento do dia por entregador (issue #7).
-- Execute depois de 20261203140000_sales_app.sql. Pode ser executado mais de uma vez.
--
-- Uma linha por vendedor e dia, criada quando o administrador (ou o Financeiro) confere no painel
-- quanto dinheiro o entregador entregou. Sem linha, o dia está pendente.
-- expected_cash guarda o dinheiro esperado no momento da conferência; a diferença é
-- delivered_cash - expected_cash. Se uma venda do dia for corrigida ou excluída depois,
-- needs_review volta a true e o dia aparece como pendente até ser conferido de novo.
-- Enquanto existir a linha, o vendedor não consegue lançar venda nesse dia pelo app.

create table if not exists public.sales_closings (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid references public.sales_employees(id) on delete set null,
  seller_name text not null check (char_length(btrim(seller_name)) between 1 and 40),
  closing_date date not null,
  expected_cash numeric(10,2) not null check (expected_cash >= 0),
  delivered_cash numeric(10,2) not null check (delivered_cash >= 0 and delivered_cash <= 10000000),
  notes text not null default '' check (char_length(notes) <= 300),
  needs_review boolean not null default false,
  confirmed_by uuid,
  confirmed_by_name text not null default '',
  confirmed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists sales_closings_employee_date_key on public.sales_closings (employee_id, closing_date);
create index if not exists sales_closings_date_idx on public.sales_closings (closing_date);

drop trigger if exists touch_sales_closings on public.sales_closings;
create trigger touch_sales_closings before update on public.sales_closings
  for each row execute function public.touch_sales_row();

-- Sem políticas: com RLS ligado, ninguém acessa pelo navegador. Só o servidor (service_role).
alter table public.sales_closings enable row level security;
revoke all on public.sales_closings from anon, authenticated;
grant select, insert, update, delete on public.sales_closings to service_role;
