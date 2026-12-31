// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The interface accent per organization (Moshe Henig, approved by Shulim, 2026-12-31). Sample organization ids only.
const rpc = vi.fn();
vi.mock('./supabase', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
const { ACCENTS, applyAccent, isAccent, setAccent } = await import('./accent');
const css = readFileSync('src/styles.css', 'utf8');

describe('accent per organization', () => {
  beforeEach(() => { rpc.mockReset(); localStorage.clear(); delete document.documentElement.dataset.accent; });

  it('offers Fund teal (the default) and the earlier indigo', () => {
    expect(ACCENTS.map(a => [a.value, a.swatch])).toEqual([['teal', '#0E8A74'], ['indigo', '#4F46E5']]);
    expect(isAccent('indigo')).toBe(true);
    expect(isAccent('#4f46e5')).toBe(false);
  });

  it('puts indigo on the page and leaves teal as the default (no attribute)', () => {
    setAccent('indigo');
    expect(document.documentElement.dataset.accent).toBe('indigo');
    setAccent('teal');
    expect(document.documentElement.dataset.accent).toBeUndefined();
  });

  it('reads the organization\'s accent from the database, remembers it, and falls back to teal', async () => {
    rpc.mockResolvedValueOnce({ data: 'indigo' });
    expect(await applyAccent('org-sample-1')).toBe('indigo');
    expect(rpc).toHaveBeenCalledWith('org_accent', { p_org: 'org-sample-1' });
    expect(document.documentElement.dataset.accent).toBe('indigo');
    expect(localStorage.getItem('fb-accent:org-sample-1')).toBe('indigo');
    // Next load: the remembered accent shows at once, before the database answers.
    let answer: (v: unknown) => void = () => {};
    rpc.mockReturnValueOnce(new Promise(r => { answer = r; }));
    delete document.documentElement.dataset.accent;
    const pending = applyAccent('org-sample-1');
    expect(document.documentElement.dataset.accent).toBe('indigo');
    answer({ data: 'teal' });
    expect(await pending).toBe('teal');
    expect(document.documentElement.dataset.accent).toBeUndefined();
    rpc.mockResolvedValueOnce({ data: 'something else' });
    expect(await applyAccent('org-sample-2')).toBe('teal');
    expect(await applyAccent(null)).toBe('teal');
  });

  it('the stylesheet brings back the earlier indigo exactly, light and dark, without touching the token rules', () => {
    const block = css.slice(css.indexOf('html[data-accent="indigo"] {'), css.indexOf('}', css.indexOf('html[data-accent="indigo"] {')));
    for (const v of ['--accent-500: #4F46E5', '--accent-600: #4338CA', '--accent-2: #7C3AED', '--accent-soft: #EEF0FF', '--accent-dark: #818CF8']) expect(block).toContain(v);
    expect(block).not.toMatch(/--accent:\s/);   // --accent itself still comes from the tokens (light 500, dark accent-dark)
    expect(css).toContain('html[data-accent="indigo"][data-theme="dark"] { --accent-2: #A78BFA; --accent-soft: #1D1F3A; --accent-text: #A5B4FC; }');
    expect(css).toContain('html[data-accent="indigo"]:not([data-theme="light"]) { --accent-2: #A78BFA; --accent-soft: #1D1F3A; --accent-text: #A5B4FC; }');
    // The payment page and the sign-in screen follow the accent too (a page's own brand color still overrides it).
    expect(css).toContain('.give { --give-accent: var(--accent-500, #0E8A74);');
    expect(css).toContain('--accent-soft: var(--accent-soft-light, #E7F3F1)');
    expect(css).not.toMatch(/color: #0C7461; vertical-align/);
  });

  it('is applied with the organization, and changed on Settings > Organization by the Super Admin', () => {
    expect(readFileSync('src/lib/org.ts', 'utf8')).toContain('void applyAccent(org.id).catch(() => null);');
    const page = readFileSync('src/pages/Organization.tsx', 'utf8');
    expect(page).toContain("supabase.rpc('save_org_accent', { p_accent: accent })");
    expect(page).toContain('disabled={!isSuperAdmin}');
    expect(page).not.toMatch(/00000000-0000-4000-8000-000000000001/);   // never tied to one organization in the code
  });
});
