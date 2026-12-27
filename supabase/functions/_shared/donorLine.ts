// Donor phone line (Shulim, 2026-12-16): the call, step by step. Twilio posts each step to the donate-line function,
// which hands it here with its dependencies, so the whole call can be tested without Twilio or Stripe.
//
//   start      the organization comes from the number called (or, when organizations share a number, its code)
//   campaign   the campaign number; then its team, if its page lists teams
//   amount     dollars (star for cents), or one of the page's amounts when it takes no other amount
//   cover      the processing fee, when the page offers it
//   freq       one time, or monthly / weekly / quarterly / yearly, then how many payments
//   fields     first and last name (spoken), phone, email (spoken, optional), street (spoken, optional), ZIP,
//              the page's own questions (a dedication and the like), and a message (spoken, optional)
//   review     everything read back; 1 to go on to paying, 2 to start over
//   method     how to pay (only what the campaign's page takes is offered):
//                1 credit or debit card: <Pay> takes it on Twilio's PCI account through the organization's Stripe Pay
//                  Connector and returns only a Stripe PaymentMethod id; the organization's Stripe key charges it
//                2 charity card: keyed in; its program is found from the organization's charity card prefixes
//                  (falling back to a menu), Visa/Mastercard/Amex/Discover numbers are turned away, and it goes to Sola
//                3 bank account (one time or recurring): the ACH authorization read out (1 to agree), then the account
//                  type, routing number (ABA checksum) and account number keyed in, held encrypted, and sent to Sola
//                4 not sure: only the first four digits (six when a prefix needs them); a charity card's prefix goes on
//                  to the rest of its number, anything else to <Pay> as a credit or debit card
//   paid       Stripe's or Sola's answer is recorded exactly like a web gift
//
// Payment card numbers, expiry dates and security codes never pass through here: Twilio sends them to Stripe. Only a
// card's first four to six digits are ever asked for outside <Pay> (option 4). Charity cards and bank accounts are
// keyed in in full, held encrypted between steps (donor_line_fund_put / donor_line_fund_take, read once) and sent
// straight to Sola. What's said on the call (names, email) is kept in donor_line_calls, not in URLs, and isn't logged.
import { charityCard, probe, type Prefix } from './charityCards.ts';
import { FUND_NEEDS, fundCardMessage, fundCvvOk, fundCvvProblem } from './fundCards.ts';
import { phoneGift } from './stripePay.ts';

/** Sola, for charity (DAF) cards and bank accounts: the same gateway and requests the web payment page uses. */
export const SOLA_GATEWAY = 'https://x1.cardknox.com/gatewayjson';
const SOLA_KEEP = ['xResult', 'xStatus', 'xError', 'xErrorCode', 'xRefNum', 'xAuthCode', 'xMaskedCardNumber', 'xMaskedAccountNumber', 'xCardType', 'xExp',
  'xAvsResult', 'xCvvResult', 'xBatch', 'xAuthAmount', 'xToken'];

export const MAX_PAY_TRIES = 3;
export const PAGE = 'donate-line';

// ---------------------------------------------------------------------------
// Speech and keypad
// ---------------------------------------------------------------------------
const esc = (t: string) => t.replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]!));
export const say = (t: string) => `<Say>${esc(t)}</Say>`;
export const twimlDoc = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;
/** Digits one by one, so "1001" isn't "one thousand and one". */
export const spell = (s: string) => s.split('').join(' ');
export const money = (n: number) => `$${n.toFixed(2)}`;

/** "36" or "36*50" (star for the decimal point) into dollars; null when it isn't an amount. */
export function parseAmount(digits: string): number | null {
  const m = /^(\d{1,7})(?:\*(\d{1,2}))?$/.exec(digits.trim());
  if (!m) return null;
  const n = Number(m[1]) + (m[2] ? Number(m[2].padEnd(2, '0')) / 100 : 0);
  return n > 0 ? Math.round(n * 100) / 100 : null;
}

/** "john dot smith at gmail dot com" into john.smith@gmail.com; null when it doesn't come out as an email address. */
export function emailFromSpeech(said: string): string | null {
  const t = said.toLowerCase()
    .replace(/\b(at sign|at)\b/g, '@').replace(/\b(dot|period|point)\b/g, '.')
    .replace(/\b(underscore)\b/g, '_').replace(/\b(dash|hyphen|minus)\b/g, '-')
    .replace(/[\s,]+/g, '').replace(/\.+$/, '');
  return /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(t) && t.length <= 200 ? t : null;
}
/** An email address read back so it can be checked: the name before the @ letter by letter, the domain by its parts
 *  (short ones spelled): "a v r a h a m dot c o h e n at example dot o r g". */
export function sayEmail(e: string): string {
  const [local, domain = ''] = e.split('@');
  const spellPart = (p: string) => p.split('.').map(x => spell(x).replace(/ _ /g, ' underscore ').replace(/ - /g, ' dash ')).join(' dot ');
  return `${spellPart(local)} at ${domain.split('.').map(p => (p.length <= 3 ? spell(p) : p)).join(' dot ')}`;
}
/** Spoken text tidied: trimmed, no trailing full stop, sensible length. */
export const cleanSpeech = (s: string, max = 120) => s.replace(/\s+/g, ' ').trim().replace(/[.?!]+$/, '').slice(0, max);
/** A spoken name, each word capitalized. */
export const nameCase = (s: string) => cleanSpeech(s, 80).toLowerCase().replace(/(^|[\s'-])\p{L}/gu, c => c.toUpperCase());

export function phoneDigits(s: string): string | null {
  const d = s.replace(/\D/g, '');
  if (d.length === 10) return d;
  if (d.length === 11 && d.startsWith('1')) return d.slice(1);
  return null;
}
const sayPhone = (d: string) => spell(d.slice(-10));

// ---------------------------------------------------------------------------
// TwiML pieces
// ---------------------------------------------------------------------------
const act = (step: string, extra = '') => `${PAGE}?step=${step}${extra}`.replace(/&/g, '&amp;');
export const keys = (step: string, prompt: string, o: { finish?: boolean; digits?: number; timeout?: number } = {}) =>
  `<Gather input="dtmf" ${o.digits ? `numDigits="${o.digits}"` : 'finishOnKey="#"'} timeout="${o.timeout ?? 8}" actionOnEmptyResult="true" action="${act(step)}">${say(prompt)}</Gather>`;
export const speech = (step: string, prompt: string) =>
  `<Gather input="speech dtmf" numDigits="1" speechTimeout="auto" timeout="6" language="en-US" actionOnEmptyResult="true" action="${act(step)}">${say(prompt)}</Gather>`;

/** <Pay> with the organization's Stripe Pay Connector: nothing is charged by Twilio (chargeAmount 0); the card goes to
 *  Stripe and comes back as a PaymentMethod id (tokenType "payment-method"), which the next step charges. The ZIP was
 *  asked already, so <Pay> doesn't ask again. */
export function payVerb(connector: string) {
  return `<Pay paymentConnector="${esc(connector)}" chargeAmount="0" tokenType="payment-method" currency="usd" postalCode="false" securityCode="true" `
    + `maxAttempts="2" timeout="8" validCardTypes="visa mastercard amex discover" description="Donation" language="en-US" action="${act('paid')}"/>`;
}

export interface Donor { first_name: string; last_name: string; phone: string; email?: string; street?: string; zip?: string; notes?: string; address?: string; country?: string }

// ---------------------------------------------------------------------------
// Twilio's signature
// ---------------------------------------------------------------------------
const toBase64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b)));
/** X-Twilio-Signature: HMAC-SHA1 of the URL Twilio called plus each form field's name and value, sorted by name. */
export async function twilioSignature(publicUrl: string, form: URLSearchParams, token: string): Promise<string> {
  const data = publicUrl + [...new Set(form.keys())].sort().map(k => form.getAll(k).map(v => k + v).join('')).join('');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(token), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  return toBase64(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)));
}
/** Compared in constant time. */
export function sameSignature(a: string, b: string) {
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

// ---------------------------------------------------------------------------
// The call
// ---------------------------------------------------------------------------
export interface Org { org_id: string; org_name: string; org_code: string | null; enabled: boolean; twilio_token: string; pay_connector: string | null; max_amount: number }
interface Field { key: string; label: string; kind: 'name' | 'phone' | 'email' | 'speech' | 'zip' | 'number' | 'date' | 'check'; required: boolean; custom?: boolean }
export interface State {
  org?: string; campaign?: string; campaign_name?: string; page?: Record<string, any>; teams?: { id: string; name: string }[];
  amount?: number; cover?: boolean; recurring?: { frequency: string; count: number | null } | null;
  donor: Donor; custom: Record<string, string>; field?: number; heard?: string; tries?: number;
  gateway?: { id: string; total: number; kind: 'sale' | 'save'; token?: string }; pay_tries?: number;
  /** What the campaign's page takes besides cards (Settings > Payments): charity cards by name, bank accounts; and
   *  the organization's charity card prefixes for those cards. */
  payments?: { daf: string[]; ach?: boolean; prefixes?: Prefix[] }; method?: 'card' | 'daf' | 'ach'; program?: string;
  /** A charity card's number is held (encrypted, donor_line_fund_put); lead_len: how many first digits are held. */
  card_ready?: boolean; lead_len?: number;
  /** The programs to choose from when only a card's first four digits matched (6599: Pledger or Donors Fund). */
  pick?: string[];
  /** The bank account's type (option 3). Its routing and account numbers are held encrypted, never here. */
  ach_type?: 'Checking' | 'Savings';
}
export interface Deps {
  rpc: (name: string, args: Record<string, unknown>) => Promise<any>;
  fetch: typeof fetch;
}
const FREQ: Record<string, string> = { '2': 'monthly', '3': 'weekly', '4': 'quarterly', '5': 'annually' };
const FREQ_WORD: Record<string, string> = { monthly: 'every month', weekly: 'every week', quarterly: 'every three months', annually: 'every year' };

/** The questions after the amount, in order: the web page's fields, then its own questions, then a message. */
export function fieldsFor(page: Record<string, any> | undefined): Field[] {
  const custom = ((page?.page?.custom_fields ?? []) as { name: string; type?: string; required?: boolean }[])
    .filter(f => f?.name)
    .map(f => ({ key: f.name, label: f.name, custom: true, required: !!f.required,
                 kind: (f.type === 'checkbox' ? 'check' : f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'speech') as Field['kind'] }));
  return [
    { key: 'first_name', label: 'first name', kind: 'name', required: true },
    { key: 'last_name', label: 'last name', kind: 'name', required: true },
    { key: 'phone', label: 'phone number', kind: 'phone', required: true },
    { key: 'email', label: 'email address', kind: 'email', required: false },
    { key: 'street', label: 'street address', kind: 'speech', required: false },
    { key: 'zip', label: 'ZIP code', kind: 'zip', required: true },
    ...custom,
    { key: 'notes', label: 'message or dedication', kind: 'speech', required: false },
  ];
}

const valueOf = (s: State, f: Field) => (f.custom ? s.custom[f.key] : (s.donor as unknown as Record<string, string | undefined>)[f.key]) ?? '';
function setValue(s: State, f: Field, v: string) {
  if (f.custom) s.custom[f.key] = v; else (s.donor as unknown as Record<string, string>)[f.key] = v;
}
const spoken = (f: Field, v: string) => (f.kind === 'email' ? sayEmail(v) : f.kind === 'phone' || f.kind === 'zip' ? spell(v) : f.kind === 'check' ? (v === 'true' ? 'yes' : 'no') : v);

/** The question for a field. */
function ask(s: State, f: Field, callerLast4: string, lead = ''): string {
  const skip = f.required ? '' : f.kind === 'number' || f.kind === 'date' ? ' To skip, just press pound.' : ' To skip, press 1.';
  switch (f.kind) {
    case 'name': return speech('heard', `${lead}Please say your ${f.label}.`);
    case 'email': return speech('heard', `${lead}To get your receipt by email, say your email address.${skip}`);
    case 'speech': return speech('heard', `${lead}Please say your ${f.label}.${skip}`);
    case 'phone': return keys('field', `${lead}${callerLast4 ? `To use the number you're calling from, ending in ${spell(callerLast4)}, press 1, then pound. ` : ''}Or enter your phone number with the area code, then press pound.`);
    case 'zip': return keys('field', `${lead}Enter your five digit ZIP code, then press pound.`);
    case 'number': return keys('field', `${lead}For ${f.label}, enter a number, then press pound.${skip}`);
    case 'date': return keys('field', `${lead}For ${f.label}, enter the date as two digits for the month, two for the day and four for the year, then press pound.${skip}`);
    case 'check': return keys('field', `${lead}${f.label}: press 1 for yes, or 2 for no.`, { digits: 1 });
  }
}

/** Everything read back before the card. */
export function review(s: State): string {
  const parts = [
    `You're giving ${money(s.amount!)}${s.recurring ? ` ${FREQ_WORD[s.recurring.frequency]}${s.recurring.count ? `, ${s.recurring.count} payments` : ', until you cancel'}` : ', one time'}`
      + `${s.cover ? ', plus the processing fee' : ''}, to campaign ${spell(s.campaign!)}, ${s.campaign_name}.`,
    `Name: ${s.donor.first_name} ${s.donor.last_name}.`,
    `Phone: ${sayPhone(s.donor.phone)}.`,
    s.donor.email ? `Email: ${sayEmail(s.donor.email)}.` : '',
    s.donor.street ? `Street: ${s.donor.street}.` : '',
    `ZIP code: ${spell(s.donor.zip ?? '')}.`,
    ...fieldsFor(s.page).filter(f => f.custom && s.custom[f.key]).map(f => `${f.label}: ${spoken(f, s.custom[f.key])}.`),
    s.donor.notes ? `Message: ${s.donor.notes}.` : '',
  ];
  return keys('review', `${parts.filter(Boolean).join(' ')} To confirm and enter your card, press 1. To start over, press 2.`, { digits: 1, timeout: 10 });
}

export interface Reply { status: number; body: string }
const ok = (body: string): Reply => ({ status: 200, body: twimlDoc(body) });
const bye = (t: string): Reply => ok(say(t) + '<Hangup/>');

/**
 * One step of a call. `publicUrl` is the address exactly as Twilio called it (for the signature). Returns TwiML.
 */
export async function handle(publicUrl: string, form: URLSearchParams, signature: string | null, deps: Deps): Promise<Reply> {
  const url = new URL(publicUrl);
  const step = url.searchParams.get('step') ?? 'start';
  const call = form.get('CallSid') ?? '';
  if (!/^CA[0-9a-fA-F]{32}$/.test(call) || !signature) return { status: 401, body: 'Unauthorized' };
  // Only organizations answering at this number, and only those whose Twilio token signed this request.
  const candidates = (await deps.rpc('donor_line_orgs', { p_to: form.get('To') ?? '' }) ?? []) as Org[];
  const signed: Org[] = [];
  for (const o of candidates) if (o.twilio_token && sameSignature(await twilioSignature(publicUrl, form, o.twilio_token), signature)) signed.push(o);
  if (!signed.length) return { status: 401, body: 'Unauthorized' };

  const from = form.get('From') ?? '';
  const callerDigits = phoneDigits(from) ?? '';
  const saved = await deps.rpc('donor_line_get', { p_call: call }) as { org_id: string | null; state: State } | null;
  const s: State = saved?.state && Object.keys(saved.state).length ? saved.state : { donor: { first_name: '', last_name: '', phone: '' }, custom: {} };
  s.donor ??= { first_name: '', last_name: '', phone: '' }; s.custom ??= {};
  const put = (org: string | null) => deps.rpc('donor_line_put', { p_call: call, p_org: org, p_caller: from || null, p_state: s });
  const end = async (r: Reply) => { await deps.rpc('donor_line_end', { p_call: call }).catch(() => null); return r; };

  // Which organization: fixed once chosen; the request must be signed by that organization's token.
  let org: Org | undefined = saved?.org_id ? signed.find(o => o.org_id === saved.org_id) : undefined;
  if (saved?.org_id && !org) return { status: 401, body: 'Unauthorized' };
  const live = signed.filter(o => o.enabled);
  if (!org) {
    if (!live.length) return ok('<Reject/>');
    if (live.length === 1) org = live[0];
    else if (step === 'org') org = live.find(o => o.org_code === (form.get('Digits') ?? '').trim());
    if (!org) {
      await put(null);
      return ok(keys('org', `${step === 'org' ? "That code isn't on file. " : 'Welcome. '}Enter the organization's code, then press pound.`));
    }
    s.org = org.org_id;
  }
  if (!org.enabled || !org.pay_connector) return end(bye("This donation line isn't taking calls right now. Goodbye."));
  const o = org;
  const digits = (form.get('Digits') ?? '').trim();
  const said = cleanSpeech(form.get('SpeechResult') ?? '', 300);
  const askCampaign = (lead = '') => keys('campaign', `${lead}Please enter the campaign number, then press pound.`);
  const fields = () => fieldsFor(s.page);
  const nextField = async (from: number, lead = ''): Promise<Reply> => {
    s.field = from; s.heard = undefined; s.tries = 0;
    await put(o.org_id);
    const f = fields()[from];
    return ok(f ? ask(s, f, callerDigits.slice(-4), lead) : review(s));
  };
  const loadPage = async (id: string) => {
    const p = await deps.rpc('public_give_page', { p_org: o.org_id, p_campaign: id }) as Record<string, any> | null;
    return p && p.payments?.ready ? p : null;
  };
  const amountQuestion = (lead = '') => {
    const p = s.page?.page ?? {};
    if (p.allow_other === false && Array.isArray(p.presets) && p.presets.length)
      return keys('amount', `${lead}${(p.presets as number[]).slice(0, 9).map((a, i) => `For ${money(Number(a))}, press ${i + 1}.`).join(' ')}`, { digits: 1 });
    return keys('amount', `${lead}Enter the amount in dollars, then press pound. For cents, press star between the dollars and the cents.`);
  };
  /** What the page takes, and the organization's prefixes for the charity cards it takes. */
  const paymentsOf = async (p: Record<string, any>): Promise<NonNullable<State['payments']>> => {
    const daf = Array.isArray(p.payments?.daf) ? (p.payments.daf as string[]).filter(x => FUND_NEEDS[x]) : [];
    const prefixes = daf.length
      ? ((await deps.rpc('donor_line_prefixes', { p_org: o.org_id }).catch(() => null) ?? []) as Prefix[]).filter(x => daf.includes(x.program) && /^\d{4,6}$/.test(x.prefix))
      : [];
    return { daf, ach: p.payments?.ach === true, prefixes };
  };
  const freqQuestion = (lead = '') => keys('freq', `${lead}For a one time gift, press 1. Monthly, press 2. Weekly, press 3. Every three months, press 4. Every year, press 5.`, { digits: 1 });

  /** Asks again after a wrong entry; after three, the card parts held so far are dropped and the call ends. */
  const retry = async (next: string, prompt: string, digitCount?: number): Promise<Reply> => {
    s.tries = (s.tries ?? 0) + 1;
    await put(o.org_id);
    if (s.tries >= 3) {
      await deps.rpc('donor_line_fund_take', { p_call: call }).catch(() => null);
      return end(bye('Sorry, we can\'t take that by phone right now. Please call the office. Goodbye.'));
    }
    return ok(keys(next, prompt, digitCount ? { digits: digitCount, timeout: 10 } : { timeout: 15 }));
  };

  switch (step) {
    case 'start':
    case 'org':
      await put(o.org_id);
      return ok(say(`Thank you for calling the ${o.org_name} donation line.`) + askCampaign());

    case 'campaign': {
      if (!/^\d{1,10}$/.test(digits)) return ok(askCampaign("That isn't a campaign number. "));
      const p = await loadPage(digits);
      if (!p) return ok(askCampaign("That campaign isn't taking donations by phone. "));
      s.campaign = digits; s.campaign_name = String(p.campaign?.name ?? ''); s.page = { page: p.page }; s.teams = (p.teams ?? []).slice(0, 9);
      s.payments = await paymentsOf(p);
      await put(o.org_id);
      if (s.teams!.length) {
        return ok(keys('team', `Campaign ${spell(digits)}, ${s.campaign_name}. To give to the whole campaign, press 0. `
          + s.teams!.map((t, i) => `For the team ${t.name}, press ${i + 1}.`).join(' '), { digits: 1 }));
      }
      return ok(say(`Campaign ${spell(digits)}, ${s.campaign_name}.`) + amountQuestion());
    }

    case 'team': {
      const n = Number(digits);
      if (digits !== '0') {
        const t = Number.isInteger(n) && n >= 1 ? s.teams?.[n - 1] : undefined;
        const p = t ? await loadPage(t.id) : null;
        if (!t || !p) return ok(askCampaign("That isn't one of the teams. "));
        s.campaign = t.id; s.campaign_name = t.name; s.page = { page: p.page };
        s.payments = await paymentsOf(p);
      }
      await put(o.org_id);
      return ok(amountQuestion());
    }

    case 'amount': {
      const p = s.page?.page ?? {};
      let a: number | null;
      if (p.allow_other === false && Array.isArray(p.presets) && p.presets.length) a = Number(p.presets[Number(digits) - 1]) || null;
      else a = parseAmount(digits);
      if (!a) return ok(amountQuestion("That isn't an amount. "));
      if (p.min != null && a < Number(p.min)) return ok(amountQuestion(`The smallest gift is ${money(Number(p.min))}. `));
      if (a > Number(o.max_amount)) return ok(amountQuestion(`By phone, the largest gift is ${money(Number(o.max_amount))}. `));
      s.amount = a;
      await put(o.org_id);
      if (p.cover_fee) return ok(keys('cover', `${money(a)}. To add the processing fee, so all of your gift reaches the campaign, press 1. Otherwise, press 2.`, { digits: 1 }));
      return ok(say(`${money(a)}.`) + freqQuestion());
    }

    case 'cover':
      if (digits !== '1' && digits !== '2') return ok(keys('cover', 'Press 1 to add the processing fee, or 2 for no.', { digits: 1 }));
      s.cover = digits === '1';
      await put(o.org_id);
      return ok(freqQuestion());

    case 'freq':
      if (digits === '1') { s.recurring = null; return nextField(0); }
      if (!FREQ[digits]) return ok(freqQuestion("That isn't one of the choices. "));
      s.recurring = { frequency: FREQ[digits], count: null };
      await put(o.org_id);
      return ok(keys('count', 'How many payments? Enter a number from 2 to 520, then press pound. To keep giving until you cancel, just press pound.'));

    case 'count': {
      if (!s.recurring) return ok(freqQuestion());
      if (digits) {
        const n = Number(digits);
        if (!/^\d{1,3}$/.test(digits) || n < 2 || n > 520) return ok(keys('count', 'Enter a number from 2 to 520, then press pound, or just press pound to give until you cancel.'));
        s.recurring.count = n;
      }
      return nextField(0);
    }

    // A spoken answer: read back to confirm. Pound skips an optional one.
    case 'heard': {
      const f = fields()[s.field ?? 0];
      if (!f) return ok(review(s));
      if (!said) {
        if (!f.required && digits === '1') return nextField((s.field ?? 0) + 1);
        s.tries = (s.tries ?? 0) + 1;
        await put(o.org_id);
        if (!f.required && s.tries >= 2) return nextField((s.field ?? 0) + 1);
        if (s.tries >= 3) return end(bye("Sorry, we didn't catch that. Please call again, or call the office. Goodbye."));
        return ok(ask(s, f, callerDigits.slice(-4), "Sorry, we didn't catch that. "));
      }
      const v = f.kind === 'email' ? emailFromSpeech(said) : f.kind === 'name' ? nameCase(said) : cleanSpeech(said, f.key === 'notes' ? 300 : 120);
      if (!v) {
        s.tries = (s.tries ?? 0) + 1;
        await put(o.org_id);
        if (s.tries >= 3) return nextField((s.field ?? 0) + 1, "We'll skip the email. ");
        return ok(ask(s, f, callerDigits.slice(-4), "That didn't sound like an email address. Please say it again, for example, name at example dot com. "));
      }
      s.heard = v;
      await put(o.org_id);
      return ok(keys('confirm', `We heard: ${spoken(f, v)}. If that's right, press 1. To say it again, press 2.`, { digits: 1 }));
    }

    case 'confirm': {
      const f = fields()[s.field ?? 0];
      if (!f) return ok(review(s));
      if (digits === '1' && s.heard) { setValue(s, f, s.heard); return nextField((s.field ?? 0) + 1); }
      s.tries = (s.tries ?? 0) + 1; s.heard = undefined;
      await put(o.org_id);
      if (s.tries >= 3) return end(bye('Sorry, we can\'t take this by phone right now. Please call the office. Goodbye.'));
      return ok(ask(s, f, callerDigits.slice(-4)));
    }

    // A keypad answer.
    case 'field': {
      const f = fields()[s.field ?? 0];
      if (!f) return ok(review(s));
      let v: string | null = null;
      if (f.kind === 'phone') v = digits === '1' && callerDigits ? callerDigits : phoneDigits(digits);
      else if (f.kind === 'zip') v = /^\d{5}$/.test(digits) ? digits : null;
      else if (f.kind === 'number') v = digits === '' && !f.required ? '' : /^\d{1,9}$/.test(digits) ? digits : null;
      else if (f.kind === 'date') {
        const m = /^(\d{2})(\d{2})(\d{4})$/.exec(digits);
        const d = m ? new Date(`${m[3]}-${m[1]}-${m[2]}T12:00:00Z`) : null;
        v = digits === '' && !f.required ? '' : d && !Number.isNaN(d.getTime()) && d.getUTCMonth() + 1 === Number(m![1]) ? `${m![3]}-${m![1]}-${m![2]}` : null;
      } else if (f.kind === 'check') v = digits === '1' ? 'true' : digits === '2' ? 'false' : null;
      if (v === null) {
        s.tries = (s.tries ?? 0) + 1;
        await put(o.org_id);
        if (s.tries >= 3) return end(bye('Sorry, we can\'t take this by phone right now. Please call the office. Goodbye.'));
        return ok(ask(s, f, callerDigits.slice(-4), "That didn't work. "));
      }
      if (v !== '') setValue(s, f, v);
      return nextField((s.field ?? 0) + 1);
    }

    case 'review':
      if (digits === '2') {
        Object.assign(s, { campaign: undefined, amount: undefined, cover: undefined, recurring: undefined, custom: {}, field: undefined,
                           donor: { first_name: '', last_name: '', phone: '' } });
        await put(o.org_id);
        return ok(askCampaign("Let's start over. "));
      }
      if (digits !== '1') return ok(review(s));
      return chooseMethod(s, o, call, deps, put, end);

    // How to pay: 1 card (<Pay> to Stripe), 2 charity card (Sola), 3 bank account (keyed in, Sola), 4 not sure.
    case 'method':
      if (digits === '1') return pay(s, o, call, deps, put, end);
      if (digits === '2' && s.payments?.daf.length) return askFundNumber(s, o, put);
      if (digits === '3' && achOffered(s)) {
        s.tries = 0; await put(o.org_id);
        return ok(achTypeQuestion());
      }
      if (digits === '4' && unsureOffered(s)) {
        s.tries = 0; s.program = undefined; s.card_ready = false;
        await deps.rpc('donor_line_fund_take', { p_call: call }).catch(() => null);
        await put(o.org_id);
        return ok(keys('probe', 'Enter only the first four digits of your card.', { digits: 4, timeout: 10 }));
      }
      return chooseMethod(s, o, call, deps, put, end, "That isn't one of the choices. ");

    // Option 2: the whole charity card number. Its prefix names the program; a payment card's number is turned away
    // (and not kept). ("fundcard" is the same step under its earlier name.)
    case 'dafnum':
    case 'fundcard': {
      if (!/^\d{8,19}$/.test(digits)) return retry('dafnum', "That isn't a card number. Enter the charity card number, then press pound.");
      const c = charityCard(digits, s.payments?.prefixes ?? []);
      if ('network' in c) {
        s.program = undefined; s.tries = 0;
        await put(o.org_id);
        return chooseMethod(s, o, call, deps, put, end, `That's a ${c.network} card number, not a charity card. `);
      }
      await deps.rpc('donor_line_fund_put', { p_call: call, p_part: { card: digits } });
      s.card_ready = true; s.tries = 0;
      if ('program' in c) s.program = c.program;
      // Only its first four digits match (6599): Pledger or Donors Fund. Not on the list at all: with one charity card
      // taken, it's that one; otherwise the caller says which.
      const shared = 'candidates' in c ? c.candidates.filter(x => s.payments?.daf.includes(x)) : [];
      if (!('program' in c) && shared.length) { s.program = shared.length === 1 ? shared[0] : undefined; s.pick = shared.length > 1 ? shared : undefined; }
      await put(o.org_id);
      return s.program ? fundNext(s, o, call, deps, put, end) : fundMenu(s, o, put);
    }

    case 'fund': {
      const program = (s.pick ?? s.payments?.daf)?.[Number(digits) - 1];
      if (!program) return fundMenu(s, o, put, "That isn't one of the choices. ");
      s.program = program; s.pick = undefined;
      await put(o.org_id);
      if (s.card_ready) return fundNext(s, o, call, deps, put, end);
      return ok(keys('dafnum', `Enter the ${program} card number, then press pound.`, { timeout: 15 }));
    }

    case 'fundexp':
    case 'fundcvv':
      return fundStep(step, s, o, digits, call, deps, put, end);

    // Option 4: the first four digits only. A charity card's prefix: on to the rest of its number. Anything else is
    // a credit or debit card, entered through <Pay>. Never more than six digits before the card is known.
    case 'probe': {
      if (!/^\d{4}$/.test(digits)) return retry('probe', 'Enter only the first four digits of your card.', 4);
      const r = probe(digits, s.payments?.prefixes ?? []);
      if ('none' in r) return pay(s, o, call, deps, put, end, "That's a credit or debit card. ");
      await deps.rpc('donor_line_fund_put', { p_call: call, p_part: { lead: digits } });
      s.lead_len = 4; s.tries = 0;
      if ('program' in r) { s.program = r.program; await put(o.org_id); return ok(askRest(s)); }
      if ('ask' in r) { s.pick = r.ask.slice(0, 8); await put(o.org_id); return ok(pickQuestion(s.pick)); }
      await put(o.org_id);
      return ok(keys('probe2', `Now enter the next ${r.more === 1 ? 'digit' : `${r.more} digits`} of your card.`, { digits: r.more, timeout: 10 }));
    }

    case 'probe2': {
      const held = await deps.rpc('donor_line_fund_take', { p_call: call }) as { lead?: string } | null;
      const lead = held?.lead ?? '';
      if (!/^\d{4,5}$/.test(lead) || !/^\d{1,2}$/.test(digits) || lead.length + digits.length > 6) {
        s.lead_len = undefined; await put(o.org_id);
        return ok(keys('probe', "Let's try that again. Enter only the first four digits of your card.", { digits: 4, timeout: 10 }));
      }
      const r = probe(lead + digits, s.payments?.prefixes ?? []);
      // Only the first four digits match (6599): which charity card, or a credit or debit card. The six digits stay held.
      if ('ask' in r) {
        await deps.rpc('donor_line_fund_put', { p_call: call, p_part: { lead: lead + digits } });
        s.pick = r.ask.slice(0, 8); s.lead_len = lead.length + digits.length; s.tries = 0;
        await put(o.org_id);
        return ok(pickQuestion(s.pick));
      }
      if (!('program' in r)) { s.lead_len = undefined; return pay(s, o, call, deps, put, end, "That's a credit or debit card. "); }
      await deps.rpc('donor_line_fund_put', { p_call: call, p_part: { lead: lead + digits } });
      s.program = r.program; s.lead_len = lead.length + digits.length; s.tries = 0;
      await put(o.org_id);
      return ok(askRest(s));
    }

    case 'probepick': {
      const list = s.pick ?? [];
      const n = Number(digits);
      if (Number.isInteger(n) && n === list.length + 1) {
        // A credit or debit card: the digits held are dropped, and <Pay> takes the card.
        await deps.rpc('donor_line_fund_take', { p_call: call }).catch(() => null);
        s.pick = undefined; s.lead_len = undefined;
        return pay(s, o, call, deps, put, end);
      }
      const program = Number.isInteger(n) && n >= 1 ? list[n - 1] : undefined;
      if (!program) return retry('probepick', pickQuestionText(list, "That isn't one of the choices. "), 1);
      s.program = program; s.pick = undefined; s.tries = 0;
      await put(o.org_id);
      return ok(askRest(s));
    }

    // The rest of a charity card's number, after the first digits keyed in at option 4.
    case 'fundrest': {
      const held = await deps.rpc('donor_line_fund_take', { p_call: call }) as { lead?: string } | null;
      const lead = held?.lead ?? '';
      if (!/^\d{4,6}$/.test(lead) || !s.program) return askFundNumber(s, o, put);
      const number = lead + digits;
      if (!/^\d{2,15}$/.test(digits) || !/^\d{8,19}$/.test(number)) {
        await deps.rpc('donor_line_fund_put', { p_call: call, p_part: { lead } });
        return retry('fundrest', `That didn't work. ${restPrompt(s.program, lead.length)}`);
      }
      await deps.rpc('donor_line_fund_put', { p_call: call, p_part: { card: number } });
      s.card_ready = true; s.lead_len = undefined; s.tries = 0;
      await put(o.org_id);
      return fundNext(s, o, call, deps, put, end);
    }

    // Option 3: a bank account. Its type, the authorization (read out; 1 to agree), then the routing and account
    // numbers by keypad, held encrypted between steps (never in the call's answers), then straight to Sola.
    case 'achtype': {
      const t = ACH_TYPES[digits];
      if (!t) return retry('achtype', achTypeQuestionText("That isn't one of the choices. "), 1);
      s.ach_type = t; s.tries = 0;
      await deps.rpc('donor_line_fund_take', { p_call: call }).catch(() => null);
      await put(o.org_id);
      return ok(await achWording(s, o, deps));
    }

    case 'achok':
      if (digits === '1') { s.tries = 0; await put(o.org_id); return ok(routingQuestion()); }
      if (digits === '2') return chooseMethod(s, o, call, deps, put, end);
      return ok(await achWording(s, o, deps, "That isn't one of the choices. "));

    case 'achrouting':
      if (!routingOk(digits)) return retry('achrouting', "That isn't a routing number. Enter the nine digit routing number, then press pound.");
      await deps.rpc('donor_line_fund_put', { p_call: call, p_part: { routing: digits } });
      s.tries = 0; await put(o.org_id);
      return ok(accountQuestion());

    case 'achaccount':
      if (!/^\d{4,17}$/.test(digits)) return retry('achaccount', "That isn't an account number. Enter the account number, then press pound.");
      await deps.rpc('donor_line_fund_put', { p_call: call, p_part: { account: digits } });
      s.tries = 0; await put(o.org_id);
      return bankGift(s, o, call, deps, put, end);

    case 'paid':
      return paid(s, o, form, deps, put, end);

    case 'receipt':
      return end(bye(await receipt(s, digits, deps)));

    case 'again':
      if (digits === '1' && (s.pay_tries ?? 0) < MAX_PAY_TRIES) return chooseMethod(s, o, call, deps, put, end);
      return end(bye('Thank you for calling. Goodbye.'));
  }
  return ok(askCampaign());
}

const donorFor = (s: State): Donor => ({
  ...s.donor, country: 'USA', address: [s.donor.street, s.donor.zip].filter(Boolean).join(', ') || undefined,
});

/** The gift, opened with the campaign page's rules and the way of paying. */
const begin = (s: State, o: Org, call: string, deps: Deps, method: 'card' | 'daf', program: string | null = null) =>
  deps.rpc('donor_line_begin_method', {
    p_org: o.org_id, p_call: call, p_campaign: s.campaign, p_amount: s.amount, p_cover_fee: !!s.cover,
    p_donor: donorFor(s), p_custom: s.custom, p_recurring: s.recurring ? { frequency: s.recurring.frequency, count: s.recurring.count } : null,
    p_method: method, p_program: program,
  }) as Promise<{ id: string; total: number; kind: 'sale' | 'save'; token?: string }>;

/** Bank accounts: whenever the page takes them, one time or recurring; no email needed. */
const achOffered = (s: State) => !!s.payments?.ach;
/** "Not sure": when the page takes charity cards and the organization has prefixes for them. */
const unsureOffered = (s: State) => !!s.payments?.daf.length && !!s.payments.prefixes?.length;

/** How to pay: only what the page takes. With nothing but cards, straight to the card. */
async function chooseMethod(s: State, o: Org, call: string, deps: Deps, put: (o: string | null) => Promise<unknown>, end: (r: Reply) => Promise<Reply>, lead = ''): Promise<Reply> {
  const choices = [
    s.payments?.daf.length ? `To pay with a charity card, such as ${s.payments.daf.join(' or ')}, press 2.` : '',
    achOffered(s) ? 'To pay from a bank account, press 3.' : '',
    unsureOffered(s) ? "If you're not sure whether your card is a credit card or a charity card, press 4." : '',
  ].filter(Boolean);
  if (!choices.length) return pay(s, o, call, deps, put, end, lead);
  return ok(keys('method', `${lead}To pay by credit or debit card, press 1. ${choices.join(' ')}`, { digits: 1 }));
}

/** Option 2: the charity card's number first; its prefix says which program it is. */
async function askFundNumber(s: State, o: Org, put: (o: string | null) => Promise<unknown>): Promise<Reply> {
  const list = s.payments?.daf ?? [];
  s.program = list.length === 1 ? list[0] : undefined; s.card_ready = false; s.lead_len = undefined; s.tries = 0;
  await put(o.org_id);
  return ok(keys('dafnum', `Enter your ${s.program ?? 'charity'} card number, then press pound.`, { timeout: 15 }));
}

const restPrompt = (program: string, n: number) => `Enter the rest of the ${program} card number, after the first ${n === 4 ? 'four' : n === 5 ? 'five' : 'six'} digits, then press pound.`;
const askRest = (s: State) => keys('fundrest', `That's a ${s.program} card. ${restPrompt(s.program!, s.lead_len ?? 4)}`, { timeout: 15 });

/** After a charity card's number: its expiry and CVV when the fund asks for them, then the gift. */
function fundNext(s: State, o: Org, call: string, deps: Deps, put: (o: string | null) => Promise<unknown>, end: (r: Reply) => Promise<Reply>): Promise<Reply> | Reply {
  const program = s.program ?? '';
  const need = FUND_NEEDS[program];
  if (!need) return chooseMethod(s, o, call, deps, put, end);
  if (need.exp) return ok(keys('fundexp', `Enter the ${program} card's expiry date as four digits, two for the month and two for the year, then press pound.`, { timeout: 15 }));
  if (need.cvv) return ok(keys('fundcvv', `${fundCvvProblem(program).replace('Enter the CVV.', `Enter the ${program} card's CVV.`)} Then press pound.`, { timeout: 15 }));
  return fundGift(s, o, call, deps, put, end);
}

/** Option 4, when only the first four digits matched: which of these charity cards, or a credit or debit card. */
const pickQuestionText = (list: string[], lead = '') =>
  `${lead}${list.map((p, i) => `For a ${p} card, press ${i + 1}.`).join(' ')} For a credit or debit card, press ${list.length + 1}.`;
const pickQuestion = (list: string[]) => keys('probepick', pickQuestionText(list), { digits: 1, timeout: 10 });

/** Which charity card, when its prefix didn't say (just the ones sharing its first four digits, when that's known);
 *  with only one, no question. */
async function fundMenu(s: State, o: Org, put: (o: string | null) => Promise<unknown>, lead = ''): Promise<Reply> {
  const list = s.pick ?? s.payments?.daf ?? [];
  if (list.length === 1) {
    s.program = list[0];
    await put(o.org_id);
    return ok(keys('dafnum', `${lead}Enter the ${list[0]} card number, then press pound.`, { timeout: 15 }));
  }
  return ok(keys('fund', `${lead}Which charity card is it? ${list.slice(0, 9).map((p, i) => `For ${p}, press ${i + 1}.`).join(' ')}`, { digits: 1 }));
}

/**
 * A charity card's expiry and CVV, when the fund asks for them (fundCards.ts), after its number. The parts are kept
 * encrypted between steps (donor_line_fund_put), never in the call's answers, and taken once to send the gift.
 */
async function fundStep(step: string, s: State, o: Org, digits: string, call: string, deps: Deps, put: (o: string | null) => Promise<unknown>, end: (r: Reply) => Promise<Reply>): Promise<Reply> {
  const program = s.program ?? '';
  const need = FUND_NEEDS[program];
  if (!need) return chooseMethod(s, o, call, deps, put, end);
  const again = async (next: string, prompt: string) => {
    s.tries = (s.tries ?? 0) + 1;
    await put(o.org_id);
    if (s.tries >= 3) { await deps.rpc('donor_line_fund_take', { p_call: call }).catch(() => null); return end(bye('Sorry, we can\'t take that card by phone right now. Please call the office. Goodbye.')); }
    return ok(keys(next, prompt, { timeout: 15 }));
  };
  const askCvv = () => ok(keys('fundcvv', `${fundCvvProblem(program).replace('Enter the CVV.', `Enter the ${program} card's CVV.`)} Then press pound.`, { timeout: 15 }));
  if (step === 'fundexp') {
    const m = /^(0[1-9]|1[0-2])(\d{2})$/.exec(digits);
    if (!m) return again('fundexp', 'That isn\'t an expiry date. Enter it as four digits, for example 0 3 2 8 for March 2028, then press pound.');
    await deps.rpc('donor_line_fund_put', { p_call: call, p_part: { exp: digits } });
    s.tries = 0; await put(o.org_id);
    return need.cvv ? askCvv() : fundGift(s, o, call, deps, put, end);
  }
  if (!fundCvvOk(program, digits)) return again('fundcvv', `${fundCvvProblem(program)} Then press pound.`);
  await deps.rpc('donor_line_fund_put', { p_call: call, p_part: { cvv: digits } });
  s.tries = 0; await put(o.org_id);
  return fundGift(s, o, call, deps, put, end);
}

/** The charity card to Sola, as the web payment page sends it, and Sola's answer recorded the same way. */
async function fundGift(s: State, o: Org, call: string, deps: Deps, put: (o: string | null) => Promise<unknown>, end: (r: Reply) => Promise<Reply>): Promise<Reply> {
  const program = s.program ?? '';
  const card = await deps.rpc('donor_line_fund_take', { p_call: call }) as { card?: string; exp?: string; cvv?: string } | null;
  s.card_ready = false;
  if (!card?.card) return askFundNumber(s, o, put);
  let g: { id: string; total: number; kind: 'sale' | 'save'; token?: string };
  try {
    g = await begin(s, o, call, deps, 'daf', program);
  } catch (e) {
    const msg = e instanceof Error ? e.message : '';
    return end(bye(`Sorry, we can't take this gift: ${msg || 'please call the office'}. Goodbye.`));
  }
  s.gateway = { id: g.id, total: Number(g.total), kind: g.kind, token: g.token };
  s.pay_tries = (s.pay_tries ?? 0) + 1; s.method = 'daf';
  await put(o.org_id);
  let c: { invoice: string; amount: number; api_key: string; campaign_label: string | null };
  try {
    [c] = await deps.rpc('claim_gateway_request', { p_org: o.org_id, p_id: g.id });
    if (!c?.api_key) throw new Error('no key');
  } catch {
    return end(bye('Charity cards can\'t be taken by phone right now. Please call the office. Goodbye.'));
  }
  const d = donorFor(s);
  let result: Record<string, string> | null = null;
  try {
    const res = await deps.fetch(SOLA_GATEWAY, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(45000),
      body: JSON.stringify({
        xKey: c.api_key, xVersion: '5.0.0', xSoftwareName: 'Oizer CRM', xSoftwareVersion: '1.0',
        xCommand: 'grant:Recommendation', xCardNum: card.card, xExp: card.exp || undefined, xCVV: card.cvv || undefined,
        xAmount: Number(c.amount).toFixed(2), xInvoice: c.invoice,
        xBillFirstName: d.first_name, xBillLastName: d.last_name, xBillPhone: d.phone, xEmail: d.email || undefined,
        xBillStreet: d.street || undefined, xBillZip: d.zip || undefined, xBillCountry: 'US', xDescription: c.campaign_label ?? undefined,
      }),
    });
    const body = await res.json().catch(() => null) as Record<string, unknown> | null;
    if (body && typeof body.xResult === 'string') result = Object.fromEntries(SOLA_KEEP.filter(k => body[k] != null).map(k => [k, String(body[k])]));
  } catch {
    result = null;
  }
  if (!result) return end(bye("We didn't hear back from the payment processor. Please don't give again yet: the office will confirm whether your gift went through. Goodbye."));
  let r: Record<string, any>;
  try {
    r = await deps.rpc('record_gateway_result', { p_org: o.org_id, p_id: g.id, p_result: result });
  } catch {
    return end(bye(result.xResult === 'A' ? `Thank you. Your gift went through. Your confirmation number is ${spell(result.xRefNum ?? '')}. Goodbye.` : 'Please call the office to confirm your gift. Goodbye.'));
  }
  if (r.status !== 'approved') {
    s.gateway = undefined;
    await put(o.org_id);
    const why = fundCardMessage(program, result).replace(' on this page', ' by phone');
    return (s.pay_tries ?? 0) < MAX_PAY_TRIES
      ? ok(say(why) + keys('again', 'To try again or pay another way, press 1. To end the call, press 2.', { digits: 1 }))
      : end(bye(`${why} Goodbye.`));
  }
  const last4 = String(r.masked_card ?? '').slice(-4);
  return thanked(s, o, put, end, `Your gift of ${money(Number(r.amount))} went through on your ${program} card${last4 ? ` ending in ${spell(last4)}` : ''}.`, String(r.ref_num ?? ''));
}

/** The thank-you, and a receipt offered as the web page offers one. */
async function thanked(s: State, o: Org, put: (o: string | null) => Promise<unknown>, end: (r: Reply) => Promise<Reply>, what: string, ref: string): Promise<Reply> {
  const thanks = `Thank you. ${what} Your confirmation number is ${spell(ref)}.`;
  if (!s.gateway?.token || (!s.donor.email && !s.donor.phone)) return end(bye(`${thanks} Goodbye.`));
  await put(o.org_id);
  return { status: 200, body: twimlDoc(say(thanks)
    + keys('receipt', `To get a receipt ${s.donor.email ? 'by email' : 'by text message'}, press 1. Otherwise, press 2.`, { digits: 1 })) };
}

/** The gift is opened with the campaign page's rules, then <Pay> takes the card. */
async function pay(s: State, o: Org, call: string, deps: Deps, put: (o: string | null) => Promise<unknown>, end: (r: Reply) => Promise<Reply>, before = ''): Promise<Reply> {
  let g: { id: string; total: number; kind: 'sale' | 'save'; token?: string };
  try {
    g = await begin(s, o, call, deps, 'card');
  } catch (e) {
    // The page's own message (a minimum, a required question, too many attempts) is safe to read out.
    const msg = e instanceof Error ? e.message : '';
    return end({ status: 200, body: twimlDoc(say(`Sorry, we can't take this gift: ${msg || 'please call the office'}. Goodbye.`) + '<Hangup/>') });
  }
  s.gateway = { id: g.id, total: Number(g.total), kind: g.kind, token: g.token };
  s.pay_tries = (s.pay_tries ?? 0) + 1; s.method = 'card';
  await put(o.org_id);
  const lead = g.kind === 'save'
    ? 'Your card will be saved now, and charged on the start date.'
    : `Your card will be charged ${money(Number(g.total))}.`;
  return { status: 200, body: twimlDoc(say(`${before}${lead} Please enter your card when asked.`) + payVerb(o.pay_connector!)) };
}

/** After <Pay>: the organization's Stripe key finishes the gift with the PaymentMethod id; Stripe's answer is recorded. */
async function paid(s: State, o: Org, form: URLSearchParams, deps: Deps, put: (o: string | null) => Promise<unknown>, end: (r: Reply) => Promise<Reply>): Promise<Reply> {
  const g = s.gateway;
  if (!g) return end(bye('Thank you for calling. Goodbye.'));
  const result = form.get('Result') ?? '';
  const token = form.get('PaymentToken') ?? '';
  const retry = (lead: string) => (s.pay_tries ?? 0) < MAX_PAY_TRIES
    ? { status: 200, body: twimlDoc(say(lead) + keys('again', 'To try another card, press 1. To end the call, press 2.', { digits: 1 })) }
    : null;
  if (result !== 'success' || !token) {
    await deps.rpc('donor_line_abandon', { p_org: o.org_id, p_id: g.id, p_reason: `Card not entered (${result || 'no result'})` }).catch(() => null);
    s.gateway = undefined;
    await put(o.org_id);
    if (result === 'caller-hung-up') return end({ status: 200, body: twimlDoc('<Hangup/>') });
    return retry("We couldn't take that card.") ?? end(bye('We couldn\'t take the card. Please call the office. Goodbye.'));
  }

  // The attempt marked as sent (it can't be sent twice), then Stripe.
  let c: { kind: 'sale' | 'save'; invoice: string; amount: number; campaign_label: string | null; recurring: boolean };
  try {
    [c] = await deps.rpc('donor_line_claim', { p_org: o.org_id, p_id: g.id });
  } catch {
    return end(bye('This gift was already sent. The office will confirm it. Goodbye.'));
  }
  const unknown = () => end(bye("We didn't hear back from the payment processor. Please don't give again yet: the office will confirm whether your gift went through. Goodbye."));
  let sola: Record<string, string> | null = null;
  try {
    const secret = await deps.rpc('org_stripe_key', { p_org: o.org_id }) as string | null;
    if (!secret) return unknown();
    sola = await phoneGift(deps.fetch, secret, token, {
      kind: c.kind, amount: Number(c.amount), invoice: c.invoice, recurring: !!c.recurring,
      description: c.campaign_label ? `Donation: ${c.campaign_label}` : 'Donation',
    }, { name: `${s.donor.first_name} ${s.donor.last_name}`.trim(), email: s.donor.email || null, phone: s.donor.phone || null });
  } catch {
    sola = null;
  }
  if (!sola) return unknown();

  let r: Record<string, any>;
  try {
    r = await deps.rpc('record_gateway_result', { p_org: o.org_id, p_id: g.id, p_result: sola });
  } catch {
    return end(bye(sola.xResult === 'A' ? `Thank you. Your gift went through. Your confirmation number is ${spell(sola.xRefNum ?? '')}. Goodbye.` : 'Please call the office to confirm your gift. Goodbye.'));
  }
  if (r.status !== 'approved') {
    s.gateway = undefined;
    await put(o.org_id);
    return retry('The card was declined.') ?? end(bye('The card was declined. Please call the office. Goodbye.'));
  }
  const last4 = String(r.masked_card ?? '').slice(-4);
  const what = g.kind === 'save'
    ? `Your card ending in ${spell(last4)} is saved, and your first gift will be charged on the start date.`
    : `Your gift of ${money(Number(r.amount))} went through on your card ending in ${spell(last4)}.`;
  // A receipt, as the web page's "Send me a receipt" asks for one: by email when given, else by text.
  return thanked(s, o, put, end, what, String(r.ref_num ?? ''));
}

// ---------------------------------------------------------------------------
// Option 3: a bank account (ACH), keyed in and sent to Sola, one time or recurring (Shulim, 2026-12-28)
// ---------------------------------------------------------------------------
const ACH_TYPES: Record<string, 'Checking' | 'Savings'> = { '1': 'Checking', '2': 'Savings' };
const achTypeQuestionText = (lead = '') => `${lead}For a checking account, press 1. For a savings account, press 2.`;
const achTypeQuestion = () => keys('achtype', achTypeQuestionText(), { digits: 1, timeout: 10 });

/** The ABA checksum every US routing number passes (the same check as the web page). */
export const routingOk = (r: string) => /^\d{9}$/.test(r) && [...r].reduce((t, d, i) => t + Number(d) * [3, 7, 1][i % 3], 0) % 10 === 0;

/** The organization's ACH authorization (the web page's wording), read out; 1 to agree. */
async function achWording(s: State, o: Org, deps: Deps, lead = ''): Promise<string> {
  const w = String(await deps.rpc('donor_line_ach_wording', { p_org: o.org_id }).catch(() => '') ?? '');
  const amount = `${money(s.amount ?? 0)}${s.cover ? ' plus the processing fee' : ''}`;
  const schedule = s.recurring ? `${FREQ_WORD[s.recurring.frequency]}${s.recurring.count ? `, ${s.recurring.count} payments` : ', until you cancel'}` : '';
  const text = w.replace(/the amount shown above/g, `the amount of ${amount}`)
    .replace(/the schedule shown above/g, schedule ? `the schedule you heard, ${schedule}` : 'the schedule you heard')
    .replace(/shown above/g, 'you heard');
  return keys('achok', `${lead}Before you enter your bank account, here is the authorization. ${text} `
    + 'To agree and enter your bank account, press 1. To choose another way to pay, press 2.', { digits: 1, timeout: 10 });
}

const routingQuestion = (lead = '') => keys('achrouting', `${lead}Enter the nine digit routing number, then press pound.`, { timeout: 15 });
const accountQuestion = (lead = '') => keys('achaccount', `${lead}Enter the account number, then press pound.`, { timeout: 15 });

/**
 * The bank account to Sola, as the web payment page sends it (check:sale, or check:save for a recurring gift that
 * starts later) with the organization's Sola key, and Sola's answer recorded the same way. For a recurring gift
 * Sola's token is kept (record_gateway_result) and the recurring job bills it like a web bank gift.
 */
async function bankGift(s: State, o: Org, call: string, deps: Deps, put: (o: string | null) => Promise<unknown>, end: (r: Reply) => Promise<Reply>): Promise<Reply> {
  const bank = await deps.rpc('donor_line_fund_take', { p_call: call }) as { routing?: string; account?: string } | null;
  if (!bank?.routing || !bank.account || !s.ach_type) { s.tries = 0; await put(o.org_id); return ok(achTypeQuestion()); }
  let g: { id: string; total: number; kind: 'sale' | 'save'; token?: string };
  try {
    g = await deps.rpc('donor_line_begin_bank', {
      p_org: o.org_id, p_call: call, p_campaign: s.campaign, p_amount: s.amount, p_cover_fee: !!s.cover,
      p_donor: donorFor(s), p_custom: s.custom, p_recurring: s.recurring ? { frequency: s.recurring.frequency, count: s.recurring.count } : null,
      p_account_type: s.ach_type, p_last4: bank.account.slice(-4),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : '';
    return end(bye(`Sorry, we can't take this gift: ${msg || 'please call the office'}. Goodbye.`));
  }
  s.gateway = { id: g.id, total: Number(g.total), kind: g.kind, token: g.token };
  s.pay_tries = (s.pay_tries ?? 0) + 1; s.method = 'ach';
  await put(o.org_id);
  let c: { invoice: string; amount: number; api_key: string; campaign_label: string | null };
  try {
    [c] = await deps.rpc('claim_gateway_request', { p_org: o.org_id, p_id: g.id });
    if (!c?.api_key) throw new Error('no key');
  } catch {
    return end(bye('Bank payments can\'t be taken by phone right now. Please call the office. Goodbye.'));
  }
  const d = donorFor(s);
  const later = g.kind === 'save';
  let result: Record<string, string> | null = null;
  try {
    const res = await deps.fetch(SOLA_GATEWAY, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(45000),
      body: JSON.stringify({
        xKey: c.api_key, xVersion: '5.0.0', xSoftwareName: 'Oizer CRM', xSoftwareVersion: '1.0',
        xCommand: later ? 'check:save' : 'check:sale', xRouting: bank.routing, xAccount: bank.account, xAccountType: s.ach_type,
        xName: `${d.first_name} ${d.last_name}`.trim(), ...(later ? {} : { xAmount: Number(c.amount).toFixed(2) }), xInvoice: c.invoice,
        xBillFirstName: d.first_name, xBillLastName: d.last_name, xBillPhone: d.phone, xEmail: d.email || undefined,
        xBillStreet: d.street || undefined, xBillZip: d.zip || undefined, xBillCountry: 'US', xDescription: c.campaign_label ?? undefined,
      }),
    });
    const body = await res.json().catch(() => null) as Record<string, unknown> | null;
    if (body && typeof body.xResult === 'string') result = Object.fromEntries(SOLA_KEEP.filter(k => body[k] != null).map(k => [k, String(body[k])]));
  } catch {
    result = null;
  }
  if (!result) return end(bye("We didn't hear back from the payment processor. Please don't give again yet: the office will confirm whether your gift went through. Goodbye."));
  let r: Record<string, any>;
  try {
    r = await deps.rpc('record_gateway_result', { p_org: o.org_id, p_id: g.id, p_result: result });
  } catch {
    return end(bye(result.xResult === 'A' ? `Thank you. Your gift went through. Your confirmation number is ${spell(result.xRefNum ?? '')}. Goodbye.` : 'Please call the office to confirm your gift. Goodbye.'));
  }
  if (r.status !== 'approved') {
    s.gateway = undefined;
    await put(o.org_id);
    const why = `The bank account wasn't accepted${result.xError ? ` (${result.xError})` : ''}.`;
    return (s.pay_tries ?? 0) < MAX_PAY_TRIES
      ? ok(say(why) + keys('again', 'To try again or pay another way, press 1. To end the call, press 2.', { digits: 1 }))
      : end(bye(`${why} Goodbye.`));
  }
  const last4 = String(r.masked_card ?? '').slice(-4) || bank.account.slice(-4);
  const what = later
    ? `Your bank account ending in ${spell(last4)} is saved, and your first gift will be taken on the start date.`
    : `Your gift of ${money(Number(r.amount))} from your bank account ending in ${spell(last4)} is on its way. A bank payment takes one to three business days.`;
  return thanked(s, o, put, end, what, String(r.ref_num ?? ''));
}

/** The receipt request, the same one the web page sends. */
export async function receipt(s: State, digits: string, deps: Deps): Promise<string> {
  if (digits !== '1' || !s.gateway?.token) return 'Thank you for your gift. Goodbye.';
  try {
    await deps.rpc('request_receipt', { p_token: s.gateway.token, p_email: s.donor.email || null, p_phone: s.donor.email ? null : s.donor.phone || null });
    return 'Thank you. The office will send your receipt. Goodbye.';
  } catch {
    return 'We couldn\'t ask for the receipt right now. Please call the office for it. Goodbye.';
  }
}
