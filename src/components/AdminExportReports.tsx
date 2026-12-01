import React, { useState } from 'react';
import { AttendanceRecord, Department, normalizeRole, isVolunteerRole, getRoleLabelThai } from '../types';
import { api } from '../services/api';
import { FileSpreadsheet, FileText, Calendar, QrCode } from 'lucide-react';
import { exportToExcel, exportToCSV, exportToPDF } from '../utils/export';
import { getThaiDateTime, getThaiDateOffsetStr, getThaiMonthStartStr } from '../utils/thaiTime';

interface AdminExportReportsProps {
  records: AttendanceRecord[];
  departments: Department[];
}

export const AdminExportReports: React.FC<AdminExportReportsProps> = ({
  records,
  departments,
}) => {
  const [filterRole, setFilterRole] = useState('all');
  const [filterDept, setFilterDept] = useState('all');
  const [dateRangeMode, setDateRangeMode] = useState<'today' | '7days' | 'month' | 'custom' | 'all'>('7days');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [isExportingPdf, setIsExportingPdf] = useState(false);

  const todayStr = getThaiDateTime().dateStr;
  const sevenDaysAgo = getThaiDateOffsetStr(7);
  const firstDayOfMonth = getThaiMonthStartStr();

  const filteredRecords = records.filter((r) => {
    if (filterRole !== 'all' && normalizeRole(r.userRole) !== filterRole) return false;
    if (filterDept !== 'all' && r.departmentId !== filterDept) return false;

    if (dateRangeMode === 'today') {
      return r.date === todayStr;
    } else if (dateRangeMode === '7days') {
      return r.date >= sevenDaysAgo;
    } else if (dateRangeMode === 'month') {
      return r.date >= firstDayOfMonth;
    } else if (dateRangeMode === 'custom') {
      if (startDate && r.date < startDate) return false;
      if (endDate && r.date > endDate) return false;
    }
    return true;
  });

  const checkInsCount = filteredRecords.filter((r) => r.type === 'check_in').length;
  const checkOutsCount = filteredRecords.filter((r) => r.type === 'check_out').length;
  const volunteersCount = filteredRecords.filter((r) => isVolunteerRole(r.userRole)).length;

  const filterSummary = `ช่วง: ${dateRangeMode}, บทบาท: ${filterRole}, แผนก: ${filterDept}`;

  const handleDownloadExcel = () => {
    const filename = `รายงานการลงเวลา_${getThaiDateTime().dateStr}.xlsx`;
    exportToExcel(filteredRecords, filename);
    void api.logExportAudit('EXCEL', filteredRecords.length, filterSummary);
  };

  const handleDownloadCSV = () => {
    const filename = `รายงานการลงเวลา_${getThaiDateTime().dateStr}.csv`;
    exportToCSV(filteredRecords, filename);
    void api.logExportAudit('CSV', filteredRecords.length, filterSummary);
  };

  const handlePrint = async () => {
    setIsExportingPdf(true);
    try {
      const filename = `รายงานการลงเวลา_${getThaiDateTime().dateStr}.pdf`;
      await exportToPDF(filteredRecords, filename, 'รายงานการลงเวลาเข้า-ออกงานและภารกิจ');
      void api.logExportAudit('PDF_QR', filteredRecords.length, filterSummary);
    } finally {
      setIsExportingPdf(false);
    }
  };

  return (
    <div className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-xs p-3.5 sm:p-6 space-y-5 sm:space-y-6 w-full min-w-0">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-base sm:text-lg font-bold text-slate-800 flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-emerald-600" /> ดึงรายงานการลงเวลา & ส่งออกไฟล์ (Export Reports)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            ส่งออกไฟล์ Excel (.xlsx), CSV หรือ PDF พร้อมภาพถ่ายยืนยันตัวตน พิกัด GPS ลิงก์แผนที่ IP/อุปกรณ์ และ QR Verification Code
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-semibold self-start">
          <QrCode className="w-4 h-4" /> มี QR Code ยืนยันในรายงาน PDF ทุกรายการ
        </span>
      </div>

      {/* Filter Controls */}
      <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-slate-700 flex items-center gap-1">
            <Calendar className="w-3.5 h-3.5 text-slate-500" /> ช่วงเวลา:
          </span>
          {(['today', '7days', 'month', 'all', 'custom'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setDateRangeMode(mode)}
              className={`px-3 py-1.5 rounded-xl text-xs font-medium transition cursor-pointer ${
                dateRangeMode === mode
                  ? 'bg-indigo-600 text-white'
                  : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
              }`}
            >
              {mode === 'today'
                ? 'วันนี้'
                : mode === '7days'
                ? '7 วันล่าสุด'
                : mode === 'month'
                ? 'เดือนนี้'
                : mode === 'all'
                ? 'ทั้งหมด'
                : 'กำหนดช่วงวันที่เอง'}
            </button>
          ))}
        </div>

        {dateRangeMode === 'custom' && (
          <div className="flex flex-wrap items-center gap-3 pt-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-slate-600">ตั้งแต่วันที่:</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-slate-600">ถึงวันที่:</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg"
              />
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">บทบาท / สิทธิ์</label>
            <select
              value={filterRole}
              onChange={(e) => setFilterRole(e.target.value)}
              className="w-full text-xs p-2 bg-white rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="all">ทั้งหมด (พนักงาน, อาสาสมัคร, Admin)</option>
              <option value="ROLE_EMPLOYEE">เฉพาะพนักงาน</option>
              <option value="ROLE_VOLUNTEER">เฉพาะอาสาสมัคร</option>
              <option value="ROLE_ADMIN">เฉพาะผู้ดูแลระบบ (Admin)</option>
              <option value="ROLE_SUPER_ADMIN">เฉพาะ Super Admin</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">กลุ่ม / แผนก</label>
            <select
              value={filterDept}
              onChange={(e) => setFilterDept(e.target.value)}
              className="w-full text-xs p-2 bg-white rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="all">ทุกแผนก / ทุกกลุ่ม</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-indigo-50/60 p-3.5 rounded-2xl border border-indigo-100 text-center">
          <p className="text-[11px] text-indigo-700 font-medium">รายการในรายงาน</p>
          <p className="text-xl sm:text-2xl font-bold text-indigo-900 mt-0.5">{filteredRecords.length}</p>
          <p className="text-[10px] text-indigo-600/80">รายการทั้งหมด</p>
        </div>

        <div className="bg-emerald-50/60 p-3.5 rounded-2xl border border-emerald-100 text-center">
          <p className="text-[11px] text-emerald-700 font-medium">บันทึกเข้างาน</p>
          <p className="text-xl sm:text-2xl font-bold text-emerald-900 mt-0.5">{checkInsCount}</p>
          <p className="text-[10px] text-emerald-600/80">ครั้ง (Check-In)</p>
        </div>

        <div className="bg-rose-50/60 p-3.5 rounded-2xl border border-rose-100 text-center">
          <p className="text-[11px] text-rose-700 font-medium">บันทึกออกงาน</p>
          <p className="text-xl sm:text-2xl font-bold text-rose-900 mt-0.5">{checkOutsCount}</p>
          <p className="text-[10px] text-rose-600/80">ครั้ง (Check-Out)</p>
        </div>

        <div className="bg-sky-50/60 p-3.5 rounded-2xl border border-sky-100 text-center">
          <p className="text-[11px] text-sky-700 font-medium">รายการอาสาสมัคร</p>
          <p className="text-xl sm:text-2xl font-bold text-sky-900 mt-0.5">{volunteersCount}</p>
          <p className="text-[10px] text-sky-600/80">ภารกิจชุมชน</p>
        </div>
      </div>

      {/* Action Download Buttons */}
      <div className="p-4 bg-gradient-to-r from-slate-900 to-indigo-950 text-white rounded-2xl flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="min-w-0">
          <h4 className="font-bold text-sm sm:text-base">ดาวน์โหลดรายงานมาตรฐานองค์กร</h4>
          <p className="text-xs text-slate-300">
            รวมรูปถ่าย, พิกัด GPS + แผนที่, IP Address, อุปกรณ์ และรหัสยืนยัน QR Code พร้อมบันทึก Audit Log อัตโนมัติ
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 w-full lg:w-auto shrink-0">
          <button
            type="button"
            disabled={filteredRecords.length === 0}
            onClick={handleDownloadExcel}
            className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 transition shadow-sm active:scale-95 disabled:opacity-50 cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4 shrink-0" />
            <span>ดาวน์โหลด Excel (.xlsx)</span>
          </button>

          <button
            type="button"
            disabled={filteredRecords.length === 0}
            onClick={handleDownloadCSV}
            className="px-4 py-2.5 bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 transition shadow-sm active:scale-95 disabled:opacity-50 cursor-pointer"
          >
            <FileText className="w-4 h-4 shrink-0" />
            <span>ดาวน์โหลด CSV (.csv)</span>
          </button>

          <button
            type="button"
            disabled={filteredRecords.length === 0 || isExportingPdf}
            onClick={handlePrint}
            className="px-4 py-2.5 bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold rounded-xl flex items-center justify-center gap-1.5 transition shadow-sm active:scale-95 disabled:opacity-50 cursor-pointer"
          >
            <QrCode className="w-4 h-4 shrink-0" />
            <span>{isExportingPdf ? 'กำลังสร้าง PDF + QR...' : 'ดาวน์โหลด PDF + QR'}</span>
          </button>
        </div>
      </div>

      {/* Preview Table */}
      <div>
        <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
          ตัวอย่างข้อมูลที่จะส่งออก (แสดง 5 รายการแรก)
        </h4>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100 text-slate-600 font-semibold border-b border-slate-200">
                <th className="py-2.5 px-3">วัน - เวลา</th>
                <th className="py-2.5 px-3">ชื่อ - นามสกุล</th>
                <th className="py-2.5 px-3">บทบาท</th>
                <th className="py-2.5 px-3">แผนก</th>
                <th className="py-2.5 px-3">ประเภท</th>
                <th className="py-2.5 px-3">สถานที่</th>
                <th className="py-2.5 px-3">IP / QR Code</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredRecords.slice(0, 5).map((r) => (
                <tr key={r.id} className="hover:bg-slate-50">
                  <td className="py-2 px-3 font-mono text-[11px]">{r.date} {r.time}</td>
                  <td className="py-2 px-3 font-medium text-slate-800">{r.userName}</td>
                  <td className="py-2 px-3 text-slate-600">
                    {getRoleLabelThai(r.userRole)}
                  </td>
                  <td className="py-2 px-3 text-slate-600">{r.departmentName}</td>
                  <td className="py-2 px-3">
                    <span className={r.type === 'check_in' ? 'text-emerald-600 font-semibold' : 'text-rose-600 font-semibold'}>
                      {r.type === 'check_in' ? 'เข้างาน' : 'ออกงาน'}
                    </span>
                  </td>
                  <td className="py-2 px-3 text-slate-500 max-w-[180px] truncate">{r.locationName}</td>
                  <td className="py-2 px-3 font-mono text-[10px] text-slate-500">
                    <div>{r.ipAddress || '-'}</div>
                    <div className="text-indigo-600">{r.qrVerificationCode || '-'}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
