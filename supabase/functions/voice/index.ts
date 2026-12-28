// The phone line (Phase 10): a campaign's numbers by keypad, at the organization's number. Twilio calls this
// for each step of the call; every request is checked against Twilio's signature. JWT verification is off.
//
//   Call in        -> "Enter the campaign number, then pound. Fundraisers, press star for your campaigns."
//                     When the organization's donor phone line is on (Shulim, 2026-12-28): "To check a campaign
//                     balance, press 1. To make a donation, press 2." first (step=start); 2 transfers the call to the
//                     organization's donation number with <Dial> (step=dialed when it ends)
//   step=campaign  -> a registered fundraiser's campaign is read out; anyone else is asked for the PIN
//   step=pin       -> the PIN is checked (three tries, five wrong PINs an hour lock the phone)
//   step=menu      -> after a campaign's numbers, a known caller (donor, fundraiser or admin on file) of a campaign
//                     with teams may press 1 to hear its teams or 2 for another campaign (Moshe Henig, 2026-11-11)
//   step=team      -> the teams are read as a numbered list; the caller presses a team's number, then pound
//
// While the organization's phone line is off, calls are rejected, which Twilio doesn't bill. Card payments by
// phone are not here: they wait for the decision on Twilio <Pay> (see docs/PLATFORM_ROADMAP.md, Phase 10).
// With &org=<id> and that organization's own Twilio keys, its auth token checks the signature instead.
import { apiHeaders } from '../_shared/keys.ts';

const url = Deno.env.get('SUPABASE_URL')!;
const platformTwilioToken = Deno.env.get('TWILIO_AUTH_TOKEN') ?? null;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const E164 = /^\+[1-9]\d{7,14}$/;

async function rpc(name: string, args: unknown) {
  const res = await fetch(`${url}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`${name}: ${res.status}`);
  // A function that returns nothing answers 204 with an empty body; reading that as JSON broke the phone line
  // on 2026-11-11 (Twilio error 11200 at step=campaign).
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

const toBase64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b)));
async function twilioSigned(req: Request, publicUrl: string, form: URLSearchParams, token: string | null) {
  const signature = req.headers.get('x-twilio-signature');
  if (!token || !signature) return false;
  const data = publicUrl + [...form.keys()].sort().map(k => k + form.get(k)).join('');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(token), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  return toBase64(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data))) === signature;
}

const esc = (t: string) => t.replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]!));
const twiml = (body: string) => new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`, { headers: { 'Content-Type': 'text/xml' } });
// The phone system's voice (Moshe Henig, 2026-12-28): the same clear male voice as the donation line.
const VOICE = 'Polly.Matthew-Neural';
const say = (t: string) => `<Say voice="${VOICE}">${esc(t)}</Say>`;
const money = (n: number) => `${n < 0 ? 'minus ' : ''}$${Math.abs(n).toFixed(2)}`;
// Read digits one by one so "1001" isn't "one thousand and one".
const spell = (id: string) => id.split('').join(' ');
// A campaign's number as the caller knows it: AppSheet's campaigns are stored as AS-<number>; the caller keys and hears
// just the number (Moshe Henig, 2026-12-27).
const spellCampaign = (id: string) => spell(id.replace(/^AS-/i, ''));

interface Campaign { id: string; name: string; raised: number; expenses: number; balance: number; pending: number }
const summary = (c: Campaign) =>
  `Campaign ${spellCampaign(c.id)}, ${c.name}. Raised ${money(c.raised)}. Expenses ${money(c.expenses)}. Balance ${money(c.balance)}.` +
  (c.pending ? ` Pending ${money(c.pending)}.` : '');

Deno.serve(async req => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const u = new URL(req.url);
  const orgParam = u.searchParams.get('org');
  if (orgParam && !UUID.test(orgParam)) return new Response('Unknown organization', { status: 400 });
  const form = new URLSearchParams(await req.text());
  const [own] = orgParam ? await rpc('org_messaging_keys', { p_org: orgParam }) as { twilio_token: string | null }[] : [];
  const publicUrl = `${url}/functions/v1/voice${u.search}`;
  if (!await twilioSigned(req, publicUrl, form, own?.twilio_token ?? platformTwilioToken)) return new Response('Bad signature', { status: 401 });

  const [org] = await rpc('phone_org', { p_to: form.get('To') }) as { org_id: string; org_name: string; voice: boolean }[];
  if (!org?.voice) return twiml('<Reject/>');
  const from = form.get('From') ?? '';
  const digits = (form.get('Digits') ?? '').trim();
  const step = u.searchParams.get('step');
  const keep = orgParam ? `&amp;org=${orgParam}` : '';
  const askCampaign = (lead = '') =>
    `<Gather input="dtmf" finishOnKey="#" timeout="8" action="voice?step=campaign${keep}">` +
    say(`${lead}Enter the campaign number, then press pound. Fundraisers calling from a registered phone, press star, then pound, for your campaigns.`) +
    `</Gather>${say('We didn’t get a number. Goodbye.')}<Hangup/>`;
  const askPin = (campaign: string, tries: number, lead = '') =>
    `<Gather input="dtmf" finishOnKey="#" timeout="8" action="voice?step=pin&amp;c=${encodeURIComponent(campaign)}&amp;n=${tries}${keep}">` +
    say(`${lead}Enter the PIN for campaign ${spellCampaign(campaign)}, then press pound.`) + `</Gather>${say('Goodbye.')}<Hangup/>`;

  // The donation line: the organization's own donation number, offered only while its donor phone line is on (read
  // from the database each time; never hardcoded). If the lookup fails, the balance line works as before.
  const donationNumber = async () =>
    (await rpc('phone_donation_number', { p_org: org.org_id, p_to: form.get('To') ?? '' })
      .catch(e => { console.error('voice: donation line lookup failed', String(e)); return null; })) as string | null;
  const startMenu = (tries: number, lead = '') =>
    `<Gather input="dtmf" numDigits="1" timeout="8" actionOnEmptyResult="true" action="voice?step=start&amp;n=${tries}${keep}">` +
    say(`${lead}To check a campaign balance, press 1. To make a donation, press 2.`) + `</Gather>`;
  // The caller's own number goes along as the caller ID (when it's a real E.164 number), so the donation line still
  // knows who's calling; the caller hears ringing until the donation line answers.
  const transfer = (number: string) =>
    say('Transferring you to our donation line.') +
    `<Dial${E164.test(from) ? ` callerId="${esc(from)}"` : ''} answerOnBridge="true" timeout="30" action="voice?step=dialed${keep}">${esc(number)}</Dial>`;

  const call = form.get('CallSid') ?? '';
  type Team ={ n: number; id: string; name: string; raised: number };
  const teamsOf = async (campaign: string): Promise<Team[]> => {
    const list = call ? await rpc('phone_teams', { p_org: org.org_id, p_from: from, p_call: call, p_campaign: campaign }) : [];
    return Array.isArray(list) ? list : [];
  };
  // After a campaign's numbers: known callers of a campaign with teams get the Teams option; everyone else, as before.
  // The Teams option is an extra: if anything about it fails, the caller still hears the campaign as before.
  const reached = async (c: Campaign) => {
    let teams: Team[] = [];
    try {
      if (call) await rpc('phone_call_reached', { p_org: org.org_id, p_call: call, p_campaign: c.id });
      teams = await teamsOf(c.id);
    } catch (e) {
      console.error('voice: teams option skipped', String(e));
    }
    if (!teams.length) return twiml(say(summary(c)) + askCampaign('For another campaign, '));
    return twiml(say(summary(c)) + menu(c.id));
  };
  const menu = (campaign: string, again = false) =>
    `<Gather input="dtmf" numDigits="1" timeout="8" action="voice?step=menu&amp;c=${encodeURIComponent(campaign)}${keep}">` +
    say(`To hear ${again ? 'the teams again' : "this campaign's teams"}, press 1. For another campaign, press 2.`) + `</Gather>` + askCampaign();
  const askTeam = (campaign: string, teams: Team[], lead = '') =>
    `<Gather input="dtmf" finishOnKey="#" timeout="10" action="voice?step=team&amp;c=${encodeURIComponent(campaign)}${keep}">` +
    say(`${lead}${teams.map(t => `For ${t.name}, press ${t.n}.`).join(' ')} Then press pound.`) + `</Gather>` + askCampaign();

  const answer = async (campaign: string | null, pin: string | null) =>
    await rpc('phone_lookup', { p_org: org.org_id, p_channel: 'voice', p_from: from, p_campaign: campaign, p_pin: pin }) as
      { outcome: string; campaign?: Campaign; campaigns?: Campaign[]; campaign_id?: string };

  if (!step) {
    if (await donationNumber()) return twiml(startMenu(1, `Welcome to ${org.org_name}. `));
    return twiml(askCampaign(`Welcome to ${org.org_name}. `));
  }

  // The opening menu: 1 the campaign balance, 2 the donation line. A wrong key or no key asks again (three times).
  if (step === 'start') {
    const number = await donationNumber();
    if (digits === '1' || !number) return twiml(askCampaign());   // (the donation line was turned off meanwhile: balances)
    if (digits === '2') return twiml(transfer(number));
    const tries = Number(u.searchParams.get('n') ?? '1');
    if (tries >= 3) return twiml(say('We didn’t get a choice. Goodbye.') + '<Hangup/>');
    return twiml(startMenu(tries + 1, digits ? 'That isn’t one of the choices. ' : 'Sorry, we didn’t get that. '));
  }

  // The transferred call ended: hang up, or say so if the donation line didn't answer.
  if (step === 'dialed') {
    const status = form.get('DialCallStatus') ?? '';
    if (status === 'completed' || status === 'answered') return twiml('<Hangup/>');
    return twiml(say('We couldn’t reach the donation line right now. Please call again later. Goodbye.') + '<Hangup/>');
  }

  if (step === 'campaign') {
    if (digits === '*' || digits === '') {
      const r = await answer(null, null);
      if (r.outcome === 'list') {
        const list = r.campaigns ?? [];
        return twiml(askCampaign(list.length
          ? `${list.map(c => `Campaign ${spellCampaign(c.id)}, ${c.name}, balance ${money(c.balance)}.`).join(' ')} For details, `
          : 'This phone has no active campaigns. '));
      }
      return twiml(askCampaign('This phone isn’t registered to a fundraiser. '));
    }
    if (!/^\d{1,10}$/.test(digits)) return twiml(askCampaign('That isn’t a campaign number. '));
    // The campaign with exactly that number, or else the one stored as AS-<number>; never a deleted one. Any status,
    // as the balance line has always answered archived and closed campaigns. Unknown: the digits as keyed.
    const id = await (rpc('phone_campaign_id', { p_org: org.org_id, p_digits: digits, p_any_status: true }) as Promise<string | null>)
      .catch(e => { console.error('voice: campaign id lookup failed', String(e)); return null; }) ?? digits;
    const r = await answer(id, null);
    if (r.outcome === 'answered') return reached(r.campaign!);
    if (r.outcome === 'needs_pin') return twiml(askPin(r.campaign_id ?? id, 1));
    if (r.outcome === 'locked') return twiml(say('Too many wrong PINs from this phone. Please try again in an hour. Goodbye.') + '<Hangup/>');
    return twiml(askCampaign('There’s no campaign with that number. '));
  }

  if (step === 'pin') {
    const campaign = u.searchParams.get('c') ?? '';
    const tries = Number(u.searchParams.get('n') ?? '1');
    const r = await answer(campaign, digits);
    if (r.outcome === 'answered') return reached(r.campaign!);
    if (r.outcome === 'locked') return twiml(say('Too many wrong PINs from this phone. Please try again in an hour. Goodbye.') + '<Hangup/>');
    if (r.outcome === 'wrong_pin' && tries < 3) return twiml(askPin(campaign, tries + 1, 'That PIN doesn’t match. '));
    return twiml(say('That PIN doesn’t match. Goodbye.') + '<Hangup/>');
  }

  // The Teams option and the team list: only for a known caller on a call that reached this campaign (checked by
  // the database), so no one is asked for a team before pressing Teams, and callers not on file never hear it.
  if (step === 'menu' || step === 'team') {
    const campaign = u.searchParams.get('c') ?? '';
    const teams = await teamsOf(campaign).catch(e => { console.error('voice: teams list failed', String(e)); return [] as Team[]; });
    if (!teams.length) return twiml(askCampaign());
    if (step === 'menu') {
      if (digits === '1') return twiml(askTeam(campaign, teams, `Campaign ${spellCampaign(campaign)} has ${teams.length} team${teams.length === 1 ? '' : 's'}. `));
      return twiml(askCampaign());
    }
    const choice = /^\d{1,3}$/.test(digits) ? Number(digits) : NaN;
    const t = Number.isFinite(choice)
      ? await (rpc('phone_pick_team', { p_org: org.org_id, p_from: from, p_call: call, p_campaign: campaign, p_choice: choice }) as Promise<Team | null>)
          .catch(e => { console.error('voice: team pick failed', String(e)); return null; })
      : null;
    if (!t) return twiml(askTeam(campaign, teams, 'That isn’t one of the team numbers. '));
    return twiml(say(`Team ${spell(t.id)}, ${t.name}. Raised ${money(Number(t.raised))}.`) + menu(campaign, true));
  }

  return twiml(askCampaign());
});
