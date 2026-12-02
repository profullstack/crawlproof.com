/**
 * Per-process guards for the public beacon (/api/track).
 *
 * Why these exist (2026-12-02): a headless-browser swarm (Lightpanda/1.0 over
 * residential proxies) drove ~150 beacons/s at one project. Each beacon made
 * 15+ sequential PostgREST calls, PostgREST fell behind, nginx gave up on the
 * clients (70k 499s in 15 min) but the app kept every abandoned request alive,
 * and the Next.js process grew to its 3 GiB cgroup limit and was OOM-killed
 * every 6-10 minutes. Nothing here changes what a beacon counts; it bounds how
 * much work can be outstanding and stops re-reading rows that rarely change.
 */

/** A small TTL cache with a hard size bound (oldest-inserted evicted first). */
export class TtlCache<V> {
  private map = new Map<string, { at: number; value: V }>();
  constructor(
    private readonly ttlMs: number,
    private readonly max: number,
  ) {}

  get(key: string, now = Date.now()): V | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (now - hit.at > this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key: string, value: V, now = Date.now()): void {
    if (this.map.has(key)) this.map.delete(key);
    else if (this.map.size >= this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, { at: now, value });
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

/**
 * How many beacons may be in progress at once, background writes included.
 * Past this the beacon is answered 204 straight away and not counted: a
 * dropped beacon under overload is a rounding error in a daily rollup, an
 * OOM-killed process drops every request on the site.
 */
export const TRACK_MAX_INFLIGHT = Math.max(
  8,
  Number(process.env.TRACK_MAX_INFLIGHT) || 96,
);

let inflight = 0;
let shed = 0;
let lastShedLog = 0;

/** Reserve a slot; false means shed this beacon. Pair every true with release(). */
export function acquireSlot(): boolean {
  if (inflight >= TRACK_MAX_INFLIGHT) {
    shed += 1;
    const now = Date.now();
    if (now - lastShedLog > 60_000) {
      lastShedLog = now;
      console.warn(`[track] shedding beacons: ${inflight} in flight, ${shed} shed since start`);
    }
    return false;
  }
  inflight += 1;
  return true;
}

export function release(): void {
  inflight = Math.max(0, inflight - 1);
}

export function inflightCount(): number {
  return inflight;
}

/**
 * Run `fn` at most once per `everyMs` per key in this process. Used for the
 * per-beacon housekeeping DELETEs (24 h raw events, stale exit sessions) that
 * were issued on every single hit.
 */
const lastRun = new Map<string, number>();
const LAST_RUN_MAX = 10_000;
export function shouldRunEvery(key: string, everyMs: number, now = Date.now()): boolean {
  const at = lastRun.get(key);
  if (at !== undefined && now - at < everyMs) return false;
  lastRun.delete(key);
  if (lastRun.size >= LAST_RUN_MAX) {
    const oldest = lastRun.keys().next().value;
    if (oldest !== undefined) lastRun.delete(oldest);
  }
  lastRun.set(key, now);
  return true;
}

/** Test seam. */
export function resetIngestGuards(): void {
  inflight = 0;
  shed = 0;
  lastShedLog = 0;
  lastRun.clear();
}
