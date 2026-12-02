import React, { useState, useEffect, useRef } from 'react';
import QRCode from 'qrcode';
import {
  LogIn,
  Key,
  User as UserIcon,
  Eye,
  EyeOff,
  ShieldCheck,
  AlertCircle,
  WifiOff,
  Smartphone,
  QrCode,
  Copy,
  Check,
  MapPin,
  Sparkles,
  CheckCircle,
  Lock,
  Crown,
  UserCog,
} from 'lucide-react';
import {
  api,
  isOnline,
  getRememberedUsername,
  getRememberMePreference,
  getPublicAppUrl,
  copyTextToClipboard,
  normalizeIdentifier,
  normalizePassword,
} from '../services/api';
import { useAuth } from '../context/AuthContext';
import { User, AdminDirectoryAccount, isSuperAdminRole } from '../types';

interface LoginModalProps {
  onLoginSuccess?: (user: User) => void;
}

export const LoginModal: React.FC<LoginModalProps> = ({ onLoginSuccess }) => {
  const { login, sessionError, clearSessionError } = useAuth();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState<boolean>(() => getRememberMePreference());
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [welcomeUserPrompt, setWelcomeUserPrompt] = useState<string | null>(null);
  const [localQrUrl, setLocalQrUrl] = useState<string>('');
  const [showQrModal, setShowQrModal] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [dbStatus, setDbStatus] = useState<{
    connected: boolean;
    userCount: number;
    deptCount: number;
  }>({
    connected: true,
    userCount: 0,
    deptCount: 0,
  });
  const [adminAccounts, setAdminAccounts] = useState<AdminDirectoryAccount[]>([]);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);

  // Check URL query (?u=... or ?admin=1) or saved username convenience
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const urlUser = params.get('u') || params.get('username');
      const cleanedUrlUser = urlUser ? normalizeIdentifier(urlUser) : '';
      if (cleanedUrlUser) {
        setUsername(cleanedUrlUser);
        setWelcomeUserPrompt(`ยินดีต้อนรับ @${cleanedUrlUser} กรุณากรอกรหัสผ่านเพื่อเข้าใช้งาน`);
      } else {
        const remembered = getRememberedUsername();
        if (remembered) {
          setUsername(normalizeIdentifier(remembered) || remembered);
        }
      }

      const publicOrigin = getPublicAppUrl();
      QRCode.toDataURL(publicOrigin, {
        width: 320,
        margin: 2,
        color: { dark: '#0f172a', light: '#ffffff' },
      })
        .then((url) => setLocalQrUrl(url))
        .catch(() => {});
    }
  }, []);

  // Load non-PII system status and public admin selector accounts on mount
  useEffect(() => {
    let active = true;
    Promise.allSettled([api.getAuthStatus(), api.getAdminAccounts()]).then(([statusRes, adminsRes]) => {
      if (!active) return;
      if (statusRes.status === 'fulfilled') {
        setDbStatus({
          connected: true,
          userCount: statusRes.value.userCount,
          deptCount: statusRes.value.deptCount,
        });
      } else {
        setDbStatus((prev) => ({ ...prev, connected: false }));
      }

      if (adminsRes.status === 'fulfilled' && Array.isArray(adminsRes.value)) {
        setAdminAccounts(adminsRes.value);
        if (typeof window !== 'undefined') {
          const params = new URLSearchParams(window.location.search);
          const wantAdmin = params.get('admin') === '1' || params.get('role') === 'admin';
          if (wantAdmin && adminsRes.value.length > 0) {
            const primary = adminsRes.value[0];
            setUsername(primary.username);
            setWelcomeUserPrompt(`เลือกบัญชีผู้ดูแลระบบ @${primary.username} กรุณากรอกรหัสผ่านเพื่อเข้าใช้งานทันที`);
            setTimeout(() => passwordInputRef.current?.focus(), 60);
          }
        }
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleSelectAdminAccount = (acct: AdminDirectoryAccount) => {
    const clean = normalizeIdentifier(acct.username);
    if (normalizeIdentifier(username).toLowerCase() !== clean.toLowerCase()) {
      setPassword('');
    }
    setUsername(clean);
    setErrorMsg(null);
    clearSessionError();
    const roleTitle = isSuperAdminRole(acct.role) ? 'Super Admin' : 'Admin';
    setWelcomeUserPrompt(`เลือกบัญชี ${roleTitle}: ${acct.fullName} (@${clean}) — กรอกรหัสผ่านเพื่อเข้าสู่ระบบทันที`);
    setTimeout(() => {
      passwordInputRef.current?.focus();
    }, 30);
  };

  const displayedError = errorMsg || sessionError;

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    const rawUsername = username || String(formData.get('username') ?? '');
    const rawPassword = password || String(formData.get('password') ?? '');
    const cleanedUsername = normalizeIdentifier(rawUsername);
    const cleanedPassword = normalizePassword(rawPassword);

    if (!cleanedUsername || !cleanedPassword) {
      setErrorMsg('กรุณากรอก Username และ Password');
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);
    clearSessionError();

    try {
      const res = await login(cleanedUsername, cleanedPassword, rememberMe);
      onLoginSuccess?.(res.user);
    } catch (err: any) {
      setErrorMsg(err?.message || 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้');
    } finally {
      setIsLoading(false);
    }
  };

  const copyAppUrl = async () => {
    const appUrl = getPublicAppUrl();
    const copied = await copyTextToClipboard(appUrl);
    if (copied) {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    }
  };

  return (
    <div className="min-h-dvh w-full overflow-x-clip bg-white lg:bg-slate-900 grid grid-cols-1 lg:grid-cols-12 relative">
      {/* Left Brand & Cloud DB Hero Panel (Desktop/Large Tablet Full-Screen Split) */}
      <div className="hidden lg:flex lg:col-span-6 xl:col-span-7 bg-slate-900 text-white flex-col justify-between p-8 xl:p-12 relative overflow-hidden min-h-dvh">
        <div className="absolute top-0 -left-24 w-96 h-96 bg-indigo-600/25 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute bottom-0 -right-24 w-96 h-96 bg-emerald-600/25 rounded-full blur-3xl pointer-events-none" />

        {/* Brand Header */}
        <div className="relative z-10 flex items-center gap-3.5">
          <div className="p-3 bg-gradient-to-tr from-indigo-600 to-emerald-500 rounded-2xl text-white shadow-lg shadow-indigo-600/30">
            <ShieldCheck className="w-8 h-8" />
          </div>
          <div>
            <h1 className="text-2xl xl:text-3xl font-black tracking-tight text-white">
              Smart Time Attendance
            </h1>
            <p className="text-xs xl:text-sm text-slate-300">
              ระบบลงเวลาปฏิบัติงาน & เช็คอิน GPS ถ่ายภาพใบหน้าแนวตั้ง (iOS • Android • Web)
            </p>
          </div>
        </div>

        {/* Center Highlight Cards */}
        <div className="relative z-10 space-y-5 my-auto py-8 max-w-2xl">
          <div className="p-5 xl:p-6 rounded-3xl bg-white/5 border border-white/10 backdrop-blur-md space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2.5">
                <span className="relative flex h-3 w-3 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500"></span>
                </span>
                <span className="text-sm xl:text-base font-bold text-white">
                  ฐานข้อมูลกลาง & ความปลอดภัย JWT (Centralized Cloud Auth)
                </span>
              </div>
              {dbStatus.userCount > 0 && (
                <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                  พร้อมใช้งาน {dbStatus.userCount} บัญชี
                </span>
              )}
            </div>
            <p className="text-xs xl:text-sm text-slate-300 leading-relaxed">
              • ลงชื่อเข้าใช้งานได้จากทุกอุปกรณ์ (iPhone iOS, Android, แท็บเล็ต, คอมพิวเตอร์) และทุกเบราว์เซอร์<br />
              • เข้ารหัสรหัสผ่านด้วย bcrypt และยืนยันสิทธิ์ด้วย JWT Token ซิงค์ข้อมูลเข้าฐานข้อมูลกลางแบบ Real-Time
            </p>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <div className="p-4 rounded-2xl bg-white/5 border border-white/10 flex items-start gap-3">
              <div className="p-2.5 rounded-xl bg-sky-500/20 text-sky-300 shrink-0">
                <MapPin className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-xs font-bold text-white">จุดเช็คอินหลัก (LOC-BUALUANG-HQ)</h3>
                <p className="text-[11px] text-slate-300 mt-1 leading-relaxed">
                  มูลนิธิร่วมกุศล สมุทรปราการ (ศูนย์วิทยุบัวหลวง กู้ชีพกู้ภัย)
                </p>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white/5 border border-white/10 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-xs font-bold text-white">เปิดบนมือถือด้วย QR Code</h3>
                <p className="text-[11px] text-slate-300 mt-1">
                  สแกนเพื่อเข้าสู่ระบบทันทีจากกล้องมือถือ
                </p>
                <button
                  type="button"
                  onClick={() => setShowQrModal(true)}
                  className="mt-2 text-[11px] text-emerald-300 hover:text-emerald-200 font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <QrCode className="w-3.5 h-3.5" /> ขยาย QR Code
                </button>
              </div>
              {localQrUrl && (
                <img
                  src={localQrUrl}
                  alt="App QR Code"
                  onClick={() => setShowQrModal(true)}
                  className="w-16 h-16 rounded-xl bg-white p-1 shrink-0 cursor-pointer hover:scale-105 transition"
                />
              )}
            </div>
          </div>
        </div>

        {/* Left Footer */}
        <div className="relative z-10 flex items-center justify-between text-xs text-slate-400 border-t border-white/10 pt-4">
          <span>รองรับกล้องถ่ายภาพใบหน้าแนวตั้ง (3:4) ทุกอุปกรณ์</span>
          <span>🇹🇭 เวลาไทยมาตรฐาน GMT+7</span>
        </div>
      </div>

      {/* Right Sign-In Panel */}
      <div className="lg:col-span-6 xl:col-span-5 bg-white w-full min-h-dvh flex flex-col justify-center px-3.5 py-5 sm:px-8 sm:py-8 lg:px-8 xl:px-12 relative z-10 py-safe overflow-y-auto">
        <div className="w-full max-w-md lg:max-w-lg mx-auto">
          {/* App Title & Status */}
          <div className="text-center mb-4 sm:mb-6">
            <div className="inline-flex lg:hidden p-2.5 sm:p-3 bg-gradient-to-tr from-indigo-600 to-emerald-500 rounded-2xl text-white shadow-md shadow-indigo-600/30 mb-2">
              <ShieldCheck className="w-7 h-7 sm:w-8 sm:h-8" />
            </div>
            <h2 className="text-lg sm:text-2xl font-black text-slate-900 tracking-tight">
              <span className="lg:hidden">Smart Time Attendance</span>
              <span className="hidden lg:inline">เข้าสู่ระบบลงเวลาปฏิบัติงาน</span>
            </h2>
            <p className="text-[11px] sm:text-xs text-slate-500 mt-1">
              ระบบลงเวลาปฏิบัติงาน & เช็คอิน GPS ถ่ายภาพ
            </p>

            {/* Mobile Notice */}
            <div className="lg:hidden mt-3 p-2.5 bg-gradient-to-r from-emerald-50 to-indigo-50 border border-emerald-200/80 rounded-2xl text-left">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="relative flex h-2.5 w-2.5 shrink-0">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500"></span>
                  </span>
                  <span className="text-[11px] font-bold text-slate-800 leading-tight">
                    ฐานข้อมูลกลางเดียวกันทุกเครื่อง (JWT Cloud Auth)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowQrModal(true)}
                  className="text-[10px] text-indigo-700 bg-white hover:bg-indigo-100 px-2.5 py-1 rounded-lg border border-indigo-200 font-semibold flex items-center gap-1 transition cursor-pointer shrink-0"
                  title="เปิดบนมือถือเครื่องอื่นด้วย QR Code"
                >
                  <QrCode className="w-3 h-3 text-indigo-600" />
                  <span>เปิดบนมือถือ</span>
                </button>
              </div>
              <p className="text-[10px] text-slate-600 mt-1">
                • ลงชื่อเข้าใช้งานได้จากทุกอุปกรณ์ (iPhone, Android, แท็บเล็ต, PC) และทุกเบราว์เซอร์
                {dbStatus.userCount > 0 && ` • พร้อมใช้งาน ${dbStatus.userCount} บัญชี`}
              </p>
            </div>

            {!isOnline() && (
              <div className="mt-2.5 py-1.5 px-3 bg-amber-50 text-amber-800 text-[11px] rounded-xl border border-amber-200 inline-flex items-center gap-1.5 font-medium">
                <WifiOff className="w-3.5 h-3.5 text-amber-600" />
                <span>ไม่มีการเชื่อมต่ออินเทอร์เน็ต กรุณาเชื่อมต่อเน็ตเพื่อเข้าสู่ระบบ</span>
              </div>
            )}
          </div>

          {welcomeUserPrompt && (
            <div className="mb-4 p-3 bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs rounded-xl flex items-center justify-between gap-2 animate-in fade-in">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-indigo-600 shrink-0" />
                <span className="font-medium">{welcomeUserPrompt}</span>
              </div>
              <button
                type="button"
                onClick={() => setWelcomeUserPrompt(null)}
                className="text-indigo-400 hover:text-indigo-600 text-xs cursor-pointer"
              >
                ✕
              </button>
            </div>
          )}

          {displayedError && (
            <div
              role="alert"
              className="mb-4 p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl flex items-start gap-2 animate-in fade-in"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="flex-1">
                <p className="font-semibold">{displayedError}</p>
                <p className="text-[10px] text-rose-600 mt-0.5">
                  {displayedError.includes('โควตา') || displayedError.includes('เชื่อมต่อเซิร์ฟเวอร์') || displayedError.includes('เซิร์ฟเวอร์ขัดข้อง')
                    ? 'กรุณาตรวจสอบการเชื่อมต่ออินเทอร์เน็ต หรือเข้าใช้งานผ่านลิงก์เซิร์ฟเวอร์หลักของระบบ'
                    : displayedError.includes('เซสชั่นหมดอายุ')
                    ? 'เพื่อความปลอดภัย กรุณากรอก Username และ Password เพื่อยืนยันตัวตนใหม่อีกครั้ง'
                    : 'กรุณาตรวจสอบ Username (หรือรหัสพนักงาน/ชื่อ-สกุล) และ Password ที่ได้รับจากผู้ดูแลระบบ'}
                </p>
              </div>
            </div>
          )}

          {/* Quick Admin Account Selector */}
          {adminAccounts.length > 0 && (
            <div className="mb-4 p-3 rounded-2xl bg-indigo-50/70 border border-indigo-200/80">
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-indigo-900">
                  <Crown className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  <span>ทางลัดเข้าสู่ระบบผู้ดูแลระบบ (Admin Quick Access)</span>
                </div>
                <span className="text-[10px] font-medium text-indigo-700">คลิกเลือกบัญชีแล้วใส่รหัสผ่าน</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {adminAccounts.map((acct) => {
                  const isSelected = normalizeIdentifier(username).toLowerCase() === acct.username.toLowerCase();
                  const isSuper = isSuperAdminRole(acct.role);
                  return (
                    <button
                      key={acct.id}
                      type="button"
                      onClick={() => handleSelectAdminAccount(acct)}
                      className={`text-left p-2 rounded-xl border transition cursor-pointer flex items-start gap-2 ${
                        isSelected
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm shadow-indigo-600/20'
                          : 'bg-white text-slate-800 border-indigo-200/80 hover:border-indigo-400 hover:bg-indigo-50/40'
                      }`}
                    >
                      <div
                        className={`p-1.5 rounded-lg shrink-0 ${
                          isSelected
                            ? 'bg-white/20 text-white'
                            : isSuper
                            ? 'bg-amber-100 text-amber-700'
                            : 'bg-indigo-100 text-indigo-700'
                        }`}
                      >
                        {isSuper ? <Crown className="w-3.5 h-3.5" /> : <UserCog className="w-3.5 h-3.5" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className={`text-[11px] font-bold truncate ${isSelected ? 'text-white' : 'text-slate-900'}`}>
                            @{acct.username}
                          </span>
                          <span
                            className={`text-[9px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                              isSelected
                                ? 'bg-white/20 text-white'
                                : isSuper
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                            }`}
                          >
                            {isSuper ? 'Super' : 'Admin'}
                          </span>
                        </div>
                        <p className={`text-[10px] truncate mt-0.5 ${isSelected ? 'text-indigo-100' : 'text-slate-500'}`}>
                          {acct.fullName}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Login Form */}
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                ชื่อผู้ใช้งาน (Username / รหัสพนักงาน)
              </label>
              <div className="relative">
                <UserIcon className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  name="username"
                  required
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoComplete="username"
                  enterKeyHint="next"
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                    if (sessionError) clearSessionError();
                  }}
                  placeholder="กรอก Username หรือรหัสพนักงาน..."
                  className="w-full pl-10 pr-4 py-2.5 text-xs sm:text-sm bg-slate-50 rounded-xl border border-slate-200 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 transition"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                รหัสผ่าน (Password)
              </label>
              <div className="relative">
                <Key className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  ref={passwordInputRef}
                  type={showPassword ? 'text' : 'password'}
                  name="password"
                  required
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoComplete="current-password"
                  enterKeyHint="done"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                    if (sessionError) clearSessionError();
                  }}
                  placeholder="กรอกรหัสผ่านของคุณ"
                  className="w-full pl-10 pr-10 py-2.5 text-xs sm:text-sm bg-slate-50 rounded-xl border border-slate-200 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 transition"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
                  className="p-1 text-slate-400 hover:text-slate-600 absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {/* Remember Me */}
            <div className="flex flex-wrap items-center justify-between gap-2 py-2 px-2.5 bg-slate-50/80 rounded-xl border border-slate-200/70">
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 border-slate-300 cursor-pointer accent-indigo-600"
                />
                <span className="text-[11px] font-semibold text-slate-700">
                  จดจำการเข้าสู่ระบบ (Remember Me)
                </span>
              </label>
              <span className="text-[10px] text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200/80 font-medium flex items-center gap-1">
                <CheckCircle className="w-3 h-3 text-emerald-600 shrink-0" />
                <span>JWT Token</span>
              </span>
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full py-3 px-4 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs sm:text-sm rounded-xl transition shadow-md shadow-indigo-600/20 active:scale-[0.98] disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
            >
              <LogIn className="w-4 h-4" />
              <span>{isLoading ? 'กำลังตรวจสอบและเข้าสู่ระบบ...' : 'เข้าสู่ระบบ (Sign In)'}</span>
            </button>
          </form>

          {/* Security Info Note */}
          <div className="mt-5 p-3 rounded-2xl bg-slate-50 border border-slate-200/80 flex items-start gap-2.5 text-[11px] text-slate-600">
            <Lock className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
            <div className="leading-relaxed">
              <p className="font-semibold text-slate-800">เข้าใช้งานได้ทุกเครื่องและทุกเบราว์เซอร์</p>
              <p className="text-[10px] text-slate-500 mt-0.5">
                ใช้ Username และรหัสผ่านเดียวกันบน Safari, Chrome, LINE Browser หรือ Edge ข้อมูลเวลาและประวัติการเช็คอินจะซิงค์จากฐานข้อมูลกลางอัตโนมัติ หากลืมรหัสผ่านกรุณาติดต่อผู้ดูแลระบบ
              </p>
            </div>
          </div>

          {/* Footer info & device sync */}
          <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400">
            <span>รองรับ iOS • Android • แท็บเล็ต • คอมพิวเตอร์</span>
            <button
              type="button"
              onClick={copyAppUrl}
              className="text-indigo-600 hover:text-indigo-800 flex items-center gap-1 font-medium cursor-pointer"
            >
              {copiedLink ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
              <span>{copiedLink ? 'คัดลอกลิงก์แล้ว' : 'คัดลอกลิงก์แอป'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* QR Code Modal for Accessing from Mobile Phones */}
      {showQrModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 z-50 animate-in fade-in overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-sm w-full p-5 sm:p-6 text-center shadow-2xl border border-slate-100 max-h-[92dvh] overflow-y-auto my-auto">
            <div className="inline-flex p-3 bg-indigo-50 text-indigo-600 rounded-2xl mb-3">
              <Smartphone className="w-7 h-7" />
            </div>
            <h3 className="text-base font-bold text-slate-900">
              ลงชื่อเข้าใช้ได้จากทุกเครื่องและมือถือ
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              สแกน QR Code ด้วยกล้องโทรศัพท์มือถือ iPhone หรือ Android หรือเปิดจากคอมพิวเตอร์เครื่องอื่น
            </p>

            <div className="my-3 p-3 bg-slate-50 rounded-2xl border border-slate-200 inline-block shadow-inner">
              {localQrUrl ? (
                <img
                  src={localQrUrl}
                  alt="App QR Code"
                  className="w-44 h-44 rounded-xl mx-auto block"
                />
              ) : (
                <img
                  src={`https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(
                    getPublicAppUrl()
                  )}`}
                  alt="App QR Code"
                  className="w-44 h-44 rounded-xl mx-auto block"
                />
              )}
            </div>

            <div className="mb-3 p-2 bg-slate-50 rounded-xl border border-slate-200 text-left">
              <span className="text-[10px] text-slate-500 font-medium block mb-0.5">ลิงก์เข้าใช้งานระบบ (สำหรับทุกเครื่อง):</span>
              <p className="text-[11px] font-mono text-indigo-700 font-semibold break-all select-all">
                {getPublicAppUrl()}
              </p>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={copyAppUrl}
                className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 transition cursor-pointer shadow-md shadow-indigo-600/20"
              >
                {copiedLink ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                <span>{copiedLink ? 'คัดลอกลิงก์เรียบร้อยแล้ว!' : 'คัดลอกลิงก์สำหรับส่งต่อในกลุ่ม LINE'}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowQrModal(false)}
                className="w-full py-2 text-xs text-slate-500 hover:text-slate-700 font-medium cursor-pointer"
              >
                ปิดหน้าต่าง
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
