import type {
  User,
  Department,
  WorkLocation,
  AttendanceRecord,
  SystemSettings,
  AuthResponse,
  AuditLogEntry,
} from '../types';

export function withFirestoreRetry<T>(operationFn: () => Promise<T>, label?: string): Promise<T>;
export function sanitizeForFirestore<T>(obj: T): T;
export function normalizeIdentifierText(input: unknown): string;
export function normalizePasswordText(input: unknown): string;
export function stripSensitiveUserFields(user: any): User;
export function bumpFirestoreSyncMeta(): Promise<void>;
export function authenticateWithFirestore(identifier: string, password: string): Promise<AuthResponse>;
export function verifyUserWithFirestore(userId: string): Promise<{ checked: boolean; valid: boolean; user: User | null }>;
export function getAuthStatsFromFirestore(): Promise<{ userCount: number; deptCount: number } | null>;
export function getUsersFromFirestore(options?: {
  role?: string;
  departmentId?: string;
  userId?: string;
  forceRefresh?: boolean;
  limitCount?: number;
}): Promise<User[] | null>;
export function getUsersWithPasswordsFromFirestore(options?: any): Promise<User[] | null>;
export function getDepartmentsFromFirestore(options?: { forceRefresh?: boolean; limitCount?: number }): Promise<Department[] | null>;
export function getLocationsFromFirestore(options?: { forceRefresh?: boolean; limitCount?: number }): Promise<WorkLocation[] | null>;
export function getAttendanceFromFirestore(params?: {
  userId?: string;
  departmentId?: string;
  role?: string;
  actorRole?: string;
  actorUserId?: string;
  actorDepartmentId?: string;
  type?: string;
  startDate?: string;
  endDate?: string;
  forceRefresh?: boolean;
  limitCount?: number;
}): Promise<AttendanceRecord[] | null>;
export function getSettingsFromFirestore(options?: { forceRefresh?: boolean }): Promise<SystemSettings | null>;
export function saveUserToFirestore(userData: Partial<User> & { password?: string }): Promise<User>;
export function deleteUserFromFirestore(id: string): Promise<void>;
export function resetUserPasswordInFirestore(id: string, newPassword: string): Promise<void>;
export function batchImportUsersToFirestore(
  incomingUsers: (Partial<User> & { password?: string })[]
): Promise<{ importedCount: number; updatedCount: number; message: string; totalUsers: number }>;
export function saveDepartmentToFirestore(deptData: Partial<Department>): Promise<Department>;
export function deleteDepartmentFromFirestore(id: string): Promise<void>;
export function saveLocationToFirestore(locData: Partial<WorkLocation>): Promise<WorkLocation>;
export function deleteLocationFromFirestore(id: string): Promise<void>;
export function updateAttendanceInFirestore(id: string, updates: Partial<AttendanceRecord>): Promise<AttendanceRecord>;
export function deleteAttendanceFromFirestore(id: string): Promise<void>;
export function cleanDemoAttendanceInFirestore(): Promise<{ message: string; removedCount: number; currentCount: number }>;
export function updateSettingsInFirestore(settings: Partial<SystemSettings>): Promise<SystemSettings>;
export function ensureFirestoreSafePhoto(photoDataUrl: string, maxChars?: number): Promise<string>;
export function saveAttendanceRecordToFirestore(record: AttendanceRecord): Promise<AttendanceRecord>;
export function createAttendanceInFirestore(payload: any): Promise<AttendanceRecord>;
export function syncAttendanceBatchToFirestore(records: AttendanceRecord[]): Promise<AttendanceRecord[]>;
export function writeAuditLogToFirestore(entry: Partial<AuditLogEntry>): Promise<boolean>;
export function getAuditLogsFromFirestore(params?: { action?: string; limit?: number }): Promise<AuditLogEntry[] | null>;
export function writeSystemBackupToFirestore(snapshotId: string, payload: any): Promise<boolean>;
export function getSystemBackupsFromFirestore(limitCount?: number): Promise<any[] | null>;
export function getSyncMetaFromFirestore(): Promise<{
  version: number;
  lastModified: string;
  counts: { users: number; locations: number; departments: number; attendance: number };
  serverTime: string;
  timestamp: number;
} | null>;
export function subscribeToFirestoreRealtimeSync(onChange: () => void): () => void;
