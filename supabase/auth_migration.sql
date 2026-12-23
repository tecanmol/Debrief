-- Batch 5c: Supabase Auth migration (RUN ONLY AFTER enabling Email Magic Link
-- and verifying you can sign in and copying your user UUID from Auth -> Users).
-- Replace 'YOUR_USER_UUID' below before running.

alter table public.journal_entries add column if not exists user_id uuid default auth.uid();
alter table public.extractions add column if not exists user_id uuid default auth.uid();
alter table public.entry_images add column if not exists user_id uuid default auth.uid();
alter table public.open_loops add column if not exists user_id uuid default auth.uid();

update public.journal_entries set user_id = 'YOUR_USER_UUID' where user_id is null;
update public.extractions set user_id = 'YOUR_USER_UUID' where user_id is null;
update public.entry_images set user_id = 'YOUR_USER_UUID' where user_id is null;
update public.open_loops set user_id = 'YOUR_USER_UUID' where user_id is null;

-- Drop old anon policies and replace with per-user authenticated policies:
drop policy if exists "anon full access" on public.journal_entries;
drop policy if exists "anon full access" on public.extractions;
drop policy if exists "anon full access" on public.entry_images;
drop policy if exists "anon full access" on public.open_loops;

create policy "owner full access" on public.journal_entries
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "owner full access" on public.extractions
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "owner full access" on public.entry_images
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "owner full access" on public.open_loops
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
