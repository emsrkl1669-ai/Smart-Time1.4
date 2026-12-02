import React, { useMemo, useState } from 'react';
import { Department, User, UserDocument, isAdminRole, isSuperAdminRole, isManagerRole, isEmployeeRole, isVolunteerRole, normalizeRole, getRoleLabelThai } from '../types';
import { exportPersonnelToExcel } from '../utils/export';
import { api } from '../services/api';
import {
  Users,
  Search,
  Download,
  Calendar,
  Shield,
  Phone,
  Building2,
  MapPin,
  FileText,
  X,
  Eye,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Laptop,
  Filter,
} from 'lucide-react';
import { getThaiDateTime } from '../utils/thaiTime';

interface AdminPersonnelDirectoryProps {
  users: User[];
  departments: Department[];
  onRefresh?: () => Promise<void> | void;
  onJumpToManageUsers?: () => void;
}

export const AdminPersonnelDirectory: React.FC<AdminPersonnelDirectoryProps> = ({
  users,
  departments,
  onRefresh,
  onJumpToManageUsers,
}) => {
  const [search, setSearch] = useState('');
  const [filterDept, setFilterDept] = useState('all');
  const [filterRole, setFilterRole] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [startDateFrom, setStartDateFrom] = useState('');
  const [startDateTo, setStartDateTo] = useState('');
  const [expiryFrom, setExpiryFrom] = useState('');
  const [expiryTo, setExpiryTo] = useState('');
  const [expiryQuickFilter, setExpiryQuickFilter] = useState<'all' | 'expiring_30d' | 'expired'>('all');

  const [docModalUser, setDocModalUser] = useState<User | null>(null);
  const [previewDoc, setPreviewDoc] = useState<UserDocument | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);

  const todayStr = getThaiDateTime().dateStr;

  const getExpiryState = (expiryDate?: string): 'none' | 'expired' | 'soon' | 'valid' => {
    if (!expiryDate) return 'none';
    if (expiryDate < todayStr) return 'expired';
    const dToday = Date.parse(`${todayStr}T00:00:00+07:00`);
    const dExp = Date.parse(`${expiryDate}T00:00:00+07:00`);
    if (Number.isFinite(dToday) && Number.isFinite(dExp)) {
      const diffDays = (dExp - dToday) / (1000 * 60 * 60 * 24);
      if (diffDays <= 30) return 'soon';
    }
    return 'valid';
  };

  const filteredUsers = useMemo(() => {
    return users.filter((u) => {
      if (filterDept !== 'all' && u.departmentId !== filterDept && u.departmentName !== filterDept) {
        return false;
      }
      if (filterRole !== 'all' && normalizeRole(u.role) !== filterRole) return false;
      if (filterStatus !== 'all' && u.status !== filterStatus) return false;

      if (startDateFrom && (!u.startDate || u.startDate < startDateFrom)) return false;
      if (startDateTo && (!u.startDate || u.startDate > startDateTo)) return false;

      if (expiryFrom && (!u.membershipExpiryDate || u.membershipExpiryDate < expiryFrom)) return false;
      if (expiryTo && (!u.membershipExpiryDate || u.membershipExpiryDate > expiryTo)) return false;

      if (expiryQuickFilter === 'expired' && getExpiryState(u.membershipExpiryDate) !== 'expired') {
        return false;
      }
      if (expiryQuickFilter === 'expiring_30d') {
        const st = getExpiryState(u.membershipExpiryDate);
        if (st !== 'soon' && st !== 'expired') return false;
      }

      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const match =
          (u.fullName || '').toLowerCase().includes(q) ||
          (u.username || '').toLowerCase().includes(q) ||
          (u.employeeCode || '').toLowerCase().includes(q) ||
          (u.phoneNumber || '').toLowerCase().includes(q) ||
          (u.position || '').toLowerCase().includes(q) ||
          (u.departmentName || '').toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [
    users,
    search,
    filterDept,
    filterRole,
    filterStatus,
    startDateFrom,
    startDateTo,
    expiryFrom,
    expiryTo,
    expiryQuickFilter,
    todayStr,
  ]);

  const stats = useMemo(() => {
    const active = users.filter((u) => u.status === 'active').length;
    const volunteers = users.filter((u) => isVolunteerRole(u.role)).length;
    const employees = users.filter((u) => isEmployeeRole(u.role)).length;
    const expiringOrExpired = users.filter((u) => {
      const s = getExpiryState(u.membershipExpiryDate);
      return s === 'soon' || s === 'expired';
    }).length;
    const totalDocs = users.reduce((sum, u) => sum + (Array.isArray(u.documents) ? u.documents.length : 0), 0);
    return { active, volunteers, employees, expiringOrExpired, totalDocs };
  }, [users, todayStr]);

  const handleExportExcel = async () => {
    const filename = `ทะเบียนบุคลากรทั้งหมด_${todayStr}.xlsx`;
    exportPersonnelToExcel(filteredUsers, filename);
    await api.logExportAudit('EXCEL_PERSONNEL', filteredUsers.length, `ทะเบียนบุคลากร (${filteredUsers.length} คน)`);
  };

  const handleResetFilters = () => {
    setSearch('');
    setFilterDept('all');
    setFilterRole('all');
    setFilterStatus('all');
    setStartDateFrom('');
    setStartDateTo('');
    setExpiryFrom('');
    setExpiryTo('');
    setExpiryQuickFilter('all');
  };

  const handleDeleteUserDoc = async (userId: string, docId: string) => {
    setDeletingDocId(docId);
    try {
      const updatedUser = await api.deleteUserDocument(userId, docId);
      setDocModalUser(updatedUser);
      if (previewDoc?.id === docId) setPreviewDoc(null);
      await onRefresh?.();
    } catch (err: any) {
      console.warn('Delete user document error:', err);
    } finally {
      setDeletingDocId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-white rounded-3xl border border-slate-200 p-4 sm:p-6 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shadow-xs">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg sm:text-xl font-bold text-slate-900">บุคลากรทั้งหมด (Personnel Directory)</h2>
              <p className="text-xs text-slate-500">
                ทะเบียนประวัติพนักงานและอาสาสมัครแบบครบถ้วน พร้อมวันเริ่มงาน วันหมดอายุสมาชิก เอกสารแนบ และประวัติเข้าใช้งานล่าสุด
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onJumpToManageUsers && (
            <button
              type="button"
              onClick={onJumpToManageUsers}
              className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition cursor-pointer"
            >
              จัดการเพิ่ม/แก้ไขบัญชี
            </button>
          )}
          <button
            type="button"
            onClick={handleExportExcel}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs transition cursor-pointer"
          >
            <Download className="w-4 h-4" />
            Export Excel ({filteredUsers.length})
          </button>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200 p-3.5">
          <p className="text-[11px] font-medium text-slate-500">บุคลากรทั้งหมด</p>
          <p className="text-2xl font-bold text-slate-900 mt-0.5">{users.length} <span className="text-xs font-normal text-slate-400">คน</span></p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-3.5">
          <p className="text-[11px] font-medium text-slate-500">พนักงาน / เจ้าหน้าที่</p>
          <p className="text-2xl font-bold text-indigo-600 mt-0.5">{stats.employees} <span className="text-xs font-normal text-slate-400">คน</span></p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-3.5">
          <p className="text-[11px] font-medium text-slate-500">อาสาสมัคร</p>
          <p className="text-2xl font-bold text-emerald-600 mt-0.5">{stats.volunteers} <span className="text-xs font-normal text-slate-400">คน</span></p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-3.5">
          <p className="text-[11px] font-medium text-slate-500">สมาชิกใกล้หมดอายุ/หมดอายุ</p>
          <p className="text-2xl font-bold text-amber-600 mt-0.5">{stats.expiringOrExpired} <span className="text-xs font-normal text-slate-400">คน</span></p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-3.5 col-span-2 sm:col-span-1">
          <p className="text-[11px] font-medium text-slate-500">เอกสารแนบในระบบ</p>
          <p className="text-2xl font-bold text-sky-600 mt-0.5">{stats.totalDocs} <span className="text-xs font-normal text-slate-400">ไฟล์</span></p>
        </div>
      </div>

      {/* Filters Panel */}
      <div className="bg-white rounded-3xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-700">
            <Filter className="w-4 h-4 text-indigo-600" />
            ตัวกรองค้นหาบุคลากรละเอียด
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setExpiryQuickFilter((prev) => (prev === 'expiring_30d' ? 'all' : 'expiring_30d'))}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                expiryQuickFilter === 'expiring_30d'
                  ? 'bg-amber-600 text-white border-amber-600'
                  : 'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100'
              }`}
            >
              ใกล้หมดอายุใน 30 วัน
            </button>
            <button
              type="button"
              onClick={() => setExpiryQuickFilter((prev) => (prev === 'expired' ? 'all' : 'expired'))}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                expiryQuickFilter === 'expired'
                  ? 'bg-rose-600 text-white border-rose-600'
                  : 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
              }`}
            >
              บัตร/สมาชิกหมดอายุแล้ว
            </button>
            <button
              type="button"
              onClick={handleResetFilters}
              className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 text-slate-600 transition cursor-pointer"
            >
              ล้างตัวกรอง
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหา ชื่อ, เบอร์โทร, รหัส, ตำแหน่ง..."
              className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          <select
            value={filterDept}
            onChange={(e) => setFilterDept(e.target.value)}
            className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="all">ทุกแผนก / สังกัด ({departments.length})</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.code})
              </option>
            ))}
          </select>

          <select
            value={filterRole}
            onChange={(e) => setFilterRole(e.target.value)}
            className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="all">ทุกประเภทผู้ใช้</option>
            <option value="ROLE_EMPLOYEE">พนักงาน / เจ้าหน้าที่</option>
            <option value="ROLE_VOLUNTEER">อาสาสมัคร</option>
            <option value="ROLE_MANAGER">หัวหน้าแผนก (Manager)</option>
            <option value="ROLE_ADMIN">ผู้ดูแลระบบ (Admin)</option>
            <option value="ROLE_SUPER_ADMIN">Super Admin</option>
          </select>

          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="all">ทุกสถานะบัญชี ({stats.active}/{users.length} ใช้งาน)</option>
            <option value="active">ใช้งานปกติ (Active)</option>
            <option value="inactive">ระงับการใช้งาน (Suspended)</option>
          </select>
        </div>

        {/* Date Ranges: Start Date & Membership Expiry Date */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
          <div>
            <label className="block text-[10px] font-semibold text-slate-500 mb-1">วันเริ่มงาน (ตั้งแต่)</label>
            <input
              type="date"
              value={startDateFrom}
              onChange={(e) => setStartDateFrom(e.target.value)}
              className="w-full px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl"
            />
          </div>
          <div>
            <label className="block text-[10px] font-semibold text-slate-500 mb-1">วันเริ่มงาน (ถึง)</label>
            <input
              type="date"
              value={startDateTo}
              onChange={(e) => setStartDateTo(e.target.value)}
              className="w-full px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl"
            />
          </div>
          <div>
            <label className="block text-[10px] font-semibold text-slate-500 mb-1">วันหมดอายุสมาชิก (ตั้งแต่)</label>
            <input
              type="date"
              value={expiryFrom}
              onChange={(e) => setExpiryFrom(e.target.value)}
              className="w-full px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl"
            />
          </div>
          <div>
            <label className="block text-[10px] font-semibold text-slate-500 mb-1">วันหมดอายุสมาชิก (ถึง)</label>
            <input
              type="date"
              value={expiryTo}
              onChange={(e) => setExpiryTo(e.target.value)}
              className="w-full px-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl"
            />
          </div>
        </div>
      </div>

      {/* Directory Table */}
      <div className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
              <tr>
                <th className="p-3.5">บุคลากร / รหัส</th>
                <th className="p-3.5">แผนก / ตำแหน่ง</th>
                <th className="p-3.5">ประเภท / สถานะ</th>
                <th className="p-3.5">วันที่เริ่มงาน / หมดอายุ</th>
                <th className="p-3.5">การเข้าใช้งานล่าสุด (IP / อุปกรณ์)</th>
                <th className="p-3.5 text-center">เอกสารแนบ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-10 text-center text-slate-400">
                    ไม่พบบุคลากรที่ตรงกับเงื่อนไขการค้นหา
                  </td>
                </tr>
              ) : (
                filteredUsers.map((u) => {
                  const expState = getExpiryState(u.membershipExpiryDate);
                  const docs = Array.isArray(u.documents) ? u.documents : [];
                  return (
                    <tr key={u.id} className="hover:bg-slate-50/80 transition">
                      <td className="p-3.5">
                        <div className="font-bold text-slate-900">{u.fullName}</div>
                        <div className="text-[11px] text-slate-500 font-mono flex items-center gap-2 mt-0.5">
                          <span>@{u.username}</span>
                          <span className="text-slate-300">•</span>
                          <span>{u.employeeCode || '-'}</span>
                        </div>
                        {u.phoneNumber && (
                          <div className="text-[11px] text-slate-600 flex items-center gap-1 mt-0.5">
                            <Phone className="w-3 h-3 text-slate-400" /> {u.phoneNumber}
                          </div>
                        )}
                      </td>
                      <td className="p-3.5">
                        <div className="font-semibold text-slate-800 flex items-center gap-1">
                          <Building2 className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                          {u.departmentName || '-'}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">{u.position || '-'}</div>
                        {u.assignedLocationName && (
                          <div className="text-[10px] text-sky-600 flex items-center gap-1 mt-0.5 max-w-[200px] truncate">
                            <MapPin className="w-3 h-3 shrink-0" />
                            <span className="truncate">{u.assignedLocationName}</span>
                          </div>
                        )}
                      </td>
                      <td className="p-3.5 space-y-1">
                        <div>
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold ${
                              isSuperAdminRole(u.role)
                                ? 'bg-purple-100 text-purple-800'
                                : isAdminRole(u.role)
                                ? 'bg-amber-100 text-amber-800'
                                : isManagerRole(u.role)
                                ? 'bg-sky-100 text-sky-800'
                                : isVolunteerRole(u.role)
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-indigo-100 text-indigo-800'
                            }`}
                          >
                            <Shield className="w-3 h-3" />
                            {getRoleLabelThai(u.role)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 flex-wrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold ${
                              u.status === 'active'
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-rose-50 text-rose-700 border border-rose-200'
                            }`}
                          >
                            {u.status === 'active' ? 'ใช้งานปกติ' : 'ระงับสิทธิ์'}
                          </span>
                          {u.account_locked && (
                            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-rose-100 text-rose-700 border border-rose-300">
                              ถูกล็อกชั่วคราว
                            </span>
                          )}
                          {u.passwordDisabled && (
                            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                              ลบรหัสผ่านแล้ว
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="p-3.5 space-y-1">
                        <div className="text-[11px] text-slate-700 flex items-center gap-1">
                          <Calendar className="w-3.5 h-3.5 text-slate-400" />
                          เริ่มงาน: <span className="font-mono font-semibold">{u.startDate || '-'}</span>
                        </div>
                        <div className="text-[11px] flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5 text-slate-400" />
                          หมดอายุ:{' '}
                          {expState === 'none' ? (
                            <span className="text-slate-400">ไม่มีกำหนด</span>
                          ) : (
                            <span
                              className={`font-mono font-bold px-1.5 py-0.5 rounded ${
                                expState === 'expired'
                                  ? 'bg-rose-100 text-rose-700'
                                  : expState === 'soon'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-emerald-50 text-emerald-700'
                              }`}
                            >
                              {u.membershipExpiryDate}
                              {expState === 'expired' && ' (หมดอายุ)'}
                              {expState === 'soon' && ' (ใกล้หมดอายุ)'}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="p-3.5">
                        {u.lastLoginAt ? (
                          <div className="space-y-0.5 text-[11px]">
                            <div className="font-medium text-slate-800">
                              {getThaiDateTime(u.lastLoginAt).formattedDateTime}
                            </div>
                            <div className="text-slate-500 font-mono">IP: {u.lastLoginIp || '-'}</div>
                            {u.lastLoginDevice && (
                              <div className="text-slate-500 flex items-center gap-1">
                                <Laptop className="w-3 h-3 text-slate-400 shrink-0" />
                                <span className="truncate max-w-[180px]">{u.lastLoginDevice}</span>
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">ยังไม่เคยเข้าสู่ระบบหลังอัปเกรด</span>
                        )}
                      </td>
                      <td className="p-3.5 text-center">
                        <button
                          type="button"
                          onClick={() => setDocModalUser(u)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-semibold transition cursor-pointer ${
                            docs.length > 0
                              ? 'bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200'
                              : 'bg-slate-50 text-slate-500 border border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          <FileText className="w-3.5 h-3.5" />
                          {docs.length} ไฟล์
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Documents Modal */}
      {docModalUser && (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-5 sm:p-6 shadow-2xl space-y-4 max-h-[88dvh] flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-bold text-slate-900 text-base flex items-center gap-2">
                  <FileText className="w-5 h-5 text-sky-600" />
                  เอกสารแนบของ {docModalUser.fullName}
                </h3>
                <p className="text-xs text-slate-500">
                  {docModalUser.departmentName} • {docModalUser.employeeCode}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDocModalUser(null);
                  setPreviewDoc(null);
                }}
                className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="overflow-y-auto space-y-2.5 flex-1">
              {!docModalUser.documents || docModalUser.documents.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400">
                  บุคลากรรายนี้ยังไม่ได้อัปโหลดเอกสารเข้าระบบ
                </div>
              ) : (
                docModalUser.documents.map((doc) => (
                  <div
                    key={doc.id}
                    className="flex items-center justify-between gap-3 p-3 rounded-2xl border border-slate-200 bg-slate-50"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-800 truncate">{doc.name}</p>
                      <p className="text-[11px] text-slate-500">
                        {doc.mimeType} • {Math.max(1, Math.round(doc.sizeBytes / 1024))} KB •{' '}
                        {getThaiDateTime(doc.uploadedAt).formattedDateTime}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setPreviewDoc(doc)}
                        className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" /> ดู
                      </button>
                      <a
                        href={doc.dataUrl}
                        download={doc.name}
                        className="px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold flex items-center gap-1"
                      >
                        <Download className="w-3.5 h-3.5" /> โหลด
                      </a>
                      <button
                        type="button"
                        disabled={deletingDocId === doc.id}
                        onClick={() => handleDeleteUserDoc(docModalUser.id, doc.id)}
                        className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 cursor-pointer disabled:opacity-50"
                        title="ลบเอกสาร"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}

              {previewDoc && (
                <div className="mt-3 p-3 rounded-2xl border border-slate-200 bg-white space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-800">ตัวอย่างเอกสาร: {previewDoc.name}</span>
                    <button
                      type="button"
                      onClick={() => setPreviewDoc(null)}
                      className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      ปิดตัวอย่าง
                    </button>
                  </div>
                  {previewDoc.mimeType.startsWith('image/') ? (
                    <img
                      src={previewDoc.dataUrl}
                      alt={previewDoc.name}
                      className="max-h-72 w-auto mx-auto rounded-xl border border-slate-200"
                    />
                  ) : (
                    <iframe
                      title={previewDoc.name}
                      src={previewDoc.dataUrl}
                      className="w-full h-72 rounded-xl border border-slate-200"
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
