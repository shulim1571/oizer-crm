/**
 * Which processor charged a donation, from its approved charge's reference: a Stripe PaymentIntent (pi_..., the donor
 * phone line) or Sola. The donation's Void and Refund go back to the same processor (the payments function decides
 * the same way, from the reference), so the wording follows it.
 */
export type Processor = 'Stripe' | 'Sola';
export const processorOf = (ref: string | null | undefined): Processor => /^pi_[A-Za-z0-9]+$/.test(ref ?? '') ? 'Stripe' : 'Sola';

/** What the office is asked before a void or refund. */
export function reversalQuestion(p: Processor, action: 'void' | 'refund', amount: string, what: string, method?: string | null): string {
  if (p === 'Stripe') {
    return action === 'void'
      ? `Void ${amount} at Stripe? If the charge hasn't been taken yet Stripe cancels it; otherwise Stripe refunds the whole charge to the card. The net comes off the campaign.`
      : `Refund to the card at Stripe? Stripe sends it back to the card (it shows on the donor's statement in about 5–10 business days). The net comes off the campaign.`;
  }
  if (action === 'void') return `Void ${amount} at Sola? A void works only before the day's batch is sent; the ${what} is never charged.`;
  return method === 'ach'
    ? `Refund ${amount} to the bank account at Sola? A bank refund works only once the debit has settled, and only in full. The net comes off the campaign.`
    : `Refund to the card at Sola? Before the day's batch settles Sola voids the charge; after, it refunds it. The net comes off the campaign.`;
}
