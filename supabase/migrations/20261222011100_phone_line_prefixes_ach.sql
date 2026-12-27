-- Donor phone line, round 3 (Shulim, 2026-12-27): a four-way payment menu.
--   1 credit or debit card: Twilio <Pay> to Stripe (as before)
--   2 charity card: keyed in and sent to Sola; the program is found from the card's first digits when it can be
--   3 bank account (ACH): Twilio <Pay paymentMethod="ach-debit"> to Stripe, verified by micro-deposits, one-time gifts
--   4 "not sure": only the first four (at most six) digits are keyed in; a charity card's prefix goes to Sola for the
--     rest of the number, anything else to <Pay>
--
-- Additive only: one new table, one new column (gateway_transactions.stripe_ach), new functions and a trigger that
-- gives new organizations the standard prefixes. Nothing existing changes.

-- ---------------------------------------------------------------------------
-- Charity card prefixes, per organization (Settings > Messaging > Donor Phone Line)
-- ---------------------------------------------------------------------------
-- A card number starting with the prefix is that program's card. The longest matching prefix wins. Four to six
-- digits: the phone line's "not sure" option never asks for more than six digits before it knows the card is a
-- charity card (a card's first six digits aren't protected card data).
create table if not exists public.charity_card_prefixes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  prefix text not null check (prefix ~ '^\d{4,6}$'),
  program text not null check (program in ('OJC','Pledger','Matbia','Donors Fund')),
  created_at timestamptz not null default now(),
  created_by text,
  updated_at timestamptz not null default now(),
  updated_by text,
  unique (org_id, prefix)
);
alter table public.charity_card_prefixes enable row level security;
revoke all on public.charity_card_prefixes from anon, authenticated;

-- The standard prefixes (Shulim): Matbia 8628, OJC 6900, Pledger 659997, Donors Fund 659999. Pledger's and Donors
-- Fund's both start with 6599: six digits tell them apart (the phone line asks which when only those four match).
-- A prefix is on the list once, so 6599 isn't a row of its own. Admins add others.
create or replace function public.seed_charity_card_prefixes(p_org uuid) returns void
language sql security definer set search_path = '' as $$
  insert into public.charity_card_prefixes (org_id, prefix, program, created_by, updated_by)
  values (p_org, '8628', 'Matbia', 'Standard prefix', 'Standard prefix'),
         (p_org, '6900', 'OJC', 'Standard prefix', 'Standard prefix'),
         (p_org, '659997', 'Pledger', 'Standard prefix', 'Standard prefix'),
         (p_org, '659999', 'Donors Fund', 'Standard prefix', 'Standard prefix')
  on conflict (org_id, prefix) do nothing
$$;
select public.seed_charity_card_prefixes(o.id) from public.organizations o;

create or replace function public.seed_charity_card_prefixes_new_org() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.seed_charity_card_prefixes(new.id);
  return new;
end $$;
drop trigger if exists seed_charity_card_prefixes on public.organizations;
create trigger seed_charity_card_prefixes after insert on public.organizations
  for each row execute function public.seed_charity_card_prefixes_new_org();

-- The list (admins see it).
create or replace function public.charity_card_prefixes_list()
returns table (id uuid, prefix text, program text, updated_at timestamptz, updated_by text)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  return query select p.id, p.prefix, p.program, p.updated_at, p.updated_by from public.charity_card_prefixes p
    where p.org_id = public.current_org_id() order by p.program, p.prefix;
end $$;

-- Add (p_id null) or change one (Super Admin). Visa, Mastercard, American Express and Discover's own ranges are
-- refused, so a payment card is never sent to Sola as a charity card. (Discover's 65 range is allowed: charity cards
-- such as 6599.. sit in it.)
create or replace function public.save_charity_card_prefix(p_id uuid, p_prefix text, p_program text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_org uuid := public.current_org_id(); v_prefix text := regexp_replace(coalesce(p_prefix, ''), '\s', '', 'g'); v_id uuid;
begin
  if not public.is_super_admin() then raise exception 'Only the Super Admin can change the charity card prefixes'; end if;
  if v_prefix !~ '^\d{4,6}$' then raise exception 'A prefix is the first 4 to 6 digits of the card number'; end if;
  if coalesce(p_program, '') not in ('OJC','Pledger','Matbia','Donors Fund') then raise exception 'Choose OJC, Pledger, Matbia or Donors Fund'; end if;
  if v_prefix ~ '^4' or v_prefix ~ '^5[1-5]' or left(v_prefix, 4)::int between 2221 and 2720 or v_prefix ~ '^3[47]'
     or v_prefix ~ '^6011' or v_prefix ~ '^64[4-9]' then
    raise exception 'That prefix is used by Visa, Mastercard, American Express or Discover cards';
  end if;
  if exists (select 1 from public.charity_card_prefixes p where p.org_id = v_org and p.prefix = v_prefix and p.id is distinct from p_id) then
    raise exception 'That prefix is already on the list';
  end if;
  if p_id is null then
    insert into public.charity_card_prefixes (org_id, prefix, program, created_by, updated_by)
    values (v_org, v_prefix, p_program, public.current_email(), public.current_email()) returning id into v_id;
  else
    update public.charity_card_prefixes set prefix = v_prefix, program = p_program, updated_at = now(), updated_by = public.current_email()
    where org_id = v_org and id = p_id returning id into v_id;
    if v_id is null then raise exception 'Prefix not found'; end if;
  end if;
  return v_id;
end $$;

create or replace function public.delete_charity_card_prefix(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_super_admin() then raise exception 'Only the Super Admin can change the charity card prefixes'; end if;
  delete from public.charity_card_prefixes where org_id = public.current_org_id() and id = p_id;
end $$;

-- The phone line's copy (server only).
create or replace function public.donor_line_prefixes(p_org uuid) returns table (prefix text, program text)
language sql stable security definer set search_path = '' as $$
  select p.prefix, p.program from public.charity_card_prefixes p where p.org_id = p_org order by length(p.prefix) desc, p.prefix
$$;

-- ---------------------------------------------------------------------------
-- Bank accounts (ACH) by phone, through Stripe
-- ---------------------------------------------------------------------------
-- Where a phone ACH gift stands at Stripe: verifying (waiting for the donor to confirm the micro-deposits; nothing
-- taken yet), processing (confirmed, debit sent), done (settled, failed or returned).
alter table public.gateway_transactions add column if not exists stripe_ach text check (stripe_ach in ('verifying','processing','done'));

-- The authorization wording read to the caller (the organization's own, as on the web page).
create or replace function public.donor_line_ach_wording(p_org uuid) returns text
language sql stable security definer set search_path = '' as $$ select public.ach_authorization_text(p_org) $$;

-- A one-time bank gift, opened with the page's rules (the page must take bank payments). The caller heard the
-- wording and pressed 1 to agree; that agreement is kept with the wording, the time and the number called from.
-- The account's last four digits are added once Stripe has the account. An email is needed: Stripe sends the
-- micro-deposit link to it.
create or replace function public.donor_line_begin_ach(p_org uuid, p_call text, p_campaign text, p_amount numeric, p_cover_fee boolean,
                                                       p_donor jsonb, p_custom jsonb, p_account_type text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.donor_line_settings; c public.donor_line_calls; v jsonb; v_name text;
begin
  select * into s from public.donor_line_settings where org_id = p_org;
  if s.org_id is null or not s.enabled then raise exception 'The phone line isn''t taking donations'; end if;
  select * into c from public.donor_line_calls where call_sid = p_call and org_id = p_org;
  if c.call_sid is null then raise exception 'Call not found'; end if;
  if coalesce(p_amount, 0) > s.max_amount then raise exception 'By phone, the largest gift is $%', s.max_amount; end if;
  if coalesce(p_account_type, '') not in ('Checking','Savings') then raise exception 'Choose checking or savings'; end if;
  if nullif(trim(p_donor ->> 'email'), '') is null then raise exception 'A bank payment by phone needs an email address'; end if;
  v_name := trim(concat_ws(' ', p_donor ->> 'first_name', p_donor ->> 'last_name'));
  -- begin_public_payment checks a web form's agreement (with the account's last four); the phone's is recorded below.
  v := public.begin_public_payment(p_org, p_campaign, p_amount, p_cover_fee, p_donor, p_custom, 'phone ' || coalesce(c.caller, p_call), null,
                                   'ach', null, jsonb_build_object('account_type', p_account_type, 'last4', '0000', 'name', v_name, 'agreed', true));
  update public.gateway_transactions set requested_email = 'Phone donation line',
    ach_consent = jsonb_build_object('wording', public.ach_authorization_text(p_org), 'agreed_at', now(), 'by', 'donor by phone',
                                     'how', 'Read to the caller; the caller pressed 1 to agree', 'caller', c.caller, 'ip', null,
                                     'account_type', p_account_type, 'last4', null, 'name', left(v_name, 100), 'processor', 'Stripe')
  where org_id = p_org and id = (v ->> 'id')::uuid;
  return v;
end $$;

-- Stripe has the account and the gift: recorded like any bank gift (record_gateway_result), then, while the donor
-- still has to confirm the micro-deposits, the donation waits as pending (it isn't counted until the money moves).
create or replace function public.donor_line_ach_started(p_org uuid, p_id uuid, p_result jsonb, p_state text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g public.gateway_transactions; v jsonb;
begin
  if coalesce(p_state, '') not in ('verifying', 'processing') then raise exception 'Unknown bank payment state'; end if;
  select * into g from public.gateway_transactions where org_id = p_org and id = p_id;
  if g.id is null or g.method <> 'ach' or g.kind <> 'sale' or g.requested_email is distinct from 'Phone donation line' then
    raise exception 'Not a phone bank payment';
  end if;
  v := public.record_gateway_result(p_org, p_id, p_result);
  if v ->> 'status' = 'approved' then
    update public.gateway_transactions set stripe_ach = p_state,
      ach_consent = ach_consent || jsonb_build_object('last4', nullif(right(coalesce(p_result ->> 'xMaskedAccountNumber', ''), 4), ''))
    where org_id = p_org and id = p_id;
    if p_state = 'verifying' then
      update public.donations set status = 'pending',
        notes = concat_ws(' · ', nullif(notes, ''), 'Waiting for the donor to confirm the bank account (Stripe micro-deposits, link sent by email)')
      where org_id = p_org and id = (v ->> 'donation_id');
    end if;
    select to_jsonb(x) - 'response' into v from public.gateway_transactions x where x.org_id = p_org and x.id = p_id;
  end if;
  return v;
end $$;

-- Phone bank gifts still open at Stripe, for the hourly job to check.
create or replace function public.stripe_ach_due(p_limit integer default 50) returns table (org_id uuid, id uuid, ref_num text, stripe_ach text)
language sql stable security definer set search_path = '' as $$
  select g.org_id, g.id, g.ref_num, g.stripe_ach from public.gateway_transactions g
  where g.stripe_ach in ('verifying', 'processing') and g.status = 'approved' and g.ref_num like 'pi\_%'
  order by g.created_at limit greatest(coalesce(p_limit, 50), 1)
$$;

-- What Stripe now says about a phone bank gift:
--   processing  the donor confirmed the account and the debit is on its way: the donation counts (as a Sola bank
--               debit does when it's sent), and settles later
--   succeeded   the money arrived: settled
--   failed      never confirmed (or the confirmation ran out): the donation is marked failed, nothing was taken;
--               after the debit was sent: returned by the bank, and on the Task Sheet like a Sola return
create or replace function public.record_stripe_ach(p_org uuid, p_id uuid, p_state text, p_reason text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare g public.gateway_transactions; d public.donations; v_today date := (now() at time zone public.org_zone(p_org))::date;
begin
  select * into g from public.gateway_transactions where org_id = p_org and id = p_id for update;
  if g.id is null or g.stripe_ach not in ('verifying', 'processing') then return coalesce(g.stripe_ach, 'none'); end if;
  if p_state = 'verifying' then return g.stripe_ach; end if;
  if p_state not in ('processing', 'succeeded', 'failed') then raise exception 'Unknown bank payment state'; end if;
  select * into d from public.donations where org_id = p_org and id = g.donation_id for update;

  if p_state in ('processing', 'succeeded') then
    if g.stripe_ach = 'verifying' and d.status = 'pending' then
      -- A campaign closed meanwhile can't take it; it lands unattributed for the office to place.
      update public.donations set status = 'completed',
        campaign_id = case when exists (select 1 from public.campaigns c where c.org_id = p_org and c.id = d.campaign_id and c.status = 'closed') then null else campaign_id end,
        notes = concat_ws(' · ', nullif(replace(notes, 'Waiting for the donor to confirm the bank account (Stripe micro-deposits, link sent by email)', ''), ''),
                          'Bank account confirmed (' || to_char(v_today, 'Mon DD, YYYY') || ')')
      where org_id = p_org and id = d.id;
    end if;
    update public.gateway_transactions set stripe_ach = case when p_state = 'succeeded' then 'done' else 'processing' end,
      settlement = case when p_state = 'succeeded' then 'settled' else settlement end
    where org_id = p_org and id = p_id;
    return case when p_state = 'succeeded' then 'done' else 'processing' end;
  end if;

  -- Failed.
  if g.stripe_ach = 'verifying' then
    update public.donations set status = 'failed', reversal_date = v_today, reversal_reason = 'Bank account never confirmed',
           reversal_notes = coalesce(nullif(p_reason, ''), 'The micro-deposits weren''t confirmed') || ' · Stripe ref ' || g.ref_num
    where org_id = p_org and id = d.id and status = 'pending';
    update public.gateway_transactions set stripe_ach = 'done', settlement = null, return_reason = left(coalesce(p_reason, 'Not confirmed'), 200)
    where org_id = p_org and id = p_id;
  else
    update public.gateway_transactions set stripe_ach = 'done', settlement = 'returned', return_reason = left(coalesce(p_reason, 'Returned'), 200)
    where org_id = p_org and id = p_id;
    update public.donations set status = 'returned', reversal_date = v_today, reversal_reason = 'Bank returned the ACH debit',
           reversal_notes = coalesce(nullif(p_reason, ''), 'No reason given') || ' · Stripe ref ' || g.ref_num
    where org_id = p_org and id = d.id and status in ('completed', 'collect')
    returning * into d;
    if found then
      insert into public.task_items (org_id, task_key, task_type, record_id, campaign_id, amount, summary)
      values (p_org, 'ach_returned:' || d.id, 'ach_returned', d.id, d.campaign_id, d.amount,
              coalesce(nullif(d.name, ''), 'A donor') || '''s bank returned ' || public.money_text(d.amount)
                || coalesce(' from ' || g.card_type || ' account ' || right(g.masked_card, 4), '') || ' · ' || coalesce(p_reason, 'no reason given'))
      on conflict (org_id, task_key) do update set summary = excluded.summary, created_at = now(), resolved_at = null;
    end if;
  end if;
  return 'done';
end $$;

do $$
declare f text;
begin
  foreach f in array array['charity_card_prefixes_list()', 'save_charity_card_prefix(uuid, text, text)', 'delete_charity_card_prefix(uuid)'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array[
    'seed_charity_card_prefixes(uuid)', 'donor_line_prefixes(uuid)', 'donor_line_ach_wording(uuid)',
    'donor_line_begin_ach(uuid, text, text, numeric, boolean, jsonb, jsonb, text)', 'donor_line_ach_started(uuid, uuid, jsonb, text)',
    'stripe_ach_due(integer)', 'record_stripe_ach(uuid, uuid, text, text)'
  ] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  revoke execute on function public.seed_charity_card_prefixes_new_org() from public, anon, authenticated;
end $$;
