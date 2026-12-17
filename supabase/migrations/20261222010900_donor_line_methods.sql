-- Donor phone line: a choice of how to pay (Shulim, 2026-12-17). Credit and debit cards still go through Twilio <Pay>
-- to Stripe. Charity (DAF) cards (OJC, Pledger, Matbia, Donors Fund: those the organization takes) are keyed in by
-- the caller and sent straight to Sola, like on the web payment page, one time or recurring.
--
-- Additive only: one new column and new functions. Nothing existing changes.
--
-- A charity card's number, expiry and CVV come in over separate keypad steps, so they're held between steps
-- encrypted (with the Vault key payment_keys_key), in their own column that the call's answers never include, read
-- once when the gift is sent and cleared then; the row itself goes when the call ends (or after a day).

alter table public.donor_line_calls add column if not exists fund_card bytea;

-- Adds a part (number, expiry or CVV) to the call's charity card.
create or replace function public.donor_line_fund_put(p_call text, p_part jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare v_key text := public.payment_keys_key(); v_card jsonb;
begin
  select coalesce(extensions.pgp_sym_decrypt(c.fund_card, v_key)::jsonb, '{}'::jsonb) into v_card
  from public.donor_line_calls c where c.call_sid = p_call for update;
  if not found then raise exception 'Call not found'; end if;
  update public.donor_line_calls set fund_card = extensions.pgp_sym_encrypt((v_card || coalesce(p_part, '{}'))::text, v_key), updated_at = now()
  where call_sid = p_call;
end $$;

-- The call's charity card, once: it's cleared as it's read.
create or replace function public.donor_line_fund_take(p_call text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_card jsonb;
begin
  select extensions.pgp_sym_decrypt(c.fund_card, public.payment_keys_key())::jsonb into v_card
  from public.donor_line_calls c where c.call_sid = p_call and c.fund_card is not null for update;
  update public.donor_line_calls set fund_card = null where call_sid = p_call;
  return v_card;
end $$;

-- The gift, as donor_line_begin, with the way of paying: a card (Stripe through <Pay>) or a charity card (Sola).
create or replace function public.donor_line_begin_method(p_org uuid, p_call text, p_campaign text, p_amount numeric, p_cover_fee boolean,
                                                          p_donor jsonb, p_custom jsonb, p_recurring jsonb, p_method text, p_program text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.donor_line_settings; c public.donor_line_calls; v jsonb;
begin
  if coalesce(p_method, '') not in ('card', 'daf') then raise exception 'Choose how to pay'; end if;
  select * into s from public.donor_line_settings where org_id = p_org;
  if s.org_id is null or not s.enabled then raise exception 'The phone line isn''t taking donations'; end if;
  select * into c from public.donor_line_calls where call_sid = p_call and org_id = p_org;
  if c.call_sid is null then raise exception 'Call not found'; end if;
  if coalesce(p_amount, 0) > s.max_amount then raise exception 'By phone, the largest gift is $%', s.max_amount; end if;
  v := public.begin_public_payment(p_org, p_campaign, p_amount, p_cover_fee, p_donor, p_custom, 'phone ' || coalesce(c.caller, p_call), p_recurring,
                                   p_method, case when p_method = 'daf' then p_program end);
  update public.gateway_transactions set requested_email = 'Phone donation line'
  where org_id = p_org and id = (v ->> 'id')::uuid;
  return v;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'donor_line_fund_put(text, jsonb)', 'donor_line_fund_take(text)',
    'donor_line_begin_method(uuid, text, text, numeric, boolean, jsonb, jsonb, jsonb, text, text)'
  ] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
