import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Lists use the whole screen (Moshe, 2026-12-14: on a wide monitor the page stopped at 1440px with empty space beside
// it, and the campaigns table scrolled so its Payment Page column was cut off).
const css = readFileSync('src/styles.css', 'utf8');
const rule = (sel: string) => css.slice(css.indexOf(`${sel} {`), css.indexOf('}', css.indexOf(`${sel} {`)));

describe('full-width lists', () => {
  it('has no width cap on pages and detail pages; forms keep their narrow width', () => {
    expect(rule('\n.view')).not.toContain('max-width');
    expect(rule('\n.detail')).not.toContain('max-width');
    expect(css).toContain('.view.narrow { max-width: 960px; }');
  });

  it('fits more columns below 1920px screens, on the 4px grid', () => {
    const mid = css.slice(css.indexOf('@media (max-width: 1919px) {'));
    expect(mid).toMatch(/^@media \(max-width: 1919px\) \{\n  \.grid th \{ padding: 8px 12px; white-space: normal; \}\n  \.grid td \{ padding: 4px 12px; \}/);
    expect(mid).toContain('.grid .chev { display: none; }');
    expect(mid).toContain('.grid .pay-page-label { position: absolute; width: 1px; height: 1px; overflow: hidden;');
  });

  it('keeps the Payment page button labelled when it shows just its icon', () => {
    expect(readFileSync('src/pages/Campaigns.tsx', 'utf8'))
      .toContain('aria-label="Payment page"><ExternalLink size={16} /><span className="pay-page-label"> Payment page</span></a>');
  });
});
