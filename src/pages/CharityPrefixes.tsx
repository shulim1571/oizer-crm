import { useState } from 'react';
import { DAF_PROGRAMS } from './PayMethods';
import { dateTime } from '../lib/format';
import { prefixProblem } from '../lib/charityPrefixes';
import { supabase, type Row } from '../lib/supabase';
import { useQuery } from '../lib/useQuery';

/**
 * Charity card prefixes (Shulim, 2026-12-27): the first digits of each charity card program's cards. The phone line
 * uses them to tell which charity card a caller has (option 2), and whether a card is a charity card at all (option 4).
 * Each organization keeps its own list; it starts with Matbia 8628, OJC 6900, Pledger 659997 and Donors Fund 659999.
 * Pledger and Donors Fund share 6599: six digits tell them apart, and the phone line asks when only four match. Admins see
 * it; the Super Admin changes it. A program is used only when the payment page takes it (Settings > Payments).
 */
export function CharityPrefixes({ canEdit }: { canEdit: boolean }) {
  const list = useQuery(async () => {
    const { data, error } = await supabase.rpc('charity_card_prefixes_list');
    if (error) throw error;
    return (data ?? []) as Row[];
  }, []);
  const [editing, setEditing] = useState<string | null>(null);
  const [prefix, setPrefix] = useState('');
  const [program, setProgram] = useState<string>(DAF_PROGRAMS[0]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function reset() { setEditing(null); setPrefix(''); setProgram(DAF_PROGRAMS[0]); setError(null); }
  function edit(r: Row) { setEditing(r.id); setPrefix(r.prefix); setProgram(r.program); setError(null); }

  async function save() {
    const problem = prefixProblem(prefix);
    if (problem) return setError(problem);
    setBusy(true); setError(null);
    const { error: e } = await supabase.rpc('save_charity_card_prefix', { p_id: editing, p_prefix: prefix.replace(/\s/g, ''), p_program: program });
    setBusy(false);
    if (e) return setError(e.message);
    reset();
    list.reload();
  }
  async function remove(r: Row) {
    if (!confirm(`Remove prefix ${r.prefix} (${r.program})? Phone callers with these cards will choose the program from a list instead.`)) return;
    const { error: e } = await supabase.rpc('delete_charity_card_prefix', { p_id: r.id });
    if (e) return setError(e.message);
    if (editing === r.id) reset();
    list.reload();
  }

  const rows = (list.data as Row[] | null) ?? [];
  return (
    <div className="settings-section card">
      <h3>Charity Card Prefixes</h3>
      <p className="muted small">The first 4 to 6 digits of each charity card program's cards. On the phone line they tell which charity card a
        caller has, and keep credit cards away from Sola. The longest matching prefix wins; when a card matches only the first four digits
        of longer prefixes (Pledger and Donors Fund both start with 6599), the caller is asked which.</p>
      <div className="table-card"><div className="table-wrap">
        <table className="grid">
          <thead><tr><th>Prefix</th><th>Program</th><th>Last changed</th>{canEdit && <th />}</tr></thead>
          <tbody>
            {list.loading && !rows.length && <tr><td colSpan={canEdit ? 4 : 3} className="muted">Loading…</td></tr>}
            {!list.loading && !rows.length && <tr><td colSpan={canEdit ? 4 : 3} className="muted">No prefixes yet. Callers choose the program from a list.</td></tr>}
            {rows.map(r => (
              <tr key={r.id} className={editing === r.id ? 'selected' : undefined}>
                <td><code>{r.prefix}</code></td>
                <td>{r.program}</td>
                <td>{dateTime(r.updated_at)}<div className="muted small">{r.updated_by}</div></td>
                {canEdit && <td className="row-actions">
                  <button type="button" className="btn small" onClick={() => edit(r)}>Edit</button>{' '}
                  <button type="button" className="btn small" onClick={() => remove(r)}>Remove</button>
                </td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div></div>
      {list.error && <div className="error">{String(list.error)}</div>}
      {canEdit && (
        <>
          <div className="fields two">
            <label className="field"><span>{editing ? 'Prefix' : 'New prefix'}</span>
              <input value={prefix} onChange={e => setPrefix(e.target.value)} inputMode="numeric" maxLength={8} placeholder="e.g. 6900" /></label>
            <label className="field"><span>Program</span>
              <select value={program} onChange={e => setProgram(e.target.value)}>{DAF_PROGRAMS.map(p => <option key={p}>{p}</option>)}</select></label>
          </div>
          {error && <div className="error">{error}</div>}
          <div className="form-actions"><div className="spacer" />
            {editing && <button type="button" className="btn" onClick={reset}>Cancel</button>}
            <button type="button" className="btn" disabled={busy || !prefix.trim()} onClick={save}>{busy ? 'Saving…' : editing ? 'Save prefix' : 'Add prefix'}</button>
          </div>
        </>
      )}
    </div>
  );
}
