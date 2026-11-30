-- Dashboard speed (Shulim, 2026-11-30): the payment-method chart called method_group once per gift in the period
-- (about 3,000 for 30 days, each with two lookups), which was most of dashboard_stats' time: ~1.1 s of ~1.5 s on the
-- live data. It now adds up each method name once, then looks each name up once (~20 ms). Same result: the same
-- groups, totals and counts, and the same label for each group (the name most gifts in it use; on a tie, the first
-- in order), as before. Only the "methods" part changes; no data changes.
do $$
declare v_def text; v_new text;
begin
  v_def := pg_get_functiondef('public.dashboard_stats(date, date)'::regprocedure);
  v_new := replace(v_def,
$s$                from (select mode() within group (order by m.name) as name, sum(m.raised) as total, count(*) as n
                      from (select public.method_group(v_org, r.payment_method) as name, r.raised from ranged r) m
                      group by lower(m.name) having sum(m.raised) > 0 order by 2 desc) x),$s$,
$s$                from (select (array_agg(g.name order by g.n desc, g.name))[1] as name, sum(g.raised) as total, sum(g.n)::bigint as n
                      from (select public.method_group(v_org, p.payment_method) as name, sum(p.raised) as raised, sum(p.n) as n
                            from (select r.payment_method, sum(r.raised) as raised, count(*) as n from ranged r group by r.payment_method) p
                            group by 1) g
                      group by lower(g.name) having sum(g.raised) > 0 order by 2 desc) x),$s$);
  if v_new = v_def then raise exception 'dashboard_stats: methods section not found'; end if;
  execute v_new;
end $$;
