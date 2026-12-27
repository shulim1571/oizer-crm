import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Plus, X } from 'lucide-react';
import DataTable, { type Column } from '../components/DataTable';
import RecordForm from '../components/RecordForm';
import { Pill, StatusPill } from '../components/Pill';
import { useAuth } from '../lib/auth';
import { localToday, dateTime, money } from '../lib/format';
import { clearLookups } from '../lib/lookups';
import { voucherFields } from '../lib/schemas';
import { fetchAll, supabase, type Row } from '../lib/supabase';
import { useQuery } from '../lib/useQuery';
import { Overlay } from './Pledges';
import { expectedFunding, feeText, fundingFee, voucherFeeTotal } from '../lib/voucherFunding';

export const VOUCHER_STATUS: Record<string, string> = {
  pending: 'Pending funding', partial: 'Partially funded', funded: 'Fully funded', cancelled: 'Cancelled', overage_review: 'Overage review',
};
const issuerName = (issuer: string) => issuer?.replace(/^Voucher\s*—\s*/, '');
// Voucher fees and funding (Shulim, 2026-12-27): a $150 voucher with a $2 fee expects $148. Amount received is the
// cash that arrived; the fee goes on top of it for the gift's gross, never off it (lib/voucherFunding, the database's
// rules).
const voucherFee = (r: Row) => (r.voucher_fee != null ? Number(r.voucher_fee) : voucherFeeTotal(r as never));
const expected = (r: Row) => (r.expected_funding != null ? Number(r.expected_funding) : expectedFunding(r as never));

export const voucherColumns = (hideCampaign = false): Column[] => [
  { key: 'id', label: 'Ref', width: 150 },
  { key: 'issuer', label: 'Issuer', value: (r: Row) => issuerName(r.issuer) },
  { key: 'issuer_number', label: 'Issuer #', optional: true },
  { key: 'account_number', label: 'Account #', optional: true },
  { key: 'donor_name', label: 'Donor', width: 170 },
  ...(hideCampaign ? [] : [{ key: 'campaign', label: 'Campaign', campaignLink: (r: Row) => r.campaign_id, value: (r: Row) => `${r.campaign_internal || r.campaign_external || ''} - ${r.campaign_id}`, width: 200 }]),
  { key: 'face_value', label: 'Face value', render: (r: Row) => money(r.face_value), align: 'right' as const },
  { key: 'voucher_fee', label: 'Fee', render: (r: Row) => money(voucherFee(r)), align: 'right' as const },
  { key: 'expected_funding', label: 'Expected funding', render: (r: Row) => money(expected(r)), align: 'right' as const },
  { key: 'total_received', label: 'Received', render: (r: Row) => money(r.total_received), align: 'right' as const },
  { key: 'total_funded', label: 'Raised (gross)', optional: true, render: (r: Row) => money(r.total_funded), align: 'right' as const },
  { key: 'remaining', label: 'Remaining', render: (r: Row) => money(r.remaining), align: 'right' as const },
  {
    key: 'status', label: 'Status', value: (r: Row) => VOUCHER_STATUS[r.status],
    render: (r: Row) => <><StatusPill value={VOUCHER_STATUS[r.status]} />{r.overdue && <> <Pill tone="red">Overdue</Pill></>}</>,
  },
  { key: 'submission', label: 'Submitted', optional: true, value: (r: Row) => (r.submission === 'mailed' ? 'Mailed in' : 'Online') },
  { key: 'date_received', label: 'Received', optional: true },
  { key: 'expected_date', label: 'Expected' },
];

export function NewVoucherButton({ campaignId, onSaved, startOpen, onDone }:
  { campaignId?: string; onSaved: () => void; startOpen?: boolean; onDone?: () => void }) {
  const [adding, setAdding] = useState(!!startOpen);
  const [saved, setSaved] = useState<Row | null>(null);
  // The voucher ref # the new voucher will get, shown on the form from the start.
  const [nextRef, setNextRef] = useState<string | null>(null);
  useEffect(() => {
    if (!adding) return;
    setNextRef(null);
    supabase.rpc('next_voucher_ref').then(({ data }) => setNextRef((data as string) ?? ''));
  }, [adding]);
  return (
    <>
      <button className="btn primary" onClick={() => setAdding(true)}><Plus size={16} /> Log voucher</button>
      {saved && <VoucherSavedNotice voucher={saved} shownRef={nextRef} onClose={() => { setSaved(null); onDone?.(); }} />}
      {adding && nextRef !== null && (
        <RecordForm
          table="vouchers"
          title="Log voucher"
          fields={voucherFields}
          defaults={{ id: nextRef || undefined, campaign_id: campaignId, submission: 'online', date_received: localToday() }}
          onClose={() => { setAdding(false); onDone?.(); }}
          onSaved={row => { setAdding(false); onSaved(); setSaved(row); }}
        />
      )}
    </>
  );
}

/** After a voucher is logged: its ref # to write on the physical voucher (Moshe Henig, 2026-11-11). */
export function VoucherSavedNotice({ voucher: v, shownRef, onClose }: { voucher: Row; shownRef?: string | null; onClose: () => void }) {
  return (
    <Overlay onClose={onClose}>
      <div className="voucher-saved">
        <h2>Voucher logged</h2>
        <p>Voucher ref #</p>
        <p className="voucher-ref"><b>{v.id}</b></p>
        <p className="muted small">Write this on the physical voucher so the two can be matched.</p>
        {shownRef && shownRef !== v.id && <p className="notice">Another voucher was logged while this form was open, so this one got {v.id} instead of {shownRef}.</p>}
        <dl className="record-facts">
          <dt>Issuer</dt><dd>{issuerName(v.issuer)}</dd>
          {v.issuer_number && <><dt>Issuer voucher / batch #</dt><dd>{v.issuer_number}</dd></>}
          <dt>Face value</dt><dd>{money(v.face_value)}</dd>
          <dt>Fee</dt><dd>{money(voucherFee(v))} ({feeText(v as never)})</dd>
          <dt>Expected funding</dt><dd>{money(expected(v))}</dd>
        </dl>
        <div className="form-actions"><div className="spacer" /><button type="button" className="btn primary" autoFocus onClick={onClose}>Done</button></div>
      </div>
    </Overlay>
  );
}

/** The Vouchers list. With startNew (New Donation · New vouchers) the voucher form opens right away. */
export function VouchersPage({ startNew = false }: { startNew?: boolean }) {
  const nav = useNavigate();
  const [status, setStatus] = useState('');
  const [overdue, setOverdue] = useState(false);
  // ?open=<Ref#> opens that voucher straight away (from the Voucher Ref# column in Transactions).
  const search = useLocation().search;
  const [open, setOpen] = useState<string | null>(() => new URLSearchParams(search).get('open'));
  const [version, setVersion] = useState(0);
  const q = useQuery(
    () => fetchAll((a, b) => supabase.from('voucher_list').select('*').order('created_at', { ascending: false }).range(a, b) as never),
    [version], { live: ['gifts'] },
  );
  const rows = ((q.data as Row[]) ?? []).filter(r => (!status || r.status === status) && (!overdue || r.overdue));
  return (
    <section className="view">
      <DataTable
        title="Vouchers"
        rows={rows}
        loading={q.loading}
        error={q.error}
        columns={voucherColumns()}
        exportName="vouchers"
        onOpen={r => setOpen(r.id)}
        actions={
          <>
            <select aria-label="Status" value={status} onChange={e => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              {Object.entries(VOUCHER_STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <label className="inline-check"><input type="checkbox" checked={overdue} onChange={e => setOverdue(e.target.checked)} /> Overdue only</label>
            <NewVoucherButton key={String(startNew)} startOpen={startNew} onDone={startNew ? () => nav('/donations/vouchers') : undefined} onSaved={() => setVersion(v => v + 1)} />
          </>
        }
      />
      {open && <VoucherDialog id={open} onClose={() => setOpen(null)} onChanged={() => setVersion(v => v + 1)} />}
    </section>
  );
}

export function VoucherDialog({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { isAdmin } = useAuth();
  const [version, setVersion] = useState(0);
  const [panel, setPanel] = useState<'fund' | 'edit' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const q = useQuery(async () => {
    const [v, f] = await Promise.all([
      supabase.from('voucher_list').select('*').eq('id', id).maybeSingle(),
      supabase.from('donations').select('id, amount, fee, net_donation, status, bank_reference, campaign_id, created_at').eq('voucher_id', id).order('created_at'),
    ]);
    const bad = v.error ?? f.error;
    if (bad) throw new Error(bad.message);
    return { voucher: v.data as Row | null, funding: (f.data ?? []) as Row[] };
  }, [id, version]);
  const v = q.data?.voucher;

  const changed = () => {
    setPanel(null);
    clearLookups();
    setVersion(n => n + 1);
    onChanged();
  };
  async function run(call: PromiseLike<{ error: { message: string } | null }>) {
    setError(null);
    const { error: e } = await call;
    if (e) return setError(e.message);
    changed();
  }

  const body = !v ? <p className="muted">{q.loading ? 'Loading…' : q.error ?? 'Voucher not found.'}</p> : (
    <>
      <div className="form-head">
        <h2>{v.id} <StatusPill value={VOUCHER_STATUS[v.status]} />{v.overdue && <> <Pill tone="red">Overdue</Pill></>}</h2>
        <button type="button" className="icon-btn" title="Close" onClick={onClose} aria-label="Close"><X size={20} /></button>
      </div>
      <dl className="record-facts">
        <dt>Issuer</dt><dd>{issuerName(v.issuer)}{v.issuer_number && ` · #${v.issuer_number}`}</dd>
        <dt>Submitted</dt><dd>{v.submission === 'mailed' ? `Mailed in · account ${v.account_number ?? 'not recorded'}` : 'Online'}</dd>
        <dt>Donor</dt><dd>{v.donor_id ? <Link to={`/donors/${encodeURIComponent(v.donor_id)}`}>{v.donor_name}</Link> : v.donor_name || '—'}</dd>
        <dt>Campaign</dt><dd><Link to={`/campaigns/${encodeURIComponent(v.campaign_id)}`}>{v.campaign_internal || v.campaign_external} - {v.campaign_id}</Link></dd>
        <dt>Face value</dt><dd>{money(v.face_value)}</dd>
        <dt>Fee</dt><dd>{money(voucherFee(v))} ({feeText(v as never)})</dd>
        <dt>Expected funding</dt><dd>{money(expected(v))}</dd>
        <dt>Received</dt><dd>{v.date_received}{v.expected_date && ` · funding expected ${v.expected_date}`}</dd>
        {v.cancel_reason && <><dt>Cancelled</dt><dd>{v.cancel_reason}</dd></>}
        {v.notes && <><dt>Notes</dt><dd className="pre-line">{v.notes}</dd></>}
      </dl>

      <div className="progress" title={`${v.percent_funded}% of the expected funding`}><div style={{ width: `${Math.min(Number(v.percent_funded), 100)}%` }} /></div>
      <p className="muted">
        {money(v.total_received)} of {money(expected(v))} received ({v.percent_funded}%) · {money(v.remaining)} remaining · Raised {money(v.total_funded)} with {money(v.total_fees)} fees
      </p>

      {v.status === 'overage_review' && <div className="error">Someone tried to record more than the {money(v.remaining)} left on this voucher. Check it with the issuer.</div>}
      {error && <div className="error">{error}</div>}

      {isAdmin && !v.cancelled_at && (
        <div className="donation-actions">
          {Number(v.remaining) > 0 && <button type="button" className="btn primary" onClick={() => setPanel('fund')}>Add funding</button>}
          {v.overage_flag && <button type="button" className="btn" onClick={() => run(supabase.rpc('clear_voucher_overage', { p_voucher: v.id }))}>Reviewed</button>}
          <button type="button" className="btn" onClick={() => setPanel('edit')}>Edit</button>
          <button type="button" className="btn danger" onClick={() => {
            const r = prompt('Cancel this voucher? It leaves the awaiting total, and anything already funded stays. A reason is required:');
            if (r === null) return;
            run(supabase.rpc('cancel_voucher', { p_voucher: v.id, p_reason: r }));
          }}>Cancel voucher</button>
        </div>
      )}

      {panel === 'fund' && <FundPanel voucher={v} funding={q.data!.funding} onDone={changed} onCancel={() => setPanel(null)} onOverage={() => setVersion(n => n + 1)} />}

      <h3 className="dialog-section">Funding</h3>
      {q.data!.funding.length === 0 ? <p className="muted">Nothing received yet. No money counts toward the balance until it arrives.</p> : (
        <div className="table-wrap dialog-table"><table className="grid">
          <thead><tr><th>Date</th><th className="num">Amount received</th><th className="num">Fee</th><th className="num">Raised (gross)</th><th>Bank ref</th><th /></tr></thead>
          <tbody>
            {q.data!.funding.map(f => (
              <tr key={f.id}>
                <td>{dateTime(f.created_at)}</td>
                <td className="num">{money(f.net_donation ?? Number(f.amount) - Number(f.fee ?? 0))}</td>
                <td className="num">{money(f.fee)}</td>
                <td className="num">{money(f.amount)}</td>
                <td>{f.bank_reference}</td>
                <td>
                  {f.status !== 'completed' && <StatusPill value={f.status[0].toUpperCase() + f.status.slice(1)} />}
                  {!f.campaign_id && <Pill tone="amber">Unattributed</Pill>}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {isAdmin && <CertificateLines voucherId={id} />}
    </>
  );

  return (
    <>
      <Overlay onClose={onClose}>{body}</Overlay>
      {panel === 'edit' && v && (
        <RecordForm
          table="vouchers"
          title={`Edit ${v.id}`}
          fields={voucherFields}
          record={v}
          allowDelete
          onClose={() => setPanel(null)}
          onSaved={row => { if (row._deleted) { onChanged(); onClose(); } else changed(); }}
        />
      )}
    </>
  );
}

/** Amount received is the cash that arrived (after the issuer's fee). The preview shows the fee this entry carries and
 *  the gross it raises; the cash itself is recorded as typed. */
function FundPanel({ voucher: v, funding, onDone, onCancel, onOverage }: { voucher: Row; funding: Row[]; onDone: () => void; onCancel: () => void; onOverage: () => void }) {
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(localToday());
  const [bank, setBank] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const n = Number(amount) || 0;
  const counting = funding.filter(f => f.status === 'completed' || f.status === 'collect');
  const prior = { received: Number(v.total_received ?? 0), fees: counting.reduce((t, f) => t + Number(f.fee ?? 0), 0), entries: counting.length };
  const fee = fundingFee(v as never, n, prior);
  const left = Number(v.remaining);
  const over = n > left + 0.000001;

  async function save() {
    setBusy(true);
    setError(null);
    const { data, error: e } = await supabase.rpc('add_voucher_funding', { p_voucher: v.id, p_amount: n, p_date: date, p_bank_reference: bank || null });
    setBusy(false);
    if (e) return setError(e.message);
    if (!data.ok) {
      setError(`That's more than the ${money(data.remaining)} still expected on this voucher, so nothing was recorded. It's flagged for review.`);
      return onOverage();
    }
    onDone();
  }

  return (
    <div className="panel-box">
      <div className="fields">
        <label className="field"><span>Amount received *</span><input type="number" step="0.01" min="0" value={amount} onChange={e => setAmount(e.target.value)} />
          <small className="muted">The cash that arrived, after the issuer's fee. Up to {money(left)} is still expected.</small></label>
        <label className="field"><span>Date received *</span><input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
        <label className="field"><span>Bank reference</span><input value={bank} onChange={e => setBank(e.target.value)} /></label>
      </div>
      {n > 0 && (over
        ? <p className="amount-neg">That's more than the {money(left)} still expected on this voucher.</p>
        : <p className="muted">Received {money(n)} · Fee {money(fee)} · Raised (gross) {money(n + fee)} · Remaining after this {money(Math.max(left - n, 0))}</p>)}
      {error && <div className="error">{error}</div>}
      <div className="form-actions">
        <div className="spacer" />
        <button type="button" className="btn" onClick={onCancel}>Back</button>
        <button type="button" className="btn primary" disabled={busy || n <= 0 || !date} onClick={save}>Record funding</button>
      </div>
    </div>
  );
}

/**
 * Certificate lines under a voucher batch (Shulim, 2026-11-19): each certificate in the batch, so an issuer's deposit
 * report can be matched to it certificate by certificate. Submission emails can fill them in (Deposits); they can also
 * be typed here.
 */
const CERT_STATUS: Record<string, string> = { submitted: 'Submitted', in_review: 'In review', pending: 'Pending', rejected: 'Rejected', funded: 'Funded' };
function CertificateLines({ voucherId }: { voucherId: string }) {
  const [version, setVersion] = useState(0);
  const q = useQuery(async () => ((await supabase.from('voucher_lines').select('*').eq('voucher_id', voucherId).order('cert_number')).data ?? []) as Row[], [voucherId, version]);
  const [cert, setCert] = useState('');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<string | null>(null);
  const lines = (q.data as Row[]) ?? [];
  async function add() {
    setError(null);
    const { error: e } = await supabase.from('voucher_lines').insert({ voucher_id: voucherId, cert_number: cert.trim(), amount: Number(amount) });
    if (e) return setError(/voucher_lines_once/.test(e.message) ? 'That certificate is already on this batch.' : e.message);
    setCert(''); setAmount(''); setVersion(n => n + 1);
  }
  async function setStatus(l: Row, status: string) {
    const { error: e } = await supabase.from('voucher_lines').update({ status, updated_at: new Date().toISOString() }).eq('id', l.id);
    if (e) return setError(e.message);
    setVersion(n => n + 1);
  }
  async function remove(l: Row) {
    if (!confirm(`Take certificate ${l.cert_number} off this batch?`)) return;
    const { error: e } = await supabase.from('voucher_lines').delete().eq('id', l.id);
    if (e) return setError(e.message);
    setVersion(n => n + 1);
  }
  const total = lines.reduce((t, l) => t + Number(l.amount), 0);
  return (
    <>
      <h3 className="dialog-section">Certificates</h3>
      {lines.length === 0 ? <p className="muted">No certificates listed. Add them here, or confirm the issuer's submission email under Bank Reconciliation → Deposits.</p> : (
        <div className="table-wrap dialog-table"><table className="grid">
          <thead><tr><th>Certificate #</th><th>Amount</th><th>Donor acct</th><th>Status</th><th>Fee reported</th><th /></tr></thead>
          <tbody>
            {lines.map(l => (
              <tr key={l.id}>
                <td>{l.cert_number}</td><td>{money(l.amount)}</td><td>{l.donor_account ?? '—'}</td>
                <td>{l.status === 'funded' ? CERT_STATUS.funded : (
                  <select aria-label={`Status of ${l.cert_number}`} value={l.status} onChange={e => void setStatus(l, e.target.value)}>
                    {Object.entries(CERT_STATUS).filter(([k]) => k !== 'funded').map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                  </select>)}</td>
                <td>{l.reported_fee != null ? money(l.reported_fee) : '—'}</td>
                <td>{l.status !== 'funded' && <button type="button" className="link" onClick={() => void remove(l)}>Remove</button>}</td>
              </tr>
            ))}
            <tr><td><b>{lines.length} listed</b></td><td><b>{money(total)}</b></td><td colSpan={4} /></tr>
          </tbody>
        </table></div>
      )}
      <div className="donation-actions">
        <input aria-label="Certificate number" placeholder="Certificate #" value={cert} onChange={e => setCert(e.target.value)} />
        <input aria-label="Amount" placeholder="Amount" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} />
        <button type="button" className="btn" disabled={!cert.trim() || !(Number(amount) > 0)} onClick={() => void add()}>Add certificate</button>
      </div>
      {error && <div className="error">{error}</div>}
    </>
  );
}
