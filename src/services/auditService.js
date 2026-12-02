import { apiService, BackendValidationError, isOnline } from './apiService';
import { cacheService } from './cacheService';
import {
  writeAuditLogToFirestore,
  getAuditLogsFromFirestore,
} from './firestoreService';
import { setStatusMonitor, recordCacheHit, recordApiFallbackUse } from './firebase';

function detectClientDevice() {
  if (typeof navigator === 'undefined') return 'Unknown';
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'Apple iOS';
  if (/Android/i.test(ua)) return 'Android Mobile';
  if (/Windows/i.test(ua)) return 'Windows Desktop';
  if (/Mac/i.test(ua)) return 'macOS Desktop';
  return 'Web Browser';
}

export const auditService = {
  async logEvent(entry) {
    const enriched = {
      ...entry,
      id: entry.id || `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: entry.timestamp || new Date().toISOString(),
      device: entry.device || detectClientDevice(),
      userAgent: entry.userAgent || (typeof navigator !== 'undefined' ? navigator.userAgent : ''),
      status: entry.status === 'failure' ? 'failure' : 'success',
    };

    cacheService.invalidate('audit_logs:');

    // Persist to Cloud Firestore audit_logs when available
    if (isOnline()) {
      void writeAuditLogToFirestore(enriched);
    }

    return enriched;
  },

  async getAuditLogs(params = {}) {
    const qs = new URLSearchParams();
    if (params.action && params.action !== 'all') qs.set('action', params.action);
    if (params.search) qs.set('search', params.search);
    if (params.startDate) qs.set('startDate', params.startDate);
    if (params.endDate) qs.set('endDate', params.endDate);
    if (params.limit) qs.set('limit', String(params.limit));

    const queryString = qs.toString() ? `?${qs.toString()}` : '';
    const cacheKey = `audit_logs:${queryString || 'default'}`;

    const cached = cacheService.get(cacheKey);
    if (cached !== undefined && !params.forceRefresh) {
      recordCacheHit();
      setStatusMonitor('cache', 'ประวัติ Audit Log');
      return cached;
    }

    try {
      const data = await apiService.callBackendJson(
        `/api/audit-logs${queryString}`,
        undefined,
        'โหลดประวัติ Audit Log ไม่สำเร็จ'
      );
      const list = Array.isArray(data) ? data : [];
      cacheService.set(cacheKey, list, 60 * 1000);
      recordApiFallbackUse();
      setStatusMonitor('connected');
      return list;
    } catch (err) {
      if (err instanceof BackendValidationError && (err.status === 401 || err.status === 403)) {
        throw err;
      }
      const fbLogs = await getAuditLogsFromFirestore(params);
      if (Array.isArray(fbLogs)) {
        cacheService.set(cacheKey, fbLogs, 60 * 1000);
        return fbLogs;
      }
      return [];
    }
  },

  async logExportAudit(format, recordCount, filterSummary = '') {
    try {
      await apiService.freshFetch('/api/audit-logs/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format, recordCount, filterSummary }),
      });
    } catch {}
    await this.logEvent({
      action: 'EXPORT_REPORT',
      status: 'success',
      details: `ส่งออกรายงาน ${String(format || 'REPORT')} (${Number(recordCount) || 0} รายการ) ${filterSummary}`.trim(),
    });
  },
};

export default auditService;
