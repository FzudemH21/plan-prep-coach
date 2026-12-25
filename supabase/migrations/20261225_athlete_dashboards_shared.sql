-- Athlete dashboards shared (2026-12-25): the cards of an athlete's overview (athlete profile →
-- Performance → Overview) are stored in coach_records, store 'athlete_dashboards', one row
-- "_a:<athlete>" per athlete.
--
-- The data owner reads and writes the rows with the existing "own records" rules, so the overview works
-- for them without this file. These rules add the organization's members — exactly like the pinned
-- charts (athlete_views): owners every athlete, coaches the athletes assigned to them. Deleting is a
-- deletion mark (an update), so there is no delete rule. Nothing is changed in existing rows. Safe to
-- run more than once.

drop policy if exists "org_read_athlete_dashboards" on public.coach_records;
create policy "org_read_athlete_dashboards" on public.coach_records for select to authenticated
  using (store = 'athlete_dashboards' and coach_user_id = (select public.my_data_owner())
         and substr(id, 4) in (select public.my_athlete_ids()));

drop policy if exists "org_add_athlete_dashboards" on public.coach_records;
create policy "org_add_athlete_dashboards" on public.coach_records for insert to authenticated
  with check (store = 'athlete_dashboards' and coach_user_id = (select public.my_data_owner())
              and substr(id, 4) in (select public.my_athlete_ids()));

drop policy if exists "org_change_athlete_dashboards" on public.coach_records;
create policy "org_change_athlete_dashboards" on public.coach_records for update to authenticated
  using (store = 'athlete_dashboards' and coach_user_id = (select public.my_data_owner())
         and substr(id, 4) in (select public.my_athlete_ids()))
  with check (store = 'athlete_dashboards' and coach_user_id = (select public.my_data_owner())
              and substr(id, 4) in (select public.my_athlete_ids()));

-- Check: the new rules exist (expect 3)
select count(*) as athlete_dashboard_rules
  from pg_policies
 where schemaname = 'public' and tablename = 'coach_records' and policyname like 'org\_%athlete\_dashboards';
