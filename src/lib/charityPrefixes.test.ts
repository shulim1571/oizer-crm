import { describe, expect, it } from 'vitest';
import { prefixProblem } from './charityPrefixes';

describe('prefixProblem', () => {
  it('takes the standard charity prefixes and 4 to 6 digits', () => {
    for (const p of ['8628', '6900', '659997', '659999', '6599', ' 6900 ']) expect(prefixProblem(p)).toBeNull();
  });
  it('refuses other lengths and payment card ranges', () => {
    for (const p of ['690', '6900123', '69a0', '']) expect(prefixProblem(p)).toMatch(/4 to 6 digits/);
    for (const p of ['4111', '5105', '2221', '2720', '3400', '3711', '6011', '6445']) expect(prefixProblem(p)).toMatch(/Visa, Mastercard/);
  });
});
