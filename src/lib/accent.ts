import { supabase } from './supabase';

/**
 * The interface accent per organization (Moshe Henig, approved by Shulim, 2026-12-31): Fund teal unless the
 * organization's Super Admin chose another (organizations.accent). The app sets <html data-accent>, and the stylesheet
 * carries each accent's full set of shades, light and dark (styles.css, "Accent per organization"). The last accent
 * seen for an organization is remembered in the browser, so the page doesn't flash teal before the lookup answers.
 */
export const ACCENTS = [
  { value: 'teal', label: 'Fund teal', swatch: '#0E8A74' },
  { value: 'indigo', label: 'Indigo (FundBase before the rebrand)', swatch: '#4F46E5' },
] as const;
export type Accent = (typeof ACCENTS)[number]['value'];
export const isAccent = (v: unknown): v is Accent => ACCENTS.some(a => a.value === v);

const key = (org: string) => `fb-accent:${org}`;

/** Puts the accent on the page: indigo sets data-accent; teal (the default) leaves the attribute off. */
export function setAccent(accent: Accent | null | undefined) {
  const root = document.documentElement;
  if (accent && accent !== 'teal') root.dataset.accent = accent;
  else delete root.dataset.accent;
}

/** The organization's accent: the remembered one at once, then the database's (and remembered for next time). */
export async function applyAccent(org: string | null | undefined): Promise<Accent> {
  if (!org) { setAccent(null); return 'teal'; }
  let remembered: string | null = null;
  try { remembered = localStorage.getItem(key(org)); } catch { /* storage may be blocked */ }
  if (isAccent(remembered)) setAccent(remembered);
  const { data } = await supabase.rpc('org_accent', { p_org: org });
  const accent: Accent = isAccent(data) ? data : 'teal';
  setAccent(accent);
  try { localStorage.setItem(key(org), accent); } catch { /* storage may be blocked */ }
  return accent;
}
