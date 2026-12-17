-- Void and refund of phone-line gifts through Stripe (Shulim, 2026-12-17). A donation charged through Stripe (its
-- approved sale's reference is a PaymentIntent, pi_...) is voided or refunded from FundBase like a Sola one: the
-- admin's request is checked and recorded by begin_card_reversal as before, then the payments function sends it to
-- Stripe with the organization's Stripe key instead of to Sola, and records the answer with record_gateway_result.
--
-- Additive only: two new server-only functions. Nothing existing changes.

-- The reversal to send to Stripe, marked as sent (so it can't be sent twice). Returns no row when the transaction
-- isn't a pending, unsent void or refund of a Stripe charge; the payments function then goes on to Sola as before
-- (and claim_gateway_request marks it sent there).
create or replace function public.claim_stripe_reversal(p_org uuid, p_id uuid)
returns table (kind text, invoice text, amount numeric, original_ref text)
language plpgsql security definer set search_path = '' as $$
declare g public.gateway_transactions;
begin
  update public.gateway_transactions x set attempted_at = now()
  where x.org_id = p_org and x.id = p_id and x.status = 'pending' and x.attempted_at is null
    and x.kind in ('void', 'refund') and x.original_ref like 'pi\_%'
  returning * into g;
  if g.id is null then return; end if;
  return query select g.kind, g.invoice, g.amount, g.original_ref;
end $$;

-- Stripe's answer, recorded exactly as Sola's is (record_gateway_result), then the donation's notes say Stripe
-- where record_gateway_result writes Sola. In one transaction, so a reversal is never left half-noted.
create or replace function public.record_stripe_reversal(p_org uuid, p_id uuid, p_result jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g public.gateway_transactions; v jsonb; v_ref text := coalesce(p_result ->> 'xRefNum', '');
begin
  select * into g from public.gateway_transactions where org_id = p_org and id = p_id;
  if g.id is null or g.kind not in ('void', 'refund') or coalesce(g.original_ref, '') not like 'pi\_%' then
    raise exception 'Not a Stripe void or refund';
  end if;
  v := public.record_gateway_result(p_org, p_id, p_result);
  if v ->> 'status' = 'approved' then
    update public.donations set
      reversal_reason = replace(replace(reversal_reason, 'Voided at Sola', 'Voided at Stripe'), 'Refunded at Sola', 'Refunded at Stripe'),
      reversal_notes = replace(reversal_notes, 'Sola ref ', 'Stripe ref ')
    where org_id = p_org and id = g.donation_id;
    -- A part refund is its own (negative) donation.
    update public.donations set notes = replace(notes, 'Refunded at Sola, ref ' || v_ref, 'Refunded at Stripe, ref ' || v_ref)
    where org_id = p_org and refund_of = g.donation_id and notes like '%Refunded at Sola, ref ' || v_ref;
  end if;
  return v;
end $$;

do $$
declare f text;
begin
  foreach f in array array['claim_stripe_reversal(uuid, uuid)', 'record_stripe_reversal(uuid, uuid, jsonb)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
