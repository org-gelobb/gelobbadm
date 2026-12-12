-- Gestão de pessoas unificada: a Pessoa vira o centro do cadastro (issue #29).
-- Execute depois de 20261211170000_invoice_state_server_only.sql. Pode ser executado mais de uma vez.
--
-- ATENÇÃO: este script ZERA os dados de teste da gestão de pessoas (ele não migra nada):
--   * apaga todos os funcionários do app de vendas (public.sales_employees);
--   * esvazia os contratos, o ponto e os pagamentos da área "people" do painel.
-- As vendas continuam existindo, só ficam sem funcionário (employee_id nulo).
-- Só rode em um banco que ainda não está em produção, ou depois de aceitar perder esses cadastros.
--
-- Ordem de publicação: 1) este script, 2) painel (gelobbadm) e app de vendas (gelobb-vendas) juntos,
-- 3) 20261212130000_sales_employees_drop_name.sql, que remove a coluna "name" antiga.

create table if not exists public.people (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 120),
  -- Só os números: CPF (11) ou CNPJ (14). Único: evita a mesma pessoa cadastrada duas vezes.
  document text not null check (document ~ '^[0-9]{11}$' or document ~ '^[0-9]{14}$'),
  email text not null default '' check (char_length(email) <= 200),
  phone text not null default '' check (char_length(phone) <= 40),
  birth_date date,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists people_document_key on public.people (document);

drop trigger if exists touch_people on public.people;
create trigger touch_people before update on public.people
  for each row execute function public.touch_sales_row();

-- Sem políticas: ninguém acessa pelo navegador. Só o servidor (service_role).
alter table public.people enable row level security;
revoke all on public.people from anon, authenticated;
grant usage on schema public to service_role;
grant select, insert, update, delete on public.people to service_role;

-- Só na primeira execução (quando sales_employees ainda não tem person_id): zera os dados de teste
-- e liga cada acesso do app a uma pessoa. Rodar de novo depois disso não apaga nada.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'sales_employees' and column_name = 'person_id'
  ) then
    delete from public.sales_employees;
    update public.dashboard_states
    set payload = '{"contracts": [], "timesheets": []}'::jsonb, version = version + 1
    where area = 'people';
    alter table public.sales_employees
      add column person_id uuid not null references public.people(id) on delete restrict;
  end if;
end
$$;

-- Cada pessoa tem no máximo um acesso ao app. O nome deixa de ser dado do acesso (vem da pessoa).
create unique index if not exists sales_employees_person_key on public.sales_employees (person_id);
drop index if exists public.sales_employees_name_key;
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'sales_employees' and column_name = 'name'
  ) then
    alter table public.sales_employees alter column name drop not null;
  end if;
end
$$;

-- Login do app: o nome vem da pessoa; pessoa arquivada não entra. Mesmo formato de resposta de antes.
create or replace function public.sales_begin_login(p_employee_id uuid)
returns table (
  result text,
  employee_name text,
  employee_pin_hash text,
  employee_session_version integer,
  attempts_left integer,
  lock_minutes integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  max_attempts constant integer := 5;
  emp public.sales_employees%rowtype;
  person_name text;
  person_archived boolean;
  minutes integer;
begin
  select * into emp
  from public.sales_employees as e
  where e.id = p_employee_id
  for update;

  if found then
    select p.name, p.archived into person_name, person_archived
    from public.people as p
    where p.id = emp.person_id;
  end if;

  if not found or not emp.active or person_archived is distinct from false then
    return query select 'missing'::text, null::text, null::text, null::integer, null::integer, null::integer;
    return;
  end if;

  if emp.locked_until is not null and emp.locked_until > now() then
    return query select 'locked'::text, null::text, null::text, null::integer, 0,
      greatest(1, ceil(extract(epoch from emp.locked_until - now()) / 60))::integer;
    return;
  end if;

  if emp.failed_attempts + 1 >= max_attempts then
    minutes := least(10 * (2 ^ least(emp.lock_strikes, 8))::integer, 1440);
    update public.sales_employees as e
    set failed_attempts = 0,
        locked_until = now() + make_interval(mins => minutes),
        lock_strikes = emp.lock_strikes + 1
    where e.id = emp.id;
  else
    update public.sales_employees as e
    set failed_attempts = emp.failed_attempts + 1,
        locked_until = null
    where e.id = emp.id;
  end if;

  return query select 'ok'::text, person_name, emp.pin_hash, emp.session_version,
    max_attempts - (emp.failed_attempts + 1), minutes;
end;
$$;

revoke all on function public.sales_begin_login(uuid) from public, anon, authenticated;
grant execute on function public.sales_begin_login(uuid) to service_role;
