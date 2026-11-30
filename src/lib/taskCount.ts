import { supabase } from './supabase';

/**
 * The Task Sheet count. The top bar and the Dashboard's Tasks waiting card both ask for it as a page opens; they now
 * share one request (the Task Sheet is a heavy view, 0.4-1.7 s each on the live database; Shulim, 2026-11-30). A
 * request started in the last 2 seconds is reused; after a change to the Task Sheet, only one started since the change
 * (both listeners hear it at once).
 */
let sharedCount: { at: number; promise: Promise<number> } | null = null;
export function taskCount(fresh = false): Promise<number> {
  if (sharedCount && Date.now() - sharedCount.at < (fresh ? 300 : 2000)) return sharedCount.promise;
  const promise = Promise.resolve(supabase.from('admin_task_sheet').select('task_key', { count: 'exact', head: true }).eq('held', false))
    .then(({ count: n }) => n ?? 0);
  sharedCount = { at: Date.now(), promise };
  return promise;
}
