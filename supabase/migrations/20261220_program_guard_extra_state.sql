-- Safety net for training programs, part 2 (2026-12-20)
--
-- On 2026-12-20 a page that had a program open without having loaded it saved the program's extra
-- wizard state empty: the methods on the days (Microcycle step 1), the exercise selection (Phase 2
-- step 5) and the microcycle table. The exercises, sections and periodization values stayed — the
-- guard from 20261218_program_records_guard.sql watches those, but not this part. The app now
-- keeps the stored extra state when a page hasn't loaded the program; this adds the same safety net
-- in the database: when a save empties one of these, the program as it was is kept as a version
-- first (reason 'safety', shown in Version history). Nothing is refused.
--
-- Replaces the guard function only (same trigger). Safe to run more than once.

create or replace function public.guard_program_record()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  part text;
  old_part jsonb;
  new_part jsonb;
  emptied text[] := '{}';
  old_exercises int;
  new_exercises int;
  lost_sections int;
begin
  -- Deleting / undeleting only: nothing to check
  if new.data is not distinct from old.data then
    return new;
  end if;

  -- 1. Exercises whose section was there before and is gone now
  select count(*) into lost_sections
  from jsonb_array_elements(
         case when jsonb_typeof(new.data->'exerciseDistribution') = 'array' then new.data->'exerciseDistribution' else '[]'::jsonb end
       ) e
  where coalesce(e->>'sectionId', '') <> ''
    and exists (
      select 1 from jsonb_array_elements(
        case when jsonb_typeof(old.data->'sessionSections') = 'array' then old.data->'sessionSections' else '[]'::jsonb end
      ) s where s->>'id' = e->>'sectionId')
    and not exists (
      select 1 from jsonb_array_elements(
        case when jsonb_typeof(new.data->'sessionSections') = 'array' then new.data->'sessionSections' else '[]'::jsonb end
      ) s where s->>'id' = e->>'sectionId');

  if lost_sections > 0 then
    raise exception 'program_guard: not saved — % exercises would lose their section (program %)', lost_sections, new.id
      using errcode = 'P0001',
            hint = 'The stored program is unchanged. Reload the page and open the program again.';
  end if;

  -- 2. Main parts emptied, or more than half of the exercises gone
  foreach part in array array[
    'exerciseDistribution', 'sessionSections', 'parameterValues', 'trainingDays', 'mesocycleData',
    'macrocycleData', 'dailyIntensityData', 'methodAllocations', 'supersets', 'daySplitStates'
  ] loop
    old_part := coalesce(old.data->part, 'null'::jsonb);
    new_part := coalesce(new.data->part, 'null'::jsonb);
    if old_part not in ('null'::jsonb, '[]'::jsonb, '{}'::jsonb)
       and new_part in ('null'::jsonb, '[]'::jsonb, '{}'::jsonb) then
      emptied := emptied || part;
    end if;
  end loop;

  -- 3. Extra wizard state emptied: methods on the days, exercise selection, microcycle table
  --    (stored as text inside extraSessionState — '{}' / '[]' / missing counts as empty)
  foreach part in array array['dayMethodAssignments', 'exerciseSelectionData', 'microcyclePlanningState'] loop
    if length(coalesce(old.data->'extraSessionState'->>part, '')) > 2
       and length(coalesce(new.data->'extraSessionState'->>part, '')) <= 2 then
      emptied := emptied || ('extraSessionState.' || part);
    end if;
  end loop;

  old_exercises := jsonb_array_length(case when jsonb_typeof(old.data->'exerciseDistribution') = 'array' then old.data->'exerciseDistribution' else '[]'::jsonb end);
  new_exercises := jsonb_array_length(case when jsonb_typeof(new.data->'exerciseDistribution') = 'array' then new.data->'exerciseDistribution' else '[]'::jsonb end);

  if (cardinality(emptied) > 0 or (old_exercises >= 20 and new_exercises * 2 < old_exercises))
     and not exists (   -- at most one safety copy per program every 10 minutes
       select 1 from public.program_versions v
       where v.coach_user_id = old.coach_user_id and v.program_id = old.id
         and v.reason = 'safety' and v.saved_at > now() - interval '10 minutes') then
    insert into public.program_versions (coach_user_id, program_id, program_name, reason, data)
    values (old.coach_user_id, old.id, old.data->>'name', 'safety', old.data);
  end if;

  return new;
end;
$$;

-- Check: should return guard_watches_extra_state = true
select position('extraSessionState' in pg_get_functiondef('public.guard_program_record'::regproc)) > 0 as guard_watches_extra_state;
