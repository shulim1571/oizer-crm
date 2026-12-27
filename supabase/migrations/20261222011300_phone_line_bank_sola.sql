-- Donor phone line, option 3 (Shulim, 2026-12-28): a bank account is keyed in by the caller and sent straight to Sola,
-- as the web payment page sends it (check:sale, or check:save for a recurring gift starting later), one time or
-- recurring, with no email and no micro-deposits. Replaces the Stripe <Pay ach-debit> route of 20261222011100, whose
-- functions and the stripe_ach column stay in place, unused by new calls (the hourly check finds nothing to do).
--
-- The routing and account numbers are held between keypad steps the way a charity card is (donor_line_fund_put /
-- donor_line_fund_take: encrypted in donor_line_calls.fund_card, read once, never in the call's answers).
--
-- Additive only: one new server-only function. Nothing existing changes.

-- A bank gift from the phone line, opened with the page's rules (the page must take bank payments). The caller heard
-- the organization's ACH wording and pressed 1 to agree; the agreement is kept with the gift: the wording, the time,
-- the number called from, the account type and its last four digits (never the numbers themselves).
create or replace function public.donor_line_begin_bank(p_org uuid, p_call text, p_campaign text, p_amount numeric, p_cover_fee boolean,
                                                        p_donor jsonb, p_custom jsonb, p_recurring jsonb, p_account_type text, p_last4 text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.donor_line_settings; c public.donor_line_calls; v jsonb; v_name text;
begin
  select * into s from public.donor_line_settings where org_id = p_org;
  if s.org_id is null or not s.enabled then raise exception 'The phone line isn''t taking donations'; end if;
  select * into c from public.donor_line_calls where call_sid = p_call and org_id = p_org;
  if c.call_sid is null then raise exception 'Call not found'; end if;
  if coalesce(p_amount, 0) > s.max_amount then raise exception 'By phone, the largest gift is $%', s.max_amount; end if;
  if coalesce(p_account_type, '') not in ('Checking','Savings') then raise exception 'Choose checking or savings'; end if;
  if coalesce(p_last4, '') !~ '^\d{4}$' then raise exception 'Enter the account number'; end if;
  v_name := trim(concat_ws(' ', p_donor ->> 'first_name', p_donor ->> 'last_name'));
  v := public.begin_public_payment(p_org, p_campaign, p_amount, p_cover_fee, p_donor, p_custom, 'phone ' || coalesce(c.caller, p_call), p_recurring,
                                   'ach', null, jsonb_build_object('account_type', p_account_type, 'last4', p_last4, 'name', v_name, 'agreed', true));
  update public.gateway_transactions set requested_email = 'Phone donation line',
    ach_consent = jsonb_build_object('wording', public.ach_authorization_text(p_org), 'agreed_at', now(), 'by', 'donor by phone',
                                     'how', 'Read to the caller; the caller pressed 1 to agree', 'caller', c.caller, 'ip', null,
                                     'account_type', p_account_type, 'last4', p_last4, 'name', left(v_name, 100), 'processor', 'Sola')
  where org_id = p_org and id = (v ->> 'id')::uuid;
  return v;
end $$;

revoke execute on function public.donor_line_begin_bank(uuid, text, text, numeric, boolean, jsonb, jsonb, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.donor_line_begin_bank(uuid, text, text, numeric, boolean, jsonb, jsonb, jsonb, text, text) to service_role;
