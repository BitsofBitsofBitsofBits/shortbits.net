-- Separate rollout approval required. Depends on the verified owner allowlist.
begin;

create function public.youtube_presence_owner_authorize()
returns void language plpgsql stable security definer
set search_path = pg_catalog as $$
begin
  if not public.is_site_editor() or not exists (
    select 1 from site_editor_private.editors
    where user_id = auth.uid() and enabled and access_level = 'owner'
  ) then
    raise exception using errcode = '42501', message = 'Authorized site owner required';
  end if;
end;
$$;
revoke all on function public.youtube_presence_owner_authorize()
  from public, anon, authenticated, service_role;

create function public.list_youtube_presence_devices_admin()
returns table(id uuid, name text, created_at timestamptz, last_seen_at timestamptz)
language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  perform public.youtube_presence_owner_authorize();
  return query select d.id, d.name, d.created_at, d.last_seen_at
    from public.youtube_presence_devices d order by d.created_at desc, d.id;
end;
$$;

create function public.create_youtube_presence_device_admin(p_name text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform public.youtube_presence_owner_authorize();
  if p_name is null or char_length(btrim(p_name)) not between 1 and 80
    or p_name ~ '[[:cntrl:]]' then
    raise exception using errcode = '22023', message = 'Device name must contain 1 to 80 characters without control characters';
  end if;
  return public.create_youtube_presence_device(btrim(p_name));
end;
$$;

create function public.revoke_youtube_presence_device_admin(p_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare owned_presence boolean; removed_id uuid;
begin
  perform public.youtube_presence_owner_authorize();
  if p_id is null then
    raise exception using errcode = '22023', message = 'Device identity required';
  end if;
  -- Serialize with reports so a concurrent report cannot resurrect revoked presence.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('public.media_sessions.youtube'));
  select exists(select 1 from public.youtube_presence where device_id = p_id) into owned_presence;
  delete from public.youtube_presence_devices where id = p_id returning id into removed_id;
  if removed_id is not null and (owned_presence or not exists(select 1 from public.youtube_presence_devices)) then
    delete from public.media_sessions where provider = 'youtube';
  end if;
  return jsonb_build_object('id', p_id, 'revoked', true, 'already_revoked', removed_id is null);
end;
$$;

revoke all on function public.list_youtube_presence_devices_admin(),
  public.create_youtube_presence_device_admin(text), public.revoke_youtube_presence_device_admin(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.list_youtube_presence_devices_admin(),
  public.create_youtube_presence_device_admin(text), public.revoke_youtube_presence_device_admin(uuid)
  to authenticated;

commit;
