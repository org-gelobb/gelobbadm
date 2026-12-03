-- Torna a conta Google da dona do painel administradora, com acesso a todas as áreas.
-- Execute depois de 20261202120000_google_only_hardening.sql. Pode ser executado mais de uma vez.
-- O usuário precisa existir em Authentication > Users (veja o SETUP.md, seção 4).

do $$
declare
  owner_email constant text := 'amandadiasdesouza106@gmail.com';
  owner_id uuid;
begin
  select id into owner_id
  from auth.users
  where lower(email) = lower(owner_email)
  limit 1;

  if owner_id is null then
    raise notice 'O usuário % ainda não existe. Crie em Authentication > Users (Auto Confirm User) e execute este script de novo.', owner_email;
    return;
  end if;

  -- Cria o perfil caso o usuário tenha sido criado antes do gatilho existir.
  insert into public.user_profiles (user_id, email, username)
  values (owner_id, lower(owner_email), 'gelobbadmmaster')
  on conflict (user_id) do nothing;

  update public.user_profiles
  set is_admin = true,
      permissions = '{"finance":true,"invoice":true,"people":true,"suppliers":true}'::jsonb,
      updated_at = now()
  where user_id = owner_id;

  raise notice 'Perfil % agora é administrador.', owner_email;
end;
$$;
