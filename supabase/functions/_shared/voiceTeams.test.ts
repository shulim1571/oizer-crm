import { createHmac } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The phone line's Teams option (Moshe Henig, 2026-11-11), run against fake Twilio requests and a fake database.
const TOKEN = 'test-twilio-token';
const BASE = 'https://example.supabase.co';
let handler: (req: Request) => Promise<Response>;
let db: { fail?: boolean; known: boolean; teams: { n: number; id: string; name: string; raised: number }[]; reached: string[];
          donation?: string | null; donationFails?: boolean; donationArgs?: any[];
          ids?: Record<string, string | null>; idArgs?: any[]; idFails?: boolean; lookups?: string[] };

function call(params: Record<string, string>, query = '') {
  const form = new URLSearchParams({ To: '+18456134272', From: '+17185550101', CallSid: 'CA123', ...params });
  const publicUrl = `${BASE}/functions/v1/voice${query}`;
  // A test signature with a fake token.
  const sig = createHmac('sha1', TOKEN).update(publicUrl + [...form.keys()].sort().map(k => k + form.get(k)).join('')).digest('base64'); // nosemgrep: javascript.lang.security.audit.hardcoded-hmac-key.hardcoded-hmac-key
  return handler(new Request(`http://localhost/voice${query}`, { method: 'POST', headers: { 'x-twilio-signature': sig }, body: form.toString() }))
    .then(r => r.text());
}

beforeAll(async () => {
  (globalThis as any).Deno = {
    env: { get: (k: string) => ({ SUPABASE_URL: BASE, SUPABASE_SECRET_KEYS: '{"default":"sb_secret_test"}', TWILIO_AUTH_TOKEN: TOKEN } as Record<string, string>)[k] },
    serve: (h: typeof handler) => { handler = h; },
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const name = url.split('/rpc/')[1];
    const args = JSON.parse(String(init.body));
    const ok = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (name === 'phone_org') return ok([{ org_id: 'org', org_name: 'Oizer', voice: true }]);
    // The organization's donation number, only while its donor phone line is on (the database decides; sample number).
    if (name === 'phone_donation_number') {
      (db.donationArgs ??= []).push(args);
      return db.donationFails ? new Response('boom', { status: 500 }) : ok(db.donation ?? null);
    }
    // The campaign id the digits mean (the database: exact, else AS-<digits>); by default the digits themselves.
    if (name === 'phone_campaign_id') {
      (db.idArgs ??= []).push(args);
      if (db.idFails) return new Response('boom', { status: 500 });
      return ok(db.ids && args.p_digits in db.ids ? db.ids[args.p_digits] : args.p_digits);
    }
    if (name === 'phone_lookup') {
      if (args.p_campaign) (db.lookups ??= []).push(args.p_campaign);
      return ok(args.p_pin === '4321' || !args.p_pin && db.known
        ? { outcome: 'answered', campaign: { id: args.p_campaign ?? '1002', name: 'Oizer second', raised: 100, expenses: 0, balance: 100, pending: 0 } }
        : { outcome: 'needs_pin', campaign_id: args.p_campaign ?? '1002' });
    }
    // A function returning nothing answers 204 with an empty body, as PostgREST does (the 2026-11-11 outage).
    if (name === 'phone_call_reached') { db.reached.push(args.p_campaign); return new Response(null, { status: 204 }); }
    // The database gives teams only to a known caller on a call that reached the campaign.
    if (db.fail && name.startsWith('phone_') && name !== 'phone_org' && name !== 'phone_lookup') return new Response('boom', { status: 500 });
    if (name === 'phone_teams') return ok(db.known && db.reached.includes(args.p_campaign) ? db.teams : []);
    if (name === 'phone_pick_team') return ok(db.known && db.reached.includes(args.p_campaign) ? db.teams.find(t => t.n === args.p_choice) ?? null : null);
    throw new Error(`unexpected rpc ${name}`);
  });
  await import('../voice/index.ts');
});
beforeEach(() => { db = { known: true, teams: [{ n: 1, id: '1002A', name: 'Table 1', raised: 50 }, { n: 2, id: '1002C', name: 'Table 2', raised: 0 }], reached: [] }; });

describe('phone line Teams option', () => {
  it('is offered after the campaign is read, to a known caller of a campaign with teams', async () => {
    const xml = await call({ Digits: '1002' }, '?step=campaign');
    expect(xml).toContain('Campaign 1 0 0 2, Oizer second.');
    expect(xml).toContain("To hear this campaign&apos;s teams, press 1. For another campaign, press 2.");
    expect(xml).not.toContain('For Table 1');                       // no team asked for before Teams is pressed
  });

  it('reads the teams as a numbered list when 1 is pressed, and the caller picks one by number', async () => {
    await call({ Digits: '1002' }, '?step=campaign');
    const list = await call({ Digits: '1' }, '?step=menu&c=1002');
    expect(list).toContain('Campaign 1 0 0 2 has 2 teams. For Table 1, press 1. For Table 2, press 2. Then press pound.');
    const picked = await call({ Digits: '2' }, '?step=team&c=1002');
    expect(picked).toContain('Team 1 0 0 2 C, Table 2. Raised $0.00.');
    expect(await call({ Digits: '7' }, '?step=team&c=1002')).toContain('That isn’t one of the team numbers.');
  });

  it('is not offered to a caller whose number is not on file', async () => {
    db.known = false;
    const xml = await call({ Digits: '4321' }, '?step=pin&c=1002&n=1');
    expect(xml).toContain('Oizer second');
    expect(xml).not.toContain('teams');
    expect(await call({ Digits: '1' }, '?step=menu&c=1002')).not.toContain('For Table');
  });

  it('never stops the call: if the Teams part fails, the caller still hears the campaign', async () => {
    db.fail = true;
    const xml = await call({ Digits: '1002' }, '?step=campaign');
    expect(xml).toContain('Campaign 1 0 0 2, Oizer second.');
    expect(xml).toContain('For another campaign, Enter the campaign number');
    expect(await call({ Digits: '1' }, '?step=menu&c=1002')).toContain('Enter the campaign number');
  });

  it('asks a caller without a registered phone for the PIN, as before', async () => {
    db.known = false;
    expect(await call({ Digits: '1002' }, '?step=campaign')).toContain('Enter the PIN for campaign 1 0 0 2');
  });

  it('is not offered for a campaign without teams', async () => {
    db.teams = [];
    expect(await call({ Digits: '1002' }, '?step=campaign')).not.toContain('teams');
  });
});

// The balance line's way to the donation line (Shulim, 2026-12-28). Sample numbers only.
describe('phone line transfer to the donation line', () => {
  const DONATE = '+18456134801';

  it('without a donation line on, the call opens straight on the campaign number, as before', async () => {
    const xml = await call({});
    expect(xml).toContain('Welcome to Oizer. Enter the campaign number, then press pound.');
    expect(xml).not.toContain('To make a donation');
    expect(xml).not.toContain('<Dial');
    expect(db.donationArgs).toEqual([{ p_org: 'org', p_to: '+18456134272' }]);   // the organization and the number called
  });

  it('with the donation line on, opens with a one-key menu: 1 balances, 2 donation', async () => {
    db.donation = DONATE;
    const xml = await call({});
    expect(xml).toContain('<Gather input="dtmf" numDigits="1" timeout="8" actionOnEmptyResult="true" action="voice?step=start&amp;n=1">');
    expect(xml).toContain('Welcome to Oizer. To check a campaign balance, press 1. To make a donation, press 2.');
    expect(xml).not.toContain('Enter the campaign number');
    const one = await call({ Digits: '1' }, '?step=start&n=1');
    expect(one).toContain('Enter the campaign number, then press pound.');
    expect(one).not.toContain('<Dial');
  });

  it('2 transfers the call to the organization\'s donation number, with the caller\'s own caller ID', async () => {
    db.donation = DONATE;
    const xml = await call({ Digits: '2' }, '?step=start&n=1');
    expect(xml).toContain('<Say voice="Polly.Matthew-Neural">Transferring you to our donation line.</Say><Dial callerId="+17185550101" answerOnBridge="true" timeout="30" action="voice?step=dialed">+18456134801</Dial>');
    // A hidden or odd caller number isn't passed on (Twilio then shows the number called).
    const anon = await call({ Digits: '2', From: 'anonymous' }, '?step=start&n=1');
    expect(anon).toContain('<Dial answerOnBridge="true"');
    expect(anon).not.toContain('callerId');
  });

  it('a wrong key or no key asks again, three times, then says goodbye', async () => {
    db.donation = DONATE;
    expect(await call({ Digits: '7' }, '?step=start&n=1')).toContain('That isn’t one of the choices. To check a campaign balance, press 1.');
    const timeout = await call({ Digits: '' }, '?step=start&n=2');
    expect(timeout).toContain('Sorry, we didn’t get that. To check a campaign balance, press 1.');
    expect(timeout).toContain('action="voice?step=start&amp;n=3"');
    expect(await call({ Digits: '' }, '?step=start&n=3')).toContain('We didn’t get a choice. Goodbye.</Say><Hangup/>');
  });

  it('ends cleanly after the transfer, and says so when the donation line didn\'t answer', async () => {
    expect(await call({ DialCallStatus: 'completed' }, '?step=dialed')).toContain('<Response><Hangup/></Response>');
    expect(await call({ DialCallStatus: 'no-answer' }, '?step=dialed')).toContain('We couldn’t reach the donation line right now. Please call again later. Goodbye.</Say><Hangup/>');
  });

  it('keeps the organization in every next step, and falls back to balances if the donation line is off or the lookup fails', async () => {
    db.donation = null;
    expect(await call({ Digits: '2' }, '?step=start&n=1')).toContain('Enter the campaign number');   // turned off meanwhile
    db.donationFails = true;
    expect(await call({})).toContain('Welcome to Oizer. Enter the campaign number');
  });

  it('still checks Twilio\'s signature on every step', async () => {
    db.donation = DONATE;
    const form = new URLSearchParams({ To: '+18456134272', From: '+17185550101', CallSid: 'CA123', Digits: '2' });
    const res = await handler(new Request('http://localhost/voice?step=start&n=1', { method: 'POST', headers: { 'x-twilio-signature': 'forged' }, body: form.toString() }));
    expect(res.status).toBe(401);
  });
});

// The phone system's male voice (Moshe Henig, 2026-12-28).
describe('phone line voice', () => {
  it('every <Say> on the balance line uses the male voice', async () => {
    db.donation = '+18456134801';
    const replies = [await call({}), await call({ Digits: '1002' }, '?step=campaign'), await call({ Digits: '2' }, '?step=start&n=1'),
                     await call({ DialCallStatus: 'busy' }, '?step=dialed'), await call({ Digits: '9' }, '?step=start&n=3')];
    for (const xml of replies) {
      const says = xml.match(/<Say[^>]*>/g) ?? [];
      expect(says.length).toBeGreaterThan(0);
      for (const tag of says) expect(tag).toBe('<Say voice="Polly.Matthew-Neural">');
    }
  });
});

// AppSheet campaign ids (Moshe Henig, 2026-12-27): the caller keys 1005 for a campaign stored as AS-1005.
describe('phone line campaign numbers and AS- ids', () => {
  it('looks the digits up (any status, as the balance line always has) and reads the campaign by the number keyed', async () => {
    db.ids = { '1005': 'AS-1005' };
    const xml = await call({ Digits: '1005' }, '?step=campaign');
    expect(db.idArgs).toEqual([{ p_org: 'org', p_digits: '1005', p_any_status: true }]);
    expect(db.lookups).toEqual(['AS-1005']);
    expect(xml).toContain('Campaign 1 0 0 5, Oizer second.');
    expect(xml).not.toContain('A S');
  });

  it('asks for the PIN of the resolved campaign, by its number', async () => {
    db.ids = { '1005': 'AS-1005' }; db.known = false;
    const xml = await call({ Digits: '1005' }, '?step=campaign');
    expect(xml).toContain('action="voice?step=pin&amp;c=AS-1005&amp;n=1"');
    expect(xml).toContain('Enter the PIN for campaign 1 0 0 5, then press pound.');
    expect(await call({ Digits: '4321' }, '?step=pin&c=AS-1005&n=1')).toContain('Campaign 1 0 0 5, Oizer second.');
  });

  it('keeps the digits when nothing matches or the lookup fails, so the line works as before', async () => {
    db.ids = { '7777': null };
    await call({ Digits: '7777' }, '?step=campaign');
    db.idFails = true;
    await call({ Digits: '1002' }, '?step=campaign');
    expect(db.lookups).toEqual(['7777', '1002']);
  });
});
