// What a console on a public address needs and a local one does not: every
// visitor shares the same few signing accounts and the same test funds.

/** Runs tasks one after another, in the order they arrive. A failed task does not stop the next one. */
export function queue(): <T>(task: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (task) => {
    const next = last.then(task, task);
    last = next.catch(() => undefined);
    return next;
  };
}

/** Allows `max` calls per key in each window of `windowMs`. Returns false for a call over the limit. */
export function rateLimit(max: number, windowMs: number, now: () => number = Date.now): (key: string) => boolean {
  const seen = new Map<string, { count: number; until: number }>();
  return (key) => {
    const at = now();
    const entry = seen.get(key);
    if (entry && entry.until > at) return ++entry.count <= max;
    if (seen.size >= 10_000) {
      for (const [k, e] of seen) if (e.until <= at) seen.delete(k);
    }
    seen.set(key, { count: 1, until: at + windowMs });
    return max > 0;
  };
}

/** Counts up to `max` uses per UTC day, the program's own day. */
export function dailyBudget(max: number, now: () => number = Date.now) {
  let day = -1;
  let used = 0;
  const today = () => {
    const current = Math.floor(now() / 86_400_000);
    if (current !== day) {
      day = current;
      used = 0;
    }
    return used;
  };
  return {
    left: () => today() < max,
    spend: () => {
      used = today() + 1;
    },
  };
}
