import { auth } from './firebase.ts';
import type {
  Organization,
  StoreRegistrationRequest,
  UserProfile,
} from '../types/rackstock.ts';

export type BusinessRuleCode =
  | 'DUPLICATE_TX'
  | 'INSUFFICIENT_STOCK'
  | 'SAME_RACK'
  | 'INVALID_INPUT'
  | 'DUPLICATE_RACK'
  | 'DUPLICATE_PART';

export class BusinessRuleError extends Error {
  code: BusinessRuleCode;

  constructor(code: BusinessRuleCode, message: string) {
    super(message);
    this.code = code;
  }
}

export class D1ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function isD1NotBoundError(error: unknown): boolean {
  if (error instanceof D1ApiError && error.code === 'D1_NOT_BOUND') return true;
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code?: unknown }).code ?? '') === 'D1_NOT_BOUND';
  }
  return false;
}

export interface D1SyncResponse {
  ok: boolean;
  unchanged: boolean;
  suspended: boolean;
  orgRev: number;
  platformRev: number;
  profile: UserProfile;
  organization: Organization | null;
  myRegistration: StoreRegistrationRequest | null;
  scopesIncluded: string[];
  fullScopes: string[];
  deltaScopes: string[];
  collections: Record<string, Array<Record<string, unknown>>>;
  deletedIds: Record<string, string[]>;
}

const BUSINESS_RULE_CODES = new Set<string>([
  'DUPLICATE_TX',
  'INSUFFICIENT_STOCK',
  'SAME_RACK',
  'INVALID_INPUT',
  'DUPLICATE_RACK',
  'DUPLICATE_PART',
]);

async function getBearerToken(forceRefresh = false): Promise<string> {
  await auth.authStateReady().catch(() => {});
  const user = auth.currentUser;
  if (!user) {
    throw new BusinessRuleError(
      'INVALID_INPUT',
      'Your sign-in session is not active. Please sign in again.'
    );
  }
  return await user.getIdToken(forceRefresh);
}

async function parseJsonSafe(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function throwApiError(status: number, body: Record<string, unknown>, fallback: string): never {
  const code = String(body.code ?? 'API_ERROR');
  const message = String(body.message ?? fallback);
  if (BUSINESS_RULE_CODES.has(code)) {
    throw new BusinessRuleError(code as BusinessRuleCode, message);
  }
  throw new D1ApiError(status, code, message);
}

async function authedFetch<T>(
  url: string,
  init: RequestInit & { parseData?: boolean }
): Promise<T> {
  const execute = async (forceRefresh: boolean): Promise<Response> => {
    const token = await getBearerToken(forceRefresh);
    return fetch(url, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        Authorization: `Bearer ${token}`,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
    });
  };

  let response: Response;
  try {
    response = await execute(false);
    if (response.status === 401) {
      response = await execute(true);
    }
  } catch (networkErr) {
    const msg = networkErr instanceof Error ? networkErr.message : String(networkErr ?? '');
    throw new Error(`Network unavailable: ${msg}`);
  }

  const body = await parseJsonSafe(response);
  if (!response.ok || body.ok === false) {
    throwApiError(response.status, body, `Request failed with HTTP ${response.status}.`);
  }

  if (init.parseData) {
    return body.data as T;
  }
  return body as unknown as T;
}

export async function d1Health(): Promise<{ ok: boolean; backend?: string; code?: string; message?: string }> {
  const response = await fetch('/api/health', {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  const body = await parseJsonSafe(response);
  if (!response.ok || body.ok === false) {
    return {
      ok: false,
      code: String(body.code ?? 'D1_NOT_BOUND'),
      message: String(body.message ?? 'D1 backend unavailable.'),
    };
  }
  return { ok: true, backend: String(body.backend ?? 'd1') };
}

export async function d1AuthPost<T>(path: string, payload: Record<string, unknown>): Promise<T> {
  return authedFetch<T>(path, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function d1Sync(params: {
  sinceRev: number;
  platformRev: number;
  scopes: string[];
  knownScopes: string[];
}): Promise<D1SyncResponse> {
  const qs = new URLSearchParams({
    sinceRev: String(Math.max(0, Math.floor(params.sinceRev))),
    platformRev: String(Math.max(0, Math.floor(params.platformRev))),
    scopes: params.scopes.join(','),
    knownScopes: params.knownScopes.join(','),
  });
  return authedFetch<D1SyncResponse>(`/api/sync?${qs.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
}

export async function d1Rpc<T = Record<string, unknown>>(
  action: string,
  payload: Record<string, unknown> = {}
): Promise<T> {
  return authedFetch<T>('/api/rpc', {
    method: 'POST',
    body: JSON.stringify({ action, payload }),
    parseData: true,
  });
}
