create table if not exists public.user_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null unique,
  username text not null unique,
  is_admin boolean not null default false,
  permissions jsonb not null default '{"finance":false,"invoice":false,"people":false,"suppliers":false}'::jsonb,
  full_name text not null default '',
  birth_date date,
  profile_photo_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.dashboard_states (
  area text primary key check (area in ('finance', 'people', 'suppliers', 'invoice')),
  payload jsonb not null,
  version integer not null default 1 check (version > 0),
  updated_by uuid not null references auth.users (id),
  updated_at timestamptz not null default now()
);

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  requested_username text;
begin
  requested_username := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'username'), ''),
    split_part(new.email, '@', 1)
  );

  insert into public.user_profiles (user_id, email, username)
  values (new.id, lower(new.email), requested_username)
  on conflict (user_id) do update
    set email = excluded.email,
        updated_at = now();

  return new;
end;
$$;

create or replace function public.sync_auth_user_email()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.email is distinct from old.email then
    update public.user_profiles
    set email = lower(new.email), updated_at = now()
    where user_id = new.id;
  end if;
  return new;
end;
$$;

create or replace function public.protect_profile_permissions()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is not null and (
    new.user_id is distinct from old.user_id
    or new.email is distinct from old.email
    or new.username is distinct from old.username
    or new.is_admin is distinct from old.is_admin
    or new.permissions is distinct from old.permissions
    or (
      new.profile_photo_path is distinct from old.profile_photo_path
      and new.profile_photo_path is not null
      and new.profile_photo_path not like 'profile/' || auth.uid()::text || '/%'
    )
  ) then
    raise exception 'Account identity and permissions require an administrator action';
  end if;
  return new;
end;
$$;

drop trigger if exists protect_profile_permissions on public.user_profiles;
create trigger protect_profile_permissions
before update on public.user_profiles
for each row execute function public.protect_profile_permissions();

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_auth_user();

drop trigger if exists on_auth_user_email_updated on auth.users;
create trigger on_auth_user_email_updated
after update of email on auth.users
for each row execute function public.sync_auth_user_email();

create or replace function public.is_dashboard_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((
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
  select coalesce((
    select profile.is_admin
      or coalesce((profile.permissions ->> requested_area)::boolean, false)
    from public.user_profiles as profile
    where profile.user_id = auth.uid()
  ), false);
$$;

alter table public.user_profiles enable row level security;
alter table public.dashboard_states enable row level security;

drop policy if exists "Users read their own profile or admins read all" on public.user_profiles;
create policy "Users read their own profile or admins read all"
on public.user_profiles for select to authenticated
using (user_id = auth.uid() or public.is_dashboard_admin());

drop policy if exists "Users update their own profile" on public.user_profiles;
create policy "Users update their own profile"
on public.user_profiles for update to authenticated
using (user_id = auth.uid())
with check (user_id = auth.uid());

drop policy if exists "Admins update profile permissions" on public.user_profiles;
create policy "Admins update profile permissions"
on public.user_profiles for update to authenticated
using (public.is_dashboard_admin())
with check (public.is_dashboard_admin());

revoke all on public.user_profiles from anon, authenticated;
grant select on public.user_profiles to authenticated;
grant update (full_name, birth_date, profile_photo_path) on public.user_profiles to authenticated;
revoke update (permissions) on public.user_profiles from authenticated;

drop policy if exists "Read data for permitted areas" on public.dashboard_states;
create policy "Read data for permitted areas"
on public.dashboard_states for select to authenticated
using (public.has_dashboard_access(area));

revoke all on public.dashboard_states from anon, authenticated;
grant select on public.dashboard_states to authenticated;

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
  if requested_area not in ('finance', 'people', 'suppliers', 'invoice') then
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
revoke all on function public.is_dashboard_admin() from public, anon;
grant execute on function public.is_dashboard_admin() to authenticated;
revoke all on function public.has_dashboard_access(text) from public, anon;
grant execute on function public.has_dashboard_access(text) to authenticated;

insert into storage.buckets (id, name, public)
values ('dashboard-files', 'dashboard-files', false)
on conflict (id) do update set public = false;

drop policy if exists "Read permitted dashboard files" on storage.objects;
create policy "Read permitted dashboard files"
on storage.objects for select to authenticated
using (
  bucket_id = 'dashboard-files'
  and (
    (split_part(name, '/', 1) = 'profile'
      and (split_part(name, '/', 2) = auth.uid()::text or public.is_dashboard_admin()))
    or (split_part(name, '/', 1) in ('finance', 'people', 'suppliers')
      and public.has_dashboard_access(split_part(name, '/', 1)))
  )
);

drop policy if exists "Upload permitted dashboard files" on storage.objects;
create policy "Upload permitted dashboard files"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'dashboard-files'
  and (
    (split_part(name, '/', 1) = 'profile'
      and (split_part(name, '/', 2) = auth.uid()::text or public.is_dashboard_admin()))
    or (split_part(name, '/', 1) in ('finance', 'people', 'suppliers')
      and public.has_dashboard_access(split_part(name, '/', 1)))
  )
);

drop policy if exists "Update permitted dashboard files" on storage.objects;
create policy "Update permitted dashboard files"
on storage.objects for update to authenticated
using (
  bucket_id = 'dashboard-files'
  and (
    (split_part(name, '/', 1) = 'profile'
      and (split_part(name, '/', 2) = auth.uid()::text or public.is_dashboard_admin()))
    or (split_part(name, '/', 1) in ('finance', 'people', 'suppliers')
      and public.has_dashboard_access(split_part(name, '/', 1)))
  )
)
with check (
  bucket_id = 'dashboard-files'
  and (
    (split_part(name, '/', 1) = 'profile'
      and (split_part(name, '/', 2) = auth.uid()::text or public.is_dashboard_admin()))
    or (split_part(name, '/', 1) in ('finance', 'people', 'suppliers')
      and public.has_dashboard_access(split_part(name, '/', 1)))
  )
);

drop policy if exists "Delete permitted dashboard files" on storage.objects;
create policy "Delete permitted dashboard files"
on storage.objects for delete to authenticated
using (
  bucket_id = 'dashboard-files'
  and (
    (split_part(name, '/', 1) = 'profile'
      and (split_part(name, '/', 2) = auth.uid()::text or public.is_dashboard_admin()))
    or (split_part(name, '/', 1) in ('finance', 'people', 'suppliers')
      and public.has_dashboard_access(split_part(name, '/', 1)))
  )
);
