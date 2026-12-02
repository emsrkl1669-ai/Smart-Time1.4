import React, { useState, useEffect } from 'react';
import {
  User,
  Department,
  Role,
  WorkLocation,
  UserDocument,
  isAdminRole,
  isSuperAdminRole,
  isManagerRole,
  isVolunteerRole,
  normalizeRole,
  hasVolunteerPositionPrefix,
  canManageTargetRole,
  getRoleLabelThai,
} from '../types';
import { triggerBrowserDownload } from '../utils/export';
import { getThaiDateTime } from '../utils/thaiTime';
import {
  Users,
  UserPlus,
  Trash2,
  Edit,
  Shield,
  Briefcase,
  HeartHandshake,
  Search,
  Building2,
  Phone,
  Key,
  X,
  Check,
  PlusCircle,
  Tag,
  AlertCircle,
  MapPin,
  Sparkles,
  Copy,
  Database,
  Smartphone,
  Lock,
  Unlock,
  Eye,
  EyeOff,
  QrCode,
  Share2,
  UploadCloud,
  Download,
  FileSpreadsheet,
  KeyRound,
  Ban,
  CheckCircle2,
  FileText,
  Calendar,
  ShieldCheck,
} from 'lucide-react';
import { api, getPublicAppUrl, copyTextToClipboard, normalizeIdentifier, normalizePassword } from '../services/api';

interface AdminUserManagementProps {
  currentUser?: User | null;
  users: User[];
  departments: Department[];
  locations?: WorkLocation[];
  sessionPasswords?: Record<string, string>;
  onPasswordIssued?: (entries: Record<string, string>) => void;
  onPasswordRemoved?: (userId: string) => void;
  onRefresh: () => void;
  onShareUser?: (user: User) => void;
}

function generateClientTempPassword(length = 8): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const buf = new Uint32Array(length);
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < length; i++) buf[i] = Math.floor(Math.random() * alphabet.length);
  }
  return Array.from(buf, (n) => alphabet.charAt(n % alphabet.length)).join('');
}

// 9 Required Departments in Exact Order
export const STANDARD_DEPARTMENTS: { id: string; name: string; code: string; color: string; description: string }[] = [
  { id: 'dep_ems_rescue', name: 'กู้ชีพ-กู้ภัย', code: 'EMS', color: '#ef4444', description: 'งานกู้ชีพฉุกเฉิน ปฐมพยาบาล และกู้ภัยทางการแพทย์' },
  { id: 'dep_rescue', name: 'กู้ภัย', code: 'RESCUE', color: '#f97316', description: 'งานบรรเทาสาธารณภัย อุบัติเหตุ ค้นหาและช่วยชีวิต' },
  { id: 'dep_social_welfare', name: 'สังคมสงเคราะห์', code: 'SOC', color: '#059669', description: 'ช่วยเหลือผู้ยากไร้ แจกจ่ายสิ่งของและสงเคราะห์ชุมชน' },
  { id: 'dep_admin_mgmt', name: 'บริหาร', code: 'ADM', color: '#4f46e5', description: 'บริหารงานองค์กร บุคลากร และงานสารบรรณ' },
  { id: 'dep_accounting', name: 'บัญชี', code: 'ACC', color: '#0284c7', description: 'งานบัญชี การเงิน และการจัดซื้อจัดจ้าง' },
  { id: 'dep_donation', name: 'บริจาค', code: 'DON', color: '#ec4899', description: 'งานรับบริจาค จัดการกองทุน และออกใบเสร็จสมทบทุน' },
  { id: 'dep_security', name: 'รปภ.', code: 'SEC', color: '#475569', description: 'งานรักษาความปลอดภัยและการจราจรสถานที่' },
  { id: 'dep_housekeeping', name: 'แม่บ้าน', code: 'CLN', color: '#14b8a6', description: 'งานดูแลความสะอาด สุขอนามัย และสถานที่' },
  { id: 'dep_general', name: 'ทั่วไป', code: 'GEN', color: '#6b7280', description: 'งานสนับสนุนทั่วไป ภารกิจประสานงาน และอื่นๆ' },
];

// Presets for positions (Admin สามารถกำหนดตำแหน่งได้เองอย่างอิสระ)
export const POSITION_PRESETS = [
  'เจ้าหน้าที่กู้ชีพฉุกเฉิน (EMT / AEMT)',
  'พลขับรถพยาบาล / รถกู้ชีพ',
  'เจ้าหน้าที่กู้ภัยและตัดถ่าง',
  'เจ้าหน้าที่วิทยุสื่อสารและศูนย์สั่งการ 1669',
  'เจ้าหน้าที่สังคมสงเคราะห์',
  'ผู้จัดการฝ่ายบริหาร',
  'เจ้าหน้าที่บัญชีและการเงิน',
  'เจ้าหน้าที่จุดรับบริจาค',
  'เจ้าหน้าที่รักษาความปลอดภัย (รปภ.)',
  'พนักงานดูแลสถานที่ (แม่บ้าน)',
  'อาสาสมัครกู้ภัยประจำจุด',
  'หัวหน้าชุดปฏิบัติการ',
  'เจ้าหน้าที่ประสานงานทั่วไป',
];

export const AdminUserManagement: React.FC<AdminUserManagementProps> = ({
  currentUser,
  users,
  departments,
  locations = [],
  sessionPasswords = {},
  onPasswordIssued,
  onPasswordRemoved,
  onRefresh,
  onShareUser,
}) => {
  const actorRole = normalizeRole(currentUser?.role || 'ROLE_ADMIN');
  const actorIsSuperAdmin = isSuperAdminRole(actorRole);
  // Always guarantee the 9 required departments in order, merged with custom ones
  const allDepartments = React.useMemo(() => {
    const list: Department[] = [];
    const addedNames = new Set<string>();

    // 1. First add the 9 standard departments
    STANDARD_DEPARTMENTS.forEach((std) => {
      const existing = departments.find((d) => d.id === std.id || d.name === std.name);
      list.push(
        existing || {
          id: std.id,
          name: std.name,
          code: std.code,
          color: std.color,
          description: std.description,
          lineNotifyToken: '',
          notifyOnCheckIn: true,
          notifyOnCheckOut: true,
        }
      );
      addedNames.add(std.name);
    });

    // 2. Append any extra custom departments created by Admin
    departments.forEach((d) => {
      if (!addedNames.has(d.name)) {
        list.push(d);
        addedNames.add(d.name);
      }
    });

    return list;
  }, [departments]);

  const [activeTab, setActiveTab] = useState<'users' | 'credentials' | 'departments'>('users');
  const [searchQuery, setSearchQuery] = useState('');
  const [filterRole, setFilterRole] = useState<string>('all');
  const [filterDepartment, setFilterDepartment] = useState<string>('all');

  // User Modals
  const [isAddUserOpen, setIsAddUserOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [userFormData, setUserFormData] = useState({
    username: '',
    password: '',
    fullName: '',
    role: 'ROLE_EMPLOYEE' as Role,
    departmentId: 'dep_ems_rescue',
    position: '',
    assignedLocationId: '',
    phoneNumber: '',
    employeeCode: '',
    status: 'active' as 'active' | 'inactive',
    startDate: '',
    membershipExpiryDate: '',
  });

  // Department Modals
  const [isDeptModalOpen, setIsDeptModalOpen] = useState(false);
  const [editingDept, setEditingDept] = useState<Department | null>(null);
  const [deptFormData, setDeptFormData] = useState({
    name: '',
    code: '',
    color: '#0284c7',
    description: '',
    lineNotifyToken: '',
    notifyOnCheckIn: true,
    notifyOnCheckOut: true,
  });

  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);
  const [csvError, setCsvError] = useState<string | null>(null);
  const [deleteConfirmUser, setDeleteConfirmUser] = useState<User | null>(null);
  const [removePasswordUser, setRemovePasswordUser] = useState<User | null>(null);
  const [deleteConfirmDept, setDeleteConfirmDept] = useState<Department | null>(null);
  const [docModalUser, setDocModalUser] = useState<User | null>(null);
  const [previewDoc, setPreviewDoc] = useState<UserDocument | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [showRoleMatrix, setShowRoleMatrix] = useState(false);

  // User passwords and credentials distribution (In-memory session map only, never persisted in plaintext)
  const [localPasswordsMap, setLocalPasswordsMap] = useState<Record<string, string>>({});
  const passwordsMap = React.useMemo(
    () => ({ ...localPasswordsMap, ...sessionPasswords }),
    [localPasswordsMap, sessionPasswords]
  );
  const recordIssuedPasswords = (entries: Record<string, string>) => {
    setLocalPasswordsMap((prev) => ({ ...prev, ...entries }));
    onPasswordIssued?.(entries);
  };
  const [copiedUserId, setCopiedUserId] = useState<string | null>(null);
  const [copiedUsernameId, setCopiedUsernameId] = useState<string | null>(null);
  const [copiedToast, setCopiedToast] = useState<string | null>(null);
  const [resetModalUser, setResetModalUser] = useState<User | null>(null);
  const [resetPasswordInput, setResetPasswordInput] = useState('');
  const [resetRequireChange, setResetRequireChange] = useState(false);
  const [showPasswordMap, setShowPasswordMap] = useState<Record<string, boolean>>({});
  const [revealAllSessionPasswords, setRevealAllSessionPasswords] = useState(false);

  // Credentials Directory Bulk Issuance States
  const [selectedCredentialUserIds, setSelectedCredentialUserIds] = useState<string[]>([]);
  const [isBulkResetOpen, setIsBulkResetOpen] = useState(false);
  const [bulkMode, setBulkMode] = useState<'random' | 'custom'>('random');
  const [bulkCustomPassword, setBulkCustomPassword] = useState('');
  const [bulkRequireChange, setBulkRequireChange] = useState(true);
  const [bulkError, setBulkError] = useState<string | null>(null);

  // CSV Import/Export Modal states
  const [isCsvImportOpen, setIsCsvImportOpen] = useState(false);
  const [csvTextContent, setCsvTextContent] = useState('');
  const [isImportingCsv, setIsImportingCsv] = useState(false);
  const [csvPreviewRows, setCsvPreviewRows] = useState<any[]>([]);

  const handleExportUsersCsv = () => {
    const csvSafe = (val: unknown) => {
      const str = String(val ?? '').replace(/\r?\n/g, ' ');
      const formulaSafe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
      return `"${formulaSafe.replace(/"/g, '""')}"`;
    };
    const headers = [
      'ลำดับ',
      'รหัสพนักงาน',
      'ชื่อ-นามสกุล',
      'สิทธิ์/บทบาท',
      'กลุ่ม/แผนก',
      'ตำแหน่ง',
      'เบอร์โทรศัพท์',
      'Username',
      'รหัสผ่าน / สถานะรหัสผ่าน',
      'สถานะบัญชี',
      'เข้าสู่ระบบล่าสุด',
      'จุดปฏิบัติงาน',
    ];
    const rows = users.map((u, i) => {
      const issuedPw = passwordsMap[u.id];
      const pwCell = issuedPw
        ? issuedPw
        : u.passwordDisabled
        ? 'ปิดใช้งานรหัสผ่าน'
        : 'เข้ารหัส bcrypt-12 (ออกรหัสชั่วคราวใหม่ได้)';
      const accountState = u.account_locked
        ? 'ถูกล็อก'
        : u.status === 'active'
        ? 'ใช้งานปกติ'
        : 'ระงับการใช้งาน';
      const roleThai = getRoleLabelThai(u.role);
      return [
        i + 1,
        csvSafe(u.employeeCode || ''),
        csvSafe(u.fullName),
        csvSafe(roleThai),
        csvSafe(u.departmentName || ''),
        csvSafe(u.position || ''),
        csvSafe(u.phoneNumber || ''),
        csvSafe(u.username),
        csvSafe(pwCell),
        csvSafe(accountState),
        csvSafe(u.last_login || u.lastLoginAt || '-'),
        csvSafe(u.assignedLocationName || ''),
      ].join(',');
    });

    const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    triggerBrowserDownload(blob, `smart_attendance_credentials_${getThaiDateTime().dateStr}.csv`);
  };

  const parseCsvPreview = (text: string) => {
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const parsed = [];
    for (const line of lines) {
      const row: string[] = [];
      let cur = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === '"') inQuotes = !inQuotes;
        else if (c === ',' && !inQuotes) {
          row.push(cur.trim());
          cur = '';
        } else cur += c;
      }
      row.push(cur.trim());
      if (row.length >= 2) {
        parsed.push(row);
      }
    }
    setCsvPreviewRows(parsed);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      const text = evt.target?.result as string;
      if (text) {
        setCsvTextContent(text);
        parseCsvPreview(text);
      }
    };
    reader.readAsText(file, 'utf-8');
  };

  const handleCommitCsvImport = async () => {
    if (csvPreviewRows.length === 0) return;
    setIsImportingCsv(true);
    try {
      const payload = csvPreviewRows.map((row) => {
        const num = parseInt(row[0], 10);
        const fullName = (row[1] || '').replace(/\s+/g, ' ').trim();
        let code = '';
        let position = '';
        let phone = '';

        if (num <= 23 && row.length >= 5) {
          code = (row[2] || '').trim();
          position = (row[3] || '').replace(/\s+/g, ' ').trim();
          phone = (row[4] || '').trim();
        } else {
          position = (row[2] || '').replace(/\s+/g, ' ').trim();
          phone = (row[3] || '').trim();
          const matchCallsign = position.match(/\d{3}/);
          code = matchCallsign ? matchCallsign[0] : String(num);
        }

        const digits = phone.replace(/\D/g, '');
        if (digits.length >= 10) {
          const d = digits.substring(0, 10);
          phone = `${d.substring(0, 3)}-${d.substring(3, 6)}-${d.substring(6)}`;
        } else if (digits.length === 9) {
          phone = `${digits.substring(0, 2)}-${digits.substring(2, 5)}-${digits.substring(5)}`;
        }

        let departmentId = 'dep_ems_rescue';
        let departmentName = 'กู้ชีพ-กู้ภัย';

        if (position.includes('บัญชี') || position.includes('การเงิน')) {
          departmentId = 'dep_accounting';
          departmentName = 'บัญชี';
        } else if (position.includes('รับบริจาค')) {
          departmentId = 'dep_donation';
          departmentName = 'บริจาค';
        } else if (position.includes('แม่บ้าน')) {
          departmentId = 'dep_housekeeping';
          departmentName = 'แม่บ้าน';
        } else if (position.includes('รักษาความปลอดภัย') || position.includes('รปภ')) {
          departmentId = 'dep_security';
          departmentName = 'รปภ.';
        } else if (position.includes('ขับรถบริการ') || position.includes('สโตร์')) {
          departmentId = 'dep_general';
          departmentName = 'ทั่วไป';
        } else if (position.includes('สังคมสงเคราะห์') || position.includes('สารสนเทศ')) {
          departmentId = 'dep_social_welfare';
          departmentName = 'สังคมสงเคราะห์';
        } else if (position.includes('กู้ภัย') && !position.includes('กู้ชีพ')) {
          departmentId = 'dep_rescue';
          departmentName = 'กู้ภัย';
        }

        const strippedName = fullName
          .replace(/^(?:ว่าที่\s*ร\.ต\.|ว่าที่ร้อยตรี|ด\.ต\.|ร\.ต\.ต\.|ร\.ต\.ท\.|ร\.ต\.อ\.|พ\.ต\.ต\.|นายแพทย์|แพทย์หญิง|นางสาว|น\.ส\.|นาง|นาย|ด\.ช\.|ด\.ญ\.)\s*/u, '')
          .replace(/\([^)]*\)/g, '')
          .trim();
        const firstName = (strippedName.split(/\s+/)[0] || strippedName || `user${num || 1}`).trim();
        const thaiToEnMap: Record<string, string> = {
          'ก': 'k', 'ข': 'kh', 'ฃ': 'kh', 'ค': 'kh', 'ฅ': 'kh', 'ฆ': 'kh', 'ง': 'ng',
          'จ': 'j', 'ฉ': 'ch', 'ช': 'ch', 'ซ': 's', 'ฌ': 'ch', 'ญ': 'y', 'ฎ': 'd',
          'ฏ': 't', 'ฐ': 'th', 'ฑ': 'th', 'ฒ': 'th', 'ณ': 'n', 'ด': 'd', 'ต': 't',
          'ถ': 'th', 'ท': 'th', 'ธ': 'th', 'น': 'n', 'บ': 'b', 'ป': 'p', 'ผ': 'ph',
          'ฝ': 'f', 'พ': 'ph', 'ฟ': 'f', 'ภ': 'ph', 'ม': 'm', 'ย': 'y', 'ร': 'r',
          'ล': 'l', 'ว': 'w', 'ศ': 's', 'ษ': 's', 'ส': 's', 'ห': 'h', 'ฬ': 'l',
          'อ': 'o', 'ฮ': 'h',
          'ะ': 'a', 'า': 'a', 'ิ': 'i', 'ี': 'i', 'ึ': 'ue', 'ื': 'ue', 'ุ': 'u', 'ู': 'u',
          'เ': 'e', 'แ': 'ae', 'โ': 'o', 'ไ': 'ai', 'ใ': 'ai', 'ำ': 'am', 'ั': 'a',
        };
        const enSlug =
          Array.from(String(firstName))
            .map((ch: string) => (/[a-zA-Z0-9]/.test(ch) ? ch.toLowerCase() : thaiToEnMap[ch] ?? ''))
            .join('')
            .replace(/[^a-z0-9]/g, '')
            .slice(0, 12) || `user${num || 1}`;

        let role: Role = 'ROLE_EMPLOYEE';
        let username = enSlug;
        let employeeCode = code;
        let defaultPassword = '123456';

        if (num === 2 || fullName.includes('กริชพิพัฒน์')) {
          role = 'ROLE_SUPER_ADMIN';
          username = 'kritpipat';
          employeeCode = code || '03';
          defaultPassword = 'Krit@2026';
        } else if (fullName.includes('ศาตพร')) {
          role = 'ROLE_ADMIN';
          username = 'sataporn';
          employeeCode = code || '01';
        } else if (fullName.includes('อลีนา')) {
          role = 'ROLE_ADMIN';
          username = 'aleena';
          employeeCode = code || '05';
        } else if (hasVolunteerPositionPrefix(position) || num >= 24) {
          role = 'ROLE_VOLUNTEER';
          const matchCallsign = position.match(/\d{3}/);
          const callsign = matchCallsign ? matchCallsign[0] : num;
          username = `vol${callsign}`;
          employeeCode = `VOL-${callsign}`;
        } else {
          role = 'ROLE_EMPLOYEE';
          const matchCallsign = position.match(/\d{3}/);
          username = matchCallsign ? `${enSlug}${matchCallsign[0]}` : enSlug;
          employeeCode = code || `EMP-${String(num || 1).padStart(3, '0')}`;
        }

        return {
          fullName,
          position,
          phoneNumber: phone,
          departmentId,
          departmentName,
          role,
          username,
          employeeCode,
          password: defaultPassword,
        };
      });

      const res = await api.batchImportUsers(payload);
      setCsvError(null);
      setCopiedToast(res.message);
      setTimeout(() => setCopiedToast(null), 4000);
      setIsCsvImportOpen(false);
      setCsvTextContent('');
      setCsvPreviewRows([]);
      await loadPasswords();
      onRefresh();
    } catch (err: any) {
      setCsvError(`นำเข้าไม่สำเร็จ: ${err.message}`);
    } finally {
      setIsImportingCsv(false);
    }
  };

  const loadPasswords = async () => {
    try {
      await api.getUsersWithPasswords();
    } catch (e) {
      console.warn('Could not refresh admin user directory', e);
    }
  };

  useEffect(() => {
    loadPasswords();
  }, [users.length]);

  const handleCopyUsernameOnly = async (user: User) => {
    const cleanUsername = normalizeIdentifier(user.username) || user.username;
    await copyTextToClipboard(cleanUsername);
    setCopiedUsernameId(user.id);
    setCopiedToast(`คัดลอก Username "${cleanUsername}" ของ ${user.fullName} แล้ว`);
    setTimeout(() => {
      setCopiedUsernameId(null);
      setCopiedToast(null);
    }, 2500);
  };

  const handleCopyCredentials = async (user: User) => {
    const issuedPw = passwordsMap[user.id];
    const pw = issuedPw
      ? issuedPw
      : user.passwordDisabled
      ? 'ปิดใช้งานรหัสผ่าน (กรุณาตั้งรหัสใหม่ก่อนเข้าสู่ระบบ)'
      : 'รหัสผ่านส่วนตัวของท่าน (หากลืมให้ผู้ดูแลระบบตั้งรหัสชั่วคราวใหม่)';
    const cleanUsername = normalizeIdentifier(user.username) || user.username;
    const personalUrl = `${getPublicAppUrl()}?u=${encodeURIComponent(cleanUsername)}`;
    const text = `🔐 ข้อมูลเข้าใช้งานระบบ Smart Time Attendance (ความลับเฉพาะบุคคล)\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `👤 ชื่อ-นามสกุล: ${user.fullName}\n` +
      `🏢 ฝ่าย/สังกัด: ${user.departmentName}\n` +
      `💼 ตำแหน่ง: ${user.position || '-'}\n` +
      `🪪 รหัสพนักงาน: ${user.employeeCode}\n\n` +
      `🆔 ชื่อผู้ใช้งาน (Username): ${cleanUsername}\n` +
      `🔑 รหัสผ่าน (Password): ${pw}\n\n` +
      `🌐 ลิงก์เข้าใช้งานระบบ: ${personalUrl}\n` +
      `(คลิกลิงก์เพื่อเปิดหน้าระบบและกรอกชื่อผู้ใช้ให้อัตโนมัติ สามารถเข้าใช้งานได้จากทุกเครื่อง ทุกอุปกรณ์)\n\n` +
      `⚠️ คำเตือนความปลอดภัย: ข้อมูลนี้เป็นความลับเฉพาะตัวบุคคล กรุณาอย่าส่งต่อให้ผู้อื่น เพื่อความโปร่งใสและถูกต้องของข้อมูลการลงเวลาทำงาน\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`;

    await copyTextToClipboard(text);
    setCopiedUserId(user.id);
    setCopiedToast(`คัดลอกข้อมูลเข้าระบบของ "${user.fullName}" เรียบร้อยแล้ว สามารถส่งต่อใน LINE ได้ทันที`);
    setTimeout(() => {
      setCopiedUserId(null);
      setCopiedToast(null);
    }, 3500);
  };

  const handleResetPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const newPw = normalizePassword(resetPasswordInput);
    if (!resetModalUser || newPw.length < 4) {
      setResetError('กรุณากรอกรหัสผ่านใหม่อย่างน้อย 4 ตัวอักษร');
      return;
    }
    setResetError(null);
    try {
      setIsLoading(true);
      await api.resetUserPassword(resetModalUser.id, newPw, {
        requirePasswordChange: resetRequireChange,
      });
      recordIssuedPasswords({ [resetModalUser.id]: newPw });
      setShowPasswordMap((prev) => ({ ...prev, [resetModalUser.id]: true }));
      setCopiedToast(
        `ตั้งรหัสผ่านใหม่ของ "${resetModalUser.fullName}" (@${resetModalUser.username}) สำเร็จ — กดคัดลอกส่งต่อได้ทันที`
      );
      setResetModalUser(null);
      setResetPasswordInput('');
      setResetRequireChange(false);
      setTimeout(() => setCopiedToast(null), 4000);
      onRefresh();
    } catch (err: any) {
      setResetError(err.message || 'รีเซ็ตรหัสผ่านไม่สำเร็จ');
    } finally {
      setIsLoading(false);
    }
  };

  const handleBulkResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedCredentialUserIds.length === 0) return;
    if (bulkMode === 'custom' && normalizePassword(bulkCustomPassword).length < 4) {
      setBulkError('กรุณากำหนดรหัสผ่านชั่วคราวอย่างน้อย 4 ตัวอักษร');
      return;
    }
    setBulkError(null);
    setIsLoading(true);
    try {
      const res = await api.bulkResetUserPasswords({
        userIds: selectedCredentialUserIds,
        mode: bulkMode,
        customPassword: bulkMode === 'custom' ? normalizePassword(bulkCustomPassword) : undefined,
        requirePasswordChange: bulkRequireChange,
      });
      const newMap: Record<string, string> = {};
      res.credentials.forEach((item) => {
        newMap[item.id] = item.temporaryPassword;
      });
      recordIssuedPasswords(newMap);
      setRevealAllSessionPasswords(true);
      setIsBulkResetOpen(false);
      setBulkCustomPassword('');
      setSelectedCredentialUserIds([]);
      setCopiedToast(
        `${res.message} — ระบบแสดงรหัสชั่วคราวในตารางนี้ชั่วคราวแล้ว (สามารถคัดลอกหรือส่งออก CSV ได้ทันที)`
      );
      setTimeout(() => setCopiedToast(null), 5500);
      onRefresh();
    } catch (err: any) {
      setBulkError(err?.message || 'ออกรหัสผ่านชั่วคราวไม่สำเร็จ');
    } finally {
      setIsLoading(false);
    }
  };

  // Filtered Users
  const filteredUsers = users.filter((u) => {
    const matchesQuery =
      u.fullName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      u.username.toLowerCase().includes(searchQuery.toLowerCase()) ||
      u.employeeCode.toLowerCase().includes(searchQuery.toLowerCase()) ||
      u.phoneNumber.includes(searchQuery) ||
      (u.position && u.position.toLowerCase().includes(searchQuery.toLowerCase()));

    const matchesRole = filterRole === 'all' || normalizeRole(u.role) === filterRole;
    const matchesDept = filterDepartment === 'all' || u.departmentId === filterDepartment;

    return matchesQuery && matchesRole && matchesDept;
  });

  // Open Add User
  const handleOpenAddUser = () => {
    setUserFormData({
      username: '',
      password: '',
      fullName: '',
      role: 'ROLE_EMPLOYEE',
      departmentId: allDepartments[0]?.id || 'dep_ems_rescue',
      position: '',
      assignedLocationId: '',
      phoneNumber: '',
      employeeCode: `EMP-${Math.floor(100 + Math.random() * 900)}`,
      status: 'active',
      startDate: getThaiDateTime().dateStr,
      membershipExpiryDate: '',
    });
    setErrorMsg(null);
    setIsAddUserOpen(true);
  };

  // Open Edit User
  const handleOpenEditUser = (user: User) => {
    if (!canManageTargetRole(actorRole, user.role)) {
      setActionError('ท่านไม่มีสิทธิ์เข้าถึงข้อมูลนี้');
      return;
    }
    setEditingUser(user);
    setUserFormData({
      username: user.username,
      password: '', // Leave blank if no change
      fullName: user.fullName,
      role: normalizeRole(user.role, user.position),
      departmentId: user.departmentId || allDepartments[0]?.id || 'dep_ems_rescue',
      position: user.position || '',
      assignedLocationId: user.assignedLocationId || '',
      phoneNumber: user.phoneNumber || '',
      employeeCode: user.employeeCode || '',
      status: user.status || 'active',
      startDate: user.startDate || '',
      membershipExpiryDate: user.membershipExpiryDate || '',
    });
    setErrorMsg(null);
  };

  const confirmRemovePassword = async () => {
    if (!removePasswordUser) return;
    setIsLoading(true);
    setActionError(null);
    try {
      const updated = await api.removeUserPassword(removePasswordUser.id);
      setLocalPasswordsMap((prev) => {
        const next = { ...prev };
        delete next[removePasswordUser.id];
        return next;
      });
      onPasswordRemoved?.(removePasswordUser.id);
      setCopiedToast(`ลบรหัสผ่านของ "${updated.fullName}" เรียบร้อยแล้ว (ผู้ใช้จะไม่สามารถเข้าสู่ระบบจนกว่าจะตั้งรหัสผ่านใหม่)`);
      setRemovePasswordUser(null);
      setTimeout(() => setCopiedToast(null), 4500);
      onRefresh();
    } catch (err: any) {
      setActionError(err?.message || 'ไม่สามารถลบรหัสผ่านได้');
      setRemovePasswordUser(null);
    } finally {
      setIsLoading(false);
    }
  };

  const handleToggleUserStatus = async (user: User) => {
    if (isSuperAdminRole(user.role) || user.id === 'usr_admin' || user.username === 'กริชพิพัฒน์' || user.username === 'kritpipat') return;
    if (!canManageTargetRole(actorRole, user.role)) {
      setActionError('ท่านไม่มีสิทธิ์เข้าถึงข้อมูลนี้');
      return;
    }
    const nextStatus = user.status === 'active' ? 'inactive' : 'active';
    setIsLoading(true);
    setActionError(null);
    try {
      await api.updateUser(user.id, { status: nextStatus, is_active: nextStatus === 'active' });
      setCopiedToast(
        nextStatus === 'inactive'
          ? `ระงับสิทธิ์การเข้าใช้งานของ "${user.fullName}" แล้ว`
          : `เปิดสิทธิ์การเข้าใช้งานของ "${user.fullName}" แล้ว`
      );
      setTimeout(() => setCopiedToast(null), 3500);
      onRefresh();
    } catch (err: any) {
      setActionError(err?.message || 'เปลี่ยนสถานะไม่สำเร็จ');
    } finally {
      setIsLoading(false);
    }
  };

  const handleUnlockUser = async (user: User) => {
    if (!canManageTargetRole(actorRole, user.role)) {
      setActionError('ท่านไม่มีสิทธิ์เข้าถึงข้อมูลนี้');
      return;
    }
    setIsLoading(true);
    setActionError(null);
    try {
      await api.unlockUser(user.id);
      setCopiedToast(`ปลดล็อกบัญชี "${user.fullName}" เรียบร้อยแล้ว`);
      setTimeout(() => setCopiedToast(null), 3500);
      onRefresh();
    } catch (err: any) {
      setActionError(err?.message || 'ไม่สามารถปลดล็อกบัญชีได้');
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteUserDoc = async (userId: string, docId: string) => {
    setDeletingDocId(docId);
    setActionError(null);
    try {
      const updatedUser = await api.deleteUserDocument(userId, docId);
      setDocModalUser(updatedUser);
      setCopiedToast('ลบเอกสารแนบของบุคลากรเรียบร้อยแล้ว');
      setTimeout(() => setCopiedToast(null), 3500);
      onRefresh();
    } catch (err: any) {
      setActionError(err?.message || 'ลบเอกสารไม่สำเร็จ');
    } finally {
      setDeletingDocId(null);
    }
  };

  // Save User (Create or Update)
  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setErrorMsg(null);
    setActionError(null);

    try {
      if (editingUser) {
        // Update
        const payload: any = {
          ...userFormData,
          username: normalizeIdentifier(userFormData.username),
        };
        const newPassword = normalizePassword(payload.password);
        if (!newPassword) {
          delete payload.password;
        } else {
          payload.password = newPassword;
        }

        const updated = await api.updateUser(editingUser.id, payload);
        if (newPassword) {
          recordIssuedPasswords({ [editingUser.id]: newPassword });
        }
        await loadPasswords();
        setEditingUser(null);
        setCopiedToast(`อัปเดตข้อมูลของ "${updated.fullName}" ในฐานข้อมูลกลางสำเร็จแล้ว (มีผลทันทีทุกอุปกรณ์)`);
        setTimeout(() => setCopiedToast(null), 4000);
      } else {
        // Create
        const cleanPw = normalizePassword(userFormData.password);
        const cleanUname = normalizeIdentifier(userFormData.username);
        if (!cleanPw || !cleanUname) {
          throw new Error('กรุณากำหนด Username และรหัสผ่านสำหรับผู้ใช้งานใหม่');
        }
        const created = await api.createUser({
          ...userFormData,
          username: cleanUname,
          password: cleanPw,
        });
        recordIssuedPasswords({ [created.id]: cleanPw });
        await loadPasswords();
        setIsAddUserOpen(false);
        setCopiedToast(`เพิ่มผู้ใช้งาน "${created.fullName}" (@${created.username}) สำเร็จแล้ว`);
        setTimeout(() => setCopiedToast(null), 4000);
      }
      onRefresh();
    } catch (err: any) {
      setErrorMsg(err.message || 'เกิดข้อผิดพลาดในการบันทึกข้อมูล');
    } finally {
      setIsLoading(false);
    }
  };

  // Delete User
  const handleDeleteUser = (user: User) => {
    if (isSuperAdminRole(user.role) || user.id === 'usr_admin' || user.username === 'กริชพิพัฒน์' || user.username === 'kritpipat') {
      setActionError('ไม่สามารถลบบัญชี Super Admin ได้');
      return;
    }
    if (!canManageTargetRole(actorRole, user.role)) {
      setActionError('ท่านไม่มีสิทธิ์เข้าถึงข้อมูลนี้');
      return;
    }
    setActionError(null);
    setDeleteConfirmUser(user);
  };

  const confirmDeleteUser = async () => {
    if (!deleteConfirmUser) return;
    setIsLoading(true);
    setActionError(null);
    try {
      const targetName = deleteConfirmUser.fullName;
      await api.deleteUser(deleteConfirmUser.id);
      setDeleteConfirmUser(null);
      setCopiedToast(`ลบผู้ใช้งาน "${targetName}" เรียบร้อยแล้ว`);
      setTimeout(() => setCopiedToast(null), 3500);
      onRefresh();
    } catch (err: any) {
      setDeleteConfirmUser(null);
      setActionError(err.message || 'ไม่สามารถลบผู้ใช้งานได้');
    } finally {
      setIsLoading(false);
    }
  };

  // Open Add Dept
  const handleOpenAddDept = () => {
    setEditingDept(null);
    setDeptFormData({
      name: '',
      code: '',
      color: '#0284c7',
      description: '',
      lineNotifyToken: '',
      notifyOnCheckIn: true,
      notifyOnCheckOut: true,
    });
    setErrorMsg(null);
    setIsDeptModalOpen(true);
  };

  // Open Edit Dept
  const handleOpenEditDept = (dept: Department) => {
    setEditingDept(dept);
    setDeptFormData({
      name: dept.name,
      code: dept.code,
      color: dept.color,
      description: dept.description,
      lineNotifyToken: dept.lineNotifyToken || '',
      notifyOnCheckIn: dept.notifyOnCheckIn,
      notifyOnCheckOut: dept.notifyOnCheckOut,
    });
    setErrorMsg(null);
    setIsDeptModalOpen(true);
  };

  // Save Department
  const handleSaveDept = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setErrorMsg(null);
    setActionError(null);

    try {
      const savedDept = await api.saveDepartment({
        id: editingDept ? editingDept.id : undefined,
        ...deptFormData,
      });
      setIsDeptModalOpen(false);
      setCopiedToast(`บันทึกข้อมูลแผนก "${savedDept.name}" สำเร็จแล้ว`);
      setTimeout(() => setCopiedToast(null), 3500);
      onRefresh();
    } catch (err: any) {
      setErrorMsg(err.message || 'เกิดข้อผิดพลาดในการบันทึกข้อมูลแผนก');
    } finally {
      setIsLoading(false);
    }
  };

  // Delete Department
  const handleDeleteDept = (dept: Department) => {
    setActionError(null);
    setDeleteConfirmDept(dept);
  };

  const confirmDeleteDept = async () => {
    if (!deleteConfirmDept) return;
    setIsLoading(true);
    setActionError(null);
    try {
      const deptName = deleteConfirmDept.name;
      await api.deleteDepartment(deleteConfirmDept.id);
      setDeleteConfirmDept(null);
      setCopiedToast(`ลบแผนก "${deptName}" เรียบร้อยแล้ว`);
      setTimeout(() => setCopiedToast(null), 3500);
      onRefresh();
    } catch (err: any) {
      setDeleteConfirmDept(null);
      setActionError(err.message || 'ไม่สามารถลบแผนกได้');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-4 sm:space-y-5 w-full min-w-0">
      {/* Tab Switcher & Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white p-3.5 sm:p-4 rounded-2xl border border-slate-200">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('users')}
            className={`px-3.5 sm:px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition flex items-center gap-2 cursor-pointer ${
              activeTab === 'users'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <Users className="w-4 h-4 shrink-0" />
            <span>จัดการผู้ใช้งาน ({users.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('credentials')}
            className={`px-3.5 sm:px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition flex items-center gap-2 cursor-pointer ${
              activeTab === 'credentials'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <KeyRound className="w-4 h-4 shrink-0" />
            <span>บัญชี & รหัสผ่านทั้งหมด ({users.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('departments')}
            className={`px-3.5 sm:px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition flex items-center gap-2 cursor-pointer ${
              activeTab === 'departments'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <Building2 className="w-4 h-4 shrink-0" />
            <span>จัดการ 9 หน่วยงาน & LINE Token ({allDepartments.length})</span>
          </button>
        </div>

        {activeTab === 'users' || activeTab === 'credentials' ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportUsersCsv}
              className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs sm:text-sm font-semibold rounded-xl flex items-center justify-center gap-1.5 transition cursor-pointer"
              title="ส่งออกรายชื่อ Username และสถานะรหัสผ่านทั้งหมดเป็นไฟล์ CSV สำหรับ Excel"
            >
              <Download className="w-4 h-4 text-slate-600" />
              <span>ส่งออก CSV</span>
            </button>

            <button
              type="button"
              onClick={() => setIsCsvImportOpen(true)}
              className="px-3.5 py-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs sm:text-sm font-semibold rounded-xl flex items-center justify-center gap-1.5 transition cursor-pointer"
              title="นำเข้าไฟล์ CSV รายชื่อบุคลากร"
            >
              <UploadCloud className="w-4 h-4 text-indigo-600" />
              <span>นำเข้า CSV</span>
            </button>

            <button
              type="button"
              onClick={handleOpenAddUser}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-semibold rounded-xl flex items-center justify-center gap-2 transition shadow-xs active:scale-95 cursor-pointer"
            >
              <UserPlus className="w-4 h-4" />
              <span>เพิ่มผู้ใช้งานใหม่</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={handleOpenAddDept}
            className="px-4 py-2 bg-sky-600 hover:bg-sky-700 text-white text-xs sm:text-sm font-semibold rounded-xl flex items-center justify-center gap-2 transition shadow-xs active:scale-95 cursor-pointer"
          >
            <PlusCircle className="w-4 h-4" />
            <span>เพิ่มกลุ่ม/แผนกใหม่</span>
          </button>
        )}
      </div>

      {/* TAB 1: USERS LIST */}
      {activeTab === 'users' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
          {/* Filters Bar */}
          <div className="p-3.5 sm:p-4 bg-slate-50 border-b border-slate-200 flex flex-col lg:flex-row gap-3">
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="ค้นหาตามชื่อ, Username, รหัสพนักงาน, ตำแหน่ง หรือเบอร์โทร..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-4 py-2 text-xs sm:text-sm bg-white rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex gap-2 shrink-0">
              <select
                value={filterRole}
                onChange={(e) => setFilterRole(e.target.value)}
                className="w-full lg:w-auto px-3 py-2 text-xs sm:text-sm bg-white rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-700"
              >
                <option value="all">ทุกสิทธิ์ / ทุกบทบาท</option>
                <option value="ROLE_SUPER_ADMIN">🛡️ Super Admin</option>
                <option value="ROLE_ADMIN">👑 ผู้ดูแลระบบ (Admin)</option>
                <option value="ROLE_MANAGER">👔 หัวหน้าแผนก (Manager)</option>
                <option value="ROLE_EMPLOYEE">💼 พนักงาน (Employee)</option>
                <option value="ROLE_VOLUNTEER">🤝 อาสาสมัคร (Volunteer)</option>
              </select>

              <select
                value={filterDepartment}
                onChange={(e) => setFilterDepartment(e.target.value)}
                className="w-full lg:w-auto lg:max-w-[220px] px-3 py-2 text-xs sm:text-sm bg-white rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-700"
              >
                <option value="all">ทุกกลุ่ม / แผนก</option>
                {allDepartments.map((dept) => (
                  <option key={dept.id} value={dept.id}>
                    {dept.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Centralized Cloud Database Banner */}
          <div className="m-4 p-3.5 bg-gradient-to-r from-emerald-50 via-teal-50 to-indigo-50 border border-emerald-200/80 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
            <div className="flex items-start gap-2.5">
              <div className="p-2 bg-emerald-600 text-white rounded-xl shadow-xs mt-0.5 shrink-0">
                <Database className="w-4 h-4" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-900">
                    ฐานข้อมูลกลางเชื่อมต่อทุกอุปกรณ์ (Centralized Database)
                  </span>
                  <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 text-[10px] font-semibold rounded-full flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                    ออนไลน์ Real-Time
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 mt-0.5">
                  บัญชีผู้ใช้งานที่ Admin สร้างหรือแก้ไขที่นี่ สามารถนำ <b>Username</b> และ <b>รหัสผ่าน</b> ไปลงชื่อเข้าใช้ (Login) และลงเวลาปฏิบัติงานได้ทันทีจากโทรศัพท์มือถือ iPhone, Android, แท็บเล็ต หรือคอมพิวเตอร์ทุกเครื่อง โดยเป็นฐานข้อมูลเดียวกัน
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowRoleMatrix((prev) => !prev)}
                className="px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-xl border border-slate-200 shadow-2xs flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-indigo-600" />
                <span>{showRoleMatrix ? 'ซ่อนตารางสิทธิ์' : 'สิทธิ์ตามบทบาท'}</span>
              </button>
              {onShareUser && (
                <button
                  type="button"
                  onClick={() => {
                    if (users.length > 0) {
                      onShareUser(users[0]);
                    }
                  }}
                  className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl shadow-2xs flex items-center justify-center gap-1.5 transition cursor-pointer"
                  title="เปิดหน้าต่าง QR Code และบัตรข้อมูลเข้าใช้งานสำหรับแชร์ต่อ"
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>แชร์ลิงก์ & QR Code</span>
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  const link = getPublicAppUrl();
                  await copyTextToClipboard(link);
                  setCopiedToast(`คัดลอกลิงก์ระบบแล้ว: ${link}\nสามารถส่งต่อให้บุคลากรใน LINE เพื่อเปิดบนมือถือได้ทันที`);
                  setTimeout(() => setCopiedToast(null), 3500);
                }}
                className="px-3 py-1.5 bg-white hover:bg-slate-50 text-indigo-700 text-xs font-semibold rounded-xl border border-indigo-200 shadow-2xs flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <Smartphone className="w-3.5 h-3.5 text-indigo-600" />
                <span>คัดลอกลิงก์ระบบ</span>
              </button>
            </div>
          </div>

          {/* Role Permissions Summary Matrix */}
          {showRoleMatrix && (
            <div className="mx-4 mb-3 p-4 rounded-2xl bg-slate-50 border border-slate-200 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3 text-xs">
              <div className="p-3 bg-white rounded-xl border border-purple-200 space-y-1.5">
                <div className="font-bold text-purple-800 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4" /> Super Admin (ROLE_SUPER_ADMIN)
                </div>
                <ul className="text-[11px] text-slate-600 space-y-1 list-disc list-inside">
                  <li>สิทธิ์สูงสุด ดูแล Admin พนักงาน และอาสาสมัครทุกคน</li>
                  <li>รีเซ็ตรหัสผ่าน ปลดล็อกบัญชี และตั้งค่าระบบทั้งหมด</li>
                  <li>ตรวจสอบ Audit Log สำรอง/กู้คืนฐานข้อมูล 365 วัน</li>
                </ul>
              </div>
              <div className="p-3 bg-white rounded-xl border border-amber-200 space-y-1.5">
                <div className="font-bold text-amber-800 flex items-center gap-1.5">
                  <Shield className="w-4 h-4" /> Admin (ROLE_ADMIN)
                </div>
                <ul className="text-[11px] text-slate-600 space-y-1 list-disc list-inside">
                  <li>ดูข้อมูลลงเวลา รูปถ่าย GPS IP และแผนที่ทุกคนแบบ Real-Time</li>
                  <li>จัดการ รีเซ็ตรหัสผ่าน และปลดล็อกบัญชีพนักงาน/อาสาสมัคร</li>
                  <li>สำรอง/กู้คืนฐานข้อมูล และส่งออกรายงาน Excel/PDF QR</li>
                </ul>
              </div>
              <div className="p-3 bg-white rounded-xl border border-sky-200 space-y-1.5">
                <div className="font-bold text-sky-800 flex items-center gap-1.5">
                  <Users className="w-4 h-4" /> หัวหน้าแผนก (ROLE_MANAGER)
                </div>
                <ul className="text-[11px] text-slate-600 space-y-1 list-disc list-inside">
                  <li>ดูเวลาเข้า-ออก รูปถ่าย และ GPS เฉพาะบุคลากรในแผนกตนเอง</li>
                  <li>ดึงรายงาน Excel/PDF ของแผนกและลงเวลาของตนเองได้</li>
                  <li>แยกสิทธิ์ไม่เข้าถึงการตั้งค่าระบบหรือแผนกอื่น</li>
                </ul>
              </div>
              <div className="p-3 bg-white rounded-xl border border-indigo-200 space-y-1.5">
                <div className="font-bold text-indigo-800 flex items-center gap-1.5">
                  <Briefcase className="w-4 h-4" /> พนักงาน (ROLE_EMPLOYEE)
                </div>
                <ul className="text-[11px] text-slate-600 space-y-1 list-disc list-inside">
                  <li>Check In / Check Out พร้อมกล้องเซลฟี่และพิกัด GPS</li>
                  <li>ดูรายงานประวัติการลงเวลาเฉพาะของตนเอง (View Own Report)</li>
                  <li>เปลี่ยนรหัสผ่านและอัปโหลดเอกสารประจำตัวเข้า Cloud</li>
                </ul>
              </div>
              <div className="p-3 bg-white rounded-xl border border-emerald-200 space-y-1.5">
                <div className="font-bold text-emerald-800 flex items-center gap-1.5">
                  <HeartHandshake className="w-4 h-4" /> อาสาสมัคร (ROLE_VOLUNTEER)
                </div>
                <ul className="text-[11px] text-slate-600 space-y-1 list-disc list-inside">
                  <li>Check In / Check Out + Selfie + บันทึกภารกิจอาสาสมัคร</li>
                  <li>ดูประวัติการลงเวลาและภารกิจของตนเอง (Own History)</li>
                  <li>ตำแหน่งที่ขึ้นต้น อาสากู้ชีพ / อาสากู้ภัย กำหนดสิทธิ์ให้อัตโนมัติ</li>
                </ul>
              </div>
            </div>
          )}

          {copiedToast && (
            <div className="mx-4 mb-3 p-3 bg-emerald-600 text-white text-xs rounded-xl shadow-md flex items-center justify-between gap-2 animate-in fade-in">
              <div className="flex items-center gap-2">
                <Check className="w-4 h-4 shrink-0" />
                <span>{copiedToast}</span>
              </div>
              <button
                type="button"
                onClick={() => setCopiedToast(null)}
                className="text-emerald-100 hover:text-white text-xs font-bold px-2 py-0.5 cursor-pointer"
              >
                ✕
              </button>
            </div>
          )}

          {actionError && (
            <div className="mx-4 mb-3 p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                <span>{actionError}</span>
              </div>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="text-rose-400 hover:text-rose-700 text-xs font-bold px-2 py-0.5 cursor-pointer"
              >
                ✕
              </button>
            </div>
          )}

          {/* Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <thead>
                <tr className="bg-slate-100/70 text-slate-600 font-semibold border-b border-slate-200">
                  <th className="py-3 px-4">ผู้ใช้งาน</th>
                  <th className="py-3 px-4">ข้อมูลเข้าระบบ (Username / รหัสผ่าน)</th>
                  <th className="py-3 px-4">สิทธิ์ / บทบาท</th>
                  <th className="py-3 px-4">แผนก / สังกัด (9 หน่วยงาน)</th>
                  <th className="py-3 px-4">ตำแหน่งงาน</th>
                  <th className="py-3 px-4">จุดปฏิบัติงานประจำ</th>
                  <th className="py-3 px-4">เบอร์โทร</th>
                  <th className="py-3 px-4">สถานะ</th>
                  <th className="py-3 px-4 text-center">จัดการ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredUsers.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-12 text-center text-slate-400">
                      ไม่พบข้อมูลผู้ใช้งานที่ตรงตามเงื่อนไข
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map((user) => {
                    const isSuperAdmin = isSuperAdminRole(user.role);
                    const isVolunteer = isVolunteerRole(user.role);
                    const isAdmin = isAdminRole(user.role);
                    const isManager = isManagerRole(user.role);
                    const canManage = canManageTargetRole(actorRole, user.role);
                    return (
                      <tr key={user.id} className="hover:bg-slate-50/70 transition">
                        {/* Name & Username */}
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{user.fullName}</div>
                          <div className="text-[11px] text-slate-500 font-mono flex flex-wrap items-center gap-1.5 mt-0.5">
                            <span className="text-slate-600">{user.employeeCode}</span>
                            {user.documents && user.documents.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setDocModalUser(user)}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 text-[10px] font-sans font-semibold hover:bg-sky-100 cursor-pointer"
                                title="ดูเอกสารที่อัปโหลด"
                              >
                                <FileText className="w-2.5 h-2.5" />
                                {user.documents.length} เอกสาร
                              </button>
                            )}
                          </div>
                          {(user.startDate || user.membershipExpiryDate) && (
                            <div className="text-[10px] text-slate-400 mt-1 space-y-0.5">
                              {user.startDate && <div>เริ่มงาน: {user.startDate}</div>}
                              {user.membershipExpiryDate && <div>หมดอายุ: {user.membershipExpiryDate}</div>}
                            </div>
                          )}
                        </td>

                        {/* Credentials Column for Multi-device login */}
                        <td className="py-3 px-4">
                          <div className="space-y-1">
                            <div className="flex items-center gap-1.5 font-mono text-xs font-semibold text-slate-800">
                              <span className="text-indigo-600 font-bold"><span className="select-none">@</span>{user.username}</span>
                              <button
                                type="button"
                                onClick={() => handleCopyUsernameOnly(user)}
                                className="text-[10px] text-slate-400 hover:text-indigo-600 p-0.5 rounded transition cursor-pointer"
                                title="คัดลอก Username"
                              >
                                {copiedUsernameId === user.id ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                              </button>
                            </div>
                            {user.passwordDisabled ? (
                              <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-orange-50 text-orange-700 border border-orange-200 text-[10px] font-semibold">
                                <KeyRound className="w-3 h-3" />
                                ถูกลบรหัสผ่านแล้ว (Login ไม่ได้)
                              </div>
                            ) : (
                              <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                                <span className="text-slate-400 font-mono text-[10px]">PASS:</span>
                                <span
                                  className={`font-mono px-1.5 py-0.5 rounded text-[10px] ${
                                    passwordsMap[user.id] && (showPasswordMap[user.id] || revealAllSessionPasswords)
                                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold'
                                      : 'bg-slate-100 text-slate-700'
                                  }`}
                                >
                                  {showPasswordMap[user.id] || revealAllSessionPasswords
                                    ? (passwordsMap[user.id] || 'เข้ารหัส bcrypt-12 (กดรูปกุญแจเพื่อตั้งรหัสชั่วคราว)')
                                    : '••••••••'}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setShowPasswordMap((prev) => ({ ...prev, [user.id]: !prev[user.id] }))
                                  }
                                  className="text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
                                  title={showPasswordMap[user.id] ? 'ซ่อนรหัสผ่าน' : 'ดูรหัสผ่าน'}
                                >
                                  {showPasswordMap[user.id] ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                                </button>
                              </div>
                            )}
                            <div className="flex items-center gap-1 mt-1">
                              <button
                                type="button"
                                onClick={() => handleCopyCredentials(user)}
                                className="text-[10px] text-indigo-700 hover:text-indigo-900 font-semibold flex items-center gap-1 bg-indigo-50 hover:bg-indigo-100 px-2 py-0.5 rounded-md transition cursor-pointer"
                                title="คัดลอก Username, รหัสผ่าน และลิงก์สำหรับส่งต่อให้ผู้ใช้ใน LINE"
                              >
                                {copiedUserId === user.id ? (
                                  <>
                                    <Check className="w-3 h-3 text-emerald-600" />
                                    <span className="text-emerald-700 font-bold">คัดลอกแล้ว</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3" />
                                    <span>คัดลอกรหัส</span>
                                  </>
                                )}
                              </button>
                              {onShareUser && (
                                <button
                                  type="button"
                                  onClick={() => onShareUser(user)}
                                  className="text-[10px] text-emerald-700 hover:text-emerald-900 font-semibold flex items-center gap-1 bg-emerald-50 hover:bg-emerald-100 px-2 py-0.5 rounded-md transition cursor-pointer"
                                  title="เปิด QR Code และการ์ดข้อมูลความลับเฉพาะบุคคล"
                                >
                                  <QrCode className="w-3 h-3 text-emerald-600" />
                                  <span>QR</span>
                                </button>
                              )}
                            </div>
                          </div>
                        </td>

                        {/* Role */}
                        <td className="py-3 px-4">
                          <span
                            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 ${
                              isSuperAdmin
                                ? 'bg-purple-100 text-purple-800'
                                : isAdmin
                                ? 'bg-amber-100 text-amber-800'
                                : isManager
                                ? 'bg-sky-100 text-sky-800'
                                : isVolunteer
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-indigo-100 text-indigo-800'
                            }`}
                          >
                            {isAdmin && <Shield className="w-3 h-3" />}
                            {isManager && <Users className="w-3 h-3" />}
                            {isVolunteer && <HeartHandshake className="w-3 h-3" />}
                            {!isAdmin && !isManager && !isVolunteer && <Briefcase className="w-3 h-3" />}
                            {getRoleLabelThai(user.role)}
                          </span>
                        </td>

                        {/* Department */}
                        <td className="py-3 px-4">
                          <span className="text-slate-700 font-medium">{user.departmentName}</span>
                        </td>

                        {/* Position */}
                        <td className="py-3 px-4 text-slate-700 font-medium">
                          {user.position ? (
                            <span className="px-2 py-0.5 bg-slate-100 rounded-md text-[11px] text-slate-800">
                              {user.position}
                            </span>
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                        </td>

                        {/* Assigned Location */}
                        <td className="py-3 px-4 text-slate-600 text-xs">
                          {user.assignedLocationName ? (
                            <span className="flex items-center gap-1 text-indigo-700 text-[11px] font-medium">
                              <MapPin className="w-3 h-3 text-indigo-500 shrink-0" />
                              <span className="truncate max-w-[150px]">{user.assignedLocationName}</span>
                            </span>
                          ) : (
                            <span className="text-slate-400 text-[11px]">ไม่จำกัดจุด</span>
                          )}
                        </td>

                        {/* Phone */}
                        <td className="py-3 px-4 text-slate-600">
                          {user.phoneNumber ? (
                            <span className="flex items-center gap-1 text-slate-700">
                              <Phone className="w-3 h-3 text-slate-400" /> {user.phoneNumber}
                            </span>
                          ) : (
                            '-'
                          )}
                        </td>

                        {/* Status */}
                        <td className="py-3 px-4">
                          <div className="flex flex-col items-start gap-1">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${
                                user.status === 'active'
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-rose-50 text-rose-700 border border-rose-200'
                              }`}
                            >
                              {user.status === 'active' ? 'ใช้งานปกติ' : 'ระงับการใช้งาน'}
                            </span>
                            {user.account_locked && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-100 text-rose-800 border border-rose-300 inline-flex items-center gap-1">
                                <Lock className="w-2.5 h-2.5" />
                                ถูกล็อก ({user.login_attempt || 0} ครั้ง)
                              </span>
                            )}
                            {user.password_changed === false && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-amber-50 text-amber-700 border border-amber-200">
                                รอเปลี่ยนรหัสผ่านแรกเข้า
                              </span>
                            )}
                          </div>
                        </td>

                        {/* Actions */}
                        <td className="py-3 px-4 text-center">
                          <div className="flex items-center justify-center gap-1 flex-wrap">
                            {onShareUser && (
                              <button
                                type="button"
                                onClick={() => onShareUser(user)}
                                className="p-1.5 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition cursor-pointer"
                                title="แชร์ QR Code & บัตรข้อมูลส่งต่อผู้ใช้"
                              >
                                <QrCode className="w-4 h-4 text-emerald-600" />
                              </button>
                            )}
                            {user.account_locked && canManage && (
                              <button
                                type="button"
                                onClick={() => handleUnlockUser(user)}
                                disabled={isLoading}
                                className="px-2 py-1 text-[10px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg transition flex items-center gap-1 cursor-pointer disabled:opacity-40"
                                title="ปลดล็อกบัญชีที่ล็อกจากการกรอกรหัสผิดเกิน 5 ครั้ง"
                              >
                                <Unlock className="w-3.5 h-3.5" />
                                <span>ปลดล็อก</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setResetModalUser(user);
                                setResetPasswordInput('');
                                setResetError(null);
                              }}
                              disabled={!canManage}
                              className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition disabled:opacity-30 disabled:hover:bg-transparent cursor-pointer"
                              title={canManage ? 'เปลี่ยน / รีเซ็ตรหัสผ่าน' : 'ท่านไม่มีสิทธิ์จัดการบัญชีระดับนี้'}
                            >
                              <Key className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setActionError(null);
                                setRemovePasswordUser(user);
                              }}
                              disabled={!canManage || isAdmin || Boolean(user.passwordDisabled)}
                              className="p-1.5 text-slate-400 hover:text-orange-600 hover:bg-orange-50 rounded-lg transition disabled:opacity-30 disabled:hover:bg-transparent cursor-pointer"
                              title={user.passwordDisabled ? 'ลบรหัสผ่านแล้ว' : 'ลบรหัสผ่าน (บังคับไม่ให้เข้าสู่ระบบ)'}
                            >
                              <KeyRound className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleUserStatus(user)}
                              disabled={!canManage || isSuperAdmin || user.username === 'kritpipat' || isLoading}
                              className={`p-1.5 rounded-lg transition disabled:opacity-30 disabled:hover:bg-transparent cursor-pointer ${
                                user.status === 'active'
                                  ? 'text-slate-400 hover:text-rose-600 hover:bg-rose-50'
                                  : 'text-emerald-600 hover:bg-emerald-50'
                              }`}
                              title={user.status === 'active' ? 'ระงับบัญชีผู้ใช้' : 'เปิดใช้งานบัญชี'}
                            >
                              {user.status === 'active' ? <Ban className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenEditUser(user)}
                              disabled={!canManage}
                              className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition disabled:opacity-30 disabled:hover:bg-transparent cursor-pointer"
                              title="แก้ไขข้อมูล"
                            >
                              <Edit className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteUser(user)}
                              disabled={!canManage || isSuperAdmin || user.username === 'kritpipat'}
                              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition disabled:opacity-30 disabled:hover:bg-transparent cursor-pointer"
                              title="ลบผู้ใช้"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: ALL USERNAMES & CREDENTIALS DIRECTORY */}
      {activeTab === 'credentials' && (() => {
        const manageableFilteredIds = filteredUsers
          .filter((u) => canManageTargetRole(actorRole, u.role))
          .map((u) => u.id);
        const allManageableSelected =
          manageableFilteredIds.length > 0 &&
          manageableFilteredIds.every((id) => selectedCredentialUserIds.includes(id));
        const activePasswordCount = users.filter((u) => !u.passwordDisabled).length;
        const pendingFirstChangeCount = users.filter((u) => u.password_changed === false && !u.passwordDisabled).length;
        const lockedOrDisabledCount = users.filter((u) => u.account_locked || u.passwordDisabled).length;
        const issuedInSessionCount = users.filter((u) => Boolean(passwordsMap[u.id])).length;

        return (
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
            {/* Security & Usage Banner */}
            <div className="m-4 p-4 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white rounded-2xl border border-slate-800 space-y-2.5">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="p-2.5 bg-emerald-500/20 text-emerald-300 rounded-xl border border-emerald-400/30 shrink-0">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-bold text-white">
                        ศูนย์ข้อมูล Username และรหัสผ่านบุคลากรทั้งหมด ({users.length} บัญชี)
                      </h3>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                        Bcrypt 12-Round Protected
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-300 leading-relaxed max-w-3xl">
                      ระบบแสดง <b>ชื่อผู้ใช้งาน (Username)</b> และสถานะรหัสผ่านของบุคลากรทุกคนแบบเรียลไทม์ รหัสผ่านเดิมจะถูกเข้ารหัสทางเดียวด้วย <b>Bcrypt 12-Round</b> (ไม่สามารถถอดรหัสย้อนกลับได้) หาก Admin ต้องการส่งรหัสใหม่ให้พนักงาน/อาสาสมัคร สามารถกด <b>"ตั้ง/สุ่มรหัส"</b> รายบุคคล หรือเลือกหลายคนแล้วกด <b>"ออกรหัสผ่านชั่วคราวแบบกลุ่ม"</b> เพื่อดู คัดลอก หรือส่งออก CSV ได้ทันทีในหน้านี้
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setRevealAllSessionPasswords((prev) => !prev)}
                    className="px-3 py-2 bg-white/10 hover:bg-white/20 text-white text-xs font-semibold rounded-xl border border-white/15 flex items-center gap-1.5 transition cursor-pointer"
                  >
                    {revealAllSessionPasswords ? <EyeOff className="w-3.5 h-3.5 text-amber-300" /> : <Eye className="w-3.5 h-3.5 text-emerald-300" />}
                    <span>{revealAllSessionPasswords ? 'ซ่อนรหัสในเซสชัน' : 'เปิดดูรหัสที่ตั้งใหม่'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={selectedCredentialUserIds.length === 0 || isLoading}
                    onClick={() => {
                      setBulkError(null);
                      setBulkMode('random');
                      setBulkCustomPassword('');
                      setBulkRequireChange(true);
                      setIsBulkResetOpen(true);
                    }}
                    className="px-3.5 py-2 bg-emerald-500 hover:bg-emerald-600 disabled:opacity-40 text-white text-xs font-bold rounded-xl shadow-xs flex items-center gap-1.5 transition cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>ออกรหัสชั่วคราว ({selectedCredentialUserIds.length})</span>
                  </button>
                </div>
              </div>

              {/* Quick Summary Counters */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-white/10 text-xs">
                <div className="bg-white/5 rounded-xl px-3 py-2 border border-white/10">
                  <div className="text-[10px] text-slate-400">บัญชีที่มีรหัสพร้อมใช้</div>
                  <div className="text-sm font-bold text-emerald-300">{activePasswordCount} / {users.length}</div>
                </div>
                <div className="bg-white/5 rounded-xl px-3 py-2 border border-white/10">
                  <div className="text-[10px] text-slate-400">รหัสชั่วคราว (ออกในเซสชันนี้)</div>
                  <div className="text-sm font-bold text-amber-300">{issuedInSessionCount} บัญชี</div>
                </div>
                <div className="bg-white/5 rounded-xl px-3 py-2 border border-white/10">
                  <div className="text-[10px] text-slate-400">รอเปลี่ยนรหัสครั้งแรก</div>
                  <div className="text-sm font-bold text-sky-300">{pendingFirstChangeCount} บัญชี</div>
                </div>
                <div className="bg-white/5 rounded-xl px-3 py-2 border border-white/10">
                  <div className="text-[10px] text-slate-400">ถูกล็อก / ปิดใช้งานรหัส</div>
                  <div className="text-sm font-bold text-rose-300">{lockedOrDisabledCount} บัญชี</div>
                </div>
              </div>
            </div>

            {/* Filters Bar */}
            <div className="px-4 py-3 bg-slate-50 border-y border-slate-200 flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between">
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="ค้นหาชื่อ-นามสกุล, Username, รหัสพนักงาน หรือตำแหน่ง..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-4 py-2 text-xs sm:text-sm bg-white rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <select
                  value={filterRole}
                  onChange={(e) => setFilterRole(e.target.value)}
                  className="px-3 py-2 text-xs sm:text-sm bg-white rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-700"
                >
                  <option value="all">ทุกสิทธิ์ / ทุกบทบาท</option>
                  <option value="ROLE_SUPER_ADMIN">🛡️ Super Admin</option>
                  <option value="ROLE_ADMIN">👑 ผู้ดูแลระบบ (Admin)</option>
                  <option value="ROLE_MANAGER">👔 หัวหน้าแผนก (Manager)</option>
                  <option value="ROLE_EMPLOYEE">💼 พนักงาน (Employee)</option>
                  <option value="ROLE_VOLUNTEER">🤝 อาสาสมัคร (Volunteer)</option>
                </select>

                <select
                  value={filterDepartment}
                  onChange={(e) => setFilterDepartment(e.target.value)}
                  className="px-3 py-2 text-xs sm:text-sm bg-white rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-700 max-w-[200px]"
                >
                  <option value="all">ทุกกลุ่ม / แผนก</option>
                  {allDepartments.map((dept) => (
                    <option key={dept.id} value={dept.id}>
                      {dept.name}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => {
                    if (allManageableSelected) {
                      setSelectedCredentialUserIds((prev) =>
                        prev.filter((id) => !manageableFilteredIds.includes(id))
                      );
                    } else {
                      setSelectedCredentialUserIds((prev) =>
                        Array.from(new Set([...prev, ...manageableFilteredIds]))
                      );
                    }
                  }}
                  className="px-3 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-xl text-xs font-semibold transition cursor-pointer"
                >
                  {allManageableSelected ? 'ยกเลิกเลือกทั้งหมด' : `เลือกทั้งหมดที่จัดการได้ (${manageableFilteredIds.length})`}
                </button>
              </div>
            </div>

            {copiedToast && (
              <div className="m-4 p-3 bg-emerald-600 text-white text-xs rounded-xl shadow-md flex items-center justify-between gap-2 animate-in fade-in">
                <div className="flex items-center gap-2">
                  <Check className="w-4 h-4 shrink-0" />
                  <span>{copiedToast}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setCopiedToast(null)}
                  className="text-emerald-100 hover:text-white text-xs font-bold px-2 py-0.5 cursor-pointer"
                >
                  ✕
                </button>
              </div>
            )}

            {/* Credentials Directory Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="bg-slate-100/80 text-slate-600 font-semibold border-b border-slate-200">
                    <th className="py-3 px-3 w-10 text-center">
                      <input
                        type="checkbox"
                        checked={allManageableSelected}
                        onChange={() => {
                          if (allManageableSelected) {
                            setSelectedCredentialUserIds((prev) =>
                              prev.filter((id) => !manageableFilteredIds.includes(id))
                            );
                          } else {
                            setSelectedCredentialUserIds((prev) =>
                              Array.from(new Set([...prev, ...manageableFilteredIds]))
                            );
                          }
                        }}
                        className="w-4 h-4 rounded border-slate-300 text-indigo-600 cursor-pointer"
                        title="เลือกบัญชีทั้งหมดที่จัดการได้"
                      />
                    </th>
                    <th className="py-3 px-3">ลำดับ / ชื่อ-นามสกุล</th>
                    <th className="py-3 px-3">สิทธิ์ & แผนก</th>
                    <th className="py-3 px-3">ชื่อผู้ใช้งาน (Username)</th>
                    <th className="py-3 px-3">รหัสผ่าน / สถานะรหัส</th>
                    <th className="py-3 px-3">เข้าใช้งานล่าสุด</th>
                    <th className="py-3 px-3 text-center">เครื่องมือจัดการรหัส</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredUsers.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-slate-400">
                        ไม่พบข้อมูลบัญชีผู้ใช้งานที่ตรงตามเงื่อนไข
                      </td>
                    </tr>
                  ) : (
                    filteredUsers.map((user, idx) => {
                      const canManage = canManageTargetRole(actorRole, user.role);
                      const isChecked = selectedCredentialUserIds.includes(user.id);
                      const sessionPw = passwordsMap[user.id];
                      const isRevealed = Boolean(showPasswordMap[user.id] || revealAllSessionPasswords);
                      return (
                        <tr key={user.id} className={`hover:bg-slate-50/80 transition ${isChecked ? 'bg-indigo-50/40' : ''}`}>
                          <td className="py-3 px-3 text-center">
                            <input
                              type="checkbox"
                              disabled={!canManage}
                              checked={isChecked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setSelectedCredentialUserIds((prev) => [...prev, user.id]);
                                } else {
                                  setSelectedCredentialUserIds((prev) => prev.filter((id) => id !== user.id));
                                }
                              }}
                              className="w-4 h-4 rounded border-slate-300 text-indigo-600 disabled:opacity-30 cursor-pointer"
                              title={canManage ? 'เลือกบัญชีนี้' : 'ไม่มีสิทธิ์แก้ไขบัญชีระดับนี้'}
                            />
                          </td>
                          <td className="py-3 px-3">
                            <div className="flex items-start gap-2">
                              <span className="text-[11px] font-mono text-slate-400 mt-0.5">{idx + 1}.</span>
                              <div>
                                <div className="font-semibold text-slate-900">{user.fullName}</div>
                                <div className="text-[11px] text-slate-500">
                                  <span className="font-mono">{user.employeeCode || '-'}</span>
                                  {user.position ? ` • ${user.position}` : ''}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <div className="space-y-1">
                              <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-800">
                                {getRoleLabelThai(user.role)}
                              </span>
                              <div className="text-[11px] text-slate-600">{user.departmentName}</div>
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-xs font-bold text-indigo-700 bg-indigo-50 px-2 py-1 rounded-lg border border-indigo-200">
                                {user.username}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopyUsernameOnly(user)}
                                className="p-1 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-md transition cursor-pointer"
                                title="คัดลอก Username"
                              >
                                {copiedUsernameId === user.id ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            {sessionPw ? (
                              <div className="space-y-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono text-xs font-bold px-2 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200">
                                    {isRevealed ? sessionPw : '••••••••'}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setShowPasswordMap((prev) => ({ ...prev, [user.id]: !prev[user.id] }))
                                    }
                                    className="p-1 text-slate-500 hover:text-slate-800 rounded cursor-pointer"
                                    title={isRevealed ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
                                  >
                                    {isRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                                  </button>
                                </div>
                                <div className="text-[10px] font-semibold text-emerald-700">
                                  รหัสชั่วคราวที่ตั้งในเซสชันนี้ {user.password_changed === false ? '(รอผู้ใช้เปลี่ยน)' : ''}
                                </div>
                              </div>
                            ) : user.passwordDisabled ? (
                              <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-orange-50 text-orange-700 border border-orange-200 text-[11px] font-semibold">
                                <KeyRound className="w-3.5 h-3.5" />
                                ปิดใช้งานรหัสผ่าน
                              </span>
                            ) : user.account_locked ? (
                              <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 text-[11px] font-semibold">
                                <Lock className="w-3.5 h-3.5" />
                                ถูกล็อก ({user.login_attempt || 5} ครั้ง)
                              </span>
                            ) : (
                              <div className="space-y-0.5">
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 text-slate-700 border border-slate-200 text-[11px] font-medium">
                                  <Lock className="w-3 h-3 text-slate-500" />
                                  เข้ารหัส Bcrypt-12 ({user.password_changed === false ? 'รอเปลี่ยนแรกเข้า' : 'ตั้งรหัสแล้ว'})
                                </span>
                                {user.passwordUpdatedAt && (
                                  <div className="text-[10px] text-slate-400">
                                    อัปเดต: {user.passwordUpdatedAt.slice(0, 10)}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3 text-[11px] text-slate-600 font-mono">
                            {user.last_login || user.lastLoginAt
                              ? String(user.last_login || user.lastLoginAt).replace('T', ' ').slice(0, 16)
                              : <span className="text-slate-400 font-sans">ยังไม่เคยเข้าใช้</span>}
                          </td>
                          <td className="py-3 px-3">
                            <div className="flex items-center justify-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                disabled={!canManage}
                                onClick={() => {
                                  setResetModalUser(user);
                                  setResetPasswordInput('');
                                  setResetRequireChange(false);
                                  setResetError(null);
                                }}
                                className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition disabled:opacity-35 cursor-pointer"
                                title={canManage ? 'ตั้งหรือสุ่มรหัสผ่านชั่วคราวใหม่' : 'ท่านไม่มีสิทธิ์จัดการบัญชีระดับนี้'}
                              >
                                <Key className="w-3 h-3" />
                                <span>ตั้งรหัสใหม่</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCopyCredentials(user)}
                                className="px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition cursor-pointer"
                                title="คัดลอก Username และลิงก์สำหรับส่งต่อ"
                              >
                                {copiedUserId === user.id ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                                <span>{copiedUserId === user.id ? 'คัดลอกแล้ว' : 'คัดลอก'}</span>
                              </button>
                              {onShareUser && (
                                <button
                                  type="button"
                                  onClick={() => onShareUser(user)}
                                  className="px-2 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition cursor-pointer"
                                  title="เปิด QR & การ์ดข้อมูลส่งต่อผู้ใช้"
                                >
                                  <QrCode className="w-3 h-3" />
                                  <span>QR</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {/* TAB 2: DEPARTMENTS LIST */}
      {activeTab === 'departments' && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-bold text-slate-800 text-sm sm:text-base">กลุ่ม / แผนกงาน (9 หน่วยงานหลัก)</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                หน่วยงานหลักสำหรับจัดกลุ่มบุคลากร และกำหนด LINE Notify Token แยกตามแต่ละแผนก
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {allDepartments.map((dept) => (
              <div
                key={dept.id}
                className="p-4 rounded-xl border border-slate-200 bg-slate-50/50 hover:bg-slate-50 transition flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <span
                      className="px-2.5 py-0.5 rounded-md text-white text-xs font-bold"
                      style={{ backgroundColor: dept.color }}
                    >
                      {dept.code}
                    </span>
                    <span className="text-xs text-slate-500 font-medium">
                      สมาชิก {dept.memberCount || 0} คน
                    </span>
                  </div>

                  <h4 className="font-bold text-slate-800 text-sm">{dept.name}</h4>
                  <p className="text-xs text-slate-500 mt-1 line-clamp-2">{dept.description}</p>
                </div>

                <div className="pt-3 mt-3 border-t border-slate-200/80 flex items-center justify-between">
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded-full ${
                      dept.lineNotifyToken
                        ? 'bg-emerald-50 text-emerald-700 font-medium'
                        : 'bg-slate-100 text-slate-400'
                    }`}
                  >
                    {dept.lineNotifyToken ? '🟢 มี LINE Token' : '⚪ Token ค่าเริ่มต้น'}
                  </span>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleOpenEditDept(dept)}
                      className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition"
                      title="แก้ไขแผนก / LINE Token"
                    >
                      <Edit className="w-4 h-4" />
                    </button>
                    {!STANDARD_DEPARTMENTS.some((std) => std.id === dept.id) && (
                      <button
                        type="button"
                        onClick={() => handleDeleteDept(dept)}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                        title="ลบแผนก"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* MODAL: ADD / EDIT USER */}
      {(isAddUserOpen || editingUser) && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-lg w-full overflow-hidden shadow-2xl animate-in fade-in zoom-in-95 duration-200 max-h-[92dvh] flex flex-col my-auto">
            <div className="p-4 sm:p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50 shrink-0">
              <h3 className="font-bold text-slate-800 text-sm sm:text-base">
                {editingUser ? 'แก้ไขข้อมูลผู้ใช้งาน' : 'เพิ่มผู้ใช้งานใหม่'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setIsAddUserOpen(false);
                  setEditingUser(null);
                }}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-200 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveUser} className="p-4 sm:p-6 space-y-4 overflow-y-auto flex-1">
              {errorMsg && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {/* Full Name */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  ชื่อ - นามสกุล *
                </label>
                <input
                  type="text"
                  required
                  value={userFormData.fullName}
                  onChange={(e) => setUserFormData({ ...userFormData, fullName: e.target.value })}
                  placeholder="เช่น สมชาย ใจดี หรือ อาสา สมศักดิ์"
                  className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                />
              </div>

              {/* Username & Password */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Username *
                  </label>
                  <input
                    type="text"
                    required
                    value={userFormData.username}
                    onChange={(e) => setUserFormData({ ...userFormData, username: e.target.value })}
                    placeholder="เช่น somchai"
                    className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {editingUser ? 'รหัสผ่านใหม่ (เว้นว่างได้)' : 'รหัสผ่าน (Password) *'}
                  </label>
                  <input
                    type="password"
                    required={!editingUser}
                    value={userFormData.password}
                    onChange={(e) => setUserFormData({ ...userFormData, password: e.target.value })}
                    placeholder="กำหนดรหัสผ่าน"
                    className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Role & Department (Matches Exact CSS Selector 1 & 2) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    สิทธิ์ / บทบาท *
                  </label>
                  <select
                    value={userFormData.role}
                    onChange={(e) => setUserFormData({ ...userFormData, role: e.target.value as Role })}
                    className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  >
                    <option value="ROLE_EMPLOYEE">💼 พนักงาน (ROLE_EMPLOYEE)</option>
                    <option value="ROLE_VOLUNTEER">🤝 อาสาสมัคร (ROLE_VOLUNTEER)</option>
                    <option value="ROLE_MANAGER">👔 หัวหน้าแผนก (ROLE_MANAGER)</option>
                    {actorIsSuperAdmin && (
                      <>
                        <option value="ROLE_ADMIN">👑 ผู้ดูแลระบบ (ROLE_ADMIN)</option>
                        <option value="ROLE_SUPER_ADMIN">🛡️ Super Admin (ROLE_SUPER_ADMIN)</option>
                      </>
                    )}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    กลุ่ม / แผนก *
                  </label>
                  <select
                    value={userFormData.departmentId}
                    onChange={(e) => setUserFormData({ ...userFormData, departmentId: e.target.value })}
                    className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  >
                    {allDepartments.map((dept) => (
                      <option key={dept.id} value={dept.id}>
                        {dept.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Position (Admin สามารถกำหนดตำแหน่งได้เอง) */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-semibold text-slate-700">
                    ตำแหน่งหน้าที่การงาน (Admin กำหนดตำแหน่งได้เอง)
                  </label>
                  <span className="text-[11px] text-indigo-600 font-medium">พิมพ์เองหรือเลือกด้านล่าง</span>
                </div>
                <input
                  type="text"
                  list="position_presets_list"
                  value={userFormData.position}
                  onChange={(e) => setUserFormData({ ...userFormData, position: e.target.value })}
                  placeholder="พิมพ์ตำแหน่งงาน เช่น หัวหน้าชุดปฏิบัติการ, พลขับกู้ชีพ..."
                  className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                />
                <datalist id="position_presets_list">
                  {POSITION_PRESETS.map((p, idx) => (
                    <option key={idx} value={p} />
                  ))}
                </datalist>

                {/* Quick Preset Badges */}
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {['เจ้าหน้าที่กู้ชีพ (EMT)', 'พลขับรถพยาบาล', 'เจ้าหน้าที่กู้ภัย', 'เจ้าหน้าที่สังคมสงเคราะห์', 'เจ้าหน้าที่บัญชี', 'รปภ.', 'แม่บ้าน'].map(
                    (preset, idx) => (
                      <button
                        type="button"
                        key={idx}
                        onClick={() => setUserFormData({ ...userFormData, position: preset })}
                        className="text-[10px] px-2 py-0.5 rounded-md bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-slate-600 transition cursor-pointer"
                      >
                        + {preset}
                      </button>
                    )
                  )}
                </div>
              </div>

              {/* Assigned Work Location (Admin กำหนดจุดปฏิบัติงาน) */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1 flex items-center justify-between">
                  <span>จุดปฏิบัติงานที่กำหนด (Work Location)</span>
                  <span className="text-[11px] text-slate-500">พิกัดสำหรับเช็คอิน</span>
                </label>
                <select
                  value={userFormData.assignedLocationId}
                  onChange={(e) => setUserFormData({ ...userFormData, assignedLocationId: e.target.value })}
                  className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                >
                  <option value="">ไม่ระบุ (สามารถลงเวลาได้ทุกจุด / ลงเวลานอกสถานที่ได้)</option>
                  {locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      📍 {loc.name} ({loc.code})
                    </option>
                  ))}
                </select>
              </div>

              {/* Phone & Employee Code */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    เบอร์โทรศัพท์
                  </label>
                  <input
                    type="tel"
                    value={userFormData.phoneNumber}
                    onChange={(e) => setUserFormData({ ...userFormData, phoneNumber: e.target.value })}
                    placeholder="081-xxx-xxxx"
                    className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    รหัสประจำตัว (Employee Code)
                  </label>
                  <input
                    type="text"
                    value={userFormData.employeeCode}
                    onChange={(e) => setUserFormData({ ...userFormData, employeeCode: e.target.value })}
                    className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none font-mono"
                  />
                </div>
              </div>

              {/* Start Date & Membership Expiry Date */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1 flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5 text-indigo-500" />
                    วันที่เริ่มงาน / สมัครสมาชิก
                  </label>
                  <input
                    type="date"
                    value={userFormData.startDate}
                    onChange={(e) => setUserFormData({ ...userFormData, startDate: e.target.value })}
                    className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1 flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5 text-amber-500" />
                    วันหมดอายุสมาชิก / บัตร
                  </label>
                  <input
                    type="date"
                    value={userFormData.membershipExpiryDate}
                    onChange={(e) => setUserFormData({ ...userFormData, membershipExpiryDate: e.target.value })}
                    className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  />
                </div>
              </div>

              {/* Status */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  สถานะการใช้งาน
                </label>
                <select
                  value={userFormData.status}
                  onChange={(e) => setUserFormData({ ...userFormData, status: e.target.value as any })}
                  className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                >
                  <option value="active">เปิดใช้งาน (Active)</option>
                  <option value="inactive">ระงับชั่วคราว (Inactive)</option>
                </select>
              </div>

              {/* Submit Buttons */}
              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsAddUserOpen(false);
                    setEditingUser(null);
                  }}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={isLoading}
                  className="px-5 py-2 text-xs sm:text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl shadow-xs transition disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
                >
                  <Check className="w-4 h-4" />
                  <span>{isLoading ? 'กำลังบันทึก...' : editingUser ? 'บันทึกการแก้ไข' : 'สร้างผู้ใช้งาน'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: ADD / EDIT DEPARTMENT */}
      {isDeptModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-md w-full overflow-hidden shadow-2xl animate-in fade-in zoom-in-95 duration-200 max-h-[92dvh] flex flex-col my-auto">
            <div className="p-4 sm:p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50 shrink-0">
              <h3 className="font-bold text-slate-800 text-sm sm:text-base">
                {editingDept ? 'แก้ไขข้อมูลกลุ่ม/แผนก & LINE Token' : 'เพิ่มกลุ่ม/แผนกใหม่'}
              </h3>
              <button
                type="button"
                onClick={() => setIsDeptModalOpen(false)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-200 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveDept} className="p-4 sm:p-6 space-y-4 overflow-y-auto flex-1">
              {errorMsg && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {/* Department Name & Code */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    ชื่อกลุ่ม / แผนก *
                  </label>
                  <input
                    type="text"
                    required
                    value={deptFormData.name}
                    onChange={(e) => setDeptFormData({ ...deptFormData, name: e.target.value })}
                    placeholder="เช่น กู้ชีพ-กู้ภัย, กู้ภัย, สังคมสงเคราะห์"
                    className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    รหัสย่อ *
                  </label>
                  <input
                    type="text"
                    required
                    value={deptFormData.code}
                    onChange={(e) => setDeptFormData({ ...deptFormData, code: e.target.value })}
                    placeholder="EMS"
                    className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none uppercase font-mono"
                  />
                </div>
              </div>

              {/* Description */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  คำอธิบายภารกิจ / หน้าที่ความรับผิดชอบ
                </label>
                <textarea
                  rows={2}
                  value={deptFormData.description}
                  onChange={(e) => setDeptFormData({ ...deptFormData, description: e.target.value })}
                  placeholder="รายละเอียดหน้าที่ของกลุ่มนี้..."
                  className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none resize-none"
                />
              </div>

              {/* LINE Notify Token Specific to Department */}
              <div className="bg-emerald-50/60 p-3.5 rounded-2xl border border-emerald-200 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-emerald-900 flex items-center gap-1.5">
                    <Tag className="w-3.5 h-3.5 text-emerald-600" />
                    <span>LINE Notify Token เฉพาะกลุ่มนี้</span>
                  </label>
                  <span className="text-[10px] text-emerald-700">ส่งตรงเข้ากลุ่มแผนก</span>
                </div>
                <input
                  type="text"
                  value={deptFormData.lineNotifyToken}
                  onChange={(e) => setDeptFormData({ ...deptFormData, lineNotifyToken: e.target.value })}
                  placeholder="วาง LINE Token เฉพาะกลุ่มนี้ (เว้นว่าง = ใช้ Token กลาง)"
                  className="w-full text-xs p-2.5 bg-white rounded-xl border border-emerald-300 focus:ring-2 focus:ring-emerald-500 focus:outline-none font-mono"
                />
                <p className="text-[10px] text-emerald-800 leading-relaxed">
                  💡 หากใส่ Token นี้ เมื่อพนักงานหรืออาสาสมัครในแผนกนี้ลงเวลา ระบบจะแจ้งเตือนไปยังกลุ่ม LINE นี้โดยตรง
                </p>
              </div>

              {/* Check-In / Check-Out Notifications Toggle */}
              <div className="space-y-2 pt-1">
                <label className="block text-xs font-semibold text-slate-700">
                  เงื่อนไขการส่งแจ้งเตือน LINE
                </label>
                <div className="flex items-center gap-4 text-xs">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={deptFormData.notifyOnCheckIn}
                      onChange={(e) => setDeptFormData({ ...deptFormData, notifyOnCheckIn: e.target.checked })}
                      className="w-4 h-4 text-indigo-600 rounded border-slate-300 focus:ring-indigo-500"
                    />
                    <span className="text-slate-700">เมื่อเข้างาน (Check-In)</span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={deptFormData.notifyOnCheckOut}
                      onChange={(e) => setDeptFormData({ ...deptFormData, notifyOnCheckOut: e.target.checked })}
                      className="w-4 h-4 text-indigo-600 rounded border-slate-300 focus:ring-indigo-500"
                    />
                    <span className="text-slate-700">เมื่อออกงาน (Check-Out)</span>
                  </label>
                </div>
              </div>

              {/* Submit Buttons */}
              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsDeptModalOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={isLoading}
                  className="px-5 py-2 text-xs sm:text-sm font-semibold bg-sky-600 hover:bg-sky-700 text-white rounded-xl shadow-xs transition disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
                >
                  <Check className="w-4 h-4" />
                  <span>{isLoading ? 'กำลังบันทึก...' : 'บันทึกข้อมูลแผนก'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: RESET PASSWORD */}
      {resetModalUser && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-sm w-full p-5 shadow-2xl animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 mb-4">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-amber-50 text-amber-600 rounded-xl">
                  <Key className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-800 text-sm">ตั้ง / รีเซ็ตรหัสผ่านผู้ใช้งาน</h3>
                  <p className="text-[11px] text-slate-500">@{resetModalUser.username} ({resetModalUser.fullName})</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setResetModalUser(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleResetPasswordSubmit} className="space-y-4">
              {resetError && (
                <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{resetError}</span>
                </div>
              )}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-semibold text-slate-700">
                    กำหนดรหัสผ่านใหม่ (อย่างน้อย 4 ตัวอักษร) *
                  </label>
                  <button
                    type="button"
                    onClick={() => setResetPasswordInput(generateClientTempPassword(8))}
                    className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                  >
                    🎲 สุ่ม 8 หลัก
                  </button>
                </div>
                <input
                  type="text"
                  required
                  value={resetPasswordInput}
                  onChange={(e) => setResetPasswordInput(e.target.value)}
                  placeholder="เช่น 123456 หรือกดสุ่ม 8 หลัก"
                  className="w-full text-xs sm:text-sm p-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-indigo-500 focus:outline-none font-mono"
                />
                <label className="flex items-center gap-2 mt-2.5 text-xs text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={resetRequireChange}
                    onChange={(e) => setResetRequireChange(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-indigo-600"
                  />
                  <span>บังคับให้ผู้ใช้เปลี่ยนรหัสผ่านเองเมื่อเข้าสู่ระบบครั้งถัดไป</span>
                </label>
                <p className="text-[10px] text-slate-500 mt-2">
                  💡 เมื่อบันทึกแล้ว ระบบจะเข้ารหัสด้วย Bcrypt-12 และแสดงรหัสใหม่ให้คัดลอกส่งต่อในเซสชันนี้ทันที
                </p>
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setResetModalUser(null)}
                  className="w-1/2 py-2 px-3 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={isLoading || resetPasswordInput.trim().length < 4}
                  className="w-1/2 py-2 px-3 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition disabled:opacity-50 cursor-pointer shadow-xs"
                >
                  {isLoading ? 'กำลังบันทึก...' : 'ยืนยันรหัสผ่านใหม่'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: BULK TEMPORARY PASSWORD ISSUANCE */}
      {isBulkResetOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-5 shadow-2xl animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 mb-4">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-emerald-50 text-emerald-600 rounded-xl">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-800 text-sm">
                    ออกรหัสผ่านชั่วคราวแบบกลุ่ม ({selectedCredentialUserIds.length} บัญชี)
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    เข้ารหัสด้วย Bcrypt-12 พร้อมแสดงและส่งออก CSV ได้ทันที
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsBulkResetOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleBulkResetSubmit} className="space-y-4">
              {bulkError && (
                <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{bulkError}</span>
                </div>
              )}

              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-700">เลือกรูปแบบรหัสผ่านชั่วคราว</label>
                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer">
                  <input
                    type="radio"
                    name="bulkMode"
                    checked={bulkMode === 'random'}
                    onChange={() => setBulkMode('random')}
                    className="mt-0.5 text-emerald-600"
                  />
                  <div>
                    <div className="text-xs font-bold text-slate-800">สุ่มรหัส 8 หลักเฉพาะบุคคล (ไม่ซ้ำกัน) — แนะนำ</div>
                    <div className="text-[11px] text-slate-500">ปลอดภัยสูงสุด แต่ละบัญชีจะได้รหัสผ่านชั่วคราวที่ไม่ซ้ำกัน</div>
                  </div>
                </label>

                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer">
                  <input
                    type="radio"
                    name="bulkMode"
                    checked={bulkMode === 'custom'}
                    onChange={() => setBulkMode('custom')}
                    className="mt-0.5 text-emerald-600"
                  />
                  <div className="flex-1 space-y-2">
                    <div className="text-xs font-bold text-slate-800">กำหนดรหัสผ่านชั่วคราวเดียวกันทุกบัญชีที่เลือก</div>
                    {bulkMode === 'custom' && (
                      <input
                        type="text"
                        required
                        value={bulkCustomPassword}
                        onChange={(e) => setBulkCustomPassword(e.target.value)}
                        placeholder="เช่น 123456 (อย่างน้อย 4 ตัวอักษร)"
                        className="w-full text-xs p-2 rounded-lg border border-slate-300 font-mono focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                      />
                    )}
                  </div>
                </label>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 bg-amber-50 p-3 rounded-xl border border-amber-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bulkRequireChange}
                  onChange={(e) => setBulkRequireChange(e.target.checked)}
                  className="w-4 h-4 rounded border-amber-400 text-emerald-600"
                />
                <span>บังคับให้ผู้ใช้ตั้งรหัสผ่านส่วนตัวใหม่เมื่อเข้าสู่ระบบครั้งแรก</span>
              </label>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsBulkResetOpen(false)}
                  className="w-1/2 py-2.5 px-3 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={isLoading || (bulkMode === 'custom' && bulkCustomPassword.trim().length < 4)}
                  className="w-1/2 py-2.5 px-3 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition disabled:opacity-50 cursor-pointer shadow-xs"
                >
                  {isLoading ? 'กำลังออกรหัสผ่าน...' : `ยืนยันออกรหัส (${selectedCredentialUserIds.length} คน)`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CSV IMPORT MODAL */}
      {isCsvImportOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-4 sm:p-6 shadow-2xl border border-slate-100 max-h-[92dvh] flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 mb-4">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-indigo-50 text-indigo-600 rounded-xl">
                  <FileSpreadsheet className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    นำเข้าไฟล์รายชื่อผู้ใช้งาน (Import CSV)
                  </h3>
                  <p className="text-xs text-slate-500">
                    นำเข้ารายชื่อบุคลากรเพื่อสร้างบัญชีและรหัสผ่านเข้าใช้งานอัตโนมัติ
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsCsvImportOpen(false);
                  setCsvPreviewRows([]);
                  setCsvTextContent('');
                }}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4 overflow-y-auto pr-1 flex-1">
              {csvError && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{csvError}</span>
                </div>
              )}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  1. เลือกไฟล์ CSV จากเครื่องของคุณ
                </label>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleFileUpload}
                  className="w-full text-xs text-slate-500 file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-semibold file:bg-indigo-50 file:text-indigo-700 hover:file:bg-indigo-100 cursor-pointer border border-slate-200 rounded-xl p-1"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  หรือวางเนื้อหาข้อมูล CSV (รูปแบบ: ลำดับ, ชื่อ-นามสกุล, ตำแหน่ง, เบอร์โทร)
                </label>
                <textarea
                  rows={4}
                  value={csvTextContent}
                  onChange={(e) => {
                    setCsvTextContent(e.target.value);
                    parseCsvPreview(e.target.value);
                  }}
                  placeholder="เช่น: 1,นายสมชาย ใจดี,หัวหน้าชุดปฏิบัติการ,089-123-4567"
                  className="w-full text-xs p-3 font-mono bg-slate-50 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              {/* Preview table */}
              {csvPreviewRows.length > 0 && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-bold text-slate-800">
                      ตัวอย่างข้อมูลที่ตรวจพบ ({csvPreviewRows.length} รายการ)
                    </span>
                    <span className="text-[10px] text-emerald-600 font-semibold bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                      พร้อมนำเข้าสู่ฐานข้อมูลกลาง
                    </span>
                  </div>
                  <div className="max-h-48 overflow-y-auto border border-slate-200 rounded-xl">
                    <table className="w-full text-[11px] text-left">
                      <thead className="bg-slate-100 text-slate-700 font-semibold sticky top-0">
                        <tr>
                          <th className="p-2">#</th>
                          <th className="p-2">ชื่อ-นามสกุล</th>
                          <th className="p-2">ตำแหน่ง</th>
                          <th className="p-2">เบอร์โทร</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {csvPreviewRows.slice(0, 15).map((row, idx) => (
                          <tr key={idx} className="hover:bg-slate-50">
                            <td className="p-2 text-slate-400 font-mono">{row[0]}</td>
                            <td className="p-2 font-medium text-slate-800">{row[1]}</td>
                            <td className="p-2 text-slate-600">{row[2]}</td>
                            <td className="p-2 font-mono text-slate-600">{row[3] || '-'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {csvPreviewRows.length > 15 && (
                      <div className="p-2 text-center text-[10px] text-slate-400 bg-slate-50 border-t border-slate-100">
                        ...และอีก {csvPreviewRows.length - 15} รายการ
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-slate-100 flex items-center justify-end gap-2 mt-2">
              <button
                type="button"
                onClick={() => {
                  setIsCsvImportOpen(false);
                  setCsvPreviewRows([]);
                  setCsvTextContent('');
                  setCsvError(null);
                }}
                className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={isImportingCsv || csvPreviewRows.length === 0}
                onClick={handleCommitCsvImport}
                className="px-5 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl transition disabled:opacity-50 cursor-pointer shadow-xs flex items-center gap-1.5"
              >
                {isImportingCsv ? 'กำลังนำเข้าสู่ฐานข้อมูล...' : `ยืนยันนำเข้า (${csvPreviewRows.length} บัญชี)`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CONFIRM DELETE USER MODAL */}
      {deleteConfirmUser && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-sm w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2.5 bg-rose-100 text-rose-600 rounded-xl shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h4 className="font-bold text-slate-800 text-sm">ยืนยันการลบผู้ใช้งาน</h4>
                <p className="text-xs text-slate-600 mt-1">
                  คุณแน่ใจหรือไม่ว่าต้องการลบผู้ใช้งาน "{deleteConfirmUser.fullName}"? ข้อมูลประวัติการลงเวลาเดิมจะยังคงอยู่
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setDeleteConfirmUser(null)}
                disabled={isLoading}
                className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                onClick={confirmDeleteUser}
                disabled={isLoading}
                className="px-4 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl cursor-pointer disabled:opacity-50"
              >
                {isLoading ? 'กำลังลบ...' : 'ยืนยันการลบ'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CONFIRM REMOVE PASSWORD MODAL */}
      {removePasswordUser && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-sm w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2.5 bg-orange-100 text-orange-600 rounded-xl shrink-0">
                <KeyRound className="w-5 h-5" />
              </div>
              <div>
                <h4 className="font-bold text-slate-800 text-sm">ยืนยันการลบรหัสผ่านผู้ใช้</h4>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  คุณต้องการลบรหัสผ่านของ <b>"{removePasswordUser.fullName}"</b> ใช่หรือไม่?
                  <br />
                  เมื่อลบแล้ว ผู้ใช้นี้จะไม่สามารถเข้าสู่ระบบได้ทันที จนกว่า Admin จะตั้งรหัสผ่านใหม่ให้
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setRemovePasswordUser(null)}
                disabled={isLoading}
                className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                onClick={confirmRemovePassword}
                disabled={isLoading}
                className="px-4 py-2 text-xs font-bold text-white bg-orange-600 hover:bg-orange-700 rounded-xl cursor-pointer disabled:opacity-50"
              >
                {isLoading ? 'กำลังดำเนินการ...' : 'ยืนยันลบรหัสผ่าน'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* USER DOCUMENTS MODAL */}
      {docModalUser && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setDocModalUser(null)}
        >
          <div
            className="bg-white rounded-3xl max-w-lg w-full overflow-hidden shadow-2xl border border-slate-200 flex flex-col max-h-[85dvh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <div>
                <h4 className="font-bold text-slate-900 text-sm">เอกสารแนบของ {docModalUser.fullName}</h4>
                <p className="text-[11px] text-slate-500">ทั้งหมด {(docModalUser.documents || []).length} ไฟล์ในฐานข้อมูลกลาง</p>
              </div>
              <button
                type="button"
                onClick={() => setDocModalUser(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 space-y-2.5 overflow-y-auto flex-1">
              {(docModalUser.documents || []).length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">ยังไม่มีเอกสารแนบ</div>
              ) : (
                (docModalUser.documents || []).map((doc) => (
                  <div
                    key={doc.id}
                    className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-800 truncate">{doc.name}</div>
                      <div className="text-[10px] text-slate-500">
                        หมวด: {doc.category || 'other'} • {Math.max(1, Math.round(doc.sizeBytes / 1024))} KB
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => setPreviewDoc(doc)}
                        className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded-lg cursor-pointer"
                        title="ดูตัวอย่าง"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => triggerBrowserDownload(doc.dataUrl, doc.name)}
                        className="p-1.5 text-emerald-600 hover:bg-emerald-50 rounded-lg cursor-pointer"
                        title="ดาวน์โหลด"
                      >
                        <Download className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={deletingDocId === doc.id}
                        onClick={() => handleDeleteUserDoc(docModalUser.id, doc.id)}
                        className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer disabled:opacity-50"
                        title="ลบเอกสาร"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* PREVIEW DOCUMENT MODAL */}
      {previewDoc && (
        <div
          className="fixed inset-0 z-[60] bg-black/80 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPreviewDoc(null)}
        >
          <div
            className="bg-white rounded-3xl max-w-3xl w-full overflow-hidden shadow-2xl flex flex-col max-h-[90dvh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <div className="text-sm font-bold text-slate-900 truncate">{previewDoc.name}</div>
              <button
                type="button"
                onClick={() => setPreviewDoc(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 bg-slate-950 flex items-center justify-center overflow-auto flex-1">
              {previewDoc.mimeType.startsWith('image/') ? (
                <img src={previewDoc.dataUrl} alt={previewDoc.name} className="max-h-[70dvh] rounded-xl object-contain" />
              ) : (
                <iframe title={previewDoc.name} src={previewDoc.dataUrl} className="w-full h-[65dvh] rounded-xl bg-white" />
              )}
            </div>
          </div>
        </div>
      )}

      {/* CONFIRM DELETE DEPARTMENT MODAL */}
      {deleteConfirmDept && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-sm w-full p-5 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2.5 bg-rose-100 text-rose-600 rounded-xl shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h4 className="font-bold text-slate-800 text-sm">ยืนยันการลบกลุ่ม/แผนก</h4>
                <p className="text-xs text-slate-600 mt-1">
                  คุณต้องการลบแผนก "{deleteConfirmDept.name}" ใช่หรือไม่?
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setDeleteConfirmDept(null)}
                disabled={isLoading}
                className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                onClick={confirmDeleteDept}
                disabled={isLoading}
                className="px-4 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl cursor-pointer disabled:opacity-50"
              >
                {isLoading ? 'กำลังลบ...' : 'ยืนยันการลบ'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
