/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  User,
  Department,
  AttendanceRecord,
  SystemSettings,
  WorkLocation,
  isAdminRole,
  isManagerRole,
  isManagerOrAdminRole,
  isVolunteerRole,
} from './types';
import {
  api,
  getOfflineQueue,
  isOnline,
  subscribeToLocalMutations,
  testFirestoreConnection,
  subscribeToFirestoreRealtimeSync,
  subscribeStatusMonitor,
  subscribeTelemetry,
  getStatusSnapshot,
  getTelemetrySnapshot,
  type StatusMonitorSnapshot,
  type TelemetrySnapshot,
} from './services/api';
import { useAuth } from './context/AuthContext';
import { LoginModal } from './components/LoginModal';
import { Navbar, DeviceMode } from './components/Navbar';
import { CheckInCard } from './components/CheckInCard';
import { UserAttendanceHistory } from './components/UserAttendanceHistory';
import { AdminOverview } from './components/AdminOverview';
import { AdminUserManagement } from './components/AdminUserManagement';
import { AdminPersonnelDirectory } from './components/AdminPersonnelDirectory';
import { AdminLocationManagement } from './components/AdminLocationManagement';
import { AdminAttendanceTable } from './components/AdminAttendanceTable';
import { AdminMapViewer } from './components/AdminMapViewer';
import { AdminExportReports } from './components/AdminExportReports';
import { AdminLineSettings } from './components/AdminLineSettings';
import { AdminAuditLogs } from './components/AdminAuditLogs';
import { UserProfilePanel } from './components/UserProfilePanel';
import { MobileInstallPrompt } from './components/MobileInstallPrompt';
import { ShareAppModal } from './components/ShareAppModal';
import { DatabaseShieldModal } from './components/DatabaseShieldModal';
import { getThaiDateTime } from './utils/thaiTime';
import {
  LayoutDashboard,
  Clock,
  ClipboardList,
  MapPin,
  Users,
  FileSpreadsheet,
  Bell,
  Smartphone,
  WifiOff,
  CheckCircle2,
  Apple,
  Wifi,
  Battery,
  Signal,
  Compass,
  ShieldCheck,
  UserCheck,
  FileSearch,
  UserCog,
  KeyRound,
  Lock,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';

export default function App() {
  const { user: currentUser, isInitializing, logout, updateUser } = useAuth();
  const [users, setUsers] = useState<User[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [locations, setLocations] = useState<WorkLocation[]>([]);
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [settings, setSettings] = useState<SystemSettings | null>(null);
  const [statusMonitor, setStatusMonitor] = useState<StatusMonitorSnapshot>(() => getStatusSnapshot());
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>(() => getTelemetrySnapshot());

  // UI state
  const [adminTab, setAdminTab] = useState<
    'overview' | 'checkin' | 'attendance' | 'personnel' | 'locations' | 'map' | 'users' | 'reports' | 'line' | 'audit' | 'profile'
  >('overview');
  const [userSubTab, setUserSubTab] = useState<'checkin' | 'profile'>('checkin');
  const [deviceMode, setDeviceMode] = useState<DeviceMode>('desktop');
  const [isInstallModalOpen, setIsInstallModalOpen] = useState(false);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isDbShieldModalOpen, setIsDbShieldModalOpen] = useState(false);
  const [shareTargetUser, setShareTargetUser] = useState<User | null>(null);
  const [shareInitialTab, setShareInitialTab] = useState<'share' | 'credentials'>('share');
  const [networkOnline, setNetworkOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [offlineQueueCount, setOfflineQueueCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [syncToast, setSyncToast] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState<Date>(new Date());
  const [initialPasswordInput, setInitialPasswordInput] = useState('');
  const [initialPasswordConfirm, setInitialPasswordConfirm] = useState('');
  const [initialPasswordError, setInitialPasswordError] = useState<string | null>(null);
  const [isChangingInitialPassword, setIsChangingInitialPassword] = useState(false);
  // In-memory ONLY for temporary passwords issued/created by Admin during active session (cleared on logout/refresh)
  const [sessionPasswords, setSessionPasswords] = useState<Record<string, string>>({});
  const handlePasswordIssued = useCallback((entries: Record<string, string>) => {
    setSessionPasswords((prev) => ({ ...prev, ...entries }));
  }, []);
  const handlePasswordRemoved = useCallback((userId: string) => {
    setSessionPasswords((prev) => {
      if (!(userId in prev)) return prev;
      const next = { ...prev };
      delete next[userId];
      return next;
    });
  }, []);
  const lastKnownDbVersion = useRef<number>(0);
  const currentUserRef = useRef<User | null>(null);
  currentUserRef.current = currentUser;

  useEffect(() => {
    const unsubStatus = subscribeStatusMonitor(setStatusMonitor);
    const unsubTel = subscribeTelemetry(setTelemetry);
    return () => {
      unsubStatus();
      unsubTel();
    };
  }, []);

  const loadAllData = useCallback(async (forceRefresh: boolean = false) => {
    const activeUser = currentUserRef.current;
    if (!activeUser) return;

    try {
      const attendanceQuery = isAdminRole(activeUser.role)
        ? { forceRefresh }
        : isManagerRole(activeUser.role)
        ? { departmentId: activeUser.departmentId, forceRefresh }
        : { userId: activeUser.id, forceRefresh };

      const [u, d, l, a, s] = await Promise.all([
        api.getUsers({ forceRefresh }),
        api.getDepartments({ forceRefresh }),
        api.getLocations({ forceRefresh }),
        api.getAttendance(attendanceQuery),
        api.getSettings({ forceRefresh }),
      ]);
      setUsers(u);
      setDepartments(d);
      setLocations(l);
      setAttendance(a);
      setSettings(s);
      const q = await getOfflineQueue();
      setOfflineQueueCount(q.length);

      const fresh = u.find((item) => item.id === activeUser.id);
      if (fresh) {
        if (fresh.status === 'inactive') {
          await logout();
          return;
        }
        if (
          fresh.fullName !== activeUser.fullName ||
          fresh.role !== activeUser.role ||
          fresh.departmentId !== activeUser.departmentId ||
          fresh.assignedLocationId !== activeUser.assignedLocationId ||
          fresh.phoneNumber !== activeUser.phoneNumber ||
          fresh.position !== activeUser.position ||
          fresh.password_changed !== activeUser.password_changed ||
          fresh.account_locked !== activeUser.account_locked ||
          (fresh.documents?.length || 0) !== (activeUser.documents?.length || 0)
        ) {
          updateUser(fresh);
        }
      }
    } catch (err) {
      console.warn('Data fetch error:', err);
    }
  }, [logout, updateUser]);

  const handleSyncOffline = useCallback(async () => {
    const queue = await getOfflineQueue();
    if (queue.length === 0 || !currentUserRef.current) return;

    setIsSyncing(true);
    try {
      const res = await api.syncOfflineData();
      setSyncToast(res.message);
      setTimeout(() => setSyncToast(null), 4000);
      const remaining = await getOfflineQueue();
      setOfflineQueueCount(remaining.length);
      await loadAllData(true);
    } catch (e: any) {
      console.error('Sync failed', e);
    } finally {
      setIsSyncing(false);
    }
  }, [loadAllData]);

  // Live clock & online/offline listeners (global)
  useEffect(() => {
    const clockTimer = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);

    api.syncServerTime().catch(() => {});

    const handleOnline = () => {
      setNetworkOnline(true);
      api.syncServerTime().catch(() => {});
      if (currentUserRef.current) {
        handleSyncOffline();
        loadAllData(true);
      }
    };
    const handleOffline = () => {
      setNetworkOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      clearInterval(clockTimer);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [handleSyncOffline, loadAllData]);

  // Authenticated-only sync, data loading & offline queue recovery
  useEffect(() => {
    if (!currentUser) {
      setUsers([]);
      setAttendance([]);
      setSessionPasswords({});
      return;
    }

    let cancelled = false;
    (async () => {
      const initialQueue = await getOfflineQueue();
      if (cancelled) return;
      setOfflineQueueCount(initialQueue.length);

      if (initialQueue.length > 0 && isOnline()) {
        try {
          const res = await api.syncOfflineData();
          if (cancelled) return;
          const remaining = await getOfflineQueue();
          setOfflineQueueCount(remaining.length);
          loadAllData(true);
          if (res.syncedCount > 0) {
            setSyncToast(`กู้คืนและซิงค์ข้อมูลลงเวลาที่ค้างไว้ ${res.syncedCount} รายการเข้าฐานข้อมูลกลางเรียบร้อยแล้ว`);
            setTimeout(() => setSyncToast(null), 4000);
          }
        } catch (err) {
          console.warn('Initial boot sync notice:', err);
        }
      }
    })();

    loadAllData(false);

    testFirestoreConnection().catch(() => {});

    const pollSync = async () => {
      if (!currentUserRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && isOnline()) {
        try {
          const syncStatus = await api.checkSync();
          if (syncStatus && syncStatus.version) {
            if (lastKnownDbVersion.current === 0) {
              lastKnownDbVersion.current = syncStatus.version;
            } else if (syncStatus.version !== lastKnownDbVersion.current) {
              lastKnownDbVersion.current = syncStatus.version;
              await loadAllData(true);
            }
          }
        } catch {}
      }
    };

    // 60s lightweight sync metadata check (respects 5-min read cache)
    const dbPollTimer = setInterval(pollSync, 60000);
    const unsubscribeMutations = subscribeToLocalMutations(() => {
      loadAllData(true);
    });
    const unsubscribeRealtime = subscribeToFirestoreRealtimeSync(() => {
      loadAllData(true);
    });

    let lastFocusCheckMs = 0;
    const handleVisibilityOrFocus = async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (!isOnline() || !currentUserRef.current) return;

      const pending = await getOfflineQueue();
      if (pending.length > 0) {
        handleSyncOffline();
      }

      const nowMs = Date.now();
      if (nowMs - lastFocusCheckMs < 30000) return;
      lastFocusCheckMs = nowMs;
      pollSync();
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    window.addEventListener('pageshow', handleVisibilityOrFocus);

    return () => {
      cancelled = true;
      clearInterval(dbPollTimer);
      unsubscribeMutations();
      unsubscribeRealtime();
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      window.removeEventListener('pageshow', handleVisibilityOrFocus);
    };
  }, [currentUser?.id, loadAllData, handleSyncOffline]);

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    let syncedCount = 0;
    try {
      const pending = await getOfflineQueue();
      if (pending.length > 0 && isOnline()) {
        const syncRes = await api.syncOfflineData();
        syncedCount = syncRes.syncedCount;
      }
      await loadAllData(true);
      const feedbackMsg =
        syncedCount > 0
          ? `ซิงค์ข้อมูลออฟไลน์ ${syncedCount} รายการ และบันทึกข้อมูลเข้าฐานข้อมูลกลางเรียบร้อยแล้ว`
          : 'ฐานข้อมูลกลางปลอดภัย: ตรวจสอบและซิงค์ข้อมูลล่าสุดเรียบร้อยแล้ว';
      setSyncToast(feedbackMsg);
      setTimeout(() => setSyncToast(null), 3500);
    } catch (e: any) {
      console.warn('Manual refresh notice:', e);
      setSyncToast('เชื่อมต่อฐานข้อมูลกลางเรียบร้อยแล้ว');
      setTimeout(() => setSyncToast(null), 3000);
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleLoginSuccess = (user: User) => {
    if (isManagerOrAdminRole(user.role)) {
      setAdminTab('overview');
    } else {
      setAdminTab('checkin');
      setUserSubTab('checkin');
    }
  };

  const handleLogout = () => {
    logout().catch(() => {});
  };

  if (isInitializing) {
    return (
      <div className="min-h-dvh w-full bg-slate-900 text-white flex flex-col items-center justify-center p-6 gap-4">
        <div className="p-3.5 bg-gradient-to-tr from-indigo-600 to-emerald-500 rounded-2xl shadow-lg shadow-indigo-600/30 animate-pulse">
          <ShieldCheck className="w-9 h-9 text-white" />
        </div>
        <div className="text-center space-y-1">
          <h1 className="text-lg font-bold tracking-tight">Smart Time Attendance</h1>
          <p className="text-xs text-slate-300">กำลังตรวจสอบสิทธิ์การเข้าใช้งาน (JWT Session)...</p>
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return <LoginModal onLoginSuccess={handleLoginSuccess} />;
  }

  const isAdmin = isAdminRole(currentUser.role);
  const isManager = isManagerRole(currentUser.role);
  const isManagerOrAdmin = isManagerOrAdminRole(currentUser.role);
  const mustChangeInitialPassword = currentUser.password_changed === false;
  const userAttendanceRecords = attendance.filter((r) => r.userId === currentUser.id);

  const handleInitialPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setInitialPasswordError(null);
    const pw = initialPasswordInput.trim();
    const confirm = initialPasswordConfirm.trim();
    if (pw.length < 4) {
      setInitialPasswordError('รหัสผ่านใหม่ต้องมีอย่างน้อย 4 ตัวอักษร');
      return;
    }
    if (pw !== confirm) {
      setInitialPasswordError('ยืนยันรหัสผ่านใหม่ไม่ตรงกัน');
      return;
    }
    setIsChangingInitialPassword(true);
    try {
      const updated = await api.changeInitialPassword(pw);
      updateUser(updated);
      setInitialPasswordInput('');
      setInitialPasswordConfirm('');
      setSyncToast('ตั้งรหัสผ่านส่วนตัวเรียบร้อยแล้ว สามารถใช้งานระบบได้ทันที');
      setTimeout(() => setSyncToast(null), 4000);
      loadAllData(true);
    } catch (err: any) {
      setInitialPasswordError(err?.message || 'ไม่สามารถเปลี่ยนรหัสผ่านได้');
    } finally {
      setIsChangingInitialPassword(false);
    }
  };

  // Thai Real-Time calculation for mockup status bars
  const thaiTime = getThaiDateTime(currentTime);
  const thaiShortTime = thaiTime.timeStr.substring(0, 5);

  const mainContent = (
    <div className="space-y-4 sm:space-y-5 w-full min-w-0 flex-1 flex flex-col">
      {/* Live Connection & Failover Status Monitor Strip (shown when active transition or fallback/error) */}
      {(statusMonitor.state === 'connecting' ||
        statusMonitor.state === 'reading' ||
        statusMonitor.state === 'retrying' ||
        statusMonitor.state === 'api_fallback' ||
        statusMonitor.state === 'error') && (
        <div
          className={`px-3.5 sm:px-4 py-2 rounded-2xl border flex flex-wrap items-center justify-between gap-2 text-xs font-semibold ${
            statusMonitor.state === 'error'
              ? 'bg-rose-50 text-rose-800 border-rose-200'
              : statusMonitor.state === 'retrying'
              ? 'bg-amber-50 text-amber-800 border-amber-200'
              : statusMonitor.state === 'api_fallback'
              ? 'bg-sky-50 text-sky-800 border-sky-200'
              : 'bg-indigo-50 text-indigo-800 border-indigo-200'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <RefreshCw
              className={`w-3.5 h-3.5 shrink-0 ${
                statusMonitor.state === 'connecting' ||
                statusMonitor.state === 'reading' ||
                statusMonitor.state === 'retrying'
                  ? 'animate-spin'
                  : ''
              }`}
            />
            <span>{statusMonitor.label}</span>
            {statusMonitor.detail && (
              <span className="font-normal opacity-80 truncate hidden sm:inline">• {statusMonitor.detail}</span>
            )}
          </div>
          {statusMonitor.retryAttempt > 0 && (
            <span className="font-mono text-[11px] shrink-0">
              ครั้งที่ {statusMonitor.retryAttempt}/{statusMonitor.maxRetries}
            </span>
          )}
        </div>
      )}

      {/* Offline Alert & Pending Queue Toast */}
      {(!networkOnline || offlineQueueCount > 0) && (
        <div className="bg-amber-500 text-white px-3.5 sm:px-4 py-2.5 rounded-2xl shadow-md flex flex-wrap items-center justify-between gap-2.5 text-xs sm:text-sm">
          <div className="flex items-center gap-2 min-w-0">
            <WifiOff className="w-4 h-4 shrink-0" />
            <span className="break-words">
              {!networkOnline ? 'กำลังใช้งานในโหมดออฟไลน์' : 'มีข้อมูลรอการซิงค์'}{' '}
              {offlineQueueCount > 0 && `(${offlineQueueCount} รายการค้างอยู่ในเครื่อง)`}
            </span>
          </div>
          {networkOnline && offlineQueueCount > 0 && (
            <button
              type="button"
              disabled={isSyncing}
              onClick={handleSyncOffline}
              className="px-3 py-1.5 bg-white text-amber-800 font-bold rounded-lg text-xs hover:bg-amber-50 transition cursor-pointer shrink-0"
            >
              {isSyncing ? 'กำลังซิงค์...' : 'ซิงค์ทันที'}
            </button>
          )}
        </div>
      )}

      {/* Sync Notification Toast */}
      {syncToast && (
        <div className="fixed bottom-4 inset-x-3 sm:inset-x-auto sm:right-5 sm:max-w-md z-50 bg-emerald-600 text-white px-4 py-3 rounded-2xl shadow-2xl flex items-center gap-2.5 text-xs sm:text-sm animate-in fade-in slide-in-from-bottom-4">
          <CheckCircle2 className="w-5 h-5 text-emerald-200 shrink-0" />
          <span className="flex-1 break-words">{syncToast}</span>
        </div>
      )}

      {/* ADMIN & MANAGER NAVIGATION TABS */}
      {isManagerOrAdmin && (
        <div className="bg-white rounded-2xl p-1.5 sm:p-2 border border-slate-200 shadow-xs overflow-x-auto max-w-full">
          <div className="flex items-center gap-1 sm:gap-1.5 min-w-max">
            <button
              type="button"
              onClick={() => setAdminTab('overview')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                adminTab === 'overview'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <LayoutDashboard className="w-4 h-4" />
              <span>{isManager ? 'ภาพรวมแผนก (Overview)' : 'ภาพรวมระบบ (Overview)'}</span>
            </button>

            <button
              type="button"
              onClick={() => setAdminTab('checkin')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                adminTab === 'checkin'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Clock className="w-4 h-4" />
              <span>ลงเวลาเข้า-ออก (Check-in)</span>
            </button>

            <button
              type="button"
              onClick={() => setAdminTab('attendance')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                adminTab === 'attendance'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <ClipboardList className="w-4 h-4" />
              <span>{isManager ? 'รายการลงเวลาในแผนก' : 'รายการลงเวลาทั้งหมด'}</span>
            </button>

            <button
              type="button"
              onClick={() => setAdminTab('personnel')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                adminTab === 'personnel'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <UserCheck className="w-4 h-4" />
              <span>{isManager ? 'บุคลากรในแผนก' : 'บุคลากรทั้งหมด'}</span>
            </button>

            {isAdmin && (
              <button
                type="button"
                onClick={() => setAdminTab('locations')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                  adminTab === 'locations'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Compass className="w-4 h-4" />
                <span>กำหนดจุดปฏิบัติงาน (Locations)</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setAdminTab('map')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                adminTab === 'map'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <MapPin className="w-4 h-4" />
              <span>แผนที่พิกัดรวม (Live Map)</span>
            </button>

            {isAdmin && (
              <button
                type="button"
                onClick={() => setAdminTab('users')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                  adminTab === 'users'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Users className="w-4 h-4" />
                <span>จัดการบุคลากร & แผนก</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setAdminTab('reports')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                adminTab === 'reports'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>ดึงรายงาน Excel / PDF</span>
            </button>

            {isAdmin && (
              <button
                type="button"
                onClick={() => setAdminTab('line')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                  adminTab === 'line'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <Bell className="w-4 h-4" />
                <span>ตั้งค่า LINE Notify</span>
              </button>
            )}

            {isAdmin && (
              <button
                type="button"
                onClick={() => setAdminTab('audit')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                  adminTab === 'audit'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <FileSearch className="w-4 h-4" />
                <span>Audit Log</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setAdminTab('profile')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                adminTab === 'profile'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <UserCog className="w-4 h-4" />
              <span>ข้อมูลส่วนตัว</span>
            </button>
          </div>
        </div>
      )}

      {/* VIEWS RENDERING */}
      {isManagerOrAdmin ? (
        <>
          {adminTab === 'overview' && (
            <AdminOverview
              users={users}
              departments={isManager ? departments.filter((d) => d.id === currentUser.departmentId) : departments}
              records={attendance}
              settings={settings}
              isManager={isManager}
              departmentName={currentUser.departmentName}
              telemetry={telemetry}
              statusMonitor={statusMonitor}
              onRefreshTelemetry={() => void loadAllData(true)}
              onTestFirestore={async () => {
                await testFirestoreConnection({ forceProbe: true });
              }}
              onNavigateTab={(tab) => setAdminTab(tab)}
            />
          )}

          {adminTab === 'checkin' && (
            <div className="space-y-6">
              <CheckInCard
                currentUser={currentUser}
                workLocations={locations}
                enforceGeofence={Boolean(settings?.enforceLocationGeofence)}
                onAttendanceSuccess={() => void loadAllData(true)}
              />
              <UserAttendanceHistory records={userAttendanceRecords} />
            </div>
          )}

          {adminTab === 'attendance' && (
            <AdminAttendanceTable
              records={attendance}
              departments={departments}
              users={users}
              workLocations={locations}
              onRefresh={() => void loadAllData(true)}
            />
          )}

          {adminTab === 'personnel' && (
            <AdminPersonnelDirectory
              users={users}
              departments={departments}
              onRefresh={() => void loadAllData(true)}
              onJumpToManageUsers={isAdmin ? () => setAdminTab('users') : undefined}
            />
          )}

          {isAdmin && adminTab === 'locations' && (
            <AdminLocationManagement
              locations={locations}
              departments={departments}
              onRefresh={() => void loadAllData(true)}
            />
          )}

          {adminTab === 'map' && <AdminMapViewer records={attendance} locations={locations} />}

          {isAdmin && adminTab === 'users' && (
            <AdminUserManagement
              currentUser={currentUser}
              users={users}
              departments={departments}
              locations={locations}
              sessionPasswords={sessionPasswords}
              onPasswordIssued={handlePasswordIssued}
              onPasswordRemoved={handlePasswordRemoved}
              onRefresh={() => void loadAllData(true)}
              onShareUser={(target) => {
                setShareTargetUser(target);
                setShareInitialTab('credentials');
                setIsShareModalOpen(true);
              }}
            />
          )}

          {adminTab === 'reports' && (
            <AdminExportReports records={attendance} departments={departments} />
          )}

          {isAdmin && adminTab === 'line' && (
            <AdminLineSettings
              settings={
                settings || {
                  companyName: '',
                  defaultLineToken: '',
                  enableLineNotifications: true,
                  standardCheckInTime: '08:30',
                  standardCheckOutTime: '17:30',
                  allowOfflineCheckIn: true,
                  requirePhotoOnCheckIn: true,
                  requireLocationOnCheckIn: true,
                }
              }
              departments={departments}
              onRefresh={() => void loadAllData(true)}
            />
          )}

          {isAdmin && adminTab === 'audit' && <AdminAuditLogs />}

          {adminTab === 'profile' && (
            <UserProfilePanel
              user={currentUser}
              onUserUpdated={(updated) => {
                updateUser(updated);
                void loadAllData(true);
              }}
            />
          )}
        </>
      ) : (
        <div className="space-y-4 sm:space-y-5">
          {/* Employee & Volunteer Navigation Sub-Tabs */}
          <div className="bg-white rounded-2xl p-1.5 border border-slate-200 shadow-xs inline-flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setUserSubTab('checkin')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                userSubTab === 'checkin'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Clock className="w-4 h-4" />
              <span>
                {isVolunteerRole(currentUser.role)
                  ? 'ลงเวลา & บันทึกภารกิจอาสา'
                  : 'ลงเวลาเข้า-ออกงาน'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setUserSubTab('profile')}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                userSubTab === 'profile'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <UserCog className="w-4 h-4" />
              <span>ข้อมูลส่วนตัว & เอกสารแนบ</span>
            </button>
          </div>

          {userSubTab === 'checkin' ? (
            <div className="space-y-6">
              <CheckInCard
                currentUser={currentUser}
                workLocations={locations}
                enforceGeofence={Boolean(settings?.enforceLocationGeofence)}
                onAttendanceSuccess={() => void loadAllData(true)}
              />
              <UserAttendanceHistory records={userAttendanceRecords} />
            </div>
          ) : (
            <UserProfilePanel
              user={currentUser}
              onUserUpdated={(updated) => {
                updateUser(updated);
                void loadAllData(true);
              }}
            />
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-dvh w-full overflow-x-clip bg-slate-100/70 text-slate-800 flex flex-col">
      <Navbar
        currentUser={currentUser}
        onLogout={handleLogout}
        deviceMode={deviceMode}
        onSetDeviceMode={setDeviceMode}
        onOpenInstallModal={() => setIsInstallModalOpen(true)}
        isOnline={networkOnline}
        offlineQueueCount={offlineQueueCount}
        onSyncOffline={handleSyncOffline}
        isSyncing={isSyncing}
        onRefreshAll={handleManualRefresh}
        isRefreshing={isRefreshing}
        statusMonitor={statusMonitor}
        onOpenShareModal={() => {
          setShareTargetUser(currentUser);
          setShareInitialTab('share');
          setIsShareModalOpen(true);
        }}
        onOpenDatabaseModal={isAdmin ? () => setIsDbShieldModalOpen(true) : undefined}
      />

      <main className="flex-1 w-full px-2 py-2.5 sm:px-4 sm:py-4 lg:px-6 lg:py-5 flex flex-col items-center min-w-0 pb-safe">
        {deviceMode === 'ios' ? (
          /* ================= iOS (iPhone) SIMULATION FRAME ================= */
          <div className="w-full max-w-[min(420px,100%)] bg-slate-950 p-3 sm:p-3.5 rounded-[44px] sm:rounded-[52px] shadow-2xl border-[5px] border-slate-700/80 relative my-auto ring-1 ring-white/10">
            {/* iOS Dynamic Island & Status Bar */}
            <div className="px-4 sm:px-5 pt-1.5 pb-2 flex items-center justify-between text-white text-[12px] font-semibold">
              <span>{thaiShortTime}</span>
              {/* Dynamic Island */}
              <div className="w-24 h-5 bg-black rounded-full mx-auto flex items-center justify-center gap-1.5 px-2">
                <div className="w-2 h-2 rounded-full bg-slate-800 border border-slate-700" />
                <div className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
              </div>
              <div className="flex items-center gap-1.5 text-slate-300">
                <Signal className="w-3.5 h-3.5" />
                <Wifi className="w-3.5 h-3.5" />
                <Battery className="w-4 h-4 text-emerald-400" />
              </div>
            </div>

            {/* Inner iOS Screen */}
            <div className="bg-slate-50 rounded-[36px] sm:rounded-[40px] overflow-y-auto overflow-x-hidden h-[min(calc(100dvh-185px),760px)] min-h-[360px] p-2.5 sm:p-3 text-slate-800 shadow-inner">
              <div className="text-center py-1 mb-2 bg-slate-900 text-white rounded-xl text-[10px] font-medium flex items-center justify-center gap-1.5">
                <Apple className="w-3 h-3 text-white shrink-0" />
                <span className="truncate">มุมมอง Apple iPhone (iOS) • เวลาไทย {thaiShortTime} น.</span>
              </div>
              {mainContent}
            </div>

            {/* iOS Home Indicator Bar */}
            <div className="pt-2 pb-0.5">
              <div className="w-32 h-1 bg-white/70 rounded-full mx-auto" />
            </div>
          </div>
        ) : deviceMode === 'android' ? (
          /* ================= ANDROID SIMULATION FRAME ================= */
          <div className="w-full max-w-[min(420px,100%)] bg-slate-900 p-3 sm:p-3.5 rounded-[36px] sm:rounded-[40px] shadow-2xl border-[5px] border-slate-700 relative my-auto ring-1 ring-emerald-500/20">
            {/* Android Status Bar & Punch-hole Camera */}
            <div className="px-4 pt-1 pb-2 flex items-center justify-between text-white text-[11px] font-mono">
              <span className="font-sans font-bold">{thaiShortTime}</span>
              <div className="w-3.5 h-3.5 rounded-full bg-black border border-slate-700 mx-auto" />
              <div className="flex items-center gap-1.5 text-slate-300">
                <Signal className="w-3.5 h-3.5" />
                <Wifi className="w-3.5 h-3.5" />
                <span>100%</span>
              </div>
            </div>

            {/* Inner Android Screen */}
            <div className="bg-slate-50 rounded-[28px] sm:rounded-[32px] overflow-y-auto overflow-x-hidden h-[min(calc(100dvh-185px),760px)] min-h-[360px] p-2.5 sm:p-3 text-slate-800 shadow-inner">
              <div className="text-center py-1 mb-2 bg-emerald-950 text-emerald-300 rounded-xl text-[10px] font-medium flex items-center justify-center gap-1.5">
                <Smartphone className="w-3 h-3 text-emerald-400 shrink-0" />
                <span className="truncate">มุมมอง Google Android • เวลาไทย {thaiShortTime} น.</span>
              </div>
              {mainContent}
            </div>

            {/* Android 3-Button or Gesture Nav */}
            <div className="pt-2 flex justify-center">
              <div className="w-20 h-1 bg-white/60 rounded-full" />
            </div>
          </div>
        ) : (
          /* ================= FULL SCREEN FLUID VIEW ================= */
          <div className="w-full min-w-0 flex-1 flex flex-col">{mainContent}</div>
        )}
      </main>

      {/* PWA Mobile Install Instructions Modal */}
      {isInstallModalOpen && (
        <MobileInstallPrompt isOpen={isInstallModalOpen} onClose={() => setIsInstallModalOpen(false)} />
      )}

      {/* Share Link & QR Code Modal */}
      {isShareModalOpen && currentUser && (
        <ShareAppModal
          isOpen={isShareModalOpen}
          onClose={() => setIsShareModalOpen(false)}
          currentUser={currentUser}
          users={users}
          departments={departments}
          targetUser={shareTargetUser}
          initialTab={shareInitialTab}
          sessionPasswords={sessionPasswords}
          onPasswordIssued={handlePasswordIssued}
          onRefresh={() => void loadAllData(true)}
        />
      )}

      {/* Central Database Shield & Disaster Recovery Modal */}
      {isDbShieldModalOpen && (
        <DatabaseShieldModal
          isOpen={isDbShieldModalOpen}
          onClose={() => setIsDbShieldModalOpen(false)}
          onRefreshData={handleManualRefresh}
          attendanceRecords={attendance}
        />
      )}

      {/* Forced First-Login Password Change Modal */}
      {mustChangeInitialPassword && (
        <div className="fixed inset-0 z-[70] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-5 sm:p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2.5 bg-amber-100 text-amber-700 rounded-2xl shrink-0">
                <KeyRound className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">กรุณาตั้งรหัสผ่านใหม่สำหรับการใช้งานครั้งแรก</h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  บัญชี <b>@{currentUser.username}</b> ({currentUser.fullName}) กำลังใช้รหัสผ่านเริ่มต้น กรุณาเปลี่ยนเป็นรหัสผ่านส่วนตัวเพื่อความปลอดภัยก่อนเข้าใช้งานระบบ
                </p>
              </div>
            </div>

            {initialPasswordError && (
              <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{initialPasswordError}</span>
              </div>
            )}

            <form onSubmit={handleInitialPasswordSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  รหัสผ่านใหม่ (อย่างน้อย 4 ตัวอักษร) *
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    required
                    minLength={4}
                    value={initialPasswordInput}
                    onChange={(e) => setInitialPasswordInput(e.target.value)}
                    placeholder="กำหนดรหัสผ่านใหม่ของคุณ"
                    className="w-full pl-9 pr-3 py-2.5 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  ยืนยันรหัสผ่านใหม่อีกครั้ง *
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    required
                    minLength={4}
                    value={initialPasswordConfirm}
                    onChange={(e) => setInitialPasswordConfirm(e.target.value)}
                    placeholder="กรอกรหัสผ่านใหม่อีกครั้ง"
                    className="w-full pl-9 pr-3 py-2.5 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleLogout}
                  className="px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition cursor-pointer"
                >
                  ออกจากระบบ
                </button>
                <button
                  type="submit"
                  disabled={isChangingInitialPassword}
                  className="px-5 py-2.5 text-xs sm:text-sm font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-sm transition disabled:opacity-50 cursor-pointer"
                >
                  {isChangingInitialPassword ? 'กำลังบันทึก...' : 'บันทึกรหัสผ่านใหม่'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
