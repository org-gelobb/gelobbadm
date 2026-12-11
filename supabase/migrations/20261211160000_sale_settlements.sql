-- Baixa das vendas "á receber" (pagamento a_receber).
-- Execute depois de 20261203140000_sales_app.sql. Pode ser executado mais de uma vez.
--
-- A venda continua com payment = 'a_receber' para sempre: a baixa é um registro à parte, com a data
-- e a forma do recebimento e quem deu a baixa. Desfazer uma baixa não apaga a linha: grava quem
-- desfez e quando (fica o histórico do engano). Só pode existir uma baixa ativa por venda.
-- Excluir a venda apaga as baixas dela.

create table if not exists public.sale_settlements (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id) on delete cascade,
  received_on date not null,
  method text not null check (method in ('dinheiro', 'pix', 'cartao', 'boleto')),
  settled_by uuid,
  settled_by_name text not null default '',
  settled_at timestamptz not null default now(),
  undone_at timestamptz,
  undone_by uuid,
  undone_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists sale_settlements_active_key on public.sale_settlements (sale_id) where undone_at is null;
create index if not exists sale_settlements_received_idx on public.sale_settlements (received_on);
create index if not exists sales_a_receber_idx on public.sales (sale_date) where payment = 'a_receber';

drop trigger if exists touch_sale_settlements on public.sale_settlements;
create trigger touch_sale_settlements before update on public.sale_settlements
  for each row execute function public.touch_sales_row();

-- Sem políticas: com RLS ligado, ninguém acessa pelo navegador. Só o servidor (service_role),
-- que confere se quem pediu é administrador ou tem acesso ao Financeiro.
alter table public.sale_settlements enable row level security;
revoke all on public.sale_settlements from anon, authenticated;
grant select, insert, update, delete on public.sale_settlements to service_role;
