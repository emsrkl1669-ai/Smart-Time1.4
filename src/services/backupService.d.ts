import type { BackupSnapshotInfo } from '../types';

export const backupService: {
  getDatabaseStatus(): Promise<any>;
  createManualBackup(): Promise<{
    message: string;
    backupFile: string;
    backupId?: string;
    firebaseStored?: boolean;
    projectId?: string;
    timestamp: string;
    counts?: any;
  }>;
  triggerDailySystemBackupSnapshot(counts?: Record<string, number>): Promise<boolean>;
  verifyAndRepairDatabase(): Promise<{ status: string; repaired: boolean; message: string; counts: any }>;
  getBackupSnapshots(): Promise<{
    backups: BackupSnapshotInfo[];
    retentionDays: number;
    scheduleTime: string;
  }>;
  restoreFullDatabase(payload: { backupId?: string; snapshot?: any }): Promise<{
    message: string;
    counts: { users: number; departments: number; locations: number; attendance: number };
  }>;
  downloadBackupSnapshotFile(filename: string): Promise<void>;
  getBackupDownloadUrl(): string;
  checkSync(): Promise<{
    version: number;
    lastModified: string;
    counts: { users: number; locations: number; departments: number; attendance: number };
    serverTime: string;
    timestamp: number;
  } | null>;
  getFirebaseStatus(): Promise<any>;
  syncFirebase(): Promise<{ success: boolean; quotaLimited?: boolean; message: string; counts: any }>;
};
