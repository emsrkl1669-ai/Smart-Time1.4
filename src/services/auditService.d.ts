import type { AuditLogEntry } from '../types';

export const auditService: {
  logEvent(entry: Partial<AuditLogEntry>): Promise<AuditLogEntry>;
  getAuditLogs(params?: {
    action?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
    forceRefresh?: boolean;
  }): Promise<AuditLogEntry[]>;
  logExportAudit(format: string, recordCount: number, filterSummary?: string): Promise<void>;
};
