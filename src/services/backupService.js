import { apiService, isOnline } from './apiService';
import { cacheService } from './cacheService';
import {
  writeSystemBackupToFirestore,
  getSystemBackupsFromFirestore,
  getSyncMetaFromFirestore,
} from './firestoreService';
import {
  isFirestoreQuotaLimited,
  getTelemetrySnapshot,
} from './firebase';
import { getThaiDateTime } from '../utils/thaiTime';

export const backupService = {
  async getDatabaseStatus() {
    try {
      const res = await apiService.freshFetch('/api/database/status');
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = await res.json();
        return {
          ...data,
          clientTelemetry: getTelemetrySnapshot(),
          cacheStats: cacheService.getStats(),
        };
      }
    } catch (e) {
      console.warn('Failed to load database status', e);
    }

    const fbBackups = await getSystemBackupsFromFirestore(10).catch(() => null);
    return {
      status: isOnline() ? 'unknown' : 'offline',
      storageType: 'Central Server / Cloud Firestore',
      systemBackupCount: Array.isArray(fbBackups) ? fbBackups.length : 0,
      counts: {
        users: 0,
        departments: 9,
        locations: 0,
        attendance: 0,
      },
      clientTelemetry: getTelemetrySnapshot(),
      cacheStats: cacheService.getStats(),
    };
  },

  async createManualBackup() {
    const res = await apiService.callBackendJson(
      '/api/database/backup',
      { method: 'POST' },
      'ไม่สามารถสร้างจุดสำรองฐานข้อมูลได้'
    );
    // Mirror metadata snapshot into Firestore `system_backup` collection
    const dateStr = getThaiDateTime().dateStr;
    const backupId = res.backupId || `manual-${Date.now()}`;
    void writeSystemBackupToFirestore(backupId, {
      title: `Manual System Backup (${dateStr})`,
      backupType: 'manual',
      thaiDate: dateStr,
      timestamp: res.timestamp || new Date().toISOString(),
      counts: res.counts,
    });
    cacheService.invalidate('system_backup:');
    return res;
  },

  async triggerDailySystemBackupSnapshot(counts = {}) {
    const dateStr = getThaiDateTime().dateStr;
    const dailyId = `daily-${dateStr}`;
    return writeSystemBackupToFirestore(dailyId, {
      title: `Daily System Backup (${dateStr} 00:00 GMT+7)`,
      backupType: 'daily',
      thaiDate: dateStr,
      timestamp: new Date().toISOString(),
      counts,
    });
  },

  async verifyAndRepairDatabase() {
    return apiService.callBackendJson(
      '/api/database/verify',
      { method: 'POST' },
      'ไม่สามารถตรวจสอบฐานข้อมูลได้'
    );
  },

  async getBackupSnapshots() {
    try {
      return await apiService.callBackendJson(
        '/api/database/backups',
        undefined,
        'ไม่สามารถโหลดรายการไฟล์สำรองได้'
      );
    } catch {
      const fbBackups = await getSystemBackupsFromFirestore(60);
      return {
        backups: (fbBackups || []).map((b) => ({
          id: b.id,
          filename: `${b.id}.json`,
          type: b.type || 'daily',
          createdAt: b.createdAt,
          thaiDate: b.thaiDate || '',
          sizeBytes: Number(b.totalBytes || 0),
          counts: b.counts,
          location: 'cloud',
        })),
        retentionDays: 365,
        scheduleTime: '00:00 น. (GMT+7)',
      };
    }
  },

  async restoreFullDatabase(payload) {
    const data = await apiService.callBackendJson(
      '/api/database/restore',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      'ไม่สามารถกู้คืนฐานข้อมูลได้'
    );
    cacheService.clearAll();
    return data;
  },

  async downloadBackupSnapshotFile(filename) {
    const res = await apiService.freshFetch(`/api/database/backups/${encodeURIComponent(filename)}/download`);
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

  getBackupDownloadUrl() {
    return apiService.apiUrl('/api/database/export');
  },

  async checkSync() {
    if (!isOnline()) return null;
    try {
      const res = await apiService.freshFetch('/api/sync-check');
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        return await res.json();
      }
    } catch {}
    return getSyncMetaFromFirestore();
  },

  async getFirebaseStatus() {
    try {
      const res = await apiService.freshFetch('/api/firebase-status');
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = await res.json();
        return {
          ...data,
          clientTelemetry: getTelemetrySnapshot(),
          cacheStats: cacheService.getStats(),
        };
      }
    } catch {}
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
      clientTelemetry: getTelemetrySnapshot(),
      cacheStats: cacheService.getStats(),
    };
  },

  async syncFirebase() {
    const res = await apiService.callBackendJson(
      '/api/firebase-sync',
      { method: 'POST' },
      'ไม่สามารถเชื่อมต่อซิงค์กับ Cloud Firestore ได้'
    );
    cacheService.invalidateMany(['users:', 'departments:', 'locations:', 'attendance:', 'meta:']);
    return res;
  },
};

export default backupService;
