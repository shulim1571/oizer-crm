-- Donor phone line, streamlined (Moshe Henig's request, approved by Shulim, 2026-12-28): campaign, amount, how to pay
-- (card or charity card), and the gift is taken. One time. The caller's number (caller ID) is the donor's phone: an
-- existing donor with that number is the gift's donor; otherwise the gift keeps the number (a donor with just that
-- phone is added when it's approved). After it goes through, a receipt is offered: the caller says their name and
-- email, which go on the gift (and fill the donor's blanks), and the receipt is requested for the office as on the web.
--
-- Additive only: two new server-only functions. Nothing existing changes.

-- A quick phone gift, opened with the campaign page's rules (open campaign, amount, the charity cards it takes, the
-- connection's attempts). begin_public_payment asks a web form for a name and phone, which the phone line doesn't ask
-- for; stand-ins pass that check and are replaced right after, in the same transaction, with what the call really
-- gives: the caller's number, or the donor it belongs to. A required question on the page isn't asked by phone: its
-- answer reads "Not asked (phone)" (never a yes for a checkbox's agreement).
create or replace function public.donor_line_begin_quick(p_org uuid, p_call text, p_campaign text, p_amount numeric, p_method text, p_program text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.donor_line_settings; c public.donor_line_calls; v jsonb; v_phone text; d public.donors; v_custom jsonb := '{}'::jsonb; f jsonb;
begin
  if coalesce(p_method, '') not in ('card', 'daf') then raise exception 'Choose how to pay'; end if;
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

  for f in select * from jsonb_array_elements(coalesce(public.public_give_page(p_org, p_campaign) #> '{page,custom_fields}', '[]'::jsonb)) loop
    if coalesce((f ->> 'required')::boolean, false) and nullif(f ->> 'name', '') is not null then
      v_custom := v_custom || jsonb_build_object(f ->> 'name', 'Not asked (phone)');
    end if;
  end loop;

  v := public.begin_public_payment(p_org, p_campaign, p_amount, false,
         jsonb_build_object('first_name', 'Phone', 'last_name', 'donor', 'phone', coalesce(v_phone, '0000000000')),
         v_custom, 'phone ' || coalesce(c.caller, p_call), null, p_method, case when p_method = 'daf' then p_program end);

  update public.gateway_transactions set
    requested_email = 'Phone donation line',
    donor_id = d.id,
    card_name = coalesce(d.display_name, 'Phone donor'),
    email = nullif(trim(d.email), ''),
    donor_info = case when d.id is null and v_phone is not null then jsonb_build_object('phone', v_phone, 'country', 'USA') end
  where org_id = p_org and id = (v ->> 'id')::uuid;
  return v || jsonb_build_object('donor_known', d.id is not null);
end $$;

-- After the gift: the receipt the caller asked for. The spoken name and email go on the gift; on its donor they only
-- fill what's blank (a donor's details on file are never replaced by what a caller said); a gift with no donor (no
-- caller ID) gets one, found or added by the email. Then the receipt is requested for the office, as on the web page.
create or replace function public.donor_line_receipt(p_org uuid, p_id uuid, p_first text, p_last text, p_email text) returns text
language plpgsql security definer set search_path = '' as $$
declare g public.gateway_transactions; v_email text := public.normalize_address('email', p_email);
        v_first text := left(nullif(trim(p_first), ''), 80); v_last text := left(nullif(trim(p_last), ''), 80); v_donor text;
begin
  select * into g from public.gateway_transactions
  where org_id = p_org and id = p_id and status = 'approved' and requested_email = 'Phone donation line' and created_at > now() - interval '1 day';
  if g.id is null or g.donation_id is null then raise exception 'Gift not found'; end if;
  if v_email is null then raise exception 'Check the email address'; end if;
  if v_first is null or v_last is null then raise exception 'Say the first and last name'; end if;

  update public.donations set name = v_first || ' ' || v_last, email = v_email
  where org_id = p_org and id = g.donation_id
  returning donor_id into v_donor;
  if v_donor is null then
    v_donor := public.find_or_add_donor(p_org, jsonb_build_object('first_name', v_first, 'last_name', v_last, 'email', v_email));
    update public.donations set donor_id = v_donor where org_id = p_org and id = g.donation_id;
  else
    update public.donors set
      first_name = case when coalesce(trim(first_name), '') = '' and coalesce(trim(last_name), '') = '' then v_first else first_name end,
      last_name = case when coalesce(trim(first_name), '') = '' and coalesce(trim(last_name), '') = '' then v_last else last_name end,
      email = coalesce(nullif(trim(email), ''), v_email)
    where org_id = p_org and id = v_donor;
  end if;
  perform public.request_receipt(g.public_token, v_email, null);
  return v_email;
end $$;

do $$
declare f text;
begin
  foreach f in array array['donor_line_begin_quick(uuid, text, text, numeric, text, text)', 'donor_line_receipt(uuid, uuid, text, text, text)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
