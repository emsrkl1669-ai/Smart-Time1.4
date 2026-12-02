import { cacheService } from './cacheService';
import {
  isFirestoreFailoverActive,
  isFirestoreQuotaLimited,
  markClientQuotaLimited,
  markFirestoreUnavailable,
  clearFirestoreCooldown,
  recordApiFallbackUse,
  recordCacheHit,
  recordRetryAttempt,
  setStatusMonitor,
  testFirestoreConnection,
  translateFirebaseError,
  classifyFirebaseErrorCode,
} from './firebase';

export const API_URL = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

export function apiUrl(path) {
  if (/^https?:\/\//i.test(path)) return path;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${API_URL}${normalized}`;
}

export const AUTH_STORAGE_KEYS = {
  TOKEN: 'token',
  REFRESH_TOKEN: 'refreshToken',
  REMEMBER_ME: 'smart_attendance_remember_me',
  REMEMBERED_LOGIN: 'smart_attendance_remembered_login',
};

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 2000;
const FIRESTORE_RECOVERY_PROBE_INTERVAL_MS = 60 * 1000;

let memoryToken = null;
let memoryRefreshToken = null;
let memoryRememberMe = true;
let sessionExpiredHandler = null;
let refreshInFlight = null;
let lastFirestoreProbeMs = 0;

function purgeLegacyBrowserTokenStorage() {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(AUTH_STORAGE_KEYS.TOKEN);
    localStorage.removeItem(AUTH_STORAGE_KEYS.REFRESH_TOKEN);
  } catch {}
}

purgeLegacyBrowserTokenStorage();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isOnline() {
  return typeof navigator !== 'undefined' ? navigator.onLine : true;
}

export function setOnSessionExpired(handler) {
  sessionExpiredHandler = handler;
}

export function triggerSessionExpired(msg = 'เซสชั่นหมดอายุ กรุณาเข้าสู่ระบบใหม่') {
  clearAuthTokens();
  sessionExpiredHandler?.(msg);
}

export function getRememberMePreference() {
  if (typeof localStorage === 'undefined') return memoryRememberMe;
  try {
    const val = localStorage.getItem(AUTH_STORAGE_KEYS.REMEMBER_ME);
    if (val === 'false') return false;
    if (val === 'true') return true;
  } catch {}
  return memoryRememberMe;
}

export function getAuthToken() {
  return memoryToken;
}

export function getRefreshToken() {
  return memoryRefreshToken;
}

export function setAuthTokens(token, refreshToken = null, rememberMe = true) {
  memoryToken = token || null;
  memoryRefreshToken = refreshToken || null;
  memoryRememberMe = rememberMe;

  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(AUTH_STORAGE_KEYS.REMEMBER_ME, rememberMe ? 'true' : 'false');
    localStorage.removeItem(AUTH_STORAGE_KEYS.TOKEN);
    localStorage.removeItem(AUTH_STORAGE_KEYS.REFRESH_TOKEN);
  } catch {}
}

export function clearAuthTokens() {
  memoryToken = null;
  memoryRefreshToken = null;
  purgeLegacyBrowserTokenStorage();
}

export function getRememberedUsername() {
  try {
    return localStorage.getItem(AUTH_STORAGE_KEYS.REMEMBERED_LOGIN) || '';
  } catch {
    return '';
  }
}

export function setRememberedUsername(username) {
  try {
    if (username) localStorage.setItem(AUTH_STORAGE_KEYS.REMEMBERED_LOGIN, String(username).trim());
    else localStorage.removeItem(AUTH_STORAGE_KEYS.REMEMBERED_LOGIN);
  } catch {}
}

export class BackendValidationError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function isPublicOrAuthExchangeUrl(urlStr) {
  return (
    urlStr.includes('/api/login') ||
    urlStr.includes('/api/auth/login') ||
    urlStr.includes('/api/refresh') ||
    urlStr.includes('/api/auth/refresh') ||
    urlStr.includes('/api/auth/status') ||
    urlStr.includes('/api/auth/admin-accounts') ||
    urlStr.includes('/api/health')
  );
}

async function performFetchWithTimeout(fullUrl, init, timeoutMs = 15000, tokenOverride = undefined) {
  const separator = fullUrl.includes('?') ? '&' : '?';
  const freshUrl = `${fullUrl}${separator}_t=${Date.now()}`;
  const headers = new Headers(init?.headers);
  headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  headers.set('Pragma', 'no-cache');
  headers.set('Expires', '0');
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'SmartTimePro');
  }

  const activeToken = tokenOverride !== undefined ? tokenOverride : getAuthToken();
  if (activeToken && !headers.has('Authorization') && !isPublicOrAuthExchangeUrl(fullUrl)) {
    headers.set('Authorization', `Bearer ${activeToken}`);
  }

  const controller = !init?.signal && typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  return fetch(freshUrl, {
    ...init,
    credentials: 'include',
    cache: 'no-store',
    headers,
    signal: init?.signal || controller?.signal,
  }).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export async function refreshAccessTokenSingleFlight() {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const refreshToken = getRefreshToken();
    const remember = getRememberMePreference();

    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 12000) : null;
      const bodyPayload = {
        rememberMe: remember,
        ...(refreshToken ? { refreshToken } : {}),
      };
      const res = await fetch(apiUrl('/api/auth/refresh'), {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache',
          'X-Requested-With': 'SmartTimePro',
        },
        body: JSON.stringify(bodyPayload),
        signal: controller?.signal,
      }).finally(() => {
        if (timer) clearTimeout(timer);
      });

      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = await res.json();
        if (data?.token && data?.user) {
          setAuthTokens(data.token, data.refreshToken || null, remember);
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

export async function freshFetch(url, init, timeoutMs = 15000) {
  const fullUrl = apiUrl(url);
  const res = await performFetchWithTimeout(fullUrl, init, timeoutMs);

  const isAuthEndpoint =
    fullUrl.includes('/api/login') ||
    fullUrl.includes('/api/auth/login') ||
    fullUrl.includes('/api/refresh') ||
    fullUrl.includes('/api/auth/refresh') ||
    fullUrl.includes('/api/logout') ||
    fullUrl.includes('/api/auth/logout');

  if (res.status === 401 && !isAuthEndpoint) {
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const bodyClone = await res
        .clone()
        .json()
        .catch(() => ({}));

      if (getRefreshToken() || getRememberMePreference()) {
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
        triggerSessionExpired('เซสชั่นหมดอายุ กรุณาเข้าสู่ระบบใหม่');
      }
    }
  }

  return res;
}

/**
 * Calls Backend API with automatic 3x Retry (2,000ms delay) on transient network/5xx errors.
 */
export async function callBackendJson(url, init, defaultErrorMsg = 'ดำเนินการไม่สำเร็จ', options = {}) {
  const retries = Number.isFinite(options.retries) ? options.retries : MAX_RETRIES;
  const retryDelayMs = Number.isFinite(options.retryDelayMs) ? options.retryDelayMs : RETRY_DELAY_MS;

  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await freshFetch(url, init, options.timeoutMs || 15000);
      const contentType = res.headers.get('content-type') || '';
      const isJson = contentType.includes('application/json');

      if (res.ok && isJson) {
        return await res.json();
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

      // Static hosting fallback (e.g., Vercel static SPA without separate API server)
      if (!isJson && (res.status === 200 || res.status === 404 || res.status === 405)) {
        throw new BackendValidationError('Static hosting fallback', 404, 'STATIC_HOSTING');
      }

      lastErr = new Error(`HTTP ${res.status}`);
      if (attempt < retries && (res.status === 502 || res.status === 503 || res.status === 504)) {
        recordRetryAttempt();
        setStatusMonitor('retrying', `เชื่อมต่อ API ซ้ำ (${attempt}/${retries})`, attempt);
        await sleep(retryDelayMs);
        continue;
      }
      throw lastErr;
    } catch (err) {
      if (err instanceof BackendValidationError) {
        throw err;
      }
      lastErr = err;
      if (attempt < retries && isOnline()) {
        recordRetryAttempt();
        setStatusMonitor('retrying', `เชื่อมต่อ API ซ้ำ (${attempt}/${retries})`, attempt);
        await sleep(retryDelayMs);
        continue;
      }
      throw lastErr;
    }
  }
  throw lastErr || new Error(defaultErrorMsg);
}

/**
 * Automatic recovery probe: checks if Firestore has come back online after failover.
 */
async function maybeProbeFirestoreRecovery() {
  if (!isFirestoreFailoverActive()) return true;
  if (isFirestoreQuotaLimited()) return false;
  const now = Date.now();
  if (now - lastFirestoreProbeMs < FIRESTORE_RECOVERY_PROBE_INTERVAL_MS) {
    return false;
  }
  lastFirestoreProbeMs = now;
  const probe = await testFirestoreConnection({ forceProbe: true });
  return probe.success;
}

/**
 * Unified Read Orchestrator (Cache 5m -> API Server / Firestore with auto failover & auto switch-back)
 */
export async function executeWithFailover(cacheKey, apiFn, firestoreFn, options = {}) {
  const { forceRefresh = false, preferFirestore = false, ttlMs } = options;

  // 1. Check 5-min TTL Cache first
  if (!forceRefresh) {
    const cached = cacheService.get(cacheKey);
    if (cached !== undefined) {
      recordCacheHit();
      setStatusMonitor('cache', 'ดึงจาก Cache (5 นาที)');
      return cached;
    }
  }

  if (!isOnline()) {
    setStatusMonitor('offline', 'ไม่มีสัญญาณอินเทอร์เน็ต');
    const stale = cacheService.get(cacheKey);
    if (stale !== undefined) return stale;
  }

  // Probe Firestore recovery periodically when in failover mode
  await maybeProbeFirestoreRecovery();

  const tryFirestore = async () => {
    if (!firestoreFn) return null;
    if (isFirestoreFailoverActive()) return null;
    setStatusMonitor('reading', 'Cloud Firestore');
    const data = await firestoreFn();
    if (data !== null && data !== undefined) {
      cacheService.set(cacheKey, data, ttlMs);
      clearFirestoreCooldown();
      return data;
    }
    return null;
  };

  const tryApi = async () => {
    if (!apiFn) return null;
    setStatusMonitor('reading', 'API Server');
    const data = await apiFn();
    if (data !== null && data !== undefined) {
      cacheService.set(cacheKey, data, ttlMs);
      recordApiFallbackUse();
      setStatusMonitor(
        isFirestoreFailoverActive() ? 'api_fallback' : 'connected',
        isFirestoreFailoverActive() ? 'ใช้งานผ่าน API สำรอง' : 'เชื่อมต่อ API สำเร็จ'
      );
      return data;
    }
    return null;
  };

  if (preferFirestore && !isFirestoreFailoverActive()) {
    try {
      const fsData = await tryFirestore();
      if (fsData !== null) return fsData;
    } catch (err) {
      const code = classifyFirebaseErrorCode(err);
      if (code === 'resource-exhausted') markClientQuotaLimited();
      else markFirestoreUnavailable(translateFirebaseError(err));
    }
    return tryApi();
  }

  // Primary API Server (guarantees bcrypt, RBAC, and atomic central DB) with seamless Firestore fallback
  try {
    const apiData = await tryApi();
    if (apiData !== null) return apiData;
  } catch (err) {
    if (err instanceof BackendValidationError && err.status === 401) {
      throw err;
    }
  }

  try {
    const fsData = await tryFirestore();
    if (fsData !== null) return fsData;
  } catch (err) {
    const code = classifyFirebaseErrorCode(err);
    if (code === 'resource-exhausted') markClientQuotaLimited();
    else markFirestoreUnavailable(translateFirebaseError(err));
  }

  return null;
}

export const apiService = {
  API_URL,
  apiUrl,
  isOnline,
  freshFetch,
  callBackendJson,
  executeWithFailover,
  getAuthToken,
  getRefreshToken,
  setAuthTokens,
  clearAuthTokens,
  getRememberMePreference,
  getRememberedUsername,
  setRememberedUsername,
  setOnSessionExpired,
  triggerSessionExpired,
  refreshAccessTokenSingleFlight,
  BackendValidationError,
};

export default apiService;
