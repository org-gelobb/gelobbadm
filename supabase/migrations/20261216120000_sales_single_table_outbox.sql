-- Vendas numa tabela só (public.sales) e planilha Google como backup, com fila de envio.
-- Execute depois de 20261211160000_sale_settlements.sql. Pode ser executado mais de uma vez.
--
-- O que muda:
--  * public.sales passa a guardar também as vendas importadas de arquivo (source = 'import'), em lotes
--    (public.sales_imports). Antes elas ficavam num JSON em dashboard_states.
--  * Toda venda criada, alterada ou excluída entra em public.sheet_outbox na mesma transação (trigger).
--    O servidor (api/sheet-worker.js) esvazia essa fila e grava na planilha; falhou, tenta de novo.
--  * Esta migração só acrescenta: o código atual do app e do painel continua funcionando até a próxima publicação.
--
-- Depois de rodar esta migração, siga o passo "Backup na planilha" do SETUP.md para agendar o envio.

-- ---------- Lotes de importação ----------
create table if not exists public.sales_imports (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 200),
  status text not null default 'incomplete' check (status in ('incomplete', 'complete')),
  -- Por padrão as vendas do lote também vão para a planilha de backup. Desligue (false) só para um arquivo
  -- que já é uma cópia da própria planilha de backup, para não duplicar as linhas dela.
  mirror_to_sheet boolean not null default true,
  row_count integer not null default 0,
  created_by uuid,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

alter table public.sales_imports alter column mirror_to_sheet set default true;

create index if not exists sales_imports_name_idx on public.sales_imports (lower(btrim(name)));

-- ---------- Colunas novas em sales ----------
alter table public.sales add column if not exists source text not null default 'app';
alter table public.sales add column if not exists import_batch_id uuid references public.sales_imports(id) on delete cascade;
alter table public.sales add column if not exists region text;
alter table public.sales add column if not exists receipt text;
-- Forma de pagamento como escrita no arquivo (a coluna payment guarda só o código).
alter table public.sales add column if not exists payment_text text;
-- Valor total das vendas importadas que não dá para decompor em quantidade x valor unitário.
alter table public.sales add column if not exists total_amount numeric(12,2);
alter table public.sales add column if not exists dedupe_key text;

alter table public.sales drop constraint if exists sales_source_check;
alter table public.sales add constraint sales_source_check check (source in ('app', 'admin', 'import'));

alter table public.sales drop constraint if exists sales_total_amount_check;
alter table public.sales add constraint sales_total_amount_check check (total_amount is null or total_amount >= 0);

-- Importadas podem ter forma de pagamento fora da lista do app ('outro'); o texto original fica em payment_text.
alter table public.sales drop constraint if exists sales_payment_check;
alter table public.sales add constraint sales_payment_check
  check (payment in ('dinheiro', 'pix', 'cartao', 'a_receber', 'boleto', 'outro'));

-- 'skipped' = venda que não vai para a planilha (lote importado sem espelho).
alter table public.sales drop constraint if exists sales_sheet_status_check;
alter table public.sales add constraint sales_sheet_status_check
  check (sheet_status in ('pending', 'synced', 'error', 'skipped'));

-- Venda do app continua exigindo gelo ou água; importada pode vir só com o valor total.
alter table public.sales drop constraint if exists sales_has_items;
alter table public.sales add constraint sales_has_items
  check (ice_qty > 0 or water_qty > 0 or coalesce(total_amount, 0) > 0);

-- Venda importada só existe dentro de um lote; venda do app nunca pertence a um.
alter table public.sales drop constraint if exists sales_import_batch_check;
alter table public.sales add constraint sales_import_batch_check
  check ((source = 'import') = (import_batch_id is not null));

-- Mesma venda duas vezes no mesmo arquivo recebe sufixos diferentes na chave; entre lotes, finish_sales_import resolve.
create unique index if not exists sales_import_dedupe_key on public.sales (import_batch_id, dedupe_key) where dedupe_key is not null;
create index if not exists sales_dedupe_lookup_idx on public.sales (dedupe_key) where dedupe_key is not null;
create index if not exists sales_import_batch_idx on public.sales (import_batch_id) where import_batch_id is not null;
create index if not exists sales_source_idx on public.sales (source);

-- ---------- Fila de envio para a planilha ----------
create table if not exists public.sheet_outbox (
  id bigint generated always as identity primary key,
  sale_id uuid not null,
  op text not null check (op in ('upsert', 'delete')),
  -- upsert: vazio (o servidor lê a venda no momento do envio). delete: { "id", "hintTab" }.
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'processing', 'sent', 'dead', 'superseded')),
  attempts integer not null default 0,
  next_try_at timestamptz not null default now(),
  locked_until timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz
);

create index if not exists sheet_outbox_ready_idx on public.sheet_outbox (status, next_try_at);
create index if not exists sheet_outbox_sale_idx on public.sheet_outbox (sale_id);

-- Correções feitas pela reconciliação diária (linha divergente, ausente ou sobrando na planilha).
create table if not exists public.sheet_sync_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  kind text not null,
  sale_id uuid,
  detail jsonb not null default '{}'::jsonb
);

create index if not exists sheet_sync_log_created_idx on public.sheet_sync_log (created_at desc);

-- ---------- Triggers de sales ----------
-- Lote importado com mirror_to_sheet = false: a venda nasce 'skipped' e nunca entra na fila.
create or replace function public.sales_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.source = 'import' and not coalesce(
    (select mirror_to_sheet from public.sales_imports where id = new.import_batch_id), false) then
    new.sheet_status := 'skipped';
  end if;
  return new;
end;
$$;

drop trigger if exists sales_before_insert on public.sales;
create trigger sales_before_insert before insert on public.sales
  for each row execute function public.sales_before_insert();

-- Mudou algo que vai para a planilha: a venda volta para 'pending' até o worker enviar (e só então).
create or replace function public.sales_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.sheet_status <> 'skipped' then
    new.sheet_status := 'pending';
    new.sheet_error := null;
  end if;
  return new;
end;
$$;

drop trigger if exists sales_before_update on public.sales;
create trigger sales_before_update before update on public.sales
  for each row
  when (
    (old.sale_date, old.seller_name, old.address, old.ice_qty, old.ice_unit, old.water_qty, old.water_unit,
     old.payment, old.notes, old.total_amount, old.payment_text)
    is distinct from
    (new.sale_date, new.seller_name, new.address, new.ice_qty, new.ice_unit, new.water_qty, new.water_unit,
     new.payment, new.notes, new.total_amount, new.payment_text)
  )
  execute function public.sales_before_update();

-- Cada mudança entra na fila na mesma transação da venda. Atualizar só sheet_* (o servidor
-- registrando o resultado do envio) não enfileira de novo.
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
      values (old.id, 'delete', jsonb_build_object('id', old.id, 'hintTab', coalesce(old.sheet_tab, '')));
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

drop trigger if exists sales_enqueue_sheet_insert on public.sales;
create trigger sales_enqueue_sheet_insert after insert on public.sales
  for each row execute function public.sales_enqueue_sheet();

drop trigger if exists sales_enqueue_sheet_update on public.sales;
create trigger sales_enqueue_sheet_update after update on public.sales
  for each row
  when (
    (old.sale_date, old.seller_name, old.address, old.ice_qty, old.ice_unit, old.water_qty, old.water_unit,
     old.payment, old.notes, old.total_amount, old.payment_text)
    is distinct from
    (new.sale_date, new.seller_name, new.address, new.ice_qty, new.ice_unit, new.water_qty, new.water_unit,
     new.payment, new.notes, new.total_amount, new.payment_text)
  )
  execute function public.sales_enqueue_sheet();

drop trigger if exists sales_enqueue_sheet_delete on public.sales;
create trigger sales_enqueue_sheet_delete after delete on public.sales
  for each row execute function public.sales_enqueue_sheet();

-- ---------- Funções chamadas pelo servidor ----------
-- Pega itens prontos da fila. Só o mais novo de cada venda vale (um upsert antigo não ressuscita
-- uma venda excluída) e FOR UPDATE SKIP LOCKED impede duas execuções de pegarem o mesmo item.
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
     and exists (
       select 1 from public.sheet_outbox n
        where n.sale_id = o.sale_id and n.id > o.id and n.status in ('pending', 'processing')
     );

  return query
  with picked as (
    select id from public.sheet_outbox
     where (status = 'pending' and next_try_at <= now())
        or (status = 'processing' and locked_until < now())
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

-- Apaga da fila o que já foi enviado ou substituído há mais de p_days dias. Itens 'dead' ficam.
create or replace function public.purge_sheet_outbox(p_days integer default 30)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  removed integer;
begin
  delete from public.sheet_outbox
   where status in ('sent', 'superseded')
     and updated_at < now() - make_interval(days => greatest(1, p_days));
  get diagnostics removed = row_count;
  delete from public.sheet_sync_log where created_at < now() - interval '180 days';
  delete from public.sales_imports where status = 'incomplete' and created_at < now() - interval '1 day';
  return removed;
end;
$$;

-- Conclui um lote de importação: troca o lote anterior de mesmo nome, descarta linhas que já estão em
-- outro lote (mesma data, endereço, valores e pagamento) e libera o lote para o painel. Tudo numa transação.
create or replace function public.finish_sales_import(p_batch uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_already integer;
  v_total integer;
  v_replaced integer;
begin
  select name into v_name from public.sales_imports where id = p_batch and status = 'incomplete' for update;
  if not found then
    -- Devolve em vez de levantar erro: o PostgREST responde 500 genérico para erros de função.
    return jsonb_build_object('notFound', true);
  end if;

  delete from public.sales_imports
   where status = 'complete' and id <> p_batch and lower(btrim(name)) = lower(btrim(v_name));
  get diagnostics v_replaced = row_count;

  -- dedupe_key é sempre preenchida nas importadas: igualdade simples usa o índice (is not distinct from não usa).
  delete from public.sales s
   using public.sales o, public.sales_imports b
   where s.import_batch_id = p_batch
     and o.dedupe_key = s.dedupe_key
     and o.id <> s.id
     and b.id = o.import_batch_id and b.status = 'complete';
  get diagnostics v_already = row_count;

  select count(*) into v_total from public.sales where import_batch_id = p_batch;
  update public.sales_imports
     set status = 'complete', row_count = v_total, completed_at = now()
   where id = p_batch;

  -- Lote concluído: só agora as vendas dele entram na fila do backup.
  insert into public.sheet_outbox (sale_id, op)
  select id, 'upsert' from public.sales where import_batch_id = p_batch and sheet_status <> 'skipped';

  return jsonb_build_object('rows', v_total, 'alreadyThere', v_already, 'replacedBatches', v_replaced);
end;
$$;

-- ---------- Permissões ----------
alter table public.sales_imports enable row level security;
alter table public.sheet_outbox enable row level security;
alter table public.sheet_sync_log enable row level security;

revoke all on public.sales_imports from anon, authenticated;
revoke all on public.sheet_outbox from anon, authenticated;
revoke all on public.sheet_sync_log from anon, authenticated;

revoke all on function public.sales_before_insert() from public, anon, authenticated;
revoke all on function public.sales_enqueue_sheet() from public, anon, authenticated;
revoke all on function public.sales_before_update() from public, anon, authenticated;
revoke all on function public.claim_sheet_outbox(integer, integer) from public, anon, authenticated;
revoke all on function public.purge_sheet_outbox(integer) from public, anon, authenticated;
revoke all on function public.finish_sales_import(uuid) from public, anon, authenticated;

grant usage on schema public to service_role;
grant select, insert, update, delete on public.sales_imports to service_role;
grant select, insert, update, delete on public.sheet_outbox to service_role;
grant select, insert, update, delete on public.sheet_sync_log to service_role;
grant execute on function public.claim_sheet_outbox(integer, integer) to service_role;
grant execute on function public.purge_sheet_outbox(integer) to service_role;
grant execute on function public.finish_sales_import(uuid) to service_role;
