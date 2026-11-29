import React, { useState } from 'react';
import { User, UserDocument } from '../types';
import { api } from '../services/api';
import { getThaiDateTime } from '../utils/thaiTime';
import {
  UserCog,
  Save,
  Upload,
  FileText,
  Trash2,
  Eye,
  Download,
  Lock,
  CheckCircle2,
  AlertCircle,
  Calendar,
  Shield,
  Laptop,
  X,
} from 'lucide-react';

interface UserProfilePanelProps {
  user: User;
  onUserUpdated: (user: User) => void;
}

const DOC_CATEGORIES: { value: UserDocument['category']; label: string }[] = [
  { value: 'id_card', label: 'สำเนาบัตรประชาชน / บัตรเจ้าหน้าที่' },
  { value: 'certificate', label: 'ใบรับรอง / วุฒิบัตรอบรม' },
  { value: 'license', label: 'ใบอนุญาตขับขี่ / ใบอนุญาตปฏิบัติงาน' },
  { value: 'contract', label: 'เอกสารสัญญา / ใบสมัคร' },
  { value: 'other', label: 'เอกสารอื่นๆ' },
];

export const UserProfilePanel: React.FC<UserProfilePanelProps> = ({ user, onUserUpdated }) => {
  const [fullName, setFullName] = useState(user.fullName || '');
  const [phoneNumber, setPhoneNumber] = useState(user.phoneNumber || '');
  const [position, setPosition] = useState(user.position || '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [docCategory, setDocCategory] = useState<UserDocument['category']>('other');
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [previewDoc, setPreviewDoc] = useState<UserDocument | null>(null);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    if (!fullName.trim()) {
      setStatusMsg({ type: 'error', text: 'กรุณากรอกชื่อ-นามสกุล' });
      return;
    }
    setSavingProfile(true);
    try {
      const updated = await api.updateMyProfile({
        fullName: fullName.trim(),
        phoneNumber: phoneNumber.trim(),
        position: position.trim(),
        ...(newPassword.trim()
          ? { currentPassword: currentPassword.trim(), newPassword: newPassword.trim() }
          : {}),
      });
      onUserUpdated(updated);
      setCurrentPassword('');
      setNewPassword('');
      setStatusMsg({ type: 'success', text: 'บันทึกข้อมูลส่วนตัวเข้าสู่ Cloud Database เรียบร้อยแล้ว' });
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err?.message || 'ไม่สามารถบันทึกข้อมูลได้' });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setStatusMsg(null);
    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf'];
    if (!allowedTypes.includes(file.type.toLowerCase())) {
      setStatusMsg({ type: 'error', text: 'รองรับเฉพาะไฟล์รูปภาพ (.jpg, .png, .webp) หรือ PDF เท่านั้น' });
      return;
    }
    if (file.size > 1.8 * 1024 * 1024) {
      setStatusMsg({ type: 'error', text: 'ขนาดไฟล์ต้องไม่เกิน 1.8 MB ต่อไฟล์' });
      return;
    }

    setUploadingDoc(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('อ่านไฟล์ไม่สำเร็จ'));
        reader.readAsDataURL(file);
      });

      const res = await api.uploadMyDocument({
        name: file.name,
        mimeType: file.type.toLowerCase(),
        dataUrl,
        category: docCategory,
      });
      onUserUpdated(res.user);
      setStatusMsg({ type: 'success', text: `อัปโหลดเอกสาร "${file.name}" เข้าสู่ฐานข้อมูลกลางสำเร็จ` });
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err?.message || 'อัปโหลดเอกสารไม่สำเร็จ' });
    } finally {
      setUploadingDoc(false);
    }
  };

  const handleDeleteDoc = async (docId: string) => {
    setDeletingDocId(docId);
    setStatusMsg(null);
    try {
      const updated = await api.deleteMyDocument(docId);
      onUserUpdated(updated);
      if (previewDoc?.id === docId) setPreviewDoc(null);
      setStatusMsg({ type: 'success', text: 'ลบเอกสารเรียบร้อยแล้ว' });
    } catch (err: any) {
      setStatusMsg({ type: 'error', text: err?.message || 'ลบเอกสารไม่สำเร็จ' });
    } finally {
      setDeletingDocId(null);
    }
  };

  const documents = Array.isArray(user.documents) ? user.documents : [];

  return (
    <div className="space-y-6">
      {statusMsg && (
        <div
          className={`p-3.5 rounded-2xl text-xs font-semibold flex items-center gap-2 border ${
            statusMsg.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : 'bg-rose-50 text-rose-700 border-rose-200'
          }`}
        >
          {statusMsg.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{statusMsg.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Profile Edit Form */}
        <form
          onSubmit={handleSaveProfile}
          className="lg:col-span-6 bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4"
        >
          <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
            <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center">
              <UserCog className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-slate-900">แก้ไขข้อมูลส่วนตัว (Cloud Sync)</h3>
              <p className="text-[11px] text-slate-500">ข้อมูลทั้งหมดบันทึกตรงเข้าฐานข้อมูลกลางและแสดงต่อผู้ดูแลระบบทันที</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 p-3 rounded-2xl bg-slate-50 border border-slate-100 text-xs">
            <div>
              <span className="text-[10px] text-slate-400 block">รหัสบุคลากร / สิทธิ์</span>
              <span className="font-bold text-slate-800 flex items-center gap-1">
                <Shield className="w-3.5 h-3.5 text-indigo-600" />
                {user.employeeCode} ({user.role === 'volunteer' ? 'อาสาสมัคร' : user.role === 'admin' ? 'Admin' : 'พนักงาน'})
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">สังกัด / แผนก</span>
              <span className="font-bold text-slate-800">{user.departmentName}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">วันที่เริ่มงาน</span>
              <span className="font-mono text-slate-700 flex items-center gap-1">
                <Calendar className="w-3 h-3 text-slate-400" /> {user.startDate || '-'}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block">วันหมดอายุสมาชิก</span>
              <span className="font-mono text-slate-700">{user.membershipExpiryDate || 'ไม่มีกำหนด'}</span>
            </div>
          </div>

          <div className="space-y-3 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">ชื่อ-นามสกุล *</label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">เบอร์โทรศัพท์</label>
                <input
                  type="tel"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="08X-XXX-XXXX"
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">ตำแหน่ง</label>
                <input
                  type="text"
                  value={position}
                  onChange={(e) => setPosition(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100 space-y-2.5">
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700">
                <Lock className="w-3.5 h-3.5 text-slate-500" />
                เปลี่ยนรหัสผ่าน (เว้นว่างไว้หากไม่ต้องการเปลี่ยน)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="รหัสผ่านปัจจุบัน"
                  className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <input
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="รหัสผ่านใหม่ (อย่างน้อย 6 ตัว)"
                  className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>
          </div>

          {user.lastLoginAt && (
            <div className="text-[11px] text-slate-500 bg-slate-50 rounded-xl p-2.5 flex items-center gap-2">
              <Laptop className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>
                เข้าสู่ระบบล่าสุด: {getThaiDateTime(user.lastLoginAt).formattedDateTime} • IP: {user.lastLoginIp || '-'}
              </span>
            </div>
          )}

          <button
            type="submit"
            disabled={savingProfile}
            className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            {savingProfile ? 'กำลังบันทึกข้อมูลเข้าสู่ระบบกลาง...' : 'บันทึกข้อมูลส่วนตัว'}
          </button>
        </form>

        {/* Right: Document Upload & List */}
        <div className="lg:col-span-6 bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
          <div className="flex items-center gap-2.5 border-b border-slate-100 pb-3">
            <div className="w-9 h-9 rounded-xl bg-sky-600 text-white flex items-center justify-center">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-slate-900">เอกสารส่วนตัว & ใบรับรอง ({documents.length}/12)</h3>
              <p className="text-[11px] text-slate-500">รองรับไฟล์รูปภาพ JPG, PNG, WEBP และเอกสาร PDF (ไม่เกิน 1.8 MB/ไฟล์)</p>
            </div>
          </div>

          <div className="bg-slate-50 border border-dashed border-slate-300 rounded-2xl p-4 space-y-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">หมวดหมู่เอกสาร</label>
              <select
                value={docCategory}
                onChange={(e) => setDocCategory(e.target.value as UserDocument['category'])}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-xl"
              >
                {DOC_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <label className="w-full py-3 px-4 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer transition">
              <Upload className="w-4 h-4" />
              {uploadingDoc ? 'กำลังอัปโหลดเอกสาร...' : 'เลือกไฟล์เพื่ออัปโหลดเข้า Cloud Database'}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
                disabled={uploadingDoc}
                onChange={handleFileUpload}
                className="hidden"
              />
            </label>
          </div>

          <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
            {documents.length === 0 ? (
              <div className="text-center py-8 text-xs text-slate-400">
                ยังไม่มีเอกสารที่อัปโหลด
              </div>
            ) : (
              documents.map((doc) => (
                <div
                  key={doc.id}
                  className="flex items-center justify-between gap-2.5 p-3 rounded-2xl border border-slate-200 bg-slate-50/70"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-800 truncate">{doc.name}</div>
                    <div className="text-[11px] text-slate-500">
                      {DOC_CATEGORIES.find((c) => c.value === doc.category)?.label || 'เอกสาร'} •{' '}
                      {Math.max(1, Math.round(doc.sizeBytes / 1024))} KB
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setPreviewDoc(doc)}
                      className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" /> ดู
                    </button>
                    <a
                      href={doc.dataUrl}
                      download={doc.name}
                      className="px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-semibold flex items-center gap-1"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </a>
                    <button
                      type="button"
                      disabled={deletingDocId === doc.id}
                      onClick={() => handleDeleteDoc(doc.id)}
                      className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {previewDoc && (
            <div className="p-3 rounded-2xl border border-slate-200 bg-slate-50 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800 truncate">{previewDoc.name}</span>
                <button
                  type="button"
                  onClick={() => setPreviewDoc(null)}
                  className="p-1 rounded-lg hover:bg-slate-200 text-slate-500 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              {previewDoc.mimeType.startsWith('image/') ? (
                <img
                  src={previewDoc.dataUrl}
                  alt={previewDoc.name}
                  className="max-h-64 mx-auto rounded-xl border border-slate-200"
                />
              ) : (
                <iframe
                  title={previewDoc.name}
                  src={previewDoc.dataUrl}
                  className="w-full h-64 rounded-xl border border-slate-200"
                />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
