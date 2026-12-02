import type { FirebaseApp } from 'firebase/app';
import type { Firestore } from 'firebase/firestore';

export interface TelemetrySnapshot {
  reads: number;
  writes: number;
  errors: number;
  cacheHits: number;
  apiFallbacks: number;
  retries: number;
  mode: 'firestore' | 'cache' | 'api_fallback' | 'offline';
  connected: boolean;
  lastError: string | null;
  lastErrorCode: string | null;
  lastUpdatedAt: string;
}

export interface StatusMonitorSnapshot {
  state: 'connecting' | 'reading' | 'cache' | 'api_fallback' | 'retrying' | 'connected' | 'offline' | 'error';
  label: string;
  source: 'firestore' | 'cache' | 'api_fallback' | 'offline';
  detail: string;
  retryAttempt: number;
  maxRetries: number;
  updatedAt: string;
}

export const firebaseConfig: Record<string, any>;
export const app: FirebaseApp;
export const db: Firestore;
export const OperationType: {
  readonly CREATE: 'create';
  readonly UPDATE: 'update';
  readonly DELETE: 'delete';
  readonly LIST: 'list';
  readonly GET: 'get';
  readonly WRITE: 'write';
};
export const STATUS_LABELS: Record<string, string>;

export function subscribeTelemetry(listener: (snap: TelemetrySnapshot) => void): () => void;
export function getTelemetrySnapshot(): TelemetrySnapshot;
export function subscribeStatusMonitor(listener: (snap: StatusMonitorSnapshot) => void): () => void;
export function getStatusSnapshot(): StatusMonitorSnapshot;
export function setStatusMonitor(nextState: string, detail?: string, retryAttempt?: number): void;
export function recordFirestoreRead(count?: number): void;
export function recordFirestoreWrite(count?: number): void;
export function recordCacheHit(): void;
export function recordApiFallbackUse(): void;
export function recordRetryAttempt(): void;
export function recordFirestoreError(err: unknown, path?: string | null): void;
export function resetTelemetryCounters(): void;
export function classifyFirebaseErrorCode(err: unknown): string;
export function translateFirebaseError(err: unknown): string;
export function isQuotaExceededError(err: unknown): boolean;
export function isRetryableFirestoreError(err: unknown): boolean;
export function markClientQuotaLimited(): void;
export function markFirestoreUnavailable(reason?: string): void;
export function clearFirestoreCooldown(): void;
export function isFirestoreQuotaLimited(): boolean;
export function isFirestoreFailoverActive(): boolean;
export function handleFirestoreError(error: unknown, operationType: string, path?: string | null): never;
export function testFirestoreConnection(opts?: { forceProbe?: boolean }): Promise<{
  success: boolean;
  code?: string;
  error?: string;
}>;
