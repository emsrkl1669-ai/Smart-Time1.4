import type { User, AuthResponse, Role, AdminDirectoryAccount } from '../types';

export interface DecodedJwtPayload {
  sub?: string;
  username?: string;
  role?: Role | string;
  type?: 'access' | 'refresh';
  exp?: number;
  iat?: number;
}

export function parseJwtPayload(token: string): DecodedJwtPayload | null;
export function isTokenExpired(token: string, skewSeconds?: number): boolean;
export function buildOfflineUserFromToken(token: string): User | null;

export const authService: {
  getCurrentUser(): User | null;
  setCurrentUser(user: User | null): void;
  getAuthStatus(): Promise<{ initialized: boolean; userCount: number; deptCount: number }>;
  getAdminAccounts(): Promise<AdminDirectoryAccount[]>;
  verifyToken(): Promise<{ valid: boolean; user: User | null; expired?: boolean; sessionTimeoutMs?: number }>;
  refreshAuthToken(): Promise<AuthResponse | null>;
  login(username: string, password: string, rememberMe?: boolean): Promise<AuthResponse>;
  logout(): Promise<void>;
  changeInitialPassword(newPassword: string): Promise<User>;
};
