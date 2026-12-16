-- Teste da migração 20261220120000 (histórico dos contratos de fornecedores) num Postgres vazio.
-- Para rodar: suba um postgres:17 em Docker, aplique test/sql/supabase_stubs.sql e todas as migrações em ordem
-- (a 20261220120000 DUAS vezes: precisa ser idempotente) e então:
--   docker exec -i <contêiner> psql -U postgres -v ON_ERROR_STOP=1 -q < test/sql/audit_suppliers.sql
-- Cada bloco levanta exceção se a regra falhar. Roda numa transação e desfaz tudo no fim.
begin;

insert into auth.users (id, email) values ('00000000-0000-0000-0000-000000000001', 'rh@example.invalid');
insert into public.user_profiles (user_id, email, username, is_admin, permissions)
values ('00000000-0000-0000-0000-000000000001', 'rh@example.invalid', 'RH', false, '{"suppliers":true}')
on conflict (user_id) do update set permissions = excluded.permissions, is_admin = false;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","app_metadata":{"providers":["google"]},"amr":[{"method":"oauth"}]}', true);

do $$
declare
  base jsonb := '{"id":"s1","status":"active","nature":"supply","natureLabel":"Fornecimento","startDate":"2026-02-01","endDate":"","amount":100,"compensationType":"","advancePercent":null,"paymentFrequency":"monthly","paymentFrequencyLabel":"Mensal","notes":"","files":[],"party":{"name":"Água Pura","document":"11","contact":"Carla","email":"c@example.invalid","phone":"1","service":"Água"}}';
  next jsonb;
  v integer;
  n integer;
  r record;
begin
  delete from public.dashboard_states where area = 'suppliers';

  v := public.save_dashboard_state('suppliers', jsonb_build_object('contracts', jsonb_build_array(base)), 0);
  select count(*) into n from public.audit_log where area = 'suppliers';
  assert n = 1, 'criar deveria gerar 1 linha, gerou ' || n;
  select * into r from public.audit_log where area = 'suppliers';
  assert r.action = 'create' and r.entity_type = 'supplier_contract' and r.label = 'Água Pura' and r.actor_email = 'rh@example.invalid', 'linha de criação errada';

  -- Salvar sem mudar nada (inclusive campo que some ou vira null) não gera linha.
  v := public.save_dashboard_state('suppliers', jsonb_build_object('contracts', jsonb_build_array(base - 'notes' || '{"compensationType":"monthly","workload":"44h"}')), v);
  select count(*) into n from public.audit_log where area = 'suppliers';
  assert n = 1, 'salvar sem mudança gerou linha';

  -- Trocar só o CNPJ: uma única linha.
  next := jsonb_set(base, '{party,document}', '"22"');
  v := public.save_dashboard_state('suppliers', jsonb_build_object('contracts', jsonb_build_array(next)), v);
  select count(*) into n from public.audit_log where area = 'suppliers' and action = 'update';
  assert n = 1, 'trocar o CNPJ deveria gerar 1 linha, gerou ' || n;
  select * into r from public.audit_log where area = 'suppliers' and action = 'update';
  assert r.field = 'party.document' and r.before = '"11"' and r.after = '"22"', 'linha do CNPJ errada';

  -- Natureza e frequência: uma linha cada. Anexo: uma linha.
  next := next || '{"nature":"service","natureLabel":"Serviço","paymentFrequency":"annual","paymentFrequencyLabel":"Anual","files":[{"name":"a.pdf","path":"suppliers/a.pdf"}]}';
  v := public.save_dashboard_state('suppliers', jsonb_build_object('contracts', jsonb_build_array(next)), v);
  select string_agg(field, ',' order by field) as fields into r from public.audit_log
    where area = 'suppliers' and batch_id = (select batch_id from public.audit_log order by id desc limit 1);
  assert r.fields = 'files,natureLabel,paymentFrequencyLabel', 'campos inesperados: ' || r.fields;

  -- Encerrar: situação, encerramento (sem os anexos) e os anexos à parte.
  next := next || '{"status":"ended","termination":{"date":"2026-03-01","reason":"fim","files":[{"name":"t.pdf","path":"suppliers/t.pdf"}]}}';
  v := public.save_dashboard_state('suppliers', jsonb_build_object('contracts', jsonb_build_array(next)), v);
  select string_agg(field, ',' order by field) as fields into r from public.audit_log
    where area = 'suppliers' and batch_id = (select batch_id from public.audit_log order by id desc limit 1);
  assert r.fields = 'status,termination,terminationFiles', 'campos do encerramento: ' || r.fields;
  assert (select not (after ? 'files') from public.audit_log where field = 'termination'), 'encerramento não deveria repetir os anexos';

  v := public.save_dashboard_state('suppliers', '{"contracts":[]}', v);
  select count(*) into n from public.audit_log where area = 'suppliers' and action = 'delete';
  assert n = 1, 'excluir deveria gerar 1 linha';

  -- Quem tem a permissão da área grava, mas não lê o histórico.
  execute 'set local role authenticated';
  select count(*) into n from public.audit_log;
  assert n = 0, 'não administrador não pode ler o histórico, leu ' || n;
  execute 'reset role';
end;
$$;

rollback;
