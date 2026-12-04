-- Appointments (2026-12-04): in-person services in the athlete's calendar — personal training,
-- physiotherapy, anything the price list marks as an appointment. Each appointment has a service
-- (price list item), date, time, duration, place, who delivers it, a status, and optionally the
-- training session of that day it belongs to. Billing counts them against the client's packages.
--
-- Who reaches the rows:
--   the data owner (own rows) and the organization's coaches — owners every athlete, coaches the
--   athletes assigned to them (like athlete documents and billing)
--   the athlete: their own appointments (read only) — the table holds no prices
-- Deleting is a deletion mark (deleted_at), so there is no delete rule. Booked by the coach for now;
-- booked_by is there for booking by athletes later.
--
-- Only adds a table, its rules and triggers. Safe to run more than once.

create table if not exists public.appointments (
  id                uuid primary key default gen_random_uuid(),
  coach_user_id     uuid not null references auth.users (id) on delete cascade,  -- the data owner
  athlete_id        text not null,                                                -- athlete_records.id
  service_id        text,                                                         -- price list item
  service_name      text not null,
  date              date not null,
  start_time        time,
  duration_min      integer check (duration_min is null or duration_min between 1 and 1440),
  place             text,
  delivered_by      uuid references auth.users (id) on delete set null,
  delivered_by_name text,
  session_name      text,                                                         -- the linked session of that day
  status            text not null default 'planned'
                    check (status in ('planned', 'done', 'cancelled', 'cancelled_charged', 'no_show')),
  note              text,
  invoice_number    text,
  invoiced_at       date,
  booked_by         text not null default 'coach' check (booked_by in ('coach', 'athlete')),
  created_by        uuid default auth.uid(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  deleted_at        timestamptz
);

create index if not exists appointments_athlete_date on public.appointments (coach_user_id, athlete_id, date);

alter table public.appointments enable row level security;

drop policy if exists "coach_read_appointments" on public.appointments;
create policy "coach_read_appointments" on public.appointments for select to authenticated
  using (coach_user_id = (select auth.uid())
         or (coach_user_id = (select public.my_data_owner()) and athlete_id in (select public.my_athlete_ids())));

drop policy if exists "coach_add_appointments" on public.appointments;
create policy "coach_add_appointments" on public.appointments for insert to authenticated
  with check (coach_user_id = (select auth.uid())
              or (coach_user_id = (select public.my_data_owner()) and athlete_id in (select public.my_athlete_ids())));

drop policy if exists "coach_change_appointments" on public.appointments;
create policy "coach_change_appointments" on public.appointments for update to authenticated
  using (coach_user_id = (select auth.uid())
         or (coach_user_id = (select public.my_data_owner()) and athlete_id in (select public.my_athlete_ids())))
  with check (coach_user_id = (select auth.uid())
              or (coach_user_id = (select public.my_data_owner()) and athlete_id in (select public.my_athlete_ids())));

drop policy if exists "athlete_reads_own_appointments" on public.appointments;
create policy "athlete_reads_own_appointments" on public.appointments for select to authenticated
  using (deleted_at is null and exists (
    select 1 from public.athlete_connections ac
     where ac.athlete_auth_user_id = (select auth.uid())
       and ac.coach_user_id = appointments.coach_user_id
       and ac.athlete_local_id = appointments.athlete_id));

-- Two-step login rule (see 20261116_mfa_when_enrolled.sql) — also for this new table
drop policy if exists "mfa_when_enrolled" on public.appointments;
create policy "mfa_when_enrolled" on public.appointments as restrictive for all to authenticated
  using ((select public.mfa_ok())) with check ((select public.mfa_ok()));

-- Deletion log (deleting = setting the deletion mark)
drop trigger if exists log_soft_deletion_trg on public.appointments;
create trigger log_soft_deletion_trg after update of deleted_at on public.appointments
  for each row execute function public.log_deletion();

-- Check (expect appointment_rules = 5, appointments_table = 1)
select
  (select count(*) from pg_policies where schemaname = 'public' and tablename = 'appointments') as appointment_rules,
  (select count(*) from pg_tables where schemaname = 'public' and tablename = 'appointments') as appointments_table;
