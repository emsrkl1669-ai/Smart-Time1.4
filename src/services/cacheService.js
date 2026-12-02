// 5-Minute TTL Auto Cache + Single-Flight Request Deduplication
// Never stores primary entity records in localStorage/sessionStorage.

const DEFAULT_TTL_MS = 5 * 60 * 1000; // 5 minutes

class CacheService {
  constructor(defaultTtlMs = DEFAULT_TTL_MS) {
    this.defaultTtlMs = defaultTtlMs;
    this.store = new Map();
    this.inFlight = new Map();
    this.stats = {
      hits: 0,
      misses: 0,
      coalesced: 0,
      writes: 0,
      invalidations: 0,
    };
  }

  getEntry(key) {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry;
  }

  get(key) {
    const entry = this.getEntry(key);
    if (!entry) {
      this.stats.misses += 1;
      return undefined;
    }
    this.stats.hits += 1;
    return entry.value;
  }

  has(key) {
    return this.getEntry(key) !== null;
  }

  set(key, value, ttlMs = this.defaultTtlMs) {
    const ttl = Math.max(1000, Number(ttlMs) || this.defaultTtlMs);
    this.store.set(key, {
      value,
      createdAt: Date.now(),
      expiresAt: Date.now() + ttl,
    });
    this.stats.writes += 1;
    return value;
  }

  invalidate(keyOrPrefix) {
    if (!keyOrPrefix) return 0;
    let removed = 0;
    if (this.store.has(keyOrPrefix)) {
      this.store.delete(keyOrPrefix);
      removed += 1;
    }
    for (const key of Array.from(this.store.keys())) {
      if (key === keyOrPrefix || key.startsWith(`${keyOrPrefix}:`) || key.startsWith(keyOrPrefix)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    this.stats.invalidations += removed;
    return removed;
  }

  invalidateMany(prefixes = []) {
    let total = 0;
    for (const p of prefixes) {
      total += this.invalidate(p);
    }
    return total;
  }

  clearAll() {
    const count = this.store.size;
    this.store.clear();
    this.inFlight.clear();
    this.stats.invalidations += count;
  }

  /**
   * Single-flight cache-first loader:
   * 1. Returns valid cached data if within 5-min TTL.
   * 2. Deduplicates concurrent identical calls so N callers share 1 read.
   * 3. Stores result on success.
   */
  async getOrFetch(key, fetcher, options = {}) {
    const {
      forceRefresh = false,
      ttlMs = this.defaultTtlMs,
      onCacheHit = null,
    } = options;

    if (!forceRefresh) {
      const cached = this.get(key);
      if (cached !== undefined) {
        if (typeof onCacheHit === 'function') onCacheHit(key);
        return { data: cached, fromCache: true };
      }
    }

    if (this.inFlight.has(key)) {
      this.stats.coalesced += 1;
      const data = await this.inFlight.get(key);
      return { data, fromCache: true };
    }

    const promise = (async () => {
      try {
        const result = await fetcher();
        this.set(key, result, ttlMs);
        return result;
      } finally {
        this.inFlight.delete(key);
      }
    })();

    this.inFlight.set(key, promise);
    const data = await promise;
    return { data, fromCache: false };
  }

  getStats() {
    const totalLookups = this.stats.hits + this.stats.misses;
    const hitRate = totalLookups > 0 ? Math.round((this.stats.hits / totalLookups) * 100) : 0;
    return {
      ...this.stats,
      entries: this.store.size,
      inFlight: this.inFlight.size,
      ttlMs: this.defaultTtlMs,
      hitRate,
    };
  }
}

export const cacheService = new CacheService(DEFAULT_TTL_MS);
export default cacheService;
