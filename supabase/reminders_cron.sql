-- Reliable reminders via Supabase pg_cron + pg_net (minute-accurate, free tier).
-- Run this in Supabase Dashboard -> SQL Editor AFTER deploying send-reminders
-- and setting the NTFY_TOPIC secret.
--
-- Replace <YOUR_PUBLISHABLE_OR_ANON_KEY> with your publishable/anon key.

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
      'Content-Type', 'application/json',
      'Authorization', 'Bearer sb_publishable_l0FYckb0nq9kn6QNs5Jh6g_EFDj91Gz'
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
      'Content-Type', 'application/json',
      'Authorization', 'Bearer sb_publishable_l0FYckb0nq9kn6QNs5Jh6g_EFDj91Gz'
    ),
    body := '{"mode":"weekly"}'::jsonb
  );
  $$
);

-- Verify scheduled jobs:
select jobid, jobname, schedule, active from cron.job;
