-- Run as the database owner ONLY after explicit purge activation approval.
-- Enable pg_cron through Supabase's supported Extensions UI first.
do $$
begin
  if current_user <> 'postgres' then raise exception 'Purge setup requires the postgres owner'; end if;
  if not exists (select 1 from pg_extension where extname='pg_cron') then
    raise exception 'Enable pg_cron before activating recycle-bin expiry cleanup';
  end if;
end;
$$;
select cron.schedule('blog-recycle-bin-purge','* * * * *',
  'select public.purge_blog_recycle_bin();');
