-- Donor phone line (Shulim, 2026-12-16; payment route changed to Twilio's Stripe Pay Connector the same day): donors
-- give by phone. The caller answers every question the campaign's web payment page asks (by keypad or by speaking),
-- hears it all read back, then enters the card through Twilio <Pay>.
--
-- Card data never reaches FundBase. <Pay> runs on a PCI Mode Twilio account with the organization's Stripe Pay
-- Connector and returns only a Stripe PaymentMethod id (tokenType "payment-method"). The donate-line function then uses
-- the organization's Stripe secret key to charge it (a PaymentIntent), and for a recurring gift to keep it on a Stripe
-- customer for the next payments (or, starting later, only to keep it). Stripe's result ids and the card's brand and
-- last four are recorded by record_gateway_result, exactly like a gift on the web payment page: same tables, same
-- donation, donor, saved card, recurring schedule and receipts. The recurring-charges job bills those saved Stripe
-- cards through Stripe. The gift is marked as made on the phone line.
--
-- Keys are the organization's own: the Stripe secret key and Pay Connector name in integration_keys (with its other
-- keys), and the PCI Twilio account's keys here (a separate account from its messaging one). Secret parts are
-- encrypted with the Vault key payment_keys_key; only the Super Admin changes them; nobody signed in can read them.
-- The line starts off.

alter table public.integration_keys
  add column if not exists stripe_secret bytea,
  add column if not exists stripe_pay_connector text check (stripe_pay_connector ~ '^[A-Za-z0-9_-]{1,64}$');

create table public.donor_line_settings (
  org_id              uuid primary key default public.current_org_id() references public.organizations(id),
  enabled             boolean not null default false,
  phone_number        text check (phone_number ~ '^\+1[2-9]\d{9}$'),            -- the number donors call, +1XXXXXXXXXX
  org_code            text check (org_code ~ '^\d{2,6}$'),                      -- asked for only when organizations share a number
  max_amount          numeric(12,2) not null default 5000 check (max_amount > 0 and max_amount <= 1000000),
  twilio_sid          text check (twilio_sid ~ '^AC[0-9a-fA-F]{32}$'),
  twilio_token        bytea,
  updated_by          text default public.current_email(),
  updated_at          timestamptz not null default now()
);
create unique index donor_line_settings_code on public.donor_line_settings (phone_number, org_code) where phone_number is not null;
alter table public.donor_line_settings enable row level security;
revoke all on public.donor_line_settings from public, anon, authenticated;

-- A call in progress: what the caller has answered so far, kept here rather than in Twilio's URLs. Removed when the
-- call ends (and any left over after a day).
create table public.donor_line_calls (
  call_sid   text primary key check (call_sid ~ '^CA[0-9a-fA-F]{32}$'),
  org_id     uuid references public.organizations(id),
  caller     text,
  state      jsonb not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.donor_line_calls enable row level security;
revoke all on public.donor_line_calls from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Settings (Super Admin saves; admins see what's set, never the secrets)
-- ---------------------------------------------------------------------------
create or replace function public.save_donor_line_settings(
  p_enabled boolean, p_phone text, p_org_code text, p_max_amount numeric, p_twilio_sid text, p_twilio_token text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_org uuid := public.current_org_id();
  v_phone text := nullif(regexp_replace(coalesce(p_phone, ''), '[^\d+]', '', 'g'), '');
  v_token text := nullif(trim(p_twilio_token), '');
  s public.donor_line_settings;
begin
  perform public.require_super_admin('phone line');
  if v_phone is not null and v_phone !~ '^\+' then v_phone := '+1' || right(v_phone, 10); end if;
  if v_phone is not null and v_phone !~ '^\+1[2-9]\d{9}$' then raise exception 'Enter the US phone number donors call, for example +18456134801'; end if;
  if nullif(trim(p_twilio_sid), '') is not null and trim(p_twilio_sid) !~ '^AC[0-9a-fA-F]{32}$' then raise exception 'The Account SID starts with AC and has 34 characters'; end if;
  if v_token is not null and v_token !~ '^[0-9a-fA-F]{32}$' then raise exception 'The Auth Token has 32 letters and numbers'; end if;
  insert into public.donor_line_settings (org_id, enabled, phone_number, org_code, max_amount, twilio_sid, twilio_token)
  values (v_org, coalesce(p_enabled, false), v_phone, nullif(trim(p_org_code), ''), coalesce(p_max_amount, 5000), nullif(trim(p_twilio_sid), ''),
          case when v_token is not null then extensions.pgp_sym_encrypt(v_token, public.payment_keys_key()) end)
  on conflict (org_id) do update set
    enabled = excluded.enabled, phone_number = excluded.phone_number, org_code = excluded.org_code, max_amount = excluded.max_amount,
    twilio_sid = coalesce(excluded.twilio_sid, donor_line_settings.twilio_sid),
    twilio_token = coalesce(excluded.twilio_token, donor_line_settings.twilio_token),
    updated_by = public.current_email(), updated_at = now()
  returning * into s;
  -- The line can only be on with everything it needs.
  if s.enabled and (s.phone_number is null or s.twilio_token is null) then
    raise exception 'To turn the phone line on, enter the phone number and the Twilio Auth Token';
  end if;
  if s.enabled and not exists (select 1 from public.integration_keys k where k.org_id = v_org and k.stripe_secret is not null and k.stripe_pay_connector is not null) then
    raise exception 'To turn the phone line on, first enter the Stripe secret key and the Pay Connector name';
  end if;
  if s.phone_number is not null and s.org_code is null
     and exists (select 1 from public.donor_line_settings o where o.phone_number = s.phone_number and o.org_id <> v_org) then
    raise exception 'Another organization uses this number: give yours an organization code for callers to enter';
  end if;
  perform public.write_activity(v_org, 'integration_keys_changed', 'donor_line_settings', v_org::text, null,
    jsonb_build_object('service', 'donor_line', 'enabled', s.enabled, 'phone_number', s.phone_number, 'twilio_token_changed', v_token is not null));
end $$;

-- The Stripe secret key (sk_ or a restricted rk_ key) and the name of the organization's Stripe Pay Connector in
-- Twilio. An empty key keeps the one on file.
create or replace function public.save_stripe_keys(p_secret text, p_connector text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_org uuid := public.current_org_id(); v_secret text := nullif(trim(p_secret), ''); v_conn text := nullif(trim(p_connector), '');
begin
  perform public.require_super_admin('Stripe');
  if v_secret is not null and v_secret !~ '^(sk|rk)_(test|live)_[A-Za-z0-9]{10,}$' then
    raise exception 'That isn''t a Stripe secret key: it starts with sk_live_, sk_test_, rk_live_ or rk_test_';
  end if;
  if v_conn is not null and v_conn !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'The Pay Connector name is the unique name set in Twilio (letters, numbers, - and _)'; end if;
  insert into public.integration_keys (org_id, stripe_secret, stripe_pay_connector)
  values (v_org, case when v_secret is not null then extensions.pgp_sym_encrypt(v_secret, public.payment_keys_key()) end, v_conn)
  on conflict (org_id) do update set
    stripe_secret = coalesce(excluded.stripe_secret, integration_keys.stripe_secret),
    stripe_pay_connector = coalesce(excluded.stripe_pay_connector, integration_keys.stripe_pay_connector),
    updated_by = public.current_email(), updated_at = now();
  perform public.write_activity(v_org, 'integration_keys_changed', 'integration_keys', v_org::text, null,
    jsonb_build_object('service', 'stripe', 'secret_changed', v_secret is not null, 'connector', v_conn));
end $$;

create or replace function public.donor_line_status() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.is_admin() then
    coalesce((select jsonb_build_object('enabled', s.enabled, 'phone_number', s.phone_number, 'org_code', s.org_code, 'max_amount', s.max_amount,
             'twilio_sid_last4', right(s.twilio_sid, 4), 'twilio_token_set', s.twilio_token is not null, 'updated_by', s.updated_by, 'updated_at', s.updated_at)
      from public.donor_line_settings s where s.org_id = public.current_org_id()), '{}'::jsonb)
    || coalesce((select jsonb_build_object('stripe_key_set', k.stripe_secret is not null,
             'stripe_mode', case when k.stripe_secret is null then null
                                 when extensions.pgp_sym_decrypt(k.stripe_secret, public.payment_keys_key()) ~ '^(sk|rk)_live_' then 'live' else 'test' end,
             'pay_connector', k.stripe_pay_connector)
      from public.integration_keys k where k.org_id = public.current_org_id()), '{}'::jsonb)
  end
$$;

-- ---------------------------------------------------------------------------
-- For the donate-line function only (server key)
-- ---------------------------------------------------------------------------
-- The organizations answering at a number, with the Twilio token to check each request's signature.
create or replace function public.donor_line_orgs(p_to text)
returns table (org_id uuid, org_name text, org_code text, enabled boolean, twilio_token text, pay_connector text, max_amount numeric)
language sql stable security definer set search_path = '' as $$
  select s.org_id, coalesce(nullif(o.legal_name, ''), o.name), s.org_code, s.enabled,
         extensions.pgp_sym_decrypt(s.twilio_token, public.payment_keys_key()), k.stripe_pay_connector, s.max_amount
  from public.donor_line_settings s join public.organizations o on o.id = s.org_id
  left join public.integration_keys k on k.org_id = s.org_id
  where s.phone_number = p_to and s.twilio_token is not null
$$;

-- The Stripe secret key, read only to charge or keep a card (the phone line, and recurring charges of cards it saved).
create or replace function public.org_stripe_key(p_org uuid) returns text
language sql stable security definer set search_path = '' as $$
  select extensions.pgp_sym_decrypt(k.stripe_secret, public.payment_keys_key()) from public.integration_keys k where k.org_id = p_org
$$;

-- The key that stops Stripe charging twice: for a scheduled payment it's the schedule and the payment's number, the
-- same for every retry of that payment (a retry gets a new invoice); otherwise the attempt's own invoice.
create or replace function public.stripe_idempotency_key(p_org uuid, p_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce('recurring-' || g.recurring_id || '-' || g.recurring_seq, g.invoice)
  from public.gateway_transactions g where g.org_id = p_org and g.id = p_id
$$;

-- A phone gift is sent to Stripe once: marked as sent here (it can't be claimed twice), with what the charge needs.
create or replace function public.donor_line_claim(p_org uuid, p_id uuid)
returns table (kind text, invoice text, amount numeric, campaign_label text, recurring boolean, card_name text, email text)
language plpgsql security definer set search_path = '' as $$
declare g public.gateway_transactions;
begin
  update public.gateway_transactions set attempted_at = now()
  where org_id = p_org and id = p_id and status = 'pending' and attempted_at is null and requested_email = 'Phone donation line'
  returning * into g;
  if g.id is null then raise exception 'This payment was already sent'; end if;
  return query select g.kind, g.invoice, g.amount, public.campaign_label(p_org, g.campaign_id), g.recurring_plan is not null, g.card_name, g.email;
end $$;

create or replace function public.donor_line_get(p_call text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('org_id', c.org_id, 'caller', c.caller, 'state', c.state)
  from public.donor_line_calls c where c.call_sid = p_call and c.updated_at > now() - interval '1 day'
$$;

create or replace function public.donor_line_put(p_call text, p_org uuid, p_caller text, p_state jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.donor_line_calls where updated_at < now() - interval '1 day';
  insert into public.donor_line_calls (call_sid, org_id, caller, state) values (p_call, p_org, p_caller, coalesce(p_state, '{}'))
  on conflict (call_sid) do update set
    org_id = coalesce(donor_line_calls.org_id, excluded.org_id), state = excluded.state, updated_at = now()
  -- A call never moves to another organization once it has one.
  where donor_line_calls.org_id is null or donor_line_calls.org_id = excluded.org_id;
end $$;

create or replace function public.donor_line_end(p_call text) returns void
language sql security definer set search_path = '' as $$
  delete from public.donor_line_calls where call_sid = p_call
$$;

-- The gift: the campaign page's own rules (begin_public_payment), card only, then marked as a phone gift and held to
-- the line's largest amount. The caller's number stands in for the web page's connection, for the attempt limits.
create or replace function public.donor_line_begin(p_org uuid, p_call text, p_campaign text, p_amount numeric, p_cover_fee boolean,
                                                   p_donor jsonb, p_custom jsonb, p_recurring jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.donor_line_settings; c public.donor_line_calls; v jsonb;
begin
  select * into s from public.donor_line_settings where org_id = p_org;
  if s.org_id is null or not s.enabled then raise exception 'The phone line isn''t taking donations'; end if;
  select * into c from public.donor_line_calls where call_sid = p_call and org_id = p_org;
  if c.call_sid is null then raise exception 'Call not found'; end if;
  if coalesce(p_amount, 0) > s.max_amount then raise exception 'By phone, the largest gift is $%', s.max_amount; end if;
  v := public.begin_public_payment(p_org, p_campaign, p_amount, p_cover_fee, p_donor, p_custom, 'phone ' || coalesce(c.caller, p_call), p_recurring, 'card');
  update public.gateway_transactions set requested_email = 'Phone donation line'
  where org_id = p_org and id = (v ->> 'id')::uuid;
  return v;
end $$;

-- A card that was never entered (the caller hung up or gave up at <Pay>): the attempt is closed, nothing was charged.
create or replace function public.donor_line_abandon(p_org uuid, p_id uuid, p_reason text) returns void
language sql security definer set search_path = '' as $$
  update public.gateway_transactions set status = 'error', finished_at = now(), error = left(coalesce(p_reason, 'Card not entered'), 200)
  where org_id = p_org and id = p_id and status = 'pending' and attempted_at is null and requested_email = 'Phone donation line'
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'donor_line_orgs(text)', 'org_stripe_key(uuid)', 'stripe_idempotency_key(uuid, uuid)', 'donor_line_claim(uuid, uuid)', 'donor_line_get(text)', 'donor_line_put(text, uuid, text, jsonb)',
    'donor_line_end(text)', 'donor_line_begin(uuid, text, text, numeric, boolean, jsonb, jsonb, jsonb)', 'donor_line_abandon(uuid, uuid, text)'
  ] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  foreach f in array array[
    'save_donor_line_settings(boolean, text, text, numeric, text, text)', 'save_stripe_keys(text, text)', 'donor_line_status()'
  ] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
