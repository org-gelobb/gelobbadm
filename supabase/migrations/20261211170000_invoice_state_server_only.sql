-- Segurança: os dados de Notas Fiscais (área "invoice" de dashboard_states) só são gravados pelo servidor.
-- Execute depois de 20261125195800_secure_dashboard.sql. Pode ser executado mais de uma vez.
--
-- Antes, quem tinha acesso a Notas Fiscais podia chamar save_dashboard_state('invoice', …) direto do
-- navegador e trocar o estado inteiro: recebimentos, lançamentos das notas de entrada e a lista de
-- avisos de contas ligados a cada nota. Como o servidor apaga esses avisos ao desfazer um lançamento,
-- dava para apagar contas a pagar do Financeiro sem ter acesso a ele, ou criar despesas falsas em Compras.
-- O painel nunca grava "invoice" por aqui (o servidor grava com a chave service-role), então a função
-- passa a aceitar só finance, people e suppliers. A leitura continua igual.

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
  return saved_version;
end;
$$;

revoke all on function public.save_dashboard_state(text, jsonb, integer) from public, anon;
grant execute on function public.save_dashboard_state(text, jsonb, integer) to authenticated;
