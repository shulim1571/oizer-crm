import { describe, expect, it } from 'vitest';
import { processorOf, reversalQuestion } from './gatewayProcessor';

describe('processorOf', () => {
  it('knows a Stripe PaymentIntent from a Sola reference', () => {
    expect(processorOf('pi_3TestSample000001')).toBe('Stripe');
    expect(processorOf('10049922831')).toBe('Sola');
    expect(processorOf(null)).toBe('Sola');
    expect(processorOf('pi_')).toBe('Sola');
    expect(processorOf('seti_3TestSample')).toBe('Sola');
  });
});

describe('reversalQuestion', () => {
  it('names the processor that charged it', () => {
    expect(reversalQuestion('Stripe', 'void', '$36.00', 'card')).toMatch(/^Void \$36\.00 at Stripe\?.*refunds the whole charge/);
    expect(reversalQuestion('Stripe', 'refund', '$36.00', 'card')).toMatch(/^Refund to the card at Stripe\?/);
    expect(reversalQuestion('Sola', 'void', '$36.00', 'card')).toMatch(/^Void \$36\.00 at Sola\?/);
    expect(reversalQuestion('Sola', 'refund', '$36.00', 'bank account', 'ach')).toMatch(/bank account at Sola/);
    for (const a of ['void', 'refund'] as const) expect(reversalQuestion('Stripe', a, '$1.00', 'card')).not.toMatch(/Sola/);
  });
});
