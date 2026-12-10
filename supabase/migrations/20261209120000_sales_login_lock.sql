-- Bloqueio do PIN do app de vendas sem brechas para tentativas simultâneas.
-- Execute depois de 20261203140000_sales_app.sql. Pode ser executado mais de uma vez.
--
-- Antes, o servidor lia o contador de tentativas, conferia o PIN e só depois gravava o
-- contador + 1. Várias tentativas enviadas ao mesmo tempo liam o mesmo contador e o
-- bloqueio nunca chegava. Agora cada tentativa é reservada aqui, com a linha travada,
-- ANTES de conferir o PIN: tentativas simultâneas entram na fila e a 6ª já encontra o bloqueio.
-- Cada bloqueio seguido dobra o tempo de espera (10, 20, 40 min… até 24 h), e o contador de
-- bloqueios zera quando o funcionário acerta o PIN ou quando o administrador troca o PIN.

alter table public.sales_employees
  add column if not exists lock_strikes integer not null default 0;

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
  minutes integer;
begin
  select * into emp
  from public.sales_employees as e
  where e.id = p_employee_id
  for update;

  if not found or not emp.active then
    return query select 'missing'::text, null::text, null::text, null::integer, null::integer, null::integer;
    return;
  end if;

  if emp.locked_until is not null and emp.locked_until > now() then
    return query select 'locked'::text, null::text, null::text, null::integer, 0,
      greatest(1, ceil(extract(epoch from emp.locked_until - now()) / 60))::integer;
    return;
  end if;

  if emp.failed_attempts + 1 >= max_attempts then
    -- Última tentativa da rodada: já deixa bloqueado. Se o PIN estiver certo, o servidor libera.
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

  return query select 'ok'::text, emp.name, emp.pin_hash, emp.session_version,
    max_attempts - (emp.failed_attempts + 1), minutes;
end;
$$;

-- Só o servidor (service_role) chama esta função.
revoke all on function public.sales_begin_login(uuid) from public, anon, authenticated;
grant execute on function public.sales_begin_login(uuid) to service_role;
