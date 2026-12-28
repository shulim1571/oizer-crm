import { useEffect, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { Pill } from '../components/Pill';
import { useAuth } from '../lib/auth';
import { stripeKeyProblem } from '../lib/stripeBank';
import { supabase, type Row } from '../lib/supabase';
import { useQuery } from '../lib/useQuery';

/**
 * Settings > Payments > Stripe (Shulim, 2026-12-28): the organization's own Stripe keys. The secret key (encrypted,
 * write-only; also used by the donor phone line) and the publishable key, which is not a secret: the payment page uses
 * it for instant bank login on bank gifts from $651. Admins see the status; the Super Admin changes the keys.
 */
export function StripeKeys() {
  const { isSuperAdmin } = useAuth();
  const status = useQuery(async () => ((await supabase.rpc('stripe_web_status')).data ?? null) as Row | null, []);
  const s = status.data as Row | null | undefined;
  const [secret, setSecret] = useState('');
  const [publishable, setPublishable] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (s) setPublishable(s.publishable ?? ''); }, [s]);

  async function save() {
    const problem = stripeKeyProblem(secret, publishable);
    if (problem) return setMsg({ ok: false, text: problem });
    setBusy(true); setMsg(null);
    const { error } = await supabase.rpc('save_stripe_web_keys', { p_secret: secret.trim() || null, p_publishable: publishable.trim() });
    setBusy(false);
    if (error) return setMsg({ ok: false, text: error.message });
    setSecret('');
    setMsg({ ok: true, text: 'Saved.' });
    status.reload();
  }

  const min = Number(s?.bank_min ?? 651).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const ready = !!s?.secret_set && !!s?.publishable;
  return (
    <div className="panel-box">
      <h2><KeyRound size={16} aria-hidden="true" /> Stripe</h2>
      <p className="muted small">
        With both Stripe keys, bank gifts of {min} or more on the payment page offer <b>Instant bank login</b> (the donor logs in to their bank
        through Stripe), which lowers processing fees. Typing routing and account numbers through Sola stays available, and is the only way
        for smaller bank gifts. Bank payments must be turned on below.
      </p>
      <dl className="record-facts">
        <dt>Secret key</dt><dd>{status.loading ? <span className="muted">Checking…</span> : s?.secret_set ? <Pill tone="green">Set{s.mode ? `, ${s.mode} mode` : ''}</Pill> : <Pill tone="amber">Not set</Pill>}</dd>
        <dt>Publishable key</dt><dd>{status.loading ? <span className="muted">Checking…</span> : s?.publishable ? <code>{s.publishable}</code> : <Pill tone="amber">Not set</Pill>}</dd>
        <dt>Instant bank login</dt><dd>{ready ? <Pill tone="green">Offered from {min}</Pill> : <Pill>Off: Sola for all bank gifts</Pill>}</dd>
      </dl>
      {isSuperAdmin ? (
        <>
          <div className="fields">
            <label className="field wide"><span>Secret key</span>
              <input type="password" value={secret} onChange={e => setSecret(e.target.value)} autoComplete="new-password"
                placeholder={s?.secret_set ? 'On file. Type a new one to replace it' : 'sk_live_… or a restricted rk_live_… key'} />
              <small className="muted">Stored encrypted and never shown again. The same key the donor phone line uses.</small></label>
            <label className="field wide"><span>Publishable key</span>
              <input value={publishable} onChange={e => setPublishable(e.target.value)} autoComplete="off" placeholder="pk_live_…" />
              <small className="muted">Not a secret: the payment page uses it to open Stripe's bank login. Leave empty to turn instant bank login off.</small></label>
          </div>
          {msg && <div className={msg.ok ? 'notice' : 'error'}>{msg.text}</div>}
          <div className="form-actions"><div className="spacer" /><button type="button" className="btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save Stripe keys'}</button></div>
        </>
      ) : <p className="muted small">Only the Super Admin changes the Stripe keys.</p>}
    </div>
  );
}
