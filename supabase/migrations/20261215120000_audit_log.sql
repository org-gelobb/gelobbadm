-- Histórico de alterações (audit_log) de Gestão de pessoas. Execute depois de 20261214120000_payroll_close.sql.
-- Pode ser executado mais de uma vez.
--
-- O navegador só LÊ esta tabela (e só o que a permissão dele deixa ver). Quem grava é o banco:
--   * save_dashboard_state compara o JSON antigo da área "people" com o novo (contratos e ponto) na mesma
--     transação da gravação, então o painel não consegue salvar sem deixar o registro;
--   * close_payroll_month e reopen_payroll_month registram o fechamento e a reabertura da folha;
--   * as APIs do servidor (cadastro de pessoas, acesso ao app, permissões de usuários) gravam com a chave
--     service-role (api/_lib/audit.js).
-- Um gatilho recusa update e delete até para quem tem a chave service-role: o registro só cresce.
-- O log começa vazio: não há como reconstruir o que mudou antes desta migração.

create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  actor_id uuid,
  actor_email text not null default '',
  -- Área do painel (hoje só 'people') e tipo do item: contract, timesheet, person, app_access, user, payroll.
  area text not null,
  entity_type text not null,
  entity_id text not null,
  action text not null check (action in ('create', 'update', 'delete')),
  -- Campo alterado (null em criar e excluir). No ponto, o campo é o dia (AAAA-MM-DD) ou 'attachment'.
  field text,
  before jsonb,
  after jsonb,
  -- Linhas gravadas pelo mesmo salvamento compartilham o batch_id.
  batch_id uuid not null default gen_random_uuid(),
  person_id text,
  -- Nome da pessoa (ou rótulo do item) no momento da alteração, para a tela não depender do cadastro atual.
  label text not null default '',
  meta jsonb not null default '{}'::jsonb
);

create index if not exists audit_log_created_idx on public.audit_log (created_at desc, id desc);
create index if not exists audit_log_entity_idx on public.audit_log (entity_type, entity_id, created_at desc);
create index if not exists audit_log_person_idx on public.audit_log (person_id, created_at desc);

create or replace function public.audit_log_immutable()
returns trigger
language plpgsql
as $$
begin
  raise exception 'O histórico de alterações não pode ser alterado nem apagado.' using errcode = 'P0001';
end;
$$;

drop trigger if exists audit_log_immutable on public.audit_log;
create trigger audit_log_immutable
before update or delete on public.audit_log
for each row execute function public.audit_log_immutable();

-- Nem TRUNCATE esvazia o registro.
drop trigger if exists audit_log_no_truncate on public.audit_log;
create trigger audit_log_no_truncate
before truncate on public.audit_log
for each statement execute function public.audit_log_immutable();

alter table public.audit_log enable row level security;

-- Admin vê tudo. Quem tem "people" vê contratos, ponto, pessoas e folha; permissões de usuários e acessos
-- ao app (como na tela Acessos ao app) são só do administrador.
-- A regra lê user_profiles direto (cada um enxerga o próprio perfil), sem depender de is_dashboard_admin()
-- nem de has_dashboard_access(), para esta migração rodar mesmo se o banco tiver essas funções diferentes.
drop policy if exists "Read audit log" on public.audit_log;
create policy "Read audit log"
on public.audit_log for select to authenticated
using (
  exists (
    select 1 from public.user_profiles as profile
    where profile.user_id = auth.uid()
      and (
        profile.is_admin
        or (
          coalesce((profile.permissions ->> 'people')::boolean, false)
          and audit_log.entity_type in ('contract', 'timesheet', 'person', 'payroll', 'audit')
        )
      )
  )
);

revoke all on public.audit_log from anon, authenticated;
grant select on public.audit_log to authenticated;
-- As APIs do servidor gravam com a chave service-role (projetos novos do Supabase não dão acesso a tabelas criadas por SQL).
grant select, insert on public.audit_log to service_role;

-- Marca o começo do registro (a tela mostra esta data). Só entra uma vez.
insert into public.audit_log (area, entity_type, entity_id, action, label)
select 'people', 'audit', 'start', 'create', 'Início do registro de alterações'
where not exists (select 1 from public.audit_log where entity_type = 'audit');

-- Compara o JSON antigo e o novo da área "people" e grava uma linha por contrato (criar, excluir) ou por campo
-- alterado, e uma linha por dia de ponto alterado. Só roda dentro de save_dashboard_state.
create or replace function public.audit_people_diff(old_payload jsonb, new_payload jsonb, p_batch uuid, p_actor uuid)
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
  old_sheets jsonb := case when jsonb_typeof(old_payload -> 'timesheets') = 'array' then old_payload -> 'timesheets' else '[]'::jsonb end;
  new_sheets jsonb := case when jsonb_typeof(new_payload -> 'timesheets') = 'array' then new_payload -> 'timesheets' else '[]'::jsonb end;
  all_contracts jsonb;
begin
  all_contracts := new_contracts || old_contracts;
  -- Contratos: por id.
  with
    o as (select c ->> 'id' as id, c from jsonb_array_elements(old_contracts) as c where jsonb_typeof(c) = 'object' and c ->> 'id' is not null),
    n as (select c ->> 'id' as id, c from jsonb_array_elements(new_contracts) as c where jsonb_typeof(c) = 'object' and c ->> 'id' is not null),
    pair as (select coalesce(n.id, o.id) as id, o.c as oc, n.c as nc from o full join n on o.id = n.id),
    changes as (
      select id, 'create'::text as action, null::text as field, null::jsonb as before, nc as after, nc ->> 'personId' as person_id
      from pair where oc is null
      union all
      select id, 'delete', null, oc, null, oc ->> 'personId'
      from pair where nc is null
      union all
      select p.id, 'update', k.key,
             nullif(nullif(p.oc -> k.key, 'null'::jsonb), '""'::jsonb), nullif(nullif(p.nc -> k.key, 'null'::jsonb), '""'::jsonb), p.nc ->> 'personId'
      from pair p
      cross join lateral jsonb_object_keys(p.oc || p.nc) as k(key)
      where p.oc is not null and p.nc is not null
        -- Campo ausente, null e texto vazio contam como o mesmo "sem valor" (evita linhas falsas em contratos antigos).
        and nullif(nullif(p.oc -> k.key, 'null'::jsonb), '""'::jsonb) is distinct from nullif(nullif(p.nc -> k.key, 'null'::jsonb), '""'::jsonb)
    )
  insert into public.audit_log (batch_id, actor_id, actor_email, area, entity_type, entity_id, action, field, before, after, person_id, label, meta)
  select p_batch, p_actor, actor_mail, 'people', 'contract', c.id, c.action, c.field, c.before, c.after, c.person_id,
         coalesce((select person.name from public.people as person where person.id::text = c.person_id), ''),
         jsonb_build_object('contract_id', c.id)
  from changes c;

  -- Ponto: chave "contrato|AAAA-MM"; uma linha por dia alterado e uma para o anexo da folha.
  with
    o as (select e ->> 0 as key, e -> 1 as ts from jsonb_array_elements(old_sheets) as e where jsonb_typeof(e) = 'array' and jsonb_typeof(e -> 1) = 'object'),
    n as (select e ->> 0 as key, e -> 1 as ts from jsonb_array_elements(new_sheets) as e where jsonb_typeof(e) = 'array' and jsonb_typeof(e -> 1) = 'object'),
    pair as (select coalesce(n.key, o.key) as key, o.ts as ots, n.ts as nts from o full join n on o.key = n.key where coalesce(n.key, o.key) is not null),
    att as (
      select p.key,
             case when jsonb_typeof(p.ots -> 'attendance') = 'object' then p.ots -> 'attendance' else '{}'::jsonb end as oa,
             case when jsonb_typeof(p.nts -> 'attendance') = 'object' then p.nts -> 'attendance' else '{}'::jsonb end as na
      from pair p
    ),
    days as (
      select a.key, d.day as field, nullif(a.oa -> d.day, 'null'::jsonb) as before, nullif(a.na -> d.day, 'null'::jsonb) as after
      from att a
      cross join lateral jsonb_object_keys(a.oa || a.na) as d(day)
    ),
    changes as (
      select key, field, before, after from days where before is distinct from after
      union all
      select p.key, 'attachment', nullif(p.ots -> 'attachment', 'null'::jsonb), nullif(p.nts -> 'attachment', 'null'::jsonb)
      from pair p
      where nullif(p.ots -> 'attachment', 'null'::jsonb) is distinct from nullif(p.nts -> 'attachment', 'null'::jsonb)
    ),
    owner as (
      select ch.key, ch.field, ch.before, ch.after,
             (select c ->> 'personId' from jsonb_array_elements(all_contracts) as c where c ->> 'id' = split_part(ch.key, '|', 1) limit 1) as person_id
      from changes ch
    )
  insert into public.audit_log (batch_id, actor_id, actor_email, area, entity_type, entity_id, action, field, before, after, person_id, label, meta)
  select p_batch, p_actor, actor_mail, 'people', 'timesheet', w.key, 'update', w.field, w.before, w.after, w.person_id,
         coalesce((select person.name from public.people as person where person.id::text = w.person_id), ''),
         jsonb_build_object('contract_id', split_part(w.key, '|', 1), 'month', split_part(w.key, '|', 2))
  from owner w;
end;
$$;

revoke all on function public.audit_people_diff(jsonb, jsonb, uuid, uuid) from public, anon, authenticated;

-- Mesma função de 20261211170000_invoice_state_server_only.sql, agora lendo o JSON antigo (com trava) e
-- registrando a diferença na mesma transação. Se a versão não bate, a função falha e nada é gravado.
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
  end if;
  return saved_version;
end;
$$;

revoke all on function public.save_dashboard_state(text, jsonb, integer) from public, anon;
grant execute on function public.save_dashboard_state(text, jsonb, integer) to authenticated;

-- Fechar e reabrir a folha: mesmas funções de 20261214120000_payroll_close.sql, com o registro no fim.
create or replace function public.close_payroll_month(p_month date, p_items jsonb)
returns setof public.bill_reminders
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  item jsonb;
  month_start date := date_trunc('month', p_month)::date;
  month_total numeric := 0;
  actor_mail text := coalesce((select profile.email from public.user_profiles as profile where profile.user_id = auth.uid()), '');
begin
  if not (public.has_dashboard_access('people') and public.has_dashboard_access('finance')) then
    raise exception 'Sem permissão para fechar a folha.' using errcode = '42501';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Nenhuma conta para gerar.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.bill_reminders where kind = 'payroll' and payroll_month = month_start) then
    raise exception 'Este mês já está fechado.' using errcode = 'P0001';
  end if;

  perform set_config('gelobb.payroll_rpc', 'on', true);
  for item in select * from jsonb_array_elements(p_items) loop
    if coalesce((item ->> 'amount')::numeric, 0) <= 0
       or coalesce(btrim(item ->> 'title'), '') = ''
       or coalesce(item ->> 'contract_id', '') = ''
       or coalesce(item ->> 'part', '') not in ('full', 'advance', 'balance')
       or item ->> 'due_date' is null then
      raise exception 'Item inválido na folha.' using errcode = 'P0001';
    end if;
    month_total := month_total + (item ->> 'amount')::numeric(12, 2);
    return query
    insert into public.bill_reminders (title, amount, due_date, kind, payroll_contract_id, payroll_month, payroll_part)
    values (
      left(btrim(item ->> 'title'), 120),
      (item ->> 'amount')::numeric(12, 2),
      (item ->> 'due_date')::date,
      'payroll',
      item ->> 'contract_id',
      month_start,
      item ->> 'part'
    )
    returning *;
  end loop;
  perform set_config('gelobb.payroll_rpc', 'off', true);

  insert into public.audit_log (actor_id, actor_email, area, entity_type, entity_id, action, field, before, after, label, meta)
  values (auth.uid(), actor_mail, 'people', 'payroll', to_char(month_start, 'YYYY-MM'), 'update', 'status',
          to_jsonb('aberta'::text), to_jsonb('fechada'::text), 'Folha ' || to_char(month_start, 'MM/YYYY'),
          jsonb_build_object('month', to_char(month_start, 'YYYY-MM'), 'total', month_total, 'items', jsonb_array_length(p_items)));
end;
$$;

create or replace function public.reopen_payroll_month(p_month date)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  month_start date := date_trunc('month', p_month)::date;
  removed integer;
  month_total numeric;
  actor_mail text := coalesce((select profile.email from public.user_profiles as profile where profile.user_id = auth.uid()), '');
begin
  if not (public.has_dashboard_access('people') and public.has_dashboard_access('finance')) then
    raise exception 'Sem permissão para reabrir a folha.' using errcode = '42501';
  end if;
  if exists (select 1 from public.bill_reminders
             where kind = 'payroll' and payroll_month = month_start and paid_at is not null) then
    raise exception 'Há contas da folha já pagas. Desfaça os pagamentos antes de reabrir o mês.' using errcode = 'P0001';
  end if;
  select coalesce(sum(bill.amount), 0) into month_total
  from public.bill_reminders as bill where bill.kind = 'payroll' and bill.payroll_month = month_start;
  perform set_config('gelobb.payroll_rpc', 'on', true);
  delete from public.bill_reminders where kind = 'payroll' and payroll_month = month_start;
  get diagnostics removed = row_count;
  perform set_config('gelobb.payroll_rpc', 'off', true);

  if removed > 0 then
    insert into public.audit_log (actor_id, actor_email, area, entity_type, entity_id, action, field, before, after, label, meta)
    values (auth.uid(), actor_mail, 'people', 'payroll', to_char(month_start, 'YYYY-MM'), 'update', 'status',
            to_jsonb('fechada'::text), to_jsonb('aberta'::text), 'Folha ' || to_char(month_start, 'MM/YYYY'),
            jsonb_build_object('month', to_char(month_start, 'YYYY-MM'), 'total', month_total, 'items', removed));
  end if;
  return removed;
end;
$$;

revoke all on function public.close_payroll_month(date, jsonb) from public, anon;
revoke all on function public.reopen_payroll_month(date) from public, anon;
grant execute on function public.close_payroll_month(date, jsonb) to authenticated;
grant execute on function public.reopen_payroll_month(date) to authenticated;
