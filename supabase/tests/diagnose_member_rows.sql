-- Diagnosis (2026-12-03): which coach_records rows the organization member can see that aren't
-- shared with them ("rows not shared with members visible" in permission_checks.sql).
-- Changes NOTHING. Acts as the same member as the checks (the first non-owner of your organization).

drop table if exists diag_rows;
create temp table diag_rows (owner_is text, store text, id text, deleted boolean, athlete_assigned boolean);
grant all on diag_rows to authenticated;

do $$
declare
  v_coach  uuid;
  v_org    uuid;
  v_member uuid;
begin
  select coach_user_id into v_coach from public.athlete_records group by coach_user_id order by count(*) desc limit 1;
  select org_id into v_org from public.organization_members where user_id = v_coach;
  select user_id into v_member from public.organization_members where org_id = v_org and role <> 'owner' order by created_at limit 1;
  if v_member is null then raise notice 'no member'; return; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into diag_rows
  select case when r.coach_user_id = v_coach then 'data owner' else 'someone else' end,
         r.store, r.id, r.deleted_at is not null,
         exists (select 1 from public.athlete_records a
                  where a.coach_user_id = v_coach
                    and a.id in (substr(r.id, 3), substr(r.id, 4))
                    and coalesce(a.data->'athlete'->'coachIds', '[]'::jsonb) ? v_member::text)
    from public.coach_records r
   where r.coach_user_id <> v_member
     and (r.coach_user_id <> v_coach
          or r.store in ('calendar_events', 'athlete_documents', 'athlete_views', 'billing'));
  reset role;
end $$;

select owner_is, store, id, deleted, athlete_assigned from diag_rows order by athlete_assigned, store, id;
