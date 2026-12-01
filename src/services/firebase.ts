import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getFirestore,
  initializeFirestore,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  deleteDoc,
  collection,
  query,
  where,
  limit,
  onSnapshot,
  Firestore,
} from 'firebase/firestore';
import bcrypt from 'bcryptjs';
import firebaseConfig from '../../firebase-applet-config.json';
import { getThaiDateTime } from '../utils/thaiTime';
import {
  User,
  Department,
  WorkLocation,
  AttendanceRecord,
  SystemSettings,
  AuthResponse,
  STANDARD_DEPARTMENTS,
  ROLE_PERMISSIONS,
  normalizeRole,
  inferRoleFromPosition,
  isSuperAdminRole,
} from '../types';

// Initialize Firebase App
export const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();

// Initialize Firestore with auto long-polling detection for universal iOS, Android, and In-App Browser support
function createFirestoreInstance(): Firestore {
  const dbId = firebaseConfig.firestoreDatabaseId || undefined;
  try {
    return initializeFirestore(
      app,
      { experimentalAutoDetectLongPolling: true },
      dbId
    );
  } catch {
    return dbId ? getFirestore(app, dbId) : getFirestore(app);
  }
}

export const db: Firestore = createFirestoreInstance();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string;
    email?: string;
  };
}

let clientQuotaExhaustedUntil = 0;
const CLIENT_QUOTA_COOLDOWN_MS = 15 * 60 * 1000;

export function isQuotaExceededError(err: unknown): boolean {
  const msg = String((err as any)?.message || err || '').toLowerCase();
  const code = String((err as any)?.code || '').toLowerCase();
  return (
    code === 'resource-exhausted' ||
    msg.includes('quota limit exceeded') ||
    msg.includes('quota exceeded') ||
    msg.includes('resource_exhausted') ||
    msg.includes('resource-exhausted') ||
    msg.includes('free daily read units')
  );
}

export function markClientQuotaLimited(): void {
  const wasLimited = Date.now() < clientQuotaExhaustedUntil;
  clientQuotaExhaustedUntil = Date.now() + CLIENT_QUOTA_COOLDOWN_MS;
  if (!wasLimited) {
    console.warn('Firestore free daily read quota reached; using local central database fallback for 15m.');
  }
}

export function isFirestoreQuotaLimited(): boolean {
  return Date.now() < clientQuotaExhaustedUntil;
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  if (isQuotaExceededError(error)) {
    markClientQuotaLimited();
  }

  const message = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: message,
    operationType,
    path,
    authInfo: {
      userId: 'cloud-client',
    },
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(message || `Firestore ${operationType} failed on ${path || 'unknown'}`);
}

function withTimeout<T>(promise: Promise<T>, ms: number = 9000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Firestore request timeout')), ms)),
  ]);
}

function sanitizeForFirestore<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) {
    return obj.map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  if (typeof obj === 'object') {
    const clean: Record<string, any> = {};
    for (const [key, val] of Object.entries(obj as Record<string, any>)) {
      if (val !== undefined) {
        clean[key] = sanitizeForFirestore(val);
      }
    }
    return clean as T;
  }
  return obj;
}

function calculateDistanceMetersLocal(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371e3;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = ((lat2 - lat1) * Math.PI) / 180;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dp / 2) * Math.sin(dp / 2) +
    Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

function buildBangkokTimestamp(dateStr: string, timeStr: string, fallbackIso?: string): string {
  try {
    const cleanDate = String(dateStr || '').trim();
    const cleanTime = String(timeStr || '').trim();
    const normalizedTime = cleanTime.length === 5 ? `${cleanTime}:00` : cleanTime;
    const candidate = new Date(`${cleanDate}T${normalizedTime}+07:00`);
    if (!Number.isNaN(candidate.getTime())) {
      return candidate.toISOString();
    }
  } catch {
    // ignore
  }
  return fallbackIso || new Date().toISOString();
}

export async function bumpFirestoreSyncMeta(): Promise<void> {
  if (isFirestoreQuotaLimited()) return;
  try {
    await withTimeout(
      setDoc(doc(db, '_meta', 'sync'), {
        version: Date.now(),
        lastModified: new Date().toISOString(),
        source: 'client-firestore',
      }),
      5000
    );
  } catch (e) {
    if (isQuotaExceededError(e)) {
      markClientQuotaLimited();
      return;
    }
    console.warn('Could not bump Firestore sync meta:', e);
  }
}

/**
 * Validate Connection to Firestore (Per skill requirement: call getDocFromServer)
 */
export async function testFirestoreConnection(): Promise<{ success: boolean; error?: string }> {
  if (isFirestoreQuotaLimited()) {
    return {
      success: false,
      error: 'Firestore free daily quota cooldown active (using local central database)',
    };
  }
  try {
    await getDocFromServer(doc(db, '_health', 'status'));
    return { success: true };
  } catch (error: any) {
    if (isQuotaExceededError(error)) {
      markClientQuotaLimited();
      return {
        success: false,
        error: 'Firestore free daily read quota exceeded (using local central database)',
      };
    }
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('Firestore offline or connection issue. Please check network/config.');
    }
    return {
      success: false,
      error: error?.message || 'Connection test failed',
    };
  }
}

function parseFirestoreRestValue(val: any): any {
  if (!val || typeof val !== 'object') return val;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    return Array.isArray(val.arrayValue?.values)
      ? val.arrayValue.values.map(parseFirestoreRestValue)
      : [];
  }
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = parseFirestoreRestValue(v);
    }
    return out;
  }
  return val;
}

function parseFirestoreRestDoc(docObj: any): Record<string, any> | null {
  if (!docObj?.fields) return null;
  const parsed: Record<string, any> = {};
  for (const [k, v] of Object.entries(docObj.fields)) {
    parsed[k] = parseFirestoreRestValue(v);
  }
  return parsed;
}

async function fetchDocViaRest<T>(collectionName: string, docId: string): Promise<T | null> {
  try {
    const dbId = encodeURIComponent(firebaseConfig.firestoreDatabaseId || '(default)');
    const projectId = encodeURIComponent(firebaseConfig.projectId);
    const key = encodeURIComponent(firebaseConfig.apiKey || '');
    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${dbId}/documents/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}?key=${key}`;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 9000) : null;
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal: controller?.signal,
    }).finally(() => {
      if (timer) clearTimeout(timer);
    });
    if (!res.ok) {
      if (res.status === 429) {
        markClientQuotaLimited();
        throw createAuthError('Firestore free daily quota limit exceeded', 'QUOTA_EXCEEDED');
      }
      return null;
    }
    const json = await res.json();
    const parsed = parseFirestoreRestDoc(json);
    return parsed ? (parsed as T) : null;
  } catch (err: any) {
    if (err?.code === 'QUOTA_EXCEEDED' || isQuotaExceededError(err)) {
      markClientQuotaLimited();
      throw createAuthError('Firestore free daily quota limit exceeded', 'QUOTA_EXCEEDED');
    }
    return null;
  }
}

async function fetchCollectionViaRest<T>(collectionName: string): Promise<T[] | null> {
  try {
    const dbId = encodeURIComponent(firebaseConfig.firestoreDatabaseId || '(default)');
    const projectId = encodeURIComponent(firebaseConfig.projectId);
    const key = encodeURIComponent(firebaseConfig.apiKey || '');
    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${dbId}/documents/${encodeURIComponent(collectionName)}?pageSize=300&key=${key}`;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 9000) : null;
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal: controller?.signal,
    }).finally(() => {
      if (timer) clearTimeout(timer);
    });
    if (!res.ok) {
      if (res.status === 429) {
        markClientQuotaLimited();
        throw createAuthError('Firestore free daily quota limit exceeded', 'QUOTA_EXCEEDED');
      }
      return null;
    }
    const json = await res.json();
    const docs = Array.isArray(json?.documents) ? json.documents : [];
    const results: T[] = [];
    for (const d of docs) {
      const parsed = parseFirestoreRestDoc(d);
      if (parsed) results.push(parsed as T);
    }
    return results;
  } catch (err: any) {
    if (err?.code === 'QUOTA_EXCEEDED' || isQuotaExceededError(err)) {
      markClientQuotaLimited();
      throw createAuthError('Firestore free daily quota limit exceeded', 'QUOTA_EXCEEDED');
    }
    return null;
  }
}

function normalizeIdentifierText(input: string): string {
  const raw = String(input || '');
  const stripped = raw.replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '').trim().replace(/^@+/, '');
  try {
    return stripped.normalize('NFC');
  } catch {
    return stripped;
  }
}

function normalizePasswordText(input: string): string {
  const raw = String(input || '');
  const stripped = raw.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\u00A0/g, ' ').trim();
  try {
    return stripped.normalize('NFC');
  } catch {
    return stripped;
  }
}

function isBcryptHash(value: unknown): value is string {
  return typeof value === 'string' && /^\$2[aby]\$\d{2}\$.{53}$/.test(value);
}

function stripSensitiveUserFields(user: User): User {
  const { password: _pw, passwordHash: _pwh, refresh_token: _rt, ...rest } = user;
  const role = normalizeRole(rest.role, rest.position);
  const isActive = rest.is_active !== undefined ? Boolean(rest.is_active) : rest.status !== 'inactive';
  return {
    ...rest,
    role,
    permissions: ROLE_PERMISSIONS[role],
    status: isActive ? 'active' : 'inactive',
    is_active: isActive,
    account_locked: Boolean(rest.account_locked),
    login_attempt: Number.isFinite(Number(rest.login_attempt)) ? Number(rest.login_attempt) : 0,
    password_changed: rest.password_changed !== undefined ? Boolean(rest.password_changed) : true,
  };
}

function createAuthError(message: string, code: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

const THAI_HONORIFIC_REGEX =
  /^(?:ว่าที่\s*ร\.ต\.|ว่าที่ร้อยตรี|ด\.ต\.|ร\.ต\.ต\.|ร\.ต\.ท\.|ร\.ต\.อ\.|พ\.ต\.ต\.|นายแพทย์|แพทย์หญิง|นางสาว|น\.ส\.|นาง|นาย|ด\.ช\.|ด\.ญ\.)\s*/u;

function stripThaiHonorific(name: string): string {
  return String(name || '')
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, ' ')
    .trim()
    .replace(THAI_HONORIFIC_REGEX, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractFirstName(fullName: string): string {
  const withoutParens = stripThaiHonorific(fullName).replace(/\([^)]*\)/g, '').trim();
  return (withoutParens.split(/\s+/)[0] || stripThaiHonorific(fullName) || 'user').trim();
}

const THAI_TRANSLIT_MAP: Record<string, string> = {
  'ก': 'k', 'ข': 'kh', 'ฃ': 'kh', 'ค': 'kh', 'ฅ': 'kh', 'ฆ': 'kh', 'ง': 'ng',
  'จ': 'j', 'ฉ': 'ch', 'ช': 'ch', 'ซ': 's', 'ฌ': 'ch', 'ญ': 'y', 'ฎ': 'd',
  'ฏ': 't', 'ฐ': 'th', 'ฑ': 'th', 'ฒ': 'th', 'ณ': 'n', 'ด': 'd', 'ต': 't',
  'ถ': 'th', 'ท': 'th', 'ธ': 'th', 'น': 'n', 'บ': 'b', 'ป': 'p', 'ผ': 'ph',
  'ฝ': 'f', 'พ': 'ph', 'ฟ': 'f', 'ภ': 'ph', 'ม': 'm', 'ย': 'y', 'ร': 'r',
  'ล': 'l', 'ว': 'w', 'ศ': 's', 'ษ': 's', 'ส': 's', 'ห': 'h', 'ฬ': 'l',
  'อ': 'o', 'ฮ': 'h',
  'ะ': 'a', 'า': 'a', 'ิ': 'i', 'ี': 'i', 'ึ': 'ue', 'ื': 'ue', 'ุ': 'u', 'ู': 'u',
  'เ': 'e', 'แ': 'ae', 'โ': 'o', 'ไ': 'ai', 'ใ': 'ai', 'ำ': 'am', 'ั': 'a', '็': '',
  '่': '', '้': '', '๊': '', '๋': '', '์': '', 'ๆ': '', 'ฯ': '',
};

function generateAsciiUsername(
  fullName: string,
  position: string | undefined,
  employeeCode: string | undefined,
  takenUsernames?: Set<string>
): string {
  const cleanName = stripThaiHonorific(fullName);
  const baseParts = cleanName
    .split(/\s+/)
    .map((part) =>
      Array.from(part.replace(/\([^)]*\)/g, ''))
        .map((ch) => (/[a-zA-Z0-9]/.test(ch) ? ch.toLowerCase() : THAI_TRANSLIT_MAP[ch] ?? ''))
        .join('')
    )
    .filter(Boolean);

  const callsignDigits = (String(position || '').match(/\d+/) || String(employeeCode || '').match(/\d+/) || [])[0] || '';
  const rawSlug = (baseParts[0] || 'user').replace(/[^a-z0-9]/g, '').slice(0, 12) || 'user';
  const suffix = callsignDigits ? `.${callsignDigits}` : '';
  let candidate = `${rawSlug}${suffix}`.replace(/^\.+|\.+$/g, '') || 'user';

  if (takenUsernames) {
    let counter = 1;
    while (takenUsernames.has(candidate.toLowerCase())) {
      candidate = `${rawSlug}${suffix}_${counter}`;
      counter++;
    }
    takenUsernames.add(candidate.toLowerCase());
  }
  return candidate.toLowerCase();
}

function matchesUserIdentifier(u: User, cleanIdentifier: string): boolean {
  const lowerIdentifier = cleanIdentifier.toLowerCase();
  const compactIdentifier = cleanIdentifier.replace(/\s+/g, '').toLowerCase();
  const compactNoParensIdentifier = cleanIdentifier.replace(/\([^)]*\)/g, '').replace(/\s+/g, '').toLowerCase();
  const digitsIdentifier = cleanIdentifier.replace(/\D/g, '');

  const uId = normalizeIdentifierText(u.id || '').toLowerCase();
  const uName = normalizeIdentifierText(u.username || '').toLowerCase();
  const empCode = normalizeIdentifierText(u.employeeCode || '').toLowerCase();
  const rawFull = normalizeIdentifierText(u.fullName || '');
  const fullCompact = rawFull.replace(/\s+/g, '').toLowerCase();
  const fullCompactNoParens = rawFull.replace(/\([^)]*\)/g, '').replace(/\s+/g, '').toLowerCase();
  const strippedFull = stripThaiHonorific(rawFull);
  const strippedCompact = strippedFull.replace(/\s+/g, '').toLowerCase();
  const strippedNoParens = strippedFull.replace(/\([^)]*\)/g, '').replace(/\s+/g, '').toLowerCase();
  const firstNameLower = extractFirstName(rawFull).toLowerCase();
  const phoneDigits = String(u.phoneNumber || '').replace(/\D/g, '');
  const legacyAliasMatch =
    (uId === 'usr_admin' && (lowerIdentifier === 'kritpipat' || lowerIdentifier === 'admin')) ||
    (uId === 'usr_001_sataporn' && lowerIdentifier === 'sataporn') ||
    (uId === 'usr_003_aleena' && lowerIdentifier === 'aleena');

  return (
    legacyAliasMatch ||
    (uId !== '' && uId === lowerIdentifier) ||
    uName === lowerIdentifier ||
    (firstNameLower !== '' && firstNameLower === compactNoParensIdentifier) ||
    (empCode !== '' && empCode === lowerIdentifier) ||
    (compactIdentifier !== '' && (fullCompact === compactIdentifier || strippedCompact === compactIdentifier)) ||
    (compactNoParensIdentifier !== '' &&
      (fullCompactNoParens === compactNoParensIdentifier || strippedNoParens === compactNoParensIdentifier)) ||
    (digitsIdentifier.length >= 6 && phoneDigits !== '' && phoneDigits === digitsIdentifier)
  );
}

function getCandidateUserDocIds(cleanIdentifier: string): string[] {
  const lower = cleanIdentifier.toLowerCase();
  const compactNoParens = cleanIdentifier.replace(/\([^)]*\)/g, '').replace(/\s+/g, '').toLowerCase();
  const digits = cleanIdentifier.replace(/\D/g, '');
  const candidates: string[] = [];

  if (lower.startsWith('usr_')) {
    candidates.push(cleanIdentifier);
  }
  if (
    lower === 'กริชพิพัฒน์' ||
    lower === 'kritpipat' ||
    lower === 'adm-001' ||
    lower === '03' ||
    digits === '0947810499' ||
    compactNoParens.includes('กริชพิพัฒน์')
  ) {
    candidates.push('usr_admin');
  }
  if (
    lower === 'ศาตพร' ||
    lower === 'sataporn' ||
    lower === '01' ||
    digits === '0822242932' ||
    compactNoParens.includes('ศาตพร')
  ) {
    candidates.push('usr_001_sataporn');
  }
  if (
    lower === 'อลีนา' ||
    lower === 'aleena' ||
    lower === '05' ||
    digits === '0917126204' ||
    compactNoParens.includes('อลีนา')
  ) {
    candidates.push('usr_003_aleena');
  }
  return Array.from(new Set(candidates));
}

/**
 * Authenticate directly against Cloud Firestore `users` collection.
 * Uses targeted single-doc SDK + REST lookups first to minimize read quota usage and guarantee Admin access.
 */
export async function authenticateWithFirestore(
  identifier: string,
  password: string
): Promise<AuthResponse> {
  const cleanIdentifier = normalizeIdentifierText(identifier);
  const lowerIdentifier = cleanIdentifier.toLowerCase();
  const cleanPassword = normalizePasswordText(password);

  let matched: User | undefined;
  let hitQuota = isFirestoreQuotaLimited();
  let hadAnyDataSource = false;

  // Step 1: Targeted single-doc lookup for known admin/direct IDs (1 read instead of scanning entire collection)
  const candidateDocIds = getCandidateUserDocIds(cleanIdentifier);
  for (const cid of candidateDocIds) {
    if (!hitQuota) {
      try {
        const snap = await withTimeout(getDoc(doc(db, 'users', cid)), 7000);
        hadAnyDataSource = true;
        if (snap.exists()) {
          const candidate = snap.data() as User;
          if (matchesUserIdentifier(candidate, cleanIdentifier)) {
            matched = candidate;
            break;
          }
        }
      } catch (err) {
        if (isQuotaExceededError(err)) {
          markClientQuotaLimited();
          hitQuota = true;
        }
      }
    }

    if (!matched) {
      const restDoc = await fetchDocViaRest<User>('users', cid);
      if (restDoc) {
        hadAnyDataSource = true;
        if (matchesUserIdentifier(restDoc, cleanIdentifier)) {
          matched = restDoc;
          break;
        }
      }
    }
  }

  // Step 2: Targeted indexed query on username / employeeCode (1-2 reads)
  if (!matched && !hitQuota) {
    const queryCandidates: Array<{ field: 'username' | 'employeeCode'; value: string }> = [
      { field: 'username', value: cleanIdentifier },
    ];
    if (lowerIdentifier !== cleanIdentifier) {
      queryCandidates.push({ field: 'username', value: lowerIdentifier });
    }
    queryCandidates.push({ field: 'employeeCode', value: cleanIdentifier });

    for (const qSpec of queryCandidates) {
      try {
        const qSnap = await withTimeout(
          getDocs(query(collection(db, 'users'), where(qSpec.field, '==', qSpec.value), limit(2))),
          7000
        );
        if (!qSnap.empty) {
          hadAnyDataSource = true;
          qSnap.forEach((d) => {
            if (!matched) {
              const candidate = d.data() as User;
              if (matchesUserIdentifier(candidate, cleanIdentifier)) {
                matched = candidate;
              }
            }
          });
          if (matched) break;
        }
      } catch (err) {
        if (isQuotaExceededError(err)) {
          markClientQuotaLimited();
          hitQuota = true;
          break;
        }
      }
    }
  }

  // Step 3: Full collection fallback (only if targeted lookups didn't resolve)
  let users: User[] = [];
  if (!matched && !hitQuota) {
    try {
      const snap = await withTimeout(getDocs(collection(db, 'users')), 10000);
      hadAnyDataSource = true;
      if (!snap.empty) {
        snap.forEach((d) => users.push(d.data() as User));
      }
    } catch (err) {
      if (isQuotaExceededError(err)) {
        markClientQuotaLimited();
        hitQuota = true;
      }
    }
  }

  if (!matched && users.length === 0 && !hitQuota) {
    const restUsers = await fetchCollectionViaRest<User>('users');
    if (restUsers && restUsers.length > 0) {
      hadAnyDataSource = true;
      users = restUsers;
    }
  }

  if (!matched && users.length > 0) {
    matched = users.find((u) => matchesUserIdentifier(u, cleanIdentifier));
  }

  if (!matched) {
    if (hitQuota) {
      throw createAuthError('Firestore free daily quota limit exceeded', 'QUOTA_EXCEEDED');
    }
    if (!hadAnyDataSource && (lowerIdentifier === 'กริชพิพัฒน์' || lowerIdentifier === 'kritpipat') && cleanPassword === 'Krit@2026') {
      // Bootstrap initial Super Admin once if Firestore database is completely empty
      const nowIso = new Date().toISOString();
      const passwordHash = await bcrypt.hash('Krit@2026', 12);
      const adminDoc: User = sanitizeForFirestore({
        id: 'usr_admin',
        username: 'kritpipat',
        passwordHash,
        passwordDisabled: false,
        fullName: 'นายกริชพิพัฒน์ สลับทอง',
        role: 'ROLE_SUPER_ADMIN',
        departmentId: 'dep_admin_mgmt',
        departmentName: 'บริหาร',
        position: 'ผู้ดูแลระบบสูงสุด (Super Admin)',
        phoneNumber: '',
        employeeCode: 'ADM-001',
        status: 'active',
        is_active: true,
        account_locked: false,
        login_attempt: 0,
        password_changed: true,
        createdAt: nowIso,
        created_at: nowIso,
        updatedAt: nowIso,
        updated_at: nowIso,
      });
      await withTimeout(setDoc(doc(db, 'users', 'usr_admin'), adminDoc), 7000).catch(() => {});
      return {
        user: stripSensitiveUserFields(adminDoc),
        token: `fb_token_${adminDoc.id}_${Date.now()}`,
        sessionTimeoutMs: 480 * 60 * 1000,
      };
    }
    throw createAuthError('ไม่พบผู้ใช้งาน', 'USER_NOT_FOUND');
  }

  if (matched.account_locked) {
    throw createAuthError('บัญชีถูกล็อกชั่วคราวเนื่องจากกรอกรหัสผ่านผิดเกิน 5 ครั้ง กรุณาติดต่อผู้ดูแลระบบเพื่อปลดล็อก', 'ACCOUNT_LOCKED');
  }

  if (matched.passwordDisabled) {
    throw createAuthError('รหัสผ่านของบัญชีนี้ถูกลบ/ปิดใช้งานโดยผู้ดูแลระบบ กรุณาติดต่อ Admin เพื่อตั้งรหัสผ่านใหม่', 'ACCOUNT_DISABLED');
  }

  let isPasswordValid = false;
  if (matched.passwordHash && isBcryptHash(matched.passwordHash)) {
    isPasswordValid = await bcrypt.compare(cleanPassword, matched.passwordHash);
  } else if (matched.password !== undefined && matched.password !== null) {
    const storedRaw = String(matched.password);
    if (isBcryptHash(storedRaw)) {
      isPasswordValid = await bcrypt.compare(cleanPassword, storedRaw);
    } else {
      isPasswordValid = normalizePasswordText(storedRaw) === cleanPassword;
    }
  }

  if (!isPasswordValid) {
    throw createAuthError('รหัสผ่านไม่ถูกต้อง', 'PASSWORD_INVALID');
  }

  if (matched.is_active === false || matched.status === 'inactive') {
    throw createAuthError('บัญชีผู้ใช้นี้ถูกระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบ', 'ACCOUNT_DISABLED');
  }

  // Transparently migrate legacy/10-round passwordHash to bcrypt 12 rounds in Firestore
  if (!matched.passwordHash || !/^\$2[aby]\$12\$/.test(matched.passwordHash) || matched.password) {
    try {
      const upgradedHash = await bcrypt.hash(cleanPassword, 12);
      const { password: _legacy, ...restUser } = matched;
      const upgradedDoc: User = sanitizeForFirestore({
        ...restUser,
        passwordHash: upgradedHash,
        updatedAt: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      await withTimeout(setDoc(doc(db, 'users', matched.id), upgradedDoc), 5000);
    } catch {
      // ignore background migration failure
    }
  }

  return {
    user: stripSensitiveUserFields(matched),
    token: `fb_token_${matched.id}_${Date.now()}`,
    sessionTimeoutMs: 480 * 60 * 1000,
    requirePasswordChange: matched.password_changed === false,
  };
}

/**
 * Verify user session directly against Cloud Firestore (single-doc SDK + REST fallback)
 */
export async function verifyUserWithFirestore(
  userId: string
): Promise<{ checked: boolean; valid: boolean; user: User | null }> {
  const safeId = String(userId || '').trim();
  if (!safeId) {
    return { checked: true, valid: false, user: null };
  }

  if (!isFirestoreQuotaLimited()) {
    try {
      const snap = await withTimeout(getDoc(doc(db, 'users', safeId)), 6000);
      if (!snap.exists()) {
        return { checked: true, valid: false, user: null };
      }
      const raw = snap.data() as User;
      if (raw.is_active === false || raw.status === 'inactive' || raw.account_locked) {
        return { checked: true, valid: false, user: null };
      }
      return { checked: true, valid: true, user: stripSensitiveUserFields(raw) };
    } catch (err) {
      if (isQuotaExceededError(err)) {
        markClientQuotaLimited();
      }
    }
  }

  try {
    const restUser = await fetchDocViaRest<User>('users', safeId);
    if (restUser) {
      if (restUser.is_active === false || restUser.status === 'inactive' || restUser.account_locked) {
        return { checked: true, valid: false, user: null };
      }
      return { checked: true, valid: true, user: stripSensitiveUserFields(restUser) };
    }
  } catch {
    // ignore REST error and fall back gracefully
  }

  return { checked: false, valid: true, user: null };
}

export async function getAuthStatsFromFirestore(): Promise<{ userCount: number; deptCount: number } | null> {
  // Single-document _meta/sync read avoids scanning 60+ documents on every Login page view
  if (!isFirestoreQuotaLimited()) {
    try {
      const metaSnap = await withTimeout(getDoc(doc(db, '_meta', 'sync')), 6000);
      if (metaSnap.exists()) {
        const counts = (metaSnap.data() as any)?.counts || {};
        return {
          userCount: Number(counts.users || 0),
          deptCount: Number(counts.departments || 0),
        };
      }
    } catch (err) {
      if (isQuotaExceededError(err)) {
        markClientQuotaLimited();
      }
    }
  }

  try {
    const restMeta = await fetchDocViaRest<{ counts?: { users?: number; departments?: number } }>('_meta', 'sync');
    if (restMeta?.counts) {
      return {
        userCount: Number(restMeta.counts.users || 0),
        deptCount: Number(restMeta.counts.departments || 0),
      };
    }
  } catch {
    // ignore
  }

  return null;
}

export async function getUsersFromFirestore(): Promise<User[] | null> {
  if (isFirestoreQuotaLimited()) return null;
  try {
    const snap = await withTimeout(getDocs(collection(db, 'users')), 7000);
    if (!snap.empty) {
      const list: User[] = [];
      snap.forEach((d) => {
        list.push(stripSensitiveUserFields(d.data() as User));
      });
      return list;
    }
  } catch (err) {
    if (isQuotaExceededError(err)) {
      markClientQuotaLimited();
      return null;
    }
    // fallback to REST
  }
  const restUsers = await fetchCollectionViaRest<User>('users');
  if (restUsers && restUsers.length > 0) {
    return restUsers.map(stripSensitiveUserFields);
  }
  return null;
}

export async function getUsersWithPasswordsFromFirestore(): Promise<User[] | null> {
  return getUsersFromFirestore();
}

export async function getDepartmentsFromFirestore(): Promise<Department[] | null> {
  if (isFirestoreQuotaLimited()) return null;
  try {
    const snap = await withTimeout(getDocs(collection(db, 'departments')), 7000);
    if (!snap.empty) {
      const list: Department[] = [];
      snap.forEach((d) => list.push(d.data() as Department));
      return list;
    }
  } catch (err) {
    if (isQuotaExceededError(err)) {
      markClientQuotaLimited();
      return null;
    }
    // fallback to REST
  }
  const restDepts = await fetchCollectionViaRest<Department>('departments');
  return restDepts && restDepts.length > 0 ? restDepts : null;
}

export async function getLocationsFromFirestore(): Promise<WorkLocation[] | null> {
  if (isFirestoreQuotaLimited()) return null;
  try {
    const snap = await withTimeout(getDocs(collection(db, 'locations')), 7000);
    if (!snap.empty) {
      const list: WorkLocation[] = [];
      snap.forEach((d) => list.push(d.data() as WorkLocation));
      return list;
    }
  } catch (err) {
    if (isQuotaExceededError(err)) {
      markClientQuotaLimited();
      return null;
    }
    // fallback to REST
  }
  const restLocs = await fetchCollectionViaRest<WorkLocation>('locations');
  return restLocs && restLocs.length > 0 ? restLocs : null;
}

export async function getAttendanceFromFirestore(params?: {
  userId?: string;
  departmentId?: string;
  role?: string;
  type?: string;
  startDate?: string;
  endDate?: string;
}): Promise<AttendanceRecord[] | null> {
  if (isFirestoreQuotaLimited()) return null;
  try {
    const snap = await withTimeout(getDocs(collection(db, 'attendance')), 9000);
    if (snap.empty) return [];
    let list: AttendanceRecord[] = [];
    snap.forEach((d) => list.push(d.data() as AttendanceRecord));

    if (params?.userId) list = list.filter((r) => r.userId === params.userId);
    if (params?.departmentId) list = list.filter((r) => r.departmentId === params.departmentId);
    if (params?.role && params.role !== 'all') {
      const targetRole = normalizeRole(params.role);
      list = list.filter((r) => normalizeRole(r.userRole) === targetRole);
    }
    if (params?.type && params.type !== 'all') list = list.filter((r) => r.type === params.type);
    if (params?.startDate) list = list.filter((r) => r.date >= params.startDate!);
    if (params?.endDate) list = list.filter((r) => r.date <= params.endDate!);

    list.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    return list;
  } catch (err) {
    if (isQuotaExceededError(err)) {
      markClientQuotaLimited();
    }
    return null;
  }
}

export async function getSettingsFromFirestore(): Promise<SystemSettings | null> {
  if (isFirestoreQuotaLimited()) return null;
  try {
    const snap = await withTimeout(getDoc(doc(db, 'settings', 'global')), 6000);
    if (!snap.exists()) return null;
    return snap.data() as SystemSettings;
  } catch (err) {
    if (isQuotaExceededError(err)) {
      markClientQuotaLimited();
    }
    return null;
  }
}

// =========================================================================
// Direct Cloud Firestore Admin Mutations (Cross-Device / Fallback Safe)
// =========================================================================

export async function saveUserToFirestore(
  userData: Partial<User> & { id?: string; password?: string }
): Promise<User> {
  const path = userData.id ? `users/${userData.id}` : 'users';
  try {
    const [usersSnap, deptsSnap, locsSnap] = await Promise.all([
      withTimeout(getDocs(collection(db, 'users')), 8000),
      withTimeout(getDocs(collection(db, 'departments')), 8000),
      withTimeout(getDocs(collection(db, 'locations')), 8000),
    ]);

    const existingUsers: User[] = [];
    usersSnap.forEach((d) => existingUsers.push(d.data() as User));

    const depts: Department[] = [];
    deptsSnap.forEach((d) => depts.push(d.data() as Department));

    const locs: WorkLocation[] = [];
    locsSnap.forEach((d) => locs.push(d.data() as WorkLocation));

    const isUpdate = Boolean(userData.id);
    const existing = isUpdate ? existingUsers.find((u) => u.id === userData.id) : undefined;
    if (isUpdate && !existing) {
      throw new Error('ไม่พบผู้ใช้งานในฐานข้อมูล');
    }

    const cleanUsername = String(userData.username ?? existing?.username ?? '').trim();
    if (!cleanUsername) {
      throw new Error('กรุณาระบุ Username');
    }

    const duplicate = existingUsers.find(
      (u) =>
        u.id !== userData.id &&
        String(u.username || '').trim().toLowerCase() === cleanUsername.toLowerCase()
    );
    if (duplicate) {
      throw new Error(`Username "${cleanUsername}" ถูกใช้งานแล้วโดย ${duplicate.fullName}`);
    }

    const targetDeptId = userData.departmentId ?? existing?.departmentId ?? 'dep_general';
    const matchedDept =
      depts.find((d) => d.id === targetDeptId) ||
      STANDARD_DEPARTMENTS.find((d) => d.id === targetDeptId);

    const targetLocId =
      userData.assignedLocationId !== undefined
        ? String(userData.assignedLocationId || '').trim()
        : existing?.assignedLocationId || '';
    const matchedLoc = targetLocId ? locs.find((l) => l.id === targetLocId) : undefined;

    const userId = existing?.id || `usr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const suppliedPassword =
      userData.password !== undefined ? normalizePasswordText(userData.password) : '';
    let nextPasswordHash = existing?.passwordHash;
    if (suppliedPassword !== '') {
      nextPasswordHash = await bcrypt.hash(suppliedPassword, 12);
    } else if (!nextPasswordHash) {
      const defaultFallbackPw =
        cleanUsername.toLowerCase() === 'kritpipat' || existing?.id === 'usr_admin'
          ? 'Krit@2026'
          : '123456';
      const fallbackPlain = existing?.password
        ? normalizePasswordText(existing.password)
        : defaultFallbackPw;
      nextPasswordHash = await bcrypt.hash(fallbackPlain, 12);
    }

    const nowIso = new Date().toISOString();
    const resolvedPosition = String(userData.position ?? existing?.position ?? 'เจ้าหน้าที่ทั่วไป').trim();
    const resolvedRole = inferRoleFromPosition(resolvedPosition, userData.role ?? existing?.role);
    const nextStatus = (userData.status ?? existing?.status ?? 'active') as User['status'];
    const fullDoc: User = sanitizeForFirestore({
      id: userId,
      username: cleanUsername,
      passwordHash: nextPasswordHash,
      fullName: String(userData.fullName ?? existing?.fullName ?? '').trim(),
      role: resolvedRole,
      departmentId: targetDeptId,
      departmentName: matchedDept ? matchedDept.name : userData.departmentName || existing?.departmentName || 'ทั่วไป',
      position: resolvedPosition,
      assignedLocationId: matchedLoc ? matchedLoc.id : '',
      assignedLocationName: matchedLoc ? matchedLoc.name : '',
      phoneNumber: String(userData.phoneNumber ?? existing?.phoneNumber ?? '').trim(),
      employeeCode: String(userData.employeeCode ?? existing?.employeeCode ?? `EMP-${Date.now().toString().slice(-4)}`).trim(),
      status: nextStatus,
      is_active: nextStatus === 'active',
      password_changed: suppliedPassword !== '' ? true : (existing?.password_changed ?? true),
      createdAt: existing?.createdAt || nowIso,
      created_at: existing?.created_at || existing?.createdAt || nowIso,
      updatedAt: nowIso,
      updated_at: nowIso,
    });

    await withTimeout(setDoc(doc(db, 'users', userId), fullDoc), 8000);

    // Cascade user profile updates to Firestore attendance records
    if (existing) {
      const attSnap = await withTimeout(getDocs(collection(db, 'attendance')), 8000);
      const updates: Promise<void>[] = [];
      attSnap.forEach((d) => {
        const rec = d.data() as AttendanceRecord;
        if (rec.userId === userId) {
          const updatedRec: AttendanceRecord = sanitizeForFirestore({
            ...rec,
            userName: fullDoc.fullName,
            userRole: fullDoc.role,
            departmentId: fullDoc.departmentId,
            departmentName: fullDoc.departmentName,
            updatedAt: nowIso,
          });
          updates.push(withTimeout(setDoc(doc(db, 'attendance', rec.id), updatedRec), 6000));
        }
      });
      if (updates.length > 0) {
        await Promise.all(updates);
      }
    }

    await bumpFirestoreSyncMeta();
    return stripSensitiveUserFields(fullDoc);
  } catch (err) {
    if (err instanceof Error && (err.message.includes('ถูกใช้งานแล้ว') || err.message.includes('กรุณาระบุ') || err.message.includes('ไม่พบผู้ใช้งาน'))) {
      throw err;
    }
    return handleFirestoreError(err, isWriteUpdate(userData), path);
  }
}

function isWriteUpdate(data: { id?: string }): OperationType {
  return data.id ? OperationType.UPDATE : OperationType.CREATE;
}

export async function deleteUserFromFirestore(id: string): Promise<void> {
  const path = `users/${id}`;
  try {
    const snap = await withTimeout(getDoc(doc(db, 'users', id)), 6000);
    if (snap.exists() && isSuperAdminRole(snap.data()?.role)) {
      throw new Error('ไม่สามารถลบบัญชี Super Admin ได้');
    }
    await withTimeout(deleteDoc(doc(db, 'users', id)), 7000);
    await bumpFirestoreSyncMeta();
  } catch (err) {
    if (err instanceof Error && (err.message.includes('ผู้ดูแลระบบหลัก') || err.message.includes('Super Admin'))) {
      throw err;
    }
    return handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function resetUserPasswordInFirestore(id: string, newPassword: string): Promise<void> {
  const path = `users/${id}`;
  try {
    const snap = await withTimeout(getDoc(doc(db, 'users', id)), 6000);
    if (!snap.exists()) {
      throw new Error('ไม่พบผู้ใช้งานในระบบ');
    }
    const existingData = snap.data() as User;
    const { password: _legacy, ...restExisting } = existingData;
    const cleanNewPw = normalizePasswordText(newPassword);
    const passwordHash = await bcrypt.hash(cleanNewPw, 12);
    const nowIso = new Date().toISOString();
    const updated = sanitizeForFirestore({
      ...restExisting,
      passwordHash,
      passwordDisabled: false,
      password_changed: true,
      account_locked: false,
      login_attempt: 0,
      updatedAt: nowIso,
      updated_at: nowIso,
    });
    await withTimeout(setDoc(doc(db, 'users', id), updated), 7000);
    await bumpFirestoreSyncMeta();
  } catch (err) {
    if (err instanceof Error && err.message.includes('ไม่พบผู้ใช้งาน')) {
      throw err;
    }
    return handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function batchImportUsersToFirestore(
  incomingUsers: (Partial<User> & { password?: string })[]
): Promise<{ importedCount: number; updatedCount: number; message: string; totalUsers: number }> {
  try {
    const [usersSnap, deptsSnap] = await Promise.all([
      withTimeout(getDocs(collection(db, 'users')), 8000),
      withTimeout(getDocs(collection(db, 'departments')), 8000),
    ]);
    const existingUsers: User[] = [];
    usersSnap.forEach((d) => existingUsers.push(d.data() as User));

    const depts: Department[] = [];
    deptsSnap.forEach((d) => depts.push(d.data() as Department));

    let importedCount = 0;
    let updatedCount = 0;
    const nowIso = new Date().toISOString();
    const touchedUsersMap = new Map<string, User>();

    const takenUsernames = new Set<string>(
      existingUsers.map((ex) => normalizeIdentifierText(ex.username).toLowerCase()).filter(Boolean)
    );

    for (const u of incomingUsers) {
      if (!u.fullName) continue;
      const rawUname = u.username ? normalizeIdentifierText(u.username).toLowerCase() : '';
      const existing = existingUsers.find(
        (ex) =>
          (u.id && ex.id === u.id) ||
          (rawUname && normalizeIdentifierText(ex.username).toLowerCase() === rawUname)
      );
      const targetPosition = u.position !== undefined ? String(u.position).trim() : (existing?.position || 'เจ้าหน้าที่ทั่วไป');
      const resolvedRole = inferRoleFromPosition(targetPosition, u.role || existing?.role);
      const isSuperBatch =
        resolvedRole === 'ROLE_SUPER_ADMIN' ||
        existing?.id === 'usr_admin' ||
        String(u.fullName || '').includes('กริชพิพัฒน์') ||
        rawUname === 'kritpipat';
      const cleanUname =
        rawUname ||
        existing?.username ||
        (isSuperBatch
          ? 'kritpipat'
          : generateAsciiUsername(String(u.fullName), targetPosition, u.employeeCode, takenUsernames));
      const deptId = u.departmentId || existing?.departmentId || 'dep_ems_rescue';
      const dept =
        depts.find((d) => d.id === deptId) ||
        STANDARD_DEPARTMENTS.find((d) => d.id === deptId);

      const cleanInputPw = u.password !== undefined ? normalizePasswordText(u.password) : '';
      const defaultBatchPw = isSuperBatch ? 'Krit@2026' : '123456';

      if (existing) {
        const { password: _legacy, ...restExisting } = existing;
        const nextHash =
          cleanInputPw !== ''
            ? await bcrypt.hash(cleanInputPw, 12)
            : restExisting.passwordHash ||
              (existing.password ? await bcrypt.hash(normalizePasswordText(existing.password), 12) : await bcrypt.hash(defaultBatchPw, 12));
        const updatedDoc: User = sanitizeForFirestore({
          ...restExisting,
          passwordHash: nextHash,
          fullName: String(u.fullName).trim(),
          position: targetPosition,
          phoneNumber: u.phoneNumber !== undefined ? String(u.phoneNumber).trim() : existing.phoneNumber,
          employeeCode: u.employeeCode || existing.employeeCode,
          departmentId: deptId,
          departmentName: dept ? dept.name : u.departmentName || existing.departmentName,
          role: resolvedRole,
          assignedLocationId: u.assignedLocationId !== undefined ? u.assignedLocationId : existing.assignedLocationId || '',
          assignedLocationName: u.assignedLocationName !== undefined ? u.assignedLocationName : existing.assignedLocationName || '',
          updatedAt: nowIso,
          updated_at: nowIso,
        });
        await withTimeout(setDoc(doc(db, 'users', existing.id), updatedDoc), 6000);
        touchedUsersMap.set(existing.id, updatedDoc);
        updatedCount++;
      } else {
        const newId = u.id || `usr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const passwordHash = await bcrypt.hash(cleanInputPw || defaultBatchPw, 12);
        const newDoc: User = sanitizeForFirestore({
          id: newId,
          username: isSuperBatch && !rawUname ? 'kritpipat' : cleanUname,
          passwordHash,
          fullName: String(u.fullName).trim(),
          role: resolvedRole,
          departmentId: deptId,
          departmentName: dept ? dept.name : u.departmentName || 'ทั่วไป',
          position: targetPosition,
          assignedLocationId: u.assignedLocationId || '',
          assignedLocationName: u.assignedLocationName || '',
          phoneNumber: u.phoneNumber || '',
          employeeCode: u.employeeCode || `EMP-${existingUsers.length + importedCount + 1}`,
          status: u.status === 'inactive' ? 'inactive' : 'active',
          is_active: u.status !== 'inactive',
          account_locked: false,
          login_attempt: 0,
          password_changed: true,
          createdAt: nowIso,
          created_at: nowIso,
          updatedAt: nowIso,
          updated_at: nowIso,
        });
        await withTimeout(setDoc(doc(db, 'users', newId), newDoc), 6000);
        existingUsers.push(newDoc);
        importedCount++;
      }
    }

    if (touchedUsersMap.size > 0) {
      const attSnap = await withTimeout(getDocs(collection(db, 'attendance')), 8000).catch(() => null);
      if (attSnap) {
        const attTasks: Promise<void>[] = [];
        attSnap.forEach((d) => {
          const rec = d.data() as AttendanceRecord;
          const u = touchedUsersMap.get(rec.userId);
          if (u) {
            attTasks.push(
              withTimeout(
                setDoc(
                  doc(db, 'attendance', rec.id),
                  sanitizeForFirestore({
                    ...rec,
                    userName: u.fullName,
                    userRole: u.role,
                    departmentId: u.departmentId,
                    departmentName: u.departmentName,
                    updatedAt: nowIso,
                  })
                ),
                6000
              )
            );
          }
        });
        if (attTasks.length > 0) await Promise.all(attTasks);
      }
    }

    await bumpFirestoreSyncMeta();
    return {
      importedCount,
      updatedCount,
      message: `นำเข้ารายชื่อสำเร็จ: เพิ่มใหม่ ${importedCount} รายการ, อัปเดต ${updatedCount} รายการ`,
      totalUsers: existingUsers.length,
    };
  } catch (err) {
    return handleFirestoreError(err, OperationType.WRITE, 'users/batch');
  }
}

export async function saveDepartmentToFirestore(
  deptData: Partial<Department> & { id?: string }
): Promise<Department> {
  const path = deptData.id ? `departments/${deptData.id}` : 'departments';
  try {
    let existing: Department | undefined;
    if (deptData.id) {
      const snap = await withTimeout(getDoc(doc(db, 'departments', deptData.id)), 6000);
      if (snap.exists()) {
        existing = snap.data() as Department;
      } else {
        const std = STANDARD_DEPARTMENTS.find((s) => s.id === deptData.id);
        if (std) {
          existing = {
            ...std,
            lineNotifyToken: '',
            notifyOnCheckIn: true,
            notifyOnCheckOut: true,
          };
        }
      }
    }

    const finalName = String(deptData.name ?? existing?.name ?? '').trim();
    const finalCode = String(deptData.code ?? existing?.code ?? '').trim().toUpperCase();
    if (!finalName || !finalCode) {
      throw new Error('กรุณาระบุชื่อและรหัสแผนก');
    }

    const nowIso = new Date().toISOString();
    const deptId = existing?.id || deptData.id || `dep_${Date.now()}`;
    const savedDept: Department = sanitizeForFirestore({
      id: deptId,
      name: finalName,
      code: finalCode,
      color: deptData.color ?? existing?.color ?? '#0284c7',
      description: deptData.description !== undefined ? deptData.description : existing?.description || '',
      lineNotifyToken:
        deptData.lineNotifyToken !== undefined
          ? String(deptData.lineNotifyToken || '').trim()
          : existing?.lineNotifyToken || '',
      notifyOnCheckIn:
        deptData.notifyOnCheckIn !== undefined ? deptData.notifyOnCheckIn : existing?.notifyOnCheckIn ?? true,
      notifyOnCheckOut:
        deptData.notifyOnCheckOut !== undefined ? deptData.notifyOnCheckOut : existing?.notifyOnCheckOut ?? true,
      updatedAt: nowIso,
    });

    await withTimeout(setDoc(doc(db, 'departments', deptId), savedDept), 7000);

    // Cascade department name update to users, locations, and attendance
    if (existing && existing.name !== savedDept.name) {
      const [usersSnap, locsSnap, attSnap] = await Promise.all([
        withTimeout(getDocs(collection(db, 'users')), 7000),
        withTimeout(getDocs(collection(db, 'locations')), 7000),
        withTimeout(getDocs(collection(db, 'attendance')), 7000),
      ]);
      const tasks: Promise<void>[] = [];
      usersSnap.forEach((d) => {
        const u = d.data() as User;
        if (u.departmentId === deptId) {
          tasks.push(withTimeout(setDoc(doc(db, 'users', u.id), sanitizeForFirestore({ ...u, departmentName: savedDept.name, updatedAt: nowIso })), 6000));
        }
      });
      locsSnap.forEach((d) => {
        const l = d.data() as WorkLocation;
        if (l.departmentId === deptId) {
          tasks.push(withTimeout(setDoc(doc(db, 'locations', l.id), sanitizeForFirestore({ ...l, departmentName: savedDept.name, updatedAt: nowIso })), 6000));
        }
      });
      attSnap.forEach((d) => {
        const a = d.data() as AttendanceRecord;
        if (a.departmentId === deptId) {
          tasks.push(withTimeout(setDoc(doc(db, 'attendance', a.id), sanitizeForFirestore({ ...a, departmentName: savedDept.name, updatedAt: nowIso })), 6000));
        }
      });
      if (tasks.length > 0) await Promise.all(tasks);
    }

    await bumpFirestoreSyncMeta();
    return savedDept;
  } catch (err) {
    if (err instanceof Error && err.message.includes('กรุณาระบุชื่อ')) {
      throw err;
    }
    return handleFirestoreError(err, isWriteUpdate(deptData), path);
  }
}

export async function deleteDepartmentFromFirestore(id: string): Promise<void> {
  const path = `departments/${id}`;
  try {
    const usersSnap = await withTimeout(getDocs(collection(db, 'users')), 7000);
    let hasUsers = false;
    usersSnap.forEach((d) => {
      if ((d.data() as User).departmentId === id) {
        hasUsers = true;
      }
    });
    if (hasUsers) {
      throw new Error('ไม่สามารถลบแผนกที่มีผู้ใช้งานสังกัดอยู่ได้');
    }
    await withTimeout(deleteDoc(doc(db, 'departments', id)), 7000);
    await bumpFirestoreSyncMeta();
  } catch (err) {
    if (err instanceof Error && err.message.includes('ไม่สามารถลบแผนก')) {
      throw err;
    }
    return handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function saveLocationToFirestore(
  locData: Partial<WorkLocation> & { id?: string }
): Promise<WorkLocation> {
  const path = locData.id ? `locations/${locData.id}` : 'locations';
  try {
    const [deptsSnap, existingSnap] = await Promise.all([
      withTimeout(getDocs(collection(db, 'departments')), 7000),
      locData.id ? withTimeout(getDoc(doc(db, 'locations', locData.id)), 6000) : Promise.resolve(null),
    ]);

    const depts: Department[] = [];
    deptsSnap.forEach((d) => depts.push(d.data() as Department));
    const existing = existingSnap && existingSnap.exists() ? (existingSnap.data() as WorkLocation) : undefined;

    const finalDeptId = locData.departmentId ?? existing?.departmentId ?? 'all';
    const matchedDept = depts.find((d) => d.id === finalDeptId);

    const nowIso = new Date().toISOString();
    const locId = existing?.id || locData.id || `loc_${Date.now()}`;
    const savedLoc: WorkLocation = sanitizeForFirestore({
      id: locId,
      name: String(locData.name ?? existing?.name ?? '').trim(),
      code: String(locData.code ?? existing?.code ?? `LOC-${Date.now().toString().slice(-3)}`).trim(),
      address: String(locData.address ?? existing?.address ?? 'ประเทศไทย').trim(),
      latitude: Number(locData.latitude ?? existing?.latitude ?? 13.7563),
      longitude: Number(locData.longitude ?? existing?.longitude ?? 100.5018),
      radiusMeters: Number(locData.radiusMeters ?? existing?.radiusMeters ?? 200),
      departmentId: finalDeptId,
      departmentName: finalDeptId === 'all' ? 'ทุกแผนก' : matchedDept ? matchedDept.name : existing?.departmentName || 'ทุกแผนก',
      isActive: locData.isActive !== undefined ? locData.isActive : existing?.isActive ?? true,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    });

    await withTimeout(setDoc(doc(db, 'locations', locId), savedLoc), 7000);

    // Cascade location name update to assigned users and attendance records
    if (existing && existing.name !== savedLoc.name) {
      const [usersSnap, attSnap] = await Promise.all([
        withTimeout(getDocs(collection(db, 'users')), 7000),
        withTimeout(getDocs(collection(db, 'attendance')), 7000),
      ]);
      const tasks: Promise<void>[] = [];
      usersSnap.forEach((d) => {
        const u = d.data() as User;
        if (u.assignedLocationId === locId) {
          tasks.push(withTimeout(setDoc(doc(db, 'users', u.id), sanitizeForFirestore({ ...u, assignedLocationName: savedLoc.name, updatedAt: nowIso })), 6000));
        }
      });
      attSnap.forEach((d) => {
        const a = d.data() as AttendanceRecord;
        if (a.workLocationId === locId) {
          tasks.push(withTimeout(setDoc(doc(db, 'attendance', a.id), sanitizeForFirestore({ ...a, workLocationName: savedLoc.name, updatedAt: nowIso })), 6000));
        }
      });
      if (tasks.length > 0) await Promise.all(tasks);
    }

    await bumpFirestoreSyncMeta();
    return savedLoc;
  } catch (err) {
    return handleFirestoreError(err, isWriteUpdate(locData), path);
  }
}

export async function deleteLocationFromFirestore(id: string): Promise<void> {
  const path = `locations/${id}`;
  try {
    const nowIso = new Date().toISOString();
    await withTimeout(deleteDoc(doc(db, 'locations', id)), 7000);
    const usersSnap = await withTimeout(getDocs(collection(db, 'users')), 7000);
    const updates: Promise<void>[] = [];
    usersSnap.forEach((d) => {
      const u = d.data() as User;
      if (u.assignedLocationId === id) {
        updates.push(
          withTimeout(
            setDoc(
              doc(db, 'users', u.id),
              sanitizeForFirestore({ ...u, assignedLocationId: '', assignedLocationName: '', updatedAt: nowIso })
            ),
            6000
          )
        );
      }
    });
    if (updates.length > 0) await Promise.all(updates);
    await bumpFirestoreSyncMeta();
  } catch (err) {
    return handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function updateAttendanceInFirestore(
  id: string,
  updates: Partial<AttendanceRecord>
): Promise<AttendanceRecord> {
  const path = `attendance/${id}`;
  try {
    const snap = await withTimeout(getDoc(doc(db, 'attendance', id)), 6000);
    if (!snap.exists()) {
      throw new Error('ไม่พบรายการลงเวลาที่ต้องการแก้ไข');
    }
    const existing = snap.data() as AttendanceRecord;

    let nextUserId = updates.userId ?? existing.userId;
    let nextUserName = updates.userName ?? existing.userName;
    let nextUserRole = updates.userRole ?? existing.userRole;
    let nextDepartmentId = updates.departmentId ?? existing.departmentId;
    let nextDepartmentName = updates.departmentName ?? existing.departmentName;

    if (updates.userId && updates.userId !== existing.userId) {
      const userSnap = await withTimeout(getDoc(doc(db, 'users', updates.userId)), 6000);
      if (userSnap.exists()) {
        const u = userSnap.data() as User;
        nextUserId = u.id;
        nextUserName = updates.userName || u.fullName;
        nextUserRole = updates.userRole || u.role;
        nextDepartmentId = updates.departmentId || u.departmentId;
        nextDepartmentName = updates.departmentName || u.departmentName;
      }
    }

    if (updates.departmentId && updates.departmentId !== existing.departmentId && !updates.departmentName) {
      const deptSnap = await withTimeout(getDoc(doc(db, 'departments', updates.departmentId)), 6000);
      if (deptSnap.exists()) {
        nextDepartmentName = (deptSnap.data() as Department).name;
      }
    }

    let nextWorkLocationId =
      updates.workLocationId !== undefined ? updates.workLocationId : existing.workLocationId;
    let nextWorkLocationName =
      updates.workLocationName !== undefined ? updates.workLocationName : existing.workLocationName;
    let nextLocationName = updates.locationName !== undefined ? updates.locationName : existing.locationName;
    let nextLat = updates.latitude !== undefined ? Number(updates.latitude) : existing.latitude;
    let nextLng = updates.longitude !== undefined ? Number(updates.longitude) : existing.longitude;
    let nextDistance = existing.distanceFromLocationMeters;
    let nextWithin = existing.isWithinGeofence;

    if (nextWorkLocationId) {
      const locSnap = await withTimeout(getDoc(doc(db, 'locations', nextWorkLocationId)), 6000);
      if (locSnap.exists()) {
        const loc = locSnap.data() as WorkLocation;
        nextWorkLocationName = loc.name;
        if (updates.workLocationId && updates.workLocationId !== existing.workLocationId) {
          if (updates.latitude === undefined) nextLat = loc.latitude;
          if (updates.longitude === undefined) nextLng = loc.longitude;
          if (!updates.locationName) nextLocationName = loc.name;
        }
        if (Number.isFinite(nextLat) && Number.isFinite(nextLng)) {
          nextDistance = calculateDistanceMetersLocal(nextLat, nextLng, loc.latitude, loc.longitude);
          nextWithin = nextDistance <= loc.radiusMeters;
        }
      }
    } else if (updates.workLocationId === '') {
      nextWorkLocationId = '';
      nextWorkLocationName = '';
      nextWithin = true;
    }

    const nextDate = updates.date !== undefined ? updates.date : existing.date;
    const nextTime = updates.time !== undefined ? updates.time : existing.time;
    const nextTimestamp =
      updates.timestamp ||
      (updates.date !== undefined || updates.time !== undefined
        ? buildBangkokTimestamp(nextDate, nextTime, existing.timestamp)
        : existing.timestamp);

    const updatedRecord: AttendanceRecord = sanitizeForFirestore({
      ...existing,
      ...updates,
      id,
      userId: nextUserId,
      userName: nextUserName,
      userRole: nextUserRole,
      departmentId: nextDepartmentId,
      departmentName: nextDepartmentName,
      workLocationId: nextWorkLocationId,
      workLocationName: nextWorkLocationName,
      locationName: nextLocationName,
      latitude: nextLat,
      longitude: nextLng,
      distanceFromLocationMeters: nextDistance,
      isWithinGeofence: nextWithin,
      date: nextDate,
      time: nextTime,
      timestamp: nextTimestamp,
      updatedAt: new Date().toISOString(),
    });

    await withTimeout(setDoc(doc(db, 'attendance', id), updatedRecord), 8000);
    await bumpFirestoreSyncMeta();
    return updatedRecord;
  } catch (err) {
    if (err instanceof Error && err.message.includes('ไม่พบรายการลงเวลา')) {
      throw err;
    }
    return handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteAttendanceFromFirestore(id: string): Promise<void> {
  const path = `attendance/${id}`;
  try {
    await withTimeout(deleteDoc(doc(db, 'attendance', id)), 7000);
    await bumpFirestoreSyncMeta();
  } catch (err) {
    return handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function cleanDemoAttendanceInFirestore(): Promise<{
  message: string;
  removedCount: number;
  currentCount: number;
}> {
  try {
    const snap = await withTimeout(getDocs(collection(db, 'attendance')), 8000);
    let removedCount = 0;
    let remainingCount = 0;
    const deletes: Promise<void>[] = [];

    snap.forEach((d) => {
      const r = d.data() as AttendanceRecord;
      const isDemo =
        r.userId === 'usr_somchai' ||
        r.userName === 'สมชาย ใจดี' ||
        r.id === 'att_1793678354265_gye2' ||
        r.id === 'att_1791596015445_jm7c';
      if (isDemo) {
        deletes.push(withTimeout(deleteDoc(doc(db, 'attendance', r.id)), 6000));
        removedCount++;
      } else {
        remainingCount++;
      }
    });

    if (deletes.length > 0) {
      await Promise.all(deletes);
      await bumpFirestoreSyncMeta();
    }

    return {
      message: `ลบข้อมูลตัวอย่าง/ทดสอบเรียบร้อยแล้ว ${removedCount} รายการ`,
      removedCount,
      currentCount: remainingCount,
    };
  } catch (err) {
    return handleFirestoreError(err, OperationType.DELETE, 'attendance');
  }
}

export async function updateSettingsInFirestore(
  settings: Partial<SystemSettings>
): Promise<SystemSettings> {
  const path = 'settings/global';
  try {
    const snap = await withTimeout(getDoc(doc(db, 'settings', 'global')), 6000);
    const existing = snap.exists()
      ? (snap.data() as SystemSettings)
      : {
          companyName: 'Smart Rescue & Organization Attendance',
          defaultLineToken: '',
          enableLineNotifications: true,
          standardCheckInTime: '08:30',
          standardCheckOutTime: '17:30',
          allowOfflineCheckIn: true,
          requirePhotoOnCheckIn: true,
          requireLocationOnCheckIn: true,
          enforceLocationGeofence: false,
        };

    const merged: SystemSettings = sanitizeForFirestore({
      ...existing,
      ...settings,
      updatedAt: new Date().toISOString(),
    });
    await withTimeout(setDoc(doc(db, 'settings', 'global'), merged), 7000);
    await bumpFirestoreSyncMeta();
    return merged;
  } catch (err) {
    return handleFirestoreError(err, OperationType.WRITE, path);
  }
}

// =========================================================================
// Direct Cloud Firestore Attendance Check-In / Check-Out & Real-Time Sync
// Guarantees photos stay under Firestore's 1 MiB document limit and records
// sync immediately across smart-sime14.vercel.app and all user devices.
// =========================================================================

export async function ensureFirestoreSafePhoto(
  photoDataUrl: string,
  maxChars: number = 650000
): Promise<string> {
  if (!photoDataUrl || typeof photoDataUrl !== 'string') return '';
  if (photoDataUrl.length <= maxChars) return photoDataUrl;
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return photoDataUrl;
  }

  return new Promise((resolve) => {
    try {
      const img = new Image();
      img.onload = () => {
        try {
          const maxDim = 1440;
          let width = img.naturalWidth || img.width || 1280;
          let height = img.naturalHeight || img.height || 720;
          if (width > maxDim || height > maxDim) {
            const ratio = Math.min(maxDim / width, maxDim / height);
            width = Math.max(1, Math.round(width * ratio));
            height = Math.max(1, Math.round(height * ratio));
          }

          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(photoDataUrl);
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);

          let result = canvas.toDataURL('image/jpeg', 0.82);
          if (result.length > maxChars) {
            result = canvas.toDataURL('image/jpeg', 0.68);
          }
          if (result.length > maxChars) {
            result = canvas.toDataURL('image/jpeg', 0.55);
          }
          resolve(result);
        } catch {
          resolve(photoDataUrl);
        }
      };
      img.onerror = () => resolve(photoDataUrl);
      img.src = photoDataUrl;
    } catch {
      resolve(photoDataUrl);
    }
  });
}

export async function saveAttendanceRecordToFirestore(
  record: AttendanceRecord
): Promise<AttendanceRecord> {
  if (isFirestoreQuotaLimited()) {
    throw new Error('Firestore free daily quota limit exceeded');
  }
  const path = `attendance/${record.id}`;
  try {
    const safePhoto = await ensureFirestoreSafePhoto(record.photo);
    const cleanRecord: AttendanceRecord = sanitizeForFirestore({
      ...record,
      photo: safePhoto,
    });
    await withTimeout(setDoc(doc(db, 'attendance', cleanRecord.id), cleanRecord), 10000);
    await bumpFirestoreSyncMeta();
    return cleanRecord;
  } catch (err) {
    return handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function createAttendanceInFirestore(payload: {
  userId: string;
  type: 'check_in' | 'check_out';
  photo: string;
  latitude: number;
  longitude: number;
  accuracy?: number;
  locationName: string;
  workLocationId?: string;
  note?: string;
  customTimestamp?: string;
}): Promise<AttendanceRecord> {
  if (isFirestoreQuotaLimited()) {
    throw new Error('Firestore free daily quota limit exceeded');
  }
  const path = 'attendance';
  try {
    let targetUser: User | null = null;
    try {
      const userSnap = await withTimeout(getDoc(doc(db, 'users', String(payload.userId))), 6000);
      if (userSnap.exists()) {
        targetUser = userSnap.data() as User;
      }
    } catch {
      // fall through to collection / cache lookup
    }

    if (!targetUser) {
      try {
        const usersSnap = await withTimeout(getDocs(collection(db, 'users')), 7000);
        usersSnap.forEach((d) => {
          const u = d.data() as User;
          if (u.id === payload.userId) targetUser = u;
        });
      } catch {
        // ignore
      }
    }

    if (!targetUser) {
      throw new Error('ไม่พบผู้ใช้งานนี้ในระบบ');
    }

    const locs = (await getLocationsFromFirestore()) || [];
    const now = payload.customTimestamp ? new Date(payload.customTimestamp) : new Date();
    const thai = getThaiDateTime(now);
    const recordLat = Number(payload.latitude) || 13.5781067;
    const recordLon = Number(payload.longitude) || 100.594069;

    // Enforce single mandatory check-in point: LOC-BUALUANG-HQ
    const mandatoryFallback: WorkLocation = {
      id: 'loc_bualuang_hq',
      name: 'มูลนิธิร่วมกุศล สมุทรปราการ (ศูนย์วิทยุบัวหลวง กู้ชีพกู้ภัย)',
      code: 'LOC-BUALUANG-HQ',
      address: '57/1 ซอยท้ายบ้าน 17, ตำบลปากน้ำ, เทศบาลนครสมุทรปราการ, อำเภอเมืองสมุทรปราการ, จังหวัดสมุทรปราการ 10290',
      latitude: 13.5781067,
      longitude: 100.594069,
      radiusMeters: 200,
      departmentId: 'all',
      departmentName: 'ทุกแผนก (ใช้ร่วมกัน)',
      isActive: true,
      createdAt: '2026-01-01T08:00:00.000Z',
    };

    const matchedLoc: WorkLocation =
      locs.find((l) => l.id === 'loc_bualuang_hq' || l.code === 'LOC-BUALUANG-HQ') ||
      mandatoryFallback;

    const calculatedDistance = calculateDistanceMetersLocal(
      recordLat,
      recordLon,
      matchedLoc.latitude,
      matchedLoc.longitude
    );
    const isWithinGeofence = calculatedDistance <= (matchedLoc.radiusMeters || 200);

    let deviceOs: 'ios' | 'android' | 'desktop' | 'unknown' = 'desktop';
    if (typeof navigator !== 'undefined') {
      if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
        deviceOs = 'ios';
      } else if (/Android/i.test(navigator.userAgent)) {
        deviceOs = 'android';
      }
    }

    const safePhoto = await ensureFirestoreSafePhoto(payload.photo);
    const recordId = `att_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

    const newRecord: AttendanceRecord = sanitizeForFirestore({
      id: recordId,
      userId: targetUser.id,
      userName: targetUser.fullName,
      userRole: targetUser.role,
      departmentId: targetUser.departmentId,
      departmentName: targetUser.departmentName,
      type: payload.type === 'check_out' ? 'check_out' : 'check_in',
      timestamp: now.toISOString(),
      date: thai.dateStr,
      time: thai.timeStr,
      photo: safePhoto,
      latitude: recordLat,
      longitude: recordLon,
      accuracy: payload.accuracy ? Number(payload.accuracy) : undefined,
      locationName: payload.locationName || (matchedLoc ? matchedLoc.name : 'พิกัด GPS ที่ระบุ'),
      workLocationId: matchedLoc?.id,
      workLocationName: matchedLoc?.name,
      isWithinGeofence,
      distanceFromLocationMeters: calculatedDistance,
      deviceOs,
      note: payload.note ? String(payload.note).trim() : '',
      isOfflineRecord: false,
      lineNotificationStatus: 'simulated',
      lineTargetDepartment: targetUser.departmentName,
    });

    await withTimeout(setDoc(doc(db, 'attendance', recordId), newRecord), 10000);
    await bumpFirestoreSyncMeta();
    return newRecord;
  } catch (err) {
    if (err instanceof Error && err.message.includes('ไม่พบผู้ใช้งานนี้ในระบบ')) {
      throw err;
    }
    return handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function syncAttendanceBatchToFirestore(
  records: AttendanceRecord[]
): Promise<AttendanceRecord[]> {
  if (!Array.isArray(records) || records.length === 0) return [];
  if (isFirestoreQuotaLimited()) {
    throw new Error('Firestore free daily quota limit exceeded');
  }
  const path = 'attendance/batch';
  try {
    const usersSnap = await withTimeout(getDocs(collection(db, 'users')), 7000).catch(() => null);
    const userMap = new Map<string, User>();
    if (usersSnap) {
      usersSnap.forEach((d) => {
        const u = d.data() as User;
        userMap.set(u.id, u);
      });
    }

    const savedRecords: AttendanceRecord[] = [];
    for (const rec of records) {
      const recordId = rec.id || `att_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      const existingSnap = await withTimeout(getDoc(doc(db, 'attendance', recordId)), 6000).catch(() => null);
      if (existingSnap && existingSnap.exists()) {
        savedRecords.push(existingSnap.data() as AttendanceRecord);
        continue;
      }

      const user = userMap.get(rec.userId);
      const safePhoto = await ensureFirestoreSafePhoto(rec.photo);
      const cleanRec: AttendanceRecord = sanitizeForFirestore({
        ...rec,
        id: recordId,
        userName: user?.fullName || rec.userName,
        userRole: user?.role || rec.userRole || 'employee',
        departmentId: user?.departmentId || rec.departmentId,
        departmentName: user?.departmentName || rec.departmentName,
        photo: safePhoto,
        isOfflineRecord: true,
        syncedAt: new Date().toISOString(),
        lineNotificationStatus: rec.lineNotificationStatus || 'simulated',
      });

      await withTimeout(setDoc(doc(db, 'attendance', recordId), cleanRec), 10000);
      savedRecords.push(cleanRec);
    }

    if (savedRecords.length > 0) {
      await bumpFirestoreSyncMeta();
    }
    return savedRecords;
  } catch (err) {
    return handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function getSyncMetaFromFirestore(): Promise<{
  version: number;
  lastModified: string;
  counts: { users: number; locations: number; departments: number; attendance: number };
  serverTime: string;
  timestamp: number;
} | null> {
  if (isFirestoreQuotaLimited()) return null;
  try {
    const snap = await withTimeout(getDoc(doc(db, '_meta', 'sync')), 5000);
    if (!snap.exists()) return null;
    const data = snap.data() as any;
    const version = Number(data?.version || 0);
    if (!version) return null;
    return {
      version,
      lastModified: String(data?.lastModified || new Date().toISOString()),
      counts: data?.counts || { users: 0, locations: 0, departments: 0, attendance: 0 },
      serverTime: new Date().toISOString(),
      timestamp: Date.now(),
    };
  } catch (err) {
    if (isQuotaExceededError(err)) {
      markClientQuotaLimited();
    }
    return null;
  }
}

export function subscribeToFirestoreRealtimeSync(onChange: () => void): () => void {
  if (isFirestoreQuotaLimited()) {
    return () => {};
  }

  let metaInitialized = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let unsubMeta: (() => void) | null = null;

  const triggerReload = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      onChange();
    }, 300);
  };

  try {
    unsubMeta = onSnapshot(
      doc(db, '_meta', 'sync'),
      () => {
        if (!metaInitialized) {
          metaInitialized = true;
          return;
        }
        triggerReload();
      },
      (err) => {
        if (isQuotaExceededError(err)) {
          markClientQuotaLimited();
          if (unsubMeta) {
            try { unsubMeta(); } catch {}
            unsubMeta = null;
          }
          return;
        }
        console.warn('Firestore _meta/sync realtime listener warning:', err?.message || err);
      }
    );
  } catch (err) {
    if (isQuotaExceededError(err)) {
      markClientQuotaLimited();
    }
  }

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    if (unsubMeta) {
      try { unsubMeta(); } catch {}
      unsubMeta = null;
    }
  };
}

export { firebaseConfig };
