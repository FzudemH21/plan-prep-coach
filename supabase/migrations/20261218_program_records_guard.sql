-- Safety net for training programs (2026-12-18)
--
-- On 2026-12-14 a program was saved without its sections: the browser's storage was full, the
-- wizard opened the program without them, and its auto-save stored that. The app now keeps the
-- open program in memory and checks before saving — this guard sits in the database, so it holds
-- whatever app version, coach or device saves:
--
-- 1. A save that would take sections away from exercises that still use them is refused
--    (exercises point to a section that the program had and no longer has). Deleting a section on
--    purpose deletes its exercises too, so this never happens in a real edit.
-- 2. A save that empties a main part of a program (exercises, sections, periodization values,
--    training days, mesocycles …) or drops more than half of its exercises is let through, but the
--    program as it was is kept as a version first (reason 'safety', shown in Version history).
--
-- Additive: one function, one trigger. The app works the same without it.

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

drop trigger if exists program_records_guard on public.program_records;
create trigger program_records_guard
  before update on public.program_records
  for each row
  execute function public.guard_program_record();
