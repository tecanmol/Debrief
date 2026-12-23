-- Rollback script for Batch 5c auth migration if needed.
drop policy if exists "owner full access" on public.journal_entries;
drop policy if exists "owner full access" on public.extractions;
drop policy if exists "owner full access" on public.entry_images;
drop policy if exists "owner full access" on public.open_loops;

create policy "anon full access" on public.journal_entries for all to anon using (true) with check (true);
create policy "anon full access" on public.extractions for all to anon using (true) with check (true);
create policy "anon full access" on public.entry_images for all to anon using (true) with check (true);
create policy "anon full access" on public.open_loops for all to anon using (true) with check (true);
