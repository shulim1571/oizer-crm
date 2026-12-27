-- Voucher fees and funding (Shulim, 2026-12-27): a $150 voucher with a $2 fee brings in up to $148. What arrives is
-- cash, after the issuer's fee; the fee is never taken off it again.
--
--   Expected funding  face value minus the voucher's fee ($148), percent fees on the face value.
--   Amount received   the cash that arrived (net). Each funding entry is recorded as the gift's gross (cash + fee)
--                     with the fee beside it, so the campaign's Raised shows $150, Fees $2, and the balance (net)
--                     grows by exactly the $148 that reached the bank, which is what Bank Reconciliation matches.
--   Flat fee          once per voucher, on its first funding entry; later partial fundings carry no fee.
--   Percent fee       in proportion across partial fundings; the entry that completes the voucher carries what's
--                     left of it, so the gross adds up to the face value.
--   Completion        remaining, funded, awaiting, overdue and the overage check compare the cash received with
--                     the expected funding, not the face value.
--
-- Additive only: new functions, and replaced functions and views (same columns; voucher_list gains three at the
-- end). No existing row is changed. Funding entries already recorded keep their numbers; their cash is read as
-- what they credited (net_donation, or amount minus fee).

-- ---------------------------------------------------------------------------
-- The voucher's fee and expected funding, and the cash received
-- ---------------------------------------------------------------------------
-- The fee on the whole voucher: a percent of the face value (rounded up to the cent, like every fee) and/or the flat fee.
create or replace function public.voucher_fee_total(p_face numeric, p_type text, p_percent numeric, p_flat numeric) returns numeric
language sql immutable set search_path = '' as $$
  select (case when p_type in ('percent', 'percent_flat') then public.fee_up(coalesce(p_face, 0) * coalesce(p_percent, 0) / 100) else 0 end)
       + (case when p_type in ('flat', 'percent_flat') then coalesce(p_flat, 0) else 0 end)
$$;

-- What the issuer will send: the face value minus the fee ($148 for $150 with a $2 fee). Never below zero.
create or replace function public.voucher_expected(p_face numeric, p_type text, p_percent numeric, p_flat numeric) returns numeric
language sql immutable set search_path = '' as $$
  select greatest(coalesce(p_face, 0) - public.voucher_fee_total(p_face, p_type, p_percent, p_flat), 0)
$$;

-- The cash that has arrived on a voucher: each counting funding entry's net (its amount minus its fee). A refunded or
-- voided entry reopens that part of the voucher.
create or replace function public.voucher_received(p_org uuid, p_voucher text) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(coalesce(d.net_donation, d.amount - coalesce(d.fee, 0))), 0) from public.donations d
  where d.org_id = p_org and d.voucher_id = p_voucher and d.deleted_at is null and d.status in ('completed','collect')
$$;

-- ---------------------------------------------------------------------------
-- Recording funding: Amount received is cash; the fee goes on top for the gross
-- ---------------------------------------------------------------------------
-- p_fee, when given, is the fee for this entry as the issuer reported it; otherwise the voucher's own fee applies:
-- a flat fee on the first entry only, a percent fee in proportion (the completing entry takes what's left of it).
-- Going over the expected funding is refused but leaves a flag, which is why this returns instead of raising.
create or replace function public.add_voucher_funding(p_voucher text, p_amount numeric, p_date date default null,
                                                      p_bank_reference text default null, p_fee numeric default null)
returns jsonb
language plpgsql security definer set search_path = '' as $function$
declare
  v_org uuid := public.current_org_id();
  v public.vouchers;
  v_expected numeric;
  v_received numeric;
  v_entries integer;
  v_fees_so_far numeric;
  v_pct_total numeric;
  v_flat_total numeric;
  v_fee numeric;
  v_status text;
  v_campaign text;
  v_id text;
begin
  perform public.require_admin();
  select * into v from public.vouchers where org_id = v_org and id = p_voucher and deleted_at is null for update;
  if v.id is null then raise exception 'Voucher not found'; end if;
  if v.cancelled_at is not null then raise exception 'This voucher was cancelled'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter an amount above zero'; end if;
  if p_fee is not null and p_fee < 0 then raise exception 'A fee can''t be below zero'; end if;

  v_expected := public.voucher_expected(v.face_value, v.fee_type, v.fee_percent, v.fee_flat);
  v_received := public.voucher_received(v_org, v.id);
  if v_received + p_amount > v_expected then
    update public.vouchers set overage_flag = true where org_id = v_org and id = v.id;
    return jsonb_build_object('ok', false, 'remaining', greatest(v_expected - v_received, 0), 'expected', v_expected);
  end if;

  select count(*), coalesce(sum(coalesce(d.fee, 0)), 0) into v_entries, v_fees_so_far from public.donations d
   where d.org_id = v_org and d.voucher_id = v.id and d.deleted_at is null and d.status in ('completed','collect');
  v_pct_total := case when v.fee_type in ('percent', 'percent_flat') then public.fee_up(v.face_value * v.fee_percent / 100) else 0 end;
  v_flat_total := case when v.fee_type in ('flat', 'percent_flat') then v.fee_flat else 0 end;
  if p_fee is not null then
    v_fee := p_fee;
  elsif v_received + p_amount >= v_expected then
    -- The entry that completes the voucher: what's left of its fee, so the gross comes to the face value.
    v_fee := greatest(v_pct_total + v_flat_total - v_fees_so_far, 0);
  else
    v_fee := (case when v_entries = 0 then v_flat_total else 0 end)
           + (case when v_expected > 0 then public.fee_up(v_pct_total * p_amount / v_expected) else 0 end);
  end if;

  -- A closed campaign takes nothing new: an admin assigns this elsewhere. Archived ones reactivate.
  v_campaign := v.campaign_id;
  select status into v_status from public.campaigns where org_id = v_org and id = v.campaign_id;
  if v_status = 'closed' then v_campaign := null; end if;

  insert into public.donations (org_id, campaign_id, donor_id, name, amount, fee, net_donation, payment_method, source, type, status,
                                voucher_id, batch_id, bank_reference, created_at, notes)
  values (v_org, v_campaign, v.donor_id, v.name, p_amount + v_fee, v_fee, p_amount, v.issuer, 'Manual', 'Payment', 'completed',
          v.id, v.issuer_number, p_bank_reference,
          case when p_date is null or p_date = public.org_today() then now() else ((p_date + time '12:00') at time zone public.org_zone(v_org)) end,
          case when v_status = 'closed' then 'Campaign ' || v.campaign_id || ' was closed when this voucher funded.' end)
  returning id into v_id;

  update public.vouchers set overage_flag = false where org_id = v_org and id = v.id and overage_flag;
  return jsonb_build_object('ok', true, 'donation_id', v_id, 'fee', v_fee, 'net', p_amount, 'gross', p_amount + v_fee,
                            'remaining', v_expected - v_received - p_amount);
end $function$;

-- ---------------------------------------------------------------------------
-- The face value can't drop below what has arrived plus the fee
-- ---------------------------------------------------------------------------
create or replace function public.voucher_defaults() returns trigger
language plpgsql security definer set search_path = '' as $function$
declare m public.payment_methods;
begin
  if tg_op = 'INSERT' then
    new.id := public.next_reference(new.org_id, 'VCH');
    -- A fee amount typed on the form is a flat fee; none typed uses the issuer's rate.
    if new.fee_type is null and new.fee_flat is not null then
      new.fee_type := 'flat';
      new.fee_percent := 0;
    elsif new.fee_type is null then
      select * into m from public.payment_methods p where p.org_id = new.org_id and lower(p.name) = lower(new.issuer);
      new.fee_type := coalesce(m.fee_type, 'none');
      new.fee_percent := coalesce(m.fee_percent, 0);
      new.fee_flat := coalesce(m.fee_flat, 0);
    end if;
  end if;
  new.fee_percent := coalesce(new.fee_percent, 0);
  new.fee_flat := coalesce(new.fee_flat, 0);
  if new.submission = 'online' then new.account_number := null; end if;

  -- Changing the fee amount on the form makes it that flat fee (the form has no other fee choices now).
  if tg_op = 'UPDATE' and new.fee_flat is distinct from old.fee_flat and new.fee_type is not distinct from old.fee_type then
    new.fee_type := 'flat';
    new.fee_percent := 0;
  end if;

  if tg_op = 'UPDATE' then
    declare v_funded numeric := public.voucher_funded(new.org_id, new.id); v_received numeric := public.voucher_received(new.org_id, new.id);
    begin
      if v_funded > 0 then
        if new.campaign_id is distinct from old.campaign_id then
          raise exception 'This voucher has funding on its campaign and can''t be moved';
        end if;
        if (new.fee_type, new.fee_percent, new.fee_flat) is distinct from (old.fee_type, old.fee_percent, old.fee_flat) then
          raise exception 'The fee is set once and can''t change after funds have arrived';
        end if;
        if new.deleted_at is not null and old.deleted_at is null then
          raise exception 'This voucher has funding. Delete its funding entries first';
        end if;
      end if;
      if public.voucher_expected(new.face_value, new.fee_type, new.fee_percent, new.fee_flat) < v_received then
        raise exception 'Face value can''t be less than the % already received plus the fee', v_received;
      end if;
    end;
  end if;
  return new;
end $function$;

-- ---------------------------------------------------------------------------
-- The list: expected funding and cash received; remaining, status and overdue measured against them
-- ---------------------------------------------------------------------------
-- total_funded stays the gross (what the campaign's Raised counts); the new columns at the end are the voucher's fee,
-- its expected funding and the cash received.
create or replace view public.voucher_list with (security_invoker = true) as
 SELECT v.id,
    v.org_id,
    v.campaign_id,
    v.donor_id,
    v.name,
    v.issuer,
    v.issuer_number,
    v.submission,
    v.account_number,
    v.face_value,
    v.fee_type,
    v.fee_percent,
    v.fee_flat,
    v.date_received,
    v.expected_date,
    v.notes,
    v.overage_flag,
    v.cancelled_at,
    v.cancel_reason,
    v.created_by,
    v.created_at,
    v.updated_at,
    v.deleted_at,
    v.deleted_by,
    COALESCE(f.funded, (0)::numeric) AS total_funded,
    COALESCE(f.fees, (0)::numeric) AS total_fees,
    COALESCE(f.net, (0)::numeric) AS total_net,
        CASE
            WHEN (v.cancelled_at IS NOT NULL) THEN (0)::numeric
            ELSE GREATEST((x.expected - COALESCE(f.received, (0)::numeric)), (0)::numeric)
        END AS remaining,
        CASE
            WHEN (x.expected > (0)::numeric) THEN round(((COALESCE(f.received, (0)::numeric) / x.expected) * (100)::numeric), 1)
            ELSE (100)::numeric
        END AS percent_funded,
        CASE
            WHEN (v.cancelled_at IS NOT NULL) THEN 'cancelled'::text
            WHEN v.overage_flag THEN 'overage_review'::text
            WHEN (COALESCE(f.received, (0)::numeric) >= x.expected) THEN 'funded'::text
            WHEN (COALESCE(f.received, (0)::numeric) > (0)::numeric) THEN 'partial'::text
            ELSE 'pending'::text
        END AS status,
    ((v.cancelled_at IS NULL) AND (COALESCE(f.received, (0)::numeric) < x.expected) AND ((v.expected_date < public.org_today()) OR ((v.expected_date IS NULL) AND (v.date_received <= (public.org_today() - 30))))) AS overdue,
    COALESCE(dn.display_name, v.name) AS donor_name,
    c.internal_name AS campaign_internal,
    c.external_name AS campaign_external,
    v.issuer_reference,
    public.voucher_fee_total(v.face_value, v.fee_type, v.fee_percent, v.fee_flat) AS voucher_fee,
    x.expected AS expected_funding,
    COALESCE(f.received, (0)::numeric) AS total_received
   FROM ((((public.vouchers v
     CROSS JOIN LATERAL ( SELECT public.voucher_expected(v.face_value, v.fee_type, v.fee_percent, v.fee_flat) AS expected) x)
     LEFT JOIN LATERAL ( SELECT sum(d.amount) AS funded,
            sum(COALESCE(d.fee, (0)::numeric)) AS fees,
            sum(d.net_donation) AS net,
            sum(COALESCE(d.net_donation, (d.amount - COALESCE(d.fee, (0)::numeric)))) AS received
           FROM public.donations d
          WHERE ((d.org_id = v.org_id) AND (d.voucher_id = v.id) AND (d.deleted_at IS NULL) AND (d.status = ANY (ARRAY['completed'::text, 'collect'::text])))) f ON (true))
     LEFT JOIN public.donors dn ON (((dn.org_id = v.org_id) AND (dn.id = v.donor_id))))
     LEFT JOIN public.campaigns c ON (((c.org_id = v.org_id) AND (c.id = v.campaign_id))))
  WHERE (v.deleted_at IS NULL);

-- ---------------------------------------------------------------------------
-- The campaign's awaiting funds and the weekly email, on the live definitions (nothing else in them changes)
-- ---------------------------------------------------------------------------
do $$
declare r record; v_def text; v_new text;
begin
  -- campaign_summary: awaiting funds = expected funding minus cash received.
  select c.oid, c.reloptions, pg_get_viewdef(c.oid) as def into r from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relname = 'campaign_summary' and c.relkind = 'v';
  v_new := replace(r.def, 'sum(donations.amount) AS funded',
                   'sum(COALESCE(donations.net_donation, (donations.amount - COALESCE(donations.fee, (0)::numeric)))) AS funded');
  if v_new = r.def then raise exception 'campaign_summary: voucher funding sum not found'; end if;
  v_def := v_new;
  v_new := replace(v_def, 'v.face_value - COALESCE(vf.funded', 'public.voucher_expected(v.face_value, v.fee_type, v.fee_percent, v.fee_flat) - COALESCE(vf.funded');
  if v_new = v_def then raise exception 'campaign_summary: awaiting funds not found'; end if;
  execute format('create or replace view public.campaign_summary %s as %s',
    case when r.reloptions is null then '' else 'with (' || array_to_string(r.reloptions, ', ') || ')' end, v_new);

  -- The weekly email: "$X of $148 unfunded" (the expected funding, not the face value).
  select pg_get_functiondef(p.oid) into v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'notify_weekly';
  v_new := replace(v_def, $s$public.money_text(v.face_value) || ' unfunded'$s$, $s$public.money_text(v.expected_funding) || ' unfunded'$s$);
  if v_new = v_def then raise exception 'notify_weekly: voucher line not found'; end if;
  execute v_new;
end $$;

-- ---------------------------------------------------------------------------
-- Bank Reconciliation > Deposits: the same rule
-- ---------------------------------------------------------------------------
-- A matched certificate's line is its gross amount with the issuer's fee beside it; what the deposit actually paid
-- toward the voucher is the amount minus that fee, and that cash is what's recorded (the voucher's own fee goes on
-- top, as for any funding). If the funding is refused (more than the voucher expects), the whole confirmation stops
-- with the reason instead of marking the certificates funded.
create or replace function public.deposit_decide(p_deposit text, p_action text, p_slip text default null) returns jsonb
language plpgsql security definer set search_path = '' as $function$
declare v_org uuid := public.current_org_id(); d public.deposits; g record; v_funded integer := 0; v_open integer; v_slip text; v_r jsonb;
begin
  perform public.require_admin();
  select * into d from public.deposits where org_id = v_org and id = p_deposit for update;
  if d.id is null then raise exception 'Deposit not found'; end if;
  if d.status in ('confirmed', 'dismissed') then raise exception 'This deposit is already done'; end if;
  if p_action = 'dismiss' then
    update public.deposits set status = 'dismissed', decided_by = public.current_email(), decided_at = now() where org_id = v_org and id = p_deposit;
  elsif p_action = 'not_duplicate' then
    update public.deposits set status = 'to_review', duplicate_of = null where org_id = v_org and id = p_deposit;
  elsif p_action = 'confirm' then
    select count(*) into v_open from public.deposit_lines where org_id = v_org and deposit_id = p_deposit and outcome = 'open';
    if v_open > 0 then raise exception '% line% still need a decision (match, create or skip)', v_open, case when v_open = 1 then '' else 's' end; end if;
    if d.kind in ('ojc_ach', 'pledger_ach') then
      -- Matched certificates: each voucher batch is funded with the cash this deposit paid toward it.
      for g in select x.voucher_id, sum(l.amount - coalesce(l.fee, 0)) as cash
                 from public.deposit_lines l join public.voucher_lines x on x.org_id = l.org_id and x.id = l.suggested_voucher_line
                where l.org_id = v_org and l.deposit_id = p_deposit and l.outcome = 'matched' and l.kind = 'certificate' and x.status <> 'funded'
                group by x.voucher_id loop
        v_r := public.add_voucher_funding(g.voucher_id, g.cash, d.deposit_date, coalesce(d.issuer || ' ' || d.issuer_ref, d.issuer), null);
        if not coalesce((v_r ->> 'ok')::boolean, false) then
          raise exception 'Voucher % expects only % more, but this deposit paid % toward it. Check it with the issuer before confirming',
            g.voucher_id, public.money_text(coalesce((v_r ->> 'remaining')::numeric, 0)), public.money_text(g.cash);
        end if;
        v_funded := v_funded + 1;
      end loop;
      update public.voucher_lines x set status = 'funded', deposit_id = p_deposit,
             reported_fee = coalesce(l.fee, x.reported_fee), updated_at = now()
        from public.deposit_lines l
       where l.org_id = v_org and l.deposit_id = p_deposit and l.outcome = 'matched' and l.kind = 'certificate'
         and x.org_id = v_org and x.id = l.suggested_voucher_line;
    elsif d.kind in ('ojc_submission', 'pledger_batch') then
      -- A submission: its certificates are recorded under the voucher batch with the status the issuer gave.
      if d.suggested_voucher is null then raise exception 'Choose the voucher batch this submission is for first'; end if;
      insert into public.voucher_lines (org_id, voucher_id, cert_number, amount, donor_account, redeemed_on, status, reported_fee)
      select v_org, d.suggested_voucher, l.ref, l.amount, l.donor_account, l.line_date,
             case when l.cert_status in ('pending') then 'pending' when l.cert_status in ('rejected') then 'rejected'
                  when l.cert_status in ('review', 'in_review') then 'in_review' else 'submitted' end, l.fee
        from public.deposit_lines l
       where l.org_id = v_org and l.deposit_id = p_deposit and l.outcome = 'matched' and l.ref is not null and l.amount > 0
      on conflict (org_id, voucher_id, cert_number) do update set status = excluded.status, amount = excluded.amount, updated_at = now();
    elsif d.kind = 'bank_check_deposit' then
      v_slip := coalesce(p_slip, d.suggested_slip);
      if v_slip is not null then
        update public.deposit_slips set status = 'deposited', deposit_id = p_deposit where org_id = v_org and id = v_slip;
      end if;
    end if;
    update public.deposits set status = 'confirmed', suggested_slip = coalesce(v_slip, suggested_slip),
           decided_by = public.current_email(), decided_at = now()
     where org_id = v_org and id = p_deposit;
  else
    raise exception 'Unknown action';
  end if;
  perform public.deposit_task_sync(v_org, p_deposit);
  return jsonb_build_object('vouchers_funded', v_funded, 'slip', v_slip);
end $function$;

revoke execute on function public.voucher_received(uuid, text) from public, anon, authenticated;
