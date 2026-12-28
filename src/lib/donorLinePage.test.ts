import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Donor phone line settings (Shulim, 2026-12-16; Stripe route): per organization, Super Admin only, secrets write-only.
const page = readFileSync('src/pages/DonorLine.tsx', 'utf8');

describe('Donor Phone Line settings', () => {
  it('is under Settings > Messaging, for admins', () => {
    expect(readFileSync('src/components/Layout.tsx', 'utf8')).toContain("{ to: '/donor-line', label: 'Donor Phone Line' }");
    expect(readFileSync('src/App.tsx', 'utf8')).toContain('<Route path="donor-line" element={<AdminOnly><DonorLinePage /></AdminOnly>} />');
  });

  it('only the Super Admin edits; secrets are sent, never read back', () => {
    expect(page).toContain('{isSuperAdmin ? (');
    expect(page).toContain("supabase.rpc('save_donor_line_settings'");
    expect(page).toContain("supabase.rpc('donor_line_status')");
    expect(page).not.toMatch(/from\('donor_line_settings'\)/);
    expect(page).toContain("supabase.rpc('save_stripe_keys', { p_secret: v.stripe || null, p_connector: v.connector || null })");
    expect(page).toContain("if (!error) setV(x => ({ ...x, sid: '', token: '', stripe: '' }));");
    expect(page).toMatch(/type="password" value=\{v\.token\}/);
    expect(page).toMatch(/type="password" value=\{v\.stripe\}/);
    expect(page).not.toMatch(/vault|enigma/i);
  });

  it('shows the webhook to paste into Twilio', () => {
    expect(page).toContain('export const DONOR_LINE_WEBHOOK = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/donate-line`;');
  });

  it('shows and saves the Twilio Pay fee added to phone card gifts ($0.15 unless changed)', () => {
    expect(page).toContain("supabase.rpc('donor_line_pay_fee')");
    expect(page).toContain("supabase.rpc('save_donor_line_pay_fee', { p_fee: Number(v.payFee) })");
    expect(page).toContain('Twilio Pay fee per card gift ($)');
    expect(page).toContain("payFee: '0.15'");
  });
});
