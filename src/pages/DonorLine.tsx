import { useEffect, useState } from 'react';
import { Phone } from 'lucide-react';
import { Pill } from '../components/Pill';
import { CharityPrefixes } from './CharityPrefixes';
import { useAuth } from '../lib/auth';
import { dateTime } from '../lib/format';
import { supabase, type Row } from '../lib/supabase';
import { useQuery } from '../lib/useQuery';

/**
 * Settings > Messaging > Donor Phone Line (Shulim, 2026-12-16): donors give by phone. Everything here is the
 * organization's own: the number on its PCI Twilio account, that account's keys, its Stripe secret key and the name of
 * its Stripe Pay Connector in Twilio (the last two kept with its other keys, in integration_keys).
 * Secret fields are write-only: the page only learns whether they're set. Only the Super Admin changes them.
 */
export const DONOR_LINE_WEBHOOK = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/donate-line`;

const EMPTY = { enabled: false, phone: '', code: '', max: '5000', sid: '', token: '', connector: '', stripe: '', payFee: '0.15' };

export default function DonorLinePage() {
  const { isSuperAdmin, isAdmin } = useAuth();
  const status = useQuery(async () => ((await supabase.rpc('donor_line_status')).data ?? {}) as Row, []);
  const s = status.data as Row | null | undefined;
  // The Twilio Pay fee added to each phone card gift's processing fee (Shulim, 2026-12-27): $0.15 unless changed.
  const payFee = useQuery(async () => ((await supabase.rpc('donor_line_pay_fee')).data ?? null) as number | string | null, []);
  const [v, setV] = useState(EMPTY);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!s) return;
    setV({ ...EMPTY, enabled: !!s.enabled, phone: s.phone_number ?? '', code: s.org_code ?? '', max: String(s.max_amount ?? 5000),
           connector: s.pay_connector ?? '', payFee: payFee.data != null ? Number(payFee.data).toFixed(2) : '0.15' });
  }, [s, payFee.data]);
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement>) => setV(x => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null); setBusy(true);
    // Stripe first: turning the line on needs its key and connector.
    let { error } = await supabase.rpc('save_stripe_keys', { p_secret: v.stripe || null, p_connector: v.connector || null });
    if (!error) ({ error } = await supabase.rpc('save_donor_line_settings', {
      p_enabled: v.enabled, p_phone: v.phone || null, p_org_code: v.code || null, p_max_amount: Number(v.max) || 5000,
      p_twilio_sid: v.sid || null, p_twilio_token: v.token || null,
    }));
    if (!error) ({ error } = await supabase.rpc('save_donor_line_pay_fee', { p_fee: Number(v.payFee) }));
    setBusy(false);
    setMsg(error ? { ok: false, text: error.message } : { ok: true, text: 'Saved.' });
    if (!error) setV(x => ({ ...x, sid: '', token: '', stripe: '' }));
    status.reload();
    payFee.reload();
  }

  return (
    <section className="view">
      <div className="view-head">
        <div className="view-title"><h1>Donor Phone Line</h1><span className="count">Donors give by phone: campaign, amount, then a card through Twilio Pay or a charity card</span></div>
      </div>
      {msg && <div className={msg.ok ? 'notice' : 'error'}>{msg.text}</div>}

      <div className="panel-box">
        <h2><Phone size={16} /> {s?.phone_number ?? 'No number yet'} {s?.enabled ? <Pill tone="green">On</Pill> : <Pill>Off</Pill>}
          {s?.stripe_mode === 'test' && <Pill tone="amber">Stripe test mode</Pill>}{s?.stripe_key_set === false && <Pill tone="amber">No Stripe key</Pill>}</h2>
        <p className="muted small">
          A quick call (Moshe Henig, 2026-12-28): the campaign number, the amount, then 1 for a credit or debit card or 2 for a
          charity card (when the page takes any), and the gift is taken, one time. The caller's number (caller ID) is the donor's
          phone: a donor on file with that number is the gift's donor; otherwise the gift keeps the number. After it goes through,
          the caller can ask for a receipt and say their name and email, which go on the gift. The card is entered on Twilio's
          PCI account and goes straight to Stripe through your Stripe Pay Connector; FundBase gets back only Stripe's ids and
          charges them with your Stripe key. Card numbers never reach FundBase. Charity cards are keyed in and sent to Sola as on
          the web page (the program is found from the prefixes below; credit card numbers are turned away). The gift is recorded
          like a web gift, marked "Phone donation line"; its Void and Refund go back to Stripe from FundBase.
        </p>
        <p className="small">Twilio voice webhook for the number (HTTP POST): <code>{DONOR_LINE_WEBHOOK}</code></p>
        {s?.updated_at && <p className="muted small">Last changed {dateTime(s.updated_at)} by {s.updated_by}.</p>}
      </div>

      {isSuperAdmin ? (
        <form className="settings-section card" onSubmit={save}>
          <h3>Settings</h3>
          <label className="inline-check"><input type="checkbox" checked={v.enabled} onChange={set('enabled')} /> Phone line on</label>
          <div className="fields two">
            <label className="field"><span>Number donors call</span><input value={v.phone} onChange={set('phone')} placeholder="+18456134801" inputMode="tel" /></label>
            <label className="field"><span>Organization code</span><input value={v.code} onChange={set('code')} placeholder="Only if organizations share the number" inputMode="numeric" /></label>
            <label className="field"><span>Largest gift by phone ($)</span><input value={v.max} onChange={set('max')} inputMode="decimal" /></label>
            <label className="field"><span>Twilio Pay fee per card gift ($)</span><input value={v.payFee} onChange={set('payFee')} inputMode="decimal" />
              <small className="muted">Added to each phone card gift's processing fee, on top of the card fee. Not charity cards or web gifts. 0 for none.</small></label>
          </div>
          <h3>Twilio account (the PCI one)</h3>
          <div className="fields two">
            <label className="field"><span>Account SID{s?.twilio_sid_last4 ? ` (ends ${s.twilio_sid_last4})` : ''}</span><input value={v.sid} onChange={set('sid')} placeholder={s?.twilio_sid_last4 ? 'Leave empty to keep it' : 'AC…'} autoComplete="off" /></label>
            <label className="field"><span>Auth Token {s?.twilio_token_set ? '(set)' : ''}</span><input type="password" value={v.token} onChange={set('token')} placeholder={s?.twilio_token_set ? 'Leave empty to keep it' : ''} autoComplete="new-password" /></label>
          </div>
          <h3>Stripe</h3>
          <div className="fields two">
            <label className="field"><span>Secret key {s?.stripe_key_set ? `(set${s?.stripe_mode ? `, ${s.stripe_mode} mode` : ''})` : ''}</span><input type="password" value={v.stripe} onChange={set('stripe')} placeholder={s?.stripe_key_set ? 'Leave empty to keep it' : 'sk_live_… or a restricted rk_live_… key'} autoComplete="new-password" /></label>
            <label className="field"><span>Stripe Pay Connector name (in Twilio)</span><input value={v.connector} onChange={set('connector')} placeholder="Default" /></label>
          </div>
          <p className="muted small">The connector is set up in Twilio's console (Voice &gt; Manage &gt; Pay Connectors &gt; Stripe, Connect with Stripe); the secret key is
            the same Stripe account's. A restricted key needs to write Customers, PaymentIntents, SetupIntents and Refunds.</p>
          <div className="form-actions"><div className="spacer" /><button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save phone line'}</button></div>
        </form>
      ) : <p className="muted">Only the Super Admin changes the phone line's settings.</p>}

      {(isAdmin || isSuperAdmin) && <CharityPrefixes canEdit={isSuperAdmin} />}
    </section>
  );
}
