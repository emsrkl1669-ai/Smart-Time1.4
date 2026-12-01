import {
  Role,
  User,
  UserDocument,
  Department,
  AttendanceRecord,
  SystemSettings,
  LineNotificationLog,
  AuthResponse,
  WorkLocation,
  AuditLogEntry,
  BackupSnapshotInfo,
  normalizeRole,
  isAdminRole,
} from '../types';
import { getThaiDateTime, setServerTimeOffset } from '../utils/thaiTime';
import {
  getOfflineQueueAsync,
  addToOfflineQueueAsync,
  removeManyFromOfflineQueueAsync,
  clearOfflineQueueAsync,
  migrateAndPurgeLegacyBrowserCaches,
  getOfflineQueueCountCached,
} from '../utils/offlineDb';
import {
  authenticateWithFirestore,
  verifyUserWithFirestore,
  getAuthStatsFromFirestore,
  getUsersFromFirestore,
  getUsersWithPasswordsFromFirestore,
  getDepartmentsFromFirestore,
  getLocationsFromFirestore,
  getAttendanceFromFirestore,
  getSettingsFromFirestore,
  saveUserToFirestore,
  deleteUserFromFirestore,
  resetUserPasswordInFirestore,
  batchImportUsersToFirestore,
  saveDepartmentToFirestore,
  deleteDepartmentFromFirestore,
  saveLocationToFirestore,
  deleteLocationFromFirestore,
  updateAttendanceInFirestore,
  deleteAttendanceFromFirestore,
  cleanDemoAttendanceInFirestore,
  updateSettingsInFirestore,
  ensureFirestoreSafePhoto,
  saveAttendanceRecordToFirestore,
  createAttendanceInFirestore,
  syncAttendanceBatchToFirestore,
  getSyncMetaFromFirestore,
  isFirestoreQuotaLimited,
  markClientQuotaLimited,
} from './firebase';

export const API_URL: string = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

export function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${API_URL}${normalized}`;
}

const STORAGE_KEYS = {
  TOKEN: 'token',
  REFRESH_TOKEN: 'refreshToken',
  REMEMBER_ME: 'smart_attendance_remember_me',
  REMEMBERED_LOGIN: 'smart_attendance_remembered_login',
  CACHED_DEPARTMENTS: 'mem_departments',
  CACHED_LOCATIONS: 'mem_locations',
  CACHED_ATTENDANCE: 'mem_attendance',
  CACHED_SETTINGS: 'mem_settings',
};

// Runtime-only memory cache (ZERO entity data persisted to localStorage / sessionStorage)
const memoryEntityCache = new Map<string, any>();

// Purge legacy localStorage/sessionStorage entity keys and migrate offline records into IndexedDB
void migrateAndPurgeLegacyBrowserCaches();

// Active Session Memory State (supports Remember Me disabled without touching localStorage)
let memoryToken: string | null = null;
let memoryRefreshToken: string | null = null;
let memoryUser: User | null = null;
let memoryRememberMe = true;
let sessionExpiredHandler: ((message: string) => void) | null = null;
let refreshInFlight: Promise<AuthResponse | null> | null = null;

export function setOnSessionExpired(handler: ((message: string) => void) | null) {
  sessionExpiredHandler = handler;
}

export function getRememberMePreference(): boolean {
  if (typeof localStorage === 'undefined') return memoryRememberMe;
  try {
    const val = localStorage.getItem(STORAGE_KEYS.REMEMBER_ME);
    if (val === 'false') return false;
    if (val === 'true') return true;
  } catch {}
  return memoryRememberMe;
}

export function getAuthToken(): string | null {
  if (memoryToken) return memoryToken;
  if (typeof localStorage === 'undefined') return null;
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.TOKEN);
    if (saved) {
      memoryToken = saved;
      return saved;
    }
  } catch {}
  return null;
}

export function getRefreshToken(): string | null {
  if (memoryRefreshToken) return memoryRefreshToken;
  if (typeof localStorage === 'undefined') return null;
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.REFRESH_TOKEN);
    if (saved) {
      memoryRefreshToken = saved;
      return saved;
    }
  } catch {}
  return null;
}

export function setAuthTokens(token: string | null, refreshToken?: string | null, rememberMe: boolean = true) {
  memoryToken = token || null;
  memoryRefreshToken = refreshToken || null;
  memoryRememberMe = rememberMe;

  if (typeof localStorage === 'undefined') return;
  try {
    void migrateAndPurgeLegacyBrowserCaches();
    localStorage.setItem(STORAGE_KEYS.REMEMBER_ME, rememberMe ? 'true' : 'false');
    if (rememberMe && token) {
      localStorage.setItem(STORAGE_KEYS.TOKEN, token);
      if (refreshToken) {
        localStorage.setItem(STORAGE_KEYS.REFRESH_TOKEN, refreshToken);
      } else {
        localStorage.removeItem(STORAGE_KEYS.REFRESH_TOKEN);
      }
    } else {
      localStorage.removeItem(STORAGE_KEYS.TOKEN);
      localStorage.removeItem(STORAGE_KEYS.REFRESH_TOKEN);
    }
  } catch {}
}

export function clearAuthTokens() {
  memoryToken = null;
  memoryRefreshToken = null;
  memoryUser = null;
  if (typeof localStorage === 'undefined') return;
  try {
    void migrateAndPurgeLegacyBrowserCaches();
    localStorage.removeItem(STORAGE_KEYS.TOKEN);
    localStorage.removeItem(STORAGE_KEYS.REFRESH_TOKEN);
  } catch {}
}

export interface DecodedJwtPayload {
  sub?: string;
  username?: string;
  role?: Role | string;
  type?: 'access' | 'refresh';
  exp?: number;
  iat?: number;
}

export function parseJwtPayload(token: string): DecodedJwtPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const jsonStr = decodeURIComponent(
      atob(padded)
        .split('')
        .map((c) => `%${('00' + c.charCodeAt(0).toString(16)).slice(-2)}`)
        .join('')
    );
    return JSON.parse(jsonStr) as DecodedJwtPayload;
  } catch {
    return null;
  }
}

export function isTokenExpired(token: string, skewSeconds: number = 15): boolean {
  if (token.startsWith('fb_token_')) {
    return false;
  }
  const payload = parseJwtPayload(token);
  if (!payload || typeof payload.exp !== 'number') return false;
  return Date.now() >= (payload.exp - skewSeconds) * 1000;
}

function buildOfflineUserFromToken(token: string): User | null {
  if (!token) return null;
  if (token.startsWith('fb_token_')) {
    const parts = token.split('_');
    const userId = parts.length >= 4 ? parts.slice(2, -1).join('_') : '';
    if (!userId) return null;
    const isSuper = userId === 'usr_admin';
    const isAdmin = isSuper || userId === 'usr_001_sataporn' || userId === 'usr_003_aleena';
    return {
      id: userId,
      username: isSuper ? 'kritpipat' : userId,
      fullName: isAdmin ? 'ผู้ดูแลระบบ (ออฟไลน์)' : 'ผู้ใช้งาน (ออฟไลน์)',
      role: isSuper ? 'ROLE_SUPER_ADMIN' : isAdmin ? 'ROLE_ADMIN' : 'ROLE_EMPLOYEE',
      departmentId: isAdmin ? 'dep_admin_mgmt' : 'dep_general',
      departmentName: isAdmin ? 'บริหาร' : 'ทั่วไป',
      position: '',
      phoneNumber: '',
      employeeCode: '',
      status: 'active',
      createdAt: '',
    };
  }
  const payload = parseJwtPayload(token);
  if (!payload?.sub) return null;
  return {
    id: payload.sub,
    username: payload.username || payload.sub,
    fullName: payload.username || 'ผู้ใช้งาน',
    role: normalizeRole(payload.role),
    departmentId: 'dep_general',
    departmentName: 'ทั่วไป',
    position: '',
    phoneNumber: '',
    employeeCode: '',
    status: 'active',
    createdAt: '',
  };
}

// Check if currently online
export function isOnline(): boolean {
  return typeof navigator !== 'undefined' ? navigator.onLine : true;
}

// Calculate Haversine distance in meters between 2 coordinates
export function calculateDistanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371e3; // metres
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δφ = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.round(R * c);
}

// Offline Queue Management backed exclusively by IndexedDB (no localStorage entity storage)
export function getOfflineQueueCount(): number {
  return getOfflineQueueCountCached();
}

export async function getOfflineQueue(): Promise<AttendanceRecord[]> {
  return getOfflineQueueAsync();
}

export async function addToOfflineQueue(record: AttendanceRecord): Promise<void> {
  await addToOfflineQueueAsync(record);
}

export async function removeFromOfflineQueue(recordId: string): Promise<void> {
  await removeManyFromOfflineQueueAsync([recordId]);
}

export async function clearOfflineQueue(): Promise<void> {
  await clearOfflineQueueAsync();
}

// Remembered login username helper (for Login form convenience)
export function getRememberedUsername(): string {
  try {
    return localStorage.getItem(STORAGE_KEYS.REMEMBERED_LOGIN) || '';
  } catch {
    return '';
  }
}

export function setRememberedUsername(username: string | null) {
  try {
    if (username) {
      localStorage.setItem(STORAGE_KEYS.REMEMBERED_LOGIN, username.trim());
    } else {
      localStorage.removeItem(STORAGE_KEYS.REMEMBERED_LOGIN);
    }
  } catch {}
}

// Get Public App URL (converts internal AI Studio dev URL ais-dev-... to public shared URL ais-pre-...)
export function getPublicAppUrl(): string {
  if (typeof window === 'undefined') return '';
  const origin = window.location.origin;
  if (origin.includes('ais-dev-')) {
    return origin.replace('ais-dev-', 'ais-pre-');
  }
  return origin;
}

// Resilient cross-browser clipboard copy helper
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  if (typeof document !== 'undefined') {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function normalizeIdentifier(val: unknown): string {
  if (val === undefined || val === null) return '';
  const cleaned = String(val)
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
    .trim()
    .replace(/^@+/, '');
  try {
    return cleaned.normalize('NFC');
  } catch {
    return cleaned;
  }
}

export function normalizePassword(val: unknown): string {
  if (val === undefined || val === null) return '';
  const cleaned = String(val)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .trim();
  try {
    return cleaned.normalize('NFC');
  } catch {
    return cleaned;
  }
}

// Runtime-only memory cache helpers (no entity data written to localStorage/sessionStorage)
function setCache(key: string, data: any) {
  memoryEntityCache.set(key, data);
}

function getCache<T>(key: string): T | null {
  return (memoryEntityCache.get(key) as T) ?? null;
}

export function clearRuntimeEntityCache() {
  memoryEntityCache.clear();
}

// Cross-tab and multi-window live notification channel
let syncChannel: BroadcastChannel | null = null;
if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
  try {
    syncChannel = new BroadcastChannel('smart_attendance_sync');
  } catch {}
}

export function notifyLocalMutation(type: string, payload?: any) {
  try {
    syncChannel?.postMessage({ type, payload, timestamp: Date.now() });
  } catch {}
}

export function subscribeToLocalMutations(callback: (type: string, payload: any) => void): () => void {
  if (!syncChannel) return () => {};
  const handler = (event: MessageEvent) => {
    if (event.data?.type) {
      callback(event.data.type, event.data.payload);
    }
  };
  syncChannel.addEventListener('message', handler);
  return () => syncChannel?.removeEventListener('message', handler);
}

class BackendValidationError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function performFetchWithTimeout(
  fullUrl: string,
  init?: RequestInit,
  timeoutMs: number = 15000,
  tokenOverride?: string | null
): Promise<Response> {
  const separator = fullUrl.includes('?') ? '&' : '?';
  const freshUrl = `${fullUrl}${separator}_t=${Date.now()}`;
  const headers = new Headers(init?.headers);
  headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  headers.set('Pragma', 'no-cache');
  headers.set('Expires', '0');

  const activeToken = tokenOverride !== undefined ? tokenOverride : getAuthToken();
  if (activeToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${activeToken}`);
  }

  const controller = !init?.signal && typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  return fetch(freshUrl, {
    ...init,
    cache: 'no-store',
    headers,
    signal: init?.signal || controller?.signal,
  }).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// Single-flight refresh token exchange
async function refreshAccessTokenSingleFlight(): Promise<AuthResponse | null> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const refreshToken = getRefreshToken();
    if (!refreshToken) return null;

    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 12000) : null;
      const res = await fetch(apiUrl('/api/auth/refresh'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache',
        },
        body: JSON.stringify({ refreshToken }),
        signal: controller?.signal,
      }).finally(() => {
        if (timer) clearTimeout(timer);
      });

      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = (await res.json()) as AuthResponse;
        if (data?.token && data?.user) {
          const remember = getRememberMePreference();
          setAuthTokens(data.token, data.refreshToken || refreshToken, remember);
          memoryUser = data.user;
          return data;
        }
      }
      return null;
    } catch {
      return null;
    }
  })().finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

// Anti-cache fresh fetch with automatic JWT Bearer injection & transparent single-flight token refresh
export async function freshFetch(
  url: string,
  init?: RequestInit,
  timeoutMs: number = 15000
): Promise<Response> {
  const fullUrl = apiUrl(url);
  const res = await performFetchWithTimeout(fullUrl, init, timeoutMs);

  const isAuthEndpoint =
    fullUrl.includes('/api/login') ||
    fullUrl.includes('/api/auth/login') ||
    fullUrl.includes('/api/refresh') ||
    fullUrl.includes('/api/auth/refresh');

  if (res.status === 401 && !isAuthEndpoint) {
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const bodyClone = await res
        .clone()
        .json()
        .catch(() => ({} as any));

      if (getRefreshToken()) {
        const refreshed = await refreshAccessTokenSingleFlight();
        if (refreshed?.token) {
          return performFetchWithTimeout(fullUrl, init, timeoutMs, refreshed.token);
        }
      }

      if (
        bodyClone?.code === 'TOKEN_EXPIRED' ||
        bodyClone?.code === 'UNAUTHORIZED' ||
        bodyClone?.code === 'INVALID_TOKEN' ||
        bodyClone?.code === 'USER_NOT_FOUND' ||
        !bodyClone?.code
      ) {
        clearAuthTokens();
        sessionExpiredHandler?.('เซสชั่นหมดอายุ กรุณาเข้าสู่ระบบใหม่');
      }
    }
  }

  return res;
}

async function callBackendJson<T>(
  url: string,
  init?: RequestInit,
  defaultErrorMsg = 'ดำเนินการไม่สำเร็จ'
): Promise<T> {
  let lastErr: any;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await freshFetch(url, init);
      const contentType = res.headers.get('content-type') || '';
      const isJson = contentType.includes('application/json');

      if (res.ok && isJson) {
        return (await res.json()) as T;
      }

      if (isJson && res.status >= 400 && res.status < 500) {
        const err = await res.json().catch(() => ({}));
        if (res.status === 401) {
          throw new BackendValidationError(
            err.error || 'เซสชั่นหมดอายุ กรุณาเข้าสู่ระบบใหม่',
            401,
            err.code || 'TOKEN_EXPIRED'
          );
        }
        throw new BackendValidationError(err.error || defaultErrorMsg, res.status, err.code);
      }

      // Static hosting SPA fallback returns text/html (200), 404, or 405 for /api/*
      if (!isJson && (res.status === 200 || res.status === 404 || res.status === 405)) {
        throw new BackendValidationError('Static hosting fallback', 404, 'STATIC_HOSTING');
      }

      lastErr = new Error(`HTTP ${res.status}`);
      if (attempt === 0 && (res.status === 502 || res.status === 503 || res.status === 504)) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      throw lastErr;
    } catch (err) {
      if (err instanceof BackendValidationError) {
        throw err;
      }
      lastErr = err;
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      throw lastErr;
    }
  }
  throw lastErr || new Error(defaultErrorMsg);
}

// API Methods
export const api = {
  getCurrentUser(): User | null {
    if (memoryUser) return memoryUser;
    const token = getAuthToken();
    if (token && !isTokenExpired(token)) {
      return buildOfflineUserFromToken(token);
    }
    return null;
  },

  setCurrentUser(user: User | null) {
    memoryUser = user;
    if (!user) {
      clearAuthTokens();
    }
  },

  async getAuthStatus(): Promise<{ initialized: boolean; userCount: number; deptCount: number }> {
    if (isOnline()) {
      try {
        const res = await freshFetch('/api/auth/status');
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
          const data = await res.json();
          return {
            initialized: Boolean(data?.initialized),
            userCount: Number(data?.counts?.users || 0),
            deptCount: Number(data?.counts?.departments || 0),
          };
        }
      } catch {}

      try {
        const fbStats = await getAuthStatsFromFirestore();
        if (fbStats) {
          return {
            initialized: fbStats.userCount > 0,
            userCount: fbStats.userCount,
            deptCount: fbStats.deptCount,
          };
        }
      } catch {}
    }
    return { initialized: true, userCount: 0, deptCount: 0 };
  },

  async verifyToken(): Promise<{ valid: boolean; user: User | null; expired?: boolean; sessionTimeoutMs?: number }> {
    const token = getAuthToken();
    if (!token) {
      return { valid: false, user: null };
    }

    if (!isOnline()) {
      if (isTokenExpired(token)) {
        const refreshTok = getRefreshToken();
        if (!refreshTok || isTokenExpired(refreshTok)) {
          clearAuthTokens();
          return { valid: false, user: null, expired: true };
        }
      }
      const offlineUser = memoryUser || buildOfflineUserFromToken(token);
      if (offlineUser) {
        memoryUser = offlineUser;
        return { valid: true, user: offlineUser };
      }
      return { valid: false, user: null };
    }

    // Check Cloud Firestore direct session when token is a Firestore session token
    if (token.startsWith('fb_token_')) {
      const offlineUser = buildOfflineUserFromToken(token);
      if (!offlineUser) {
        clearAuthTokens();
        return { valid: false, user: null, expired: true };
      }

      // If Express backend is active on this origin, do not trap user in stale fb_token_ (which Express rejects with 401)
      try {
        const statusRes = await performFetchWithTimeout(apiUrl('/api/auth/status'), { method: 'GET' }, 5000, null);
        const statusCt = statusRes.headers.get('content-type') || '';
        if (statusRes.ok && statusCt.includes('application/json')) {
          clearAuthTokens();
          return { valid: false, user: null, expired: true };
        }
      } catch {
        // Static hosting or unreachable backend; continue with Firestore verification
      }

      const fbCheck = await verifyUserWithFirestore(offlineUser.id);
      if (fbCheck.checked && fbCheck.valid && fbCheck.user) {
        memoryUser = fbCheck.user;
        return { valid: true, user: fbCheck.user };
      }
      if (fbCheck.checked && !fbCheck.valid) {
        clearAuthTokens();
        return { valid: false, user: null, expired: true };
      }
      if (memoryUser) {
        return { valid: true, user: memoryUser };
      }
      clearAuthTokens();
      return { valid: false, user: null };
    }

    try {
      const res = await freshFetch('/api/auth/me', { method: 'GET' }, 10000);
      const contentType = res.headers.get('content-type') || '';
      const isJson = contentType.includes('application/json');

      if (res.ok && isJson) {
        const data = await res.json();
        if (data?.valid && data?.user) {
          memoryUser = data.user;
          return {
            valid: true,
            user: data.user,
            sessionTimeoutMs: data.sessionTimeoutMs,
          };
        }
      }

      if (isJson && (res.status === 401 || res.status === 403)) {
        clearAuthTokens();
        return { valid: false, user: null, expired: true };
      }

      // Static hosting without /api/* fallback
      if (!isJson || res.status === 404 || res.status === 405) {
        const fallbackUser = buildOfflineUserFromToken(token);
        if (fallbackUser) {
          const fbCheck = await verifyUserWithFirestore(fallbackUser.id);
          if (fbCheck.checked && fbCheck.valid && fbCheck.user) {
            memoryUser = fbCheck.user;
            return { valid: true, user: fbCheck.user };
          }
          if (fbCheck.checked && !fbCheck.valid) {
            clearAuthTokens();
            return { valid: false, user: null, expired: true };
          }
          if (!isTokenExpired(token)) {
            memoryUser = memoryUser || fallbackUser;
            return { valid: true, user: memoryUser };
          }
        }
      }
    } catch {
      if (getRefreshToken()) {
        const refreshed = await refreshAccessTokenSingleFlight();
        if (refreshed?.user) {
          return { valid: true, user: refreshed.user, sessionTimeoutMs: refreshed.sessionTimeoutMs };
        }
      }
      const fallbackUser = memoryUser || buildOfflineUserFromToken(token);
      if (fallbackUser && !isTokenExpired(token)) {
        memoryUser = fallbackUser;
        return { valid: true, user: fallbackUser };
      }
      clearAuthTokens();
      return { valid: false, user: null, expired: true };
    }

    const fallbackUser = memoryUser || buildOfflineUserFromToken(token);
    if (fallbackUser && !isTokenExpired(token)) {
      memoryUser = fallbackUser;
      return { valid: true, user: fallbackUser };
    }
    clearAuthTokens();
    return { valid: false, user: null };
  },

  async verifySession(): Promise<User | null> {
    const res = await this.verifyToken();
    return res.valid ? res.user : null;
  },

  async refreshAuthToken(): Promise<AuthResponse | null> {
    return refreshAccessTokenSingleFlight();
  },

  _completeClientLogin(data: AuthResponse, rememberMe: boolean): AuthResponse {
    setAuthTokens(data.token, data.refreshToken || null, rememberMe);
    memoryUser = data.user;
    if (rememberMe && data.user?.username) {
      setRememberedUsername(data.user.username);
    }
    return data;
  },

  // JWT + bcrypt Login with auto-trim, Remember Me, and Cloud Firestore fallback
  async login(username: string, password: string, rememberMe: boolean = true): Promise<AuthResponse> {
    const cleanIdentifier = normalizeIdentifier(username);
    const cleanPassword = normalizePassword(password);

    if (import.meta.env.DEV) {
      console.log('Login Attempt', cleanIdentifier);
      console.log('API URL', API_URL || '(same-origin)');
    }

    if (!cleanIdentifier || !cleanPassword) {
      throw new Error('กรุณากรอก Username และ Password');
    }

    if (rememberMe) {
      setRememberedUsername(cleanIdentifier);
    }

    if (!isOnline()) {
      throw new Error('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้');
    }

    let backendStaticFallback = false;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 15000) : null;
        const res = await fetch(`${API_URL}/api/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache',
          },
          body: JSON.stringify({ username: cleanIdentifier, password: cleanPassword }),
          signal: controller?.signal,
        }).finally(() => {
          if (timer) clearTimeout(timer);
        });

        const contentType = res.headers.get('content-type') || '';
        const isJson = contentType.includes('application/json');

        if (res.ok && isJson) {
          const data = (await res.json()) as AuthResponse;
          if (data?.user && data?.token) {
            return this._completeClientLogin(data, rememberMe);
          }
        }

        if (isJson) {
          const errBody = await res.json().catch(() => ({} as any));
          const code = String(errBody?.code || '');
          const serverErr = String(errBody?.error || '');

          if (res.status === 400) {
            throw new Error(serverErr || 'กรุณากรอก Username และ Password');
          }
          if (res.status === 401) {
            if (code === 'USER_NOT_FOUND') {
              throw new Error('ไม่พบผู้ใช้งาน');
            }
            if (code === 'PASSWORD_INVALID') {
              throw new Error('รหัสผ่านไม่ถูกต้อง');
            }
            if (code === 'TOKEN_EXPIRED') {
              throw new Error('เซสชั่นหมดอายุ กรุณาเข้าสู่ระบบใหม่');
            }
            throw new Error(serverErr || 'รหัสผ่านไม่ถูกต้อง');
          }
          if (res.status === 403) {
            if (code === 'HTTPS_REQUIRED') {
              backendStaticFallback = true;
              break;
            }
            throw new Error(serverErr || 'บัญชีผู้ใช้นี้ถูกระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบ');
          }
          if (res.status === 429) {
            throw new Error(serverErr || 'พยายามเข้าสู่ระบบผิดพลาดหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่');
          }
          if (res.status >= 500) {
            if (attempt === 0) {
              await new Promise((r) => setTimeout(r, 400));
              continue;
            }
            throw new Error('เซิร์ฟเวอร์ขัดข้องชั่วคราว กรุณาลองใหม่อีกครั้ง');
          }
        }

        // Non-JSON (e.g. index.html on Vercel static deploy), 403 proxy block, 404, or 405 -> static hosting fallback
        if (!isJson || res.status === 404 || res.status === 405 || res.status === 403) {
          backendStaticFallback = true;
          break;
        }
      } catch (err: any) {
        const msg = String(err?.message || '');
        if (
          msg === 'ไม่พบผู้ใช้งาน' ||
          msg === 'รหัสผ่านไม่ถูกต้อง' ||
          msg === 'เซสชั่นหมดอายุ กรุณาเข้าสู่ระบบใหม่' ||
          msg === 'กรุณากรอก Username และ Password' ||
          msg.includes('ถูกระงับการใช้งาน') ||
          msg.includes('ถูกล็อก') ||
          msg.includes('ถูกลบ/ปิดใช้งาน') ||
          msg.includes('ผิดพลาดหลายครั้งเกินไป') ||
          msg.includes('เซิร์ฟเวอร์ขัดข้องชั่วคราว') ||
          msg.includes('HTTPS')
        ) {
          throw err;
        }

        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }

        // Network failure against API server
        if (API_URL) {
          throw new Error('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้');
        }
        backendStaticFallback = true;
      }
    }

    if (backendStaticFallback) {
      try {
        const fbAuth = await authenticateWithFirestore(cleanIdentifier, cleanPassword);
        return this._completeClientLogin(fbAuth, rememberMe);
      } catch (fbErr: any) {
        const code = String(fbErr?.code || '');
        const msg = String(fbErr?.message || '');
        if (code === 'USER_NOT_FOUND' || msg.includes('ไม่พบผู้ใช้งาน')) {
          throw new Error('ไม่พบผู้ใช้งาน');
        }
        if (code === 'PASSWORD_INVALID' || msg.includes('รหัสผ่านไม่ถูกต้อง')) {
          throw new Error('รหัสผ่านไม่ถูกต้อง');
        }
        if (code === 'ACCOUNT_LOCKED' || code === 'ACCOUNT_DISABLED' || msg.includes('ถูกระงับการใช้งาน') || msg.includes('ถูกล็อก')) {
          throw new Error(msg);
        }
        if (code === 'QUOTA_EXCEEDED' || msg.toLowerCase().includes('quota')) {
          throw new Error(
            'ฐานข้อมูล Cloud Firestore เกินโควตาการอ่านรายวันชั่วคราว (สามารถใช้งานผ่านเซิร์ฟเวอร์หลัก หรือตั้งค่า VITE_API_URL)'
          );
        }
        throw new Error('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้');
      }
    }

    throw new Error('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้');
  },

  async logout() {
    const refreshToken = getRefreshToken();
    const accessToken = getAuthToken();
    clearAuthTokens();
    clearRuntimeEntityCache();
    if (isOnline() && (refreshToken || accessToken)) {
      try {
        await fetch(apiUrl('/api/auth/logout'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          },
          body: JSON.stringify({ refreshToken }),
        });
      } catch {}
    }
  },

  // Users (Fetched from Server / Cloud Firestore only, never from localStorage)
  async getUsers(): Promise<User[]> {
    const cur = this.getCurrentUser();
    if (cur && !isAdminRole(cur.role)) {
      return [cur];
    }
    if (isOnline()) {
      try {
        const users = await callBackendJson<User[]>('/api/users', undefined, 'โหลดรายชื่อผู้ใช้งานไม่สำเร็จ');
        if (Array.isArray(users)) {
          return users;
        }
      } catch (err) {
        if (err instanceof BackendValidationError && err.status === 401) {
          throw err;
        }
        console.warn('Network/static error loading /api/users, checking Firestore');
      }

      if (cur && isAdminRole(cur.role)) {
        const fbUsers = await getUsersFromFirestore();
        if (fbUsers && fbUsers.length > 0) {
          return fbUsers;
        }
      }
    }
    return cur ? [cur] : [];
  },

  async createUser(userData: Partial<User> & { password?: string }): Promise<User> {
    let createdUser: User;
    try {
      const data = await callBackendJson<{ user: User }>(
        '/api/users',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(userData),
        },
        'เพิ่มผู้ใช้งานไม่สำเร็จ'
      );
      createdUser = data.user;
    } catch (err) {
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      createdUser = await saveUserToFirestore(userData);
    }

    notifyLocalMutation('users_updated', createdUser);
    return createdUser;
  },

  async updateUser(id: string, userData: Partial<User> & { password?: string }): Promise<User> {
    let updatedUser: User;
    try {
      const data = await callBackendJson<{ user: User }>(
        `/api/users/${id}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(userData),
        },
        'แก้ไขข้อมูลผู้ใช้งานไม่สำเร็จ'
      );
      updatedUser = data.user;
    } catch (err) {
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      updatedUser = await saveUserToFirestore({ ...userData, id });
    }

    const cachedAttendance = getCache<AttendanceRecord[]>(STORAGE_KEYS.CACHED_ATTENDANCE);
    if (Array.isArray(cachedAttendance) && cachedAttendance.length > 0) {
      let touched = false;
      const nextAtt = cachedAttendance.map((r) => {
        if (r.userId === id) {
          touched = true;
          return {
            ...r,
            userName: updatedUser.fullName,
            userRole: updatedUser.role,
            departmentId: updatedUser.departmentId,
            departmentName: updatedUser.departmentName,
          };
        }
        return r;
      });
      if (touched) {
        setCache(STORAGE_KEYS.CACHED_ATTENDANCE, nextAtt);
      }
    }

    if (memoryUser && memoryUser.id === id) {
      memoryUser = { ...memoryUser, ...updatedUser };
    }

    notifyLocalMutation('users_updated', updatedUser);
    return updatedUser;
  },

  async deleteUser(id: string): Promise<void> {
    try {
      await callBackendJson(`/api/users/${id}`, { method: 'DELETE' }, 'ลบผู้ใช้งานไม่สำเร็จ');
    } catch (err) {
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      await deleteUserFromFirestore(id);
    }
    notifyLocalMutation('users_updated', { deletedId: id });
  },

  async batchImportUsers(
    users: (Partial<User> & { password?: string })[]
  ): Promise<{ importedCount: number; updatedCount: number; message: string; totalUsers: number }> {
    let result: { importedCount: number; updatedCount: number; message: string; totalUsers: number };
    try {
      result = await callBackendJson(
        '/api/users/batch',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ users }),
        },
        'นำเข้าข้อมูลผู้ใช้งานไม่สำเร็จ'
      );
    } catch (err) {
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      result = await batchImportUsersToFirestore(users);
    }

    notifyLocalMutation('users_updated');
    return result;
  },

  async getUsersWithPasswords(): Promise<(User & { password?: string })[]> {
    if (isOnline()) {
      try {
        const users = await callBackendJson<User[]>(
          '/api/admin/users-with-passwords',
          undefined,
          'โหลดข้อมูลผู้ใช้งานไม่สำเร็จ'
        );
        if (Array.isArray(users)) {
          return users;
        }
      } catch (err) {
        if (err instanceof BackendValidationError && err.status === 401) {
          throw err;
        }
        console.warn('Failed to fetch safe admin users list from API, checking Firestore');
      }

      const fbUsers = await getUsersWithPasswordsFromFirestore();
      if (fbUsers && fbUsers.length > 0) {
        return fbUsers;
      }
    }
    return this.getUsers();
  },

  async resetUserPassword(id: string, newPassword: string): Promise<void> {
    try {
      await callBackendJson(
        `/api/users/${id}/reset-password`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ newPassword }),
        },
        'รีเซ็ตรหัสผ่านไม่สำเร็จ'
      );
    } catch (err) {
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      await resetUserPasswordInFirestore(id, newPassword);
    }

    notifyLocalMutation('users_updated', { resetPasswordId: id });
  },

  async removeUserPassword(id: string): Promise<User> {
    const data = await callBackendJson<{ user: User }>(
      `/api/users/${id}/remove-password`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      },
      'ลบรหัสผ่านไม่สำเร็จ'
    );
    notifyLocalMutation('users_updated', { removedPasswordId: id });
    return data.user;
  },

  async unlockUser(id: string): Promise<User> {
    const data = await callBackendJson<{ user: User }>(
      `/api/users/${id}/unlock`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      },
      'ปลดล็อกบัญชีไม่สำเร็จ'
    );
    notifyLocalMutation('users_updated', { unlockedId: id });
    return data.user;
  },

  async changeInitialPassword(newPassword: string): Promise<User> {
    const data = await callBackendJson<{ user: User }>(
      '/api/auth/change-initial-password',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword }),
      },
      'เปลี่ยนรหัสผ่านเริ่มต้นไม่สำเร็จ'
    );
    if (data?.user) {
      memoryUser = data.user;
      notifyLocalMutation('users_updated', data.user);
    }
    return data.user;
  },

  async updateMyProfile(payload: {
    fullName?: string;
    phoneNumber?: string;
    position?: string;
    currentPassword?: string;
    newPassword?: string;
  }): Promise<User> {
    const data = await callBackendJson<{ user: User }>(
      '/api/profile/me',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      'บันทึกข้อมูลส่วนตัวไม่สำเร็จ'
    );
    if (data?.user) {
      memoryUser = data.user;
      notifyLocalMutation('users_updated', data.user);
    }
    return data.user;
  },

  async uploadMyDocument(docPayload: {
    name: string;
    mimeType: string;
    dataUrl: string;
    category?: UserDocument['category'];
  }): Promise<{ document: UserDocument; user: User }> {
    const data = await callBackendJson<{ document: UserDocument; user: User }>(
      '/api/profile/documents',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(docPayload),
      },
      'อัปโหลดเอกสารไม่สำเร็จ'
    );
    if (data?.user) {
      memoryUser = data.user;
      notifyLocalMutation('users_updated', data.user);
    }
    return data;
  },

  async deleteMyDocument(docId: string): Promise<User> {
    const data = await callBackendJson<{ user: User }>(
      `/api/profile/documents/${encodeURIComponent(docId)}`,
      { method: 'DELETE' },
      'ลบเอกสารไม่สำเร็จ'
    );
    if (data?.user) {
      memoryUser = data.user;
      notifyLocalMutation('users_updated', data.user);
    }
    return data.user;
  },

  async deleteUserDocument(userId: string, docId: string): Promise<User> {
    const data = await callBackendJson<{ user: User }>(
      `/api/users/${encodeURIComponent(userId)}/documents/${encodeURIComponent(docId)}`,
      { method: 'DELETE' },
      'ลบเอกสารผู้ใช้ไม่สำเร็จ'
    );
    notifyLocalMutation('users_updated', data.user);
    return data.user;
  },

  async getAuditLogs(filters?: {
    action?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
  }): Promise<AuditLogEntry[]> {
    if (!isOnline()) return [];
    try {
      const qs = new URLSearchParams();
      if (filters?.action && filters.action !== 'all') qs.set('action', filters.action);
      if (filters?.search) qs.set('search', filters.search);
      if (filters?.startDate) qs.set('startDate', filters.startDate);
      if (filters?.endDate) qs.set('endDate', filters.endDate);
      if (filters?.limit) qs.set('limit', String(filters.limit));
      const queryStr = qs.toString();
      const logs = await callBackendJson<AuditLogEntry[]>(
        queryStr ? `/api/audit-logs?${queryStr}` : '/api/audit-logs',
        undefined,
        'โหลด Audit Logs ไม่สำเร็จ'
      );
      return Array.isArray(logs) ? logs : [];
    } catch {
      return [];
    }
  },

  async logExportAudit(format: string, recordCount: number, filterSummary?: string): Promise<void> {
    if (!isOnline()) return;
    try {
      await freshFetch('/api/audit-logs/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format, recordCount, filterSummary }),
      });
    } catch {}
  },

  async getHealth(): Promise<{ usersCount: number; attendanceCount: number; departmentsCount: number; locationsCount: number }> {
    try {
      const res = await freshFetch('/api/health');
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        return await res.json();
      }
    } catch (e) {
      console.warn('Failed to check health', e);
    }
    return { usersCount: 0, attendanceCount: 0, departmentsCount: 0, locationsCount: 0 };
  },

  // Departments
  async getDepartments(): Promise<Department[]> {
    if (isOnline()) {
      try {
        const departments = await callBackendJson<Department[]>(
          '/api/departments',
          undefined,
          'โหลดข้อมูลแผนกไม่สำเร็จ'
        );
        if (Array.isArray(departments)) {
          setCache(STORAGE_KEYS.CACHED_DEPARTMENTS, departments);
          return departments;
        }
      } catch (err) {
        if (err instanceof BackendValidationError && err.status === 401) {
          throw err;
        }
        console.warn('Network error, checking Firestore departments');
      }

      const fbDepts = await getDepartmentsFromFirestore();
      if (fbDepts && fbDepts.length > 0) {
        setCache(STORAGE_KEYS.CACHED_DEPARTMENTS, fbDepts);
        return fbDepts;
      }
    }
    return getCache<Department[]>(STORAGE_KEYS.CACHED_DEPARTMENTS) || [];
  },

  async saveDepartment(department: Partial<Department>): Promise<Department> {
    let savedDept: Department;
    try {
      const data = await callBackendJson<{ department: Department }>(
        '/api/departments',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(department),
        },
        'บันทึกข้อมูลแผนกไม่สำเร็จ'
      );
      savedDept = data.department;
    } catch (err) {
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      savedDept = await saveDepartmentToFirestore(department);
    }

    const cached = getCache<Department[]>(STORAGE_KEYS.CACHED_DEPARTMENTS) || [];
    const idx = cached.findIndex((d) => d.id === savedDept.id);
    if (idx !== -1) {
      cached[idx] = { ...cached[idx], ...savedDept };
    } else {
      cached.push(savedDept);
    }
    setCache(STORAGE_KEYS.CACHED_DEPARTMENTS, cached);

    notifyLocalMutation('departments_updated', savedDept);
    return savedDept;
  },

  async deleteDepartment(id: string): Promise<void> {
    try {
      await callBackendJson(`/api/departments/${id}`, { method: 'DELETE' }, 'ลบแผนกไม่สำเร็จ');
    } catch (err) {
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      await deleteDepartmentFromFirestore(id);
    }

    const cached = getCache<Department[]>(STORAGE_KEYS.CACHED_DEPARTMENTS) || [];
    setCache(STORAGE_KEYS.CACHED_DEPARTMENTS, cached.filter((d) => d.id !== id));
    notifyLocalMutation('departments_updated', { deletedId: id });
  },

  // Work Locations
  async getLocations(): Promise<WorkLocation[]> {
    if (isOnline()) {
      try {
        const locations = await callBackendJson<WorkLocation[]>(
          '/api/locations',
          undefined,
          'โหลดจุดปฏิบัติงานไม่สำเร็จ'
        );
        if (Array.isArray(locations)) {
          setCache(STORAGE_KEYS.CACHED_LOCATIONS, locations);
          return locations;
        }
      } catch (err) {
        if (err instanceof BackendValidationError && err.status === 401) {
          throw err;
        }
        console.warn('Network error, checking Firestore locations');
      }

      const fbLocs = await getLocationsFromFirestore();
      if (fbLocs && fbLocs.length > 0) {
        setCache(STORAGE_KEYS.CACHED_LOCATIONS, fbLocs);
        return fbLocs;
      }
    }
    return getCache<WorkLocation[]>(STORAGE_KEYS.CACHED_LOCATIONS) || [];
  },

  async saveLocation(location: Partial<WorkLocation>): Promise<WorkLocation> {
    let savedLoc: WorkLocation;
    try {
      const data = await callBackendJson<{ location: WorkLocation }>(
        '/api/locations',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(location),
        },
        'บันทึกจุดปฏิบัติงานไม่สำเร็จ'
      );
      savedLoc = data.location;
    } catch (err) {
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      savedLoc = await saveLocationToFirestore(location);
    }

    const cached = getCache<WorkLocation[]>(STORAGE_KEYS.CACHED_LOCATIONS) || [];
    const idx = cached.findIndex((l) => l.id === savedLoc.id);
    if (idx !== -1) {
      cached[idx] = { ...cached[idx], ...savedLoc };
    } else {
      cached.push(savedLoc);
    }
    setCache(STORAGE_KEYS.CACHED_LOCATIONS, cached);

    notifyLocalMutation('locations_updated', savedLoc);
    return savedLoc;
  },

  async deleteLocation(id: string): Promise<void> {
    try {
      await callBackendJson(`/api/locations/${id}`, { method: 'DELETE' }, 'ลบจุดปฏิบัติงานไม่สำเร็จ');
    } catch (err) {
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      await deleteLocationFromFirestore(id);
    }

    const cached = getCache<WorkLocation[]>(STORAGE_KEYS.CACHED_LOCATIONS) || [];
    setCache(STORAGE_KEYS.CACHED_LOCATIONS, cached.filter((l) => l.id !== id));
    notifyLocalMutation('locations_updated', { deletedId: id });
  },

  // Attendance
  async getAttendance(params?: {
    userId?: string;
    departmentId?: string;
    role?: string;
    type?: string;
    startDate?: string;
    endDate?: string;
  }): Promise<AttendanceRecord[]> {
    if (isOnline()) {
      try {
        const query = new URLSearchParams();
        if (params?.userId) query.append('userId', params.userId);
        if (params?.departmentId) query.append('departmentId', params.departmentId);
        if (params?.role) query.append('role', params.role);
        if (params?.type) query.append('type', params.type);
        if (params?.startDate) query.append('startDate', params.startDate);
        if (params?.endDate) query.append('endDate', params.endDate);

        const records = await callBackendJson<AttendanceRecord[]>(
          `/api/attendance?${query.toString()}`,
          undefined,
          'โหลดบันทึกเวลาไม่สำเร็จ'
        );
        if (Array.isArray(records)) {
          setCache(STORAGE_KEYS.CACHED_ATTENDANCE, records);
          const offlineQueue = await getOfflineQueue();
          return offlineQueue.length > 0 ? [...offlineQueue, ...records] : records;
        }
      } catch (err) {
        if (err instanceof BackendValidationError && err.status === 401) {
          throw err;
        }
        console.warn('Attendance API load error, checking Cloud Firestore');
      }

      const fbRecords = await getAttendanceFromFirestore(params);
      if (fbRecords !== null) {
        setCache(STORAGE_KEYS.CACHED_ATTENDANCE, fbRecords);
        const offlineQueue = await getOfflineQueue();
        return offlineQueue.length > 0 ? [...offlineQueue, ...fbRecords] : fbRecords;
      }
    }

    const cached = getCache<AttendanceRecord[]>(STORAGE_KEYS.CACHED_ATTENDANCE) || [];
    const offlineQueue = await getOfflineQueue();
    return [...offlineQueue, ...cached];
  },

  async recordAttendance(payload: {
    userId: string;
    type: 'check_in' | 'check_out';
    photo: string;
    latitude: number;
    longitude: number;
    accuracy?: number;
    locationName: string;
    address?: string;
    workLocationId?: string;
    note?: string;
    customTimestamp?: string;
  }): Promise<{ record: AttendanceRecord; offline: boolean; message: string }> {
    const user = this.getCurrentUser();
    const targetUser = user?.id === payload.userId ? user : null;

    const safePhoto = await ensureFirestoreSafePhoto(payload.photo);
    const clientRecordId = `att_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const normalizedPayload = { ...payload, photo: safePhoto, clientRecordId };

    const now = payload.customTimestamp ? new Date(payload.customTimestamp) : new Date();
    const thai = getThaiDateTime(now);
    const dateStr = thai.dateStr;
    const timeStr = thai.timeStr;

    let deviceOs: 'ios' | 'android' | 'desktop' | 'unknown' = 'unknown';
    if (typeof navigator !== 'undefined') {
      if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
        deviceOs = 'ios';
      } else if (/Android/i.test(navigator.userAgent)) {
        deviceOs = 'android';
      } else {
        deviceOs = 'desktop';
      }
    }

    const prependToCache = (rec: AttendanceRecord) => {
      const existing = getCache<AttendanceRecord[]>(STORAGE_KEYS.CACHED_ATTENDANCE) || [];
      const deduped = existing.filter((r) => r.id !== rec.id);
      setCache(STORAGE_KEYS.CACHED_ATTENDANCE, [rec, ...deduped]);
    };

    if (isOnline()) {
      let validationErrorMsg: string | null = null;
      const apiPayload = {
        ...normalizedPayload,
        userSnapshot: targetUser
          ? {
              id: targetUser.id,
              username: targetUser.username,
              fullName: targetUser.fullName,
              role: targetUser.role,
              departmentId: targetUser.departmentId,
              departmentName: targetUser.departmentName,
            }
          : undefined,
      };

      try {
        const res = await freshFetch(
          '/api/attendance',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(apiPayload),
          },
          20000
        );

        const contentType = res.headers.get('content-type') || '';
        const isJson = contentType.includes('application/json');

        if (res.ok && isJson) {
          const data = await res.json();
          if (data?.quotaLimited) {
            markClientQuotaLimited();
          }
          if (data?.record) {
            if (!data.firestoreSynced && !data.quotaLimited && !isFirestoreQuotaLimited()) {
              try {
                await saveAttendanceRecordToFirestore(data.record);
              } catch (fbMirrorErr) {
                console.warn('Firestore mirror fallback note:', fbMirrorErr);
              }
            }
            prependToCache(data.record);
            notifyLocalMutation('attendance_updated', data.record);
            return {
              record: data.record,
              offline: false,
              message: 'บันทึกเวลาเข้าสู่ระบบ Smart Time Attendance สำเร็จทันที',
            };
          }
        } else if (isJson && res.status === 401) {
          throw new Error('เซสชั่นหมดอายุ กรุณาเข้าสู่ระบบใหม่');
        } else if (isJson && res.status >= 400 && res.status < 500) {
          const err = await res.json().catch(() => ({}));
          validationErrorMsg = err.error || 'ข้อมูลไม่ครบถ้วน';
        }
      } catch (e: any) {
        if (String(e?.message || '').includes('เซสชั่นหมดอายุ')) {
          throw e;
        }
        console.warn('Backend /api/attendance unavailable, writing directly to Cloud Firestore');
      }

      if (validationErrorMsg) {
        throw new Error(validationErrorMsg);
      }

      try {
        const fbRecord = await createAttendanceInFirestore(normalizedPayload);
        prependToCache(fbRecord);
        notifyLocalMutation('attendance_updated', fbRecord);
        return {
          record: fbRecord,
          offline: false,
          message: 'บันทึกเวลาเข้าสู่ระบบ Cloud Smart Time Attendance สำเร็จทันที',
        };
      } catch (fbErr: any) {
        const msg = String(fbErr?.message || '');
        if (msg.includes('ไม่พบผู้ใช้งานนี้ในระบบ')) {
          throw new Error(msg);
        }
        console.warn('Direct Cloud Firestore write failed, storing to IndexedDB offline queue:', msg);
      }
    }

    const tempRecord: AttendanceRecord = {
      id: clientRecordId,
      clientRecordId,
      userId: payload.userId,
      userName: targetUser?.fullName || user?.fullName || 'ผู้ใช้งาน',
      userRole: normalizeRole(targetUser?.role || user?.role, targetUser?.position || user?.position),
      departmentId: targetUser?.departmentId || user?.departmentId || 'dep_general',
      departmentName: targetUser?.departmentName || user?.departmentName || 'ทั่วไป',
      type: payload.type,
      timestamp: now.toISOString(),
      date: dateStr,
      time: timeStr,
      photo: safePhoto,
      latitude: payload.latitude,
      longitude: payload.longitude,
      accuracy: payload.accuracy,
      locationName: payload.locationName,
      address: payload.address,
      workLocationId: payload.workLocationId,
      deviceOs,
      note: payload.note,
      isOfflineRecord: true,
      lineNotificationStatus: 'simulated',
    };

    await addToOfflineQueue(tempRecord);
    notifyLocalMutation('attendance_updated', tempRecord);

    return {
      record: tempRecord,
      offline: true,
      message: 'บันทึกเวลาลงใน IndexedDB ออฟไลน์สำเร็จ (จะซิงค์เข้าฐานข้อมูลกลางอัตโนมัติเมื่อออนไลน์)',
    };
  },

  async syncOfflineData(): Promise<{ syncedCount: number; message: string }> {
    const queue = await getOfflineQueue();
    if (queue.length === 0) {
      return { syncedCount: 0, message: 'ไม่มีข้อมูลค้างซิงค์' };
    }

    if (!isOnline()) {
      throw new Error('ไม่สามารถซิงค์ได้เนื่องจากยังไม่มีการเชื่อมต่ออินเทอร์เน็ต');
    }

    let syncedCount = 0;
    let syncedRecords: AttendanceRecord[] = [];
    let handledViaBackend = false;

    try {
      const res = await freshFetch('/api/attendance/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ records: queue }),
      });

      const contentType = res.headers.get('content-type') || '';
      const isJson = contentType.includes('application/json');

      if (res.ok && isJson) {
        const data = await res.json();
        if (data?.quotaLimited) {
          markClientQuotaLimited();
        }
        syncedRecords = Array.isArray(data.records) ? data.records : queue;
        syncedCount = data.syncedCount ?? queue.length;
        if (!data.firestoreSynced && !data.quotaLimited && !isFirestoreQuotaLimited()) {
          try {
            await syncAttendanceBatchToFirestore(syncedRecords);
          } catch (fbErr) {
            console.warn('Firestore batch mirror notice:', fbErr);
          }
        }
        handledViaBackend = true;
      } else if (isJson && res.status === 401) {
        throw new Error('เซสชั่นหมดอายุ กรุณาเข้าสู่ระบบใหม่');
      } else if (isJson && res.status === 400) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'ซิงค์ข้อมูลไม่สำเร็จ');
      }
    } catch (e: any) {
      if (
        e?.message &&
        (e.message.includes('เซสชั่นหมดอายุ') ||
          (!e.message.includes('HTTP') &&
            !e.message.includes('fetch') &&
            !e.message.includes('Network') &&
            e.message !== 'ซิงค์ข้อมูลไม่สำเร็จ'))
      ) {
        throw e;
      }
      console.warn('Backend /api/attendance/sync unavailable, syncing directly to Cloud Firestore');
    }

    if (!handledViaBackend) {
      const fbSaved = await syncAttendanceBatchToFirestore(queue);
      syncedRecords = fbSaved.length > 0 ? fbSaved : queue;
      syncedCount = syncedRecords.length;
    }

    if (syncedRecords.length > 0) {
      const existingAtt = getCache<AttendanceRecord[]>(STORAGE_KEYS.CACHED_ATTENDANCE) || [];
      const mergedMap = new Map<string, AttendanceRecord>();
      syncedRecords.forEach((r) => {
        if (r && r.id) mergedMap.set(r.id, r);
      });
      existingAtt.forEach((r) => {
        if (r && r.id && !mergedMap.has(r.id)) mergedMap.set(r.id, r);
      });
      setCache(STORAGE_KEYS.CACHED_ATTENDANCE, Array.from(mergedMap.values()));
    }

    await removeManyFromOfflineQueueAsync(queue.map((r) => r.id));

    notifyLocalMutation('attendance_updated');
    return {
      syncedCount,
      message: `ซิงค์ข้อมูลเข้าสู่ฐานข้อมูลกลาง Smart Time สำเร็จ ${syncedCount} รายการแล้ว`,
    };
  },

  async deleteAttendance(id: string): Promise<void> {
    const queue = await getOfflineQueue();
    const inQueue = queue.some((r) => r.id === id);

    try {
      await callBackendJson(`/api/attendance/${id}`, { method: 'DELETE' }, 'ลบรายการไม่สำเร็จ');
    } catch (err) {
      if (err instanceof BackendValidationError && err.status === 404 && inQueue) {
        // Offline-queued record deleted locally before upload
      } else if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      } else if (!inQueue) {
        await deleteAttendanceFromFirestore(id);
      }
    }

    const cached = getCache<AttendanceRecord[]>(STORAGE_KEYS.CACHED_ATTENDANCE) || [];
    setCache(STORAGE_KEYS.CACHED_ATTENDANCE, cached.filter((r) => r.id !== id));
    await removeFromOfflineQueue(id);
    notifyLocalMutation('attendance_updated', { deletedId: id });
  },

  async updateAttendance(id: string, updates: Partial<AttendanceRecord>): Promise<AttendanceRecord> {
    const queue = await getOfflineQueue();
    const queueIdx = queue.findIndex((r) => r.id === id);
    let updatedRecord: AttendanceRecord | null = null;

    if (queueIdx !== -1 && !isOnline()) {
      updatedRecord = { ...queue[queueIdx], ...updates };
      await addToOfflineQueue(updatedRecord);
      notifyLocalMutation('attendance_updated', updatedRecord);
      return updatedRecord;
    }

    try {
      const data = await callBackendJson<{ record: AttendanceRecord }>(
        `/api/attendance/${id}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(updates),
        },
        'แก้ไขข้อมูลการลงเวลาไม่สำเร็จ'
      );
      updatedRecord = data.record;
    } catch (err) {
      if (queueIdx !== -1 && (!(err instanceof BackendValidationError) || err.status === 404)) {
        updatedRecord = { ...queue[queueIdx], ...updates };
        await addToOfflineQueue(updatedRecord);
        notifyLocalMutation('attendance_updated', updatedRecord);
        return updatedRecord;
      }
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      updatedRecord = await updateAttendanceInFirestore(id, updates);
    }

    if (queueIdx !== -1 && updatedRecord) {
      await addToOfflineQueue({ ...queue[queueIdx], ...updatedRecord });
    }

    const cached = getCache<AttendanceRecord[]>(STORAGE_KEYS.CACHED_ATTENDANCE) || [];
    const idx = cached.findIndex((r) => r.id === id);
    if (idx !== -1 && updatedRecord) {
      cached[idx] = { ...cached[idx], ...updatedRecord };
      setCache(STORAGE_KEYS.CACHED_ATTENDANCE, cached);
    }

    notifyLocalMutation('attendance_updated', updatedRecord);
    return updatedRecord!;
  },

  async cleanDemoAttendance(): Promise<{ message: string; removedCount: number; currentCount: number }> {
    let result: { message: string; removedCount: number; currentCount: number };
    try {
      result = await callBackendJson(
        '/api/attendance/clean-demo',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        },
        'ลบข้อมูลตัวอย่างไม่สำเร็จ'
      );
    } catch (err) {
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      result = await cleanDemoAttendanceInFirestore();
    }

    const cached = getCache<AttendanceRecord[]>(STORAGE_KEYS.CACHED_ATTENDANCE) || [];
    const cleaned = cached.filter(
      (r) =>
        r.userId !== 'usr_somchai' &&
        r.userName !== 'สมชาย ใจดี' &&
        r.id !== 'att_1793678354265_gye2' &&
        r.id !== 'att_1791596015445_jm7c'
    );
    setCache(STORAGE_KEYS.CACHED_ATTENDANCE, cleaned);
    notifyLocalMutation('attendance_updated');
    return result;
  },

  async backupAttendanceSnapshot(): Promise<{
    message: string;
    backupFile: string;
    backupId?: string;
    firebaseStored?: boolean;
    projectId?: string;
    totalRecords: number;
    timestamp: string;
  }> {
    return callBackendJson(
      '/api/attendance/backup-snapshot',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      },
      'สร้างจุดสำรองข้อมูลไม่สำเร็จ'
    );
  },

  async restoreAttendance(records: AttendanceRecord[]): Promise<{ message: string; restoredCount: number; totalCount: number }> {
    const data = await callBackendJson<{ message: string; restoredCount: number; totalCount: number }>(
      '/api/attendance/restore',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ records }),
      },
      'กู้คืนข้อมูลไม่สำเร็จ'
    );
    notifyLocalMutation('attendance_updated');
    return data;
  },

  async clearAllAttendance(confirmation: string): Promise<{ message: string; clearedCount: number }> {
    const data = await callBackendJson<{ message: string; clearedCount: number }>(
      '/api/attendance/all',
      {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmation }),
      },
      'ลบประวัติทั้งหมดไม่สำเร็จ'
    );
    setCache(STORAGE_KEYS.CACHED_ATTENDANCE, []);
    notifyLocalMutation('attendance_updated');
    return data;
  },

  // Settings
  async getSettings(): Promise<SystemSettings> {
    if (isOnline()) {
      try {
        const settings = await callBackendJson<SystemSettings>('/api/settings', undefined, 'โหลดการตั้งค่าไม่สำเร็จ');
        if (settings) {
          setCache(STORAGE_KEYS.CACHED_SETTINGS, settings);
          return settings;
        }
      } catch (err) {
        if (err instanceof BackendValidationError && err.status === 401) {
          throw err;
        }
        console.warn('Network error loading settings');
      }

      const fbSettings = await getSettingsFromFirestore();
      if (fbSettings) {
        setCache(STORAGE_KEYS.CACHED_SETTINGS, fbSettings);
        return fbSettings;
      }
    }
    return (
      getCache<SystemSettings>(STORAGE_KEYS.CACHED_SETTINGS) || {
        companyName: 'Smart Rescue & Organization Attendance',
        defaultLineToken: '',
        enableLineNotifications: true,
        standardCheckInTime: '08:30',
        standardCheckOutTime: '17:30',
        allowOfflineCheckIn: true,
        requirePhotoOnCheckIn: true,
        requireLocationOnCheckIn: true,
      }
    );
  },

  async updateSettings(settings: Partial<SystemSettings>): Promise<SystemSettings> {
    let savedSettings: SystemSettings;
    try {
      const data = await callBackendJson<{ settings: SystemSettings }>(
        '/api/settings',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(settings),
        },
        'บันทึกการตั้งค่าไม่สำเร็จ'
      );
      savedSettings = data.settings;
    } catch (err) {
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      savedSettings = await updateSettingsInFirestore(settings);
    }

    setCache(STORAGE_KEYS.CACHED_SETTINGS, savedSettings);
    notifyLocalMutation('settings_updated', savedSettings);
    return savedSettings;
  },

  // LINE Test & Logs
  async testLineNotification(
    departmentId?: string,
    customMessage?: string
  ): Promise<{ success: boolean; simulated: boolean; details: string; departmentName: string }> {
    return callBackendJson<{ success: boolean; simulated: boolean; details: string; departmentName: string }>(
      '/api/line/test',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ departmentId, customMessage }),
      },
      'ทดสอบส่ง LINE Notify ไม่สำเร็จ'
    );
  },

  async getLineLogs(): Promise<LineNotificationLog[]> {
    try {
      const logs = await callBackendJson<LineNotificationLog[]>('/api/line/logs', undefined, 'โหลด LINE logs ไม่สำเร็จ');
      return Array.isArray(logs) ? logs : [];
    } catch {
      return [];
    }
  },

  async syncServerTime(): Promise<void> {
    if (isOnline()) {
      try {
        const res = await freshFetch('/api/time');
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
          const data = await res.json();
          if (data.serverTime) {
            setServerTimeOffset(data.serverTime);
          }
        }
      } catch {}
    }
  },

  // Central Database & Disaster Recovery Methods
  async getDatabaseStatus(): Promise<any> {
    try {
      const res = await freshFetch('/api/database/status');
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        return await res.json();
      }
    } catch (e) {
      console.warn('Failed to load database status', e);
    }
    return {
      status: isOnline() ? 'unknown' : 'offline',
      storageType: 'Central Server / Cloud Firestore',
      counts: {
        users: 0,
        departments: (getCache<Department[]>(STORAGE_KEYS.CACHED_DEPARTMENTS) || []).length,
        locations: (getCache<WorkLocation[]>(STORAGE_KEYS.CACHED_LOCATIONS) || []).length,
        attendance: (getCache<AttendanceRecord[]>(STORAGE_KEYS.CACHED_ATTENDANCE) || []).length,
      },
    };
  },

  async createManualBackup(): Promise<{
    message: string;
    backupFile: string;
    backupId?: string;
    firebaseStored?: boolean;
    projectId?: string;
    timestamp: string;
  }> {
    return callBackendJson('/api/database/backup', { method: 'POST' }, 'ไม่สามารถสร้างจุดสำรองฐานข้อมูลได้');
  },

  async verifyAndRepairDatabase(): Promise<{ status: string; repaired: boolean; message: string; counts: any }> {
    return callBackendJson('/api/database/verify', { method: 'POST' }, 'ไม่สามารถตรวจสอบฐานข้อมูลได้');
  },

  async getBackupSnapshots(): Promise<{
    backups: BackupSnapshotInfo[];
    retentionDays: number;
    scheduleTime: string;
  }> {
    return callBackendJson('/api/database/backups', undefined, 'ไม่สามารถโหลดรายการไฟล์สำรองได้');
  },

  async restoreFullDatabase(payload: { backupId?: string; snapshot?: any }): Promise<{
    message: string;
    counts: { users: number; departments: number; locations: number; attendance: number };
  }> {
    const data = await callBackendJson<{
      message: string;
      counts: { users: number; departments: number; locations: number; attendance: number };
    }>(
      '/api/database/restore',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      'ไม่สามารถกู้คืนฐานข้อมูลได้'
    );
    clearRuntimeEntityCache();
    notifyLocalMutation('attendance_updated');
    notifyLocalMutation('users_updated');
    return data;
  },

  async downloadBackupSnapshotFile(filename: string): Promise<void> {
    const res = await freshFetch(`/api/database/backups/${encodeURIComponent(filename)}/download`);
    if (!res.ok) {
      throw new Error('ไม่สามารถดาวน์โหลดไฟล์สำรองได้');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  getBackupDownloadUrl(): string {
    return apiUrl('/api/database/export');
  },

  // Real-Time Cross-Device Sync Check
  async checkSync(): Promise<{
    version: number;
    lastModified: string;
    counts: { users: number; locations: number; departments: number; attendance: number };
    serverTime: string;
    timestamp: number;
  } | null> {
    if (!isOnline()) return null;
    try {
      const res = await freshFetch('/api/sync-check');
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        return await res.json();
      }
    } catch {}
    return await getSyncMetaFromFirestore();
  },

  // Firebase Cloud Firestore Status & Full Sync
  async getFirebaseStatus(): Promise<{
    connected: boolean;
    quotaLimited?: boolean;
    projectId: string;
    databaseId: string;
    status: string;
    cloudProtected: boolean;
    counts: { users: number; locations: number; departments: number; attendance: number };
    lastSynced?: string;
    timestamp?: string;
  }> {
    try {
      const res = await freshFetch('/api/firebase-status');
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        return await res.json();
      }
    } catch (e) {
      console.warn('Failed to fetch firebase status', e);
    }
    return {
      connected: false,
      quotaLimited: isFirestoreQuotaLimited(),
      projectId: 'smart-time-ca6f9',
      databaseId: 'default',
      status: isFirestoreQuotaLimited() ? 'quota_limited' : 'offline',
      cloudProtected: true,
      counts: {
        users: 0,
        locations: 0,
        departments: 9,
        attendance: 0,
      },
    };
  },

  async syncFirebase(): Promise<{ success: boolean; quotaLimited?: boolean; message: string; counts: any }> {
    return callBackendJson('/api/firebase-sync', { method: 'POST' }, 'ไม่สามารถเชื่อมต่อซิงค์กับ Cloud Firestore ได้');
  },
};
