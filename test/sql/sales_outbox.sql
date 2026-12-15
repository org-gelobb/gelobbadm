-- Teste da migração 20261216120000 num Postgres vazio. Para rodar: suba um postgres:17 em Docker, crie os papéis
-- (create role anon; create role authenticated; create role service_role;), aplique 20261203140000_sales_app.sql,
-- 20261211160000_sale_settlements.sql e 20261216120000_sales_single_table_outbox.sql, e então:
--   docker exec -i <contêiner> psql -U postgres -v ON_ERROR_STOP=1 -q < test/sql/sales_outbox.sql
-- Cada bloco levanta exceção se a regra falhar. Roda numa transação e desfaz tudo no fim.
begin;

do $$
declare
  s1 uuid; n integer; r record; batch uuid; batch2 uuid; res jsonb; t0 timestamptz;
begin
  -- 1) venda do app: insert enfileira upsert
  insert into sales (sale_date, seller_name, address, ice_qty, ice_unit, payment)
    values ('2026-12-01', 'Ana', 'Rua A, 1', 2, 10, 'pix') returning id into s1;
  select count(*) into n from sheet_outbox where sale_id = s1 and op = 'upsert' and status = 'pending';
  assert n = 1, 'insert deveria enfileirar 1 upsert, enfileirou ' || n;

  -- 2) registrar o resultado do envio (sheet_*) não enfileira de novo
  update sales set sheet_status = 'synced', sheet_tab = 'Entradas' where id = s1;
  select count(*) into n from sheet_outbox where sale_id = s1;
  assert n = 1, 'atualizar só sheet_* não deveria enfileirar (total ' || n || ')';

  -- 3) editar campo de negócio enfileira
  update sales set address = 'Rua B, 2' where id = s1;
  select count(*) into n from sheet_outbox where sale_id = s1 and op = 'upsert';
  assert n = 2, 'editar endereço deveria enfileirar (total ' || n || ')';

  -- 4) claim: só o mais novo vale; o antigo vira superseded
  select count(*) into n from claim_sheet_outbox(10, 60);
  assert n = 1, 'claim deveria devolver 1 item, devolveu ' || n;
  select count(*) into n from sheet_outbox where sale_id = s1 and status = 'superseded';
  assert n = 1, 'o upsert antigo deveria estar superseded';
  select count(*) into n from claim_sheet_outbox(10, 60);
  assert n = 0, 'item em processamento não pode ser pego de novo';

  -- lease vencido: volta a ser pego
  update sheet_outbox set locked_until = now() - interval '1 second' where status = 'processing';
  select count(*) into n from claim_sheet_outbox(10, 60);
  assert n = 1, 'lease vencido deveria liberar o item';

  -- 5) excluir enfileira delete com id e aba; upsert pendente anterior é substituído
  update sheet_outbox set status = 'sent' where status = 'processing';
  update sales set notes = 'x' where id = s1;
  delete from sales where id = s1;
  select * into r from sheet_outbox where sale_id = s1 and op = 'delete';
  assert r.payload ->> 'hintTab' = 'Entradas', 'delete deveria levar a aba';
  select count(*) into n from claim_sheet_outbox(10, 60);
  assert n = 1, 'depois do delete só o delete deve ser entregue, entregou ' || n;
  select count(*) into n from sheet_outbox where sale_id = s1 and op = 'upsert' and status = 'superseded';
  assert n >= 1, 'upsert pendente deveria ter sido substituído pelo delete';

  -- 6) lote importado com mirror_to_sheet = false: nasce skipped e não enfileira
  insert into sales_imports (name, mirror_to_sheet) values ('2026.xlsx', false) returning id into batch;
  insert into sales (sale_date, seller_name, address, ice_qty, ice_unit, payment, source, import_batch_id, dedupe_key, total_amount)
    values ('2026-01-10', 'Importado', 'Rua X', 1, 10, 'dinheiro', 'import', batch, 'k1:1', null),
           ('2026-01-10', 'Importado', 'Rua X', 1, 10, 'dinheiro', 'import', batch, 'k1:2', null),
           ('2026-01-11', 'Importado', 'Rua Y', 0, 0, 'outro', 'import', batch, 'k2:1', 55);
  select count(*) into n from sales where import_batch_id = batch and sheet_status = 'skipped';
  assert n = 3, 'importadas sem espelho deveriam ser skipped';
  select count(*) into n from sheet_outbox where sale_id in (select id from sales where import_batch_id = batch);
  assert n = 0, 'importadas sem espelho não entram na fila';

  -- 7) finish: marca completo e conta
  res := finish_sales_import(batch);
  assert (res ->> 'rows')::int = 3, 'finish deveria contar 3 linhas: ' || res::text;
  assert (select status from sales_imports where id = batch) = 'complete';

  -- 8) mesmo nome de novo substitui o lote anterior; linha repetida em outro nome é descartada
  insert into sales_imports (name) values ('2026.XLSX') returning id into batch2;
  insert into sales (sale_date, seller_name, address, ice_qty, ice_unit, payment, source, import_batch_id, dedupe_key)
    values ('2026-01-10', 'Importado', 'Rua X', 1, 10, 'dinheiro', 'import', batch2, 'k1:1');
  res := finish_sales_import(batch2);
  assert (res ->> 'replacedBatches')::int = 1, 'deveria substituir o lote de mesmo nome: ' || res::text;
  select count(*) into n from sales where import_batch_id = batch;
  assert n = 0, 'linhas do lote antigo deveriam ter sido apagadas em cascata';

  insert into sales_imports (name) values ('copia.xlsx') returning id into batch;
  insert into sales (sale_date, seller_name, address, ice_qty, ice_unit, payment, source, import_batch_id, dedupe_key)
    values ('2026-01-10', 'Importado', 'Rua X', 1, 10, 'dinheiro', 'import', batch, 'k1:1'),
           ('2026-02-10', 'Importado', 'Rua Z', 1, 10, 'dinheiro', 'import', batch, 'k9:1');
  res := finish_sales_import(batch);
  assert (res ->> 'alreadyThere')::int = 1 and (res ->> 'rows')::int = 1, 'repetida em outro arquivo deveria sair: ' || res::text;

  -- 9) lote com espelho: durante a importação nada entra na fila; ao concluir, entra um upsert por venda
  insert into sales_imports (name, mirror_to_sheet) values ('espelho.xlsx', true) returning id into batch;
  insert into sales (sale_date, seller_name, address, ice_qty, ice_unit, payment, source, import_batch_id, dedupe_key)
    values ('2026-03-01', 'Importado', 'Rua M', 1, 10, 'pix', 'import', batch, 'm1:1'),
           ('2026-03-02', 'Importado', 'Rua N', 1, 10, 'pix', 'import', batch, 'm2:1');
  select count(*) into n from sheet_outbox o join sales s on s.id = o.sale_id where s.import_batch_id = batch;
  assert n = 0, 'lote incompleto não pode entrar na fila (entrou ' || n || ')';
  res := finish_sales_import(batch);
  select count(*) into n from sheet_outbox o join sales s on s.id = o.sale_id where s.import_batch_id = batch and o.op = 'upsert';
  assert n = 2, 'lote concluído deveria enfileirar 2 upserts, enfileirou ' || n;
  -- excluir o lote concluído enfileira os deletes
  delete from sales_imports where id = batch;
  select count(*) into n from sheet_outbox where op = 'delete' and payload ->> 'id' is not null
    and sale_id in (select sale_id from sheet_outbox where op = 'upsert' and status in ('pending','superseded') and created_at >= now() - interval '1 minute');
  assert n >= 2, 'excluir o lote deveria enfileirar delete das linhas (' || n || ')';
  -- finish de lote que não existe / já concluído devolve notFound (sem exceção)
  res := finish_sales_import(batch);
  assert (res ->> 'notFound')::boolean, 'finish em lote inexistente deveria devolver notFound: ' || res::text;

  -- 9b) lote incompleto apagado não enfileira nada
  select count(*) into n from sheet_outbox;
  insert into sales_imports (name) values ('abandonado.xlsx') returning id into batch;
  insert into sales (sale_date, seller_name, address, ice_qty, ice_unit, payment, source, import_batch_id, dedupe_key)
    values ('2026-03-01', 'Importado', 'Rua Z', 1, 10, 'pix', 'import', batch, 'z1:1');
  delete from sales_imports where id = batch;
  assert (select count(*) from sheet_outbox) = n, 'lote incompleto apagado não deveria mexer na fila';

  -- 9c) editar dado da venda volta para pending; mexer só em sheet_* não
  insert into sales (sale_date, seller_name, address, ice_qty, ice_unit, payment) values ('2026-04-01', 'Ana', 'Rua P', 1, 10, 'pix') returning id into s1;
  update sales set sheet_status = 'synced', sheet_tab = 'Entradas' where id = s1;
  update sales set sheet_error = 'x' where id = s1;
  assert (select sheet_status from sales where id = s1) = 'synced', 'sheet_* não deve mudar o status';
  update sales set address = 'Rua Q' where id = s1;
  assert (select sheet_status from sales where id = s1) = 'pending', 'editar deveria voltar para pending';
  update sales set address = 'Rua Q' where id = s1;
  select count(*) into n from sheet_outbox where sale_id = s1 and op = 'upsert';
  assert n = 2, 'editar com os mesmos dados não enfileira de novo (' || n || ')';

  -- 10) regras de dados
  begin
    insert into sales (sale_date, seller_name, address, payment) values ('2026-01-01', 'A', 'B', 'pix');
    raise exception 'venda do app sem itens deveria falhar';
  exception when check_violation then null;
  end;
  begin
    insert into sales (sale_date, seller_name, address, ice_qty, ice_unit, payment, source) values ('2026-01-01', 'A', 'B', 1, 1, 'pix', 'import');
    raise exception 'importada sem lote deveria falhar';
  exception when check_violation then null;
  end;

  -- 10b) desempenho: concluir um lote de 20.000 linhas com 20.000 já existentes
  insert into sales_imports (name, mirror_to_sheet) values ('grande-1.xlsx', false) returning id into batch;
  insert into sales (sale_date, seller_name, address, ice_qty, ice_unit, payment, source, import_batch_id, dedupe_key)
    select '2026-05-01', 'Importado', 'Rua ' || g, 1, 10, 'pix', 'import', batch, md5(g::text) || ':1' from generate_series(1, 20000) g;
  res := finish_sales_import(batch);
  insert into sales_imports (name, mirror_to_sheet) values ('grande-2.xlsx', false) returning id into batch2;
  insert into sales (sale_date, seller_name, address, ice_qty, ice_unit, payment, source, import_batch_id, dedupe_key)
    select '2026-05-01', 'Importado', 'Rua ' || g, 1, 10, 'pix', 'import', batch2, md5((g + 19000)::text) || ':1' from generate_series(1, 20000) g;
  t0 := clock_timestamp();
  res := finish_sales_import(batch2);
  assert clock_timestamp() - t0 < interval '10 seconds', 'finish lento: ' || (clock_timestamp() - t0)::text;
  assert (res ->> 'alreadyThere')::int = 1000, 'deveria descartar 1000 repetidas: ' || res::text;

  -- 11) purge
  update sheet_outbox set status = 'sent', updated_at = now() - interval '40 days' where id in (select id from sheet_outbox limit 2);
  select purge_sheet_outbox(30) into n;
  assert n >= 1, 'purge deveria apagar itens antigos enviados';
end $$;

rollback;
select 'OK: sales_outbox.sql' as resultado;
