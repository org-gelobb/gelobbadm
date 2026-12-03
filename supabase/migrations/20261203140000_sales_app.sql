-- App de vendas dos funcionários (/vendas).
-- As duas tabelas só são acessadas pelo servidor do Vercel (chave secreta / service_role):
-- funcionários entram com PIN pelo api/sales.js e o administrador gerencia pelo api/sales-admin.js.
-- Pode ser executado mais de uma vez.

create table if not exists public.sales_employees (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 40),
  pin_hash text not null,
  active boolean not null default true,
  session_version integer not null default 1,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists sales_employees_name_key on public.sales_employees (lower(btrim(name)));

create table if not exists public.sales (
  id uuid primary key default gen_random_uuid(),
  client_ref uuid unique,
  sale_date date not null,
  employee_id uuid references public.sales_employees(id) on delete set null,
  seller_name text not null check (char_length(btrim(seller_name)) between 1 and 40),
  address text not null check (char_length(btrim(address)) between 1 and 200),
  ice_qty integer not null default 0 check (ice_qty between 0 and 100000),
  ice_unit numeric(10,2) not null default 0 check (ice_unit >= 0),
  water_qty integer not null default 0 check (water_qty between 0 and 100000),
  water_unit numeric(10,2) not null default 0 check (water_unit >= 0),
  payment text not null check (payment in ('dinheiro', 'pix', 'cartao', 'a_receber', 'boleto')),
  notes text not null default '' check (char_length(notes) <= 200),
  sheet_status text not null default 'pending' check (sheet_status in ('pending', 'synced', 'error')),
  sheet_error text,
  sheet_tab text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sales_has_items check (ice_qty > 0 or water_qty > 0)
);

create index if not exists sales_sale_date_idx on public.sales (sale_date desc, created_at desc);
create index if not exists sales_employee_date_idx on public.sales (employee_id, sale_date);

create or replace function public.touch_sales_row()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists touch_sales_employees on public.sales_employees;
create trigger touch_sales_employees before update on public.sales_employees
  for each row execute function public.touch_sales_row();

drop trigger if exists touch_sales on public.sales;
create trigger touch_sales before update on public.sales
  for each row execute function public.touch_sales_row();

-- Sem políticas: com RLS ligado, ninguém acessa pelo navegador. Só o servidor (service_role).
alter table public.sales_employees enable row level security;
alter table public.sales enable row level security;

revoke all on public.sales_employees from anon, authenticated;
revoke all on public.sales from anon, authenticated;
revoke all on function public.touch_sales_row() from public, anon, authenticated;

grant usage on schema public to service_role;
grant select, insert, update, delete on public.sales_employees to service_role;
grant select, insert, update, delete on public.sales to service_role;
