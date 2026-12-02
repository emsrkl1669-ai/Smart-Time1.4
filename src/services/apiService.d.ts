import type { AuthResponse } from '../types';

export const API_URL: string;
export function apiUrl(path: string): string;
export function isOnline(): boolean;
export function setOnSessionExpired(handler: ((message?: string) => void) | null): void;
export function triggerSessionExpired(msg?: string): void;
export function getRememberMePreference(): boolean;
export function getAuthToken(): string | null;
export function getRefreshToken(): string | null;
export function setAuthTokens(token: string | null, refreshToken?: string | null, rememberMe?: boolean): void;
export function clearAuthTokens(): void;
export function getRememberedUsername(): string;
export function setRememberedUsername(username: string | null): void;

export class BackendValidationError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string);
}

export function refreshAccessTokenSingleFlight(): Promise<AuthResponse | null>;
export function freshFetch(url: string, init?: RequestInit, timeoutMs?: number): Promise<Response>;
export function callBackendJson<T = any>(
  url: string,
  init?: RequestInit,
  defaultErrorMsg?: string,
  options?: { retries?: number; retryDelayMs?: number; timeoutMs?: number }
): Promise<T>;
export function executeWithFailover<T = any>(
  cacheKey: string,
  apiFn: (() => Promise<T>) | null,
  firestoreFn: (() => Promise<T | null>) | null,
  options?: { forceRefresh?: boolean; preferFirestore?: boolean; ttlMs?: number }
): Promise<T | null>;

export const apiService: Record<string, any>;
