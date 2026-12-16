// Donor phone line (Shulim, 2026-12-16): Twilio posts each step of a donor's call here (the number's voice webhook and
// every <Gather> and <Pay> action). Deployed with JWT verification off: every request must carry a valid
// X-Twilio-Signature from the Twilio account of the organization answering at the number called, or it's refused.
// The call itself is in ../_shared/donorLine.ts. Keys: the organization's own (Twilio, card vault, Sola), read from
// the database with the server key; nothing is in this file or in function secrets.
import { handle } from '../_shared/donorLine.ts';
import { apiHeaders } from '../_shared/keys.ts';

const url = Deno.env.get('SUPABASE_URL')!;

async function rpc(name: string, args: Record<string, unknown>) {
  const res = await fetch(`${url}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { ...apiHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(body?.message ?? `${name} failed (${res.status})`);
  return body;
}

Deno.serve(async req => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const u = new URL(req.url);
  // The address exactly as Twilio called it, which the signature covers.
  const publicUrl = `${url}/functions/v1/donate-line${u.search}`;
  const form = new URLSearchParams(await req.text());
  try {
    const r = await handle(publicUrl, form, req.headers.get('x-twilio-signature'), { rpc, fetch });
    return new Response(r.body, { status: r.status, headers: { 'Content-Type': r.status === 200 ? 'text/xml' : 'text/plain' } });
  } catch (e) {
    // Only the step and the error's kind: nothing the caller said or entered.
    console.error('donate-line: step %s failed: %s', u.searchParams.get('step') ?? 'start', e instanceof Error ? e.name : 'error');
    return new Response('<?xml version="1.0" encoding="UTF-8"?><Response><Say>Sorry, something went wrong. Please call the office. Goodbye.</Say><Hangup/></Response>',
      { headers: { 'Content-Type': 'text/xml' } });
  }
});
