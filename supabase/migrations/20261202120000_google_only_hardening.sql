-- Endurecimento de segurança: acesso somente por login com Google e limites no armazenamento.
-- Execute depois de 20261125195800_secure_dashboard.sql. Pode ser executado mais de uma vez.

-- Verdadeiro somente quando a sessão atual foi criada pelo login com Google (OAuth).
-- Sessões criadas por senha, link mágico, OTP ou login anônimo não passam nesta verificação.
create or replace function public.is_google_session()
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select coalesce(
    exists (
      select 1
      from jsonb_array_elements(
        case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end
      ) as entry
      where entry ->> 'method' = 'oauth'
    )
    and coalesce((auth.jwt() -> 'app_metadata' -> 'providers') ? 'google', false),
    false
  );
$$;

create or replace function public.is_dashboard_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.is_google_session() and coalesce((
    select profile.is_admin
    from public.user_profiles as profile
    where profile.user_id = auth.uid()
  ), false);
$$;

create or replace function public.has_dashboard_access(requested_area text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.is_google_session() and coalesce((
    select profile.is_admin
      or coalesce((profile.permissions ->> requested_area)::boolean, false)
    from public.user_profiles as profile
    where profile.user_id = auth.uid()
  ), false);
$$;

create or replace function public.can_access_dashboard_file(object_name text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.is_google_session() and (
    (split_part(object_name, '/', 1) = 'profile'
      and (split_part(object_name, '/', 2) = auth.uid()::text or public.is_dashboard_admin()))
    or (split_part(object_name, '/', 1) in ('finance', 'people', 'suppliers')
      and public.has_dashboard_access(split_part(object_name, '/', 1)))
  );
$$;

revoke all on function public.is_google_session() from public, anon;
grant execute on function public.is_google_session() to authenticated;
revoke all on function public.is_dashboard_admin() from public, anon;
grant execute on function public.is_dashboard_admin() to authenticated;
revoke all on function public.has_dashboard_access(text) from public, anon;
grant execute on function public.has_dashboard_access(text) to authenticated;
revoke all on function public.can_access_dashboard_file(text) from public, anon;
grant execute on function public.can_access_dashboard_file(text) to authenticated;

-- Perfis: o próprio usuário só lê/edita o perfil em uma sessão Google.
drop policy if exists "Users read their own profile or admins read all" on public.user_profiles;
create policy "Users read their own profile or admins read all"
on public.user_profiles for select to authenticated
using ((user_id = auth.uid() and public.is_google_session()) or public.is_dashboard_admin());

drop policy if exists "Users update their own profile" on public.user_profiles;
create policy "Users update their own profile"
on public.user_profiles for update to authenticated
using (user_id = auth.uid() and public.is_google_session())
with check (user_id = auth.uid() and public.is_google_session());

-- Arquivos: mesmas regras de antes, agora exigindo sessão Google.
drop policy if exists "Read permitted dashboard files" on storage.objects;
create policy "Read permitted dashboard files"
on storage.objects for select to authenticated
using (bucket_id = 'dashboard-files' and public.can_access_dashboard_file(name));

drop policy if exists "Upload permitted dashboard files" on storage.objects;
create policy "Upload permitted dashboard files"
on storage.objects for insert to authenticated
with check (bucket_id = 'dashboard-files' and public.can_access_dashboard_file(name));

drop policy if exists "Update permitted dashboard files" on storage.objects;
create policy "Update permitted dashboard files"
on storage.objects for update to authenticated
using (bucket_id = 'dashboard-files' and public.can_access_dashboard_file(name))
with check (bucket_id = 'dashboard-files' and public.can_access_dashboard_file(name));

drop policy if exists "Delete permitted dashboard files" on storage.objects;
create policy "Delete permitted dashboard files"
on storage.objects for delete to authenticated
using (bucket_id = 'dashboard-files' and public.can_access_dashboard_file(name));

-- Bucket privado, com limite de 20 MB por arquivo e somente os tipos usados pelo painel
-- (PDF, Word e imagens). SVG e HTML ficam bloqueados.
update storage.buckets
set public = false,
    file_size_limit = 20971520,
    allowed_mime_types = array[
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'image/png',
      'image/jpeg',
      'image/webp',
      'image/gif'
    ]
where id = 'dashboard-files';
