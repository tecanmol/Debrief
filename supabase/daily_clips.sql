-- Daily video clips table for the standalone Reel app (Cloudflare R2 storage).
-- Run this in Supabase Dashboard -> SQL Editor.

create table if not exists public.daily_clips (
  id uuid primary key default gen_random_uuid(),
  clip_date date not null default current_date,
  storage_provider text not null default 'r2' check (storage_provider in ('r2', 'b2', 'telegram', 'supabase')),
  storage_key text not null unique,
  mime_type text not null default 'video/mp4',
  size_bytes bigint,
  duration_sec numeric(6,2),
  caption text,
  created_at timestamptz not null default now()
);

create index if not exists daily_clips_date_idx
  on public.daily_clips (clip_date asc, created_at asc);

alter table public.daily_clips enable row level security;

create policy "anon full access" on public.daily_clips
  for all to anon using (true) with check (true);


supabase secrets set B2_KEY_ID=0053dbc7c4964090000000001
supabase secrets set B2_APP_KEY=K005s4jtBv9qygh1OU2wpXEb3GRqI4M
supabase secrets set B2_BUCKET=debrief-clip
supabase secrets set B2_ENDPOINT=s3.us-east-005.backblazeb2.com
supabase functions deploy reel-r2 --no-verify-jwt