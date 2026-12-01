import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cleanQuery, formatSuggestion, milesBetween, placeParams, readRegion, searchParams, toPlace, toSuggestions } from './azureMaps.ts';

// Azure Maps Search Address (api-version 1.0), US only, typeahead (Shulim, 2026-11-25). Sample data only.
const sample = {
  results: [
    { type: 'Point Address', address: { streetNumber: '123', streetName: 'Sample St', municipality: 'New York', municipalitySubdivision: 'Brooklyn', localName: 'Brooklyn', countrySubdivision: 'NY', countrySubdivisionCode: 'NY', postalCode: '11219', countryCode: 'US' } },
    { type: 'Point Address', address: { streetNumber: '123', streetName: 'Sample St', localName: 'Brooklyn', countrySubdivisionCode: 'NY', postalCode: '11219', countryCode: 'US' } },   // a repeat
    { type: 'Street', address: { streetName: 'Sample Ave', municipality: 'Lakewood, Lakewood Township', countrySubdivision: 'NJ', postalCode: '08701', countryCode: 'US' } },
    { type: 'Geography', address: { municipality: 'Brooklyn', countrySubdivision: 'NY', countryCode: 'US' } },   // a whole place
    { type: 'Point Address', address: { streetNumber: '1', streetName: 'Sample Rd', municipality: 'Toronto', countrySubdivision: 'ON', postalCode: 'M5V 1A1', countryCode: 'CA' } },
    { type: 'Point Address', address: { streetNumber: '9', streetName: 'Sample Ln', localName: 'Monsey', countrySubdivision: 'NY', postalCode: '109521234', countryCode: 'US' } },
  ],
};

describe('Azure Maps address suggestions', () => {
  it('looks up only 3 to 120 characters', () => {
    expect(cleanQuery('12')).toBeNull();
    expect(cleanQuery('  123  ')).toBe('123');
    expect(cleanQuery('123   Sample    St')).toBe('123 Sample St');
    expect(cleanQuery('x'.repeat(121))).toBeNull();
    expect(cleanQuery(42)).toBeNull();
  });

  it('asks Search Address 1.0 with typeahead, US only, and never puts the key in what it builds', () => {
    const p = searchParams('123 Sample St');
    expect(Object.fromEntries(p)).toEqual({ 'api-version': '1.0', query: '123 Sample St', typeahead: 'true', countrySet: 'US', limit: '8', language: 'en-US' });
    expect(p.has('subscription-key')).toBe(false);
  });

  it('keeps US street addresses with street, city, state and ZIP, without repeats or whole places', () => {
    expect(toSuggestions(sample)).toEqual([
      { street: '123 Sample St', city: 'Brooklyn', state: 'NY', zip: '11219', one_line: '123 Sample St, Brooklyn NY 11219', two_lines: '123 Sample St\nBrooklyn NY 11219' },
      { street: 'Sample Ave', city: 'Lakewood', state: 'NJ', zip: '08701', one_line: 'Sample Ave, Lakewood NJ 08701', two_lines: 'Sample Ave\nLakewood NJ 08701' },
      { street: '9 Sample Ln', city: 'Monsey', state: 'NY', zip: '10952', one_line: '9 Sample Ln, Monsey NY 10952', two_lines: '9 Sample Ln\nMonsey NY 10952' },
    ]);
    expect(toSuggestions(null)).toEqual([]);
    expect(toSuggestions({ results: 'x' })).toEqual([]);
  });

  it('formats in the one-field address layout', () => {
    expect(formatSuggestion({ street: '1 A St', city: 'Brooklyn', state: 'NY', zip: '11219' }, true)).toBe('1 A St, Brooklyn NY 11219');
  });

  it('the function requires sign-in (except from a payment page), books each lookup first, and never logs or returns the key', () => {
    const src = readFileSync('supabase/functions/address-suggest/index.ts', 'utf8');
    expect(src).toContain("} else if (!token) {\n    return reply({ error: 'Sign in to look up addresses' }, 401);");
    // A payment page must name a campaign (and a real organization id); its lookups are booked with the server key.
    expect(src).toContain('const fromPage = b.campaign !== undefined;');
    expect(src).toContain("/^[A-Za-z0-9-]{1,40}$/.test(b.campaign) || !/^[0-9a-f-]{36}$/i.test(b.org)");
    expect(src).toContain('rpc/address_suggest_public_begin');
    // The connection is only ever a keyed hash; its address is never logged or sent on.
    expect(src).toContain("crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }");
    expect(src).not.toMatch(/console\.\w+\([^)]*\bip\b/);
    expect(src).not.toMatch(/p_ip_hash: ip\b/);
    // Each lookup is booked (as the person, or for a payment page) before Azure is asked.
    // (The last Azure request is the suggestions one; the place lookup above it is booked with begin too.)
    expect(src.indexOf('await begin(token, b.org)')).toBeLessThan(src.lastIndexOf('await fetch(`${AZURE_SEARCH_ADDRESS}'));
    expect(src.indexOf('await beginPublic(')).toBeLessThan(src.lastIndexOf('await fetch(`${AZURE_SEARCH_ADDRESS}'));
    expect(src).not.toMatch(/console\.\w+\([^)]*(key|params|AZURE_SEARCH_ADDRESS)/);
    expect(src).not.toMatch(/reply\([^)]*key/);
    expect(src).toContain("import { apiHeaders } from '../_shared/keys.ts';");
  });

  // An organization's region (Shulim, 2026-11-25): only these states, or these first.
  it('reads the region setting: known states only, off when none', () => {
    expect(readRegion({ mode: 'only', states: ['ny', 'NJ', 'XX', 'NY'] })).toEqual({ mode: 'only', states: ['NY', 'NJ'] });
    expect(readRegion({ mode: 'prefer', states: ['CT'] })).toEqual({ mode: 'prefer', states: ['CT'] });
    expect(readRegion({ mode: 'off', states: ['NY'] })).toBeNull();
    expect(readRegion({ mode: 'only', states: ['XX'] })).toBeNull();
    expect(readRegion(null)).toBeNull();
  });

  it('points Azure at the region\'s first state and asks for more when a region is set', () => {
    const p = searchParams('123 Sample St', { mode: 'prefer', states: ['NJ', 'NY'] });
    expect([p.get('lat'), p.get('lon'), p.get('limit'), p.get('countrySet')]).toEqual(['40.2', '-74.7', '20', 'US']);
    expect(searchParams('123 Sample St').has('lat')).toBe(false);
  });

  it('shows only the region\'s addresses, or the region\'s first', () => {
    expect(toSuggestions(sample, { mode: 'only', states: ['NJ'] }).map(s => s.state)).toEqual(['NJ']);
    expect(toSuggestions(sample, { mode: 'prefer', states: ['NJ'] }).map(s => s.state)).toEqual(['NJ', 'NY', 'NY']);
    expect(toSuggestions(sample, { mode: 'only', states: ['CA'] })).toEqual([]);
  });

  it('the function reads the organization\'s region after the access check, and narrows with it', () => {
    const src = readFileSync('supabase/functions/address-suggest/index.ts', 'utf8');
    expect(src.indexOf('const refused = fromPage')).toBeLessThan(src.indexOf('const region = await orgRegion(b.org)'));
    expect(src).toContain('searchParams(query, region)');
    expect(src).toContain('toSuggestions(await res.json().catch(() => null), region)');
    expect(src).toContain('key=eq.address_region');
  });
});

// Nearby first (Moshe, 2026-12-01): an organization's nearby area ranks first, then its states in the order listed.
describe('address suggestions nearby first', () => {
  const at = (n: string, city: string, state: string, zip: string, lat: number, lon: number) =>
    ({ type: 'Point Address', position: { lat, lon }, address: { streetNumber: n, streetName: 'Sample Ave', localName: city, countrySubdivisionCode: state, postalCode: zip, countryCode: 'US' } });
  // Azure's order: Albany, Newark, Brooklyn, Ohio, Monsey (sample addresses).
  const data = { results: [
    at('1', 'Albany', 'NY', '12207', 42.65, -73.75), at('2', 'Newark', 'NJ', '07102', 40.73, -74.17),
    at('3', 'Brooklyn', 'NY', '11219', 40.63, -73.99), at('4', 'Columbus', 'OH', '43215', 39.96, -83.0),
    at('5', 'Monsey', 'NY', '10952', 41.11, -74.07),
  ] };
  const brooklyn = { name: 'Brooklyn, NY', lat: 40.6501, lon: -73.9496, miles: 15 };

  it('reads a nearby area with the states, in their order', () => {
    expect(readRegion({ mode: 'prefer', states: ['ny', 'NJ'], near: brooklyn })).toEqual({ mode: 'prefer', states: ['NY', 'NJ'], near: brooklyn });
    expect(readRegion({ mode: 'prefer', states: [], near: brooklyn })).toEqual({ mode: 'prefer', states: [], near: brooklyn });   // a nearby area alone
    expect(readRegion({ mode: 'prefer', states: ['NY'], near: { name: 'Nowhere', lat: 'x', lon: 0 } })).toEqual({ mode: 'prefer', states: ['NY'] });
    expect(readRegion({ mode: 'prefer', states: ['NY'], near: { name: 'B', lat: 40.6, lon: -73.9 } })!.near!.miles).toBe(15);   // the usual distance
    expect(readRegion({ mode: 'off', states: ['NY'], near: brooklyn })).toBeNull();
  });

  it('ranks the nearby area first, then each state in order, then the rest, each in Azure\'s order', () => {
    const r = toSuggestions(data, { mode: 'prefer', states: ['NY', 'NJ'], near: brooklyn }).map(s => s.city);
    expect(r).toEqual(['Brooklyn', 'Newark', 'Albany', 'Monsey', 'Columbus']);   // Newark is within 15 miles: nearby, after Brooklyn (NY first)
    const tight = toSuggestions(data, { mode: 'prefer', states: ['NY', 'NJ'], near: { ...brooklyn, miles: 5 } }).map(s => s.city);
    expect(tight).toEqual(['Brooklyn', 'Albany', 'Monsey', 'Newark', 'Columbus']);   // NY before NJ, then the rest
    expect(toSuggestions(data, { mode: 'prefer', states: ['NJ', 'NY'] }).map(s => s.city)).toEqual(['Newark', 'Albany', 'Brooklyn', 'Monsey', 'Columbus']);
    expect(toSuggestions(data, { mode: 'only', states: ['NY'], near: { ...brooklyn, miles: 5 } }).map(s => s.city)).toEqual(['Brooklyn', 'Albany', 'Monsey']);
  });

  it('points Azure at the nearby area', () => {
    const p = searchParams('12 Sample', { mode: 'prefer', states: ['NY', 'NJ'], near: brooklyn });
    expect([p.get('lat'), p.get('lon'), p.get('limit')]).toEqual(['40.6501', '-73.9496', '20']);
  });

  it('measures miles', () => {
    expect(milesBetween([40.6501, -73.9496], [40.73, -74.17])).toBeGreaterThan(10);
    expect(milesBetween([40.6501, -73.9496], [40.73, -74.17])).toBeLessThan(15);
  });

  it('looks up a place once for the setting', () => {
    expect(placeParams('Brooklyn, NY').get('typeahead')).toBeNull();
    expect(placeParams('Brooklyn, NY').get('limit')).toBe('1');
    expect(toPlace({ results: [{ position: { lat: 40.65, lon: -73.95 }, address: { localName: 'Brooklyn', countrySubdivisionCode: 'NY', countryCode: 'US' } }] }))
      .toEqual({ name: 'Brooklyn, NY', lat: 40.65, lon: -73.95 });
    expect(toPlace({ results: [] })).toBeNull();
    expect(toPlace({ results: [{ position: { lat: 51.5, lon: -0.1 }, address: { countryCode: 'GB', municipality: 'London' } }] })).toBeNull();
  });

  it('the function looks a place up only for signed-in staff, booked like a lookup', () => {
    const src = readFileSync('supabase/functions/address-suggest/index.ts', 'utf8');
    const place = src.slice(src.indexOf('if (b.place !== undefined) {'), src.indexOf('const query = cleanQuery(b.query);'));
    expect(place).toContain("if (fromPage || !place) return reply({ error: 'Type a place, for example Brooklyn, NY' }, 400);");
    expect(place.indexOf('await begin(token, b.org)')).toBeLessThan(place.indexOf('await fetch('));
    expect(place).not.toMatch(/reply\([^)]*placeKey/);
  });

  it("Oizer's own setting favors Brooklyn, then NY, then NJ, added only when it has none", () => {
    const m = readFileSync('supabase/migrations/20261222010700_oizer_address_near.sql', 'utf8');
    expect(m).toContain("where o.slug = 'oizer'");
    expect(m).toContain('on conflict (org_id, key) do nothing;');
    expect(m).toContain("'states', jsonb_build_array('NY', 'NJ')");
    expect(m).toContain("jsonb_build_object('name', 'Brooklyn, NY', 'lat', 40.6501, 'lon', -73.9496, 'miles', 15)");
  });
});

