import { ROLE_PERMISSIONS, normalizeRole } from '../types';
import {
  apiService,
  BackendValidationError,
  clearAuthTokens,
  getAuthToken,
  getRefreshToken,
  getRememberMePreference,
  isOnline,
  setAuthTokens,
  setRememberedUsername,
  refreshAccessTokenSingleFlight,
} from './apiService';
import { cacheService } from './cacheService';
import {
  authenticateWithFirestore,
  verifyUserWithFirestore,
  getAuthStatsFromFirestore,
  normalizeIdentifierText,
  normalizePasswordText,
} from './firestoreService';
import { setStatusMonitor, translateFirebaseError, isFirestoreQuotaLimited } from './firebase';
import { auditService } from './auditService';

let memoryUser = null;

export function parseJwtPayload(token) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const jsonStr = decodeURIComponent(
      atob(padded)
        .split('')
        .map((c) => `%${('00' + c.charCodeAt(0).toString(16)).slice(-2)}`)
        .join('')
    );
    return JSON.parse(jsonStr);
  } catch {
    return null;
  }
}

export function isTokenExpired(token, skewSeconds = 15) {
  if (!token || token.startsWith('fb_token_')) return false;
  const payload = parseJwtPayload(token);
  if (!payload || typeof payload.exp !== 'number') return false;
  return Date.now() >= (payload.exp - skewSeconds) * 1000;
}

export function buildOfflineUserFromToken(token) {
  if (!token) return null;
  if (token.startsWith('fb_token_')) {
    const parts = token.split('_');
    const userId = parts.length >= 4 ? parts.slice(2, -1).join('_') : '';
    if (!userId) return null;
    const isSuper = userId === 'usr_admin';
    const isAdmin = isSuper || userId === 'usr_001_sataporn' || userId === 'usr_003_aleena';
    const role = isSuper ? 'ROLE_SUPER_ADMIN' : isAdmin ? 'ROLE_ADMIN' : 'ROLE_EMPLOYEE';
    return {
      id: userId,
      username: isSuper ? 'kritpipat' : userId,
      fullName: isAdmin ? 'ผู้ดูแลระบบ (ออฟไลน์)' : 'ผู้ใช้งาน (ออฟไลน์)',
      role,
      permissions: ROLE_PERMISSIONS[role],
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
  const role = normalizeRole(payload.role);
  return {
    id: payload.sub,
    username: payload.username || payload.sub,
    fullName: payload.username || 'ผู้ใช้งาน',
    role,
    permissions: ROLE_PERMISSIONS[role],
    departmentId: 'dep_general',
    departmentName: 'ทั่วไป',
    position: '',
    phoneNumber: '',
    employeeCode: '',
    status: 'active',
    createdAt: '',
  };
}

export const authService = {
  getCurrentUser() {
    if (memoryUser) return memoryUser;
    const token = getAuthToken();
    if (token && !isTokenExpired(token)) {
      return buildOfflineUserFromToken(token);
    }
    return null;
  },

  setCurrentUser(user) {
    memoryUser = user || null;
    if (!user) {
      clearAuthTokens();
    }
  },

  async getAuthStatus() {
    if (isOnline()) {
      try {
        const res = await apiService.freshFetch('/api/auth/status');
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

  async getAdminAccounts() {
    if (!isOnline()) return [];
    try {
      const res = await apiService.freshFetch('/api/auth/admin-accounts');
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = await res.json();
        return Array.isArray(data) ? data : [];
      }
    } catch {}
    return [];
  },

  async verifyToken() {
    const token = getAuthToken();
    if (!token) return { valid: false, user: null };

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
        setStatusMonitor('offline', 'ใช้งานโหมดออฟไลน์');
        return { valid: true, user: offlineUser };
      }
      return { valid: false, user: null };
    }

    if (token.startsWith('fb_token_')) {
      const fbBase = buildOfflineUserFromToken(token);
      if (fbBase?.id) {
        const verified = await verifyUserWithFirestore(fbBase.id);
        if (verified.checked && !verified.valid) {
          clearAuthTokens();
          memoryUser = null;
          return { valid: false, user: null, expired: true };
        }
        const resolvedUser = verified.user || fbBase;
        memoryUser = resolvedUser;
        return { valid: true, user: resolvedUser };
      }
    }

    if (isTokenExpired(token, 10) && getRefreshToken()) {
      const refreshed = await refreshAccessTokenSingleFlight();
      if (refreshed?.user) {
        memoryUser = refreshed.user;
        return { valid: true, user: refreshed.user, sessionTimeoutMs: refreshed.sessionTimeoutMs };
      }
    }

    try {
      const res = await apiService.freshFetch('/api/auth/verify');
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = await res.json();
        if (data?.valid && data?.user) {
          memoryUser = data.user;
          setStatusMonitor('connected');
          return {
            valid: true,
            user: data.user,
            sessionTimeoutMs: data.sessionTimeoutMs,
          };
        }
      }
      if (res.status === 401) {
        clearAuthTokens();
        memoryUser = null;
        return { valid: false, user: null, expired: true };
      }
    } catch {
      const fallbackUser = memoryUser || buildOfflineUserFromToken(token);
      if (fallbackUser) return { valid: true, user: fallbackUser };
    }

    return { valid: false, user: null };
  },

  async refreshAuthToken() {
    const res = await refreshAccessTokenSingleFlight();
    if (res?.user) {
      memoryUser = res.user;
    }
    return res;
  },

  async login(username, password, rememberMe = true) {
    const cleanUsername = normalizeIdentifierText(username);
    const cleanPassword = normalizePasswordText(password);

    if (!cleanUsername || !cleanPassword) {
      throw new Error('กรุณากรอก Username และ Password');
    }

    setStatusMonitor('connecting', 'กำลังตรวจสอบสิทธิ์เข้าสู่ระบบ');

    let serverDownOrUnavailable = false;
    let lastServerMessage = '';

    // 1. Primary authentication via Express API (/api/login) with bcrypt 12 rounds + JWT
    try {
      const res = await apiService.freshFetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: cleanUsername, password: cleanPassword, rememberMe }),
      });

      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const data = await res.json();
        if (!res.ok) {
          throw new BackendValidationError(
            data.error || 'Username หรือ Password ไม่ถูกต้อง',
            res.status,
            data.code
          );
        }
        setAuthTokens(data.token, data.refreshToken || null, rememberMe);
        setRememberedUsername(rememberMe ? cleanUsername : null);
        memoryUser = data.user;
        cacheService.clearAll();
        setStatusMonitor('connected', 'เข้าสู่ระบบสำเร็จ');
        return data;
      }
      serverDownOrUnavailable = true;
    } catch (err) {
      if (err instanceof BackendValidationError) {
        if (err.code === 'STATIC_HOSTING' || err.status === 404 || err.status === 405) {
          serverDownOrUnavailable = true;
        } else {
          lastServerMessage = err.message;
          throw err;
        }
      } else {
        serverDownOrUnavailable = true;
      }
    }

    // 2. Static/Vercel fallback: authenticate against Cloud Firestore directly
    if (serverDownOrUnavailable) {
      try {
        const fbRes = await authenticateWithFirestore(cleanUsername, cleanPassword);
        setAuthTokens(fbRes.token, undefined, rememberMe);
        setRememberedUsername(rememberMe ? cleanUsername : null);
        memoryUser = fbRes.user;
        cacheService.clearAll();
        void auditService.logEvent({
          action: 'LOGIN_SUCCESS',
          userId: fbRes.user.id,
          username: fbRes.user.username,
          actorName: fbRes.user.fullName,
          role: fbRes.user.role,
          status: 'success',
          details: 'เข้าสู่ระบบผ่าน Cloud Firestore สำเร็จ',
        });
        return fbRes;
      } catch (fbErr) {
        if (isFirestoreQuotaLimited()) {
          throw new Error(translateFirebaseError({ code: 'resource-exhausted' }));
        }
        throw new Error(fbErr?.message || lastServerMessage || 'ไม่สามารถเข้าสู่ระบบได้ กรุณาตรวจสอบการเชื่อมต่อ');
      }
    }

    throw new Error(lastServerMessage || 'ไม่สามารถเข้าสู่ระบบได้');
  },

  async logout() {
    const token = getAuthToken();
    const refreshToken = getRefreshToken();
    const activeUser = memoryUser || (token ? buildOfflineUserFromToken(token) : null);

    try {
      if (isOnline() && (!token || !token.startsWith('fb_token_'))) {
        await apiService.freshFetch('/api/auth/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(refreshToken ? { refreshToken } : {}),
        });
      } else if (activeUser) {
        void auditService.logEvent({
          action: 'LOGOUT',
          userId: activeUser.id,
          username: activeUser.username,
          actorName: activeUser.fullName,
          role: activeUser.role,
          status: 'success',
          details: 'ผู้ใช้งานออกจากระบบ',
        });
      }
    } catch {}

    memoryUser = null;
    clearAuthTokens();
    cacheService.clearAll();
  },

  async changeInitialPassword(newPassword) {
    const cleanNew = normalizePasswordText(newPassword);
    const data = await apiService.callBackendJson(
      '/api/auth/change-initial-password',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: cleanNew }),
      },
      'เปลี่ยนรหัสผ่านไม่สำเร็จ'
    );
    memoryUser = data.user;
    cacheService.invalidateMany(['users:', 'user:']);
    return data.user;
  },
};

export default authService;
