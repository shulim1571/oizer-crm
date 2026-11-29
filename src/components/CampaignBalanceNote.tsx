import { useQuery } from '../lib/useQuery';
import { money } from '../lib/format';
import { supabase, type Row } from '../lib/supabase';

/** The chosen campaign's balance right now, shown on the payout form as soon as a campaign is picked. */
export default function CampaignBalanceNote({ campaignId, amount }: { campaignId: string | null | undefined; amount?: unknown }) {
  const q = useQuery(async () => {
    if (!campaignId) return null;
    const { data } = await supabase.from('campaign_summary').select('id, internal_name, balance, balance_mode, pending_balance, pool_id').eq('id', campaignId).maybeSingle();
    // A team's payouts come out of its parent's balance, which it shares (and which the payout check uses).
    if (data?.pool_id) {
      const { data: pool } = await supabase.from('campaign_summary').select('balance').eq('id', data.pool_id).maybeSingle();
      return { ...data, pool_balance: pool?.balance ?? null } as Row;
    }
    return data as Row | null;
  }, [campaignId], { live: ['gifts', 'payouts', 'transfers', 'campaigns'] });
  const avail = useAvailable(campaignId);
  const c = q.data as Row | null | undefined;
  if (!campaignId || !c) return null;
  const shared = c.pool_id != null;
  const balance = Number((shared ? c.pool_balance : c.balance) ?? 0);
  const after = Number(amount) > 0 ? balance - Number(amount) : null;
  return (
    <div className={`balance-note ${balance < 0 ? 'neg' : ''}`} role="status">
      <span>{shared ? <>Campaign {c.id} shares the balance of #{c.pool_id}: </> : <>Campaign {c.id} balance now: </>}<b>{money(balance)}</b></span>
      {Number(c.pending_balance) > 0 && <span className="muted small"> · {money(c.pending_balance)} pending, not in the balance</span>}
      {after !== null && after >= 0 && <span className="muted small"> · after this payout: {money(after)}</span>}
      {after !== null && after < 0 && <OverBalanceWarning amount={Number(amount)} balance={balance} />}
      {avail && c.balance_mode !== 'shared' && <AvailableLine a={avail} />}
    </div>
  );
}

/**
 * Available to pay out (readiness #19, display only): the balance less card gifts the processor hasn't paid out yet
 * (the organization's card hold) and recent checks the bank hasn't cleared. It doesn't stop a payout.
 */
export function useAvailable(campaignId: string | null | undefined) {
  const q = useQuery(async () => {
    if (!campaignId) return null;
    const { data } = await supabase.rpc('campaign_available', { p_campaign: campaignId });
    return ((data ?? []) as Row[])[0] ?? null;
  }, [campaignId], { live: ['gifts', 'payouts', 'transfers', 'campaigns'] });
  return q.data as Row | null | undefined;
}

export const availableNote = (a: Row) => {
  const parts = [
    Number(a.card_hold) > 0 ? `${money(a.card_hold)} in card gifts from the last ${a.hold_days} day${Number(a.hold_days) === 1 ? '' : 's'}, not paid out by the processor yet` : '',
    Number(a.checks_uncleared) > 0 ? `${money(a.checks_uncleared)} in checks from the last 30 days the bank hasn't cleared yet` : '',
  ].filter(Boolean);
  return parts.length ? `The balance less ${parts.join(' and ')}.` : 'The whole balance: nothing is waiting on the processor or the bank.';
};

export function AvailableLine({ a }: { a: Row }) {
  return (
    <span className="muted small" title={availableNote(a)}> · available to pay out: <b>{money(a.available)}</b> <span className="available-why">({availableNote(a)})</span></span>
  );
}

/**
 * A payout above the campaign's balance (Moshe's site review; Shulim, 2026-11-29): a clear warning before it's saved,
 * saying how far below zero it takes the campaign. It doesn't stop the payout.
 */
export function OverBalanceWarning({ amount, balance, next = 'You can still save it.' }: { amount: number; balance: number; next?: string }) {
  return (
    <div className="over-balance-warning" role="alert">
      <b>This payout is more than the campaign's balance.</b> It pays out {money(amount)} from a balance of {money(balance)},
      leaving the campaign {money(balance - amount)} (below zero). {next}
    </div>
  );
}
