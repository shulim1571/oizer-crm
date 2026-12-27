import { describe, expect, it } from 'vitest';
import { cardNetwork, charityCard, matchProgram, probe, sharedFour } from './charityCards.ts';

// Sample prefixes: the standard four (Matbia 8628, OJC 6900, Pledger 659997, Donors Fund 659999).
const LIST = [{ prefix: '8628', program: 'Matbia' }, { prefix: '6900', program: 'OJC' }, { prefix: '659997', program: 'Pledger' }, { prefix: '659999', program: 'Donors Fund' }];

describe('charity card prefixes', () => {
  it('matches the longest prefix', () => {
    expect(matchProgram('6900664467242419', LIST)).toBe('OJC');
    expect(matchProgram('6599973975864259', LIST)).toBe('Pledger');
    expect(matchProgram('6599992999456587', LIST)).toBe('Donors Fund');
    expect(matchProgram('6599123456789012', LIST)).toBeNull();
    expect(matchProgram('659997', [{ prefix: '6599', program: 'OJC' }, { prefix: '659997', program: 'Pledger' }])).toBe('Pledger');
  });

  it('knows the payment card networks', () => {
    expect(cardNetwork('4111111111111111')).toBe('Visa');
    expect(cardNetwork('5105105105105100')).toBe('Mastercard');
    expect(cardNetwork('2221000000000009')).toBe('Mastercard');
    expect(cardNetwork('2720990000000000')).toBe('Mastercard');
    expect(cardNetwork('2721000000000000')).toBeNull();
    expect(cardNetwork('378282246310005')).toBe('American Express');
    expect(cardNetwork('6011111111111117')).toBe('Discover');
    expect(cardNetwork('6445000000000000')).toBe('Discover');
    expect(cardNetwork('6599120000000000')).toBe('Discover');
    expect(cardNetwork('6900664467242419')).toBeNull();
  });

  it('"not sure": four digits, two more when a longer prefix starts with them, never more than six', () => {
    expect(probe('6900', LIST)).toEqual({ program: 'OJC' });
    expect(probe('6599', LIST)).toEqual({ more: 2 });
    expect(probe('659997', LIST)).toEqual({ program: 'Pledger' });
    expect(probe('659999', LIST)).toEqual({ program: 'Donors Fund' });
    // Only 6599 matches: Pledger or Donors Fund (or a credit card: the caller is asked).
    expect(probe('659912', LIST)).toEqual({ ask: ['Pledger', 'Donors Fund'] });
    expect(probe('8628', LIST)).toEqual({ program: 'Matbia' });
    expect(probe('6590', LIST)).toEqual({ none: true });
    expect(probe('4111', LIST)).toEqual({ none: true });
    expect(probe('6599', [{ prefix: '65999', program: 'Pledger' }])).toEqual({ more: 1 });
    expect(probe('6599', [{ prefix: '6599', program: 'OJC' }, { prefix: '659997', program: 'Pledger' }])).toEqual({ more: 2 });
    expect(probe('659912', [{ prefix: '6599', program: 'OJC' }, { prefix: '659997', program: 'Pledger' }])).toEqual({ program: 'OJC' });
    expect(probe('6900', [])).toEqual({ none: true });
  });

  it('option 2: a prefix names the program; payment cards are refused, except unlisted 65 numbers (charity cards sit there)', () => {
    expect(charityCard('6599973975864259', LIST)).toEqual({ program: 'Pledger' });
    expect(charityCard('8628123456789012', LIST)).toEqual({ program: 'Matbia' });
    expect(charityCard('4111111111111111', LIST)).toEqual({ network: 'Visa' });
    expect(charityCard('6011111111111117', LIST)).toEqual({ network: 'Discover' });
    expect(charityCard('6599123456789012', LIST)).toEqual({ unknown: true, candidates: ['Pledger', 'Donors Fund'] });
    expect(charityCard('7000123456789012', LIST)).toEqual({ unknown: true, candidates: [] });
    expect(sharedFour('659912', LIST)).toEqual(['Pledger', 'Donors Fund']);
    expect(sharedFour('6900', LIST)).toEqual([]);   // a 4-digit prefix isn't "shared four"
  });
});
