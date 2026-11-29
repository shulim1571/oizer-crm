-- Moshe's site review, item 10 (Shulim, 2026-11-29): Reports → Sources put a lot under "Other": Cartis ($22.5K this
-- month), "Oizer #3" to "#9", "Scheduler", and raw device keys like DP_12948. For display they now go where they
-- belong:
--   * a source named like a machine ("Oizer #6") that isn't set up in the machines list → "Donary — Machine 6",
--     category Donary Machines (a registered machine already showed this way);
--   * a Donary device key with no name (DP_12948) → "Donary — DP_12948 (not set up as a machine)", Donary Machines;
--     setting it up under Settings → Sources makes it "Donary — Machine n";
--   * Cartis (Elevon's card payments) → "Elevon (Cartis)", category Online;
--   * Scheduler (recurring charges in imported history) → "Recurring (Scheduler)", category Recurring.
-- Display only: the gifts keep their source and method, and nothing else reads these tags. No data changes.
do $$
declare v_def text; v_opts text; r record;
begin
  v_def := pg_get_viewdef('public.source_lines'::regclass);
  for r in select * from (values
    (1, $s$            ELSE COALESCE(s.name, d.source)
        END AS source_tag,$s$,
$s$            WHEN (COALESCE(s.name, d.source) ~ '^[[:alpha:] ]+#\s*\d+\s*$'::text) THEN ('Donary — Machine '::text || substring(COALESCE(s.name, d.source) from '#\s*(\d+)\s*$'))
            WHEN (COALESCE(s.name, d.source) ~* '^dp[\s_-]?\d+$'::text) THEN (('Donary — '::text || upper(COALESCE(s.name, d.source))) || ' (not set up as a machine)'::text)
            WHEN (COALESCE(s.name, d.source) ~* '(cartis|elevon)'::text) THEN 'Elevon (Cartis)'::text
            WHEN (lower(TRIM(BOTH FROM COALESCE(s.name, d.source))) = 'scheduler'::text) THEN 'Recurring (Scheduler)'::text
            ELSE COALESCE(s.name, d.source)
        END AS source_tag,$s$),
    (2, $s$            ELSE 'Other'::text
        END AS source_category,$s$,
$s$            WHEN ((COALESCE(s.name, d.source) ~ '^[[:alpha:] ]+#\s*\d+\s*$'::text) OR (COALESCE(s.name, d.source) ~* '^dp[\s_-]?\d+$'::text)) THEN 'Donary Machines'::text
            WHEN (COALESCE(s.name, d.source) ~* '(cartis|elevon)'::text) THEN 'Online'::text
            WHEN (lower(TRIM(BOTH FROM COALESCE(s.name, d.source))) = 'scheduler'::text) THEN 'Recurring'::text
            ELSE 'Other'::text
        END AS source_category,$s$)
  ) as x(n, old, new) order by n loop
    if position(r.old in v_def) = 0 then raise exception 'source_lines: change % not found', r.n; end if;
    v_def := replace(v_def, r.old, r.new);
  end loop;
  select coalesce('with (' || array_to_string(reloptions, ', ') || ')', '') into v_opts from pg_class where oid = 'public.source_lines'::regclass;
  execute format('create or replace view public.source_lines %s as %s', v_opts, v_def);
end $$;
