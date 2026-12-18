-- A discount on a single appointment (2026-12-18) — an appointment no package covers ("Appointments
-- to invoice") can get a discount of its own, in percent or as an amount, without making a package
-- for it. Stored like a package discount: {"type": "percent" | "amount", "value": <number>}
-- (amount in cents). null = no discount.
--
-- Only adds a column. Safe to run more than once. Before it has run, the app works as before; only
-- saving a discount on an appointment asks for this SQL.

alter table public.appointments
  add column if not exists discount jsonb;

alter table public.appointments drop constraint if exists appointments_discount_is_object;
alter table public.appointments
  add constraint appointments_discount_is_object check (discount is null or jsonb_typeof(discount) = 'object');

notify pgrst, 'reload schema';

select 'appointment_discount' as step,
       count(*) filter (where column_name = 'discount') as column_added
from information_schema.columns
where table_schema = 'public' and table_name = 'appointments';
