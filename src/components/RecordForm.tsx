import { createPortal } from 'react-dom';
import CampaignBalanceNote from './CampaignBalanceNote';
import AddressSuggest from './AddressSuggest';
import AddressBoxes from './AddressBoxes';
import { NewDonorDialog } from './DonorPicker';
import { useEffect, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { supabase, type Row } from '../lib/supabase';
import { clearLookups, DONATION_STATUSES, type Option } from '../lib/lookups';
import { allowedStatuses, PROCESSOR_FIELDS } from '../lib/donationRules';
import { dateTime, fromLocalInput, toLocalInput } from '../lib/format';
import { useAuth } from '../lib/auth';
import DateNote from './DateNote';
import SearchSelect from './SearchSelect';
import DonationActions from '../pages/DonationActions';
import { PayoutCheckActions } from '../pages/Checks';
import { ReceiptActions } from '../pages/Receipts';
import RecordHistory from './RecordHistory';

/** A payout's fields that lock once its check has printed (Moshe #20). */
const PAYOUT_LOCKED = ['amount', 'payee_id', 'payee'];

export interface Field {
  name: string;
  label: string;
  /** usaddress: a US address in Street / Apt / City / State / ZIP boxes, kept as one field (Shulim, 2026-11-25). */
  type?: 'text' | 'number' | 'textarea' | 'checkbox' | 'select' | 'search' | 'multi' | 'datetime' | 'date' | 'email' | 'usaddress';
  options?: Option[] | (() => Promise<Option[]>);
  required?: boolean;
  /** Free-text select: allow values not in the list. */
  freeText?: boolean;
  help?: string;
  /** Kept in a folded "Advanced / accounting" section (it opens when any of them has a value). */
  advanced?: boolean;
  /** Shown but can't be changed, and left out when saving. */
  readOnly?: boolean;
  /** Shown (and saved) only while this is true of what's typed in the form. */
  showIf?: (values: Row) => boolean;
  /** Groups the form into titled sections, in the order they first appear (layout only). */
  section?: string;
  /** Suggests US street addresses while typing (Azure Maps, through address-suggest), filling the box when one is picked (Shulim, 2026-11-25). */
  addressSuggest?: boolean;
  /** Checked before saving: a message stops the save and says what's wrong (the database checks too). */
  validate?: (value: any, values: Row) => string | null;
  /** How to make a new one from right here, without leaving this form. */
  create?: () => { noun: string; table: string; fields: Field[]; defaults?: Row; pk?: string };
}

interface Props {
  table: string;
  title: string;
  fields: Field[];
  record?: Row | null;
  defaults?: Row;
  /** Primary key column; defaults to "id". */
  pk?: string;
  onClose: () => void;
  onSaved: (row: Row) => void;
  /** Render inline instead of as a modal dialog. */
  inline?: boolean;
  allowDelete?: boolean;
  /** Bulk edit: hands back only the fields filled in, instead of saving a record. */
  onBulk?: (patch: Row) => void;
  bulkError?: string | null;
  /** Says what the button saves, e.g. "Save branding". */
  saveLabel?: string;
  /** A line under the title. */
  description?: string;
}

const NEW_OPTION = '__create_new__';

export default function RecordForm(p: Props) {
  const { isAdmin, canWork } = useAuth();
  const pk = p.pk ?? 'id';
  const isNew = !p.record;
  const [creating, setCreating] = useState<Field | null>(null);
  const [values, setValues] = useState<Row>(() => ({ ...p.defaults, ...p.record }));
  const [opts, setOpts] = useState<Record<string, Option[]>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Editing a donation: statuses follow the allowed steps, and a card-processed one keeps the processor's fields.
  const [processed, setProcessed] = useState(false);
  const donationEdit = p.table === 'donations' && !isNew && !p.onBulk;
  useEffect(() => {
    if (!donationEdit) return;
    supabase.rpc('donation_gateway', { p_donation: p.record!.id }).then(({ data }) => setProcessed(((data ?? []) as Row[]).length > 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A payout whose check has printed (or been emailed) keeps its amount and payee; void the check to change them
  // (Moshe #20). The database enforces it too.
  const [printedCheck, setPrintedCheck] = useState<number | null>(null);
  const payoutEdit = p.table === 'expenses' && !isNew && !p.onBulk;
  useEffect(() => {
    if (!payoutEdit) return;
    supabase.from('checks').select('check_number, printed_at, emailed_at').eq('expense_id', p.record!.id).in('status', ['outstanding', 'cleared'])
      .then(({ data }) => {
        const k = ((data ?? []) as Row[]).find(r => r.printed_at || r.emailed_at);
        setPrintedCheck(k ? Number(k.check_number) : null);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const fields: Field[] = payoutEdit ? p.fields.map(f => printedCheck != null && PAYOUT_LOCKED.includes(f.name)
    ? { ...f, readOnly: true, help: `Check #${printedCheck} has printed. Void the check to change this.` } : f)
    : !donationEdit ? p.fields : p.fields.map(f => {
    if (processed && PROCESSOR_FIELDS.includes(f.name)) return { ...f, readOnly: true, help: 'From the card processor' };
    if (f.name === 'status') {
      const ok = allowedStatuses(p.record!.status);
      return { ...f, options: DONATION_STATUSES.filter(o => ok.includes(o.value)) };
    }
    return f;
  });
  const shownFields = fields.filter(f => !f.showIf || f.showIf(values));

  const loadOptions = (fields: Field[]) => {
    for (const f of fields) {
      if (typeof f.options === 'function') {
        f.options().then(o => setOpts(prev => ({ ...prev, [f.name]: o }))).catch(e => setError(e.message));
      } else if (f.options) {
        setOpts(prev => ({ ...prev, [f.name]: f.options as Option[] }));
      }
    }
  };

  useEffect(() => {
    loadOptions(p.fields);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Admins can add anything from here; fundraisers can add a donor (through their own donor form).
  const createFor = (f: Field) => (f.create && (isAdmin || (canWork && f.create().table === 'donors')) ? { onCreate: () => setCreating(f), createLabel: f.create().noun } : {});

  // The new record is selected, and everything already typed in this form stays as it was.
  function created(f: Field, row: Row) {
    setCreating(null);
    clearLookups();
    loadOptions(p.fields);
    const id = row[f.create!().pk ?? 'id'];
    if (f.type === 'multi') set(f.name, [...(values[f.name] ?? []), id]);
    else set(f.name, id);
  }

  const set = (k: string, v: unknown) => setValues(prev => ({ ...prev, [k]: v }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (p.onBulk) {
      const patch: Row = {};
      for (const f of p.fields) {
        const v = values[f.name];
        if (v !== '' && v != null) patch[f.name] = f.type === 'number' ? Number(v) : v;
      }
      return p.onBulk(patch);
    }
    const data = await persist();
    if (data) {
      // A save can add or clear Task Sheet tasks (a check payout, for one); the sheet and its count update now.
      window.dispatchEvent(new Event('task-sheet-changed'));
      p.onSaved(data);
    }
  }

  /** Saves the form and returns the saved row (or null, with the error shown), without closing it. */
  async function persist(): Promise<Row | null> {
    setError(null);
    for (const f of fields) {
      if (!f.validate || f.readOnly || (f.showIf && !f.showIf(values))) continue;
      const problem = f.validate(values[f.name], values);
      if (problem) { setError(problem); return null; }
    }
    setSaving(true);
    const payload: Row = isNew ? { ...p.defaults } : {};
    for (const f of fields) {
      if (f.readOnly || (f.showIf && !f.showIf(values))) continue;
      let v = values[f.name];
      if (v === '' || v === undefined) v = null;
      if (f.type === 'number' && v != null) v = Number(v);
      if (f.type === 'checkbox') v = !!v;
      if (f.type === 'multi') v = v ?? [];
      payload[f.name] = v;
    }
    if (isNew && values[pk] != null && !(pk in payload)) payload[pk] = values[pk];
    const q = isNew
      ? supabase.from(p.table).insert(payload).select().single()
      : supabase.from(p.table).update(payload).eq(pk, p.record![pk]).select().single();
    const { data, error } = await q;
    setSaving(false);
    if (error) { setError(error.message); return null; }
    clearLookups();
    return data as Row;
  }

  async function remove() {
    if (!p.record || !confirm('Delete this record? It will be hidden everywhere but kept on file.')) return;
    const { error } = await supabase.from(p.table).delete().eq(pk, p.record[pk]);
    if (error) return setError(error.message);
    clearLookups();
    p.onSaved({ ...p.record, _deleted: true });
  }

  const nested = creating && (() => {
    const spec = creating.create!();
    if (spec.table === 'donors') return <NewDonorDialog onClose={() => setCreating(null)} onSaved={row => created(creating, row)} />;
    return (
      <RecordForm
        table={spec.table}
        pk={spec.pk}
        title={`New ${spec.noun}`}
        fields={spec.fields}
        defaults={spec.defaults}
        onClose={() => setCreating(null)}
        onSaved={row => created(creating, row)}
      />
    );
  })();

  const body = (
    <form className="record-form" onSubmit={submit}>
      <div className="form-head">
        <h2>{p.title}</h2>
        {!p.inline && <button type="button" className="icon-btn" title="Close" aria-label="Close" onClick={p.onClose}><X size={20} /></button>}
      </div>
      {p.description && <p className="muted small form-desc">{p.description}</p>}
      {donationEdit && processed && <p className="muted small">This payment went through the card processor, so its status, amount, method, fee and time can't be edited here. Use Refund or Void at Sola, or Retry for a failed charge.</p>}
      {(() => {
        const main = shownFields.filter(f => !f.advanced);
        if (!main.some(f => f.section)) return <div className="fields">{main.map(fieldBox)}</div>;
        // Sectioned layout: each section's inputs on a two-column grid, its checkboxes together on one line.
        const titles = [...new Set(main.filter(f => f.section).map(f => f.section!))];
        const loose = main.filter(f => !f.section);
        return (
          <>
            {titles.map(t => {
              const fs = main.filter(f => f.section === t);
              const boxes = fs.filter(f => f.type === 'checkbox');
              return (
                <fieldset key={t} className="form-section">
                  <legend>{t}</legend>
                  <div className="fields two">{fs.filter(f => f.type !== 'checkbox').map(fieldBox)}</div>
                  {boxes.length > 0 && <div className="form-checks">{boxes.map(fieldBox)}</div>}
                </fieldset>
              );
            })}
            {loose.length > 0 && <div className="fields">{loose.map(fieldBox)}</div>}
          </>
        );
      })()}
      {shownFields.some(f => f.advanced) && (
        <details className="help advanced-fields" open={shownFields.some(f => f.advanced && !isNew && values[f.name] != null && values[f.name] !== '' && values[f.name] !== false)}>
          <summary>Advanced / accounting</summary>
          <div className="fields">{shownFields.filter(f => f.advanced).map(fieldBox)}</div>
        </details>
      )}
      {p.table === 'expenses' && !p.onBulk && <CampaignBalanceNote campaignId={values.campaign_id} amount={values.amount} />}
      {(error || p.bulkError) && <div className="error">{error ?? p.bulkError}</div>}
      {p.onBulk && <p className="muted small">Only fields you fill in are changed. Everything else stays as it is on each transaction.</p>}
      {p.table === 'donations' && !isNew && !p.onBulk && isAdmin && <DonationActions record={p.record!} onDone={p.onSaved} />}
      {p.table === 'donations' && !isNew && !p.onBulk && isAdmin && <ReceiptActions donationId={p.record!.id} beforeIssue={async () => !!(await persist())} />}
      {p.table === 'expenses' && !isNew && !p.onBulk && isAdmin && <PayoutCheckActions record={p.record!} onDone={() => {}} />}
      {/* Who changed what (readiness #46). */}
      {(p.table === 'donations' || p.table === 'expenses' || p.table === 'transfers') && !isNew && !p.onBulk && p.record?.id && (
        <RecordHistory table={p.table} id={String(p.record.id)} />
      )}
      <div className="form-actions">
        {!isNew && p.allowDelete && p.table !== 'donations' && <button type="button" className="btn danger" onClick={remove}>Delete</button>}
        <div className="spacer" />
        {!p.inline && <button type="button" className="btn" onClick={p.onClose}>Cancel</button>}
        <button className="btn primary" disabled={saving}>{saving ? 'Saving…' : p.onBulk ? 'Review changes' : p.saveLabel ?? 'Save'}</button>
      </div>
    </form>
  );

  function fieldBox(f: Field) {
    // An address in separate boxes: its own group (each box has its own label), not one label around them all.
    if (f.type === 'usaddress' && !f.readOnly && !p.onBulk) {
      return (
        <div key={f.name} className="field wide address-field" role="group" aria-label={f.label}>
          <span>{f.label}{f.required && ' *'}</span>
          <AddressBoxes value={values[f.name]} onChange={v => set(f.name, v || null)} suggest={!!f.addressSuggest} />
          {f.help && <small className="muted">{f.help}</small>}
        </div>
      );
    }
    return (
      <label key={f.name} className={`field ${f.type === 'textarea' ? 'wide' : ''} ${f.type === 'checkbox' ? 'check' : ''}`}>
        <span>{f.label}{f.required && ' *'}</span>
        {renderInput(f)}
        {f.help && <small className="muted">{f.help}</small>}
      </label>
    );
  }

  function renderInput(f: Field) {
    const v = values[f.name];
    if (f.readOnly) {
      const shown = f.type === 'datetime' && v ? dateTime(v)
        : f.options && Array.isArray(f.options) ? (f.options.find(o => o.value === v)?.label ?? v)
        : (opts[f.name] ?? []).find(o => o.value === v)?.label ?? v;
      return <input value={shown ?? ''} disabled readOnly />;
    }
    switch (f.type) {
      case 'textarea':
        return <textarea rows={3} value={v ?? ''} onChange={e => set(f.name, e.target.value)} required={f.required} />;
      case 'checkbox':
        return <input type="checkbox" checked={!!v} onChange={e => set(f.name, e.target.checked)} />;
      case 'number':
        return <input type="number" step="0.01" value={v ?? ''} onChange={e => set(f.name, e.target.value)} required={f.required} />;
      case 'datetime':
        return <input type="datetime-local" value={v ? toLocalInput(v) : ''} onChange={e => set(f.name, e.target.value ? fromLocalInput(e.target.value) : null)} required={f.required} />;
      case 'date':
        return <><input type="date" value={v ?? ''} onChange={e => set(f.name, e.target.value)} required={f.required} /><DateNote date={v} /></>;
      case 'search':
        return <SearchSelect value={v ?? null} options={opts[f.name] ?? []} onChange={x => set(f.name, x)} required={f.required} {...createFor(f)} />;
      case 'select':
        if (f.freeText) {
          return (
            <>
              <input list={`dl-${f.name}`} value={v ?? ''} onChange={e => set(f.name, e.target.value)} required={f.required} />
              <datalist id={`dl-${f.name}`}>{(opts[f.name] ?? []).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</datalist>
            </>
          );
        }
        return (
          <select value={v ?? ''} required={f.required}
                  onChange={e => (e.target.value === NEW_OPTION ? setCreating(f) : set(f.name, e.target.value))}>
            <option value="">—</option>
            {((Array.isArray(f.options) ? f.options : opts[f.name]) ?? []).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            {/* A value the record already has that isn't on the list (an imported method, say) stays as it is. */}
            {v && !((Array.isArray(f.options) ? f.options : opts[f.name]) ?? []).some(o => o.value === v) && <option value={v}>{v} (not in the list)</option>}
            {f.create && isAdmin && <option value={NEW_OPTION}>+ Create new {f.create().noun}</option>}
          </select>
        );
      case 'multi': {
        const arr: string[] = v ?? [];
        return (
          <div className="multi">
            {arr.map(id => (
              <span key={id} className="chip">
                {(opts[f.name] ?? []).find(o => o.value === id)?.label ?? id}
                <button type="button" onClick={() => set(f.name, arr.filter(x => x !== id))}><X size={16} /></button>
              </span>
            ))}
            <SearchSelect value={null} options={(opts[f.name] ?? []).filter(o => !arr.includes(o.value))}
                          onChange={x => x && set(f.name, [...arr, x])} placeholder="Add…" {...createFor(f)} />
          </div>
        );
      }
      default:
        if (f.addressSuggest && !p.onBulk) return <AddressSuggest value={v ?? ''} onChange={x => set(f.name, x)} required={f.required} />;
        return <input type={f.type ?? 'text'} value={v ?? ''} onChange={e => set(f.name, e.target.value)} required={f.required} />;
    }
  }

  if (p.inline) return <div className="card">{body}{nested}</div>;
  // Drawn at the end of the page, like the other dialogs, so a form opened from another window (editing a voucher
  // from its details) lands on top of it instead of underneath (Moshe Henig, 2026-11-11).
  return createPortal(
    <div className="modal-back" onMouseDown={e => e.target === e.currentTarget && p.onClose()}>
      <div className="modal">{body}{nested}</div>
    </div>,
    document.body,
  );
}
