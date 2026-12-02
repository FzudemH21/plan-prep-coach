-- The plan's day intensity at the last sync from the desktop (app/athleteScheduleSync, mergedIntensity).
-- With it, a day intensity changed on the desktop reaches the athlete app, while one changed in a
-- phone app stays. Without the column the app keeps working as before (the app's value wins).
alter table athlete_schedule add column if not exists plan_intensity text;
