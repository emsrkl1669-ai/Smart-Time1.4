import React, { useState, useEffect } from 'react';
import {
  Database,
  ShieldCheck,
  RefreshCw,
  Download,
  CheckCircle2,
  AlertTriangle,
  X,
  HardDrive,
  Users,
  Building2,
  MapPin,
  ClipboardList,
  Server,
  FileText,
  RotateCcw,
  CalendarClock,
  Upload,
} from 'lucide-react';
import { api, getOfflineQueue, freshFetch } from '../services/api';
import { AttendanceRecord, BackupSnapshotInfo } from '../types';
import { exportToPDF, triggerBrowserDownload } from '../utils/export';
import { getThaiDateTime } from '../utils/thaiTime';

interface DatabaseShieldModalProps {
  isOpen: boolean;
  onClose: () => void;
  onRefreshData: () => Promise<void>;
  attendanceRecords?: AttendanceRecord[];
}

export const DatabaseShieldModal: React.FC<DatabaseShieldModalProps> = ({
  isOpen,
  onClose,
  onRefreshData,
  attendanceRecords,
}) => {
  const [dbStatus, setDbStatus] = useState<any>(null);
  const [firebaseStatus, setFirebaseStatus] = useState<any>(null);
  const [backups, setBackups] = useState<BackupSnapshotInfo[]>([]);
  const [retentionDays, setRetentionDays] = useState(365);
  const [isLoading, setIsLoading] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [offlineCount, setOfflineCount] = useState(0);
  const [restoreConfirmId, setRestoreConfirmId] = useState<string | null>(null);
  const [uploadedSnapshot, setUploadedSnapshot] = useState<{ name: string; data: any } | null>(null);

  const loadStatus = async () => {
    setIsLoading(true);
    try {
      const [status, fbStatus, queue, backupListRes] = await Promise.all([
        api.getDatabaseStatus(),
        api.getFirebaseStatus(),
        getOfflineQueue(),
        api.getBackupSnapshots().catch(() => ({ backups: [], retentionDays: 365, scheduleTime: '00:00 น.' })),
      ]);
      setDbStatus(status);
      setFirebaseStatus(fbStatus);
      setOfflineCount(queue.length);
      setBackups(backupListRes.backups || []);
      if (backupListRes.retentionDays) setRetentionDays(backupListRes.retentionDays);
    } catch (e) {
      console.warn('Failed to get database status', e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      void loadStatus();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleVerifyAndRepair = async () => {
    setIsLoading(true);
    setActionFeedback(null);
    try {
      const res = await api.verifyAndRepairDatabase();
      await onRefreshData();
      await loadStatus();
      setActionFeedback(res.message);
    } catch (err: any) {
      setActionFeedback(err.message || 'เกิดข้อผิดพลาดในการตรวจสอบ');
    } finally {
      setIsLoading(false);
    }
  };

  const handleCreateSnapshot = async () => {
    setIsLoading(true);
    setActionFeedback(null);
    try {
      const res = await api.createManualBackup();
      await loadStatus();
      const cloudTag = res.firebaseStored ? ` และจัดเก็บลง Firebase (${res.projectId || 'smart-time-ca6f9'})` : '';
      setActionFeedback(`สร้างจุดสำรองสำเร็จ: ${res.backupFile}${cloudTag}`);
    } catch (err: any) {
      setActionFeedback(err.message || 'ไม่สามารถสร้างจุดสำรองได้');
    } finally {
      setIsLoading(false);
    }
  };

  const handleBackupToFirebaseAndDownloadJson = async () => {
    setIsLoading(true);
    setActionFeedback(null);
    try {
      const res = await api.createManualBackup();
      const exportRes = await freshFetch(api.getBackupDownloadUrl());
      if (!exportRes.ok) {
        throw new Error('ไม่สามารถดาวน์โหลดไฟล์สำรอง JSON ได้');
      }
      const jsonBlob = await exportRes.blob();
      const nowStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      triggerBrowserDownload(jsonBlob, `smart-time-backup-${nowStr}.json`);

      await loadStatus();
      const cloudMsg = res.firebaseStored
        ? `จัดเก็บลง Firebase (${res.projectId || 'smart-time-ca6f9'}) และดาวน์โหลดไฟล์ JSON เรียบร้อยแล้ว`
        : 'สร้างจุดสำรองในฐานข้อมูลกลางและดาวน์โหลดไฟล์ JSON เรียบร้อยแล้ว (Cloud Firestore ถึงโควตาชั่วคราว)';
      setActionFeedback(cloudMsg);
    } catch (err: any) {
      setActionFeedback(err?.message || 'ไม่สามารถสำรองและดาวน์โหลดไฟล์ JSON ได้');
    } finally {
      setIsLoading(false);
    }
  };

  const handleDownloadPDF = async () => {
    setIsLoading(true);
    setActionFeedback(null);
    try {
      const recs = attendanceRecords ?? (await api.getAttendance());
      const dateStr = getThaiDateTime().dateStr;
      await exportToPDF(
        recs,
        `SmartTime-Backup-Report-${dateStr}.pdf`,
        'รายงานบันทึกเวลาเข้า-ออกงาน (Smart Time Attendance)'
      );
      await api.logExportAudit('PDF_BACKUP', recs.length, 'PDF จากศูนย์สำรองข้อมูล');
      setActionFeedback(`สร้างและดาวน์โหลดไฟล์ PDF เรียบร้อยแล้ว (${recs.length} รายการ)`);
    } catch (err: any) {
      setActionFeedback(err?.message || 'ไม่สามารถสร้างไฟล์ PDF ได้');
    } finally {
      setIsLoading(false);
    }
  };

  const handleFullSync = async () => {
    setIsLoading(true);
    setActionFeedback(null);
    try {
      const q = await getOfflineQueue();
      if (q.length > 0) {
        await api.syncOfflineData();
      }
      await onRefreshData();
      await loadStatus();
      setActionFeedback('ซิงค์ข้อมูลกับฐานข้อมูลกลางและอัปเดตข้อมูลล่าสุดเรียบร้อยแล้ว');
    } catch (err: any) {
      setActionFeedback(err.message || 'ซิงค์ข้อมูลไม่สำเร็จ');
    } finally {
      setIsLoading(false);
    }
  };

  const handleCloudSync = async () => {
    setIsLoading(true);
    setActionFeedback(null);
    try {
      const res = await api.syncFirebase();
      await onRefreshData();
      await loadStatus();
      setActionFeedback(res.message);
    } catch (err: any) {
      setActionFeedback(err?.message || 'ซิงค์กับ Cloud Firestore ไม่สำเร็จ');
    } finally {
      setIsLoading(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!restoreConfirmId && !uploadedSnapshot) return;
    setIsLoading(true);
    setActionFeedback(null);
    try {
      const res = await api.restoreFullDatabase(
        uploadedSnapshot ? { snapshot: uploadedSnapshot.data } : { backupId: restoreConfirmId! }
      );
      setRestoreConfirmId(null);
      setUploadedSnapshot(null);
      await onRefreshData();
      await loadStatus();
      setActionFeedback(
        `${res.message} (บุคลากร ${res.counts.users} คน, ประวัติเวลา ${res.counts.attendance} รายการ)`
      );
    } catch (err: any) {
      setActionFeedback(err?.message || 'กู้คืนข้อมูลไม่สำเร็จ');
    } finally {
      setIsLoading(false);
    }
  };

  const handleUploadRestoreJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || (!Array.isArray(parsed.users) && !Array.isArray(parsed.attendance))) {
        setActionFeedback('ไฟล์ JSON ไม่ใช่รูปแบบ Backup ของ Smart Time');
        return;
      }
      setUploadedSnapshot({ name: file.name, data: parsed });
      setRestoreConfirmId(null);
    } catch {
      setActionFeedback('ไม่สามารถอ่านไฟล์ JSON สำรองได้');
    }
  };

  const counts = dbStatus?.counts || {
    users: 0,
    departments: 9,
    locations: 0,
    attendance: 0,
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4 overflow-y-auto animate-in fade-in">
      <div className="bg-white rounded-3xl max-w-2xl w-full overflow-hidden shadow-2xl border border-slate-100 flex flex-col my-auto max-h-[92dvh]">
        {/* Header */}
        <div className="p-3.5 sm:p-5 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 bg-emerald-500/30 rounded-xl border border-emerald-400/30 shrink-0">
              <Database className="w-5 h-5 text-emerald-400" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-bold text-sm sm:text-base leading-tight">
                  ระบบสำรอง & กู้คืนฐานข้อมูลกลาง (Backup & Restore)
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-semibold shrink-0">
                  AUTO 00:00 ({retentionDays} วัน)
                </span>
              </div>
              <p className="text-[11px] text-slate-300 truncate">
                Centralized Cloud DB • IndexedDB Offline Queue • เก็บไฟล์สำรองย้อนหลัง {retentionDays}+ วัน
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white rounded-xl transition cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-3.5 sm:p-5 overflow-y-auto space-y-4 flex-1">
          {actionFeedback && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-2xl text-xs font-semibold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{actionFeedback}</span>
            </div>
          )}

          {/* Inline Restore Confirmation */}
          {(restoreConfirmId || uploadedSnapshot) && (
            <div className="p-4 bg-rose-50 border-2 border-rose-300 rounded-2xl space-y-2.5 text-xs text-rose-900">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-sm">ยืนยันการกู้คืนฐานข้อมูล (Restore Snapshot)</p>
                  <p className="mt-0.5">
                    กำลังจะกู้คืนข้อมูลจาก:{' '}
                    <strong className="font-mono">{uploadedSnapshot ? uploadedSnapshot.name : restoreConfirmId}</strong>
                  </p>
                  <p className="text-[11px] text-rose-700 mt-1">
                    ระบบจะสำรองจุดปัจจุบันเก็บไว้ก่อนกู้คืนอัตโนมัติ และคงสิทธิ์ผู้ดูแลระบบที่กำลังใช้งานอยู่ไว้
                  </p>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setRestoreConfirmId(null);
                    setUploadedSnapshot(null);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-slate-700 font-semibold cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={handleConfirmRestore}
                  className="px-4 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> ยืนยันกู้คืนข้อมูล
                </button>
              </div>
            </div>
          )}

          {offlineCount > 0 && (
            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl flex items-center justify-between gap-3 text-xs text-amber-900">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  มีข้อมูลใน IndexedDB รอซิงค์ <strong>{offlineCount} รายการ</strong>
                </span>
              </div>
              <button
                type="button"
                onClick={handleFullSync}
                disabled={isLoading}
                className="px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-bold text-xs shrink-0 cursor-pointer"
              >
                ซิงค์ทันที
              </button>
            </div>
          )}

          {/* Health Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200 text-center">
              <Users className="w-4 h-4 text-indigo-600 mx-auto mb-1" />
              <span className="text-[10px] text-slate-500 block">ผู้ใช้งาน</span>
              <span className="text-base font-bold text-slate-800">{counts.users} คน</span>
            </div>
            <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200 text-center">
              <Building2 className="w-4 h-4 text-emerald-600 mx-auto mb-1" />
              <span className="text-[10px] text-slate-500 block">แผนก/ฝ่าย</span>
              <span className="text-base font-bold text-slate-800">{counts.departments} ฝ่าย</span>
            </div>
            <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200 text-center">
              <MapPin className="w-4 h-4 text-rose-600 mx-auto mb-1" />
              <span className="text-[10px] text-slate-500 block">จุดเช็คอิน</span>
              <span className="text-base font-bold text-slate-800">{counts.locations} จุด</span>
            </div>
            <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200 text-center">
              <ClipboardList className="w-4 h-4 text-sky-600 mx-auto mb-1" />
              <span className="text-[10px] text-slate-500 block">บันทึกเวลา</span>
              <span className="text-base font-bold text-emerald-700">{counts.attendance} รายการ</span>
            </div>
          </div>

          {/* Daily Schedule Status Card */}
          <div className="bg-slate-900 text-white p-4 rounded-2xl space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold flex items-center gap-1.5 text-emerald-300">
                <CalendarClock className="w-4 h-4" /> ตารางสำรองข้อมูลอัตโนมัติทุกวัน เวลา 00:00 น. (GMT+7)
              </span>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-semibold">
                เก็บย้อนหลัง {retentionDays}+ วัน
              </span>
            </div>
            <p className="text-[11px] text-slate-300">
              สำรองรายวันครบทั้งบุคลากร แผนก จุดพิกัด ตั้งค่า และรูปถ่ายลงเวลาทุกวันเวลาเที่ยงคืน มีจุดสำรองรายวันแล้ว{' '}
              <strong className="text-white">{dbStatus?.dailyBackupCount || 0} วัน</strong> (รวม Snapshot ทั้งหมด {backups.length} ชุด)
            </p>
          </div>

          {/* Saved Backups List with 1-Click Restore & Download */}
          <div className="border border-slate-200 rounded-2xl overflow-hidden">
            <div className="bg-slate-50 px-4 py-2.5 border-b border-slate-200 flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <HardDrive className="w-4 h-4 text-indigo-600" /> รายการจุดสำรองข้อมูล (Backup & Restore)
              </span>
              <label className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-[11px] font-semibold text-indigo-700 flex items-center gap-1 cursor-pointer">
                <Upload className="w-3 h-3" /> กู้คืนจากไฟล์ .JSON
                <input type="file" accept=".json,application/json" onChange={handleUploadRestoreJson} className="hidden" />
              </label>
            </div>

            <div className="max-h-48 overflow-y-auto divide-y divide-slate-100">
              {backups.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400">ยังไม่มีไฟล์สำรอง</div>
              ) : (
                backups.map((b) => (
                  <div key={b.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs hover:bg-slate-50">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            b.type === 'daily'
                              ? 'bg-emerald-100 text-emerald-800'
                              : b.type === 'manual'
                              ? 'bg-indigo-100 text-indigo-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {b.type === 'daily' ? 'อัตโนมัติ 00:00' : b.type === 'manual' ? 'สำรองเอง' : 'Snapshot'}
                        </span>
                        <span className="font-mono font-semibold text-slate-800 truncate">{b.filename}</span>
                      </div>
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        {(b.sizeBytes / 1024).toFixed(1)} KB
                        {b.counts ? ` • ${b.counts.users} ผู้ใช้, ${b.counts.attendance} ลงเวลา` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void api.downloadBackupSnapshotFile(b.filename)}
                        className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold cursor-pointer"
                        title="ดาวน์โหลด"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setUploadedSnapshot(null);
                          setRestoreConfirmId(b.filename);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" /> กู้คืน
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Cloud Firestore Card */}
          <div className="bg-slate-50 p-3.5 rounded-2xl border border-slate-200 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Server className="w-4 h-4 text-amber-600" />
                <span className="text-xs font-bold text-slate-900">Google Cloud Firestore (smart-time-ca6f9)</span>
              </div>
              {firebaseStatus?.quotaLimited ? (
                <span className="text-[10px] bg-amber-100 text-amber-800 font-bold px-2 py-0.5 rounded-full">
                  QUOTA COOLDOWN • CENTRAL DB ACTIVE
                </span>
              ) : (
                <span className="text-[10px] bg-emerald-100 text-emerald-800 font-bold px-2 py-0.5 rounded-full">
                  {firebaseStatus?.status === 'rules_protected' ? 'RULES PROTECTED • CENTRAL DB' : 'CONNECTED'}
                </span>
              )}
            </div>
            <div className="grid grid-cols-4 gap-2 text-center">
              <div className="bg-white rounded-xl p-2 border border-slate-200/80">
                <span className="text-[10px] text-slate-500 block">Reads (Client/Srv)</span>
                <span className="text-xs font-bold text-slate-800 tabular-nums">
                  {api.getTelemetry().reads} / {firebaseStatus?.firestoreTelemetry?.reads ?? 0}
                </span>
              </div>
              <div className="bg-white rounded-xl p-2 border border-slate-200/80">
                <span className="text-[10px] text-slate-500 block">Writes</span>
                <span className="text-xs font-bold text-slate-800 tabular-nums">
                  {api.getTelemetry().writes} / {firebaseStatus?.firestoreTelemetry?.writes ?? 0}
                </span>
              </div>
              <div className="bg-white rounded-xl p-2 border border-slate-200/80">
                <span className="text-[10px] text-slate-500 block">Cache Hits</span>
                <span className="text-xs font-bold text-emerald-700 tabular-nums">
                  {api.getTelemetry().cacheHits} ({api.getCacheStats().hitRate}%)
                </span>
              </div>
              <div className="bg-white rounded-xl p-2 border border-slate-200/80">
                <span className="text-[10px] text-slate-500 block">Errors</span>
                <span className="text-xs font-bold text-rose-700 tabular-nums">
                  {api.getTelemetry().errors} / {firebaseStatus?.firestoreTelemetry?.errors ?? 0}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={handleCloudSync}
              disabled={isLoading}
              className="w-full py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              ซิงค์ข้อมูลเข้าสู่ Cloud Firestore (Force Sync)
            </button>
          </div>

          {/* Action Buttons */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleFullSync}
              disabled={isLoading}
              className="py-2.5 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              ซิงค์ข้อมูล & อัปเดตทันที
            </button>

            <button
              type="button"
              onClick={handleVerifyAndRepair}
              disabled={isLoading}
              className="py-2.5 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
              ตรวจสอบความสมบูรณ์ฐานข้อมูล
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <button
              type="button"
              onClick={handleBackupToFirebaseAndDownloadJson}
              disabled={isLoading}
              className="py-2.5 px-3 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5 text-emerald-600" />
              ดาวน์โหลดสำรอง (.json)
            </button>

            <button
              type="button"
              onClick={handleDownloadPDF}
              disabled={isLoading}
              className="py-2.5 px-3 bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <FileText className="w-3.5 h-3.5 text-rose-600" />
              รายงาน PDF + QR
            </button>

            <button
              type="button"
              onClick={handleCreateSnapshot}
              disabled={isLoading}
              className="py-2.5 px-3 bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <HardDrive className="w-3.5 h-3.5 text-indigo-600" />
              สร้าง Backup ทันที
            </button>
          </div>
        </div>

        {/* Footer */}
        <div className="p-3 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 shrink-0">
          <span className="flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
            สำรองอัตโนมัติ 00:00 น. • เก็บย้อนหลัง {retentionDays}+ วัน
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1 bg-white hover:bg-slate-100 text-slate-700 font-medium rounded-lg border border-slate-200 text-xs cursor-pointer"
          >
            ปิด
          </button>
        </div>
      </div>
    </div>
  );
};
