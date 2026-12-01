// Azure Maps Search Address (api-version 1.0) for address suggestions while typing (Shulim, 2026-11-25): US only,
// typeahead. The key (AZURE_MAPS_KEY) is added by the caller and never logged or returned.

export const AZURE_SEARCH_ADDRESS = 'https://atlas.microsoft.com/search/address/json';
export const MIN_QUERY = 3;
export const MAX_QUERY = 120;
export const MAX_SUGGESTIONS = 5;

/**
 * The organization's region for suggestions (Shulim, 2026-11-25), the setting address_region: one or more states, and
 * whether to show only addresses there or show them first. Null when not set.
 *
 * Nearby first (Moshe, 2026-12-01): the states rank in the order listed (NY, then NJ), and an optional nearby area
 * (near: a place, its location and a distance in miles) ranks addresses within that distance ahead of the rest. Azure's
 * own ranking is pointed at the nearby area (else the first state). Each organization sets its own; nothing is
 * assumed for an organization that hasn't.
 */
export interface Near { name: string; lat: number; lon: number; miles: number }
export interface Region { mode: 'only' | 'prefer'; states: string[]; near?: Near }
export const NEAR_MILES = [5, 10, 15, 25, 50];
export const DEFAULT_NEAR_MILES = 15;

/** Roughly the middle of each state (and DC), to point Azure's ranking at the region. */
export const STATE_CENTERS: Record<string, [number, number]> = {
  AL: [32.8, -86.8], AK: [61.4, -152.3], AZ: [34.2, -111.7], AR: [34.9, -92.4], CA: [37.2, -119.7], CO: [39.0, -105.5],
  CT: [41.6, -72.7], DE: [39.0, -75.5], DC: [38.9, -77.0], FL: [28.6, -82.4], GA: [32.7, -83.4], HI: [20.8, -156.3],
  ID: [44.4, -114.6], IL: [40.0, -89.2], IN: [39.9, -86.3], IA: [42.1, -93.5], KS: [38.5, -98.4], KY: [37.5, -85.3],
  LA: [31.1, -92.0], ME: [45.4, -69.2], MD: [39.0, -76.8], MA: [42.3, -71.8], MI: [44.3, -85.4], MN: [46.3, -94.3],
  MS: [32.7, -89.7], MO: [38.4, -92.5], MT: [47.0, -109.6], NE: [41.5, -99.8], NV: [39.3, -116.6], NH: [43.7, -71.6],
  NJ: [40.2, -74.7], NM: [34.4, -106.1], NY: [42.9, -75.5], NC: [35.6, -79.4], ND: [47.5, -100.5], OH: [40.3, -82.8],
  OK: [35.6, -97.5], OR: [43.9, -120.6], PA: [40.9, -77.8], RI: [41.7, -71.5], SC: [33.9, -80.9], SD: [44.4, -100.2],
  TN: [35.9, -86.4], TX: [31.5, -99.3], UT: [39.3, -111.7], VT: [44.1, -72.7], VA: [37.5, -78.9], WA: [47.4, -120.5],
  WV: [38.6, -80.6], WI: [44.6, -89.9], WY: [43.0, -107.6],
};

/** A saved nearby area, or undefined when it's missing or doesn't hold a US-ish location. */
export function readNear(v: unknown): Near | undefined {
  const n = v as { name?: unknown; lat?: unknown; lon?: unknown; miles?: unknown } | null;
  if (!n || typeof n !== 'object') return undefined;
  const lat = Number(n.lat), lon = Number(n.lon), miles = Number(n.miles ?? DEFAULT_NEAR_MILES);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < 15 || lat > 72 || lon < -180 || lon > -60) return undefined;
  return { name: String(n.name ?? '').trim().slice(0, 80), lat, lon, miles: Number.isFinite(miles) && miles > 0 ? Math.min(miles, 100) : DEFAULT_NEAR_MILES };
}

/** The setting's value as a region: known two-letter states only, in the order given; null when it's off or names
 *  neither a state nor a nearby area. */
export function readRegion(v: unknown): Region | null {
  const r = v as { mode?: unknown; states?: unknown; near?: unknown } | null;
  if (!r || (r.mode !== 'only' && r.mode !== 'prefer')) return null;
  const states = Array.isArray(r.states) ? [...new Set(r.states.map(x => String(x).trim().toUpperCase()).filter(x => x in STATE_CENTERS))] : [];
  const near = readNear(r.near);
  if (!states.length && !near) return null;
  return near ? { mode: r.mode, states, near } : { mode: r.mode, states };
}

/** Miles between two points (haversine). */
export function milesBetween(a: [number, number], b: [number, number]): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

/** What was typed, tidied, or null when it's too short or too long to look up. */
export function cleanQuery(q: unknown): string | null {
  if (typeof q !== 'string') return null;
  const t = q.replace(/\s+/g, ' ').trim();
  return t.length >= MIN_QUERY && t.length <= MAX_QUERY ? t : null;
}

/**
 * The request's query string, without the key (the caller appends subscription-key). With a region, Azure is pointed at
 * its nearby area, else its first state (lat/lon only ranks, it doesn't limit), and asked for more, so enough are
 * left after ranking and narrowing.
 */
export function searchParams(query: string, region: Region | null = null): URLSearchParams {
  const p = new URLSearchParams({
    'api-version': '1.0', query, typeahead: 'true', countrySet: 'US', limit: String(region ? 20 : MAX_SUGGESTIONS + 3), language: 'en-US',
  });
  const center: [number, number] | undefined = region?.near ? [region.near.lat, region.near.lon] : region ? STATE_CENTERS[region.states[0]] : undefined;
  if (center) { p.set('lat', String(center[0])); p.set('lon', String(center[1])); }
  return p;
}

/** Looking up a place (a city and state, or a ZIP) for the nearby area: one result, not typeahead. */
export function placeParams(place: string): URLSearchParams {
  return new URLSearchParams({ 'api-version': '1.0', query: place, countrySet: 'US', limit: '1', language: 'en-US' });
}

/** The place found: its name as Azure gives it and its location; null when nothing usable came back. */
export function toPlace(data: unknown): { name: string; lat: number; lon: number } | null {
  const r = (data as { results?: { position?: { lat?: number; lon?: number }; address?: AzureAddress }[] } | null)?.results?.[0];
  const lat = Number(r?.position?.lat), lon = Number(r?.position?.lon);
  if (!r || !Number.isFinite(lat) || !Number.isFinite(lon) || (r.address?.countryCode && r.address.countryCode !== 'US')) return null;
  const a = r.address ?? {};
  const city = (a.localName || a.municipalitySubdivision || String(a.municipality ?? '').split(',')[0] || '').trim();
  const state = String(a.countrySubdivisionCode || a.countrySubdivision || '').trim().toUpperCase();
  const name = [city, state].filter(Boolean).join(', ') || String(a.freeformAddress ?? '').trim();
  return name ? { name, lat, lon } : null;
}

export interface AzureAddress {
  streetNumber?: string; streetName?: string; municipality?: string; municipalitySubdivision?: string; localName?: string;
  countrySubdivision?: string; countrySubdivisionCode?: string; postalCode?: string; countryCode?: string; freeformAddress?: string;
}
export interface Suggestion { street: string; city: string; state: string; zip: string; one_line: string; two_lines: string }

/** "123 Main St, Brooklyn NY 11219", or on two lines: the one-field address layout donors and payees keep. */
export function formatSuggestion(s: Pick<Suggestion, 'street' | 'city' | 'state' | 'zip'>, oneLine: boolean): string {
  const line2 = [s.city, [s.state, s.zip].filter(Boolean).join(' ')].filter(Boolean).join(' ');
  return [s.street, line2].filter(Boolean).join(oneLine ? ', ' : '\n');
}

/**
 * Street addresses from Azure's results: US only, each with a street, city, two-letter state and 5-digit ZIP; places
 * that aren't addresses (a whole city or ZIP code) and repeats are left out.
 */
export function toSuggestions(data: unknown, region: Region | null = null): Suggestion[] {
  const results = (data as { results?: { type?: string; address?: AzureAddress; position?: { lat?: number; lon?: number } }[] } | null)?.results;
  if (!Array.isArray(results)) return [];
  const out: Suggestion[] = [];
  const near = new Set<Suggestion>();   // within the nearby area's distance
  const seen = new Set<string>();
  for (const r of results) {
    const a = r?.address;
    if (!a || (a.countryCode && a.countryCode !== 'US') || !a.streetName) continue;
    if (r.type && !['Point Address', 'Address Range', 'Street', 'Cross Street'].includes(r.type)) continue;
    const street = [a.streetNumber, a.streetName].filter(Boolean).join(' ').trim();
    // The mailing city: Azure's local name where it has one (Brooklyn, not New York), else the first municipality name.
    const city = (a.localName || a.municipalitySubdivision || String(a.municipality ?? '').split(',')[0] || '').trim();
    const state = String(a.countrySubdivisionCode || a.countrySubdivision || '').trim().toUpperCase();
    const zip = String(a.postalCode ?? '').trim().slice(0, 5);
    if (!street || !city || !/^[A-Z]{2}$/.test(state) || !/^\d{5}$/.test(zip)) continue;
    const parts = { street, city, state, zip };
    const one_line = formatSuggestion(parts, true);
    if (seen.has(one_line)) continue;
    seen.add(one_line);
    const sug = { ...parts, one_line, two_lines: formatSuggestion(parts, false) };
    const lat = Number(r.position?.lat), lon = Number(r.position?.lon);
    if (region?.near && Number.isFinite(lat) && Number.isFinite(lon) && milesBetween([region.near.lat, region.near.lon], [lat, lon]) <= region.near.miles) near.add(sug);
    out.push(sug);
  }
  if (!region) return out.slice(0, MAX_SUGGESTIONS);
  // Nearby first, then each state in the order listed, then the rest (or, for "only", nothing else; a nearby address
  // counts as in the region). Within the nearby addresses the states keep their order too (Brooklyn before Newark).
  // Otherwise Azure's order stays, so the best match for what was typed still leads within each group.
  const stateRank = (x: Suggestion) => { const i = region.states.indexOf(x.state); return i >= 0 ? i : region.states.length; };
  const ranked = out.map((x, i) => ({ x, i, nearby: near.has(x) ? 0 : 1, st: stateRank(x) }))
    .filter(r => region.mode !== 'only' || r.nearby === 0 || r.st < region.states.length)
    .sort((a, b) => a.nearby - b.nearby || a.st - b.st || a.i - b.i).map(r => r.x);
  return ranked.slice(0, MAX_SUGGESTIONS);
}
