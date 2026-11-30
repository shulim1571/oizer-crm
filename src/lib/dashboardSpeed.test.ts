import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Dashboard speed (Shulim, 2026-11-30): the top bar and the Tasks waiting card share one Task Sheet count request.
const calls: number[] = [];
vi.mock('./supabase', () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => { calls.push(Date.now()); return Promise.resolve({ count: 4 }); } }) }) },
  fetchAll: vi.fn(),
}));

describe('Task Sheet count', () => {
  beforeEach(() => { calls.length = 0; vi.useFakeTimers(); });

  it('asks once when the top bar and the Dashboard ask together, and again later', async () => {
    const { taskCount } = await import('./taskCount');
    vi.setSystemTime(new Date('2026-11-30T12:00:00Z'));
    expect(await Promise.all([taskCount(), taskCount()])).toEqual([4, 4]);
    expect(calls.length).toBe(1);
    vi.setSystemTime(new Date('2026-11-30T12:00:03Z'));
    await taskCount();
    expect(calls.length).toBe(2);
    // A change to the Task Sheet: both listeners ask at once, one request.
    vi.setSystemTime(new Date('2026-11-30T12:00:03.500Z'));
    await Promise.all([taskCount(true), taskCount(true)]);
    expect(calls.length).toBe(3);
    vi.useRealTimers();
  });

  it('is what both the top bar and the Dashboard use', () => {
    expect(readFileSync('src/components/Layout.tsx', 'utf8')).toContain('useTaskCount(isAdmin,');
    expect(readFileSync('src/pages/Dashboard.tsx', 'utf8')).toContain("useTaskCount(isAdmin, 'dashboard')");
  });
});
