import { useEffect, useState } from 'react';
import { DEFAULT_NEAR_MILES, NEAR_MILES, STATE_CENTERS, readNear, readRegion, type Near, type Region } from '../../supabase/functions/_shared/azureMaps';
import { requestOrgId, supabase } from '../lib/supabase';

/** The organization setting for address suggestions' region (Shulim, 2026-11-25). */
export const ADDRESS_REGION_SETTING = 'address_region';
type Mode = 'off' | Region['mode'];

/** "NY, nj ct" into the known two-letter states, in the order typed, and the ones it doesn't know. */
export function parseStates(text: string): { states: string[]; unknown: string[] } {
  const words = text.split(/[\s,;/]+/).map(w => w.trim().toUpperCase()).filter(Boolean);
  return { states: [...new Set(words.filter(w => w in STATE_CENTERS))], unknown: words.filter(w => !(w in STATE_CENTERS)) };
}

/** Looks up a place's location for the nearby area (address-suggest, staff only); a message when it can't. */
async function findPlace(place: string): Promise<{ place?: { name: string; lat: number; lon: number }; error?: string }> {
  const { data, error } = await supabase.functions.invoke('address-suggest', { body: { org: requestOrgId(), place } });
  if (error) {
    let msg = 'Couldn\'t look that place up right now.';
    try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg; } catch { /* keep the plain message */ }
    return { error: msg };
  }
  return data as { place?: { name: string; lat: number; lon: number }; error?: string };
}

/**
 * Organization settings: where address suggestions come from (Shulim, 2026-11-25). Off (anywhere in the US), show the
 * chosen states first, or show only the chosen states. Nearby first (Moshe, 2026-12-01): the states rank in the order
 * listed, and an optional nearby area (a city and state, looked up once when saved) ranks addresses within a distance
 * of it ahead of everything else. Each organization sets its own. Saved when Save is pressed.
 */
export default function AddressRegionSetting({ orgId }: { orgId: string }) {
  const [mode, setMode] = useState<Mode>('off');
  const [text, setText] = useState('');
  const [nearText, setNearText] = useState('');
  const [near, setNear] = useState<Near | undefined>(undefined);
  const [miles, setMiles] = useState(DEFAULT_NEAR_MILES);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void supabase.from('settings').select('value').eq('key', ADDRESS_REGION_SETTING).maybeSingle().then(({ data }) => {
      const r = readRegion(data?.value);
      setMode(r?.mode ?? 'off');
      setText(r?.states.join(', ') ?? '');
      const n = readNear((data?.value as { near?: unknown } | null)?.near);
      setNear(n); setNearText(n?.name ?? ''); setMiles(n?.miles ?? DEFAULT_NEAR_MILES);
    });
  }, [orgId]);
  const changed = () => setSaved(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setSaved(false);
    const { states, unknown } = parseStates(text);
    if (mode !== 'off') {
      if (unknown.length) return setError(`Not a state: ${unknown.join(', ')}. Use two-letter states, for example NY, NJ.`);
      if (!states.length && !nearText.trim()) return setError('Name at least one state, for example NY, or a nearby area.');
    }
    setBusy(true);
    // The nearby area's location is looked up when its name changes; the same name keeps the location already saved.
    let nextNear: Near | undefined;
    if (mode !== 'off' && nearText.trim()) {
      if (near && near.name.toLowerCase() === nearText.trim().toLowerCase()) nextNear = { ...near, miles };
      else {
        const found = await findPlace(nearText.trim());
        if (!found.place) { setBusy(false); return setError(found.error ?? `Couldn't find "${nearText.trim()}".`); }
        nextNear = { ...found.place, miles };
      }
    }
    const value = mode === 'off' ? { mode: 'off', states, ...(near ? { near } : {}) } : { mode, states, ...(nextNear ? { near: nextNear } : {}) };
    const { error: err } = await supabase.from('settings').upsert({ org_id: orgId, key: ADDRESS_REGION_SETTING, value }, { onConflict: 'org_id,key' });
    setBusy(false);
    if (err) return setError(err.message);
    setText(states.join(', '));
    if (mode !== 'off') { setNear(nextNear); setNearText(nextNear?.name ?? ''); }
    setSaved(true);
  }

  return (
    <form className="settings-section card" onSubmit={save}>
      <h3>Address suggestions</h3>
      <p className="muted small">Where the suggestions under a donor's street come from: anywhere in the US, or your own area and states
        first, or only there. Addresses near your area come first, then your states in the order you list them.</p>
      <div className="fields two">
        <label className="field"><span>Region</span>
          <select value={mode} onChange={e => { setMode(e.target.value as Mode); changed(); }}>
            <option value="off">Anywhere in the US</option>
            <option value="prefer">Show these first</option>
            <option value="only">Only these states</option>
          </select>
        </label>
        <label className="field"><span>States, in order</span>
          <input value={text} onChange={e => { setText(e.target.value); changed(); }} placeholder="NY, NJ" disabled={mode === 'off'} />
        </label>
        <label className="field"><span>Nearby area first</span>
          <input value={nearText} onChange={e => { setNearText(e.target.value); changed(); }} placeholder="Brooklyn, NY" disabled={mode === 'off'} />
          {near && mode !== 'off' && nearText.trim().toLowerCase() === near.name.toLowerCase() && <small className="muted">Found: {near.name}</small>}
        </label>
        <label className="field"><span>Within</span>
          <select value={miles} onChange={e => { setMiles(Number(e.target.value)); changed(); }} disabled={mode === 'off' || !nearText.trim()}>
            {NEAR_MILES.map(m => <option key={m} value={m}>{m} miles</option>)}
          </select>
        </label>
      </div>
      {error && <div className="error">{error}</div>}
      <div className="form-actions">
        {saved && <span className="muted small">Saved.</span>}
        <div className="spacer" />
        <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save address suggestions'}</button>
      </div>
    </form>
  );
}
