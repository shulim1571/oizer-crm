/**
 * The Dashboard's Books health line (Moshe's site review, item 5, Shulim 2026-11-29). It said every finding was "on the
 * Task Sheet", but a finding someone dismissed there (or held) isn't waiting: the box showed 5 while the Task Sheet
 * showed 1. Each finding now says where it stands, and only the waiting ones are counted as on the Task Sheet.
 */
type Row = Record<string, any>;
export type FindingState = 'waiting' | 'held' | 'dismissed';
export interface Finding { key: string; label: string; n: number; state: FindingState }

/** `results`: the latest run's checks; `sheet`: its books-check items on the Task Sheet (task_key, held). */
export function booksFindings(results: Row[], sheet: Row[]): { findings: Finding[]; waiting: number } {
  const onSheet = new Map(sheet.map(t => [String(t.task_key), !!t.held]));
  const findings = results.filter(r => Number(r.n) > 0).map(r => {
    const held = onSheet.get(`integrity:${r.key}`);
    const state: FindingState = held === undefined ? 'dismissed' : held ? 'held' : 'waiting';
    return { key: String(r.key), label: String(r.label), n: Number(r.n), state };
  });
  return { findings, waiting: findings.filter(f => f.state === 'waiting').length };
}
