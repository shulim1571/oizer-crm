import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Address suggestions nearby first (Moshe, 2026-12-01): each organization sets its own nearby area and state order.
const form = readFileSync('src/components/AddressRegionSetting.tsx', 'utf8');

describe('Address suggestions setting', () => {
  it('keeps the states in the order typed', () => {
    const body = form.slice(form.indexOf('export function parseStates'), form.indexOf('/** Looks up'));
    // Set keeps insertion order; nothing sorts them.
    expect(body).toContain('[...new Set(words.filter(w => w in STATE_CENTERS))]');
    expect(body).not.toContain('.sort(');
  });

  it('has a nearby area and a distance, looked up once when saved, per organization', () => {
    expect(form).toContain('<span>Nearby area first</span>');
    expect(form).toContain('placeholder="Brooklyn, NY"');
    expect(form).toContain('NEAR_MILES.map(m => <option key={m} value={m}>{m} miles</option>)');
    expect(form).toContain("supabase.functions.invoke('address-suggest', { body: { org: requestOrgId(), place } })");
    expect(form).toContain("supabase.from('settings').upsert({ org_id: orgId, key: ADDRESS_REGION_SETTING, value }, { onConflict: 'org_id,key' })");
    // The same name keeps its saved location: no new lookup.
    expect(form).toContain('if (near && near.name.toLowerCase() === nearText.trim().toLowerCase()) nextNear = { ...near, miles };');
  });
});
