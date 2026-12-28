-- Reliable reminders via Supabase pg_cron + pg_net (minute-accurate, free tier).
-- Deploy send-reminders first with:
--   supabase functions deploy send-reminders --no-verify-jwt
-- Then run this in Supabase Dashboard -> SQL Editor.
-- No API key needed here, so rotating keys won't break your cron jobs.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Remove old jobs if re-running this script
select cron.unschedule(jobid)
from cron.job
where jobname in ('debrief-daily-reminder', 'debrief-weekly-reminder');

-- Daily reminder: 15:30 UTC = 9:00 PM IST every day
select cron.schedule(
  'debrief-daily-reminder',
  '30 15 * * *',
  $$
  select net.http_post(
    url := 'https://yuvzhcpxkelwdadohjma.supabase.co/functions/v1/send-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json'
    ),
    body := '{"mode":"daily"}'::jsonb
  );
  $$
);

-- Weekly recap: 14:30 UTC = 8:00 PM IST every Sunday
select cron.schedule(
  'debrief-weekly-reminder',
  '30 14 * * 0',
  $$
  select net.http_post(
    url := 'https://yuvzhcpxkelwdadohjma.supabase.co/functions/v1/send-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json'
    ),
    body := '{"mode":"weekly"}'::jsonb
  );
  $$
);

-- Verify scheduled jobs:
select jobid, jobname, schedule, active from cron.job;
