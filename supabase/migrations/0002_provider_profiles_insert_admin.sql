-- Allow admins to create a kitchen (provider profile) for an existing user
-- from the admin console. Without this, clients can only insert their own
-- row (provider_profiles_insert_own requires user_id = auth.uid()).
drop policy if exists provider_profiles_insert_admin on public.provider_profiles;
create policy provider_profiles_insert_admin on public.provider_profiles
  for insert to authenticated
  with check (public.is_admin());
