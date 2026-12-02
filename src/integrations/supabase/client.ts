import { createClient } from '@supabase/supabase-js';
import type { Database } from './types';

const SUPABASE_URL = "https://vlepenxinekoljxecomr.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZsZXBlbnhpbmVrb2xqeGVjb21yIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUwNjI0NDksImV4cCI6MjA5MDYzODQ0OX0.5U3grLWxVeHl2JnuTRWh4P3lPmiv04YAOFosjDZmjMA";

const authMutexQueues = new Map<string, Promise<unknown>>();

/**
 * In-process auth lock replacing navigator.locks, which stalls or throws
 * NavigatorLockAcquireTimeoutError in frozen/backgrounded mobile PWAs.
 */
async function safeInProcessLock<R>(
  name: string,
  acquireTimeout: number,
  fn: () => Promise<R>
): Promise<R> {
  const prev = authMutexQueues.get(name) ?? Promise.resolve();
  const waitPrev = prev.catch(() => undefined);

  const run = async (): Promise<R> => {
    if (acquireTimeout > 0) {
      let timerId: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          waitPrev,
          new Promise<void>((resolve) => {
            timerId = setTimeout(resolve, acquireTimeout);
          }),
        ]);
      } finally {
        if (timerId !== undefined) clearTimeout(timerId);
      }
    } else {
      await waitPrev;
    }
    return await fn();
  };

  const current = run();
  const settled = current.then(
    () => undefined,
    () => undefined
  );
  authMutexQueues.set(name, settled);
  return await current;
}

export const supabase = createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    storage: typeof window !== "undefined" ? window.localStorage : undefined,
    persistSession: true,
    autoRefreshToken: true,
    lock: safeInProcessLock,
  },
  realtime: {
    heartbeatIntervalMs: 60000,
    eventsPerSecond: 2,
    reconnectAfterMs: (tries: number) => Math.min(tries * 2000, 30000),
  },
  db: {
    schema: 'public',
  },
});
