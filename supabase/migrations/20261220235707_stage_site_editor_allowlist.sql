-- Approved staging only. No existing policy or application RPC is changed here.
-- Apply separately from enforcement, then seed independently verified identities
-- privately through trusted SQL. Never infer ownership from existing accounts.
begin;

create schema site_editor_private;
revoke all on schema site_editor_private from public, anon, authenticated, service_role;

create table site_editor_private.editors (
  user_id uuid primary key references auth.users(id) on delete restrict,
  access_level text not null check (access_level in ('owner', 'editor')),
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);
alter table site_editor_private.editors enable row level security;
revoke all on site_editor_private.editors from public, anon, authenticated, service_role;

create function public.is_site_editor()
returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  -- The database role is set by the trusted API gateway, not by a JSON claim.
  -- current_user here is the function owner, so it is NOT an identity check.
  select current_setting('role', true) = 'authenticated'
    and exists (
      select 1
      from site_editor_private.editors e
      join auth.users u on u.id = e.user_id
      where e.user_id = auth.uid() and e.enabled
        and u.deleted_at is null
        and (u.banned_until is null or u.banned_until <= now())
    );
$$;
revoke all on function public.is_site_editor() from public, anon, authenticated, service_role;
grant execute on function public.is_site_editor() to anon, authenticated;

commit;
