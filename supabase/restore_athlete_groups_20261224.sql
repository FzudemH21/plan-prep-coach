-- Puts back the athletes' groups lost in December 2026, from the backup of 2026-11-08.
-- Only adds groups that are missing now; changes nothing else. Can be run twice.
with old_groups as (
  select d.user_id, g.value as grp, g.ordinality as pos
    from public.athlete_database d,
         jsonb_array_elements(case when jsonb_typeof(d.data->'groups') = 'array' then d.data->'groups' else '[]'::jsonb end) with ordinality g
), missing as (
  select r.coach_user_id, jsonb_agg(o.grp order by o.pos) as grps
    from public.athlete_records r
    join old_groups o on o.user_id = r.coach_user_id
   where r.id = '_shared' and r.deleted_at is null
     and not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(r.data->'groups') = 'array' then r.data->'groups' else '[]'::jsonb end) n
                      where n.value->>'id' = o.grp->>'id')
     -- only groups athletes still point to (a group deleted on purpose is taken out of its athletes)
     and exists (select 1 from public.athlete_records a
                  where a.coach_user_id = r.coach_user_id and a.id <> '_shared' and a.deleted_at is null
                    and a.data->'athlete'->'groupIds' ? (o.grp->>'id'))
   group by 1
)
update public.athlete_records r
   set data = jsonb_set(r.data, '{groups}', (case when jsonb_typeof(r.data->'groups') = 'array' then r.data->'groups' else '[]'::jsonb end) || m.grps),
       updated_at = now()
  from missing m
 where r.coach_user_id = m.coach_user_id and r.id = '_shared';

select 'group' as what, g.value->>'name' as name,
       (select count(*) from public.athlete_records a
         where a.coach_user_id = r.coach_user_id and a.id <> '_shared' and a.deleted_at is null
           and a.data->'athlete'->'groupIds' ? (g.value->>'id'))::text || ' athlete(s)' as info
  from public.athlete_records r, jsonb_array_elements(r.data->'groups') g
 where r.id = '_shared' and r.deleted_at is null
union all
select 'list: ' || c.store, k.key,
       case jsonb_typeof(k.value) when 'array' then jsonb_array_length(k.value)::text
            when 'object' then (select count(*)::text from jsonb_object_keys(k.value)) else 'ok' end
       || ' entries, ' || (select count(*) from public.coach_records x where x.coach_user_id = c.coach_user_id and x.store = c.store and left(x.id, 1) <> '_' and x.deleted_at is null) || ' rows stored'
  from public.coach_records c, jsonb_each(c.data) k
 where left(c.id, 1) = '_' and c.deleted_at is null and jsonb_typeof(c.data) = 'object' and k.key <> 'lastUpdated'
 order by 1, 2;
