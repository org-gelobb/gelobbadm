-- Teste da migração 20261219120000 (despesas na fila do backup) num Postgres vazio.
-- Para rodar: suba um postgres:17 em Docker, crie os papéis (create role anon; create role authenticated;
-- create role service_role;), uma tabela public.people qualquer, aplique 20261203140000_sales_app.sql,
-- 20261211160000_sale_settlements.sql, 20261216120000_sales_single_table_outbox.sql e
-- 20261217120000_products_sale_items.sql, crie as duas tabelas de apoio abaixo (versões mínimas das do Supabase),
-- aplique 20261219120000_sheet_outbox_expenses.sql DUAS vezes (precisa ser idempotente) e então:
--   docker exec -i <contêiner> psql -U postgres -v ON_ERROR_STOP=1 -q < test/sql/sheet_outbox_expenses.sql
-- Cada bloco levanta exceção se a regra falhar. Roda numa transação e desfaz tudo no fim.
--
-- Tabelas de apoio (criar antes da migração):
--   create table public.dashboard_states (area text primary key, payload jsonb not null, version integer not null default 1);
--   create table public.bill_reminders (id uuid primary key default gen_random_uuid(), title text, amount numeric, due_date date,
--     paid_at timestamptz, paid_on date, paid_amount numeric, kind text);
begin;

do $$
declare
  n integer; first_try timestamptz; second_try timestamptz; bill uuid; pending_id bigint;
begin
  -- Venda continua exigindo sale_id; despesas não.
  begin
    insert into public.sheet_outbox (op) values ('upsert');
    raise exception 'esperava erro: item de venda sem sale_id';
  exception when check_violation then null;
  end;

  -- 1) Gravar a área finance pela primeira vez enfileira UM item de despesas, com espera de 1 minuto.
  insert into public.dashboard_states (area, payload) values ('finance', '{"datasets":{"expenses":[]}}');
  select count(*), min(next_try_at) into n, first_try from public.sheet_outbox where entity = 'expenses' and status = 'pending';
  if n <> 1 then raise exception 'esperava 1 item pendente, achei %', n; end if;
  if first_try < now() + interval '55 seconds' then raise exception 'o item deveria esperar cerca de 1 minuto'; end if;
  if (select sale_id from public.sheet_outbox where entity = 'expenses') is not null then raise exception 'item de despesas não tem sale_id'; end if;

  -- 2) Outra gravação que muda despesa NÃO cria outro item: empurra a espera do mesmo.
  -- (dentro de uma transação now() não muda: recua a espera à mão e confere que o gatilho a leva de volta a 1 minuto.)
  update public.sheet_outbox set next_try_at = now() - interval '1 hour' where entity = 'expenses' and status = 'pending';
  update public.dashboard_states set payload = '{"datasets":{"expenses":[{"id":"a"}]}}' where area = 'finance';
  select count(*), max(next_try_at) into n, second_try from public.sheet_outbox where entity = 'expenses' and status = 'pending';
  if n <> 1 then raise exception 'esperava continuar com 1 item pendente, achei %', n; end if;
  if second_try < now() + interval '55 seconds' then raise exception 'a espera deveria ter sido empurrada para 1 minuto'; end if;

  -- 2b) Item que já falhou mantém a espera de nova tentativa (a edição não a zera).
  update public.sheet_outbox set attempts = 3, next_try_at = now() + interval '120 minutes' where entity = 'expenses' and status = 'pending';
  update public.dashboard_states set payload = '{"datasets":{"expenses":[{"id":"a"},{"id":"c"}]}}' where area = 'finance';
  if (select next_try_at from public.sheet_outbox where entity = 'expenses' and status = 'pending') < now() + interval '119 minutes' then
    raise exception 'a espera de um item que já falhou não deveria ser encurtada';
  end if;
  update public.sheet_outbox set attempts = 0 where entity = 'expenses' and status = 'pending';

  -- 3) Mudança que não é despesa (outras chaves do payload, ou outra área) não enfileira nada.
  select id into pending_id from public.sheet_outbox where entity = 'expenses' and status = 'pending';
  update public.sheet_outbox set status = 'sent' where id = pending_id;
  update public.dashboard_states set payload = payload || '{"marginTarget":0.3}' where area = 'finance';
  insert into public.dashboard_states (area, payload) values ('people', '{"contracts":[]}');
  update public.dashboard_states set payload = '{"contracts":[1]}' where area = 'people';
  if exists (select 1 from public.sheet_outbox where entity = 'expenses' and status = 'pending') then
    raise exception 'mudança que não é despesa não deveria enfileirar';
  end if;

  -- 4) Área invoice: só mexer em "incoming" (notas de entrada) conta. Emitir nota não conta.
  insert into public.dashboard_states (area, payload) values ('invoice', '{"incoming":{},"receivables":{}}');
  update public.sheet_outbox set status = 'sent' where entity = 'expenses' and status = 'pending';
  update public.dashboard_states set payload = payload || '{"receivables":{"x":1}}' where area = 'invoice';
  if exists (select 1 from public.sheet_outbox where entity = 'expenses' and status = 'pending') then
    raise exception 'recebimento de nota não deveria enfileirar';
  end if;
  update public.dashboard_states set payload = payload || '{"incoming":{"k":{"launch":{}}}}' where area = 'invoice';
  if (select count(*) from public.sheet_outbox where entity = 'expenses' and status = 'pending') <> 1 then
    raise exception 'nota de entrada lançada deveria enfileirar';
  end if;

  -- 4b) O gatilho de contas não depende da coluna "kind" (instalação sem a migração da folha).
  alter table public.bill_reminders drop column kind;
  insert into public.bill_reminders (title, amount, due_date, paid_at, paid_on) values ('Sem kind', 1, current_date, now(), current_date);
  update public.bill_reminders set amount = 2 where title = 'Sem kind';
  delete from public.bill_reminders where title = 'Sem kind';
  alter table public.bill_reminders add column kind text;
  update public.sheet_outbox set status = 'sent' where entity = 'expenses' and status = 'pending';

  -- 5) Contas: só paga (ou que deixou de ser paga) importa.
  update public.sheet_outbox set status = 'sent' where entity = 'expenses' and status = 'pending';
  insert into public.bill_reminders (title, amount, due_date) values ('Luz', 100, current_date) returning id into bill;
  if exists (select 1 from public.sheet_outbox where entity = 'expenses' and status = 'pending') then
    raise exception 'conta em aberto não deveria enfileirar';
  end if;
  update public.bill_reminders set title = 'Luz de março' where id = bill;
  if exists (select 1 from public.sheet_outbox where entity = 'expenses' and status = 'pending') then
    raise exception 'editar conta em aberto não deveria enfileirar';
  end if;
  update public.bill_reminders set paid_at = now(), paid_on = current_date, paid_amount = 98 where id = bill;
  if (select count(*) from public.sheet_outbox where entity = 'expenses' and status = 'pending') <> 1 then
    raise exception 'pagar a conta deveria enfileirar';
  end if;
  update public.sheet_outbox set status = 'sent' where entity = 'expenses' and status = 'pending';
  update public.bill_reminders set paid_amount = 97 where id = bill;
  if (select count(*) from public.sheet_outbox where entity = 'expenses' and status = 'pending') <> 1 then
    raise exception 'mudar o valor pago deveria enfileirar';
  end if;
  update public.sheet_outbox set status = 'sent' where entity = 'expenses' and status = 'pending';
  update public.bill_reminders set paid_at = null, paid_on = null, paid_amount = null where id = bill;
  if (select count(*) from public.sheet_outbox where entity = 'expenses' and status = 'pending') <> 1 then
    raise exception 'conta que deixou de ser paga deveria enfileirar';
  end if;
  update public.sheet_outbox set status = 'sent' where entity = 'expenses' and status = 'pending';
  update public.bill_reminders set paid_at = now(), paid_on = current_date where id = bill;
  update public.sheet_outbox set status = 'sent' where entity = 'expenses' and status = 'pending';
  delete from public.bill_reminders where id = bill;
  if (select count(*) from public.sheet_outbox where entity = 'expenses' and status = 'pending') <> 1 then
    raise exception 'excluir conta paga deveria enfileirar';
  end if;

  -- 6) Item em envio não bloqueia: um novo pendente entra com o estado mais novo.
  update public.sheet_outbox set status = 'processing', locked_until = now() + interval '1 minute' where entity = 'expenses' and status = 'pending';
  update public.dashboard_states set payload = '{"datasets":{"expenses":[{"id":"b"}]}}' where area = 'finance';
  if (select count(*) from public.sheet_outbox where entity = 'expenses' and status = 'pending') <> 1 then
    raise exception 'durante o envio, uma nova mudança deveria criar outro item pendente';
  end if;

  -- 7) O motivo (daily) vai no payload do item pendente.
  perform public.enqueue_sheet_expenses('daily');
  if (select count(*) from public.sheet_outbox where entity = 'expenses' and status = 'pending') <> 1 then raise exception 'daily não deveria duplicar'; end if;
  if (select payload ->> 'reason' from public.sheet_outbox where entity = 'expenses' and status = 'pending') <> 'daily' then
    raise exception 'o motivo daily deveria estar no payload';
  end if;

  -- 8) claim_sheet_outbox continua só das vendas: o worker antigo nunca pega item de despesas.
  update public.sheet_outbox set status = 'sent', locked_until = null where entity = 'expenses';
  insert into public.sheet_outbox (entity, op, next_try_at) values ('expenses', 'upsert', now() - interval '2 minutes');
  perform count(*) from public.claim_sheet_outbox(100, 120);
  if exists (select 1 from public.sheet_outbox where entity = 'expenses' and status <> 'pending' and id = (select max(id) from public.sheet_outbox)) then
    raise exception 'claim_sheet_outbox não deveria pegar despesas';
  end if;

  -- 8b) claim_sheet_expenses: pega só o mais novo; os pendentes mais velhos saem como substituídos; nunca dois em andamento.
  insert into public.sheet_outbox (entity, op, next_try_at) values ('expenses', 'upsert', now() - interval '1 minute');
  select count(*) into n from public.claim_sheet_expenses(120);
  if n <> 1 then raise exception 'esperava pegar 1 item de despesas, peguei %', n; end if;
  if (select count(*) from public.sheet_outbox where entity = 'expenses' and status = 'superseded') <> 1 then raise exception 'o item velho de despesas deveria ser substituído'; end if;
  if (select count(*) from public.sheet_outbox where entity = 'expenses' and status = 'processing') <> 1 then raise exception 'só o mais novo de despesas deveria estar em andamento'; end if;
  insert into public.sheet_outbox (entity, op, next_try_at) values ('expenses', 'upsert', now() - interval '1 second');
  select count(*) into n from public.claim_sheet_expenses(120);
  if n <> 0 then raise exception 'com um envio em andamento, o próximo deveria esperar (peguei %)', n; end if;
  -- Prazo vencido (worker caiu): o envio é retomado.
  update public.sheet_outbox set locked_until = now() - interval '1 minute' where entity = 'expenses' and status = 'processing';
  select count(*) into n from public.claim_sheet_expenses(120);
  if n <> 1 then raise exception 'prazo vencido: deveria retomar (peguei %)', n; end if;
  -- Vendas não são pegas por claim_sheet_expenses.
  update public.sheet_outbox set status = 'sent', locked_until = null where entity = 'expenses';
  select count(*) into n from public.claim_sheet_expenses(120);
  if n <> 0 then raise exception 'sem despesas na fila: nada a pegar (peguei %)', n; end if;

  -- 8c) A conferência diária grava as correções de despesas (sem venda) em sheet_sync_log.
  insert into public.sheet_sync_log (kind, sale_id, detail) values
    ('despesas_ausente', null, '{"count":3}'), ('despesas_diferente', null, '{"count":1}'),
    ('despesas_sobrando', null, '{"count":2}'), ('despesas_abortado', null, '{"orphans":30,"rows":31}');

  -- 9) Funções de gatilho não ficam expostas na API.
  if has_function_privilege('authenticated', 'public.enqueue_sheet_expenses(text)', 'execute') then raise exception 'authenticated não pode chamar enqueue_sheet_expenses'; end if;
  if has_function_privilege('anon', 'public.sheet_expenses_from_bill()', 'execute') then raise exception 'anon não pode chamar o gatilho'; end if;
  if has_function_privilege('authenticated', 'public.claim_sheet_expenses(integer)', 'execute') then raise exception 'authenticated não pode chamar claim_sheet_expenses'; end if;
  if not has_function_privilege('service_role', 'public.enqueue_sheet_expenses(text)', 'execute') then raise exception 'service_role precisa chamar enqueue_sheet_expenses'; end if;
  if not has_function_privilege('service_role', 'public.claim_sheet_expenses(integer)', 'execute') then raise exception 'service_role precisa chamar claim_sheet_expenses'; end if;
end $$;

rollback;
select 'ok' as resultado;
