-- Address suggestions nearby first (Moshe, 2026-12-01): Oizer's suggestions favor Brooklyn, then the rest of New York
-- State, then New Jersey, then anywhere else in the US. This is Oizer's own setting (Settings → Organization →
-- Address suggestions), which its admins can change; no other organization gets one, and it's only added when Oizer
-- has no address suggestions setting yet. Brooklyn's location is its middle (Flatbush), 15 miles around it.
insert into public.settings (org_id, key, value)
select o.id, 'address_region',
       jsonb_build_object('mode', 'prefer', 'states', jsonb_build_array('NY', 'NJ'),
                          'near', jsonb_build_object('name', 'Brooklyn, NY', 'lat', 40.6501, 'lon', -73.9496, 'miles', 15))
from public.organizations o
where o.slug = 'oizer'
on conflict (org_id, key) do nothing;
