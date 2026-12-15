-- Teste das migrações 20261216120000 e 20261217120000 (vendas, itens e fila do backup) num Postgres vazio.
-- Para rodar: suba um postgres:17 em Docker, crie os papéis (create role anon; create role authenticated;
-- create role service_role;), aplique 20261203140000_sales_app.sql, 20261211160000_sale_settlements.sql,
-- 20261216120000_sales_single_table_outbox.sql e 20261217120000_products_sale_items.sql, e então:
--   docker exec -i <contêiner> psql -U postgres -v ON_ERROR_STOP=1 -q < test/sql/sales_outbox.sql
-- Cada bloco levanta exceção se a regra falhar. Roda numa transação e desfaz tudo no fim.
begin;

-- Grava uma venda com itens pela mesma função que o servidor usa. items: [{ "p": chave, "q": qtd, "u": preço }].
create function pg_temp.sale(p_date date, p_seller text, p_address text, p_payment text, p_items jsonb, p_extra jsonb default '{}')
returns uuid
language plpgsql
as $$
declare
  v_items jsonb;
  v_res jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('productId', pr.id, 'qty', (i ->> 'q')::int, 'unitPrice', (i ->> 'u')::numeric)), '[]'::jsonb)
    into v_items
    from jsonb_array_elements(p_items) i join public.products pr on pr.key = i ->> 'p';
  v_res := public.insert_sales(jsonb_build_array(jsonb_build_object(
    'sale', jsonb_build_object('sale_date', p_date, 'seller_name', p_seller, 'address', p_address, 'payment', p_payment) || p_extra,
    'items', v_items)));
  return (v_res -> 0 ->> 'id')::uuid;
end;
$$;

do $$
declare
  s1 uuid; s2 uuid; n integer; r record; batch uuid; batch2 uuid; res jsonb; t0 timestamptz; last_op text;
  gelo uuid; agua uuid;
begin
  select id into gelo from products where key = 'gelo-5kg';
  select id into agua from products where key = 'galao-20l';
  assert gelo is not null and agua is not null, 'produtos iniciais deveriam existir';

  -- 1) venda do app: insert (venda + itens) enfileira um upsert só
  s1 := pg_temp.sale('2026-12-01', 'Ana', 'Rua A, 1', 'pix', '[{"p":"gelo-5kg","q":2,"u":10}]');
  select count(*) into n from sheet_outbox where sale_id = s1 and op = 'upsert' and status = 'pending';
  assert n = 1, 'insert deveria enfileirar 1 upsert, enfileirou ' || n;
  select count(*) into n from sale_items where sale_id = s1;
  assert n = 1, 'a venda deveria ter 1 item';

  -- 2) registrar o resultado do envio (sheet_*) não enfileira de novo
  update sales set sheet_status = 'synced' where id = s1;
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

  -- 5) excluir enfileira delete só com o código; upsert pendente anterior é substituído
  update sheet_outbox set status = 'sent' where status = 'processing';
  update sales set notes = 'x' where id = s1;
  delete from sales where id = s1;
  select * into r from sheet_outbox where sale_id = s1 and op = 'delete';
  assert r.payload ->> 'id' = s1::text, 'delete deveria levar o código da venda';
  assert not (r.payload ? 'hintTab'), 'delete não leva mais a aba';
  select count(*) into n from claim_sheet_outbox(10, 60);
  assert n = 1, 'depois do delete só o delete deve ser entregue, entregou ' || n;
  select count(*) into n from sheet_outbox where sale_id = s1 and op = 'upsert' and status = 'superseded';
  assert n >= 1, 'upsert pendente deveria ter sido substituído pelo delete';

  -- 5b) venda com 2 itens: a exclusão em cascata dos itens não pode enfileirar upsert depois do delete
  s1 := pg_temp.sale('2026-12-02', 'Ana', 'Rua C, 3', 'dinheiro', '[{"p":"gelo-5kg","q":1,"u":8},{"p":"galao-20l","q":1,"u":15}]');
  select count(*) into n from sale_items where sale_id = s1;
  assert n = 2, 'a venda deveria ter 2 itens';
  update sheet_outbox set status = 'sent' where sale_id = s1;
  update sales set sheet_status = 'synced' where id = s1;
  delete from sales where id = s1;
  select op into last_op from sheet_outbox where sale_id = s1 order by id desc limit 1;
  assert last_op = 'delete', 'o último item da fila da venda excluída deveria ser o delete, é ' || coalesce(last_op, 'nenhum');
  select count(*) into n from sale_items where sale_id = s1;
  assert n = 0, 'os itens deveriam sair em cascata';

  -- 5c) itens: trocar a lista (update_sale) enfileira a venda e o total passa a valer a nova lista
  s1 := pg_temp.sale('2026-12-03', 'Ana', 'Rua D, 4', 'pix', '[{"p":"gelo-5kg","q":1,"u":8}]');
  update sheet_outbox set status = 'sent' where sale_id = s1;
  update sales set sheet_status = 'synced' where id = s1;
  perform update_sale(s1, '{"address":"Rua D, 40"}',
    jsonb_build_array(jsonb_build_object('productId', agua, 'qty', 3, 'unitPrice', 15)));
  assert (select address from sales where id = s1) = 'Rua D, 40', 'update_sale deveria mudar o endereço';
  assert (select count(*) from sale_items where sale_id = s1) = 1 and
         (select product_id from sale_items where sale_id = s1) = agua, 'update_sale deveria trocar os itens';
  assert (select sheet_status from sales where id = s1) = 'pending', 'trocar itens deveria voltar para pending';
  select count(*) into n from sheet_outbox where sale_id = s1 and op = 'upsert' and status = 'pending';
  assert n = 1, 'trocar itens deveria enfileirar um upsert só (enfileirou ' || n || ')';
  -- só os itens mudam (cabeçalho igual): também enfileira
  update sheet_outbox set status = 'sent' where sale_id = s1;
  update sales set sheet_status = 'synced' where id = s1;
  perform update_sale(s1, '{}', jsonb_build_array(jsonb_build_object('productId', agua, 'qty', 4, 'unitPrice', 15)));
  select count(*) into n from sheet_outbox where sale_id = s1 and op = 'upsert' and status = 'pending';
  assert n = 1, 'mudar só a quantidade do item deveria enfileirar (enfileirou ' || n || ')';

  -- 5d) reenvio do app (mesmo client_ref): devolve a venda existente e não duplica itens
  res := insert_sales(jsonb_build_array(jsonb_build_object(
    'sale', jsonb_build_object('client_ref', '11111111-1111-4111-8111-111111111111', 'sale_date', '2026-12-04', 'seller_name', 'Ana', 'address', 'Rua E', 'payment', 'pix'),
    'items', jsonb_build_array(jsonb_build_object('productId', gelo, 'qty', 1, 'unitPrice', 8)))));
  s2 := (res -> 0 ->> 'id')::uuid;
  assert (res -> 0 ->> 'duplicate')::boolean = false, 'primeira vez não é duplicada';
  res := insert_sales(jsonb_build_array(jsonb_build_object(
    'sale', jsonb_build_object('client_ref', '11111111-1111-4111-8111-111111111111', 'sale_date', '2026-12-04', 'seller_name', 'Ana', 'address', 'Rua E', 'payment', 'pix'),
    'items', jsonb_build_array(jsonb_build_object('productId', gelo, 'qty', 1, 'unitPrice', 8)))));
  assert (res -> 0 ->> 'duplicate')::boolean and (res -> 0 ->> 'id')::uuid = s2, 'reenvio deveria devolver a venda existente';
  assert (select count(*) from sale_items where sale_id = s2) = 1, 'reenvio não pode duplicar itens';

  -- 6) lote importado com mirror_to_sheet = false: nasce skipped e não enfileira
  insert into sales_imports (name, mirror_to_sheet) values ('2026.xlsx', false) returning id into batch;
  insert into sales (sale_date, seller_name, address, payment, source, import_batch_id, dedupe_key, total_amount)
    values ('2026-01-10', 'Importado', 'Rua X', 'dinheiro', 'import', batch, 'k1:1', 10),
           ('2026-01-10', 'Importado', 'Rua X', 'dinheiro', 'import', batch, 'k1:2', 10),
           ('2026-01-11', 'Importado', 'Rua Y', 'outro', 'import', batch, 'k2:1', 55);
  select count(*) into n from sales where import_batch_id = batch and sheet_status = 'skipped';
  assert n = 3, 'importadas sem espelho deveriam ser skipped';
  select count(*) into n from sheet_outbox where sale_id in (select id from sales where import_batch_id = batch);
  assert n = 0, 'importadas sem espelho não entram na fila';
  -- item de venda skipped também não entra na fila
  insert into sale_items (sale_id, product_id, qty, unit_price)
    select id, gelo, 1, 10 from sales where import_batch_id = batch and dedupe_key = 'k1:1';
  select count(*) into n from sheet_outbox where sale_id in (select id from sales where import_batch_id = batch);
  assert n = 0, 'item de venda skipped não enfileira';

  -- 7) finish: marca completo e conta
  res := finish_sales_import(batch);
  assert (res ->> 'rows')::int = 3, 'finish deveria contar 3 linhas: ' || res::text;
  assert (select status from sales_imports where id = batch) = 'complete';

  -- 8) mesmo nome de novo substitui o lote anterior; linha repetida em outro nome é descartada
  insert into sales_imports (name) values ('2026.XLSX') returning id into batch2;
  insert into sales (sale_date, seller_name, address, payment, source, import_batch_id, dedupe_key, total_amount)
    values ('2026-01-10', 'Importado', 'Rua X', 'dinheiro', 'import', batch2, 'k1:1', 10);
  res := finish_sales_import(batch2);
  assert (res ->> 'replacedBatches')::int = 1, 'deveria substituir o lote de mesmo nome: ' || res::text;
  select count(*) into n from sales where import_batch_id = batch;
  assert n = 0, 'linhas do lote antigo deveriam ter sido apagadas em cascata';
  assert (select count(*) from sale_items where sale_id not in (select id from sales)) = 0, 'itens órfãos';

  insert into sales_imports (name) values ('copia.xlsx') returning id into batch;
  insert into sales (sale_date, seller_name, address, payment, source, import_batch_id, dedupe_key, total_amount)
    values ('2026-01-10', 'Importado', 'Rua X', 'dinheiro', 'import', batch, 'k1:1', 10),
           ('2026-02-10', 'Importado', 'Rua Z', 'dinheiro', 'import', batch, 'k9:1', 10);
  res := finish_sales_import(batch);
  assert (res ->> 'alreadyThere')::int = 1 and (res ->> 'rows')::int = 1, 'repetida em outro arquivo deveria sair: ' || res::text;

  -- 9) lote com espelho: durante a importação nada entra na fila (nem pelos itens); ao concluir, um upsert por venda
  insert into sales_imports (name, mirror_to_sheet) values ('espelho.xlsx', true) returning id into batch;
  insert into sales (sale_date, seller_name, address, payment, source, import_batch_id, dedupe_key)
    values ('2026-03-01', 'Importado', 'Rua M', 'pix', 'import', batch, 'm1:1'),
           ('2026-03-02', 'Importado', 'Rua N', 'pix', 'import', batch, 'm2:1');
  insert into sale_items (sale_id, product_id, qty, unit_price)
    select id, gelo, 1, 10 from sales where import_batch_id = batch;
  select count(*) into n from sheet_outbox o join sales s on s.id = o.sale_id where s.import_batch_id = batch;
  assert n = 0, 'lote incompleto não pode entrar na fila (entrou ' || n || ')';
  res := finish_sales_import(batch);
  select count(*) into n from sheet_outbox o join sales s on s.id = o.sale_id where s.import_batch_id = batch and o.op = 'upsert';
  assert n = 2, 'lote concluído deveria enfileirar 2 upserts, enfileirou ' || n;
  -- excluir o lote concluído enfileira os deletes (e o delete é o último de cada venda)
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
  insert into sales (sale_date, seller_name, address, payment, source, import_batch_id, dedupe_key, total_amount)
    values ('2026-03-01', 'Importado', 'Rua Z', 'pix', 'import', batch, 'z1:1', 10);
  delete from sales_imports where id = batch;
  assert (select count(*) from sheet_outbox) = n, 'lote incompleto apagado não deveria mexer na fila';

  -- 9c) editar dado da venda volta para pending; mexer só em sheet_* não
  s1 := pg_temp.sale('2026-04-01', 'Ana', 'Rua P', 'pix', '[{"p":"gelo-5kg","q":1,"u":10}]');
  update sales set sheet_status = 'synced' where id = s1;
  update sales set sheet_error = 'x' where id = s1;
  assert (select sheet_status from sales where id = s1) = 'synced', 'sheet_* não deve mudar o status';
  update sales set address = 'Rua Q' where id = s1;
  assert (select sheet_status from sales where id = s1) = 'pending', 'editar deveria voltar para pending';
  update sales set address = 'Rua Q' where id = s1;
  select count(*) into n from sheet_outbox where sale_id = s1 and op = 'upsert';
  assert n = 2, 'editar com os mesmos dados não enfileira de novo (' || n || ')';

  -- 10) regras de dados (as regras de itens são conferidas no fim da transação: força a conferência)
  begin
    insert into sales (sale_date, seller_name, address, payment) values ('2026-01-01', 'A', 'B', 'pix');
    set constraints sales_has_items_check immediate;
    raise exception 'venda do app sem itens deveria falhar';
  exception when check_violation then null;
  end;
  set constraints sales_has_items_check deferred;
  begin
    insert into sales (sale_date, seller_name, address, payment, source) values ('2026-01-01', 'A', 'B', 'pix', 'import');
    raise exception 'importada sem lote deveria falhar';
  exception when check_violation then null;
  end;
  -- venda só com valor total (importada sem detalhe) é válida sem itens
  insert into sales_imports (name) values ('semdetalhe.xlsx') returning id into batch;
  insert into sales (sale_date, seller_name, address, payment, source, import_batch_id, dedupe_key, total_amount)
    values ('2026-01-01', 'A', 'B', 'pix', 'import', batch, 'sd:1', 30);
  set constraints sales_has_items_check immediate;
  set constraints sales_has_items_check deferred;
  -- apagar o último item de uma venda sem total falha
  s1 := pg_temp.sale('2026-04-02', 'Ana', 'Rua R', 'pix', '[{"p":"gelo-5kg","q":1,"u":10}]');
  begin
    delete from sale_items where sale_id = s1;
    set constraints sale_items_has_items_check immediate;
    raise exception 'apagar o último item deveria falhar';
  exception when check_violation then null;
  end;
  set constraints sale_items_has_items_check deferred;
  -- produto: chave não muda, inicial não se apaga, produto com venda não se apaga
  begin
    update products set key = 'outro' where key = 'gelo-5kg';
    raise exception 'mudar a chave deveria falhar';
  exception when sqlstate '23001' then null;
  end;
  begin
    delete from products where key = 'galao-20l';
    raise exception 'apagar produto inicial deveria falhar';
  exception when sqlstate '23001' then null;
  end;
  insert into products (key, name, unit, unit_plural) values ('cerveja-lata', 'Cerveja lata', 'unidade', 'unidades');
  s2 := pg_temp.sale('2026-04-03', 'Ana', 'Rua S', 'pix', '[{"p":"cerveja-lata","q":6,"u":5},{"p":"gelo-5kg","q":1,"u":8}]');
  assert (select count(*) from sale_items where sale_id = s2) = 2, 'terceiro produto deveria entrar na venda';
  begin
    delete from products where key = 'cerveja-lata';
    raise exception 'apagar produto com venda deveria falhar';
  exception when foreign_key_violation then null;
  end;
  -- quantidade e preço inválidos
  begin
    insert into sale_items (sale_id, product_id, qty, unit_price) values (s2, agua, 0, 1);
    raise exception 'quantidade zero deveria falhar';
  exception when check_violation then null;
  end;

  -- 10b) desempenho: concluir um lote de 20.000 linhas com 20.000 já existentes
  insert into sales_imports (name, mirror_to_sheet) values ('grande-1.xlsx', false) returning id into batch;
  insert into sales (sale_date, seller_name, address, payment, source, import_batch_id, dedupe_key, total_amount)
    select '2026-05-01', 'Importado', 'Rua ' || g, 'pix', 'import', batch, md5(g::text) || ':1', 10 from generate_series(1, 20000) g;
  res := finish_sales_import(batch);
  insert into sales_imports (name, mirror_to_sheet) values ('grande-2.xlsx', false) returning id into batch2;
  insert into sales (sale_date, seller_name, address, payment, source, import_batch_id, dedupe_key, total_amount)
    select '2026-05-01', 'Importado', 'Rua ' || g, 'pix', 'import', batch2, md5((g + 19000)::text) || ':1', 10 from generate_series(1, 20000) g;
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
