import React, { useEffect, useState } from 'react';
import { AuditAction, AuditLogEntry } from '../types';
import { api } from '../services/api';
import { getThaiDateTime } from '../utils/thaiTime';
import {
  ShieldCheck,
  Search,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Laptop,
  Globe,
  Clock,
  Filter,
} from 'lucide-react';

const ACTION_LABELS: Record<string, { label: string; badge: string }> = {
  LOGIN_SUCCESS: { label: 'เข้าสู่ระบบสำเร็จ', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  LOGIN_FAILED: { label: 'เข้าสู่ระบบไม่สำเร็จ', badge: 'bg-rose-50 text-rose-700 border-rose-200' },
  TOKEN_REFRESH: { label: 'ต่ออายุเซสชั่น (Refresh)', badge: 'bg-slate-50 text-slate-600 border-slate-200' },
  LOGOUT: { label: 'ออกจากระบบ', badge: 'bg-slate-100 text-slate-700 border-slate-200' },
  CHECK_IN: { label: 'ลงเวลาเข้างาน', badge: 'bg-emerald-100 text-emerald-800 border-emerald-300' },
  CHECK_OUT: { label: 'ลงเวลาออกงาน', badge: 'bg-amber-50 text-amber-800 border-amber-200' },
  ATTENDANCE_UPDATE: { label: 'แก้ไขบันทึกเวลา', badge: 'bg-sky-50 text-sky-700 border-sky-200' },
  ATTENDANCE_DELETE: { label: 'ลบบันทึกเวลา', badge: 'bg-rose-50 text-rose-700 border-rose-200' },
  USER_MUTATION: { label: 'เพิ่ม/แก้ไข/ลบผู้ใช้', badge: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  PASSWORD_RESET: { label: 'ตั้งรหัสผ่านใหม่', badge: 'bg-violet-50 text-violet-700 border-violet-200' },
  PASSWORD_REMOVE: { label: 'ลบรหัสผ่านผู้ใช้', badge: 'bg-orange-50 text-orange-700 border-orange-200' },
  ROLE_CHANGE: { label: 'เปลี่ยนสิทธิ์ผู้ใช้', badge: 'bg-purple-50 text-purple-700 border-purple-200' },
  STATUS_CHANGE: { label: 'ระงับ/เปิดสิทธิ์ผู้ใช้', badge: 'bg-amber-50 text-amber-700 border-amber-200' },
  PROFILE_UPDATE: { label: 'แก้ไขข้อมูลส่วนตัว', badge: 'bg-teal-50 text-teal-700 border-teal-200' },
  DOCUMENT_UPLOAD: { label: 'อัปโหลด/ลบเอกสาร', badge: 'bg-cyan-50 text-cyan-700 border-cyan-200' },
  EXPORT_REPORT: { label: 'ส่งออกรายงาน', badge: 'bg-blue-50 text-blue-700 border-blue-200' },
  BACKUP_CREATE: { label: 'สำรองฐานข้อมูล', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  BACKUP_RESTORE: { label: 'กู้คืนฐานข้อมูล', badge: 'bg-rose-100 text-rose-800 border-rose-300' },
  SETTINGS_UPDATE: { label: 'แก้ไขการตั้งค่าระบบ', badge: 'bg-slate-100 text-slate-800 border-slate-300' },
  ADMIN_ACTION: { label: 'คำสั่งผู้ดูแลระบบ', badge: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
};

export const AdminAuditLogs: React.FC = () => {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionFilter, setActionFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const fetchLogs = async () => {
    setLoading(true);
    try {
      const data = await api.getAuditLogs({
        action: actionFilter,
        search,
        startDate,
        endDate,
        limit: 500,
      });
      setLogs(data);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchLogs();
  }, [actionFilter, startDate, endDate]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void fetchLogs();
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="bg-white rounded-3xl border border-slate-200 p-4 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-slate-900 text-emerald-400 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">Audit Log กิจกรรมระบบและความปลอดภัย</h2>
            <p className="text-xs text-slate-500">
              บันทึกทุกเหตุการณ์สำคัญถาวรบนเซิร์ฟเวอร์ (เข้าสู่ระบบ, ลงเวลา, แก้ไขบัญชี, ลบรหัสผ่าน, สำรอง/กู้คืน, ส่งออกรายงาน)
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void fetchLogs()}
          disabled={loading}
          className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 self-start sm:self-auto transition cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          รีเฟรช Log ({logs.length})
        </button>
      </div>

      {/* Filters */}
      <form
        onSubmit={handleSearchSubmit}
        className="bg-white rounded-3xl border border-slate-200 p-4 shadow-xs grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3"
      >
        <div className="lg:col-span-2 relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ค้นหาชื่อผู้ใช้, IP Address, อุปกรณ์, รายละเอียด..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>

        <div className="relative flex items-center">
          <Filter className="w-3.5 h-3.5 text-slate-400 absolute left-3 pointer-events-none" />
          <select
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            className="w-full pl-8 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl"
          >
            <option value="all">ทุกประเภทเหตุการณ์</option>
            {(Object.keys(ACTION_LABELS) as AuditAction[]).map((act) => (
              <option key={act} value={act}>
                {ACTION_LABELS[act]?.label || act}
              </option>
            ))}
          </select>
        </div>

        <input
          type="date"
          value={startDate}
          onChange={(e) => setStartDate(e.target.value)}
          className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl"
          title="ตั้งแต่วันที่"
        />

        <div className="flex items-center gap-2">
          <input
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="flex-1 min-w-0 px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl"
            title="ถึงวันที่"
          />
          <button
            type="submit"
            className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer shrink-0"
          >
            ค้นหา
          </button>
        </div>
      </form>

      {/* Audit Table */}
      <div className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
              <tr>
                <th className="p-3.5">วัน-เวลา (GMT+7)</th>
                <th className="p-3.5">กิจกรรม (Action)</th>
                <th className="p-3.5">ผู้ดำเนินการ</th>
                <th className="p-3.5">รายละเอียด / เป้าหมาย</th>
                <th className="p-3.5">IP & อุปกรณ์</th>
                <th className="p-3.5 text-center">สถานะ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-10 text-center text-slate-400">
                    กำลังโหลดประวัติ Audit Log...
                  </td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-10 text-center text-slate-400">
                    ยังไม่มีบันทึก Audit Log ที่ตรงกับตัวกรอง
                  </td>
                </tr>
              ) : (
                logs.map((log) => {
                  const meta = ACTION_LABELS[log.action] || {
                    label: log.action,
                    badge: 'bg-slate-100 text-slate-700 border-slate-200',
                  };
                  const thaiTime = getThaiDateTime(log.timestamp);
                  return (
                    <tr key={log.id} className="hover:bg-slate-50/70 transition">
                      <td className="p-3.5 whitespace-nowrap font-mono text-[11px] text-slate-700">
                        <div className="flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 text-slate-400" />
                          <span>{thaiTime.dateStr}</span>
                        </div>
                        <div className="text-slate-500 pl-5">{thaiTime.timeStr} น.</div>
                      </td>
                      <td className="p-3.5">
                        <span className={`inline-block px-2.5 py-1 rounded-lg text-[11px] font-bold border ${meta.badge}`}>
                          {meta.label}
                        </span>
                      </td>
                      <td className="p-3.5">
                        <div className="font-bold text-slate-900">{log.actorName || log.username || '-'}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {log.username ? `@${log.username}` : ''} {log.role ? `(${log.role})` : ''}
                        </div>
                      </td>
                      <td className="p-3.5 max-w-xs">
                        {log.targetName && <div className="font-semibold text-slate-800">{log.targetName}</div>}
                        <div className="text-[11px] text-slate-600">{log.details || log.reason || '-'}</div>
                      </td>
                      <td className="p-3.5">
                        <div className="text-[11px] font-mono text-slate-700 flex items-center gap-1">
                          <Globe className="w-3 h-3 text-slate-400" /> {log.ipAddress || '-'}
                        </div>
                        {log.device && (
                          <div className="text-[11px] text-slate-500 flex items-center gap-1 mt-0.5">
                            <Laptop className="w-3 h-3 text-slate-400" /> {log.device}
                          </div>
                        )}
                      </td>
                      <td className="p-3.5 text-center">
                        {log.status === 'success' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 text-[11px] font-bold">
                            <CheckCircle2 className="w-3.5 h-3.5" /> สำเร็จ
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 text-[11px] font-bold">
                            <AlertTriangle className="w-3.5 h-3.5" /> ล้มเหลว
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
