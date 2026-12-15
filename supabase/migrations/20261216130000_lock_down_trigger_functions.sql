-- Segurança: as funções de gatilho não ficam mais expostas na API.
-- Execute depois de 20261215120000_audit_log.sql. Pode ser executado mais de uma vez.
--
-- O que muda:
--  * Tira de anon e authenticated o EXECUTE das funções SECURITY DEFINER que só rodam como gatilho.
--    Os gatilhos continuam funcionando: o Postgres só confere esse EXECUTE ao criar o gatilho.
--  * Fixa o search_path de audit_log_immutable (aviso "Function Search Path Mutable" do Supabase).
--  * Já aplicada no projeto Gelo BB em 15/12/2026.

revoke execute on function public.handle_new_auth_user() from public, anon, authenticated;
revoke execute on function public.sync_auth_user_email() from public, anon, authenticated;
revoke execute on function public.protect_profile_permissions() from public, anon, authenticated;

-- rls_auto_enable é criada pelo próprio Supabase em projetos novos; pode não existir em outro banco.
do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end $$;

alter function public.audit_log_immutable() set search_path = '';
