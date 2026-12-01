-- Organization branding for every member (2026-12-01).
-- The owner sets the organization's look (business name, logo, colours, address, welcome message)
-- in Coach Profile → Organization. It is stored in the owner's coach profile, which other coaches
-- can't read — so their app showed "Plan Prep Coach" and their PDFs had no logo.
-- This function hands every member of an organization the branding of the organization's data owner
-- plus the organization's name. Read-only: nothing is changed. Safe to run more than once.

create or replace function public.get_org_branding() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
           'orgName', o.name,
           'ownerId', coalesce(o.data_owner, o.created_by),
           'branding', coalesce(
             (select cp.data->'branding' from public.coach_profiles cp
               where cp.user_id = coalesce(o.data_owner, o.created_by)),
             '{}'::jsonb))
    from public.organization_members m
    join public.organizations o on o.id = m.org_id
   where m.user_id = auth.uid()
   limit 1
$$;

revoke execute on function public.get_org_branding() from public, anon;
grant execute on function public.get_org_branding() to authenticated;

-- Check: the function exists (expect 1). In the SQL editor it returns nothing for you — there is no
-- logged-in app user there; the app calls it as the coach.
select count(*) as org_branding_function from pg_proc where proname = 'get_org_branding';
