export interface CacheStats {
  hits: number;
  misses: number;
  coalesced: number;
  writes: number;
  invalidations: number;
  entries: number;
  inFlight: number;
  ttlMs: number;
  hitRate: number;
}

export const cacheService: {
  get<T = any>(key: string): T | undefined;
  has(key: string): boolean;
  set<T = any>(key: string, value: T, ttlMs?: number): T;
  invalidate(keyOrPrefix: string): number;
  invalidateMany(prefixes?: string[]): number;
  clearAll(): void;
  getOrFetch<T = any>(
    key: string,
    fetcher: () => Promise<T>,
    options?: { forceRefresh?: boolean; ttlMs?: number; onCacheHit?: (key: string) => void }
  ): Promise<{ data: T; fromCache: boolean }>;
  getStats(): CacheStats;
};
