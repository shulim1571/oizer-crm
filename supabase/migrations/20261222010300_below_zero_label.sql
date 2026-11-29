-- Moshe's site review, item 4 (Shulim, 2026-11-29): the Dashboard's books check said "Campaigns below zero (76)" while
-- Campaigns → Active said "Below zero (34)". Both are right: the check counts every campaign, archived and closed
-- included, and the Active list counts active ones. The check now says so. Only the label changes: the same campaigns
-- are counted, and the Task Sheet item takes the new wording on the next check. No data changes.
do $$
declare v_def text; v_new text;
begin
  v_def := pg_get_functiondef('public.integrity_checks(uuid)'::regprocedure);
  v_new := replace(v_def, $s$'Campaigns below zero'$s$, $s$'Campaigns below zero, of every status (active, archived and closed)'$s$);
  if v_new = v_def then raise exception 'integrity_checks: below-zero label not found'; end if;
  execute v_new;
end $$;
