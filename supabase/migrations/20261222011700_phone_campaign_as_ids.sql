-- Campaign numbers by phone and AppSheet ids (Moshe Henig, 2026-12-27): "identify the campaign without the AS even if
-- that's part of its ID". Campaigns imported from AppSheet are stored as AS-<number> (AS-1005); callers can only key in
-- digits. A number keyed in is the campaign with exactly that id when there is one; otherwise the campaign stored as
-- AS-<number>. A deleted campaign is never matched (a deleted test campaign 1005 falls through to AS-1005).
--
-- Additive only: one new function, and donor_line_begin_quick (20261222011600) also resolves a keyed-in number the same
-- way. Nothing else changes.

-- The campaign id a caller's digits mean. Exact id first, then AS-<digits> (any letter case); never a deleted campaign.
-- p_any_status false (the donation line): active campaigns only. True (the balance line): any status, as phone_lookup
-- has always answered archived and closed campaigns. Null when nothing matches.
create or replace function public.phone_campaign_id(p_org uuid, p_digits text, p_any_status boolean default false) returns text
language sql stable security definer set search_path = '' as $$
  select c.id from public.campaigns c
  where c.org_id = p_org and c.deleted_at is null and (p_any_status or c.status = 'active')
    and trim(coalesce(p_digits, '')) ~ '^\d{1,10}$'
    and (c.id = trim(p_digits) or upper(c.id) = 'AS-' || trim(p_digits))
  order by (c.id = trim(p_digits)) desc
  limit 1
$$;

-- The quick phone gift, as in 20261222011600, with the campaign resolved from a keyed-in number (so a gift is always
-- recorded on the stored id, AS-1005, and never on a deleted campaign).
create or replace function public.donor_line_begin_quick(p_org uuid, p_call text, p_campaign text, p_amount numeric, p_method text, p_program text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.donor_line_settings; c public.donor_line_calls; v jsonb; v_phone text; d public.donors; v_custom jsonb := '{}'::jsonb; f jsonb;
        v_campaign text := case when trim(coalesce(p_campaign, '')) ~ '^\d{1,10}$' then public.phone_campaign_id(p_org, p_campaign) else p_campaign end;
begin
  if coalesce(p_method, '') not in ('card', 'daf') then raise exception 'Choose how to pay'; end if;
  if v_campaign is null then raise exception 'That campaign isn''t taking donations'; end if;
  select * into s from public.donor_line_settings where org_id = p_org;
  if s.org_id is null or not s.enabled then raise exception 'The phone line isn''t taking donations'; end if;
  select * into c from public.donor_line_calls where call_sid = p_call and org_id = p_org;
  if c.call_sid is null then raise exception 'Call not found'; end if;
  if coalesce(p_amount, 0) > s.max_amount then raise exception 'By phone, the largest gift is $%', s.max_amount; end if;

  -- The caller's number (last ten digits), and the donor on file with it, if any.
  v_phone := right(regexp_replace(coalesce(c.caller, ''), '\D', '', 'g'), 10);
  if length(v_phone) <> 10 then v_phone := null; end if;
  if v_phone is not null then
    select * into d from public.donors x
    where x.org_id = p_org and x.deleted_at is null and right(regexp_replace(coalesce(x.phone, ''), '\D', '', 'g'), 10) = v_phone
    order by x.created_at limit 1;
  end if;

  for f in select * from jsonb_array_elements(coalesce(public.public_give_page(p_org, v_campaign) #> '{page,custom_fields}', '[]'::jsonb)) loop
    if coalesce((f ->> 'required')::boolean, false) and nullif(f ->> 'name', '') is not null then
      v_custom := v_custom || jsonb_build_object(f ->> 'name', 'Not asked (phone)');
    end if;
  end loop;

  v := public.begin_public_payment(p_org, v_campaign, p_amount, false,
         jsonb_build_object('first_name', 'Phone', 'last_name', 'donor', 'phone', coalesce(v_phone, '0000000000')),
         v_custom, 'phone ' || coalesce(c.caller, p_call), null, p_method, case when p_method = 'daf' then p_program end);

  update public.gateway_transactions set
    requested_email = 'Phone donation line',
    donor_id = d.id,
    card_name = coalesce(d.display_name, 'Phone donor'),
    email = nullif(trim(d.email), ''),
    donor_info = case when d.id is null and v_phone is not null then jsonb_build_object('phone', v_phone, 'country', 'USA') end
  where org_id = p_org and id = (v ->> 'id')::uuid;
  return v || jsonb_build_object('donor_known', d.id is not null, 'campaign', v_campaign);
end $$;

revoke execute on function public.phone_campaign_id(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.phone_campaign_id(uuid, text, boolean) to service_role;
