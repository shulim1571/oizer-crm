-- Moshe's site review, item 1 (Shulim, 2026-11-29): "This month" was $61,925.03 on the Dashboard and $63,975.03 on
-- Reports → Sources, with the same fees. Reports reads source_lines, which was written before the one raised rule
-- (20261222004900) and still counted every completed gift at its full amount: checks not delivered yet, and Batch
-- deposits before they're funded. It now uses the same rule as the Dashboard, Transactions and campaign balances:
--   counted = status 'completed', and not a check that hasn't been delivered yet
--   raised  = a Payment's amount, a Batch deposit's funded part
-- Same columns as before, in the same order (amount is still the gift's amount; net is now raised less fees), plus
-- raised at the end. Nothing in the donations table changes.
create or replace view public.source_lines with (security_invoker = true) as
select d.id, d.org_id, d.created_at, d.campaign_id, d.donor_id,
       case when d.anonymous then 'Anonymous' else coalesce(dn.display_name, d.name) end as donor_name,
       d.amount, coalesce(d.fee, 0) as fee,
       case when d.type = 'Payment' then d.amount else coalesce(d.funded, 0) end - coalesce(d.fee, 0) as net,
       d.payment_method, d.source,
       case when public.machine_for_source(d.source) is not null then 'Donary — Machine ' || public.machine_for_source(d.source)
            when pm.category = 'DAF' then 'DAF — ' || d.payment_method
            when pm.category = 'Voucher' then 'Manual — ' || d.payment_method
            when d.source = 'Imported' then 'Imported'
            when d.source is null or d.source = 'Manual' then 'Manual — ' || coalesce(d.payment_method, 'Other')
            else coalesce(s.name, d.source) end as source_tag,
       case when public.machine_for_source(d.source) is not null then 'Donary Machines'
            when pm.category = 'DAF' then 'DAF'
            when d.source = 'Imported' then 'Imported'
            when d.source is null or d.source = 'Manual' or pm.category = 'Voucher' then 'Manual'
            when lower(coalesce(s.name, d.source)) like '%phone%' then 'Phone'
            when lower(coalesce(s.name, d.source)) like '%link%' or lower(coalesce(s.name, d.source)) like '%online%' then 'Online'
            else 'Other' end as source_category,
       case when d.type = 'Payment' then d.amount else coalesce(d.funded, 0) end as raised
from public.donations d
left join public.donors dn on dn.org_id = d.org_id and dn.id = d.donor_id
left join public.sources s on s.org_id = d.org_id and s.id = d.source
left join public.payment_methods pm on pm.org_id = d.org_id and lower(pm.name) = lower(d.payment_method)
where d.deleted_at is null and d.status = 'completed'
  and not coalesce(d.delivered = false and d.payment_method ilike '%check%', false);
