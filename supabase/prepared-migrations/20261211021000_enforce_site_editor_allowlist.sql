-- SEPARATE APPROVAL REQUIRED. Stage 020000 and privately confirm/seed owners
-- first. An empty, disabled, deleted, or banned seed aborts this entire migration.
begin;

lock table site_editor_private.editors in share row exclusive mode;
do $$
begin
  perform 1 from auth.users u join site_editor_private.editors e on e.user_id=u.id
    order by u.id for share of u;
  if not exists (
    select 1 from site_editor_private.editors e join auth.users u on u.id=e.user_id
    where e.access_level='owner' and e.enabled and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=now())
  ) or exists (
    select 1 from site_editor_private.editors e left join auth.users u on u.id=e.user_id
    where e.enabled and (u.id is null or u.deleted_at is not null or u.banned_until>now())
  ) then
    raise exception 'Editor enforcement requires privately verified, active owner identities and valid enabled editor seeds';
  end if;
end;
$$;

-- A trusted SQL operator must add a replacement owner BEFORE removing the last.
-- Lock existing rows as well: fixed-snapshot transactions must serialize-fail
-- rather than count a concurrently removed/demoted owner from an old snapshot.
create function site_editor_private.lock_editor_changes()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  lock table site_editor_private.editors in share row exclusive mode;
  perform 1 from site_editor_private.editors order by user_id for update;
  return null;
end;
$$;
create function site_editor_private.require_active_owner()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if not exists (
    select 1 from site_editor_private.editors e join auth.users u on u.id=e.user_id
    where e.access_level='owner' and e.enabled and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=now())
  ) then
    raise exception 'Cannot remove or disable the last active allowlisted owner';
  end if;
  return null;
end;
$$;
revoke all on function site_editor_private.lock_editor_changes(),
  site_editor_private.require_active_owner() from public, anon, authenticated, service_role;
create trigger serialize_editor_changes
  before insert or update or delete or truncate on site_editor_private.editors
  for each statement execute function site_editor_private.lock_editor_changes();
create trigger require_active_owner
  after insert or update or delete or truncate on site_editor_private.editors
  for each statement execute function site_editor_private.require_active_owner();

create or replace function public.blog_editor_authorize()
returns void language plpgsql stable set search_path = pg_catalog as $$
begin
  if not public.is_site_editor() then
    raise exception using errcode='42501', message='Authorized site editor required';
  end if;
end;
$$;
revoke all on function public.blog_editor_authorize() from public, anon, authenticated, service_role;

-- Keep every existing publication/eligibility and bucket predicate. Dedicated
-- authenticated policies are administrative; shared public policies are not.
-- Make existing anon-only SELECT policies available to signed-in noneditors too,
-- with exactly the same eligible-only predicates (including approved revisions).
do $$
declare p record; statement text;
begin
  for p in
    select * from pg_catalog.pg_policies
    where (schemaname='public' or (schemaname='storage' and tablename='objects'
      and policyname in ('Authenticated users can upload blog images',
        'Authenticated users can update blog images','Authenticated users can delete blog images')))
      and roles = array['authenticated']::name[]
  loop
    statement := format('alter policy %I on %I.%I',p.policyname,p.schemaname,p.tablename);
    if p.cmd in ('ALL','SELECT','UPDATE','DELETE') then
      statement := statement || format(' using (public.is_site_editor() and (%s))',coalesce(p.qual,'true'));
    end if;
    if p.cmd in ('ALL','INSERT','UPDATE') then
      statement := statement || format(' with check (public.is_site_editor() and (%s))',
        coalesce(p.with_check,p.qual,'true'));
    end if;
    execute statement;
  end loop;
  for p in
    select * from pg_catalog.pg_policies
    where schemaname='public' and roles=array['anon']::name[] and cmd='SELECT'
      and tablename<>'messages'
  loop
    execute format('alter policy %I on %I.%I to anon, authenticated',
      p.policyname,p.schemaname,p.tablename);
  end loop;
end;
$$;

-- messages predates this migration history. Restrictive guards also constrain
-- legacy policies granted to PUBLIC or to multiple roles, without trusting them.
-- Contact insertion remains service-RPC-only; no new write/sequence grant.
alter table public.messages enable row level security;
create policy site_editor_inbox_boundary on public.messages
  as restrictive for all to anon, authenticated
  using (public.is_site_editor()) with check (public.is_site_editor());
create policy site_editor_inbox_read on public.messages
  for select to authenticated using (public.is_site_editor());
create policy site_editor_inbox_delete on public.messages
  for delete to authenticated using (public.is_site_editor());
grant select, delete on public.messages to authenticated;

-- Export was SECURITY INVOKER and had only an authenticated EXECUTE grant.
-- Keep invoker RLS and the existing backup format; reject noneditors explicitly
-- rather than returning a misleading partial/public-only backup.
create or replace function public.export_site_content()
returns jsonb language plpgsql stable security invoker
set search_path = pg_catalog as $$
declare table_name text; rows jsonb; tables jsonb := '{}'::jsonb;
begin
  if not public.is_site_editor() then
    raise exception using errcode='42501', message='Authorized site editor required';
  end if;
  foreach table_name in array public.content_backup_tables() loop
    execute format('select coalesce(jsonb_agg(to_jsonb(t)),''[]''::jsonb) from public.%I t',table_name)
      into rows;
    tables := tables || jsonb_build_object(table_name,rows);
  end loop;
  return jsonb_build_object('format','shortbits-content','version',1,
    'exportedAt',now(),'tables',tables);
end;
$$;
revoke all on function public.export_site_content() from public, anon, authenticated, service_role;
grant execute on function public.export_site_content() to authenticated;

commit;
