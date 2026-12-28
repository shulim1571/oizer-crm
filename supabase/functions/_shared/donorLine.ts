// Donor phone line (Shulim, 2026-12-16; streamlined at Moshe Henig's request, approved by Shulim, 2026-12-28): the
// call, step by step. Twilio posts each step to the donate-line function, which hands it here with its dependencies,
// so the whole call can be tested without Twilio, Stripe or Sola.
//
//   start      the organization comes from the number called (or, when organizations share a number, its code)
//   campaign   the campaign number: exactly that campaign, or else the one stored as AS-<number> (from AppSheet)
//   amount     dollars (star for cents), or one of the page's amounts when it takes no other amount
//   method     1 credit or debit card, 2 charity card (when the page takes any; otherwise straight to the card)
//                card: <Pay> takes it on Twilio's PCI account through the organization's Stripe Pay Connector and
//                  returns only a Stripe PaymentMethod id; the organization's Stripe key charges it
//                charity card: keyed in; its program is found from the organization's charity card prefixes (falling
//                  back to a menu), Visa/Mastercard/Amex/Discover numbers are turned away, and it goes to Sola
//   paid       the gift is recorded exactly like a web gift: one time, the caller's number (caller ID) as the donor's
//              phone (an existing donor with that number is the gift's donor)
//   receipt    "Would you like a receipt?" 1: first name, last name and email, each said and confirmed, put on the
//              gift and the receipt requested; 2 or nothing: thanks and goodbye (the gift is already saved)
//
// Payment card numbers, expiry dates and security codes never pass through here: Twilio sends them to Stripe. Charity
// cards are keyed in in full, held encrypted between steps (donor_line_fund_put / donor_line_fund_take, read once)
// and sent straight to Sola. What's said on the call (names, email) is kept in donor_line_calls, not in URLs, and
// isn't logged. Every <Say> (and <Pay>'s own prompts) uses one male voice (VOICE).
import { charityCard, type Prefix } from './charityCards.ts';
import { FUND_NEEDS, fundCardMessage, fundCvvOk, fundCvvProblem } from './fundCards.ts';
import { phoneGift } from './stripePay.ts';

/** Sola, for charity (DAF) cards: the same gateway and request the web payment page uses. */
export const SOLA_GATEWAY = 'https://x1.cardknox.com/gatewayjson';
const SOLA_KEEP = ['xResult', 'xStatus', 'xError', 'xErrorCode', 'xRefNum', 'xAuthCode', 'xMaskedCardNumber', 'xCardType', 'xExp',
  'xAvsResult', 'xCvvResult', 'xBatch', 'xAuthAmount', 'xToken'];

export const MAX_PAY_TRIES = 3;
export const PAGE = 'donate-line';
/** The phone system's voice (Moshe Henig, 2026-12-28): a clear male voice, the same on both phone lines. */
export const VOICE = 'Polly.Matthew-Neural';

// ---------------------------------------------------------------------------
// Speech and keypad
// ---------------------------------------------------------------------------
const esc = (t: string) => t.replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]!));
export const say = (t: string) => `<Say voice="${VOICE}">${esc(t)}</Say>`;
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

/** A US number's ten digits, or null. */
export function phoneDigits(s: string): string | null {
  const d = s.replace(/\D/g, '');
  if (d.length === 10) return d;
  if (d.length === 11 && d.startsWith('1')) return d.slice(1);
  return null;
}

// ---------------------------------------------------------------------------
// TwiML pieces
// ---------------------------------------------------------------------------
const act = (step: string, extra = '') => `${PAGE}?step=${step}${extra}`.replace(/&/g, '&amp;');
export const keys = (step: string, prompt: string, o: { digits?: number; timeout?: number } = {}) =>
  `<Gather input="dtmf" ${o.digits ? `numDigits="${o.digits}"` : 'finishOnKey="#"'} timeout="${o.timeout ?? 8}" actionOnEmptyResult="true" action="${act(step)}">${say(prompt)}</Gather>`;
export const speech = (step: string, prompt: string) =>
  `<Gather input="speech dtmf" numDigits="1" speechTimeout="auto" timeout="6" language="en-US" actionOnEmptyResult="true" action="${act(step)}">${say(prompt)}</Gather>`;

/** <Pay>'s own prompts, in the phone line's voice: <Pay> has no voice of its own, so each step it asks (and each
 *  re-ask after a timeout or a wrong entry) is given as a <Prompt> with <Say voice>. */
const PAY_PROMPTS: [string, string | null, string][] = [
  ['payment-card-number', null, 'Please enter your credit or debit card number.'],
  ['payment-card-number', 'timeout', "We didn't get your card number. Please enter your credit or debit card number."],
  ['payment-card-number', 'invalid-card-number', "That card number isn't valid. Please enter it again."],
  ['payment-card-number', 'invalid-card-type', 'We take Visa, Mastercard, American Express and Discover. Please enter one of those cards.'],
  ['expiration-date', null, "Please enter the card's expiration date, two digits for the month and two for the year."],
  ['expiration-date', 'timeout invalid-date', "That expiration date didn't work. Please enter two digits for the month and two for the year."],
  ['security-code', null, "Please enter the card's security code."],
  ['security-code', 'timeout invalid-security-code', "That security code didn't work. Please enter it again."],
  ['payment-processing', null, 'Thank you. Please wait while we process your gift.'],
];
/** <Pay> with the organization's Stripe Pay Connector: nothing is charged by Twilio (chargeAmount 0); the card goes to
 *  Stripe and comes back as a PaymentMethod id (tokenType "payment-method"), which the next step charges. */
export function payVerb(connector: string) {
  const prompts = PAY_PROMPTS.map(([step, err, text]) => `<Prompt for="${step}"${err ? ` errorType="${err}"` : ''}>${say(text)}</Prompt>`).join('');
  return `<Pay paymentConnector="${esc(connector)}" chargeAmount="0" tokenType="payment-method" currency="usd" postalCode="false" securityCode="true" `
    + `maxAttempts="2" timeout="8" validCardTypes="visa mastercard amex discover" description="Donation" language="en-US" action="${act('paid')}">${prompts}</Pay>`;
}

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
/** The receipt's questions, after the gift: said, read back and confirmed one by one. */
interface Field { key: 'first_name' | 'last_name' | 'email'; label: string; kind: 'name' | 'email' }
const RECEIPT_FIELDS: Field[] = [
  { key: 'first_name', label: 'first name', kind: 'name' },
  { key: 'last_name', label: 'last name', kind: 'name' },
  { key: 'email', label: 'email address', kind: 'email' },
];
export interface State {
  org?: string; campaign?: string; campaign_name?: string; page?: Record<string, any>; amount?: number;
  /** The charity cards the campaign's page takes, and the organization's prefixes for them. */
  payments?: { daf: string[]; prefixes?: Prefix[] }; method?: 'card' | 'daf'; program?: string;
  /** A charity card's number is held (encrypted, donor_line_fund_put), never here. */
  card_ready?: boolean;
  /** The programs to choose from when only a card's first four digits matched (6599: Pledger or Donors Fund). */
  pick?: string[];
  gateway?: { id: string; total: number; kind: 'sale' | 'save'; token?: string }; pay_tries?: number; tries?: number;
  /** After the gift: the receipt's answers so far, and which question is being asked. */
  receipt?: { field: number; heard?: string; first_name?: string; last_name?: string; email?: string };
}
export interface Deps {
  rpc: (name: string, args: Record<string, unknown>) => Promise<any>;
  fetch: typeof fetch;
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

  // The caller's number is the donor's phone (the database matches it to a donor on file).
  const from = form.get('From') ?? '';
  const saved = await deps.rpc('donor_line_get', { p_call: call }) as { org_id: string | null; state: State } | null;
  const s: State = saved?.state && Object.keys(saved.state).length ? saved.state : {};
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
  /** The charity cards the page takes, and the organization's prefixes for them. */
  const paymentsOf = async (p: Record<string, any>): Promise<NonNullable<State['payments']>> => {
    const daf = Array.isArray(p.payments?.daf) ? (p.payments.daf as string[]).filter(x => FUND_NEEDS[x]) : [];
    const prefixes = daf.length
      ? ((await deps.rpc('donor_line_prefixes', { p_org: o.org_id }).catch(() => null) ?? []) as Prefix[]).filter(x => daf.includes(x.program) && /^\d{4,6}$/.test(x.prefix))
      : [];
    return { daf, prefixes };
  };
  /** Asks again after a wrong entry; after three, any card parts held are dropped and the call ends. */
  const retry = async (next: string, prompt: string): Promise<Reply> => {
    s.tries = (s.tries ?? 0) + 1;
    await put(o.org_id);
    if (s.tries >= 3) {
      await deps.rpc('donor_line_fund_take', { p_call: call }).catch(() => null);
      return end(bye('Sorry, we can\'t take that by phone right now. Please call the office. Goodbye.'));
    }
    return ok(keys(next, prompt, { timeout: 15 }));
  };
  const ctx: Ctx = { s, o, call, from, deps, put, end };

  switch (step) {
    case 'start':
    case 'org':
      await put(o.org_id);
      return ok(say(`Thank you for calling the ${o.org_name} donation line.`) + askCampaign());

    // The digits mean the active campaign with exactly that id, or else the one stored as AS-<digits> (campaigns from
    // AppSheet); never a deleted campaign (phone_campaign_id). The gift is recorded on the stored id.
    case 'campaign': {
      if (!/^\d{1,10}$/.test(digits)) return ok(askCampaign("That isn't a campaign number. "));
      const id = await deps.rpc('phone_campaign_id', { p_org: o.org_id, p_digits: digits }).catch(() => null) as string | null;
      const p = id ? await loadPage(id) : null;
      if (!id || !p) return ok(askCampaign("That campaign isn't taking donations by phone. "));
      s.campaign = id; s.campaign_name = String(p.campaign?.name ?? ''); s.page = { page: p.page };
      s.payments = await paymentsOf(p);
      await put(o.org_id);
      return ok(say(`Campaign ${spell(digits)}, ${s.campaign_name}.`) + amountQuestion());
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
      return chooseMethod(ctx, `${money(a)}. `);
    }

    // How to pay: 1 a card through <Pay> to Stripe, 2 a charity card keyed in and sent to Sola.
    case 'method':
      if (digits === '1') return pay(ctx);
      if (digits === '2' && s.payments?.daf.length) return askFundNumber(ctx);
      return chooseMethod(ctx, "That isn't one of the choices. ");

    // A charity card's number. Its prefix names the program; a payment card's number is turned away (and not kept).
    case 'dafnum':
    case 'fundcard': {
      if (!/^\d{8,19}$/.test(digits)) return retry('dafnum', "That isn't a card number. Enter the charity card number, then press pound.");
      const c = charityCard(digits, s.payments?.prefixes ?? []);
      if ('network' in c) {
        s.program = undefined; s.tries = 0;
        await put(o.org_id);
        return chooseMethod(ctx, `That's a ${c.network} card number, not a charity card. `);
      }
      await deps.rpc('donor_line_fund_put', { p_call: call, p_part: { card: digits } });
      s.card_ready = true; s.tries = 0;
      if ('program' in c) s.program = c.program;
      // Only its first four digits match (6599): Pledger or Donors Fund. Not on the list at all: with one charity card
      // taken, it's that one; otherwise the caller says which.
      const shared = 'candidates' in c ? c.candidates.filter(x => s.payments?.daf.includes(x)) : [];
      if (!('program' in c) && shared.length) { s.program = shared.length === 1 ? shared[0] : undefined; s.pick = shared.length > 1 ? shared : undefined; }
      await put(o.org_id);
      return s.program ? fundNext(ctx) : fundMenu(ctx);
    }

    case 'fund': {
      const program = (s.pick ?? s.payments?.daf)?.[Number(digits) - 1];
      if (!program) return fundMenu(ctx, "That isn't one of the choices. ");
      s.program = program; s.pick = undefined;
      await put(o.org_id);
      if (s.card_ready) return fundNext(ctx);
      return ok(keys('dafnum', `Enter the ${program} card number, then press pound.`, { timeout: 15 }));
    }

    case 'fundexp':
    case 'fundcvv':
      return fundStep(ctx, step, digits);

    case 'paid':
      return paid(ctx, form);

    // After the gift: a receipt? 1 asks for the name and email; 2 or nothing ends the call (the gift is saved).
    case 'receipt':
      if (digits !== '1' || !s.gateway) return end(bye('Thank you for your gift. Goodbye.'));
      s.receipt = { field: 0 };
      return nextField(ctx, 0);

    // A spoken answer for the receipt, read back to confirm.
    case 'heard': {
      const r = s.receipt;
      const f = r ? RECEIPT_FIELDS[r.field] : undefined;
      if (!r || !f) return end(bye('Thank you for your gift. Goodbye.'));
      const v = said ? (f.kind === 'email' ? emailFromSpeech(said) : nameCase(said)) : null;
      if (!v) {
        s.tries = (s.tries ?? 0) + 1;
        await put(o.org_id);
        if (s.tries >= 3) return end(bye('Sorry, we didn\'t catch that. Your gift is saved; please call the office for your receipt. Goodbye.'));
        return ok(askField(f, said && f.kind === 'email'
          ? "That didn't sound like an email address. Please say it again, for example, name at example dot com. "
          : "Sorry, we didn't catch that. "));
      }
      r.heard = v;
      await put(o.org_id);
      return ok(keys('confirm', `We heard: ${f.kind === 'email' ? sayEmail(v) : v}. If that's right, press 1. To say it again, press 2.`, { digits: 1 }));
    }

    case 'confirm': {
      const r = s.receipt;
      const f = r ? RECEIPT_FIELDS[r.field] : undefined;
      if (!r || !f) return end(bye('Thank you for your gift. Goodbye.'));
      if (digits === '1' && r.heard) { r[f.key] = r.heard; return nextField(ctx, r.field + 1); }
      s.tries = (s.tries ?? 0) + 1; r.heard = undefined;
      await put(o.org_id);
      if (s.tries >= 3) return end(bye('Sorry, we couldn\'t get that. Your gift is saved; please call the office for your receipt. Goodbye.'));
      return ok(askField(f));
    }

    case 'again':
      if (digits === '1' && (s.pay_tries ?? 0) < MAX_PAY_TRIES) return chooseMethod(ctx);
      return end(bye('Thank you for calling. Goodbye.'));
  }
  return ok(askCampaign());
}

/** What the steps after the switch share. */
interface Ctx {
  s: State; o: Org; call: string; from: string; deps: Deps;
  put: (o: string | null) => Promise<unknown>; end: (r: Reply) => Promise<Reply>;
}

/** The gift, opened with the campaign page's rules: one time, the caller's number as the donor's phone. */
const begin = (c: Ctx, method: 'card' | 'daf', program: string | null = null) =>
  c.deps.rpc('donor_line_begin_quick', {
    p_org: c.o.org_id, p_call: c.call, p_campaign: c.s.campaign, p_amount: c.s.amount, p_method: method, p_program: program,
  }) as Promise<{ id: string; total: number; kind: 'sale' | 'save'; token?: string }>;

/** How to pay: a card, or a charity card when the page takes any (otherwise straight to the card). */
async function chooseMethod(c: Ctx, lead = ''): Promise<Reply> {
  if (!c.s.payments?.daf.length) return pay(c, lead);
  return ok(keys('method', `${lead}To pay by credit or debit card, press 1. To pay with a charity card, press 2.`, { digits: 1 }));
}

/** A charity card: its number first; its prefix says which program it is. */
async function askFundNumber(c: Ctx): Promise<Reply> {
  const list = c.s.payments?.daf ?? [];
  c.s.program = list.length === 1 ? list[0] : undefined; c.s.card_ready = false; c.s.pick = undefined; c.s.tries = 0;
  await c.put(c.o.org_id);
  return ok(keys('dafnum', `Enter your ${c.s.program ?? 'charity'} card number, then press pound.`, { timeout: 15 }));
}

/** After a charity card's number: its expiry and CVV when the fund asks for them, then the gift. */
function fundNext(c: Ctx): Promise<Reply> | Reply {
  const program = c.s.program ?? '';
  const need = FUND_NEEDS[program];
  if (!need) return chooseMethod(c);
  if (need.exp) return ok(keys('fundexp', `Enter the ${program} card's expiry date as four digits, two for the month and two for the year, then press pound.`, { timeout: 15 }));
  if (need.cvv) return ok(keys('fundcvv', `${fundCvvProblem(program).replace('Enter the CVV.', `Enter the ${program} card's CVV.`)} Then press pound.`, { timeout: 15 }));
  return fundGift(c);
}

/** Which charity card, when its prefix didn't say (just the ones sharing its first four digits, when that's known). */
async function fundMenu(c: Ctx, lead = ''): Promise<Reply> {
  const list = c.s.pick ?? c.s.payments?.daf ?? [];
  if (list.length === 1) {
    c.s.program = list[0];
    await c.put(c.o.org_id);
    return c.s.card_ready ? fundNext(c) : ok(keys('dafnum', `${lead}Enter the ${list[0]} card number, then press pound.`, { timeout: 15 }));
  }
  return ok(keys('fund', `${lead}Which charity card is it? ${list.slice(0, 9).map((p, i) => `For ${p}, press ${i + 1}.`).join(' ')}`, { digits: 1 }));
}

/** A charity card's expiry and CVV (fundCards.ts), held encrypted between steps and taken once to send the gift. */
async function fundStep(c: Ctx, step: string, digits: string): Promise<Reply> {
  const program = c.s.program ?? '';
  const need = FUND_NEEDS[program];
  if (!need) return chooseMethod(c);
  const again = async (next: string, prompt: string) => {
    c.s.tries = (c.s.tries ?? 0) + 1;
    await c.put(c.o.org_id);
    if (c.s.tries >= 3) { await c.deps.rpc('donor_line_fund_take', { p_call: c.call }).catch(() => null); return c.end(bye('Sorry, we can\'t take that card by phone right now. Please call the office. Goodbye.')); }
    return ok(keys(next, prompt, { timeout: 15 }));
  };
  const askCvv = () => ok(keys('fundcvv', `${fundCvvProblem(program).replace('Enter the CVV.', `Enter the ${program} card's CVV.`)} Then press pound.`, { timeout: 15 }));
  if (step === 'fundexp') {
    if (!/^(0[1-9]|1[0-2])(\d{2})$/.test(digits)) return again('fundexp', 'That isn\'t an expiry date. Enter it as four digits, for example 0 3 2 8 for March 2028, then press pound.');
    await c.deps.rpc('donor_line_fund_put', { p_call: c.call, p_part: { exp: digits } });
    c.s.tries = 0; await c.put(c.o.org_id);
    return need.cvv ? askCvv() : fundGift(c);
  }
  if (!fundCvvOk(program, digits)) return again('fundcvv', `${fundCvvProblem(program)} Then press pound.`);
  await c.deps.rpc('donor_line_fund_put', { p_call: c.call, p_part: { cvv: digits } });
  c.s.tries = 0; await c.put(c.o.org_id);
  return fundGift(c);
}

/** The charity card to Sola, as the web payment page sends it, and Sola's answer recorded the same way. */
async function fundGift(c: Ctx): Promise<Reply> {
  const { s, o, deps } = c;
  const program = s.program ?? '';
  const card = await deps.rpc('donor_line_fund_take', { p_call: c.call }) as { card?: string; exp?: string; cvv?: string } | null;
  s.card_ready = false;
  if (!card?.card) return askFundNumber(c);
  let g: { id: string; total: number; kind: 'sale' | 'save'; token?: string };
  try {
    g = await begin(c, 'daf', program);
  } catch (e) {
    return c.end(bye(`Sorry, we can't take this gift: ${(e instanceof Error && e.message) || 'please call the office'}. Goodbye.`));
  }
  s.gateway = { id: g.id, total: Number(g.total), kind: g.kind, token: g.token };
  s.pay_tries = (s.pay_tries ?? 0) + 1; s.method = 'daf';
  await c.put(o.org_id);
  let k: { invoice: string; amount: number; api_key: string; campaign_label: string | null };
  try {
    [k] = await deps.rpc('claim_gateway_request', { p_org: o.org_id, p_id: g.id });
    if (!k?.api_key) throw new Error('no key');
  } catch {
    return c.end(bye('Charity cards can\'t be taken by phone right now. Please call the office. Goodbye.'));
  }
  let result: Record<string, string> | null = null;
  try {
    const res = await deps.fetch(SOLA_GATEWAY, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(45000),
      body: JSON.stringify({
        xKey: k.api_key, xVersion: '5.0.0', xSoftwareName: 'Oizer CRM', xSoftwareVersion: '1.0',
        xCommand: 'grant:Recommendation', xCardNum: card.card, xExp: card.exp || undefined, xCVV: card.cvv || undefined,
        xAmount: Number(k.amount).toFixed(2), xInvoice: k.invoice,
        xBillPhone: phoneDigits(c.from) ?? undefined, xBillCountry: 'US', xDescription: k.campaign_label ?? undefined,
      }),
    });
    const body = await res.json().catch(() => null) as Record<string, unknown> | null;
    if (body && typeof body.xResult === 'string') result = Object.fromEntries(SOLA_KEEP.filter(x => body[x] != null).map(x => [x, String(body[x])]));
  } catch {
    result = null;
  }
  if (!result) return c.end(bye("We didn't hear back from the payment processor. Please don't give again yet: the office will confirm whether your gift went through. Goodbye."));
  let r: Record<string, any>;
  try {
    r = await deps.rpc('record_gateway_result', { p_org: o.org_id, p_id: g.id, p_result: result });
  } catch {
    return c.end(bye(result.xResult === 'A' ? `Thank you. Your gift went through. Your confirmation number is ${spell(result.xRefNum ?? '')}. Goodbye.` : 'Please call the office to confirm your gift. Goodbye.'));
  }
  if (r.status !== 'approved') {
    s.gateway = undefined;
    await c.put(o.org_id);
    const why = fundCardMessage(program, result).replace(' on this page', ' by phone');
    return (s.pay_tries ?? 0) < MAX_PAY_TRIES
      ? ok(say(why) + keys('again', 'To try again or pay another way, press 1. To end the call, press 2.', { digits: 1 }))
      : c.end(bye(`${why} Goodbye.`));
  }
  const last4 = String(r.masked_card ?? '').slice(-4);
  return thanked(c, `Your gift of ${money(Number(r.amount))} went through on your ${program} card${last4 ? ` ending in ${spell(last4)}` : ''}.`, String(r.ref_num ?? ''));
}

/** The gift went through: the thank-you, then the receipt question (1 yes, 2 or nothing no). */
async function thanked(c: Ctx, what: string, ref: string): Promise<Reply> {
  await c.put(c.o.org_id);
  return ok(say(`Thank you. ${what} Your confirmation number is ${spell(ref)}.`)
    + keys('receipt', 'Would you like a receipt for this donation? Press 1 for yes, or press 2 for no.', { digits: 1 }));
}

/** The gift is opened with the campaign page's rules, then <Pay> takes the card. */
async function pay(c: Ctx, before = ''): Promise<Reply> {
  let g: { id: string; total: number; kind: 'sale' | 'save'; token?: string };
  try {
    g = await begin(c, 'card');
  } catch (e) {
    // The page's own message (a minimum, too many attempts) is safe to read out.
    return c.end(bye(`Sorry, we can't take this gift: ${(e instanceof Error && e.message) || 'please call the office'}. Goodbye.`));
  }
  c.s.gateway = { id: g.id, total: Number(g.total), kind: g.kind, token: g.token };
  c.s.pay_tries = (c.s.pay_tries ?? 0) + 1; c.s.method = 'card';
  await c.put(c.o.org_id);
  return ok(say(`${before}Your card will be charged ${money(Number(g.total))}.`) + payVerb(c.o.pay_connector!));
}

/** After <Pay>: the organization's Stripe key finishes the gift with the PaymentMethod id; Stripe's answer is recorded. */
async function paid(c: Ctx, form: URLSearchParams): Promise<Reply> {
  const { s, o, deps } = c;
  const g = s.gateway;
  if (!g) return c.end(bye('Thank you for calling. Goodbye.'));
  const result = form.get('Result') ?? '';
  const token = form.get('PaymentToken') ?? '';
  const retry = (lead: string) => (s.pay_tries ?? 0) < MAX_PAY_TRIES
    ? ok(say(lead) + keys('again', 'To try another card, press 1. To end the call, press 2.', { digits: 1 }))
    : null;
  if (result !== 'success' || !token) {
    await deps.rpc('donor_line_abandon', { p_org: o.org_id, p_id: g.id, p_reason: `Card not entered (${result || 'no result'})` }).catch(() => null);
    s.gateway = undefined;
    await c.put(o.org_id);
    if (result === 'caller-hung-up') return c.end(ok('<Hangup/>'));
    return retry("We couldn't take that card.") ?? c.end(bye('We couldn\'t take the card. Please call the office. Goodbye.'));
  }

  // The attempt marked as sent (it can't be sent twice), then Stripe.
  let k: { kind: 'sale' | 'save'; invoice: string; amount: number; campaign_label: string | null; recurring: boolean };
  try {
    [k] = await deps.rpc('donor_line_claim', { p_org: o.org_id, p_id: g.id });
  } catch {
    return c.end(bye('This gift was already sent. The office will confirm it. Goodbye.'));
  }
  const unknown = () => c.end(bye("We didn't hear back from the payment processor. Please don't give again yet: the office will confirm whether your gift went through. Goodbye."));
  let answer: Record<string, string> | null = null;
  try {
    const secret = await deps.rpc('org_stripe_key', { p_org: o.org_id }) as string | null;
    if (!secret) return unknown();
    answer = await phoneGift(deps.fetch, secret, token, {
      kind: k.kind, amount: Number(k.amount), invoice: k.invoice, recurring: !!k.recurring,
      description: k.campaign_label ? `Donation: ${k.campaign_label}` : 'Donation',
    }, { name: '', phone: phoneDigits(c.from) });
  } catch {
    answer = null;
  }
  if (!answer) return unknown();

  // Recorded like any gift, plus the organization's Twilio Pay fee on an approved card gift (donor_line_record_card).
  let r: Record<string, any>;
  try {
    r = await deps.rpc('donor_line_record_card', { p_org: o.org_id, p_id: g.id, p_result: answer });
  } catch {
    return c.end(bye(answer.xResult === 'A' ? `Thank you. Your gift went through. Your confirmation number is ${spell(answer.xRefNum ?? '')}. Goodbye.` : 'Please call the office to confirm your gift. Goodbye.'));
  }
  if (r.status !== 'approved') {
    s.gateway = undefined;
    await c.put(o.org_id);
    return retry('The card was declined.') ?? c.end(bye('The card was declined. Please call the office. Goodbye.'));
  }
  const last4 = String(r.masked_card ?? '').slice(-4);
  return thanked(c, `Your gift of ${money(Number(r.amount))} went through on your card ending in ${spell(last4)}.`, String(r.ref_num ?? ''));
}

// ---------------------------------------------------------------------------
// The receipt, after the gift
// ---------------------------------------------------------------------------
const askField = (f: Field, lead = '') => speech('heard', f.kind === 'email' ? `${lead}Please say your email address.` : `${lead}Please say your ${f.label}.`);

/** The next receipt question; after the last, the name and email go on the gift and the receipt is requested. */
async function nextField(c: Ctx, i: number): Promise<Reply> {
  const r = c.s.receipt!;
  r.field = i; r.heard = undefined; c.s.tries = 0;
  await c.put(c.o.org_id);
  const f = RECEIPT_FIELDS[i];
  if (f) return ok(askField(f));
  try {
    await c.deps.rpc('donor_line_receipt', { p_org: c.o.org_id, p_id: c.s.gateway!.id, p_first: r.first_name, p_last: r.last_name, p_email: r.email });
  } catch {
    return c.end(bye('We couldn\'t save that right now. Your gift is saved; please call the office for your receipt. Goodbye.'));
  }
  return c.end(bye(`Thank you, ${r.first_name}. Your receipt will be emailed to ${sayEmail(r.email!)}. Goodbye.`));
}
