import { AttendanceRecord } from '../types';

const DB_NAME = 'smart_time_offline_db';
const DB_VERSION = 1;
const STORE_NAME = 'offline_attendance';

const LEGACY_OFFLINE_QUEUE_KEY = 'smart_attendance_offline_queue';
const LEGACY_LOCALSTORAGE_CACHE_KEYS = [
  'smart_attendance_offline_queue',
  'smart_attendance_cached_departments',
  'smart_attendance_cached_locations',
  'smart_attendance_cached_attendance',
  'smart_attendance_cached_settings',
  'smart_attendance_cached_users',
  'smart_attendance_current_user',
];

let cachedQueueCount = 0;

function hasIndexedDb(): boolean {
  return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
}

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!hasIndexedDb()) {
      reject(new Error('IndexedDB is unavailable'));
      return;
    }
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('timestamp', 'timestamp', { unique: false });
        store.createIndex('userId', 'userId', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Failed to open IndexedDB'));
  });
}

export async function getOfflineQueueAsync(): Promise<AttendanceRecord[]> {
  if (!hasIndexedDb()) return [];
  try {
    const db = await openOfflineDb();
    return await new Promise<AttendanceRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? (req.result as AttendanceRecord[]) : [];
        rows.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
        cachedQueueCount = rows.length;
        resolve(rows);
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => db.close();
    });
  } catch {
    return [];
  }
}

export async function addToOfflineQueueAsync(record: AttendanceRecord): Promise<void> {
  if (!hasIndexedDb()) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const enriched: AttendanceRecord = {
      ...record,
      clientRecordId: record.clientRecordId || record.id,
      isOfflineRecord: true,
    };
    store.put(enriched);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Failed to queue offline record'));
    };
  });
  await getOfflineQueueAsync();
}

export async function removeManyFromOfflineQueueAsync(ids: string[]): Promise<void> {
  if (!hasIndexedDb() || ids.length === 0) return;
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const id of ids) {
        store.delete(id);
      }
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
    await getOfflineQueueAsync();
  } catch {
    // Ignore cleanup errors
  }
}

export async function clearOfflineQueueAsync(): Promise<void> {
  if (!hasIndexedDb()) return;
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
    cachedQueueCount = 0;
  } catch {
    // Ignore
  }
}

/**
 * Migrate any legacy localStorage offline records into IndexedDB,
 * then purge ALL legacy localStorage / sessionStorage entity caches so
 * cloud database remains the strict source of truth.
 */
export async function migrateAndPurgeLegacyBrowserCaches(): Promise<number> {
  if (typeof window === 'undefined') return 0;

  try {
    const rawQueue = window.localStorage.getItem(LEGACY_OFFLINE_QUEUE_KEY);
    if (rawQueue) {
      const parsed = JSON.parse(rawQueue);
      if (Array.isArray(parsed) && parsed.length > 0) {
        for (const item of parsed) {
          if (item && item.id) {
            await addToOfflineQueueAsync(item as AttendanceRecord);
          }
        }
      }
    }
  } catch {
    // Ignore malformed legacy queue
  }

  // Strictly purge primary/entity localStorage & sessionStorage caches
  for (const key of LEGACY_LOCALSTORAGE_CACHE_KEYS) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Ignore
    }
    try {
      window.sessionStorage.removeItem(key);
    } catch {
      // Ignore
    }
  }

  const current = await getOfflineQueueAsync();
  return current.length;
}

export function getOfflineQueueCountCached(): number {
  return cachedQueueCount;
}
