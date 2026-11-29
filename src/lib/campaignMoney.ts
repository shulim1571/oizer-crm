/**
 * Raised, fees and expenses as the Campaigns list shows them (Moshe's site review, Shulim 2026-11-29). A campaign whose
 * balance includes its teams (teams that share its balance) shows the teams' gifts, fees and payouts too
 * (campaign_summary's combined_* columns), so each row adds up: Balance = Raised − Fees − Expenses. A team's own row
 * keeps its own figures; its balance shows as shared in the parent.
 */
type Row = Record<string, any>;
export type ListMoney = 'raised' | 'fees' | 'expenses';
const KINDS: ListMoney[] = ['raised', 'fees', 'expenses'];

/** True when the campaign's balance includes teams' money. */
export const hasTeams = (r: Row) => r.balance_mode !== 'shared'
  && KINDS.some(k => r[`combined_${k}`] != null && Number(r[`combined_${k}`]) !== Number(r[k]));

/** The figure the list shows: with teams when the balance includes them. */
export const listMoney = (r: Row, k: ListMoney) => Number((hasTeams(r) ? r[`combined_${k}`] : r[k]) ?? 0);

/** Fee % of the figures shown. */
export const listFeePercent = (r: Row) => (hasTeams(r) ? (listMoney(r, 'raised') ? listMoney(r, 'fees') / listMoney(r, 'raised') : 0) : r.fee_percent);
