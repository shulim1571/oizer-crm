-- Moshe's site review, item 9 (Shulim, 2026-11-29): the Dashboard's payment-method chart (and Reports → Sources)
-- counted one method as two when gifts spelled it differently: Matbia and matbia, Pledger and pledger, OJC and ojc.
-- method_group (20261222007400) mapped names on the Imported names list and otherwise kept each gift's spelling.
-- Now, after that list, a name matches the organization's payment methods whatever its case or surrounding spaces
-- (matbia → Matbia), and the chart groups what's left whatever the case, under the spelling most gifts use.
-- "OJC Online" is a different name and stays its own method. Display only: the gifts keep the method name they were
-- recorded with, and fees still go by it; no data changes.

create or replace function public.method_group(p_org uuid, p_method text) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select case when a.not_a_method then 'Not a way of giving' else a.method_name end
       from public.payment_method_aliases a where a.org_id = p_org and lower(a.alias) = lower(trim(p_method))),
    (select pm.name from public.payment_methods pm
      where pm.org_id = p_org and lower(trim(pm.name)) = lower(trim(p_method)) order by pm.name limit 1),
    nullif(trim(p_method), ''), 'Not recorded')
$$;

-- The Dashboard chart: names left after that are grouped whatever their case.
do $$
declare v_def text; v_new text;
begin
  v_def := pg_get_functiondef('public.dashboard_stats(date, date)'::regprocedure);
  v_new := replace(v_def,
$s$                from (select public.method_group(v_org, r.payment_method) as name, sum(r.raised) as total, count(*) as n
                      from ranged r group by 1 having sum(r.raised) > 0 order by 2 desc) x),$s$,
$s$                from (select mode() within group (order by m.name) as name, sum(m.raised) as total, count(*) as n
                      from (select public.method_group(v_org, r.payment_method) as name, r.raised from ranged r) m
                      group by lower(m.name) having sum(m.raised) > 0 order by 2 desc) x),$s$);
  if v_new = v_def then raise exception 'dashboard_stats: methods section not found'; end if;
  execute v_new;
end $$;

-- Reports → Sources: a gift's method matches the list with spaces trimmed, and a manual, DAF or voucher gift's tag
-- uses the method's name from the list when it's there ("Manual — Matbia" for matbia). The page also groups tags
-- whatever their case.
do $$
declare v_def text; v_opts text; r record;
begin
  v_def := pg_get_viewdef('public.source_lines'::regclass);
  -- Each change must find its text, or nothing is changed.
  for r in select * from (values
    (1, $s$(lower(pm.name) = lower(d.payment_method))$s$, $s$(lower(TRIM(BOTH FROM pm.name)) = lower(TRIM(BOTH FROM d.payment_method)))$s$),
    (2, $s$('DAF — '::text || d.payment_method)$s$, $s$('DAF — '::text || COALESCE(pm.name, TRIM(BOTH FROM d.payment_method)))$s$),
    (3, $s$('Manual — '::text || d.payment_method)$s$, $s$('Manual — '::text || COALESCE(pm.name, TRIM(BOTH FROM d.payment_method)))$s$),
    (4, $s$('Manual — '::text || COALESCE(d.payment_method, 'Other'::text))$s$, $s$('Manual — '::text || COALESCE(pm.name, NULLIF(TRIM(BOTH FROM d.payment_method), ''::text), 'Other'::text))$s$)
  ) as x(n, old, new) order by n loop
    if position(r.old in v_def) = 0 then raise exception 'source_lines: change % not found', r.n; end if;
    v_def := replace(v_def, r.old, r.new);
  end loop;
  select coalesce('with (' || array_to_string(reloptions, ', ') || ')', '') into v_opts from pg_class where oid = 'public.source_lines'::regclass;
  execute format('create or replace view public.source_lines %s as %s', v_opts, v_def);
end $$;
