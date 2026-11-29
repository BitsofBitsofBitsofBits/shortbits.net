begin;

-- Content-free identity records survive shredding to reject stale tabs and imports.
create table public.site_blog_deleted_identities (
  id uuid primary key,
  deletion_version uuid not null,
  deleted_at timestamptz not null,
  expires_at timestamptz not null,
  state text not null check (state in ('trashed','restored','shredded')),
  last_request_id uuid not null,
  last_request jsonb not null,
  last_receipt jsonb not null,
  check (expires_at = deleted_at + interval '720 hours')
);
create table public.site_blog_recycle_bin (
  id uuid primary key references public.site_blog_deleted_identities(id),
  title text not null,
  payload jsonb not null
);
alter table public.site_blog_deleted_identities enable row level security;
alter table public.site_blog_recycle_bin enable row level security;
revoke all on public.site_blog_deleted_identities, public.site_blog_recycle_bin from public,anon,authenticated;

create or replace function public.blog_editor_lock()
returns void language plpgsql set search_path = pg_catalog as $$
begin
  lock table public.site_blog_posts in share row exclusive mode;
  lock table public.site_blog_drafts in share row exclusive mode;
  lock table public.site_blog_draft_history in share row exclusive mode;
  lock table public.site_blog_approved_revisions in share row exclusive mode;
  lock table public.site_blog_deleted_identities in share row exclusive mode;
  lock table public.site_blog_recycle_bin in share row exclusive mode;
end;
$$;

create function public.blog_identity_active(p_id uuid)
returns void language plpgsql stable set search_path = pg_catalog as $$
begin
  if exists (select 1 from public.site_blog_deleted_identities where id=p_id and state<>'restored') then
    raise exception using errcode='40001',
      message='Post was deleted. Use the recycle bin to restore an unexpired post as a private draft; shredded or expired posts cannot be restored.';
  end if;
end;
$$;
create function public.blog_identity_insert_guard()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform public.blog_identity_active(new.id);
  return new;
end;
$$;
create trigger blog_post_deleted_identity before insert on public.site_blog_posts
  for each row execute function public.blog_identity_insert_guard();
create trigger blog_draft_deleted_identity before insert on public.site_blog_drafts
  for each row execute function public.blog_identity_insert_guard();

alter function public.blog_draft_retry(uuid,uuid,uuid,jsonb) rename to blog_active_draft_retry;
create function public.blog_draft_retry(p_id uuid,p_expected uuid,p_request_id uuid,p_request jsonb)
returns jsonb language plpgsql set search_path = pg_catalog as $$
begin
  perform public.blog_identity_active(p_id);
  return public.blog_active_draft_retry(p_id,p_expected,p_request_id,p_request);
end;
$$;

create function public.blog_recycle_retry(p_id uuid,p_request_id uuid,p_request jsonb)
returns jsonb language plpgsql set search_path = pg_catalog as $$
declare tomb public.site_blog_deleted_identities%rowtype;
begin
  if p_id is null or p_request_id is null then
    raise exception using errcode='22023',message='Post and request UUID required';
  end if;
  select * into tomb from public.site_blog_deleted_identities where id=p_id;
  if tomb.last_request_id=p_request_id then
    if tomb.last_request is distinct from p_request then
      raise exception using errcode='40001',message='Request UUID payload conflict';
    end if;
    return tomb.last_receipt;
  end if;
  return null;
end;
$$;

create function public.trash_blog_post(p_id uuid,p_expected_version uuid,
  p_expected_public_version timestamptz,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog set timezone = 'UTC' as $$
declare
  request jsonb := jsonb_build_object('op','trash','expected',p_expected_version,'public',p_expected_public_version);
  retry jsonb;
  h public.site_blog_drafts%rowtype;
  p public.site_blog_posts%rowtype;
  a public.site_blog_approved_revisions%rowtype;
  checkpoints jsonb;
  deleted timestamptz;
  deletion uuid := gen_random_uuid();
  result jsonb;
begin
  perform public.blog_editor_authorize();
  perform public.blog_editor_lock();
  retry := public.blog_recycle_retry(p_id,p_request_id,request);
  if retry is not null then return retry; end if;
  perform public.blog_identity_active(p_id);
  select * into h from public.site_blog_drafts where id=p_id;
  select * into p from public.blog_effective_post(p_id);
  if h.id is null and p.id is null then raise exception using errcode='P0002',message='Blog identity not found'; end if;
  if h.version is distinct from p_expected_version or p.updated_at is distinct from p_expected_public_version then
    raise exception using errcode='40001',message='Post or draft changed; refresh before deleting';
  end if;
  select * into a from public.site_blog_approved_revisions where id=p_id;
  select coalesce(jsonb_agg(to_jsonb(history) order by revision),'[]'::jsonb) into checkpoints
    from public.site_blog_draft_history history where draft_id=p_id;
  deleted := clock_timestamp();
  result := jsonb_build_object('id',p_id,'deletion_version',deletion,
    'deleted_at',deleted,'expires_at',deleted+interval '720 hours','request_id',p_request_id,'state','trashed');
  insert into public.site_blog_deleted_identities
    values(p_id,deletion,deleted,deleted+interval '720 hours','trashed',p_request_id,request,result)
    on conflict(id) do update set deletion_version=excluded.deletion_version,
      deleted_at=excluded.deleted_at,expires_at=excluded.expires_at,state='trashed',
      last_request_id=excluded.last_request_id,last_request=excluded.last_request,last_receipt=excluded.last_receipt;
  insert into public.site_blog_recycle_bin(id,title,payload)
    values(p_id,coalesce(h.snapshot->>'title',p.title,'Untitled draft'),
      jsonb_build_object('post',(select to_jsonb(raw) from public.site_blog_posts raw where id=p_id),
        'effective',case when p.id is null then null else public.blog_post_snapshot(p) end,
        'draft',case when h.id is null then null else to_jsonb(h) end,
        'approved',case when a.id is null then null else to_jsonb(a) end,'history',checkpoints));
  -- Capture before cascading deletion; no eligible parent or schedule remains.
  delete from public.site_blog_posts where id=p_id;
  delete from public.site_blog_drafts where id=p_id;
  return result;
end;
$$;
revoke delete on public.site_blog_posts from authenticated;
create or replace function public.delete_blog_draft(p_id uuid,p_expected_version uuid)
returns void language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform public.blog_editor_authorize();
  perform public.trash_blog_post(p_id,p_expected_version,null,gen_random_uuid());
end;
$$;

create function public.list_blog_recycle_bin()
returns jsonb language plpgsql volatile security definer set search_path = pg_catalog set timezone = 'UTC' as $$
begin
  perform public.blog_editor_authorize();
  return (select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'title',b.title,
    'deletion_version',t.deletion_version,'deleted_at',t.deleted_at,'expires_at',t.expires_at)
    order by t.deleted_at desc,b.id),'[]'::jsonb)
    from public.site_blog_recycle_bin b join public.site_blog_deleted_identities t on t.id=b.id
    where t.state='trashed' and t.expires_at>clock_timestamp());
end;
$$;

create function public.restore_recycled_blog_post(p_id uuid,p_deletion_version uuid,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog set timezone = 'UTC' as $$
declare
  request jsonb := jsonb_build_object('op','restore','deletion',p_deletion_version);
  retry jsonb;
  tomb public.site_blog_deleted_identities%rowtype;
  payload jsonb;
  s jsonb;
  checkpoint jsonb;
  next_revision integer;
  new_version uuid := gen_random_uuid();
  result jsonb;
begin
  perform public.blog_editor_authorize();
  perform public.blog_editor_lock();
  retry := public.blog_recycle_retry(p_id,p_request_id,request);
  if retry is not null then return retry; end if;
  select * into tomb from public.site_blog_deleted_identities where id=p_id;
  if tomb.state is distinct from 'trashed' or tomb.expires_at<=clock_timestamp() then
    raise exception using errcode='P0002',message='Post expired or was shredded; it cannot be restored';
  end if;
  if tomb.deletion_version is distinct from p_deletion_version then
    raise exception using errcode='40001',message='Recycle bin entry changed; refresh before restoring';
  end if;
  select b.payload into payload from public.site_blog_recycle_bin b where id=p_id;
  if payload is null then raise exception using errcode='P0002',message='Recycled content is unavailable'; end if;
  s := coalesce(nullif(payload->'draft'->'snapshot','null'::jsonb),payload->'effective')
    || jsonb_build_object('published_at',null);
  next_revision := coalesce((payload->'draft'->>'revision')::integer,0)+1;
  update public.site_blog_deleted_identities set state='restored' where id=p_id;
  insert into public.site_blog_drafts(id,version,revision,snapshot,created_at)
    values(p_id,new_version,next_revision,s,coalesce((payload->'draft'->>'created_at')::timestamptz,clock_timestamp()));
  for checkpoint in select value from jsonb_array_elements(payload->'history') loop
    insert into public.site_blog_draft_history(id,draft_id,revision,snapshot,reason,created_at)
      values((checkpoint->>'id')::uuid,p_id,(checkpoint->>'revision')::integer,
        (checkpoint->'snapshot')||jsonb_build_object('published_at',null),
        checkpoint->>'reason',(checkpoint->>'created_at')::timestamptz);
  end loop;
  -- Keep the effective publication and approved revision as PRIVATE checkpoints.
  for checkpoint in select value from jsonb_array_elements(jsonb_build_array(
    payload->'effective',case when payload->'approved' <> 'null'::jsonb then
      (payload->'approved') - 'id' - 'published' - 'created_at' - 'updated_at' else null end)) loop
    if checkpoint <> 'null'::jsonb then
      next_revision := next_revision+1;
      insert into public.site_blog_draft_history(draft_id,revision,snapshot,reason)
        values(p_id,next_revision,checkpoint||jsonb_build_object('published_at',null),'restore');
    end if;
  end loop;
  update public.site_blog_drafts set revision=next_revision+1 where id=p_id;
  -- Match the existing 100-checkpoint cap, without dropping the latest private head.
  delete from public.site_blog_draft_history where draft_id=p_id and id in
    (select id from public.site_blog_draft_history where draft_id=p_id order by revision desc offset 100);
  delete from public.site_blog_recycle_bin where id=p_id;
  result := jsonb_build_object('id',p_id,'version',new_version,'request_id',p_request_id,'state','restored');
  update public.site_blog_deleted_identities set last_request_id=p_request_id,last_request=request,last_receipt=result where id=p_id;
  return result;
end;
$$;

create function public.shred_recycled_blog_post(p_id uuid,p_deletion_version uuid,
  p_confirm_deletion uuid,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  request jsonb := jsonb_build_object('op','shred','deletion',p_deletion_version,'confirmation',p_confirm_deletion);
  tomb public.site_blog_deleted_identities%rowtype;
  result jsonb;
begin
  perform public.blog_editor_authorize();
  if p_confirm_deletion is null or p_confirm_deletion is distinct from p_deletion_version then
    raise exception using errcode='22023',message='Explicit confirmation of this deletion is required to shred';
  end if;
  perform public.blog_editor_lock();
  result := public.blog_recycle_retry(p_id,p_request_id,request);
  if result is not null then return result; end if;
  select * into tomb from public.site_blog_deleted_identities where id=p_id;
  if tomb.state is distinct from 'trashed' then raise exception using errcode='P0002',message='Recycled post not found'; end if;
  if tomb.deletion_version is distinct from p_deletion_version then
    raise exception using errcode='40001',message='Recycle bin entry changed; refresh before shredding';
  end if;
  delete from public.site_blog_recycle_bin where id=p_id;
  result := jsonb_build_object('id',p_id,'request_id',p_request_id,'state','shredded');
  update public.site_blog_deleted_identities set state='shredded',last_request_id=p_request_id,
    last_request=request,last_receipt=result where id=p_id;
  return result;
end;
$$;

-- Schedule separately with database pg_cron; application users cannot call purge.
create function public.purge_blog_recycle_bin()
returns integer language plpgsql security definer set search_path = pg_catalog as $$
declare count_purged integer; cutoff timestamptz;
begin
  perform public.blog_editor_lock();
  cutoff := clock_timestamp();
  delete from public.site_blog_recycle_bin b using public.site_blog_deleted_identities t
    where t.id=b.id and t.state='trashed' and t.expires_at<=cutoff;
  get diagnostics count_purged=row_count;
  update public.site_blog_deleted_identities set state='shredded',
    last_request=jsonb_build_object('op','expire'),last_receipt=jsonb_build_object('id',id,'state','shredded')
    where state='trashed' and expires_at<=cutoff;
  return count_purged;
end;
$$;

-- Portable imports must not revive deleted identities or overwrite a draft-only
-- restore with an old published/scheduled copy. Full database DR is separate.
alter function public.restore_site_content(jsonb) rename to blog_restore_active_site_content;
create function public.restore_site_content(p_backup jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  table_name text;
  key_name text;
  row_data jsonb;
  keys text[];
  columns text[];
  original jsonb;
  protected jsonb;
  filtered jsonb;
  backup jsonb := p_backup;
  skipped integer := 0;
  original_rows integer := 0;
  result jsonb;
begin
  perform public.blog_editor_authorize();
  if p_backup is null or jsonb_typeof(p_backup->'tables') is distinct from 'object'
    or octet_length(p_backup::text)>10485760 then raise exception 'Invalid content backup format or version.'; end if;
  perform public.blog_editor_lock();
  foreach table_name in array public.content_backup_tables() loop
    if jsonb_typeof(p_backup->'tables'->table_name) is distinct from 'array' then
      raise exception 'Invalid rows for %.',table_name;
    end if;
    original_rows := original_rows+jsonb_array_length(p_backup->'tables'->table_name);
    if original_rows>10000 then raise exception 'Backup exceeds 10000 rows.'; end if;
  end loop;
  foreach table_name in array array['site_blog_posts','site_blog_drafts','site_blog_draft_history','site_blog_approved_revisions'] loop
    original := p_backup->'tables'->table_name;
    if jsonb_typeof(original) is distinct from 'array' then raise exception 'Invalid rows for %.',table_name; end if;
    key_name := case when table_name='site_blog_draft_history' then 'draft_id' else 'id' end;
    select array_agg(a.attname::text order by a.attname) into columns from pg_catalog.pg_attribute a
      where a.attrelid=format('public.%I',table_name)::regclass and a.attnum>0 and not a.attisdropped;
    for row_data in select value from jsonb_array_elements(original) loop
      if jsonb_typeof(row_data)<>'object' then raise exception 'Invalid row for %.',table_name; end if;
      select array_agg(key order by key) into keys from jsonb_object_keys(row_data) key;
      if keys is distinct from columns then raise exception 'Backup schema does not match %.',table_name; end if;
    end loop;
    skipped := skipped+(select count(*) from jsonb_array_elements(original) r
      where exists(select 1 from public.site_blog_deleted_identities t where t.id=(r->>key_name)::uuid));
    select coalesce(jsonb_agg(r),'[]'::jsonb) into filtered from jsonb_array_elements(original) r
      where not exists(select 1 from public.site_blog_deleted_identities t where t.id=(r->>key_name)::uuid);
    execute format('select coalesce(jsonb_agg(to_jsonb(r)),''[]''::jsonb) from public.%I r
      join public.site_blog_deleted_identities t on t.id=r.%I where t.state=''restored''',table_name,key_name) into protected;
    backup := jsonb_set(backup,array['tables',table_name],filtered||protected);
  end loop;
  result := public.blog_restore_active_site_content(backup);
  return result||jsonb_build_object('protected_blog_rows',skipped);
end;
$$;

revoke all on function public.blog_identity_active(uuid),public.blog_identity_insert_guard(),
  public.blog_active_draft_retry(uuid,uuid,uuid,jsonb),public.blog_draft_retry(uuid,uuid,uuid,jsonb),
  public.blog_recycle_retry(uuid,uuid,jsonb),public.purge_blog_recycle_bin(),
  public.blog_restore_active_site_content(jsonb) from public,anon,authenticated;
revoke all on function public.trash_blog_post(uuid,uuid,timestamptz,uuid),
  public.list_blog_recycle_bin(),public.restore_recycled_blog_post(uuid,uuid,uuid),
  public.shred_recycled_blog_post(uuid,uuid,uuid,uuid),public.restore_site_content(jsonb) from public,anon,authenticated;
grant execute on function public.trash_blog_post(uuid,uuid,timestamptz,uuid),
  public.list_blog_recycle_bin(),public.restore_recycled_blog_post(uuid,uuid,uuid),
  public.shred_recycled_blog_post(uuid,uuid,uuid,uuid),public.restore_site_content(jsonb) to authenticated;
commit;
