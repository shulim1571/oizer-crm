// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Moving to the next card field by itself on the payment page (Moshe Henig, 2027-01-01). Sola's iFields are faked:
// the test only ever hands the card fields the non-sensitive facts Sola's key-press callback reports.
vi.mock('../lib/supabase', () => ({ supabase: { rpc: vi.fn(), from: vi.fn(), functions: { invoke: vi.fn() } }, requestOrgId: () => 'org-sample' }));
const { cardDigitCount, cardNumberComplete, cardNumberInvalid, charityCardComplete, expComplete, justCompleted } = await import('../lib/cardAdvance');
const { CardFields } = await import('../pages/Payments');
const { DafFields, PAY_EN, emptyDaf } = await import('../pages/PayMethods');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Sola = { addIfieldKeyPressCallback: ReturnType<typeof vi.fn>; focusIfield: ReturnType<typeof vi.fn>; setAccount: () => void; setIfieldStyle: ReturnType<typeof vi.fn>; enableAutoFormatting: () => void };
const sola = window as unknown as Sola;
let host: HTMLDivElement;
// Sola's key-press callback is added once per page (it can't be removed), so the one registered is kept here.
let registered: ((d: object) => void) | undefined;
const setValue = async (el: HTMLInputElement, text: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => { setter.call(el, text); el.dispatchEvent(new Event('input', { bubbles: true })); });
};

describe('when a card field is complete', () => {
  it('counts digits from what Sola reports, and needs 16 (15 for Amex) plus Sola\'s valid', () => {
    expect(cardDigitCount({ cardNumberFormattedLength: 19 })).toBe(16);           // 4111 1111 1111 1111
    expect(cardDigitCount({ cardNumberFormattedLength: 17, issuer: 'amex' })).toBe(15);   // 3782 822463 10005
    expect(cardDigitCount({ cardNumberFormattedLength: 15 })).toBe(12);
    expect(cardDigitCount({ cardNumberLength: 16, cardNumberFormattedLength: 99 })).toBe(16);
    expect(cardNumberComplete({ lastIfieldChanged: 'card-number', cardNumberIsValid: true, cardNumberFormattedLength: 19, issuer: 'visa' })).toBe(true);
    expect(cardNumberComplete({ lastIfieldChanged: 'card-number', cardNumberIsValid: true, cardNumberFormattedLength: 17, issuer: 'amex' })).toBe(true);
    expect(cardNumberComplete({ lastIfieldChanged: 'card-number', cardNumberIsValid: true, cardNumberFormattedLength: 16, issuer: 'visa' })).toBe(false);   // a valid 13-digit Visa: not yet
    expect(cardNumberComplete({ lastIfieldChanged: 'card-number', cardNumberIsValid: false, cardNumberFormattedLength: 19 })).toBe(false);
    expect(cardNumberComplete({ lastIfieldChanged: 'cvv', cardNumberIsValid: true, cardNumberFormattedLength: 19 })).toBe(false);
    expect([expComplete('12/28'), expComplete('1/28'), expComplete('13/28'), expComplete('12/2')]).toEqual([true, false, false, false]);
    expect([charityCardComplete('6599 9729 9945 6587'), charityCardComplete('6599 9729 9945 658')]).toEqual([true, false]);
    expect([justCompleted(false, true), justCompleted(true, true), justCompleted(true, false)]).toEqual([true, false, false]);
  });
});

describe('the payment page\'s card fields', () => {
  const keyPress = (d: object) => registered?.(d);
  beforeEach(() => {
    host = document.createElement('div'); document.body.appendChild(host);
    Object.assign(sola, {
      addIfieldKeyPressCallback: vi.fn((cb: (d: object) => void) => { registered = cb; }), focusIfield: vi.fn(),
      setAccount: () => {}, setIfieldStyle: vi.fn(), enableAutoFormatting: () => {},
    });
    // Sola's script "loads" without any network.
    const append = document.head.appendChild.bind(document.head);
    vi.spyOn(document.head, 'appendChild').mockImplementation(<T extends Node>(n: T) => {
      if ((n as unknown as HTMLScriptElement).dataset?.ifields) { setTimeout(() => (n as unknown as HTMLScriptElement).onload?.(new Event('load'))); return n; }
      return append(n);
    });
  });
  afterEach(() => { host.remove(); vi.restoreAllMocks(); });

  function Card({ autoAdvance, flagInvalid = false }: { autoAdvance: boolean; flagInvalid?: boolean }) {
    const [exp, setExp] = useState('');
    return <CardFields ifieldsKey="ifields_sample" onTokens={() => {}} exp={exp} onExp={setExp} autoAdvance={autoAdvance} flagInvalid={flagInvalid}
      labels={{ card: 'Card number', cvv: 'CVV', exp: 'Exp.', loading: 'Loading', invalid: 'Sample: this card number is not valid.' }} />;
  }
  const mount = async (autoAdvance: boolean, flagInvalid = false) => {
    await act(async () => { createRoot(host).render(<Card autoAdvance={autoAdvance} flagInvalid={flagInvalid} />); });
    await act(async () => { await new Promise(r => setTimeout(r, 10)); });
  };

  it('moves to the expiry once Sola says the card number is complete, then to Sola\'s CVV once MM/YY is complete', async () => {
    await mount(true);
    const exp = host.querySelector<HTMLInputElement>('input[autocomplete="cc-exp"]')!;
    expect(sola.addIfieldKeyPressCallback).toHaveBeenCalledTimes(1);
    await act(async () => keyPress!({ lastIfieldChanged: 'card-number', cardNumberIsValid: false, cardNumberFormattedLength: 14, issuer: 'visa' }));
    expect(document.activeElement).not.toBe(exp);
    await act(async () => keyPress!({ lastIfieldChanged: 'card-number', cardNumberIsValid: true, cardNumberFormattedLength: 19, issuer: 'visa' }));
    expect(document.activeElement).toBe(exp);
    // Staying complete (the CVV being typed, or the number edited while still complete) doesn't jump again.
    exp.blur();
    await act(async () => keyPress!({ lastIfieldChanged: 'card-number', cardNumberIsValid: true, cardNumberFormattedLength: 19, issuer: 'visa' }));
    expect(document.activeElement).not.toBe(exp);
    await setValue(exp, '12');
    expect(sola.focusIfield).not.toHaveBeenCalled();
    await setValue(exp, '1228');
    expect(exp.value).toBe('12/28');
    expect(sola.focusIfield).toHaveBeenCalledWith('cvv');
  });

  it('an Amex number moves on at 15 digits', async () => {
    await mount(true);
    const exp = host.querySelector<HTMLInputElement>('input[autocomplete="cc-exp"]')!;
    await act(async () => keyPress!({ lastIfieldChanged: 'card-number', cardNumberIsValid: true, cardNumberFormattedLength: 17, issuer: 'amex' }));
    expect(document.activeElement).toBe(exp);
  });

  it('office card entry (no autoAdvance) stays as it was', async () => {
    await mount(false);
    const exp = host.querySelector<HTMLInputElement>('input[autocomplete="cc-exp"]')!;
    keyPress?.({ lastIfieldChanged: 'card-number', cardNumberIsValid: true, cardNumberFormattedLength: 19, issuer: 'visa' });
    expect(document.activeElement).not.toBe(exp);
    await setValue(exp, '1228');
    expect(sola.focusIfield).not.toHaveBeenCalled();
  });
});

describe('the payment page\'s invalid card number notice', () => {
  const keyPress = (d: object) => registered?.(d);
  beforeEach(() => {
    host = document.createElement('div'); document.body.appendChild(host);
    Object.assign(sola, {
      addIfieldKeyPressCallback: vi.fn((cb: (d: object) => void) => { registered = cb; }), focusIfield: vi.fn(),
      setAccount: () => {}, setIfieldStyle: vi.fn(), enableAutoFormatting: () => {},
    });
    const append = document.head.appendChild.bind(document.head);
    vi.spyOn(document.head, 'appendChild').mockImplementation(<T extends Node>(n: T) => {
      if ((n as unknown as HTMLScriptElement).dataset?.ifields) { setTimeout(() => (n as unknown as HTMLScriptElement).onload?.(new Event('load'))); return n; }
      return append(n);
    });
  });
  afterEach(() => { host.remove(); vi.restoreAllMocks(); });
  function Card({ flagInvalid }: { flagInvalid: boolean }) {
    const [exp, setExp] = useState('');
    return <CardFields ifieldsKey="ifields_sample" onTokens={() => {}} exp={exp} onExp={setExp} autoAdvance flagInvalid={flagInvalid}
      labels={{ card: 'Card number', cvv: 'CVV', exp: 'Exp.', loading: 'Loading', invalid: 'Sample: this card number is not valid.' }} />;
  }
  const mount = async (flagInvalid: boolean) => {
    await act(async () => { createRoot(host).render(<Card flagInvalid={flagInvalid} />); });
    await act(async () => { await new Promise(r => setTimeout(r, 10)); });
  };
  const notice = () => host.querySelector('.card-invalid');

  it('the rule: full length for its card type (or longer) and not valid by Sola', () => {
    expect(cardNumberInvalid({ lastIfieldChanged: 'card-number', cardNumberIsValid: false, cardNumberFormattedLength: 19, issuer: 'visa' })).toBe(true);
    expect(cardNumberInvalid({ lastIfieldChanged: 'card-number', cardNumberIsValid: false, cardNumberFormattedLength: 17, issuer: 'amex' })).toBe(true);
    expect(cardNumberInvalid({ lastIfieldChanged: 'card-number', cardNumberIsValid: false, cardNumberFormattedLength: 14, issuer: 'visa' })).toBe(false);   // still typing
    expect(cardNumberInvalid({ lastIfieldChanged: 'card-number', cardNumberIsValid: true, cardNumberFormattedLength: 19, issuer: 'visa' })).toBe(false);
    expect(cardNumberInvalid({ lastIfieldChanged: 'cvv', cardNumberIsValid: false, cardNumberFormattedLength: 19 })).toBe(false);
  });

  it('shows at once when the card number is invalid, marks Sola\'s field, and clears when it\'s fixed', async () => {
    await mount(true);
    await act(async () => keyPress!({ lastIfieldChanged: 'card-number', cardNumberIsValid: false, cardNumberFormattedLength: 14, issuer: 'visa' }));
    expect(notice()).toBeNull();
    await act(async () => keyPress!({ lastIfieldChanged: 'card-number', cardNumberIsValid: false, cardNumberFormattedLength: 19, issuer: 'visa' }));
    expect(notice()?.textContent).toBe('Sample: this card number is not valid.');
    expect(notice()?.getAttribute('role')).toBe('alert');
    expect(sola.setIfieldStyle).toHaveBeenLastCalledWith('card-number', expect.objectContaining({ border: '1px solid #C4473A' }));
    await act(async () => keyPress!({ lastIfieldChanged: 'card-number', cardNumberIsValid: true, cardNumberFormattedLength: 19, issuer: 'visa' }));
    expect(notice()).toBeNull();
    expect(sola.setIfieldStyle).toHaveBeenLastCalledWith('card-number', expect.objectContaining({ border: '1px solid #d9dce3' }));
  });

  it('isn\'t shown where it isn\'t asked for (office card entry)', async () => {
    await mount(false);
    await act(async () => keyPress?.({ lastIfieldChanged: 'card-number', cardNumberIsValid: false, cardNumberFormattedLength: 19, issuer: 'visa' }));
    expect(notice()).toBeNull();
  });
});

// Review fix (a18eaaa): Sola's script is loaded afresh each time the card fields appear, and each load starts Sola with
// no key-press callbacks. The card fields must add theirs again after every load, and only once within a load.
describe('when Sola\'s script loads again', () => {
  let callbacks: ((d: object) => void)[] = [];           // this load's callbacks, as Sola keeps them
  let loads = 0;
  const press = (d: object) => callbacks.forEach(cb => cb(d));
  beforeEach(() => {
    host = document.createElement('div'); document.body.appendChild(host);
    Object.assign(sola, { focusIfield: vi.fn(), setAccount: () => {}, setIfieldStyle: vi.fn(), enableAutoFormatting: () => {} });
    const append = document.head.appendChild.bind(document.head);
    vi.spyOn(document.head, 'appendChild').mockImplementation(<T extends Node>(n: T) => {
      const script = n as unknown as HTMLScriptElement;
      if (script.dataset?.ifields) {
        setTimeout(() => {
          // A fresh Sola: an empty callback list and a new addIfieldKeyPressCallback.
          loads += 1; callbacks = [];
          sola.addIfieldKeyPressCallback = vi.fn((cb: (d: object) => void) => { callbacks.push(cb); });
          script.onload?.(new Event('load'));
        });
        return n;
      }
      return append(n);
    });
  });
  afterEach(() => { host.remove(); vi.restoreAllMocks(); });

  function Card({ flagInvalid = false }: { flagInvalid?: boolean }) {
    const [exp, setExp] = useState('');
    return <CardFields ifieldsKey="ifields_sample" onTokens={() => {}} exp={exp} onExp={setExp} autoAdvance flagInvalid={flagInvalid} />;
  }
  const COMPLETE = { lastIfieldChanged: 'card-number', cardNumberIsValid: true, cardNumberFormattedLength: 19, issuer: 'visa' };
  const settle = () => act(async () => { await new Promise(r => setTimeout(r, 10)); });

  it('the card number still moves on to the expiry after the donor switches away from the card and back', async () => {
    const root = createRoot(host);
    await act(async () => { root.render(<Card />); }); await settle();
    const before = loads;
    let exp = host.querySelector<HTMLInputElement>('input[autocomplete="cc-exp"]')!;
    await act(async () => press(COMPLETE));
    expect(document.activeElement).toBe(exp);
    expect(callbacks).toHaveLength(1);
    // Switched away (the card fields go), then back: Sola's script loads again with no callbacks.
    await act(async () => { root.render(<p>Bank account</p>); });
    exp.blur();
    await act(async () => { root.render(<Card />); }); await settle();
    expect(loads).toBe(before + 1);
    expect(callbacks).toHaveLength(1);                     // added again for the new load
    exp = host.querySelector<HTMLInputElement>('input[autocomplete="cc-exp"]')!;
    await act(async () => press(COMPLETE));
    expect(document.activeElement).toBe(exp);              // the jump works the second time
  });

  it('within one load, the callback is added once, however often the card fields re-render', async () => {
    const root = createRoot(host);
    await act(async () => { root.render(<Card />); }); await settle();
    await act(async () => { root.render(<Card flagInvalid />); });
    await act(async () => { root.render(<Card />); });
    expect(callbacks).toHaveLength(1);
    expect(sola.addIfieldKeyPressCallback).toHaveBeenCalledTimes(1);
  });
});

describe('the payment page\'s charity card fields', () => {
  beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); });
  afterEach(() => host.remove());
  function Daf({ program, autoAdvance }: { program: string; autoAdvance: boolean }) {
    const [v, setV] = useState(emptyDaf());
    return <DafFields program={program} value={v} onChange={setV} L={PAY_EN} autoAdvance={autoAdvance} />;
  }
  const inputs = () => [...host.querySelectorAll<HTMLInputElement>('.daf-row input')];

  it('a complete 16-digit number moves to the expiry, and a complete expiry to the CVV (Pledger)', async () => {
    await act(async () => { createRoot(host).render(<Daf program="Pledger" autoAdvance />); });
    const [card, exp, cvv] = inputs();
    await setValue(card, '659997397586425');
    expect(document.activeElement).not.toBe(exp);
    await setValue(card, '6599973975864259');
    expect(document.activeElement).toBe(exp);
    await setValue(exp, '0329');
    expect(document.activeElement).toBe(cvv);
  });

  it('a fund without an expiry (Donors Fund) moves straight to the CVV; office entry doesn\'t move', async () => {
    await act(async () => { createRoot(host).render(<Daf program="Donors Fund" autoAdvance />); });
    const [card, cvv] = inputs();
    await setValue(card, '6599992999456587');
    expect(document.activeElement).toBe(cvv);
    host.remove(); host = document.createElement('div'); document.body.appendChild(host);
    await act(async () => { createRoot(host).render(<Daf program="Pledger" autoAdvance={false} />); });
    const [card2, exp2] = inputs();
    await setValue(card2, '6599973975864259');
    expect(document.activeElement).not.toBe(exp2);
  });
});

describe('scope and PCI', () => {
  it('only the payment page turns it on, and nothing reads Sola\'s frames', () => {
    const give = readFileSync('src/pages/Give.tsx', 'utf8');
    expect(give).toMatch(/<CardFields [^>]*autoAdvance[ >]/);
    expect(give).toMatch(/<CardFields [^>]*flagInvalid[ >]/);
    expect(give).toMatch(/<DafFields [^>]*autoAdvance \/>/);
    for (const f of ['src/pages/Payments.tsx', 'src/pages/Recurring.tsx']) {
      const src = readFileSync(f, 'utf8');
      for (const tag of src.match(/<(CardFields|DafFields) [^>]*\/>/g) ?? []) { expect(tag).not.toContain('autoAdvance'); expect(tag).not.toContain('flagInvalid'); }
    }
    const payments = readFileSync('src/pages/Payments.tsx', 'utf8');
    expect(payments).not.toMatch(/contentWindow|contentDocument|postMessage/);
    expect(payments).toContain("w.focusIfield?.('cvv')");
    expect(payments).toContain('w.addIfieldKeyPressCallback(d => keyPressListener?.(d))');
  });
});
