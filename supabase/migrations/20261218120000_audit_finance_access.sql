-- Histórico de alterações também para o Financeiro e para as entradas no app de vendas.
-- Execute depois de 20261215120000_audit_log.sql. Pode ser executado mais de uma vez.
--
-- O que passa a ser registrado (tudo na mesma tabela audit_log):
--   * area 'finance': despesas e configurações do financeiro (dentro de save_dashboard_state), contas a pagar e
--     contas recorrentes (gatilhos em bill_reminders e bill_series, que o navegador grava direto). Vendas,
--     conferência do dia, baixas, produtos, planilhas e notas fiscais são gravadas pelas APIs do servidor
--     (api/_lib/audit.js), que sabem quem fez.
--   * area 'access': entradas no app de vendas (acertou o PIN, errou o PIN, bloqueou, tentou durante o bloqueio).
--     Quem grava é a API do app de vendas (repositório gelobb-vendas), com a chave service-role.
-- Quem vê: só o administrador (antes, quem tinha "people" também via contratos, ponto e folha).
-- Retenção: 12 meses. purge_audit_log apaga o que passou disso e deixa uma linha dizendo quantos registros saíram.

-- 1) Novos tipos de ação (entrada, PIN errado, bloqueio, tentativa durante o bloqueio).
do $$
declare
  existing text;
begin
  for existing in
    select con.conname
    from pg_constraint as con
    where con.conrelid = 'public.audit_log'::regclass
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%action%'
  loop
    execute format('alter table public.audit_log drop constraint %I', existing);
  end loop;
end $$;

alter table public.audit_log
  add constraint audit_log_action_check
  check (action in ('create', 'update', 'delete', 'login', 'login_failed', 'locked', 'login_blocked'));

create index if not exists audit_log_area_idx on public.audit_log (area, created_at desc, id desc);

-- 2) Quem pode ler: só o administrador (Gestão de pessoas, Financeiro e entradas no app, na mesma tela).
drop policy if exists "Read audit log" on public.audit_log;
create policy "Read audit log"
on public.audit_log for select to authenticated
using (
  exists (
    select 1 from public.user_profiles as profile
    where profile.user_id = auth.uid() and profile.is_admin
  )
);

-- 3) Diferença do estado do Financeiro (despesas e configurações) para o registro.
create or replace function public.audit_finance_diff(old_payload jsonb, new_payload jsonb, p_batch uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_mail text := coalesce((select profile.email from public.user_profiles as profile where profile.user_id = p_actor), '');
  old_expenses jsonb := case when jsonb_typeof(old_payload #> '{datasets,expenses}') = 'array' then old_payload #> '{datasets,expenses}' else '[]'::jsonb end;
  new_expenses jsonb := case when jsonb_typeof(new_payload #> '{datasets,expenses}') = 'array' then new_payload #> '{datasets,expenses}' else '[]'::jsonb end;
  setting text;
  old_value jsonb;
  new_value jsonb;
begin
  -- Despesas: por id; uma linha por despesa criada ou excluída e uma por campo alterado.
  with
    o as (select e ->> 'id' as id, e from jsonb_array_elements(old_expenses) as e where jsonb_typeof(e) = 'object' and e ->> 'id' is not null),
    n as (select e ->> 'id' as id, e from jsonb_array_elements(new_expenses) as e where jsonb_typeof(e) = 'object' and e ->> 'id' is not null),
    pair as (select coalesce(n.id, o.id) as id, o.e as oe, n.e as ne from o full join n on o.id = n.id),
    changes as (
      select id, 'create'::text as action, null::text as field, null::jsonb as before, ne as after, ne ->> 'description' as label
      from pair where oe is null
      union all
      select id, 'delete', null, oe, null, oe ->> 'description'
      from pair where ne is null
      union all
      select p.id, 'update', k.key,
             nullif(nullif(p.oe -> k.key, 'null'::jsonb), '""'::jsonb), nullif(nullif(p.ne -> k.key, 'null'::jsonb), '""'::jsonb), p.ne ->> 'description'
      from pair p
      cross join lateral jsonb_object_keys(p.oe || p.ne) as k(key)
      where p.oe is not null and p.ne is not null
        and k.key <> 'url'
        and nullif(nullif(p.oe -> k.key, 'null'::jsonb), '""'::jsonb) is distinct from nullif(nullif(p.ne -> k.key, 'null'::jsonb), '""'::jsonb)
    )
  insert into public.audit_log (batch_id, actor_id, actor_email, area, entity_type, entity_id, action, field, before, after, label)
  select p_batch, p_actor, actor_mail, 'finance', 'expense', c.id, c.action, c.field, c.before, c.after, left(coalesce(c.label, ''), 200)
  from changes c;

  -- Configurações: listas e valores soltos inteiros; mapas (objetos) chave a chave.
  foreach setting in array array['expenseCategories', 'expenseOverrides', 'categoryAllocations', 'marginTarget', 'billLinks'] loop
    old_value := nullif(old_payload -> setting, 'null'::jsonb);
    new_value := nullif(new_payload -> setting, 'null'::jsonb);
    if old_value is not distinct from new_value then
      continue;
    end if;
    if jsonb_typeof(old_value) = 'object' and jsonb_typeof(new_value) = 'object' then
      insert into public.audit_log (batch_id, actor_id, actor_email, area, entity_type, entity_id, action, field, before, after, label)
      select p_batch, p_actor, actor_mail, 'finance', 'finance_setting', setting, 'update', setting || '.' || k.key,
             old_value -> k.key, new_value -> k.key, setting
      from jsonb_object_keys(old_value || new_value) as k(key)
      where old_value -> k.key is distinct from new_value -> k.key;
    else
      insert into public.audit_log (batch_id, actor_id, actor_email, area, entity_type, entity_id, action, field, before, after, label)
      values (p_batch, p_actor, actor_mail, 'finance', 'finance_setting', setting, 'update', setting, old_value, new_value, setting);
    end if;
  end loop;
end;
$$;

revoke all on function public.audit_finance_diff(jsonb, jsonb, uuid, uuid) from public, anon, authenticated;

-- Mesma função de 20261215120000_audit_log.sql, agora também registrando o Financeiro.
create or replace function public.save_dashboard_state(
  requested_area text,
  requested_payload jsonb,
  expected_version integer
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  saved_version integer;
  old_payload jsonb;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if requested_area not in ('finance', 'people', 'suppliers') then
    raise exception 'Unsupported dashboard area' using errcode = '22023';
  end if;
  if not public.has_dashboard_access(requested_area) then
    raise exception 'Access denied for dashboard area' using errcode = '42501';
  end if;

  select state.payload into old_payload
  from public.dashboard_states as state
  where state.area = requested_area
  for update;

  insert into public.dashboard_states (area, payload, version, updated_by, updated_at)
  values (requested_area, requested_payload, 1, auth.uid(), now())
  on conflict (area) do update
    set payload = excluded.payload,
        version = public.dashboard_states.version + 1,
        updated_by = auth.uid(),
        updated_at = now()
    where public.dashboard_states.version = expected_version
  returning version into saved_version;

  if saved_version is null then
    raise exception 'Dashboard data changed in another session' using errcode = '40001';
  end if;

  if requested_area = 'people' then
    perform public.audit_people_diff(coalesce(old_payload, '{}'::jsonb), requested_payload, gen_random_uuid(), auth.uid());
  elsif requested_area = 'finance' then
    perform public.audit_finance_diff(coalesce(old_payload, '{}'::jsonb), requested_payload, gen_random_uuid(), auth.uid());
  end if;
  return saved_version;
end;
$$;

revoke all on function public.save_dashboard_state(text, jsonb, integer) from public, anon;
grant execute on function public.save_dashboard_state(text, jsonb, integer) to authenticated;

-- 4) Contas a pagar e contas recorrentes: o navegador grava direto nas tabelas, então o gatilho registra.
--  * Sem usuário logado (auth.uid() nulo) não grava: é a API do servidor, que registra com o nome de quem fez.
--  * Fechar/reabrir a folha já tem a própria linha de resumo (gelobb.payroll_rpc = 'on').
create or replace function public.audit_bill_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor uuid := auth.uid();
  actor_mail text;
  kind text := case tg_table_name when 'bill_series' then 'bill_series' else 'bill' end;
  noise text[] := array['created_at', 'updated_at', 'created_by'];
  old_json jsonb;
  new_json jsonb;
  row_id text;
  row_label text;
  batch uuid := gen_random_uuid();
begin
  if actor is null or coalesce(current_setting('gelobb.payroll_rpc', true), '') = 'on' then
    return null;
  end if;
  actor_mail := coalesce((select profile.email from public.user_profiles as profile where profile.user_id = actor), '');

  if tg_op = 'INSERT' then
    new_json := jsonb_strip_nulls(to_jsonb(new) - noise);
    insert into public.audit_log (batch_id, actor_id, actor_email, area, entity_type, entity_id, action, after, label)
    values (batch, actor, actor_mail, 'finance', kind, new_json ->> 'id', 'create', new_json, left(coalesce(new_json ->> 'title', ''), 200));
  elsif tg_op = 'DELETE' then
    old_json := jsonb_strip_nulls(to_jsonb(old) - noise);
    insert into public.audit_log (batch_id, actor_id, actor_email, area, entity_type, entity_id, action, before, label)
    values (batch, actor, actor_mail, 'finance', kind, old_json ->> 'id', 'delete', old_json, left(coalesce(old_json ->> 'title', ''), 200));
  else
    old_json := to_jsonb(old) - noise;
    new_json := to_jsonb(new) - noise;
    row_id := new_json ->> 'id';
    row_label := left(coalesce(new_json ->> 'title', ''), 200);
    insert into public.audit_log (batch_id, actor_id, actor_email, area, entity_type, entity_id, action, field, before, after, label)
    select batch, actor, actor_mail, 'finance', kind, row_id, 'update', k.key,
           nullif(old_json -> k.key, 'null'::jsonb), nullif(new_json -> k.key, 'null'::jsonb), row_label
    from jsonb_object_keys(old_json || new_json) as k(key)
    where nullif(old_json -> k.key, 'null'::jsonb) is distinct from nullif(new_json -> k.key, 'null'::jsonb);
  end if;
  return null;
end;
$$;

revoke all on function public.audit_bill_change() from public, anon, authenticated;

drop trigger if exists audit_bill_reminders on public.bill_reminders;
create trigger audit_bill_reminders
after insert or update or delete on public.bill_reminders
for each row execute function public.audit_bill_change();

drop trigger if exists audit_bill_series on public.bill_series;
create trigger audit_bill_series
after insert or update or delete on public.bill_series
for each row execute function public.audit_bill_change();

-- 5) Retenção de 12 meses. A trava que recusa delete continua valendo para todo mundo; a única exceção é
-- purge_audit_log, que liga um aviso só dentro da própria transação e só apaga registros com mais de 12 meses.
-- A linha de "início do registro" e as linhas de limpeza nunca são apagadas.
create or replace function public.audit_log_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('gelobb.audit_purge', true), '') = 'on' then
    return old;
  end if;
  raise exception 'O histórico de alterações não pode ser alterado nem apagado.' using errcode = 'P0001';
end;
$$;

create or replace function public.purge_audit_log()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  removed integer;
  cutoff timestamptz := now() - interval '12 months';
begin
  perform set_config('gelobb.audit_purge', 'on', true);
  delete from public.audit_log where created_at < cutoff and entity_type <> 'audit';
  get diagnostics removed = row_count;
  perform set_config('gelobb.audit_purge', 'off', true);
  if removed > 0 then
    insert into public.audit_log (area, entity_type, entity_id, action, label, meta)
    values ('system', 'audit', 'purge', 'delete', 'Limpeza automática',
            jsonb_build_object('deleted', removed, 'older_than', cutoff));
  end if;
  return removed;
end;
$$;

revoke all on function public.purge_audit_log() from public, anon, authenticated;
grant execute on function public.purge_audit_log() to service_role;
