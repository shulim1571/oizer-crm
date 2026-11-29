import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Moshe's site review (Shulim, 2026-11-29): some icon-only buttons had no label for screen readers. Every icon button
// (class icon-btn) now has an aria-label; this keeps new ones from missing it.
const files = (dir: string): string[] => readdirSync(dir).flatMap(f => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p) : /\.tsx$/.test(f) && !/\.test\.tsx$/.test(f) ? [p] : [];
});

/** The opening tag starting at i, up to its closing ">" outside braces and quotes. */
function openingTag(s: string, i: number): string {
  let depth = 0; let quote: string | null = null;
  for (let k = i; k < s.length; k++) {
    const c = s[k];
    if (quote) { if (c === quote) quote = null; continue; }
    if ((c === '"' || c === "'" || c === '`') && depth === 0) quote = c;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return s.slice(i, k);
  }
  return s.slice(i);
}

describe('icon buttons', () => {
  it('all have an aria-label', () => {
    const missing: string[] = [];
    for (const f of files('src')) {
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/<(button|a)\b/g)) {
        const tag = openingTag(s, m.index!);
        if (/icon-btn/.test(tag) && !/aria-label/.test(tag)) missing.push(`${f}:${s.slice(0, m.index).split('\n').length}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
