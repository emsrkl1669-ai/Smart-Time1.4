import React, { useMemo, useState } from 'react';
import { User, Department, AttendanceRecord, SystemSettings, isAdminRole, isEmployeeRole, isVolunteerRole } from '../types';
import { api, type TelemetrySnapshot, type StatusMonitorSnapshot } from '../services/api';
import { getThaiDateOffsetStr, getThaiDateTime } from '../utils/thaiTime';
import {
  Users,
  Building2,
  Clock,
  HeartHandshake,
  CheckCircle2,
  MapPin,
  FileSpreadsheet,
  AlertTriangle,
  UserX,
  UserCheck,
  UserPlus,
  ExternalLink,
  BarChart3,
  ShieldCheck,
  Laptop,
  Database,
  Activity,
  RefreshCw,
  Trash2,
} from 'lucide-react';

interface AdminOverviewProps {
  users: User[];
  departments: Department[];
  records: AttendanceRecord[];
  settings?: SystemSettings | null;
  isManager?: boolean;
  departmentName?: string;
  telemetry?: TelemetrySnapshot;
  statusMonitor?: StatusMonitorSnapshot;
  onRefreshTelemetry?: () => void;
  onTestFirestore?: () => Promise<void>;
  onNavigateTab: (
    tab: 'users' | 'personnel' | 'attendance' | 'locations' | 'map' | 'reports' | 'line' | 'audit'
  ) => void;
}

export const AdminOverview: React.FC<AdminOverviewProps> = ({
  users,
  departments,
  records,
  settings,
  isManager = false,
  departmentName,
  telemetry,
  statusMonitor,
  onRefreshTelemetry,
  onTestFirestore,
  onNavigateTab,
}) => {
  const thaiNow = getThaiDateTime();
  const todayStr = thaiNow.dateStr;
  const nowHm = thaiNow.timeStr.slice(0, 5); // HH:mm
  const standardCheckIn = settings?.standardCheckInTime || '08:30';
  const standardCheckOut = settings?.standardCheckOutTime || '17:30';

  const [chartPeriod, setChartPeriod] = useState<'daily' | 'monthly' | 'yearly'>('daily');
  const [probeMessage, setProbeMessage] = useState<string | null>(null);
  const [isProbing, setIsProbing] = useState(false);

  const cacheStats = api.getCacheStats();
  const totalSystemRecords = users.length + records.length + departments.length;

  const handleRunFirestoreTest = async () => {
    if (!onTestFirestore) return;
    setIsProbing(true);
    setProbeMessage(null);
    try {
      await onTestFirestore();
      setProbeMessage('ตรวจสอบการเชื่อมต่อ Cloud Firestore และโหมด Failover เสร็จสมบูรณ์');
    } catch {
      setProbeMessage('ไม่สามารถเชื่อมต่อ Cloud Firestore ได้ในขณะนี้ — ระบบใช้ฐานข้อมูลกลาง/API สำรองอัตโนมัติ');
    } finally {
      setIsProbing(false);
    }
  };

  const handlePurgeAndRefresh = () => {
    api.clearCache();
    onRefreshTelemetry?.();
    setProbeMessage('ล้างหน่วยความจำ Cache 5 นาที และดึงข้อมูลล่าสุดเรียบร้อยแล้ว');
  };

  const todayRecords = useMemo(() => records.filter((r) => r.date === todayStr), [records, todayStr]);

  const metrics = useMemo(() => {
    const activeNonAdmin = users.filter((u) => u.status === 'active' && !isAdminRole(u.role));
    const activeAll = users.filter((u) => u.status === 'active');
    const employeesCount = users.filter((u) => isEmployeeRole(u.role) && u.status === 'active').length;
    const volunteersCount = users.filter((u) => isVolunteerRole(u.role) && u.status === 'active').length;

    const todayCheckIns = todayRecords.filter((r) => r.type === 'check_in');
    const todayCheckOuts = todayRecords.filter((r) => r.type === 'check_out');

    // Group earliest check-in per user today
    const earliestCheckInByUser = new Map<string, AttendanceRecord>();
    for (const r of todayCheckIns) {
      const existing = earliestCheckInByUser.get(r.userId);
      if (!existing || (r.time || '99:99:99') < (existing.time || '99:99:99')) {
        earliestCheckInByUser.set(r.userId, r);
      }
    }

    const checkedInUserIds = new Set(todayCheckIns.map((r) => r.userId));
    const checkedInUsersTodayCount = checkedInUserIds.size;

    const notCheckedInYetUsers = activeNonAdmin.filter((u) => !checkedInUserIds.has(u.id));
    const lateRecords = Array.from(earliestCheckInByUser.values()).filter(
      (r) => (r.time || '').slice(0, 5) > standardCheckIn
    );

    // Absent count: staff who haven't checked in after standardCheckOut (or 12:00 cutoff for day-long absence tracking)
    const absentUsersCount = nowHm >= standardCheckOut ? notCheckedInYetUsers.length : notCheckedInYetUsers.length;

    // Volunteer missions (either volunteer attendance today OR total volunteer mission entries)
    const volunteerMissionsTotal = records.filter((r) => isVolunteerRole(r.userRole)).length;
    const volunteerMissionsToday = todayRecords.filter((r) => isVolunteerRole(r.userRole)).length;

    return {
      totalActive: activeAll.length,
      employeesCount,
      volunteersCount,
      checkedInUsersTodayCount,
      todayCheckInCount: todayCheckIns.length,
      todayCheckOutCount: todayCheckOuts.length,
      notCheckedInCount: notCheckedInYetUsers.length,
      lateCount: lateRecords.length,
      absentCount: absentUsersCount,
      volunteerMissionsToday,
      volunteerMissionsTotal,
    };
  }, [users, records, todayRecords, standardCheckIn, standardCheckOut, nowHm]);

  // Latest GPS position per unique user
  const latestLocationsByUser = useMemo(() => {
    const map = new Map<string, AttendanceRecord>();
    const sorted = [...records].sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );
    for (const r of sorted) {
      if (r.latitude && r.longitude && !map.has(r.userId)) {
        map.set(r.userId, r);
      }
    }
    return Array.from(map.values());
  }, [records]);

  const [selectedMapRec, setSelectedMapRec] = useState<AttendanceRecord | null>(null);
  const activeMapRec = selectedMapRec || latestLocationsByUser[0] || null;
  const mapLat = activeMapRec?.latitude || 13.5781067;
  const mapLon = activeMapRec?.longitude || 100.594069;

  // Chart data: Daily (last 7 days), Monthly (last 12 months), Yearly (last 5 years)
  const chartData = useMemo(() => {
    if (chartPeriod === 'daily') {
      const items: { label: string; key: string; employee: number; volunteer: number; late: number }[] = [];
      for (let offset = 6; offset >= 0; offset--) {
        const dStr = getThaiDateOffsetStr(offset);
        const dayRecs = records.filter((r) => r.date === dStr && r.type === 'check_in');
        const emp = dayRecs.filter((r) => isEmployeeRole(r.userRole)).length;
        const vol = dayRecs.filter((r) => isVolunteerRole(r.userRole)).length;
        const late = dayRecs.filter((r) => (r.time || '').slice(0, 5) > standardCheckIn).length;
        items.push({
          key: dStr,
          label: dStr.slice(5), // MM-DD
          employee: emp,
          volunteer: vol,
          late,
        });
      }
      return items;
    }

    if (chartPeriod === 'monthly') {
      const [curYear, curMonth] = todayStr.split('-').map(Number);
      const items: { label: string; key: string; employee: number; volunteer: number; late: number }[] = [];
      const thaiMonths = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
      for (let i = 11; i >= 0; i--) {
        const d = new Date(Date.UTC(curYear, curMonth - 1 - i, 1));
        const y = d.getUTCFullYear();
        const m = d.getUTCMonth() + 1;
        const ym = `${y}-${String(m).padStart(2, '0')}`;
        const mRecs = records.filter((r) => (r.date || '').startsWith(ym) && r.type === 'check_in');
        items.push({
          key: ym,
          label: `${thaiMonths[m - 1]} ${String(y + 543).slice(-2)}`,
          employee: mRecs.filter((r) => isEmployeeRole(r.userRole)).length,
          volunteer: mRecs.filter((r) => isVolunteerRole(r.userRole)).length,
          late: mRecs.filter((r) => (r.time || '').slice(0, 5) > standardCheckIn).length,
        });
      }
      return items;
    }

    // Yearly (last 5 years)
    const curYear = Number(todayStr.slice(0, 4)) || 2026;
    const items: { label: string; key: string; employee: number; volunteer: number; late: number }[] = [];
    for (let y = curYear - 4; y <= curYear; y++) {
      const yStr = String(y);
      const yRecs = records.filter((r) => (r.date || '').startsWith(yStr) && r.type === 'check_in');
      items.push({
        key: yStr,
        label: `พ.ศ. ${y + 543}`,
        employee: yRecs.filter((r) => isEmployeeRole(r.userRole)).length,
        volunteer: yRecs.filter((r) => isVolunteerRole(r.userRole)).length,
        late: yRecs.filter((r) => (r.time || '').slice(0, 5) > standardCheckIn).length,
      });
    }
    return items;
  }, [records, chartPeriod, todayStr, standardCheckIn]);

  const maxChartTotal = Math.max(1, ...chartData.map((d) => d.employee + d.volunteer));

  return (
    <div className="space-y-4 sm:space-y-6 w-full min-w-0">
      {/* Top Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white p-4 sm:p-6 rounded-3xl shadow-sm relative overflow-hidden">
        <div className="relative z-10">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <span className="text-[11px] sm:text-xs font-semibold px-3 py-1 rounded-full bg-indigo-500/30 text-indigo-200 border border-indigo-400/30 inline-block">
              {isManager
                ? `Department Manager Control Center • แผนก ${departmentName || 'ในสังกัด'}`
                : 'Enterprise Admin Control Center • Cloud Real-Time Sync'}
            </span>
            <span className="text-[11px] text-emerald-300 font-mono tabular-nums">
              เวลามาตรฐานเข้า-ออก: {standardCheckIn} - {standardCheckOut} น.
            </span>
          </div>
          <h2 className="text-lg sm:text-2xl font-bold">
            {isManager
              ? `ภาพรวมการลงเวลาและบุคลากรแผนก ${departmentName || ''}`
              : 'ภาพรวมการลงเวลาและบุคลากรองค์กร Real-Time'}
          </h2>
          <p className="text-xs sm:text-sm text-slate-300 mt-1 max-w-3xl">
            {isManager
              ? 'แสดงข้อมูลพนักงานและอาสาสมัครเฉพาะในแผนกของท่านแบบ Real-Time พร้อมตำแหน่ง GPS และรายงานสรุป'
              : 'แสดงข้อมูลของพนักงานและอาสาสมัครทุกคนแบบ Real-Time พร้อมตำแหน่ง GPS ล่าสุด สถิติรายวัน/เดือน/ปี และการติดตามเวลาทำงาน'}
          </p>

          <div className="flex flex-wrap gap-2 mt-4">
            <button
              type="button"
              onClick={() => onNavigateTab('personnel')}
              className="px-3.5 py-2 bg-white/15 hover:bg-white/25 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 transition cursor-pointer"
            >
              <Users className="w-3.5 h-3.5" /> {isManager ? 'บุคลากรในแผนก' : 'บุคลากรทั้งหมด'}
            </button>
            {!isManager && (
              <>
                <button
                  type="button"
                  onClick={() => onNavigateTab('users')}
                  className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 transition cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5" /> จัดการผู้ใช้ & สิทธิ์
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateTab('audit')}
                  className="px-3.5 py-2 bg-slate-700 hover:bg-slate-600 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 transition cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5" /> Audit Log ระบบ
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => onNavigateTab('reports')}
              className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 transition cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" /> รายงาน Excel / PDF / QR
            </button>
          </div>
        </div>
      </div>

      {/* Firestore & 5-Min Cache Telemetry Monitor Card */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-slate-100 text-indigo-600 shrink-0">
              <Database className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                ติดตามสถานะฐานข้อมูล Cloud Firestore &amp; ระบบ Cache 5 นาที
              </h3>
              <p className="text-[11px] text-slate-500">
                ลด Read Quota ด้วย Cache อัตโนมัติ 5 นาที, Retry 3 ครั้ง และ Failover ไปยัง API Server สำรอง
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onTestFirestore && (
              <button
                type="button"
                disabled={isProbing}
                onClick={handleRunFirestoreTest}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
              >
                <Activity className={`w-3.5 h-3.5 text-indigo-600 ${isProbing ? 'animate-spin' : ''}`} />
                <span>ทดสอบเชื่อมต่อ Firestore</span>
              </button>
            )}
            <button
              type="button"
              onClick={handlePurgeAndRefresh}
              className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>ล้าง Cache &amp; รีเฟรช</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
            <span className="text-[11px] text-slate-500 block">จำนวนผู้ใช้งาน</span>
            <span className="text-lg font-bold text-slate-900 tabular-nums">{users.length}</span>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
            <span className="text-[11px] text-slate-500 block">จำนวนข้อมูลรวม</span>
            <span className="text-lg font-bold text-slate-900 tabular-nums">{totalSystemRecords}</span>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
            <span className="text-[11px] text-slate-500 block">สถานะการเชื่อมต่อ</span>
            <span className="text-xs font-bold text-slate-900 block mt-1 truncate" title={statusMonitor?.label}>
              {statusMonitor?.label || (telemetry?.connected ? 'เชื่อมต่อสำเร็จ' : 'ใช้งานผ่าน Cache')}
            </span>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
            <span className="text-[11px] text-slate-500 block">Firestore Read / Write</span>
            <span className="text-lg font-bold text-indigo-700 tabular-nums">
              {telemetry?.reads ?? 0} / {telemetry?.writes ?? 0}
            </span>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
            <span className="text-[11px] text-slate-500 block">Cache Hit (ลด Read)</span>
            <span className="text-lg font-bold text-emerald-700 tabular-nums">
              {telemetry?.cacheHits ?? 0} ({cacheStats.hitRate}%)
            </span>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
            <span className="text-[11px] text-slate-500 block">Error / API Fallback</span>
            <span
              className={`text-lg font-bold tabular-nums ${
                (telemetry?.errors ?? 0) > 0 ? 'text-rose-600' : 'text-slate-900'
              }`}
            >
              {telemetry?.errors ?? 0} / {telemetry?.apiFallbacks ?? 0}
            </span>
          </div>
        </div>

        {(probeMessage || telemetry?.lastError) && (
          <div className="text-[11px] px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 flex flex-wrap items-center justify-between gap-2">
            <span>{probeMessage || `สถานะล่าสุด: ${telemetry?.lastError}`}</span>
            {statusMonitor?.updatedAt && (
              <span className="text-slate-400 font-mono tabular-nums">
                {new Date(statusMonitor.updatedAt).toLocaleTimeString('th-TH')}
              </span>
            )}
          </div>
        )}
      </div>

      {/* 8 Enterprise KPIs Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">พนักงานทั้งหมด</span>
            <div className="p-2 bg-indigo-50 text-indigo-600 rounded-xl">
              <Users className="w-4 h-4" />
            </div>
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-2">{metrics.employeesCount}</p>
          <p className="text-[11px] text-indigo-600 font-medium mt-0.5">พนักงานประจำใช้งานปกติ</p>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">อาสาสมัครทั้งหมด</span>
            <div className="p-2 bg-emerald-50 text-emerald-600 rounded-xl">
              <HeartHandshake className="w-4 h-4" />
            </div>
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-2">{metrics.volunteersCount}</p>
          <p className="text-[11px] text-emerald-600 font-medium mt-0.5">อาสาสมัครกู้ชีพ-กู้ภัย</p>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">ผู้ลงเวลาวันนี้</span>
            <div className="p-2 bg-sky-50 text-sky-600 rounded-xl">
              <UserCheck className="w-4 h-4" />
            </div>
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-2">{metrics.checkedInUsersTodayCount}</p>
          <p className="text-[11px] text-sky-600 font-medium mt-0.5">
            เข้างาน {metrics.todayCheckInCount} • ออกงาน {metrics.todayCheckOutCount} ครั้ง
          </p>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">ผู้ยังไม่ลงเวลาวันนี้</span>
            <div className="p-2 bg-slate-100 text-slate-600 rounded-xl">
              <Clock className="w-4 h-4" />
            </div>
          </div>
          <p className="text-2xl font-bold text-slate-900 mt-2">{metrics.notCheckedInCount}</p>
          <p className="text-[11px] text-slate-500 font-medium mt-0.5">รอลงเวลาจากบุคลากรทั้งหมด</p>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">ผู้มาสายวันนี้</span>
            <div className="p-2 bg-amber-50 text-amber-600 rounded-xl">
              <AlertTriangle className="w-4 h-4" />
            </div>
          </div>
          <p className="text-2xl font-bold text-amber-600 mt-2">{metrics.lateCount}</p>
          <p className="text-[11px] text-amber-700 font-medium mt-0.5">เข้างานหลัง {standardCheckIn} น.</p>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">ผู้ขาดงานวันนี้</span>
            <div className="p-2 bg-rose-50 text-rose-600 rounded-xl">
              <UserX className="w-4 h-4" />
            </div>
          </div>
          <p className="text-2xl font-bold text-rose-600 mt-2">{metrics.absentCount}</p>
          <p className="text-[11px] text-rose-600 font-medium mt-0.5">
            {nowHm >= standardCheckOut ? 'ไม่พบการลงเวลาตลอดวัน' : 'ยังไม่มีบันทึกเข้างานวันนี้'}
          </p>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">ภารกิจอาสาสมัคร</span>
            <div className="p-2 bg-teal-50 text-teal-600 rounded-xl">
              <CheckCircle2 className="w-4 h-4" />
            </div>
          </div>
          <p className="text-2xl font-bold text-teal-700 mt-2">{metrics.volunteerMissionsTotal}</p>
          <p className="text-[11px] text-teal-600 font-medium mt-0.5">วันนี้ {metrics.volunteerMissionsToday} ภารกิจ</p>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">ประวัติลงเวลาสะสม</span>
            <div className="p-2 bg-purple-50 text-purple-600 rounded-xl">
              <Building2 className="w-4 h-4" />
            </div>
          </div>
          <p className="text-2xl font-bold text-purple-700 mt-2">{records.length}</p>
          <p className="text-[11px] text-purple-600 font-medium mt-0.5">เก็บถาวรครบทุกแผนก ({departments.length} ฝ่าย)</p>
        </div>
      </div>

      {/* Charts Section: Daily / Monthly / Yearly */}
      <div className="bg-white rounded-3xl border border-slate-200 p-4 sm:p-6 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="font-bold text-slate-900 text-sm sm:text-base flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-indigo-600" /> สถิติการลงเวลาเข้างาน
            </h3>
            <p className="text-xs text-slate-500">
              เปรียบเทียบจำนวนการลงเวลาของพนักงาน อาสาสมัคร และสถิติมาสาย ({chartPeriod === 'daily' ? '7 วันล่าสุด' : chartPeriod === 'monthly' ? '12 เดือนล่าสุด' : '5 ปีล่าสุด'})
            </p>
          </div>
          <div className="bg-slate-100 p-1 rounded-xl flex items-center gap-1 text-xs font-semibold self-start">
            <button
              type="button"
              onClick={() => setChartPeriod('daily')}
              className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                chartPeriod === 'daily' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600'
              }`}
            >
              กราฟรายวัน
            </button>
            <button
              type="button"
              onClick={() => setChartPeriod('monthly')}
              className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                chartPeriod === 'monthly' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600'
              }`}
            >
              กราฟรายเดือน
            </button>
            <button
              type="button"
              onClick={() => setChartPeriod('yearly')}
              className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                chartPeriod === 'yearly' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600'
              }`}
            >
              กราฟรายปี
            </button>
          </div>
        </div>

        {/* Legend */}
        <div className="flex flex-wrap items-center gap-4 text-[11px] font-semibold">
          <span className="flex items-center gap-1.5 text-slate-700">
            <span className="w-3 h-3 rounded bg-indigo-500 inline-block" /> พนักงาน
          </span>
          <span className="flex items-center gap-1.5 text-slate-700">
            <span className="w-3 h-3 rounded bg-emerald-500 inline-block" /> อาสาสมัคร
          </span>
          <span className="flex items-center gap-1.5 text-amber-700">
            <span className="w-2.5 h-2.5 rounded-full bg-amber-500 inline-block" /> มาสาย (หลัง {standardCheckIn} น.)
          </span>
        </div>

        {/* Responsive Bar Chart */}
        <div className="overflow-x-auto pb-2">
          <div className="min-w-[460px] h-52 flex items-end gap-2 sm:gap-3 pt-6 px-2 border-b border-slate-200">
            {chartData.map((d) => {
              const total = d.employee + d.volunteer;
              const empPct = Math.round((d.employee / maxChartTotal) * 100);
              const volPct = Math.round((d.volunteer / maxChartTotal) * 100);
              return (
                <div key={d.key} className="flex-1 flex flex-col items-center gap-1.5 group">
                  <div className="text-[10px] font-bold text-slate-700">
                    {total > 0 ? total : ''}
                    {d.late > 0 && <span className="text-amber-600 ml-1">({d.late}สาย)</span>}
                  </div>
                  <div className="w-full max-w-[42px] h-36 flex flex-col justify-end bg-slate-50 rounded-t-lg overflow-hidden border border-slate-100">
                    {d.volunteer > 0 && (
                      <div
                        style={{ height: `${Math.max(4, volPct)}%` }}
                        className="w-full bg-emerald-500 transition-all"
                        title={`อาสาสมัคร: ${d.volunteer}`}
                      />
                    )}
                    {d.employee > 0 && (
                      <div
                        style={{ height: `${Math.max(4, empPct)}%` }}
                        className="w-full bg-indigo-500 transition-all"
                        title={`พนักงาน: ${d.employee}`}
                      />
                    )}
                  </div>
                  <span className="text-[10px] font-semibold text-slate-600 whitespace-nowrap">{d.label}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Live Latest Positions Map */}
      <div className="bg-white rounded-3xl border border-slate-200 p-4 sm:p-6 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="font-bold text-slate-900 text-sm sm:text-base flex items-center gap-2">
              <MapPin className="w-5 h-5 text-sky-600" /> แผนที่ตำแหน่งล่าสุดของบุคลากรทุกคน (Latest GPS Pins)
            </h3>
            <p className="text-xs text-slate-500">
              แสดงตำแหน่งพิกัดล่าสุดของพนักงานและอาสาสมัคร ({latestLocationsByUser.length} คนที่มีประวัติพิกัด)
            </p>
          </div>
          <div className="flex items-center gap-2">
            <a
              href={`https://www.google.com/maps?q=${mapLat},${mapLon}`}
              target="_blank"
              rel="noreferrer"
              className="px-3 py-1.5 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-700 text-xs font-semibold flex items-center gap-1"
            >
              <ExternalLink className="w-3.5 h-3.5" /> Google Maps
            </a>
            <button
              type="button"
              onClick={() => onNavigateTab('map')}
              className="px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold cursor-pointer"
            >
              เปิดแผนที่เต็มจอ &rarr;
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-7 rounded-2xl overflow-hidden border border-slate-200 bg-slate-100 h-72 sm:h-80 relative">
            <iframe
              title="Dashboard Latest Positions Map"
              width="100%"
              height="100%"
              frameBorder="0"
              scrolling="no"
              src={`https://www.openstreetmap.org/export/embed.html?bbox=${mapLon - 0.015}%2C${mapLat - 0.01}%2C${mapLon + 0.015}%2C${mapLat + 0.01}&layer=mapnik&marker=${mapLat}%2C${mapLon}`}
              className="w-full h-full"
            />
            {activeMapRec && (
              <div className="absolute bottom-2.5 left-2.5 right-2.5 sm:right-auto sm:max-w-sm bg-white/95 backdrop-blur-md p-3 rounded-2xl border border-slate-200 shadow-lg text-xs flex items-center gap-2.5">
                {activeMapRec.photo && (
                  <img
                    src={activeMapRec.photo}
                    alt={activeMapRec.userName}
                    className="w-10 h-10 rounded-full object-cover border border-slate-200 shrink-0"
                  />
                )}
                <div className="min-w-0">
                  <div className="font-bold text-slate-900 truncate">{activeMapRec.userName}</div>
                  <div className="text-[11px] text-slate-500 truncate">
                    {activeMapRec.date} {activeMapRec.time} น. • {activeMapRec.locationName}
                  </div>
                  <div className="text-[10px] text-slate-400 font-mono truncate">
                    IP: {activeMapRec.ipAddress || '-'} • {activeMapRec.deviceInfo || activeMapRec.deviceOs || '-'}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="lg:col-span-5 max-h-80 overflow-y-auto space-y-2 pr-1">
            {latestLocationsByUser.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400">ยังไม่มีข้อมูลพิกัดลงเวลาในระบบ</div>
            ) : (
              latestLocationsByUser.map((rec) => {
                const isSelected = activeMapRec?.id === rec.id;
                return (
                  <button
                    key={rec.id}
                    type="button"
                    onClick={() => setSelectedMapRec(rec)}
                    className={`w-full text-left p-2.5 rounded-2xl border transition flex items-center gap-2.5 cursor-pointer ${
                      isSelected
                        ? 'bg-sky-50 border-sky-300 shadow-2xs'
                        : 'bg-slate-50/70 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {rec.photo ? (
                      <img
                        src={rec.photo}
                        alt={rec.userName}
                        className="w-9 h-9 rounded-full object-cover border border-slate-200 shrink-0"
                      />
                    ) : (
                      <div className="w-9 h-9 rounded-full bg-slate-200 flex items-center justify-center text-slate-500 text-xs font-bold shrink-0">
                        {rec.userName.slice(0, 1)}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-xs text-slate-900 truncate">{rec.userName}</span>
                        <span className="text-[10px] font-mono text-slate-500 shrink-0">
                          {rec.date} {rec.time}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-600 truncate">{rec.locationName}</div>
                      <div className="text-[10px] text-slate-400 flex items-center gap-2 truncate">
                        <span>GPS: {rec.latitude.toFixed(4)}, {rec.longitude.toFixed(4)}</span>
                        {rec.deviceInfo && (
                          <span className="flex items-center gap-0.5 truncate">
                            <Laptop className="w-2.5 h-2.5 shrink-0" /> {rec.deviceInfo}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Department Status Grid */}
      <div className="bg-white rounded-3xl border border-slate-200 p-4 sm:p-6 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-bold text-slate-800 text-sm sm:text-base flex items-center gap-2">
              <Building2 className="w-4 h-4 text-indigo-600 shrink-0" /> สถานะตามแผนก (Departments)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">จำนวนบุคลากรและการลงเวลาประจำวันแยกตามแผนก</p>
          </div>
          {!isManager && (
            <button
              type="button"
              onClick={() => onNavigateTab('users')}
              className="text-xs text-indigo-600 hover:text-indigo-700 font-semibold cursor-pointer"
            >
              จัดการแผนก &amp; ผู้ใช้ &rarr;
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
          {departments.map((dept) => {
            const deptUsers = users.filter((u) => u.departmentId === dept.id);
            const deptTodayRecords = todayRecords.filter((r) => r.departmentId === dept.id);
            return (
              <div
                key={dept.id}
                className="p-4 rounded-2xl border border-slate-200/90 bg-slate-50/50 flex flex-col justify-between space-y-3"
              >
                <div>
                  <div className="flex items-center gap-1.5">
                    <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: dept.color || '#4f46e5' }} />
                    <h4 className="font-bold text-slate-800 text-xs sm:text-sm truncate">{dept.name}</h4>
                  </div>
                  <p className="text-[11px] text-slate-500 line-clamp-1 mt-1">{dept.description || dept.code}</p>
                </div>
                <div className="bg-white p-2.5 rounded-xl border border-slate-100 text-xs space-y-1">
                  <div className="flex justify-between items-center text-slate-600">
                    <span>สมาชิกในสังกัด:</span>
                    <span className="font-bold text-slate-800">{deptUsers.length} คน</span>
                  </div>
                  <div className="flex justify-between items-center text-slate-600">
                    <span>ลงเวลาวันนี้:</span>
                    <span className="font-bold text-emerald-600">{deptTodayRecords.length} ครั้ง</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
