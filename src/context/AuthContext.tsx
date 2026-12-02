import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { User, AuthResponse } from '../types';
import {
  api,
  getAuthToken,
  getRememberMePreference,
  setOnSessionExpired,
  normalizeIdentifier,
  normalizePassword,
  isOnline,
} from '../services/api';

interface AuthContextValue {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  isInitializing: boolean;
  sessionError: string | null;
  login: (username: string, password: string, rememberMe?: boolean) => Promise<AuthResponse>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<boolean>;
  updateUser: (user: User | null) => void;
  clearSessionError: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const DEFAULT_SESSION_TIMEOUT_MS = 480 * 60 * 1000; // 8 hours (480 minutes)
const PROACTIVE_REFRESH_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(() => getAuthToken());
  const [isInitializing, setIsInitializing] = useState<boolean>(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionTimeoutMs, setSessionTimeoutMs] = useState<number>(DEFAULT_SESSION_TIMEOUT_MS);

  const lastActivityRef = useRef<number>(Date.now());
  const userRef = useRef<User | null>(null);
  userRef.current = user;

  const expireSession = useCallback((message: string = 'เซสชั่นหมดอายุ กรุณาเข้าสู่ระบบใหม่') => {
    api.logout().catch(() => {});
    setUser(null);
    setToken(null);
    setSessionError(message);
  }, []);

  // Register global 401 session expiration callback from api.ts
  useEffect(() => {
    setOnSessionExpired((msg?: string) => {
      setUser(null);
      setToken(null);
      setSessionError(msg || 'เซสชั่นหมดอายุ กรุณาเข้าสู่ระบบใหม่');
    });
    return () => setOnSessionExpired(null);
  }, []);

  // Restore or verify active session on app startup (via memory token or HttpOnly refresh cookie)
  useEffect(() => {
    let active = true;
    const initAuth = async () => {
      try {
        const existingToken = getAuthToken();
        if (existingToken) {
          const result = await api.verifyToken();
          if (!active) return;

          if (result.valid && result.user) {
            setUser(result.user);
            setToken(getAuthToken());
            if (result.sessionTimeoutMs && result.sessionTimeoutMs > 0) {
              setSessionTimeoutMs(result.sessionTimeoutMs);
            }
            lastActivityRef.current = Date.now();
            return;
          }
          setUser(null);
          setToken(null);
          if (result.expired) {
            setSessionError('เซสชั่นหมดอายุ กรุณาเข้าสู่ระบบใหม่');
          }
          return;
        }

        // Silent session restore using HttpOnly refresh cookie when Remember Me is enabled
        if (getRememberMePreference() && isOnline()) {
          const refreshed = await api.refreshAuthToken();
          if (!active) return;
          if (refreshed?.token && refreshed?.user) {
            setUser(refreshed.user);
            setToken(refreshed.token);
            if (refreshed.sessionTimeoutMs && refreshed.sessionTimeoutMs > 0) {
              setSessionTimeoutMs(refreshed.sessionTimeoutMs);
            }
            lastActivityRef.current = Date.now();
          }
        }
      } catch {
        if (!active) return;
        setUser(null);
        setToken(null);
      } finally {
        if (active) {
          setIsInitializing(false);
        }
      }
    };

    initAuth();
    return () => {
      active = false;
    };
  }, []);

  // Session Timeout (inactivity monitor) + Proactive Refresh Token rotation
  useEffect(() => {
    if (!user) return;

    const markActivity = () => {
      lastActivityRef.current = Date.now();
    };

    const events: (keyof WindowEventMap)[] = ['mousedown', 'keydown', 'touchstart', 'scroll'];
    events.forEach((evt) => window.addEventListener(evt, markActivity, { passive: true }));

    const timeoutCheckTimer = setInterval(() => {
      if (!userRef.current) return;
      const idleDuration = Date.now() - lastActivityRef.current;
      if (idleDuration >= sessionTimeoutMs) {
        expireSession('เซสชั่นหมดอายุ กรุณาเข้าสู่ระบบใหม่');
      }
    }, 30 * 1000);

    const refreshTimer = setInterval(async () => {
      if (!userRef.current || !isOnline()) return;
      const idleDuration = Date.now() - lastActivityRef.current;
      if (idleDuration >= sessionTimeoutMs) return;

      const refreshed = await api.refreshAuthToken();
      if (refreshed?.token && refreshed?.user) {
        setToken(refreshed.token);
        setUser(refreshed.user);
      }
    }, PROACTIVE_REFRESH_INTERVAL_MS);

    const handleVisibilityCheck = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && userRef.current) {
        const idleDuration = Date.now() - lastActivityRef.current;
        if (idleDuration >= sessionTimeoutMs) {
          expireSession('เซสชั่นหมดอายุ กรุณาเข้าสู่ระบบใหม่');
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityCheck);

    return () => {
      events.forEach((evt) => window.removeEventListener(evt, markActivity));
      clearInterval(timeoutCheckTimer);
      clearInterval(refreshTimer);
      document.removeEventListener('visibilitychange', handleVisibilityCheck);
    };
  }, [user, sessionTimeoutMs, expireSession]);

  const login = useCallback(async (username: string, password: string, rememberMe: boolean = true): Promise<AuthResponse> => {
    const cleanUsername = normalizeIdentifier(username);
    const cleanPassword = normalizePassword(password);

    setSessionError(null);
    const res = await api.login(cleanUsername, cleanPassword, rememberMe);
    setUser(res.user);
    setToken(res.token);
    if (res.sessionTimeoutMs && res.sessionTimeoutMs > 0) {
      setSessionTimeoutMs(res.sessionTimeoutMs);
    }
    lastActivityRef.current = Date.now();
    return res;
  }, []);

  const logout = useCallback(async () => {
    await api.logout();
    setUser(null);
    setToken(null);
    setSessionError(null);
  }, []);

  const refreshSession = useCallback(async (): Promise<boolean> => {
    const refreshed = await api.refreshAuthToken();
    if (refreshed?.token && refreshed?.user) {
      setToken(refreshed.token);
      setUser(refreshed.user);
      lastActivityRef.current = Date.now();
      return true;
    }
    expireSession('เซสชั่นหมดอายุ กรุณาเข้าสู่ระบบใหม่');
    return false;
  }, [expireSession]);

  const updateUser = useCallback((nextUser: User | null) => {
    setUser(nextUser);
    api.setCurrentUser(nextUser);
    if (!nextUser) {
      setToken(null);
    }
  }, []);

  const clearSessionError = useCallback(() => {
    setSessionError(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isAuthenticated: Boolean(user && token),
        isInitializing,
        sessionError,
        login,
        logout,
        refreshSession,
        updateUser,
        clearSessionError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
