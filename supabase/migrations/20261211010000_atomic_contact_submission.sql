-- Prepared for reviewed deployment; never run automatically against production.
begin;

alter table public.contact_rate_limits
  add column token_hash text check (token_hash ~ '^[a-f0-9]{64}$'),
  add column submission_hash text check (submission_hash ~ '^[a-f0-9]{64}$');

create unique index contact_rate_limits_token_idx on public.contact_rate_limits(token_hash);
create unique index contact_rate_limits_submission_idx on public.contact_rate_limits(submission_hash);

create function public.submit_contact_message(
  p_visitor_hash text,
  p_previous_visitor_hash text,
  p_submission_hash text,
  p_previous_submission_hash text,
  p_token_hash text,
  p_name text,
  p_email text,
  p_message text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  checked_at timestamptz;
begin
  if p_visitor_hash is null or p_visitor_hash !~ '^[a-f0-9]{64}$'
    or p_previous_visitor_hash is null or p_previous_visitor_hash !~ '^[a-f0-9]{64}$'
    or p_submission_hash is null or p_submission_hash !~ '^[a-f0-9]{64}$'
    or p_previous_submission_hash is null or p_previous_submission_hash !~ '^[a-f0-9]{64}$'
    or p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$'
    or p_name is null or char_length(btrim(p_name)) not between 1 and 100
    or p_message is null or char_length(btrim(p_message)) not between 1 and 2000
    or char_length(p_email) > 320 then
    raise exception using errcode = '22023', message = 'Invalid contact submission';
  end if;

  -- One cross-visitor lock serializes BOTH quota decisions and writes.
  perform pg_catalog.pg_advisory_xact_lock(1129270868, 1);
  checked_at := pg_catalog.clock_timestamp();
  delete from public.contact_rate_limits where created_at < checked_at - interval '24 hours';

  if exists (
    select 1 from public.contact_rate_limits
    where submission_hash in (p_submission_hash, p_previous_submission_hash)
  ) then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;
  if exists (select 1 from public.contact_rate_limits where token_hash = p_token_hash) then
    return jsonb_build_object('ok', false, 'reason', 'verification_reused');
  end if;

  if (select count(*) from public.contact_rate_limits
      where created_at >= checked_at - interval '1 hour') >= 40
    or (select count(*) from public.contact_rate_limits
      where visitor_hash in (p_visitor_hash, p_previous_visitor_hash)
        and created_at >= checked_at - interval '10 minutes') >= 3 then
    return jsonb_build_object('ok', false, 'reason', 'rate_limited');
  end if;

  insert into public.contact_rate_limits(visitor_hash, token_hash, submission_hash, created_at)
    values(p_visitor_hash, p_token_hash, p_submission_hash, checked_at);
  insert into public.messages(name, email, message)
    values(btrim(p_name), nullif(btrim(p_email), ''), btrim(p_message));
  return jsonb_build_object('ok', true, 'duplicate', false);
end;
$$;

revoke all on function public.submit_contact_message(text, text, text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.submit_contact_message(text, text, text, text, text, text, text, text)
  to service_role;

-- Prevent older count-then-insert code and direct clients from bypassing the RPC.
revoke insert on public.messages from public, anon, authenticated, service_role;
revoke all on public.contact_rate_limits from public, anon, authenticated, service_role;

commit;
