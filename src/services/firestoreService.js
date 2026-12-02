import {
  doc,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
  collection,
  query,
  where,
  limit,
  onSnapshot,
} from 'firebase/firestore';
import bcrypt from 'bcryptjs';
import {
  db,
  firebaseConfig,
  OperationType,
  handleFirestoreError,
  isQuotaExceededError,
  isRetryableFirestoreError,
  isFirestoreQuotaLimited,
  isFirestoreFailoverActive,
  markClientQuotaLimited,
  clearFirestoreCooldown,
  recordFirestoreRead,
  recordFirestoreWrite,
  recordCacheHit,
  recordRetryAttempt,
  setStatusMonitor,
  translateFirebaseError,
  classifyFirebaseErrorCode,
} from './firebase';
import { cacheService } from './cacheService';
import { getThaiDateTime } from '../utils/thaiTime';
import {
  STANDARD_DEPARTMENTS,
  ROLE_PERMISSIONS,
  normalizeRole,
  inferRoleFromPosition,
  isAdminRole,
  isSuperAdminRole,
  isManagerRole,
} from '../types';

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 2000;
const DEFAULT_QUERY_LIMIT = 250;
const ATTENDANCE_QUERY_LIMIT = 300;
const AUDIT_QUERY_LIMIT = 200;
const BACKUP_QUERY_LIMIT = 60;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, ms = 9000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Firestore request timeout')), ms)),
  ]);
}

export async function withFirestoreRetry(operationFn, label = 'Firestore operation') {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await operationFn();
    } catch (err) {
      lastErr = err;
      if (isQuotaExceededError(err)) {
        markClientQuotaLimited();
        throw err;
      }
      if (classifyFirebaseErrorCode(err) === 'permission-denied') {
        throw err;
      }
      if (attempt < MAX_RETRIES && isRetryableFirestoreError(err)) {
        recordRetryAttempt();
        setStatusMonitor('retrying', `${label} (${attempt}/${MAX_RETRIES})`, attempt);
        await sleep(RETRY_DELAY_MS);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export function sanitizeForFirestore(obj) {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) {
    return obj.map((item) => sanitizeForFirestore(item));
  }
  if (typeof obj === 'object') {
    const clean = {};
    for (const [key, val] of Object.entries(obj)) {
      if (val !== undefined) {
        clean[key] = sanitizeForFirestore(val);
      }
    }
    return clean;
  }
  return obj;
}

function calculateDistanceMetersLocal(lat1, lon1, lat2, lon2) {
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

function buildBangkokTimestamp(dateStr, timeStr, fallbackIso) {
  try {
    const cleanDate = String(dateStr || '').trim();
    const cleanTime = String(timeStr || '').trim();
    const normalizedTime = cleanTime.length === 5 ? `${cleanTime}:00` : cleanTime;
    const candidate = new Date(`${cleanDate}T${normalizedTime}+07:00`);
    if (!Number.isNaN(candidate.getTime())) {
      return candidate.toISOString();
    }
  } catch {}
  return fallbackIso || new Date().toISOString();
}

export function normalizeIdentifierText(input) {
  const raw = String(input || '');
  const stripped = raw.replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '').trim().replace(/^@+/, '');
  try {
    return stripped.normalize('NFC');
  } catch {
    return stripped;
  }
}

export function normalizePasswordText(input) {
  const raw = String(input || '');
  const stripped = raw.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\u00A0/g, ' ').trim();
  try {
    return stripped.normalize('NFC');
  } catch {
    return stripped;
  }
}

function isBcryptHash(value) {
  return typeof value === 'string' && /^\$2[aby]\$\d{2}\$.{53}$/.test(value);
}

export function stripSensitiveUserFields(user) {
  if (!user) return user;
  const { password: _pw, passwordHash: _pwh, refresh_token: _rt, ...rest } = user;
  const role = normalizeRole(rest.role, rest.position);
  const isActive = rest.is_active !== undefined ? Boolean(rest.is_active) : rest.status !== 'inactive';
  const hasPassword = Boolean(!rest.passwordDisabled && user.passwordHash);
  return {
    ...rest,
    role,
    permissions: ROLE_PERMISSIONS[role] || ROLE_PERMISSIONS.ROLE_EMPLOYEE,
    status: isActive ? 'active' : 'inactive',
    is_active: isActive,
    account_locked: Boolean(rest.account_locked),
    login_attempt: Number.isFinite(Number(rest.login_attempt)) ? Number(rest.login_attempt) : 0,
    password_changed: rest.password_changed !== undefined ? Boolean(rest.password_changed) : true,
    hasPassword,
    passwordPolicy: hasPassword ? 'bcrypt-12' : 'disabled',
    passwordUpdatedAt: rest.passwordUpdatedAt || rest.updated_at || rest.updatedAt || '',
  };
}

function createAuthError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

const THAI_HONORIFIC_REGEX =
  /^(?:ว่าที่\s*ร\.ต\.|ว่าที่ร้อยตรี|ด\.ต\.|ร\.ต\.ต\.|ร\.ต\.ท\.|ร\.ต\.อ\.|พ\.ต\.ต\.|นายแพทย์|แพทย์หญิง|นางสาว|น\.ส\.|นาง|นาย|ด\.ช\.|ด\.ญ\.)\s*/u;

function stripThaiHonorific(name) {
  return String(name || '')
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, ' ')
    .trim()
    .replace(THAI_HONORIFIC_REGEX, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractFirstName(fullName) {
  const withoutParens = stripThaiHonorific(fullName).replace(/\([^)]*\)/g, '').trim();
  return (withoutParens.split(/\s+/)[0] || stripThaiHonorific(fullName) || 'user').trim();
}

const THAI_TRANSLIT_MAP = {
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

function generateAsciiUsername(fullName, position, employeeCode, takenUsernames) {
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

function matchesUserIdentifier(u, cleanIdentifier) {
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

function getCandidateUserDocIds(cleanIdentifier) {
  const lower = cleanIdentifier.toLowerCase();
  const compactNoParens = cleanIdentifier.replace(/\([^)]*\)/g, '').replace(/\s+/g, '').toLowerCase();
  const digits = cleanIdentifier.replace(/\D/g, '');
  const candidates = [];

  if (lower.startsWith('usr_')) candidates.push(cleanIdentifier);
  if (lower === 'กริชพิพัฒน์' || lower === 'kritpipat' || lower === 'adm-001' || lower === '03' || digits === '0947810499' || compactNoParens.includes('กริชพิพัฒน์')) {
    candidates.push('usr_admin');
  }
  if (lower === 'ศาตพร' || lower === 'sataporn' || lower === '01' || digits === '0822242932' || compactNoParens.includes('ศาตพร')) {
    candidates.push('usr_001_sataporn');
  }
  if (lower === 'อลีนา' || lower === 'aleena' || lower === '05' || digits === '0917126204' || compactNoParens.includes('อลีนา')) {
    candidates.push('usr_003_aleena');
  }
  return Array.from(new Set(candidates));
}

export async function bumpFirestoreSyncMeta() {
  if (isFirestoreFailoverActive()) return;
  try {
    await withTimeout(
      setDoc(doc(db, '_meta', 'sync'), {
        version: Date.now(),
        lastModified: new Date().toISOString(),
        source: 'client-firestore',
      }),
      5000
    );
    recordFirestoreWrite(1);
  } catch (e) {
    if (isQuotaExceededError(e)) {
      markClientQuotaLimited();
    }
  }
}

export async function authenticateWithFirestore(identifier, password) {
  const cleanIdentifier = normalizeIdentifierText(identifier);
  const lowerIdentifier = cleanIdentifier.toLowerCase();
  const cleanPassword = normalizePasswordText(password);

  if (isFirestoreFailoverActive()) {
    throw createAuthError(translateFirebaseError({ code: 'resource-exhausted' }), 'QUOTA_EXCEEDED');
  }

  let matched;
  let hitQuota = false;

  setStatusMonitor('reading', 'ตรวจสอบข้อมูลบัญชี');

  // 1. Targeted direct doc lookup for known/ID logins (1 read)
  const candidateDocIds = getCandidateUserDocIds(cleanIdentifier);
  for (const cid of candidateDocIds) {
    try {
      const snap = await withFirestoreRetry(() => withTimeout(getDoc(doc(db, 'users', cid)), 7000), 'อ่านข้อมูลผู้ใช้');
      recordFirestoreRead(1);
      if (snap.exists()) {
        const candidate = snap.data();
        if (matchesUserIdentifier(candidate, cleanIdentifier)) {
          matched = candidate;
          break;
        }
      }
    } catch (err) {
      if (isQuotaExceededError(err)) {
        markClientQuotaLimited();
        hitQuota = true;
        break;
      }
    }
  }

  // 2. Targeted indexed query with where() + limit(2) (no unconditional collection scan!)
  if (!matched && !hitQuota) {
    const queryCandidates = [
      { field: 'username', value: lowerIdentifier },
      { field: 'username', value: cleanIdentifier },
      { field: 'employeeCode', value: cleanIdentifier },
      { field: 'employeeCode', value: cleanIdentifier.toUpperCase() },
    ];

    for (const qSpec of queryCandidates) {
      if (!qSpec.value) continue;
      try {
        const qSnap = await withFirestoreRetry(
          () => withTimeout(getDocs(query(collection(db, 'users'), where(qSpec.field, '==', qSpec.value), limit(2))), 7000),
          'ค้นหาผู้ใช้'
        );
        recordFirestoreRead(Math.max(1, qSnap.size));
        if (!qSnap.empty) {
          qSnap.forEach((d) => {
            if (!matched) {
              const candidate = d.data();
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

  // 3. Bounded fallback query with limit(DEFAULT_QUERY_LIMIT) & status=='active'
  if (!matched && !hitQuota) {
    try {
      const snap = await withFirestoreRetry(
        () => withTimeout(getDocs(query(collection(db, 'users'), where('status', '==', 'active'), limit(DEFAULT_QUERY_LIMIT))), 8000),
        'ค้นหาผู้ใช้ในระบบ'
      );
      recordFirestoreRead(Math.max(1, snap.size));
      snap.forEach((d) => {
        if (!matched) {
          const u = d.data();
          if (matchesUserIdentifier(u, cleanIdentifier)) matched = u;
        }
      });
    } catch (err) {
      if (isQuotaExceededError(err)) {
        markClientQuotaLimited();
        hitQuota = true;
      }
    }
  }

  if (!matched) {
    if (hitQuota) {
      throw createAuthError(translateFirebaseError({ code: 'resource-exhausted' }), 'QUOTA_EXCEEDED');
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
    isPasswordValid = isBcryptHash(storedRaw)
      ? await bcrypt.compare(cleanPassword, storedRaw)
      : normalizePasswordText(storedRaw) === cleanPassword;
  }

  if (!isPasswordValid) {
    throw createAuthError('รหัสผ่านไม่ถูกต้อง', 'PASSWORD_INVALID');
  }
  if (matched.is_active === false || matched.status === 'inactive') {
    throw createAuthError('บัญชีผู้ใช้นี้ถูกระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบ', 'ACCOUNT_DISABLED');
  }

  setStatusMonitor('connected');
  return {
    user: stripSensitiveUserFields(matched),
    token: `fb_token_${matched.id}_${Date.now()}`,
    sessionTimeoutMs: 480 * 60 * 1000,
    requirePasswordChange: matched.password_changed === false,
  };
}

export async function verifyUserWithFirestore(userId) {
  const safeId = String(userId || '').trim();
  if (!safeId) return { checked: true, valid: false, user: null };
  if (isFirestoreFailoverActive()) return { checked: false, valid: true, user: null };

  try {
    const { data, fromCache } = await cacheService.getOrFetch(
      `user:${safeId}`,
      async () => {
        const snap = await withFirestoreRetry(() => withTimeout(getDoc(doc(db, 'users', safeId)), 6000), 'ตรวจสอบสิทธิ์ผู้ใช้');
        recordFirestoreRead(1);
        return snap.exists() ? snap.data() : null;
      },
      {
        onCacheHit: () => {
          recordCacheHit();
          setStatusMonitor('cache', 'ตรวจสอบสิทธิ์จาก Cache');
        },
      }
    );

    if (!data) return { checked: true, valid: false, user: null };
    if (data.is_active === false || data.status === 'inactive' || data.account_locked) {
      return { checked: true, valid: false, user: null };
    }
    if (!fromCache) setStatusMonitor('connected');
    return { checked: true, valid: true, user: stripSensitiveUserFields(data) };
  } catch (err) {
    if (isQuotaExceededError(err)) markClientQuotaLimited();
    return { checked: false, valid: true, user: null };
  }
}

export async function getAuthStatsFromFirestore() {
  if (isFirestoreFailoverActive()) return null;
  try {
    const { data, fromCache } = await cacheService.getOrFetch(
      'meta:sync',
      async () => {
        setStatusMonitor('reading', 'สถิติระบบ');
        const snap = await withFirestoreRetry(() => withTimeout(getDoc(doc(db, '_meta', 'sync')), 6000));
        recordFirestoreRead(1);
        if (!snap.exists()) return null;
        return snap.data();
      },
      {
        onCacheHit: () => {
          recordCacheHit();
          setStatusMonitor('cache', 'สถิติระบบ');
        },
      }
    );
    if (!fromCache && data) setStatusMonitor('connected');
    if (data?.counts) {
      return {
        userCount: Number(data.counts.users || 0),
        deptCount: Number(data.counts.departments || 0),
      };
    }
  } catch (err) {
    if (isQuotaExceededError(err)) markClientQuotaLimited();
  }
  return null;
}

/**
 * RBAC-scoped Users query with 5-min cache, single-flight coalescing, where(), and limit()
 */
export async function getUsersFromFirestore(options = {}) {
  if (isFirestoreFailoverActive()) return null;
  const {
    role = 'ROLE_ADMIN',
    departmentId = '',
    userId = '',
    forceRefresh = false,
    limitCount = DEFAULT_QUERY_LIMIT,
  } = options;

  const normRole = normalizeRole(role);
  const scopeKey = isAdminRole(normRole)
    ? `users:all:${limitCount}`
    : isManagerRole(normRole) && departmentId
    ? `users:dept:${departmentId}:${limitCount}`
    : userId
    ? `users:self:${userId}`
    : `users:all:${limitCount}`;

  try {
    const { data, fromCache } = await cacheService.getOrFetch(
      scopeKey,
      async () => {
        setStatusMonitor('reading', 'ข้อมูลผู้ใช้งาน');

        // Self-only read (1 document read instead of full collection)
        if (!isAdminRole(normRole) && !isManagerRole(normRole) && userId) {
          const singleSnap = await withFirestoreRetry(
            () => withTimeout(getDoc(doc(db, 'users', userId)), 7000),
            'โหลดข้อมูลผู้ใช้'
          );
          recordFirestoreRead(1);
          return singleSnap.exists() ? [stripSensitiveUserFields(singleSnap.data())] : [];
        }

        // Manager read: department-scoped query using where() + limit()
        const constraints = [];
        if (isManagerRole(normRole) && departmentId) {
          constraints.push(where('departmentId', '==', departmentId));
        } else {
          constraints.push(where('status', 'in', ['active', 'inactive']));
        }
        constraints.push(limit(Math.min(500, Math.max(1, limitCount))));

        const qSnap = await withFirestoreRetry(
          () => withTimeout(getDocs(query(collection(db, 'users'), ...constraints)), 8000),
          'โหลดรายชื่อบุคลากร'
        );
        recordFirestoreRead(Math.max(1, qSnap.size));
        const list = [];
        qSnap.forEach((d) => list.push(stripSensitiveUserFields(d.data())));
        return list;
      },
      {
        forceRefresh,
        onCacheHit: () => {
          recordCacheHit();
          setStatusMonitor('cache', 'รายชื่อบุคลากร (Cache 5 นาที)');
        },
      }
    );
    if (!fromCache) {
      clearFirestoreCooldown();
      setStatusMonitor('connected');
    }
    return data;
  } catch (err) {
    return handleFirestoreError(err, OperationType.LIST, 'users');
  }
}

export async function getUsersWithPasswordsFromFirestore(options = {}) {
  return getUsersFromFirestore(options);
}

export async function getDepartmentsFromFirestore(options = {}) {
  if (isFirestoreFailoverActive()) return null;
  const { forceRefresh = false, limitCount = 100 } = options;
  try {
    const { data, fromCache } = await cacheService.getOrFetch(
      `departments:all:${limitCount}`,
      async () => {
        setStatusMonitor('reading', 'ข้อมูลแผนก');
        const snap = await withFirestoreRetry(
          () => withTimeout(getDocs(query(collection(db, 'departments'), where('code', '!=', ''), limit(limitCount))), 7000),
          'โหลดข้อมูลแผนก'
        );
        recordFirestoreRead(Math.max(1, snap.size));
        const list = [];
        snap.forEach((d) => list.push(d.data()));
        return list;
      },
      {
        forceRefresh,
        onCacheHit: () => {
          recordCacheHit();
          setStatusMonitor('cache', 'ข้อมูลแผนก');
        },
      }
    );
    if (!fromCache) setStatusMonitor('connected');
    return data;
  } catch (err) {
    return handleFirestoreError(err, OperationType.LIST, 'departments');
  }
}

export async function getLocationsFromFirestore(options = {}) {
  if (isFirestoreFailoverActive()) return null;
  const { forceRefresh = false, limitCount = 100 } = options;
  try {
    const { data, fromCache } = await cacheService.getOrFetch(
      `locations:all:${limitCount}`,
      async () => {
        setStatusMonitor('reading', 'จุดปฏิบัติงาน');
        const snap = await withFirestoreRetry(
          () => withTimeout(getDocs(query(collection(db, 'locations'), where('isActive', 'in', [true, false]), limit(limitCount))), 7000),
          'โหลดจุดปฏิบัติงาน'
        );
        recordFirestoreRead(Math.max(1, snap.size));
        const list = [];
        snap.forEach((d) => list.push(d.data()));
        return list;
      },
      {
        forceRefresh,
        onCacheHit: () => {
          recordCacheHit();
          setStatusMonitor('cache', 'จุดปฏิบัติงาน');
        },
      }
    );
    if (!fromCache) setStatusMonitor('connected');
    return data;
  } catch (err) {
    return handleFirestoreError(err, OperationType.LIST, 'locations');
  }
}

/**
 * RBAC-scoped Attendance query with where(), limit(), and 5-min cache
 */
export async function getAttendanceFromFirestore(params = {}) {
  if (isFirestoreFailoverActive()) return null;
  const {
    userId,
    departmentId,
    role,
    actorRole,
    actorUserId,
    actorDepartmentId,
    type,
    startDate,
    endDate,
    forceRefresh = false,
    limitCount = ATTENDANCE_QUERY_LIMIT,
  } = params || {};

  const normActorRole = normalizeRole(actorRole || 'ROLE_ADMIN');
  const effectiveUserId = !isAdminRole(normActorRole) && !isManagerRole(normActorRole)
    ? actorUserId || userId
    : userId;
  const effectiveDepartmentId = isManagerRole(normActorRole)
    ? actorDepartmentId || departmentId
    : departmentId;

  const cacheKey = `attendance:${normActorRole}:${effectiveUserId || 'all'}:${effectiveDepartmentId || 'all'}:${type || 'all'}:${startDate || ''}:${endDate || ''}:${limitCount}`;

  try {
    const { data, fromCache } = await cacheService.getOrFetch(
      cacheKey,
      async () => {
        setStatusMonitor('reading', 'ข้อมูลการลงเวลา');
        const constraints = [];

        if (effectiveUserId) {
          constraints.push(where('userId', '==', effectiveUserId));
        } else if (effectiveDepartmentId) {
          constraints.push(where('departmentId', '==', effectiveDepartmentId));
        } else if (type && type !== 'all') {
          constraints.push(where('type', '==', type));
        } else {
          constraints.push(where('type', 'in', ['check_in', 'check_out']));
        }

        constraints.push(limit(Math.min(500, Math.max(1, limitCount))));

        const snap = await withFirestoreRetry(
          () => withTimeout(getDocs(query(collection(db, 'attendance'), ...constraints)), 9000),
          'โหลดประวัติลงเวลา'
        );
        recordFirestoreRead(Math.max(1, snap.size));

        let list = [];
        snap.forEach((d) => list.push(d.data()));

        if (effectiveUserId) list = list.filter((r) => r.userId === effectiveUserId);
        if (effectiveDepartmentId) list = list.filter((r) => r.departmentId === effectiveDepartmentId);
        if (role && role !== 'all') {
          const targetRole = normalizeRole(role);
          list = list.filter((r) => normalizeRole(r.userRole) === targetRole);
        }
        if (type && type !== 'all') list = list.filter((r) => r.type === type);
        if (startDate) list = list.filter((r) => r.date >= startDate);
        if (endDate) list = list.filter((r) => r.date <= endDate);

        list.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
        return list;
      },
      {
        forceRefresh,
        onCacheHit: () => {
          recordCacheHit();
          setStatusMonitor('cache', 'ประวัติลงเวลา (Cache 5 นาที)');
        },
      }
    );
    if (!fromCache) setStatusMonitor('connected');
    return data;
  } catch (err) {
    return handleFirestoreError(err, OperationType.LIST, 'attendance');
  }
}

export async function getSettingsFromFirestore(options = {}) {
  if (isFirestoreFailoverActive()) return null;
  const { forceRefresh = false } = options;
  try {
    const { data, fromCache } = await cacheService.getOrFetch(
      'settings:global',
      async () => {
        setStatusMonitor('reading', 'ตั้งค่าระบบ');
        const snap = await withFirestoreRetry(() => withTimeout(getDoc(doc(db, 'settings', 'global')), 6000));
        recordFirestoreRead(1);
        return snap.exists() ? snap.data() : null;
      },
      {
        forceRefresh,
        onCacheHit: () => {
          recordCacheHit();
          setStatusMonitor('cache', 'ตั้งค่าระบบ');
        },
      }
    );
    if (!fromCache) setStatusMonitor('connected');
    return data;
  } catch (err) {
    return handleFirestoreError(err, OperationType.GET, 'settings/global');
  }
}

export async function saveUserToFirestore(userData) {
  const path = userData.id ? `users/${userData.id}` : 'users';
  const opType = userData.id ? OperationType.UPDATE : OperationType.CREATE;
  try {
    const isUpdate = Boolean(userData.id);
    let existing;
    if (isUpdate) {
      const existingSnap = await withFirestoreRetry(() => withTimeout(getDoc(doc(db, 'users', userData.id)), 7000));
      recordFirestoreRead(1);
      if (!existingSnap.exists()) throw new Error('ไม่พบผู้ใช้งานในฐานข้อมูล');
      existing = existingSnap.data();
    }

    const cleanUsername = String(userData.username ?? existing?.username ?? '').trim();
    if (!cleanUsername) throw new Error('กรุณาระบุ Username');

    // Targeted duplicate check using where() + limit(2)
    const dupSnap = await withFirestoreRetry(
      () => withTimeout(getDocs(query(collection(db, 'users'), where('username', '==', cleanUsername.toLowerCase()), limit(2))), 7000)
    );
    recordFirestoreRead(Math.max(1, dupSnap.size));
    let duplicateUser = null;
    dupSnap.forEach((d) => {
      const u = d.data();
      if (u.id !== userData.id) duplicateUser = u;
    });
    if (duplicateUser) {
      throw new Error(`Username "${cleanUsername}" ถูกใช้งานแล้วโดย ${duplicateUser.fullName}`);
    }

    const depts = (await getDepartmentsFromFirestore()) || [];
    const locs = (await getLocationsFromFirestore()) || [];

    const targetDeptId = userData.departmentId ?? existing?.departmentId ?? 'dep_general';
    const matchedDept = depts.find((d) => d.id === targetDeptId) || STANDARD_DEPARTMENTS.find((d) => d.id === targetDeptId);

    const targetLocId = userData.assignedLocationId !== undefined ? String(userData.assignedLocationId || '').trim() : existing?.assignedLocationId || '';
    const matchedLoc = targetLocId ? locs.find((l) => l.id === targetLocId) : undefined;

    const userId = existing?.id || `usr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const suppliedPassword = userData.password !== undefined ? normalizePasswordText(userData.password) : '';
    let nextPasswordHash = existing?.passwordHash;
    if (suppliedPassword !== '') {
      nextPasswordHash = await bcrypt.hash(suppliedPassword, 12);
    } else if (!nextPasswordHash) {
      const defaultFallbackPw = cleanUsername.toLowerCase() === 'kritpipat' || existing?.id === 'usr_admin' ? 'Krit@2026' : '123456';
      nextPasswordHash = await bcrypt.hash(existing?.password ? normalizePasswordText(existing.password) : defaultFallbackPw, 12);
    }

    const nowIso = new Date().toISOString();
    const resolvedPosition = String(userData.position ?? existing?.position ?? 'เจ้าหน้าที่ทั่วไป').trim();
    const resolvedRole = inferRoleFromPosition(resolvedPosition, userData.role ?? existing?.role);
    const nextStatus = userData.status ?? existing?.status ?? 'active';

    const fullDoc = sanitizeForFirestore({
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
      password_changed: suppliedPassword !== '' ? true : existing?.password_changed ?? true,
      createdAt: existing?.createdAt || nowIso,
      created_at: existing?.created_at || existing?.createdAt || nowIso,
      updatedAt: nowIso,
      updated_at: nowIso,
    });

    await withFirestoreRetry(() => withTimeout(setDoc(doc(db, 'users', userId), fullDoc), 8000));
    recordFirestoreWrite(1);

    // Filtered attendance cascade using where('userId', '==', userId) + limit(200)
    if (existing) {
      const attSnap = await withFirestoreRetry(
        () => withTimeout(getDocs(query(collection(db, 'attendance'), where('userId', '==', userId), limit(200))), 8000)
      );
      recordFirestoreRead(Math.max(1, attSnap.size));
      const updates = [];
      attSnap.forEach((d) => {
        const rec = d.data();
        updates.push(
          withTimeout(
            setDoc(
              doc(db, 'attendance', rec.id),
              sanitizeForFirestore({
                ...rec,
                userName: fullDoc.fullName,
                userRole: fullDoc.role,
                departmentId: fullDoc.departmentId,
                departmentName: fullDoc.departmentName,
                updatedAt: nowIso,
              })
            ),
            6000
          )
        );
      });
      if (updates.length > 0) {
        await Promise.all(updates);
        recordFirestoreWrite(updates.length);
      }
    }

    cacheService.invalidateMany(['users:', 'user:', 'attendance:', 'meta:sync']);
    await bumpFirestoreSyncMeta();
    return stripSensitiveUserFields(fullDoc);
  } catch (err) {
    if (err instanceof Error && (err.message.includes('ถูกใช้งานแล้ว') || err.message.includes('กรุณาระบุ') || err.message.includes('ไม่พบผู้ใช้งาน'))) {
      throw err;
    }
    return handleFirestoreError(err, opType, path);
  }
}

export async function deleteUserFromFirestore(id) {
  const path = `users/${id}`;
  try {
    const snap = await withFirestoreRetry(() => withTimeout(getDoc(doc(db, 'users', id)), 6000));
    recordFirestoreRead(1);
    if (snap.exists() && isSuperAdminRole(snap.data()?.role)) {
      throw new Error('ไม่สามารถลบบัญชี Super Admin ได้');
    }
    await withFirestoreRetry(() => withTimeout(deleteDoc(doc(db, 'users', id)), 7000));
    recordFirestoreWrite(1);
    cacheService.invalidateMany(['users:', 'user:', 'meta:sync']);
    await bumpFirestoreSyncMeta();
  } catch (err) {
    if (err instanceof Error && (err.message.includes('ผู้ดูแลระบบหลัก') || err.message.includes('Super Admin'))) {
      throw err;
    }
    return handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function resetUserPasswordInFirestore(id, newPassword) {
  const path = `users/${id}`;
  try {
    const snap = await withFirestoreRetry(() => withTimeout(getDoc(doc(db, 'users', id)), 6000));
    recordFirestoreRead(1);
    if (!snap.exists()) throw new Error('ไม่พบผู้ใช้งานในระบบ');
    const existingData = snap.data();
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
    await withFirestoreRetry(() => withTimeout(setDoc(doc(db, 'users', id), updated), 7000));
    recordFirestoreWrite(1);
    cacheService.invalidateMany(['users:', 'user:']);
    await bumpFirestoreSyncMeta();
  } catch (err) {
    if (err instanceof Error && err.message.includes('ไม่พบผู้ใช้งาน')) throw err;
    return handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function batchImportUsersToFirestore(incomingUsers) {
  try {
    const existingUsers = (await getUsersFromFirestore({ forceRefresh: true, limitCount: 300 })) || [];
    const depts = (await getDepartmentsFromFirestore()) || [];

    let importedCount = 0;
    let updatedCount = 0;
    const nowIso = new Date().toISOString();
    const takenUsernames = new Set(existingUsers.map((ex) => normalizeIdentifierText(ex.username).toLowerCase()).filter(Boolean));

    for (const u of incomingUsers) {
      if (!u.fullName) continue;
      const rawUname = u.username ? normalizeIdentifierText(u.username).toLowerCase() : '';
      const existing = existingUsers.find(
        (ex) => (u.id && ex.id === u.id) || (rawUname && normalizeIdentifierText(ex.username).toLowerCase() === rawUname)
      );
      const targetPosition = u.position !== undefined ? String(u.position).trim() : existing?.position || 'เจ้าหน้าที่ทั่วไป';
      const resolvedRole = inferRoleFromPosition(targetPosition, u.role || existing?.role);
      const isSuperBatch =
        resolvedRole === 'ROLE_SUPER_ADMIN' ||
        existing?.id === 'usr_admin' ||
        String(u.fullName || '').includes('กริชพิพัฒน์') ||
        rawUname === 'kritpipat';
      const cleanUname =
        rawUname ||
        existing?.username ||
        (isSuperBatch ? 'kritpipat' : generateAsciiUsername(String(u.fullName), targetPosition, u.employeeCode, takenUsernames));
      const deptId = u.departmentId || existing?.departmentId || 'dep_ems_rescue';
      const dept = depts.find((d) => d.id === deptId) || STANDARD_DEPARTMENTS.find((d) => d.id === deptId);
      const cleanInputPw = u.password !== undefined ? normalizePasswordText(u.password) : '';
      const defaultBatchPw = isSuperBatch ? 'Krit@2026' : '123456';

      if (existing) {
        const nextHash = cleanInputPw !== '' ? await bcrypt.hash(cleanInputPw, 12) : await bcrypt.hash(defaultBatchPw, 12);
        const updatedDoc = sanitizeForFirestore({
          ...existing,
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
        await withFirestoreRetry(() => withTimeout(setDoc(doc(db, 'users', existing.id), updatedDoc), 6000));
        recordFirestoreWrite(1);
        updatedCount++;
      } else {
        const newId = u.id || `usr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const passwordHash = await bcrypt.hash(cleanInputPw || defaultBatchPw, 12);
        const newDoc = sanitizeForFirestore({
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
        await withFirestoreRetry(() => withTimeout(setDoc(doc(db, 'users', newId), newDoc), 6000));
        recordFirestoreWrite(1);
        existingUsers.push(newDoc);
        importedCount++;
      }
    }

    cacheService.invalidateMany(['users:', 'user:', 'meta:sync']);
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

export async function saveDepartmentToFirestore(deptData) {
  const path = deptData.id ? `departments/${deptData.id}` : 'departments';
  try {
    let existing;
    if (deptData.id) {
      const snap = await withFirestoreRetry(() => withTimeout(getDoc(doc(db, 'departments', deptData.id)), 6000));
      recordFirestoreRead(1);
      if (snap.exists()) existing = snap.data();
      else {
        const std = STANDARD_DEPARTMENTS.find((s) => s.id === deptData.id);
        if (std) existing = { ...std, lineNotifyToken: '', notifyOnCheckIn: true, notifyOnCheckOut: true };
      }
    }
    const finalName = String(deptData.name ?? existing?.name ?? '').trim();
    const finalCode = String(deptData.code ?? existing?.code ?? '').trim().toUpperCase();
    if (!finalName || !finalCode) throw new Error('กรุณาระบุชื่อและรหัสแผนก');

    const nowIso = new Date().toISOString();
    const deptId = existing?.id || deptData.id || `dep_${Date.now()}`;
    const savedDept = sanitizeForFirestore({
      id: deptId,
      name: finalName,
      code: finalCode,
      color: deptData.color ?? existing?.color ?? '#0284c7',
      description: deptData.description !== undefined ? deptData.description : existing?.description || '',
      lineNotifyToken: deptData.lineNotifyToken !== undefined ? String(deptData.lineNotifyToken || '').trim() : existing?.lineNotifyToken || '',
      notifyOnCheckIn: deptData.notifyOnCheckIn !== undefined ? deptData.notifyOnCheckIn : existing?.notifyOnCheckIn ?? true,
      notifyOnCheckOut: deptData.notifyOnCheckOut !== undefined ? deptData.notifyOnCheckOut : existing?.notifyOnCheckOut ?? true,
      updatedAt: nowIso,
    });

    await withFirestoreRetry(() => withTimeout(setDoc(doc(db, 'departments', deptId), savedDept), 7000));
    recordFirestoreWrite(1);

    if (existing && existing.name !== savedDept.name) {
      const [usersSnap, locsSnap, attSnap] = await Promise.all([
        withTimeout(getDocs(query(collection(db, 'users'), where('departmentId', '==', deptId), limit(250))), 7000),
        withTimeout(getDocs(query(collection(db, 'locations'), where('departmentId', '==', deptId), limit(100))), 7000),
        withTimeout(getDocs(query(collection(db, 'attendance'), where('departmentId', '==', deptId), limit(250))), 7000),
      ]);
      recordFirestoreRead(Math.max(1, usersSnap.size) + Math.max(1, locsSnap.size) + Math.max(1, attSnap.size));
      const tasks = [];
      usersSnap.forEach((d) => {
        const u = d.data();
        tasks.push(withTimeout(setDoc(doc(db, 'users', u.id), sanitizeForFirestore({ ...u, departmentName: savedDept.name, updatedAt: nowIso })), 6000));
      });
      locsSnap.forEach((d) => {
        const l = d.data();
        tasks.push(withTimeout(setDoc(doc(db, 'locations', l.id), sanitizeForFirestore({ ...l, departmentName: savedDept.name, updatedAt: nowIso })), 6000));
      });
      attSnap.forEach((d) => {
        const a = d.data();
        tasks.push(withTimeout(setDoc(doc(db, 'attendance', a.id), sanitizeForFirestore({ ...a, departmentName: savedDept.name, updatedAt: nowIso })), 6000));
      });
      if (tasks.length > 0) {
        await Promise.all(tasks);
        recordFirestoreWrite(tasks.length);
      }
    }

    cacheService.invalidateMany(['departments:', 'users:', 'locations:', 'attendance:', 'meta:sync']);
    await bumpFirestoreSyncMeta();
    return savedDept;
  } catch (err) {
    if (err instanceof Error && err.message.includes('กรุณาระบุชื่อ')) throw err;
    return handleFirestoreError(err, deptData.id ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteDepartmentFromFirestore(id) {
  const path = `departments/${id}`;
  try {
    const usersSnap = await withFirestoreRetry(
      () => withTimeout(getDocs(query(collection(db, 'users'), where('departmentId', '==', id), limit(1))), 7000)
    );
    recordFirestoreRead(1);
    if (!usersSnap.empty) throw new Error('ไม่สามารถลบแผนกที่มีผู้ใช้งานสังกัดอยู่ได้');
    await withFirestoreRetry(() => withTimeout(deleteDoc(doc(db, 'departments', id)), 7000));
    recordFirestoreWrite(1);
    cacheService.invalidateMany(['departments:', 'meta:sync']);
    await bumpFirestoreSyncMeta();
  } catch (err) {
    if (err instanceof Error && err.message.includes('ไม่สามารถลบแผนก')) throw err;
    return handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function saveLocationToFirestore(locData) {
  const path = locData.id ? `locations/${locData.id}` : 'locations';
  try {
    const [depts, existingSnap] = await Promise.all([
      getDepartmentsFromFirestore(),
      locData.id ? withTimeout(getDoc(doc(db, 'locations', locData.id)), 6000) : Promise.resolve(null),
    ]);
    if (existingSnap) recordFirestoreRead(1);
    const existing = existingSnap && existingSnap.exists() ? existingSnap.data() : undefined;

    const finalDeptId = locData.departmentId ?? existing?.departmentId ?? 'all';
    const matchedDept = (depts || []).find((d) => d.id === finalDeptId);

    const nowIso = new Date().toISOString();
    const locId = existing?.id || locData.id || `loc_${Date.now()}`;
    const savedLoc = sanitizeForFirestore({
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

    await withFirestoreRetry(() => withTimeout(setDoc(doc(db, 'locations', locId), savedLoc), 7000));
    recordFirestoreWrite(1);

    if (existing && existing.name !== savedLoc.name) {
      const [usersSnap, attSnap] = await Promise.all([
        withTimeout(getDocs(query(collection(db, 'users'), where('assignedLocationId', '==', locId), limit(250))), 7000),
        withTimeout(getDocs(query(collection(db, 'attendance'), where('workLocationId', '==', locId), limit(250))), 7000),
      ]);
      recordFirestoreRead(Math.max(1, usersSnap.size) + Math.max(1, attSnap.size));
      const tasks = [];
      usersSnap.forEach((d) => {
        const u = d.data();
        tasks.push(withTimeout(setDoc(doc(db, 'users', u.id), sanitizeForFirestore({ ...u, assignedLocationName: savedLoc.name, updatedAt: nowIso })), 6000));
      });
      attSnap.forEach((d) => {
        const a = d.data();
        tasks.push(withTimeout(setDoc(doc(db, 'attendance', a.id), sanitizeForFirestore({ ...a, workLocationName: savedLoc.name, updatedAt: nowIso })), 6000));
      });
      if (tasks.length > 0) {
        await Promise.all(tasks);
        recordFirestoreWrite(tasks.length);
      }
    }

    cacheService.invalidateMany(['locations:', 'users:', 'attendance:', 'meta:sync']);
    await bumpFirestoreSyncMeta();
    return savedLoc;
  } catch (err) {
    return handleFirestoreError(err, locData.id ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

export async function deleteLocationFromFirestore(id) {
  const path = `locations/${id}`;
  try {
    const nowIso = new Date().toISOString();
    await withFirestoreRetry(() => withTimeout(deleteDoc(doc(db, 'locations', id)), 7000));
    recordFirestoreWrite(1);

    const usersSnap = await withTimeout(getDocs(query(collection(db, 'users'), where('assignedLocationId', '==', id), limit(250))), 7000);
    recordFirestoreRead(Math.max(1, usersSnap.size));
    const updates = [];
    usersSnap.forEach((d) => {
      const u = d.data();
      updates.push(
        withTimeout(setDoc(doc(db, 'users', u.id), sanitizeForFirestore({ ...u, assignedLocationId: '', assignedLocationName: '', updatedAt: nowIso })), 6000)
      );
    });
    if (updates.length > 0) {
      await Promise.all(updates);
      recordFirestoreWrite(updates.length);
    }
    cacheService.invalidateMany(['locations:', 'users:', 'meta:sync']);
    await bumpFirestoreSyncMeta();
  } catch (err) {
    return handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function updateAttendanceInFirestore(id, updates) {
  const path = `attendance/${id}`;
  try {
    const snap = await withFirestoreRetry(() => withTimeout(getDoc(doc(db, 'attendance', id)), 6000));
    recordFirestoreRead(1);
    if (!snap.exists()) throw new Error('ไม่พบรายการลงเวลาที่ต้องการแก้ไข');
    const existing = snap.data();

    let nextUserId = updates.userId ?? existing.userId;
    let nextUserName = updates.userName ?? existing.userName;
    let nextUserRole = updates.userRole ?? existing.userRole;
    let nextDepartmentId = updates.departmentId ?? existing.departmentId;
    let nextDepartmentName = updates.departmentName ?? existing.departmentName;

    if (updates.userId && updates.userId !== existing.userId) {
      const userSnap = await withTimeout(getDoc(doc(db, 'users', updates.userId)), 6000);
      recordFirestoreRead(1);
      if (userSnap.exists()) {
        const u = userSnap.data();
        nextUserId = u.id;
        nextUserName = updates.userName || u.fullName;
        nextUserRole = updates.userRole || u.role;
        nextDepartmentId = updates.departmentId || u.departmentId;
        nextDepartmentName = updates.departmentName || u.departmentName;
      }
    }

    if (updates.departmentId && updates.departmentId !== existing.departmentId && !updates.departmentName) {
      const deptSnap = await withTimeout(getDoc(doc(db, 'departments', updates.departmentId)), 6000);
      recordFirestoreRead(1);
      if (deptSnap.exists()) nextDepartmentName = deptSnap.data().name;
    }

    let nextWorkLocationId = updates.workLocationId !== undefined ? updates.workLocationId : existing.workLocationId;
    let nextWorkLocationName = updates.workLocationName !== undefined ? updates.workLocationName : existing.workLocationName;
    let nextLocationName = updates.locationName !== undefined ? updates.locationName : existing.locationName;
    let nextLat = updates.latitude !== undefined ? Number(updates.latitude) : existing.latitude;
    let nextLng = updates.longitude !== undefined ? Number(updates.longitude) : existing.longitude;
    let nextDistance = existing.distanceFromLocationMeters;
    let nextWithin = existing.isWithinGeofence;

    if (nextWorkLocationId) {
      const locSnap = await withTimeout(getDoc(doc(db, 'locations', nextWorkLocationId)), 6000);
      recordFirestoreRead(1);
      if (locSnap.exists()) {
        const loc = locSnap.data();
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

    const updatedRecord = sanitizeForFirestore({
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

    await withFirestoreRetry(() => withTimeout(setDoc(doc(db, 'attendance', id), updatedRecord), 8000));
    recordFirestoreWrite(1);
    cacheService.invalidateMany(['attendance:', 'meta:sync']);
    await bumpFirestoreSyncMeta();
    return updatedRecord;
  } catch (err) {
    if (err instanceof Error && err.message.includes('ไม่พบรายการลงเวลา')) throw err;
    return handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteAttendanceFromFirestore(id) {
  const path = `attendance/${id}`;
  try {
    await withFirestoreRetry(() => withTimeout(deleteDoc(doc(db, 'attendance', id)), 7000));
    recordFirestoreWrite(1);
    cacheService.invalidateMany(['attendance:', 'meta:sync']);
    await bumpFirestoreSyncMeta();
  } catch (err) {
    return handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function cleanDemoAttendanceInFirestore() {
  try {
    const snap = await withFirestoreRetry(
      () => withTimeout(getDocs(query(collection(db, 'attendance'), where('userId', '==', 'usr_somchai'), limit(100))), 8000)
    );
    recordFirestoreRead(Math.max(1, snap.size));
    const deletes = [];
    snap.forEach((d) => {
      deletes.push(withTimeout(deleteDoc(doc(db, 'attendance', d.id)), 6000));
    });
    if (deletes.length > 0) {
      await Promise.all(deletes);
      recordFirestoreWrite(deletes.length);
      cacheService.invalidateMany(['attendance:', 'meta:sync']);
      await bumpFirestoreSyncMeta();
    }
    return {
      message: `ลบข้อมูลตัวอย่าง/ทดสอบเรียบร้อยแล้ว ${deletes.length} รายการ`,
      removedCount: deletes.length,
      currentCount: 0,
    };
  } catch (err) {
    return handleFirestoreError(err, OperationType.DELETE, 'attendance');
  }
}

export async function updateSettingsInFirestore(settings) {
  const path = 'settings/global';
  try {
    const snap = await withFirestoreRetry(() => withTimeout(getDoc(doc(db, 'settings', 'global')), 6000));
    recordFirestoreRead(1);
    const existing = snap.exists()
      ? snap.data()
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

    const merged = sanitizeForFirestore({
      ...existing,
      ...settings,
      updatedAt: new Date().toISOString(),
    });
    await withFirestoreRetry(() => withTimeout(setDoc(doc(db, 'settings', 'global'), merged), 7000));
    recordFirestoreWrite(1);
    cacheService.invalidateMany(['settings:', 'meta:sync']);
    await bumpFirestoreSyncMeta();
    return merged;
  } catch (err) {
    return handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function ensureFirestoreSafePhoto(photoDataUrl, maxChars = 650000) {
  if (!photoDataUrl || typeof photoDataUrl !== 'string') return '';
  if (photoDataUrl.length <= maxChars) return photoDataUrl;
  if (typeof document === 'undefined' || typeof Image === 'undefined') return photoDataUrl;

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
          if (result.length > maxChars) result = canvas.toDataURL('image/jpeg', 0.68);
          if (result.length > maxChars) result = canvas.toDataURL('image/jpeg', 0.55);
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

export async function saveAttendanceRecordToFirestore(record) {
  if (isFirestoreFailoverActive()) throw new Error('Firestore cooldown active');
  const path = `attendance/${record.id}`;
  try {
    const safePhoto = await ensureFirestoreSafePhoto(record.photo);
    const cleanRecord = sanitizeForFirestore({ ...record, photo: safePhoto });
    await withFirestoreRetry(() => withTimeout(setDoc(doc(db, 'attendance', cleanRecord.id), cleanRecord), 10000));
    recordFirestoreWrite(1);
    cacheService.invalidateMany(['attendance:', 'meta:sync']);
    await bumpFirestoreSyncMeta();
    return cleanRecord;
  } catch (err) {
    return handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function createAttendanceInFirestore(payload) {
  if (isFirestoreFailoverActive()) throw new Error('Firestore cooldown active');
  const path = 'attendance';
  try {
    const userSnap = await withFirestoreRetry(() => withTimeout(getDoc(doc(db, 'users', String(payload.userId))), 6000));
    recordFirestoreRead(1);
    if (!userSnap.exists()) throw new Error('ไม่พบผู้ใช้งานนี้ในระบบ');
    const targetUser = userSnap.data();

    const locs = (await getLocationsFromFirestore()) || [];
    const now = payload.customTimestamp ? new Date(payload.customTimestamp) : new Date();
    const thai = getThaiDateTime(now);
    const recordLat = Number(payload.latitude) || 13.5781067;
    const recordLon = Number(payload.longitude) || 100.594069;

    const mandatoryFallback = {
      id: 'loc_bualuang_hq',
      name: 'มูลนิธิร่วมกุศล สมุทรปราการ (ศูนย์วิทยุบัวหลวง กู้ชีพกู้ภัย)',
      code: 'LOC-BUALUANG-HQ',
      latitude: 13.5781067,
      longitude: 100.594069,
      radiusMeters: 200,
    };
    const matchedLoc = locs.find((l) => l.id === payload.workLocationId) || locs.find((l) => l.id === 'loc_bualuang_hq') || mandatoryFallback;
    const calculatedDistance = calculateDistanceMetersLocal(recordLat, recordLon, matchedLoc.latitude, matchedLoc.longitude);
    const isWithinGeofence = calculatedDistance <= (matchedLoc.radiusMeters || 200);

    let deviceOs = 'desktop';
    if (typeof navigator !== 'undefined') {
      if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) deviceOs = 'ios';
      else if (/Android/i.test(navigator.userAgent)) deviceOs = 'android';
    }

    const safePhoto = await ensureFirestoreSafePhoto(payload.photo);
    const recordId = `att_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const newRecord = sanitizeForFirestore({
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
      locationName: payload.locationName || matchedLoc.name,
      workLocationId: matchedLoc.id,
      workLocationName: matchedLoc.name,
      isWithinGeofence,
      distanceFromLocationMeters: calculatedDistance,
      deviceOs,
      note: payload.note ? String(payload.note).trim() : '',
      isOfflineRecord: false,
      lineNotificationStatus: 'simulated',
      lineTargetDepartment: targetUser.departmentName,
    });

    await withFirestoreRetry(() => withTimeout(setDoc(doc(db, 'attendance', recordId), newRecord), 10000));
    recordFirestoreWrite(1);
    cacheService.invalidateMany(['attendance:', 'meta:sync']);
    await bumpFirestoreSyncMeta();
    return newRecord;
  } catch (err) {
    if (err instanceof Error && err.message.includes('ไม่พบผู้ใช้งานนี้ในระบบ')) throw err;
    return handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function syncAttendanceBatchToFirestore(records) {
  if (!Array.isArray(records) || records.length === 0) return [];
  if (isFirestoreFailoverActive()) throw new Error('Firestore cooldown active');
  const path = 'attendance/batch';
  try {
    const savedRecords = [];
    for (const rec of records) {
      const recordId = rec.id || `att_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      const existingSnap = await withTimeout(getDoc(doc(db, 'attendance', recordId)), 6000).catch(() => null);
      recordFirestoreRead(1);
      if (existingSnap && existingSnap.exists()) {
        savedRecords.push(existingSnap.data());
        continue;
      }
      const safePhoto = await ensureFirestoreSafePhoto(rec.photo);
      const cleanRec = sanitizeForFirestore({
        ...rec,
        id: recordId,
        photo: safePhoto,
        isOfflineRecord: true,
        syncedAt: new Date().toISOString(),
        lineNotificationStatus: rec.lineNotificationStatus || 'simulated',
      });
      await withTimeout(setDoc(doc(db, 'attendance', recordId), cleanRec), 10000);
      recordFirestoreWrite(1);
      savedRecords.push(cleanRec);
    }
    if (savedRecords.length > 0) {
      cacheService.invalidateMany(['attendance:', 'meta:sync']);
      await bumpFirestoreSyncMeta();
    }
    return savedRecords;
  } catch (err) {
    return handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function writeAuditLogToFirestore(entry) {
  if (isFirestoreFailoverActive()) return false;
  try {
    const id = entry.id || `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const payload = sanitizeForFirestore({
      ...entry,
      id,
      timestamp: entry.timestamp || new Date().toISOString(),
      status: entry.status === 'failure' ? 'failure' : 'success',
    });
    await withTimeout(setDoc(doc(db, 'audit_logs', id), payload), 6000);
    recordFirestoreWrite(1);
    cacheService.invalidate('audit_logs:');
    return true;
  } catch {
    return false;
  }
}

export async function getAuditLogsFromFirestore(params = {}) {
  if (isFirestoreFailoverActive()) return null;
  const maxLimit = Math.min(250, Math.max(1, Number(params.limit) || AUDIT_QUERY_LIMIT));
  const action = params.action && params.action !== 'all' ? String(params.action) : '';
  const cacheKey = `audit_logs:${action || 'all'}:${maxLimit}`;
  try {
    const { data } = await cacheService.getOrFetch(
      cacheKey,
      async () => {
        const constraints = action
          ? [where('action', '==', action), limit(maxLimit)]
          : [where('status', 'in', ['success', 'failure']), limit(maxLimit)];
        const snap = await withTimeout(getDocs(query(collection(db, 'audit_logs'), ...constraints)), 7000);
        recordFirestoreRead(Math.max(1, snap.size));
        const rows = [];
        snap.forEach((d) => rows.push(d.data()));
        rows.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
        return rows;
      },
      {
        onCacheHit: () => recordCacheHit(),
      }
    );
    return data;
  } catch (err) {
    if (isQuotaExceededError(err)) markClientQuotaLimited();
    return null;
  }
}

export async function writeSystemBackupToFirestore(snapshotId, payload) {
  if (isFirestoreFailoverActive()) return false;
  try {
    const cleanDoc = sanitizeForFirestore({
      id: snapshotId,
      title: payload.title || 'Smart Time Daily System Backup',
      type: payload.backupType || 'daily',
      thaiDate: payload.thaiDate || getThaiDateTime().dateStr,
      createdAt: payload.timestamp || new Date().toISOString(),
      counts: payload.counts || { users: 0, departments: 0, locations: 0, attendance: 0 },
      projectId: firebaseConfig.projectId || 'smart-time-ca6f9',
      databaseId: firebaseConfig.firestoreDatabaseId || 'default',
    });
    await withTimeout(setDoc(doc(db, 'system_backup', snapshotId), cleanDoc), 8000);
    recordFirestoreWrite(1);
    cacheService.invalidate('system_backup:');
    return true;
  } catch {
    return false;
  }
}

export async function getSystemBackupsFromFirestore(limitCount = BACKUP_QUERY_LIMIT) {
  if (isFirestoreFailoverActive()) return null;
  try {
    const { data } = await cacheService.getOrFetch(
      `system_backup:list:${limitCount}`,
      async () => {
        const snap = await withTimeout(
          getDocs(query(collection(db, 'system_backup'), where('type', 'in', ['daily', 'manual', 'snapshot']), limit(limitCount))),
          7000
        );
        recordFirestoreRead(Math.max(1, snap.size));
        const list = [];
        snap.forEach((d) => list.push(d.data()));
        list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        return list;
      },
      { onCacheHit: () => recordCacheHit() }
    );
    return data;
  } catch {
    return null;
  }
}

export async function getSyncMetaFromFirestore() {
  if (isFirestoreFailoverActive()) return null;
  try {
    const { data } = await cacheService.getOrFetch(
      'meta:sync_meta',
      async () => {
        const snap = await withTimeout(getDoc(doc(db, '_meta', 'sync')), 5000);
        recordFirestoreRead(1);
        if (!snap.exists()) return null;
        return snap.data();
      },
      { ttlMs: 30000, onCacheHit: () => recordCacheHit() }
    );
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
    if (isQuotaExceededError(err)) markClientQuotaLimited();
    return null;
  }
}

/**
 * Lightweight single-document realtime sync listener (never listens to full collections).
 * Auto-tears down on quota or permission errors to prevent read spikes.
 */
export function subscribeToFirestoreRealtimeSync(onChange) {
  if (isFirestoreFailoverActive()) {
    return () => {};
  }

  let metaInitialized = false;
  let debounceTimer = null;
  let unsubMeta = null;

  const triggerReload = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      cacheService.invalidateMany(['meta:', 'users:', 'attendance:', 'departments:', 'locations:']);
      onChange();
    }, 1500);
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
        const code = classifyFirebaseErrorCode(err);
        if (code === 'resource-exhausted') markClientQuotaLimited();
        if (unsubMeta) {
          try { unsubMeta(); } catch {}
          unsubMeta = null;
        }
      }
    );
  } catch (err) {
    if (isQuotaExceededError(err)) markClientQuotaLimited();
  }

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    if (unsubMeta) {
      try { unsubMeta(); } catch {}
      unsubMeta = null;
    }
  };
}
