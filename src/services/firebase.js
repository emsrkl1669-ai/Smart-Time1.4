import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  getDocFromServer,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

export { firebaseConfig };

export const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();

function createFirestoreInstance() {
  const dbId = firebaseConfig.firestoreDatabaseId || undefined;
  try {
    return initializeFirestore(
      app,
      {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
        experimentalAutoDetectLongPolling: true,
      },
      dbId
    );
  } catch {
    try {
      return initializeFirestore(
        app,
        {
          localCache: persistentLocalCache(),
          experimentalAutoDetectLongPolling: true,
        },
        dbId
      );
    } catch {
      return dbId ? getFirestore(app, dbId) : getFirestore(app);
    }
  }
}

export const db = createFirestoreInstance();

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

export const STATUS_LABELS = Object.freeze({
  connecting: 'กำลังเชื่อมต่อฐานข้อมูล...',
  reading: 'กำลังอ่านข้อมูล...',
  cache: 'ใช้งานผ่าน Cache',
  api_fallback: 'ใช้งานผ่าน API สำรอง',
  retrying: 'กำลังเชื่อมต่อใหม่...',
  connected: 'เชื่อมต่อสำเร็จ',
  offline: 'โหมดออฟไลน์ (Offline Cache)',
  error: 'เกิดข้อผิดพลาดในการเชื่อมต่อ',
});

const CLIENT_QUOTA_COOLDOWN_MS = 15 * 60 * 1000;
const CLIENT_UNAVAILABLE_COOLDOWN_MS = 2 * 60 * 1000;

let clientQuotaExhaustedUntil = 0;
let clientUnavailableUntil = 0;

// Telemetry & Live Status Store
const telemetryState = {
  reads: 0,
  writes: 0,
  errors: 0,
  cacheHits: 0,
  apiFallbacks: 0,
  retries: 0,
  mode: 'firestore', // 'firestore' | 'cache' | 'api_fallback' | 'offline'
  connected: true,
  lastError: null,
  lastErrorCode: null,
  lastUpdatedAt: new Date().toISOString(),
};

const statusState = {
  state: 'connected',
  label: STATUS_LABELS.connected,
  source: 'firestore',
  detail: '',
  retryAttempt: 0,
  maxRetries: 3,
  updatedAt: new Date().toISOString(),
};

const telemetryListeners = new Set();
const statusListeners = new Set();

function notifyTelemetry() {
  telemetryState.lastUpdatedAt = new Date().toISOString();
  const snap = { ...telemetryState };
  for (const listener of telemetryListeners) {
    try {
      listener(snap);
    } catch {}
  }
}

function notifyStatus() {
  statusState.updatedAt = new Date().toISOString();
  const snap = { ...statusState };
  for (const listener of statusListeners) {
    try {
      listener(snap);
    } catch {}
  }
}

export function subscribeTelemetry(listener) {
  telemetryListeners.add(listener);
  listener({ ...telemetryState });
  return () => telemetryListeners.delete(listener);
}

export function getTelemetrySnapshot() {
  return { ...telemetryState };
}

export function subscribeStatusMonitor(listener) {
  statusListeners.add(listener);
  listener({ ...statusState });
  return () => statusListeners.delete(listener);
}

export function getStatusSnapshot() {
  return { ...statusState };
}

export function setStatusMonitor(nextState, detail = '', retryAttempt = 0) {
  const normalized = STATUS_LABELS[nextState] ? nextState : 'connected';
  statusState.state = normalized;
  statusState.label = STATUS_LABELS[normalized];
  statusState.detail = detail || '';
  statusState.retryAttempt = retryAttempt;
  if (normalized === 'cache') statusState.source = 'cache';
  else if (normalized === 'api_fallback') statusState.source = 'api_fallback';
  else if (normalized === 'offline') statusState.source = 'offline';
  else if (normalized === 'connected') {
    statusState.source = isFirestoreFailoverActive() ? 'api_fallback' : 'firestore';
  }
  notifyStatus();
}

export function recordFirestoreRead(count = 1) {
  const n = Math.max(1, Number(count) || 1);
  telemetryState.reads += n;
  telemetryState.mode = 'firestore';
  telemetryState.connected = true;
  notifyTelemetry();
}

export function recordFirestoreWrite(count = 1) {
  const n = Math.max(1, Number(count) || 1);
  telemetryState.writes += n;
  notifyTelemetry();
}

export function recordCacheHit() {
  telemetryState.cacheHits += 1;
  telemetryState.mode = 'cache';
  notifyTelemetry();
}

export function recordApiFallbackUse() {
  telemetryState.apiFallbacks += 1;
  telemetryState.mode = 'api_fallback';
  notifyTelemetry();
}

export function recordRetryAttempt() {
  telemetryState.retries += 1;
  notifyTelemetry();
}

export function recordFirestoreError(err, path = null) {
  const code = classifyFirebaseErrorCode(err);
  const thaiMsg = translateFirebaseError(err);
  telemetryState.errors += 1;
  telemetryState.lastErrorCode = code;
  telemetryState.lastError = path ? `${thaiMsg} (${path})` : thaiMsg;
  if (code === 'unavailable' || code === 'network-request-failed' || code === 'resource-exhausted') {
    telemetryState.connected = false;
  }
  notifyTelemetry();
}

export function resetTelemetryCounters() {
  telemetryState.reads = 0;
  telemetryState.writes = 0;
  telemetryState.errors = 0;
  telemetryState.cacheHits = 0;
  telemetryState.apiFallbacks = 0;
  telemetryState.retries = 0;
  telemetryState.lastError = null;
  telemetryState.lastErrorCode = null;
  notifyTelemetry();
}

export function classifyFirebaseErrorCode(err) {
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || err || '').toLowerCase();

  if (
    code.includes('resource-exhausted') ||
    msg.includes('quota limit exceeded') ||
    msg.includes('quota exceeded') ||
    msg.includes('resource_exhausted') ||
    msg.includes('resource-exhausted') ||
    msg.includes('free daily read units')
  ) {
    return 'resource-exhausted';
  }
  if (
    code.includes('permission-denied') ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('permission_denied') ||
    msg.includes('permission-denied')
  ) {
    return 'permission-denied';
  }
  if (
    code.includes('unauthenticated') ||
    msg.includes('unauthenticated') ||
    msg.includes('auth token')
  ) {
    return 'unauthenticated';
  }
  if (
    code.includes('not-found') ||
    msg.includes('not-found') ||
    msg.includes('not_found') ||
    msg.includes('no document to update')
  ) {
    return 'not-found';
  }
  if (
    code.includes('network-request-failed') ||
    msg.includes('network-request-failed') ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('offline')
  ) {
    return 'network-request-failed';
  }
  if (
    code.includes('unavailable') ||
    msg.includes('unavailable') ||
    msg.includes('timeout') ||
    msg.includes('deadline-exceeded')
  ) {
    return 'unavailable';
  }
  return code || 'unknown';
}

export function translateFirebaseError(err) {
  const code = classifyFirebaseErrorCode(err);
  switch (code) {
    case 'resource-exhausted':
      return 'โควตาการใช้งานฐานข้อมูล Cloud Firestore เต็มชั่วคราว ระบบได้สลับไปใช้งานผ่าน Cache และ API สำรองโดยอัตโนมัติ';
    case 'permission-denied':
      return 'ไม่มีสิทธิ์เข้าถึงหรือแก้ไขข้อมูลในส่วนนี้ (Permission Denied)';
    case 'unavailable':
      return 'ไม่สามารถเชื่อมต่อฐานข้อมูล Cloud ได้ชั่วคราว ระบบกำลังเชื่อมต่อใหม่หรือสลับใช้ API สำรอง';
    case 'network-request-failed':
      return 'การเชื่อมต่อเครือข่ายขัดข้อง กรุณาตรวจสอบสัญญาณอินเทอร์เน็ต (ระบบรองรับการทำงานออฟไลน์)';
    case 'not-found':
      return 'ไม่พบข้อมูลที่ต้องการในฐานข้อมูล';
    case 'unauthenticated':
      return 'ยังไม่ได้ยืนยันตัวตนหรือเซสชั่นหมดอายุ กรุณาเข้าสู่ระบบใหม่อีกครั้ง';
    default:
      return err instanceof Error && err.message
        ? err.message
        : 'เกิดข้อผิดพลาดในการเชื่อมต่อฐานข้อมูล กรุณาลองใหม่อีกครั้ง';
  }
}

export function isQuotaExceededError(err) {
  return classifyFirebaseErrorCode(err) === 'resource-exhausted';
}

export function isRetryableFirestoreError(err) {
  const code = classifyFirebaseErrorCode(err);
  return code === 'unavailable' || code === 'network-request-failed';
}

export function markClientQuotaLimited() {
  const wasLimited = Date.now() < clientQuotaExhaustedUntil;
  clientQuotaExhaustedUntil = Date.now() + CLIENT_QUOTA_COOLDOWN_MS;
  telemetryState.mode = 'api_fallback';
  telemetryState.connected = false;
  notifyTelemetry();
  setStatusMonitor('api_fallback', 'Firestore เกินโควตาชั่วคราว');
  if (!wasLimited) {
    console.warn('Firestore daily quota reached; switching to Cache + API fallback cleanly.');
  }
}

export function markFirestoreUnavailable(reason = '') {
  clientUnavailableUntil = Date.now() + CLIENT_UNAVAILABLE_COOLDOWN_MS;
  telemetryState.mode = 'api_fallback';
  telemetryState.connected = false;
  notifyTelemetry();
  setStatusMonitor('api_fallback', reason);
}

export function clearFirestoreCooldown() {
  clientQuotaExhaustedUntil = 0;
  clientUnavailableUntil = 0;
  telemetryState.connected = true;
  telemetryState.mode = 'firestore';
  notifyTelemetry();
  setStatusMonitor('connected');
}

export function isFirestoreQuotaLimited() {
  return Date.now() < clientQuotaExhaustedUntil;
}

export function isFirestoreFailoverActive() {
  return Date.now() < clientQuotaExhaustedUntil || Date.now() < clientUnavailableUntil;
}

export function handleFirestoreError(error, operationType, path = null) {
  const code = classifyFirebaseErrorCode(error);
  if (code === 'resource-exhausted') {
    markClientQuotaLimited();
  } else if (code === 'unavailable' || code === 'network-request-failed') {
    markFirestoreUnavailable(translateFirebaseError(error));
  }
  recordFirestoreError(error, path);

  const rawMessage = error instanceof Error ? error.message : String(error);
  const errInfo = {
    error: rawMessage,
    code,
    thaiMessage: translateFirebaseError(error),
    operationType,
    path,
    authInfo: {
      userId: 'app-client',
    },
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  const wrapped = new Error(JSON.stringify(errInfo));
  wrapped.code = code;
  wrapped.thaiMessage = errInfo.thaiMessage;
  throw wrapped;
}

export async function testFirestoreConnection({ forceProbe = false } = {}) {
  if (!forceProbe && isFirestoreQuotaLimited()) {
    setStatusMonitor('api_fallback', 'ใช้งานผ่าน API สำรอง');
    return {
      success: false,
      code: 'resource-exhausted',
      error: translateFirebaseError({ code: 'resource-exhausted' }),
    };
  }

  setStatusMonitor('connecting');
  try {
    await getDocFromServer(doc(db, '_health', 'status'));
    recordFirestoreRead(1);
    clearFirestoreCooldown();
    return { success: true };
  } catch (error) {
    const code = classifyFirebaseErrorCode(error);
    if (code === 'resource-exhausted') {
      markClientQuotaLimited();
    } else if (code === 'permission-denied') {
      markFirestoreUnavailable('Firestore Security Rules protected');
    } else {
      markFirestoreUnavailable(translateFirebaseError(error));
    }
    recordFirestoreError(error, '_health/status');
    return {
      success: false,
      code,
      error: translateFirebaseError(error),
    };
  }
}
