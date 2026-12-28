-- Web payment page, bank account (ACH) by amount (Shulim, 2026-12-28): up to $650 the donor types routing and account
-- numbers and the gift goes to Sola as before; from $651, when the organization has Stripe set up (secret and
-- publishable keys) and takes bank payments, the page offers "Instant bank login" (Stripe Financial Connections,
-- us_bank_account, instant verification) to lower processing fees, with routing and account numbers through Sola still
-- there as the other choice. One time or recurring.
--
-- A Stripe bank gift: the page asks give to start it (the page's rules and the robot check, then a PaymentIntent, or a
-- SetupIntent for a recurring gift that starts later, made with the organization's secret key); Stripe.js runs the
-- bank login with the publishable key and confirms it; give then reads the intent from Stripe (by the id stored here,
-- never one sent by the browser) and records it like any bank gift. A debit in progress is tracked by the hourly job
-- (stripe_ach 'processing', the phone line's Stripe tracking) until it settles or the bank returns it.
--
-- Additive only: two new columns, new functions, and public_give_page gains two keys in its payments block (on the
-- live definition; nothing else in it changes). No existing row is changed.

alter table public.integration_keys add column if not exists stripe_publishable text;
alter table public.gateway_transactions add column if not exists stripe_intent text;

-- From this amount the page offers Stripe's instant bank login (below it, Sola only). One place for the rule.
create or replace function public.stripe_bank_min() returns numeric
language sql immutable set search_path = '' as $$ select 651::numeric $$;

-- The publishable key the page may use, only when the organization has both Stripe keys and takes bank payments.
-- Never the secret key.
create or replace function public.stripe_bank_key(p_org uuid) returns text
language sql stable security definer set search_path = '' as $$
  select k.stripe_publishable from public.integration_keys k join public.payment_settings s on s.org_id = k.org_id
  where k.org_id = p_org and k.stripe_secret is not null and k.stripe_publishable is not null and coalesce(s.ach_enabled, false)
$$;

-- ---------------------------------------------------------------------------
-- Settings > Payments > Stripe (Super Admin): the secret key (encrypted, write-only) and the publishable key
-- ---------------------------------------------------------------------------
create or replace function public.save_stripe_web_keys(p_secret text, p_publishable text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_org uuid := public.current_org_id(); v_secret text := nullif(trim(p_secret), ''); v_pk text := nullif(trim(p_publishable), '');
        v_old text; v_mode text;
begin
  perform public.require_super_admin('Stripe');
  if v_secret is not null and v_secret !~ '^(sk|rk)_(test|live)_[A-Za-z0-9]{10,}$' then
    raise exception 'That isn''t a Stripe secret key: it starts with sk_live_, sk_test_, rk_live_ or rk_test_';
  end if;
  if v_pk is not null and v_pk !~ '^pk_(test|live)_[A-Za-z0-9]{10,}$' then
    raise exception 'That isn''t a Stripe publishable key: it starts with pk_live_ or pk_test_';
  end if;
  select extensions.pgp_sym_decrypt(k.stripe_secret, public.payment_keys_key()) into v_old from public.integration_keys k where k.org_id = v_org;
  v_mode := substring(coalesce(v_secret, v_old, '') from '^(?:sk|rk)_(test|live)_');
  if v_pk is not null and v_mode is not null and v_mode <> substring(v_pk from '^pk_(test|live)_') then
    raise exception 'The publishable key is % mode but the secret key is % mode: use the same Stripe mode for both', substring(v_pk from '^pk_(test|live)_'), v_mode;
  end if;
  insert into public.integration_keys (org_id, stripe_secret, stripe_publishable)
  values (v_org, case when v_secret is not null then extensions.pgp_sym_encrypt(v_secret, public.payment_keys_key()) end, v_pk)
  on conflict (org_id) do update set
    stripe_secret = coalesce(excluded.stripe_secret, integration_keys.stripe_secret),
    stripe_publishable = case when p_publishable is null then integration_keys.stripe_publishable else excluded.stripe_publishable end,
    updated_by = public.current_email(), updated_at = now();
  perform public.write_activity(v_org, 'integration_keys_changed', 'integration_keys', v_org::text, null,
    jsonb_build_object('service', 'stripe', 'secret_changed', v_secret is not null, 'publishable', v_pk));
end $$;

-- What Settings shows (admins): whether the secret key is set and its mode, and the publishable key (not a secret).
create or replace function public.stripe_web_status() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when public.is_admin() then coalesce((
    select jsonb_build_object('secret_set', k.stripe_secret is not null,
             'mode', substring(extensions.pgp_sym_decrypt(k.stripe_secret, public.payment_keys_key()) from '^(?:sk|rk)_(test|live)_'),
             'publishable', k.stripe_publishable, 'bank_min', public.stripe_bank_min())
    from public.integration_keys k where k.org_id = public.current_org_id()), jsonb_build_object('secret_set', false, 'bank_min', public.stripe_bank_min())) end
$$;

-- ---------------------------------------------------------------------------
-- A Stripe bank gift from the page
-- ---------------------------------------------------------------------------
-- Opened with the page's rules, like any page gift (begin_public_payment, method ach), from $651, and only when the
-- organization has Stripe set up for it. The donor agreed to the organization's ACH authorization on the page; that
-- agreement is kept with the gift (the account's type and last four come from Stripe when it's finished).
create or replace function public.begin_public_stripe_bank(p_org uuid, p_campaign text, p_amount numeric, p_cover_fee boolean, p_donor jsonb,
                                                           p_custom jsonb, p_ip text, p_recurring jsonb, p_agreed boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb; v_name text;
begin
  if public.stripe_bank_key(p_org) is null then raise exception 'Instant bank login isn''t available on this page'; end if;
  if coalesce(p_amount, 0) < public.stripe_bank_min() then
    raise exception 'Instant bank login is for gifts of %, or more', public.money_text(public.stripe_bank_min());
  end if;
  if not coalesce(p_agreed, false) then raise exception 'Please agree to the ACH authorization'; end if;
  if nullif(trim(p_donor ->> 'email'), '') is null then raise exception 'Please enter your email for instant bank login'; end if;
  v_name := trim(concat_ws(' ', p_donor ->> 'first_name', p_donor ->> 'last_name'));
  -- begin_public_payment checks a typed account's agreement (type and last four); this one is recorded below.
  v := public.begin_public_payment(p_org, p_campaign, p_amount, p_cover_fee, p_donor, p_custom, p_ip, p_recurring,
                                   'ach', null, jsonb_build_object('account_type', 'Checking', 'last4', '0000', 'name', v_name, 'agreed', true));
  update public.gateway_transactions set
    ach_consent = jsonb_build_object('wording', public.ach_authorization_text(p_org), 'agreed_at', now(), 'ip', p_ip, 'by', 'donor',
                                     'how', 'Agreed on the payment page, then logged in to the bank through Stripe', 'processor', 'Stripe',
                                     'account_type', null, 'last4', null, 'name', left(v_name, 100))
  where org_id = p_org and id = (v ->> 'id')::uuid;
  -- The invoice goes on the Stripe intent, so the office can match it in Stripe.
  return v || jsonb_build_object('invoice', (select g.invoice from public.gateway_transactions g where g.org_id = p_org and g.id = (v ->> 'id')::uuid));
end $$;

-- The Stripe intent made for it (once).
create or replace function public.stripe_bank_intent(p_org uuid, p_id uuid, p_intent text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(p_intent, '') !~ '^(pi|seti)_[A-Za-z0-9]+$' then raise exception 'Not a Stripe intent'; end if;
  update public.gateway_transactions set stripe_intent = p_intent
  where org_id = p_org and id = p_id and method = 'ach' and status = 'pending' and stripe_intent is null;
  if not found then raise exception 'This payment can''t take a Stripe intent'; end if;
end $$;

-- What finishing needs: the stored intent (never one from the browser), marked as sent the first time.
create or replace function public.stripe_bank_claim(p_org uuid, p_id uuid)
returns table (kind text, invoice text, amount numeric, stripe_intent text, recurring boolean, status text)
language plpgsql security definer set search_path = '' as $$
declare g public.gateway_transactions;
begin
  update public.gateway_transactions x set attempted_at = coalesce(x.attempted_at, now())
  where x.org_id = p_org and x.id = p_id and x.method = 'ach' and x.stripe_intent is not null
  returning * into g;
  if g.id is null then raise exception 'Payment not found'; end if;
  return query select g.kind, g.invoice, g.amount, g.stripe_intent, g.recurring_plan is not null, g.status;
end $$;

-- Stripe's answer, recorded like any bank gift (record_gateway_result), then: a debit in progress is tracked by the
-- hourly job until it settles (or is returned); one that already succeeded is settled. The account's type and last
-- four join the donor's agreement.
create or replace function public.record_stripe_bank(p_org uuid, p_id uuid, p_result jsonb, p_state text, p_account_type text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g public.gateway_transactions; v jsonb;
begin
  select * into g from public.gateway_transactions where org_id = p_org and id = p_id;
  if g.id is null or g.method <> 'ach' or g.stripe_intent is null then raise exception 'Not a Stripe bank payment'; end if;
  v := public.record_gateway_result(p_org, p_id, p_result);
  if v ->> 'status' = 'approved' and g.status = 'pending' then
    update public.gateway_transactions set
      stripe_ach = case when g.kind = 'sale' then case when p_state = 'succeeded' then 'done' else 'processing' end end,
      settlement = case when g.kind = 'sale' and p_state = 'succeeded' then 'settled' else settlement end,
      ach_consent = ach_consent || jsonb_build_object(
        'last4', nullif(right(coalesce(p_result ->> 'xMaskedAccountNumber', ''), 4), ''),
        'account_type', case when p_account_type in ('Checking', 'Savings') then p_account_type end,
        'mandate', 'Stripe online mandate on ' || g.stripe_intent)
    where org_id = p_org and id = p_id;
    select to_jsonb(x) - 'response' into v from public.gateway_transactions x where x.org_id = p_org and x.id = p_id;
  end if;
  return v;
end $$;

-- Gifts whose page never came back to finish them (the reply was lost, or the donor closed the page): the hourly job
-- reads each from Stripe and finishes it, or closes it after a day when the bank login was never completed.
create or replace function public.stripe_bank_unfinished(p_limit integer default 50) returns table (org_id uuid, id uuid, stripe_intent text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select g.org_id, g.id, g.stripe_intent, g.created_at from public.gateway_transactions g
  where g.status = 'pending' and g.method = 'ach' and g.stripe_intent is not null
    and g.created_at < now() - interval '10 minutes' and g.created_at > now() - interval '14 days'
  order by g.created_at limit greatest(coalesce(p_limit, 50), 1)
$$;

-- A recurring payment billed to a bank account kept at Stripe is a debit in progress: tracked like the first one.
create or replace function public.stripe_ach_track(p_org uuid, p_id uuid) returns void
language sql security definer set search_path = '' as $$
  update public.gateway_transactions set stripe_ach = 'processing'
  where org_id = p_org and id = p_id and method = 'ach' and kind = 'sale' and status = 'approved' and ref_num like 'pi\_%' and stripe_ach is null
$$;

-- ---------------------------------------------------------------------------
-- The page learns the publishable key and the amount, on the live definition (nothing else in it changes)
-- ---------------------------------------------------------------------------
do $$
declare v_def text; v_new text;
begin
  select pg_get_functiondef(p.oid) into v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'public_give_page';
  v_new := replace(v_def, $s$'turnstile_site_key', v_site));$s$,
    $s$'turnstile_site_key', v_site,
    'stripe_bank', public.stripe_bank_key(p_org),
    'stripe_bank_min', public.stripe_bank_min()));$s$);
  if v_new = v_def then raise exception 'public_give_page: payments block not found'; end if;
  execute v_new;
end $$;

do $$
declare f text;
begin
  foreach f in array array['save_stripe_web_keys(text, text)', 'stripe_web_status()'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array[
    'stripe_bank_key(uuid)', 'begin_public_stripe_bank(uuid, text, numeric, boolean, jsonb, jsonb, text, jsonb, boolean)',
    'stripe_bank_intent(uuid, uuid, text)', 'stripe_bank_claim(uuid, uuid)', 'record_stripe_bank(uuid, uuid, jsonb, text, text)',
    'stripe_bank_unfinished(integer)', 'stripe_ach_track(uuid, uuid)'
  ] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
