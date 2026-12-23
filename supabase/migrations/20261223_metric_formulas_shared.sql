-- Chart formulas shared (2026-12-23): the formulas a coach builds for the exercise charts (athlete
-- profile → Performance → Exercise Metrics) are stored in coach_records, store 'metric_formulas',
-- one row "_f:<id>" per formula.
--
-- The data owner reads and writes them with the existing "own records" rules. These rules add the
-- organization's members — like the 1RM setup (exercise_param_tags): every coach sees and changes
-- them. Deleting is a deletion mark (an update), so there is no delete rule. Nothing is changed in
-- existing rows. Safe to run more than once.

drop policy if exists "org_read_metric_formulas" on public.coach_records;
create policy "org_read_metric_formulas" on public.coach_records for select to authenticated
  using (store = 'metric_formulas' and coach_user_id = (select public.my_data_owner()));

drop policy if exists "org_add_metric_formulas" on public.coach_records;
create policy "org_add_metric_formulas" on public.coach_records for insert to authenticated
  with check (store = 'metric_formulas' and coach_user_id = (select public.my_data_owner()));

drop policy if exists "org_change_metric_formulas" on public.coach_records;
create policy "org_change_metric_formulas" on public.coach_records for update to authenticated
  using (store = 'metric_formulas' and coach_user_id = (select public.my_data_owner()))
  with check (store = 'metric_formulas' and coach_user_id = (select public.my_data_owner()));

-- Check: the new rules exist (expect 3)
select count(*) as metric_formula_rules
  from pg_policies
 where schemaname = 'public' and tablename = 'coach_records' and policyname like 'org\_%metric\_formulas';
