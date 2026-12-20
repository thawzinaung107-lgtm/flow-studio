drop policy "Users read own video inputs" on public.video_inputs;
create policy "Users read own video inputs" on public.video_inputs for select to authenticated using ((select auth.uid()) = user_id);
