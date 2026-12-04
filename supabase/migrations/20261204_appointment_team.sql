-- Appointments delivered by several coaches (2026-12-04) — e.g. an anamnesis in pairs, or help with
-- a performance test. delivered_by_team lists every coach, in order: [{"id": "<user id>", "name": "…"}].
-- delivered_by keeps the first coach and delivered_by_name every name ("Felix & Anna"), so the
-- athlete app and everything else keep working unchanged.
--
-- Only adds a column. Safe to run more than once. Before it has run, the app saves the first coach
-- only (the names of all of them still show).

alter table public.appointments
  add column if not exists delivered_by_team jsonb not null default '[]'::jsonb;

alter table public.appointments drop constraint if exists appointments_team_is_array;
alter table public.appointments
  add constraint appointments_team_is_array check (jsonb_typeof(delivered_by_team) = 'array');

notify pgrst, 'reload schema';

select 'appointment_team' as step,
       count(*) filter (where column_name = 'delivered_by_team') as column_added
from information_schema.columns
where table_schema = 'public' and table_name = 'appointments';
