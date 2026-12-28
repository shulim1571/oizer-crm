-- Twilio <Pay> fee on phone card gifts (Shulim, 2026-12-27): "Add a $0.15 fee for each Twilio <pay> transaction."
-- A credit or debit card gift taken through Twilio <Pay> on the donation phone line (charged by Stripe) gets the
-- organization's Twilio Pay fee added to its processing fee, on top of the usual card fee, so its net shows what's
-- really left. Per organization (Settings > Messaging > Donor Phone Line), $0.15 unless changed. Not added to charity
-- card gifts (Sola, no <Pay>), to web gifts, or to gifts already recorded.
--
-- Additive only: one new column (with its default) and three new functions. No existing row's fee changes.

alter table public.donor_line_settings add column if not exists pay_fee numeric(6,2) not null default 0.15 check (pay_fee >= 0 and pay_fee <= 5);

-- The phone line's card result: recorded exactly like any gift (record_gateway_result), then, the first time it's
-- approved, the Twilio Pay fee is added to the gift's fee (its net follows). A card-processor gift's fee is never
-- worked out again afterwards, so the added fee stays.
create or replace function public.donor_line_record_card(p_org uuid, p_id uuid, p_result jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g public.gateway_transactions; v jsonb; v_fee numeric;
begin
  select * into g from public.gateway_transactions where org_id = p_org and id = p_id;
  if g.id is null or g.method <> 'card' or g.kind <> 'sale' or g.requested_email is distinct from 'Phone donation line' then
    raise exception 'Not a phone card gift';
  end if;
  v := public.record_gateway_result(p_org, p_id, p_result);
  if v ->> 'status' = 'approved' and g.status = 'pending' and v ->> 'donation_id' is not null then
    select s.pay_fee into v_fee from public.donor_line_settings s where s.org_id = p_org;
    if coalesce(v_fee, 0) > 0 then
      update public.donations set fee = coalesce(fee, 0) + v_fee,
        notes = concat_ws(' · ', nullif(notes, ''), 'Includes the ' || public.money_text(v_fee) || ' Twilio Pay fee')
      where org_id = p_org and id = v ->> 'donation_id';
    end if;
  end if;
  return v;
end $$;

-- The Twilio Pay fee for Settings (admins), and its change (Super Admin).
create or replace function public.donor_line_pay_fee() returns numeric
language sql stable security definer set search_path = '' as $$
  select case when public.is_admin() then coalesce((select s.pay_fee from public.donor_line_settings s where s.org_id = public.current_org_id()), 0.15) end
$$;

create or replace function public.save_donor_line_pay_fee(p_fee numeric) returns void
language plpgsql security definer set search_path = '' as $$
declare v_org uuid := public.current_org_id();
begin
  perform public.require_super_admin('the phone line');
  if p_fee is null or p_fee < 0 or p_fee > 5 then raise exception 'The Twilio Pay fee is between $0.00 and $5.00'; end if;
  insert into public.donor_line_settings (org_id, pay_fee) values (v_org, round(p_fee, 2))
  on conflict (org_id) do update set pay_fee = excluded.pay_fee, updated_by = public.current_email(), updated_at = now();
end $$;

revoke execute on function public.donor_line_record_card(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.donor_line_record_card(uuid, uuid, jsonb) to service_role;
revoke execute on function public.donor_line_pay_fee() from public, anon;
grant execute on function public.donor_line_pay_fee() to authenticated;
revoke execute on function public.save_donor_line_pay_fee(numeric) from public, anon;
grant execute on function public.save_donor_line_pay_fee(numeric) to authenticated;
