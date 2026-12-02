import {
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
  BulkPasswordResetResultItem,
  AdminDirectoryAccount,
  normalizeRole,
  isAdminRole,
  isManagerRole,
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
  db,
  firebaseConfig,
  OperationType,
  STATUS_LABELS,
  subscribeTelemetry,
  getTelemetrySnapshot,
  subscribeStatusMonitor,
  getStatusSnapshot,
  setStatusMonitor,
  resetTelemetryCounters,
  classifyFirebaseErrorCode,
  translateFirebaseError,
  isFirestoreQuotaLimited,
  isFirestoreFailoverActive,
  markClientQuotaLimited,
  testFirestoreConnection,
  type TelemetrySnapshot,
  type StatusMonitorSnapshot,
} from './firebase';
import { cacheService, type CacheStats } from './cacheService';
import {
  API_URL,
  apiUrl,
  isOnline,
  setOnSessionExpired,
  getRememberMePreference,
  getAuthToken,
  getRefreshToken,
  setAuthTokens,
  clearAuthTokens,
  getRememberedUsername,
  setRememberedUsername,
  BackendValidationError,
  freshFetch,
  callBackendJson,
  executeWithFailover,
} from './apiService';
import { authService, parseJwtPayload, isTokenExpired, type DecodedJwtPayload } from './authService';
import {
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
  subscribeToFirestoreRealtimeSync,
  normalizeIdentifierText,
  normalizePasswordText,
} from './firestoreService';
import { auditService } from './auditService';
import { backupService } from './backupService';

// Purge legacy localStorage/sessionStorage entity keys on startup
void migrateAndPurgeLegacyBrowserCaches();

// Re-export modular helpers so existing imports continue working without change
export {
  API_URL,
  apiUrl,
  isOnline,
  setOnSessionExpired,
  getRememberMePreference,
  getAuthToken,
  getRefreshToken,
  setAuthTokens,
  clearAuthTokens,
  getRememberedUsername,
  setRememberedUsername,
  freshFetch,
  parseJwtPayload,
  isTokenExpired,
  type DecodedJwtPayload,
  // Telemetry, Cache & Live Status Monitor exports
  db,
  firebaseConfig,
  OperationType,
  STATUS_LABELS,
  subscribeTelemetry,
  getTelemetrySnapshot,
  subscribeStatusMonitor,
  getStatusSnapshot,
  setStatusMonitor,
  resetTelemetryCounters,
  classifyFirebaseErrorCode,
  translateFirebaseError,
  isFirestoreQuotaLimited,
  isFirestoreFailoverActive,
  testFirestoreConnection,
  subscribeToFirestoreRealtimeSync,
  cacheService,
  type TelemetrySnapshot,
  type StatusMonitorSnapshot,
  type CacheStats,
};

export function clearCache(prefix?: string) {
  if (prefix) cacheService.invalidate(prefix);
  else cacheService.clearAll();
}

export function clearRuntimeEntityCache() {
  cacheService.clearAll();
}

export function normalizeIdentifier(val: unknown): string {
  return normalizeIdentifierText(val);
}

export function normalizePassword(val: unknown): string {
  return normalizePasswordText(val);
}

export function calculateDistanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371e3;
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

// Offline Queue backed exclusively by IndexedDB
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

export function getPublicAppUrl(): string {
  if (typeof window === 'undefined') return '';
  const origin = window.location.origin;
  if (origin.includes('ais-dev-')) {
    return origin.replace('ais-dev-', 'ais-pre-');
  }
  return origin;
}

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

// Cross-tab & multi-window live notification channel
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

function getDefaultSettingsFallback(): SystemSettings {
  return {
    companyName: 'Smart Rescue & Organization Attendance',
    defaultLineToken: '',
    enableLineNotifications: true,
    standardCheckInTime: '08:30',
    standardCheckOutTime: '17:30',
    allowOfflineCheckIn: true,
    requirePhotoOnCheckIn: true,
    requireLocationOnCheckIn: true,
  };
}

export const api = {
  // ===== Authentication (delegated to authService) =====
  getCurrentUser(): User | null {
    return authService.getCurrentUser();
  },

  setCurrentUser(user: User | null) {
    authService.setCurrentUser(user);
  },

  async getAuthStatus(): Promise<{ initialized: boolean; userCount: number; deptCount: number }> {
    return authService.getAuthStatus();
  },

  async getAdminAccounts(): Promise<AdminDirectoryAccount[]> {
    return authService.getAdminAccounts();
  },

  async verifyToken(): Promise<{ valid: boolean; user: User | null; expired?: boolean; sessionTimeoutMs?: number }> {
    return authService.verifyToken();
  },

  async verifySession(): Promise<User | null> {
    const res = await authService.verifyToken();
    return res.valid ? res.user : null;
  },

  async refreshAuthToken(): Promise<AuthResponse | null> {
    return authService.refreshAuthToken();
  },

  async login(username: string, password: string, rememberMe: boolean = true): Promise<AuthResponse> {
    return authService.login(username, password, rememberMe);
  },

  async logout(): Promise<void> {
    await authService.logout();
  },

  async changeInitialPassword(newPassword: string): Promise<User> {
    return authService.changeInitialPassword(newPassword);
  },

  // ===== Users (5-min Cache + RBAC + API/Firestore Failover) =====
  async getUsers(options?: { forceRefresh?: boolean }): Promise<User[]> {
    const cur = this.getCurrentUser();
    if (!cur) return [];
    if (!isAdminRole(cur.role) && !isManagerRole(cur.role)) {
      return [cur];
    }

    const cacheKey = isAdminRole(cur.role)
      ? 'users:all'
      : `users:dept:${cur.departmentId || 'general'}`;

    const result = await executeWithFailover<User[]>(
      cacheKey,
      async () => {
        const users = await callBackendJson<User[]>('/api/users', undefined, 'โหลดรายชื่อผู้ใช้งานไม่สำเร็จ');
        return Array.isArray(users) ? users : [];
      },
      async () => {
        const fbUsers = await getUsersFromFirestore({
          role: cur.role,
          departmentId: cur.departmentId,
          userId: cur.id,
          forceRefresh: options?.forceRefresh,
        });
        return fbUsers && fbUsers.length > 0 ? fbUsers : null;
      },
      { forceRefresh: options?.forceRefresh }
    );

    return Array.isArray(result) ? result : [cur];
  },

  async createUser(userData: Partial<User> & { password?: string }): Promise<User> {
    let createdUser: User;
    const cur = this.getCurrentUser();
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
      void auditService.logEvent({
        action: 'USER_MUTATION',
        userId: cur?.id,
        username: cur?.username,
        actorName: cur?.fullName,
        role: cur?.role,
        targetId: createdUser.id,
        targetName: `${createdUser.fullName} (${createdUser.username})`,
        status: 'success',
        details: `สร้างผู้ใช้งานใหม่ ${createdUser.fullName}`,
      });
    }

    cacheService.invalidateMany(['users:', 'user:', 'meta:', 'audit_logs:']);
    notifyLocalMutation('users_updated', createdUser);
    return createdUser;
  },

  async updateUser(id: string, userData: Partial<User> & { password?: string }): Promise<User> {
    let updatedUser: User;
    const cur = this.getCurrentUser();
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
      void auditService.logEvent({
        action: 'USER_MUTATION',
        userId: cur?.id,
        username: cur?.username,
        actorName: cur?.fullName,
        role: cur?.role,
        targetId: id,
        targetName: `${updatedUser.fullName} (${updatedUser.username})`,
        status: 'success',
        details: `แก้ไขข้อมูลผู้ใช้งาน ${updatedUser.fullName}`,
      });
    }

    if (cur && cur.id === id) {
      this.setCurrentUser({ ...cur, ...updatedUser });
    }

    cacheService.invalidateMany(['users:', 'user:', 'attendance:', 'meta:', 'audit_logs:']);
    notifyLocalMutation('users_updated', updatedUser);
    return updatedUser;
  },

  async deleteUser(id: string): Promise<void> {
    const cur = this.getCurrentUser();
    try {
      await callBackendJson(`/api/users/${id}`, { method: 'DELETE' }, 'ลบผู้ใช้งานไม่สำเร็จ');
    } catch (err) {
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      await deleteUserFromFirestore(id);
      void auditService.logEvent({
        action: 'USER_MUTATION',
        userId: cur?.id,
        username: cur?.username,
        actorName: cur?.fullName,
        role: cur?.role,
        targetId: id,
        status: 'success',
        details: `ลบผู้ใช้งาน ID ${id}`,
      });
    }
    cacheService.invalidateMany(['users:', 'user:', 'meta:', 'audit_logs:']);
    notifyLocalMutation('users_updated', { deletedId: id });
  },

  async batchImportUsers(
    users: (Partial<User> & { password?: string })[]
  ): Promise<{ importedCount: number; updatedCount: number; message: string; totalUsers: number }> {
    const cur = this.getCurrentUser();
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
      void auditService.logEvent({
        action: 'USER_MUTATION',
        userId: cur?.id,
        username: cur?.username,
        actorName: cur?.fullName,
        role: cur?.role,
        status: 'success',
        details: result.message,
      });
    }

    cacheService.invalidateMany(['users:', 'user:', 'meta:', 'audit_logs:']);
    notifyLocalMutation('users_updated');
    return result;
  },

  async getUsersWithPasswords(options?: { forceRefresh?: boolean }): Promise<(User & { password?: string })[]> {
    const cur = this.getCurrentUser();
    if (!cur || !isAdminRole(cur.role)) {
      return this.getUsers(options);
    }

    const result = await executeWithFailover<User[]>(
      'users:admin:safe',
      async () => {
        const users = await callBackendJson<User[]>(
          '/api/admin/users-with-passwords',
          undefined,
          'โหลดข้อมูลผู้ใช้งานไม่สำเร็จ'
        );
        return Array.isArray(users) ? users : [];
      },
      async () => {
        const fbUsers = await getUsersWithPasswordsFromFirestore({ forceRefresh: options?.forceRefresh });
        return fbUsers && fbUsers.length > 0 ? fbUsers : null;
      },
      { forceRefresh: options?.forceRefresh }
    );

    return Array.isArray(result) ? result : [];
  },

  async resetUserPassword(
    id: string,
    newPassword: string,
    options?: { requirePasswordChange?: boolean }
  ): Promise<void> {
    const cur = this.getCurrentUser();
    try {
      await callBackendJson(
        `/api/users/${id}/reset-password`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            newPassword,
            requirePasswordChange: Boolean(options?.requirePasswordChange),
          }),
        },
        'รีเซ็ตรหัสผ่านไม่สำเร็จ'
      );
    } catch (err) {
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      await resetUserPasswordInFirestore(id, newPassword);
      void auditService.logEvent({
        action: 'PASSWORD_RESET',
        userId: cur?.id,
        username: cur?.username,
        actorName: cur?.fullName,
        role: cur?.role,
        targetId: id,
        status: 'success',
        details: `รีเซ็ตรหัสผ่านผู้ใช้ ID ${id}`,
      });
    }

    cacheService.invalidateMany(['users:', 'user:', 'audit_logs:']);
    notifyLocalMutation('users_updated', { resetPasswordId: id });
  },

  async bulkResetUserPasswords(payload: {
    userIds: string[];
    mode: 'random' | 'custom';
    customPassword?: string;
    requirePasswordChange?: boolean;
  }): Promise<{
    message: string;
    updatedCount: number;
    skippedCount: number;
    credentials: BulkPasswordResetResultItem[];
  }> {
    const res = await callBackendJson<{
      message: string;
      updatedCount: number;
      skippedCount: number;
      credentials: BulkPasswordResetResultItem[];
    }>(
      '/api/admin/users/bulk-reset-password',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      'ออกรหัสผ่านชั่วคราวแบบกลุ่มไม่สำเร็จ'
    );

    cacheService.invalidateMany(['users:', 'user:', 'audit_logs:']);
    notifyLocalMutation('users_updated', { bulkResetCount: res.updatedCount });
    return res;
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
    cacheService.invalidateMany(['users:', 'user:', 'audit_logs:']);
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
    cacheService.invalidateMany(['users:', 'user:', 'audit_logs:']);
    notifyLocalMutation('users_updated', { unlockedId: id });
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
      this.setCurrentUser(data.user);
      cacheService.invalidateMany(['users:', 'user:', 'attendance:', 'audit_logs:']);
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
      this.setCurrentUser(data.user);
      cacheService.invalidateMany(['users:', 'user:', 'audit_logs:']);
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
      this.setCurrentUser(data.user);
      cacheService.invalidateMany(['users:', 'user:', 'audit_logs:']);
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
    cacheService.invalidateMany(['users:', 'user:', 'audit_logs:']);
    notifyLocalMutation('users_updated', data.user);
    return data.user;
  },

  // ===== Audit Logs (delegated to auditService) =====
  async getAuditLogs(filters?: {
    action?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
    forceRefresh?: boolean;
  }): Promise<AuditLogEntry[]> {
    return auditService.getAuditLogs(filters);
  },

  async logExportAudit(format: string, recordCount: number, filterSummary?: string): Promise<void> {
    return auditService.logExportAudit(format, recordCount, filterSummary);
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

  // ===== Departments (5-min Cache + API/Firestore Failover) =====
  async getDepartments(options?: { forceRefresh?: boolean }): Promise<Department[]> {
    const result = await executeWithFailover<Department[]>(
      'departments:all',
      async () => {
        const departments = await callBackendJson<Department[]>(
          '/api/departments',
          undefined,
          'โหลดข้อมูลแผนกไม่สำเร็จ'
        );
        return Array.isArray(departments) ? departments : [];
      },
      async () => {
        const fbDepts = await getDepartmentsFromFirestore({ forceRefresh: options?.forceRefresh });
        return fbDepts && fbDepts.length > 0 ? fbDepts : null;
      },
      { forceRefresh: options?.forceRefresh }
    );
    return Array.isArray(result) ? result : [];
  },

  async saveDepartment(department: Partial<Department>): Promise<Department> {
    let savedDept: Department;
    const cur = this.getCurrentUser();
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
      void auditService.logEvent({
        action: 'ADMIN_ACTION',
        userId: cur?.id,
        username: cur?.username,
        actorName: cur?.fullName,
        role: cur?.role,
        targetId: savedDept.id,
        targetName: savedDept.name,
        status: 'success',
        details: `บันทึกข้อมูลแผนก ${savedDept.name}`,
      });
    }

    cacheService.invalidateMany(['departments:', 'users:', 'locations:', 'attendance:', 'meta:', 'audit_logs:']);
    notifyLocalMutation('departments_updated', savedDept);
    return savedDept;
  },

  async deleteDepartment(id: string): Promise<void> {
    const cur = this.getCurrentUser();
    try {
      await callBackendJson(`/api/departments/${id}`, { method: 'DELETE' }, 'ลบแผนกไม่สำเร็จ');
    } catch (err) {
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      await deleteDepartmentFromFirestore(id);
      void auditService.logEvent({
        action: 'ADMIN_ACTION',
        userId: cur?.id,
        username: cur?.username,
        actorName: cur?.fullName,
        role: cur?.role,
        targetId: id,
        status: 'success',
        details: `ลบแผนก ID ${id}`,
      });
    }

    cacheService.invalidateMany(['departments:', 'meta:', 'audit_logs:']);
    notifyLocalMutation('departments_updated', { deletedId: id });
  },

  // ===== Work Locations (5-min Cache + API/Firestore Failover) =====
  async getLocations(options?: { forceRefresh?: boolean }): Promise<WorkLocation[]> {
    const result = await executeWithFailover<WorkLocation[]>(
      'locations:all',
      async () => {
        const locations = await callBackendJson<WorkLocation[]>(
          '/api/locations',
          undefined,
          'โหลดจุดปฏิบัติงานไม่สำเร็จ'
        );
        return Array.isArray(locations) ? locations : [];
      },
      async () => {
        const fbLocs = await getLocationsFromFirestore({ forceRefresh: options?.forceRefresh });
        return fbLocs && fbLocs.length > 0 ? fbLocs : null;
      },
      { forceRefresh: options?.forceRefresh }
    );
    return Array.isArray(result) ? result : [];
  },

  async saveLocation(location: Partial<WorkLocation>): Promise<WorkLocation> {
    let savedLoc: WorkLocation;
    const cur = this.getCurrentUser();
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
      void auditService.logEvent({
        action: 'ADMIN_ACTION',
        userId: cur?.id,
        username: cur?.username,
        actorName: cur?.fullName,
        role: cur?.role,
        targetId: savedLoc.id,
        targetName: savedLoc.name,
        status: 'success',
        details: `บันทึกจุดปฏิบัติงาน ${savedLoc.name}`,
      });
    }

    cacheService.invalidateMany(['locations:', 'users:', 'attendance:', 'meta:', 'audit_logs:']);
    notifyLocalMutation('locations_updated', savedLoc);
    return savedLoc;
  },

  async deleteLocation(id: string): Promise<void> {
    const cur = this.getCurrentUser();
    try {
      await callBackendJson(`/api/locations/${id}`, { method: 'DELETE' }, 'ลบจุดปฏิบัติงานไม่สำเร็จ');
    } catch (err) {
      if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      }
      await deleteLocationFromFirestore(id);
      void auditService.logEvent({
        action: 'ADMIN_ACTION',
        userId: cur?.id,
        username: cur?.username,
        actorName: cur?.fullName,
        role: cur?.role,
        targetId: id,
        status: 'success',
        details: `ลบจุดปฏิบัติงาน ID ${id}`,
      });
    }

    cacheService.invalidateMany(['locations:', 'users:', 'meta:', 'audit_logs:']);
    notifyLocalMutation('locations_updated', { deletedId: id });
  },

  // ===== Attendance (5-min Cache + RBAC + IndexedDB Offline Queue + Failover) =====
  async getAttendance(params?: {
    userId?: string;
    departmentId?: string;
    role?: string;
    type?: string;
    startDate?: string;
    endDate?: string;
    forceRefresh?: boolean;
  }): Promise<AttendanceRecord[]> {
    const cur = this.getCurrentUser();
    const roleScope = cur ? normalizeRole(cur.role) : 'ROLE_ADMIN';
    const deptScope = cur && isManagerRole(cur.role) ? cur.departmentId : params?.departmentId;
    const userScope = cur && !isAdminRole(cur.role) && !isManagerRole(cur.role) ? cur.id : params?.userId;

    const cacheKey = `attendance:${roleScope}:${userScope || 'all'}:${deptScope || 'all'}:${params?.type || 'all'}:${params?.startDate || ''}:${params?.endDate || ''}`;

    const records =
      (await executeWithFailover<AttendanceRecord[]>(
        cacheKey,
        async () => {
          const qs = new URLSearchParams();
          if (userScope) qs.append('userId', userScope);
          if (deptScope) qs.append('departmentId', deptScope);
          if (params?.role) qs.append('role', params.role);
          if (params?.type) qs.append('type', params.type);
          if (params?.startDate) qs.append('startDate', params.startDate);
          if (params?.endDate) qs.append('endDate', params.endDate);

          const rows = await callBackendJson<AttendanceRecord[]>(
            `/api/attendance?${qs.toString()}`,
            undefined,
            'โหลดบันทึกเวลาไม่สำเร็จ'
          );
          return Array.isArray(rows) ? rows : [];
        },
        async () => {
          return getAttendanceFromFirestore({
            ...params,
            actorRole: cur?.role,
            actorUserId: cur?.id,
            actorDepartmentId: cur?.departmentId,
            forceRefresh: params?.forceRefresh,
          });
        },
        { forceRefresh: params?.forceRefresh }
      )) || [];

    const offlineQueue = await getOfflineQueue();
    return offlineQueue.length > 0 ? [...offlineQueue, ...records] : records;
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

    let deviceOs: 'ios' | 'android' | 'desktop' | 'unknown' = 'unknown';
    if (typeof navigator !== 'undefined') {
      if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) deviceOs = 'ios';
      else if (/Android/i.test(navigator.userAgent)) deviceOs = 'android';
      else deviceOs = 'desktop';
    }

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
              } catch {}
            }
            cacheService.invalidateMany(['attendance:', 'meta:', 'audit_logs:']);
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
      }

      if (validationErrorMsg) {
        throw new Error(validationErrorMsg);
      }

      try {
        const fbRecord = await createAttendanceInFirestore(normalizedPayload);
        cacheService.invalidateMany(['attendance:', 'meta:', 'audit_logs:']);
        void auditService.logEvent({
          action: fbRecord.type === 'check_in' ? 'CHECK_IN' : 'CHECK_OUT',
          userId: fbRecord.userId,
          actorName: fbRecord.userName,
          role: fbRecord.userRole,
          targetId: fbRecord.id,
          targetName: fbRecord.locationName,
          status: 'success',
          details: `ลงเวลาผ่าน Cloud Firestore (${fbRecord.date} ${fbRecord.time})`,
        });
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
      date: thai.dateStr,
      time: thai.timeStr,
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
          } catch {}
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
    }

    if (!handledViaBackend) {
      const fbSaved = await syncAttendanceBatchToFirestore(queue);
      syncedRecords = fbSaved.length > 0 ? fbSaved : queue;
      syncedCount = syncedRecords.length;
    }

    await removeManyFromOfflineQueueAsync(queue.map((r) => r.id));
    cacheService.invalidateMany(['attendance:', 'meta:', 'audit_logs:']);
    notifyLocalMutation('attendance_updated');
    return {
      syncedCount,
      message: `ซิงค์ข้อมูลเข้าสู่ฐานข้อมูลกลาง Smart Time สำเร็จ ${syncedCount} รายการแล้ว`,
    };
  },

  async deleteAttendance(id: string): Promise<void> {
    const queue = await getOfflineQueue();
    const inQueue = queue.some((r) => r.id === id);
    const cur = this.getCurrentUser();

    try {
      await callBackendJson(`/api/attendance/${id}`, { method: 'DELETE' }, 'ลบรายการไม่สำเร็จ');
    } catch (err) {
      if (err instanceof BackendValidationError && err.status === 404 && inQueue) {
        // Offline-queued record deleted locally
      } else if (err instanceof BackendValidationError && err.status !== 404) {
        throw new Error(err.message);
      } else if (!inQueue) {
        await deleteAttendanceFromFirestore(id);
        void auditService.logEvent({
          action: 'ATTENDANCE_DELETE',
          userId: cur?.id,
          username: cur?.username,
          actorName: cur?.fullName,
          role: cur?.role,
          targetId: id,
          status: 'success',
          details: `ลบรายการลงเวลา ID ${id}`,
        });
      }
    }

    cacheService.invalidateMany(['attendance:', 'meta:', 'audit_logs:']);
    await removeFromOfflineQueue(id);
    notifyLocalMutation('attendance_updated', { deletedId: id });
  },

  async updateAttendance(id: string, updates: Partial<AttendanceRecord>): Promise<AttendanceRecord> {
    const queue = await getOfflineQueue();
    const queueIdx = queue.findIndex((r) => r.id === id);
    const cur = this.getCurrentUser();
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
      void auditService.logEvent({
        action: 'ATTENDANCE_UPDATE',
        userId: cur?.id,
        username: cur?.username,
        actorName: cur?.fullName,
        role: cur?.role,
        targetId: id,
        targetName: updatedRecord.userName,
        status: 'success',
        details: `แก้ไขข้อมูลการลงเวลา ${updatedRecord.userName}`,
      });
    }

    if (queueIdx !== -1 && updatedRecord) {
      await addToOfflineQueue({ ...queue[queueIdx], ...updatedRecord });
    }

    cacheService.invalidateMany(['attendance:', 'meta:', 'audit_logs:']);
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

    cacheService.invalidateMany(['attendance:', 'meta:']);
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
    cacheService.invalidateMany(['attendance:', 'meta:']);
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
    cacheService.invalidateMany(['attendance:', 'meta:']);
    notifyLocalMutation('attendance_updated');
    return data;
  },

  // ===== Settings (5-min Cache + API/Firestore Failover) =====
  async getSettings(options?: { forceRefresh?: boolean }): Promise<SystemSettings> {
    const result = await executeWithFailover<SystemSettings>(
      'settings:global',
      async () => callBackendJson<SystemSettings>('/api/settings', undefined, 'โหลดการตั้งค่าไม่สำเร็จ'),
      async () => getSettingsFromFirestore({ forceRefresh: options?.forceRefresh }),
      { forceRefresh: options?.forceRefresh }
    );
    return result || getDefaultSettingsFallback();
  },

  async updateSettings(settings: Partial<SystemSettings>): Promise<SystemSettings> {
    let savedSettings: SystemSettings;
    const cur = this.getCurrentUser();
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
      void auditService.logEvent({
        action: 'SETTINGS_UPDATE',
        userId: cur?.id,
        username: cur?.username,
        actorName: cur?.fullName,
        role: cur?.role,
        status: 'success',
        details: 'อัปเดตการตั้งค่าระบบ',
      });
    }

    cacheService.invalidateMany(['settings:', 'meta:', 'audit_logs:']);
    notifyLocalMutation('settings_updated', savedSettings);
    return savedSettings;
  },

  // ===== LINE Test & Logs =====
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

  // ===== Central Database, System Backup & Telemetry (delegated to backupService) =====
  async getDatabaseStatus(): Promise<any> {
    return backupService.getDatabaseStatus();
  },

  async createManualBackup(): Promise<{
    message: string;
    backupFile: string;
    backupId?: string;
    firebaseStored?: boolean;
    projectId?: string;
    timestamp: string;
  }> {
    return backupService.createManualBackup();
  },

  async triggerDailySystemBackupSnapshot(counts?: Record<string, number>): Promise<boolean> {
    return backupService.triggerDailySystemBackupSnapshot(counts);
  },

  async verifyAndRepairDatabase(): Promise<{ status: string; repaired: boolean; message: string; counts: any }> {
    return backupService.verifyAndRepairDatabase();
  },

  async getBackupSnapshots(): Promise<{
    backups: BackupSnapshotInfo[];
    retentionDays: number;
    scheduleTime: string;
  }> {
    return backupService.getBackupSnapshots();
  },

  async restoreFullDatabase(payload: { backupId?: string; snapshot?: any }): Promise<{
    message: string;
    counts: { users: number; departments: number; locations: number; attendance: number };
  }> {
    const data = await backupService.restoreFullDatabase(payload);
    clearRuntimeEntityCache();
    notifyLocalMutation('attendance_updated');
    notifyLocalMutation('users_updated');
    return data;
  },

  async downloadBackupSnapshotFile(filename: string): Promise<void> {
    return backupService.downloadBackupSnapshotFile(filename);
  },

  getBackupDownloadUrl(): string {
    return backupService.getBackupDownloadUrl();
  },

  async checkSync(): Promise<{
    version: number;
    lastModified: string;
    counts: { users: number; locations: number; departments: number; attendance: number };
    serverTime: string;
    timestamp: number;
  } | null> {
    return backupService.checkSync();
  },

  async getFirebaseStatus(): Promise<any> {
    return backupService.getFirebaseStatus();
  },

  async syncFirebase(): Promise<{ success: boolean; quotaLimited?: boolean; message: string; counts: any }> {
    return backupService.syncFirebase();
  },

  getTelemetry(): TelemetrySnapshot {
    return getTelemetrySnapshot();
  },

  getCacheStats(): CacheStats {
    return cacheService.getStats();
  },

  clearCache(prefix?: string) {
    clearCache(prefix);
  },

  resetTelemetry() {
    resetTelemetryCounters();
  },
};
