-- Produtos e itens de venda (issue #56): gelo, água e qualquer produto futuro.
-- Execute depois de 20261216130000_lock_down_trigger_functions.sql. Pode ser executado mais de uma vez.
--
-- O que muda:
--  * public.products: cadastro de produtos (nome, unidade, preço sugerido, destaque, grupo, ordem).
--    Semeia os dois produtos iniciais, 'gelo-5kg' e 'galao-20l' (chaves fixas, não podem ser apagadas).
--  * public.sale_items: itens de cada venda (produto, quantidade, preço no dia). public.sales passa a ser só
--    o cabeçalho da venda e perde ice_qty, ice_unit, water_qty, water_unit e sheet_tab. As vendas que já
--    existem são copiadas para sale_items ANTES de as colunas saírem.
--  * Funções insert_sales, update_sale e replace_sale_items gravam a venda e os itens numa só transação.
--  * Os gatilhos da fila do backup passam a olhar os itens, e o aviso de exclusão não leva mais a aba.
--
-- Esta migração REMOVE colunas de public.sales: publique o painel e o app de vendas juntos com ela
-- (veja SETUP.md). Antes de rodar, o código antigo grava ice_qty/water_qty; depois, grava itens.

-- ---------- Produtos ----------
create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  -- Chave estável (não muda nunca): vai para a planilha e para as importações.
  key text not null unique check (key ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  unit text not null check (char_length(btrim(unit)) between 1 and 20),
  unit_plural text not null check (char_length(btrim(unit_plural)) between 1 and 20),
  default_price numeric(10,2) check (default_price is null or (default_price >= 0 and default_price <= 100000)),
  featured boolean not null default false,
  product_group text check (product_group is null or char_length(btrim(product_group)) between 1 and 40),
  sort_order integer not null default 0 check (sort_order between 0 and 100000),
  active boolean not null default true,
  -- Produtos iniciais: não podem ser apagados.
  is_system boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists products_name_key on public.products (lower(btrim(name)));
create index if not exists products_sort_idx on public.products (active, sort_order, name);

create or replace function public.products_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.is_system then
      raise exception 'Produto inicial não pode ser apagado.' using errcode = '23001';
    end if;
    return old;
  end if;
  if new.key is distinct from old.key then
    raise exception 'A chave do produto não pode mudar.' using errcode = '23001';
  end if;
  if new.is_system is distinct from old.is_system then
    raise exception 'Produto inicial não pode deixar de ser inicial.' using errcode = '23001';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists products_guard_update on public.products;
create trigger products_guard_update before update on public.products
  for each row execute function public.products_guard();
drop trigger if exists products_guard_delete on public.products;
create trigger products_guard_delete before delete on public.products
  for each row execute function public.products_guard();

insert into public.products (key, name, unit, unit_plural, default_price, featured, sort_order, is_system)
values
  ('gelo-5kg', 'Gelo 5 kg', 'saco', 'sacos', 7, true, 10, true),
  ('galao-20l', 'Galão de água', 'galão', 'galões', 15, true, 20, true)
on conflict (key) do nothing;

-- ---------- Itens de venda ----------
create table if not exists public.sale_items (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete restrict,
  qty integer not null check (qty between 1 and 100000),
  -- Preço do dia da venda: mudar o preço sugerido do produto não reescreve vendas antigas.
  -- Sem teto aqui: vendas antigas e importadas já aceitavam qualquer valor. A API limita venda nova a 100.000.
  unit_price numeric(10,2) not null check (unit_price >= 0),
  created_at timestamptz not null default now(),
  unique (sale_id, product_id)
);

create index if not exists sale_items_product_idx on public.sale_items (product_id, sale_id);

-- Copia o que já está gravado nas colunas antigas (só se elas ainda existirem: a migração pode rodar de novo).
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sales' and column_name = 'ice_qty') then
    insert into public.sale_items (sale_id, product_id, qty, unit_price)
    select s.id, p.id, s.ice_qty, s.ice_unit
      from public.sales s, public.products p
     where p.key = 'gelo-5kg' and s.ice_qty > 0
    on conflict (sale_id, product_id) do nothing;
    insert into public.sale_items (sale_id, product_id, qty, unit_price)
    select s.id, p.id, s.water_qty, s.water_unit
      from public.sales s, public.products p
     where p.key = 'galao-20l' and s.water_qty > 0
    on conflict (sale_id, product_id) do nothing;
    -- As vendas que já estavam na planilha antiga voltam para a fila, para entrarem na nova aba "Vendas".
    -- (Só roda na primeira vez: depois que as colunas saem, este bloco não entra mais.)
    -- Lote de importação ainda incompleto fica de fora: ele só entra na fila quando for concluído.
    update public.sales s set sheet_status = 'pending', sheet_error = null
     where s.sheet_status <> 'skipped'
       and not exists (select 1 from public.sales_imports b where b.id = s.import_batch_id and b.status = 'incomplete');
    insert into public.sheet_outbox (sale_id, op)
    select s.id, 'upsert' from public.sales s
     where s.sheet_status <> 'skipped'
       and not exists (select 1 from public.sales_imports b where b.id = s.import_batch_id and b.status = 'incomplete')
       and not exists (select 1 from public.sheet_outbox o where o.sale_id = s.id and o.op = 'upsert' and o.status = 'pending');
  end if;
end $$;

-- ---------- Tira as colunas antigas de sales ----------
-- Os gatilhos e o check que citam as colunas saem antes (o Postgres não deixa apagar coluna em uso).
drop trigger if exists sales_before_update on public.sales;
drop trigger if exists sales_enqueue_sheet_update on public.sales;
alter table public.sales drop constraint if exists sales_has_items;

alter table public.sales drop column if exists ice_qty;
alter table public.sales drop column if exists ice_unit;
alter table public.sales drop column if exists water_qty;
alter table public.sales drop column if exists water_unit;
alter table public.sales drop column if exists sheet_tab;

-- Venda precisa de ao menos um item, ou de um valor total (venda importada sem detalhe).
-- Conferido no fim da transação, para a venda e os itens poderem ser gravados juntos.
create or replace function public.sales_check_has_items()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_sale uuid;
  v_total numeric;
begin
  if tg_table_name = 'sale_items' then
    v_sale := old.sale_id;
  else
    v_sale := new.id;
  end if;
  select total_amount into v_total from public.sales where id = v_sale;
  if not found then
    return null; -- a venda foi apagada
  end if;
  if coalesce(v_total, 0) <= 0 and not exists (select 1 from public.sale_items where sale_id = v_sale) then
    raise exception 'A venda precisa ter ao menos um item.' using errcode = '23514';
  end if;
  return null;
end;
$$;

drop trigger if exists sales_has_items_check on public.sales;
create constraint trigger sales_has_items_check after insert or update of total_amount on public.sales
  deferrable initially deferred
  for each row execute function public.sales_check_has_items();

drop trigger if exists sale_items_has_items_check on public.sale_items;
create constraint trigger sale_items_has_items_check after delete on public.sale_items
  deferrable initially deferred
  for each row execute function public.sales_check_has_items();

-- ---------- Fila do backup ----------
-- Mudou algo que vai para a planilha: a venda volta para 'pending' até o worker enviar (e só então).
create trigger sales_before_update before update on public.sales
  for each row
  when (
    (old.sale_date, old.seller_name, old.address, old.payment, old.notes, old.total_amount, old.payment_text)
    is distinct from
    (new.sale_date, new.seller_name, new.address, new.payment, new.notes, new.total_amount, new.payment_text)
  )
  execute function public.sales_before_update();

-- O aviso de exclusão leva só o código da venda: a planilha tem uma aba só.
create or replace function public.sales_enqueue_sheet()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    -- Só há o que apagar na planilha se a venda chegou a entrar na fila (ou já foi enviada). Linha de lote
    -- incompleto nunca entrou. (Ao apagar um lote inteiro o lote some antes das linhas, então a decisão
    -- não pode depender dele.)
    if old.sheet_status <> 'skipped' and (
      old.sheet_status <> 'pending' or exists (select 1 from public.sheet_outbox where sale_id = old.id)
    ) then
      insert into public.sheet_outbox (sale_id, op, payload)
      values (old.id, 'delete', jsonb_build_object('id', old.id));
    end if;
    return old;
  end if;
  -- Importação em andamento: as vendas do lote entram na fila só quando o lote é concluído.
  if new.source = 'import' and exists (
    select 1 from public.sales_imports where id = new.import_batch_id and status = 'incomplete'
  ) then
    return new;
  end if;
  if new.sheet_status <> 'skipped' then
    insert into public.sheet_outbox (sale_id, op) values (new.id, 'upsert');
  end if;
  return new;
end;
$$;

create trigger sales_enqueue_sheet_update after update on public.sales
  for each row
  when (
    (old.sale_date, old.seller_name, old.address, old.payment, old.notes, old.total_amount, old.payment_text)
    is distinct from
    (new.sale_date, new.seller_name, new.address, new.payment, new.notes, new.total_amount, new.payment_text)
  )
  execute function public.sales_enqueue_sheet();

-- Item incluído, alterado ou apagado: a venda inteira volta para a fila. Se a venda já não existe
-- (exclusão em cascata), não enfileira nada: o aviso de exclusão da própria venda é o último da fila.
create or replace function public.sale_items_enqueue_sheet()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_sale uuid;
  v_source text;
  v_batch uuid;
  v_status text;
begin
  if tg_op = 'DELETE' then
    v_sale := old.sale_id;
  else
    v_sale := new.sale_id;
  end if;
  select source, import_batch_id, sheet_status into v_source, v_batch, v_status from public.sales where id = v_sale;
  if not found or v_status = 'skipped' then
    return null;
  end if;
  if v_source = 'import' and exists (
    select 1 from public.sales_imports where id = v_batch and status = 'incomplete'
  ) then
    return null;
  end if;
  update public.sales set sheet_status = 'pending', sheet_error = null where id = v_sale and sheet_status <> 'pending';
  -- Um upsert pendente já cobre a mudança (o servidor lê a venda na hora do envio).
  if not exists (select 1 from public.sheet_outbox where sale_id = v_sale and op = 'upsert' and status = 'pending') then
    insert into public.sheet_outbox (sale_id, op) values (v_sale, 'upsert');
  end if;
  return null;
end;
$$;

drop trigger if exists sale_items_enqueue_sheet on public.sale_items;
create trigger sale_items_enqueue_sheet after insert or update or delete on public.sale_items
  for each row execute function public.sale_items_enqueue_sheet();

-- ---------- Funções chamadas pelo servidor ----------
-- Valida a lista de itens: [{ "productId": uuid, "qty": int, "unitPrice": numeric }]. Produto repetido soma-se
-- na violação do índice único (o servidor já junta). Devolve quantos itens entraram.
create or replace function public.insert_sale_items(p_sale uuid, p_items jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_count integer := 0;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    return 0;
  end if;
  insert into public.sale_items (sale_id, product_id, qty, unit_price)
  select p_sale, (item ->> 'productId')::uuid, (item ->> 'qty')::integer, (item ->> 'unitPrice')::numeric
    from jsonb_array_elements(p_items) as item;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Grava vendas novas, cada uma com os seus itens, numa só transação.
-- p_rows: [{ "sale": {...colunas do cabeçalho...}, "items": [...] }]. Devolve [{ "id": uuid, "duplicate": bool }]
-- na mesma ordem. Venda com client_ref que já existe (reenvio do app) não grava nada de novo e devolve a existente.
create or replace function public.insert_sales(p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row jsonb;
  v_sale jsonb;
  v_id uuid;
  v_ref uuid;
  v_out jsonb := '[]'::jsonb;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Lista de vendas inválida.' using errcode = '22023';
  end if;
  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_sale := v_row -> 'sale';
    v_ref := nullif(v_sale ->> 'client_ref', '')::uuid;
    v_id := null;
    insert into public.sales (
      client_ref, sale_date, employee_id, seller_name, address, payment, payment_text, notes, total_amount,
      source, import_batch_id, region, receipt, dedupe_key
    ) values (
      v_ref,
      (v_sale ->> 'sale_date')::date,
      nullif(v_sale ->> 'employee_id', '')::uuid,
      v_sale ->> 'seller_name',
      v_sale ->> 'address',
      v_sale ->> 'payment',
      nullif(v_sale ->> 'payment_text', ''),
      coalesce(v_sale ->> 'notes', ''),
      nullif(v_sale ->> 'total_amount', '')::numeric,
      coalesce(v_sale ->> 'source', 'app'),
      nullif(v_sale ->> 'import_batch_id', '')::uuid,
      nullif(v_sale ->> 'region', ''),
      nullif(v_sale ->> 'receipt', ''),
      nullif(v_sale ->> 'dedupe_key', '')
    )
    on conflict (client_ref) do nothing
    returning id into v_id;
    if v_id is null then
      select id into v_id from public.sales where client_ref = v_ref;
      v_out := v_out || jsonb_build_array(jsonb_build_object('id', v_id, 'duplicate', true));
    else
      perform public.insert_sale_items(v_id, v_row -> 'items');
      v_out := v_out || jsonb_build_array(jsonb_build_object('id', v_id, 'duplicate', false));
    end if;
  end loop;
  return v_out;
end;
$$;

-- Corrige o cabeçalho e troca a lista de itens da venda de uma vez.
create or replace function public.update_sale(p_sale uuid, p_fields jsonb, p_items jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.sales set
    sale_date = coalesce((p_fields ->> 'sale_date')::date, sale_date),
    seller_name = coalesce(p_fields ->> 'seller_name', seller_name),
    address = coalesce(p_fields ->> 'address', address),
    payment = coalesce(p_fields ->> 'payment', payment),
    notes = coalesce(p_fields ->> 'notes', notes)
  where id = p_sale;
  if not found then
    raise exception 'Venda não encontrada.' using errcode = 'P0002';
  end if;
  if p_items is not null then
    delete from public.sale_items where sale_id = p_sale;
    perform public.insert_sale_items(p_sale, p_items);
  end if;
end;
$$;

-- ---------- Permissões ----------
alter table public.products enable row level security;
alter table public.sale_items enable row level security;

revoke all on public.products from anon, authenticated;
revoke all on public.sale_items from anon, authenticated;

revoke all on function public.products_guard() from public, anon, authenticated;
revoke all on function public.sales_check_has_items() from public, anon, authenticated;
revoke all on function public.sale_items_enqueue_sheet() from public, anon, authenticated;
revoke all on function public.sales_enqueue_sheet() from public, anon, authenticated;
revoke all on function public.sales_before_update() from public, anon, authenticated;
revoke all on function public.insert_sale_items(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.insert_sales(jsonb) from public, anon, authenticated;
revoke all on function public.update_sale(uuid, jsonb, jsonb) from public, anon, authenticated;

grant usage on schema public to service_role;
grant select, insert, update, delete on public.products to service_role;
grant select, insert, update, delete on public.sale_items to service_role;
grant execute on function public.insert_sale_items(uuid, jsonb) to service_role;
grant execute on function public.insert_sales(jsonb) to service_role;
grant execute on function public.update_sale(uuid, jsonb, jsonb) to service_role;
