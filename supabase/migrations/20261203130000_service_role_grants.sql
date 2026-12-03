-- Libera as tabelas do painel para a chave secreta (service_role), usada só pelo servidor
-- do Vercel em api/admin-users.js para listar, liberar, alterar e excluir usuários.
-- Projetos novos do Supabase não dão essa permissão automaticamente às tabelas criadas por SQL.
-- Pode ser executado mais de uma vez.

grant usage on schema public to service_role;
grant select, insert, update, delete on public.user_profiles to service_role;
grant select, insert, update, delete on public.dashboard_states to service_role;
grant select, insert, update, delete on public.bill_reminders to service_role;
