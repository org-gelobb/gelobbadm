-- Histórico de alterações da Gestão de fornecedores (issue #68).
-- Execute depois de 20261218120000_audit_finance_access.sql. Pode ser executado mais de uma vez.
--
-- save_dashboard_state compara o JSON antigo da área "suppliers" com o novo e grava no audit_log uma linha por
-- contrato criado ou excluído e uma por campo alterado (os dados do fornecedor, um a um). A leitura continua
-- sendo só do administrador e a retenção é a mesma de 12 meses.

-- Contrato "achatado" para comparar campo a campo:
--   * party.* vira um campo por dado do fornecedor;
--   * os anexos do encerramento saem de termination para terminationFiles;
--   * nature e paymentFrequency são o código dos rótulos natureLabel e paymentFrequencyLabel (não repetir);
--   * remuneração, forma de pagamento, adiantamento e jornada são de colaborador e não entram;
--   * campo ausente, null, texto vazio e lista vazia contam como o mesmo "sem valor".
create or replace function public.audit_supplier_fields(contract jsonb)
returns table (key text, value jsonb)
language sql
immutable
set search_path = ''
as $$
  select f.key, f.value
  from (
    select e.key, e.value
    from jsonb_each(contract - array['id', 'party', 'termination', 'nature', 'paymentFrequency',
      'compensationType', 'paymentSchedule', 'advancePercent', 'workload']) as e
    union all
    select 'party.' || p.key, p.value
    from jsonb_each(case when jsonb_typeof(contract -> 'party') = 'object' then contract -> 'party' else '{}'::jsonb end) as p
    union all
    select 'termination', case when jsonb_typeof(contract -> 'termination') = 'object' then (contract -> 'termination') - 'files' else contract -> 'termination' end
    union all
    select 'terminationFiles', contract #> '{termination,files}'
  ) as f
  where f.value is not null and f.value not in ('null'::jsonb, '""'::jsonb, '[]'::jsonb)
$$;

revoke all on function public.audit_supplier_fields(jsonb) from public, anon, authenticated;

create or replace function public.audit_suppliers_diff(old_payload jsonb, new_payload jsonb, p_batch uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_mail text := coalesce((select profile.email from public.user_profiles as profile where profile.user_id = p_actor), '');
  -- Só listas valem; qualquer outra forma é tratada como vazia, para um JSON estranho não derrubar o salvamento.
  old_contracts jsonb := case when jsonb_typeof(old_payload -> 'contracts') = 'array' then old_payload -> 'contracts' else '[]'::jsonb end;
  new_contracts jsonb := case when jsonb_typeof(new_payload -> 'contracts') = 'array' then new_payload -> 'contracts' else '[]'::jsonb end;
begin
  with
    o as (select c ->> 'id' as id, c from jsonb_array_elements(old_contracts) as c where jsonb_typeof(c) = 'object' and c ->> 'id' is not null),
    n as (select c ->> 'id' as id, c from jsonb_array_elements(new_contracts) as c where jsonb_typeof(c) = 'object' and c ->> 'id' is not null),
    pair as (select coalesce(n.id, o.id) as id, o.c as oc, n.c as nc from o full join n on o.id = n.id),
    changes as (
      select id, 'create'::text as action, null::text as field, null::jsonb as before, nc as after, nc #>> '{party,name}' as name
      from pair where oc is null
      union all
      select id, 'delete', null, oc, null, oc #>> '{party,name}'
      from pair where nc is null
      union all
      select p.id, 'update', d.field, d.before, d.after, p.nc #>> '{party,name}'
      from pair p
      cross join lateral (
        select coalesce(a.key, b.key) as field, a.value as before, b.value as after
        from public.audit_supplier_fields(p.oc) as a
        full join public.audit_supplier_fields(p.nc) as b on a.key = b.key
        where a.value is distinct from b.value
      ) as d
      where p.oc is not null and p.nc is not null
    )
  insert into public.audit_log (batch_id, actor_id, actor_email, area, entity_type, entity_id, action, field, before, after, label, meta)
  select p_batch, p_actor, actor_mail, 'suppliers', 'supplier_contract', c.id, c.action, c.field, c.before, c.after,
         coalesce(c.name, ''), jsonb_build_object('contract_id', c.id)
  from changes c;
end;
$$;

revoke all on function public.audit_suppliers_diff(jsonb, jsonb, uuid, uuid) from public, anon, authenticated;

-- Mesma função de 20261218120000_audit_finance_access.sql, agora também registrando os fornecedores.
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
  elsif requested_area = 'suppliers' then
    perform public.audit_suppliers_diff(coalesce(old_payload, '{}'::jsonb), requested_payload, gen_random_uuid(), auth.uid());
  end if;
  return saved_version;
end;
$$;

revoke all on function public.save_dashboard_state(text, jsonb, integer) from public, anon;
grant execute on function public.save_dashboard_state(text, jsonb, integer) to authenticated;
