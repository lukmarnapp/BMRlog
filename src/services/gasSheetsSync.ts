import {
  AppConfig,
  AuthSessionUser,
  AuthStatusInfo,
  Classroom,
  DeletedLogTombstone,
  Period,
  Student,
  Teacher,
  TeacherRole,
  TeachingLog,
} from '../types';
import { deduplicateStudents, deduplicateTeachers, deriveDefaultTeacherUsername, resolveTeacherRole } from '../data/initialData';

export interface GasAllDataResponse {
  success: boolean;
  spreadsheetId?: string;
  spreadsheetUrl?: string;
  config?: Partial<AppConfig>;
  periods?: Period[];
  subjects?: string[];
  classrooms?: Classroom[];
  teachers?: Teacher[];
  students?: Student[];
  logs?: TeachingLog[];
  tombstones?: DeletedLogTombstone[];
  logsClearedAt?: string;
  schoolName?: string;
  message?: string;
  error?: string;
}

export interface GasPingResponse {
  success: boolean;
  spreadsheetId?: string;
  spreadsheetUrl?: string;
  schoolName?: string;
  logsCount?: number;
  studentsCount?: number;
  teachersCount?: number;
  serverTime?: string;
  error?: string;
}

export interface GasLogsResponse {
  success: boolean;
  logs: TeachingLog[];
  tombstones: DeletedLogTombstone[];
  logsClearedAt?: string;
  spreadsheetUrl?: string;
  spreadsheetId?: string;
  dataVersion?: string;
  error?: string;
}

const MAX_GAS_PHOTO_CHARS = 120000;
const MAX_GAS_SIG_CHARS = 40000;

/**
 * Validates that a URL is a valid Google Apps Script Web App endpoint.
 */
export function isValidGasWebAppUrl(rawUrl?: string | null): boolean {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (
      parsed.hostname !== 'script.google.com' &&
      parsed.hostname !== 'script.googleusercontent.com'
    ) {
      return false;
    }
    return parsed.pathname.startsWith('/macros/');
  } catch {
    return false;
  }
}

export function normalizeGasWebAppUrl(rawUrl?: string | null): string {
  if (!rawUrl) return '';
  return rawUrl.trim();
}

function fitDataUrlForGas(dataUrl: string | undefined, maxChars: number): string {
  if (!dataUrl) return '';
  if (dataUrl.length <= maxChars) return dataUrl;
  return dataUrl.startsWith('data:image/') ? '' : dataUrl.slice(0, maxChars);
}

function prepareLogForGas(log: TeachingLog): TeachingLog {
  const { isDeleted: _d, deletedAt: _da, sheetDeletePending: _sp, ...clean } = log;
  return {
    ...clean,
    photoUrl: fitDataUrlForGas(clean.photoUrl, MAX_GAS_PHOTO_CHARS),
    signatureUrl: fitDataUrlForGas(clean.signatureUrl, MAX_GAS_SIG_CHARS),
    updatedAt: clean.updatedAt || clean.createdAt || new Date().toISOString(),
  };
}

async function parseGasJsonResponse<T>(res: Response): Promise<T> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 180) || 'Google Apps Script ตอบกลับผิดพลาด'}`);
  }
  const trimmed = text.trim();
  if (contentType.includes('text/html') || trimmed.startsWith('<')) {
    throw new Error(
      'Google Apps Script ส่งกลับหน้า HTML แทน JSON โปรดตรวจสอบว่าได้วาง code.gs เวอร์ชันล่าสุดและ Deploy เป็น Web app (สิทธิ์เข้าถึง: Anyone / ทุกคน) แล้ว'
    );
  }
  let parsed: any;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('ไม่สามารถอ่านข้อมูล JSON จาก Google Apps Script ได้');
  }
  if (parsed && parsed.success === false && (parsed.error || parsed.message)) {
    throw new Error(String(parsed.error || parsed.message));
  }
  return parsed as T;
}

async function callGasViaProxy<T>(
  gasUrl: string,
  method: 'GET' | 'POST',
  action: string,
  payload?: Record<string, unknown>,
  timeoutMs = 25000
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch('/api/gas-proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gasUrl,
        method,
        action,
        payload: payload || {},
      }),
      signal: controller.signal,
    });
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const rawText = await res.text();
    const trimmed = rawText.trim();
    if (res.status === 404 || res.status === 405 || contentType.includes('text/html') || trimmed.startsWith('<')) {
      throw new Error('HTTP 404: Static host without /api/gas-proxy');
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${trimmed.slice(0, 180) || 'GAS Proxy Error'}`);
    }
    let parsed: any;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('ไม่สามารถอ่านข้อมูล JSON จาก Google Apps Script ได้');
    }
    if (parsed && parsed.success === false && (parsed.error || parsed.message)) {
      throw new Error(String(parsed.error || parsed.message));
    }
    return parsed as T;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Core transport for Google Apps Script Web App.
 * Sends POST with text/plain to bypass browser CORS preflight, and falls back to /api/gas-proxy if needed.
 */
async function requestGas<T>(
  rawGasUrl: string,
  method: 'GET' | 'POST',
  action: string,
  payload?: Record<string, unknown>,
  timeoutMs = 25000
): Promise<T> {
  const gasUrl = normalizeGasWebAppUrl(rawGasUrl);
  if (!isValidGasWebAppUrl(gasUrl)) {
    throw new Error('URL ของ Google Apps Script ไม่ถูกต้อง (ต้องขึ้นต้นด้วย https://script.google.com/macros/...)');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (method === 'GET') {
      const sep = gasUrl.includes('?') ? '&' : '?';
      const target = `${gasUrl}${sep}action=${encodeURIComponent(action)}&_t=${Date.now()}`;
      const res = await fetch(target, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
      });
      return await parseGasJsonResponse<T>(res);
    }

    const res = await fetch(gasUrl, {
      method: 'POST',
      headers: {
        // Simple content-type prevents browser OPTIONS preflight which GAS does not handle
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({
        action,
        ...(payload || {}),
      }),
      redirect: 'follow',
      signal: controller.signal,
    });
    return await parseGasJsonResponse<T>(res);
  } catch (directErr: any) {
    // Fallback via Express server proxy if running on local/Cloud Run server and browser hit CORS/network issue
    const isAbort = directErr?.name === 'AbortError';
    if (!isAbort && typeof window !== 'undefined' && !window.location.hostname.endsWith('github.io')) {
      try {
        return await callGasViaProxy<T>(gasUrl, method, action, payload, timeoutMs);
      } catch (proxyErr: any) {
        if (proxyErr?.message && !proxyErr.message.includes('HTTP 404')) {
          throw proxyErr;
        }
      }
    }
    if (isAbort) {
      throw new Error('การเชื่อมต่อ Google Apps Script ใช้เวลานานเกินไป โปรดลองใหม่อีกครั้ง');
    }
    throw directErr;
  } finally {
    clearTimeout(timer);
  }
}

export async function testGasConnection(gasUrl: string): Promise<GasPingResponse> {
  return requestGas<GasPingResponse>(gasUrl, 'GET', 'ping', undefined, 15000);
}

export async function fetchAllFromGas(gasUrl: string): Promise<GasAllDataResponse> {
  const data = await requestGas<GasAllDataResponse>(gasUrl, 'GET', 'getAllData', undefined, 30000);
  return {
    ...data,
    teachers: Array.isArray(data.teachers) ? deduplicateTeachers(data.teachers) : undefined,
    students: Array.isArray(data.students) ? deduplicateStudents(data.students) : undefined,
    logs: Array.isArray(data.logs) ? data.logs : [],
    tombstones: Array.isArray(data.tombstones) ? data.tombstones : [],
  };
}

export async function fetchLogsFromGas(gasUrl: string): Promise<GasLogsResponse> {
  const data = await requestGas<GasLogsResponse>(gasUrl, 'GET', 'getLogs', undefined, 25000);
  return {
    ...data,
    logs: Array.isArray(data.logs) ? data.logs : [],
    tombstones: Array.isArray(data.tombstones) ? data.tombstones : [],
  };
}

export async function saveTeachingLogToGas(
  gasUrl: string,
  log: TeachingLog,
  options?: { previousClassroomName?: string }
): Promise<{ success: boolean; id: string; updatedAt: string; spreadsheetUrl?: string }> {
  const prepared = prepareLogForGas(log);
  return requestGas(
    gasUrl,
    'POST',
    'saveLog',
    {
      log: prepared,
      previousClassroomName: options?.previousClassroomName || '',
    },
    30000
  );
}

export async function deleteTeachingLogInGas(
  gasUrl: string,
  logId: string,
  classroomName?: string
): Promise<{ success: boolean; deletedAt?: string }> {
  return requestGas(
    gasUrl,
    'POST',
    'deleteLog',
    {
      logId,
      classroomName: classroomName || '',
    },
    20000
  );
}

export async function clearLogsInGas(
  gasUrl: string,
  clearedAtIso?: string
): Promise<{ success: boolean; logsClearedAt?: string }> {
  return requestGas(
    gasUrl,
    'POST',
    'clearLogs',
    {
      clearedAt: clearedAtIso || new Date().toISOString(),
    },
    25000
  );
}

export async function saveStudentsToGas(
  gasUrl: string,
  students: Student[]
): Promise<{ success: boolean; count?: number }> {
  const clean = deduplicateStudents(students).map((s) => ({
    id: s.id,
    code: s.code || '',
    name: s.name || '',
    classroomId: s.classroomId || '',
  }));
  return requestGas(gasUrl, 'POST', 'saveStudents', { students: clean }, 30000);
}

export async function saveTeachersToGas(
  gasUrl: string,
  teachers: Teacher[]
): Promise<{ success: boolean; count?: number }> {
  const clean = deduplicateTeachers(teachers).map((t) => ({
    id: t.id,
    name: t.name,
    email: t.email || '',
    homeroomClassroomId: t.homeroomClassroomId || '',
    homeroomClassName: t.homeroomClassName || '',
    roleTitle: t.roleTitle || '',
    signatureUrl: fitDataUrlForGas(t.signatureUrl, MAX_GAS_SIG_CHARS),
    username: deriveDefaultTeacherUsername(t),
    role: resolveTeacherRole(t),
    passwordUpdatedAt: t.passwordUpdatedAt || '',
  }));
  return requestGas(gasUrl, 'POST', 'saveTeachers', { teachers: clean }, 30000);
}

export async function saveConfigToGas(
  gasUrl: string,
  partialConfig: Partial<AppConfig>
): Promise<{ success: boolean; config?: Partial<AppConfig> }> {
  return requestGas(gasUrl, 'POST', 'saveConfig', { config: partialConfig }, 25000);
}

export async function syncAllToGas(
  gasUrl: string,
  payload: {
    config: AppConfig;
    subjects: string[];
    periods: Period[];
    classrooms: Classroom[];
    teachers: Teacher[];
    students: Student[];
    logs: TeachingLog[];
    tombstones?: DeletedLogTombstone[];
    logsClearedAt?: string;
  }
): Promise<{
  success: boolean;
  spreadsheetId?: string;
  spreadsheetUrl?: string;
  logsCount?: number;
  studentsCount?: number;
  teachersCount?: number;
}> {
  const cleanStudents = deduplicateStudents(payload.students).map((s) => ({
    id: s.id,
    code: s.code || '',
    name: s.name || '',
    classroomId: s.classroomId || '',
  }));
  const cleanTeachers = deduplicateTeachers(payload.teachers).map((t) => ({
    id: t.id,
    name: t.name,
    email: t.email || '',
    homeroomClassroomId: t.homeroomClassroomId || '',
    homeroomClassName: t.homeroomClassName || '',
    roleTitle: t.roleTitle || '',
    signatureUrl: fitDataUrlForGas(t.signatureUrl, MAX_GAS_SIG_CHARS),
    username: deriveDefaultTeacherUsername(t),
    role: resolveTeacherRole(t),
    passwordUpdatedAt: t.passwordUpdatedAt || '',
  }));
  const cleanLogs = payload.logs.filter((l) => !l.isDeleted).map(prepareLogForGas);

  return requestGas(
    gasUrl,
    'POST',
    'syncAll',
    {
      config: {
        ...payload.config,
        subjects: payload.subjects,
        periods: payload.periods,
        classrooms: payload.classrooms,
        logsClearedAt: payload.logsClearedAt || payload.config.logsClearedAt || '',
      },
      teachers: cleanTeachers,
      students: cleanStudents,
      logs: cleanLogs,
      tombstones: payload.tombstones || [],
      logsClearedAt: payload.logsClearedAt || payload.config.logsClearedAt || '',
    },
    45000
  );
}

export async function hashPasswordGs2Client(password: string): Promise<string> {
  const randomBytes = new Uint8Array(12);
  crypto.getRandomValues(randomBytes);
  const salt = Array.from(randomBytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  const encoder = new TextEncoder();
  let material = `${salt}:${password}`;
  for (let i = 0; i < 1000; i++) {
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(material));
    material = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return `gs2$${salt}$${material}`;
}

export async function fetchAuthStatusFromGas(gasUrl: string): Promise<AuthStatusInfo> {
  return requestGas<AuthStatusInfo>(gasUrl, 'GET', 'authStatus', undefined, 15000);
}

export async function claimAdminInGas(
  gasUrl: string,
  payload: { username: string; password: string }
): Promise<{
  success: boolean;
  user?: AuthSessionUser;
  teachers?: Teacher[];
  spreadsheetUrl?: string;
  error?: string;
}> {
  const passwordHash = await hashPasswordGs2Client(payload.password);
  return requestGas(
    gasUrl,
    'POST',
    'claimAdminCredentials',
    {
      username: payload.username,
      passwordHash,
      passwordUpdatedAt: new Date().toISOString(),
    },
    25000
  );
}

export async function loginWithCredentialsInGas(
  gasUrl: string,
  payload: { username: string; password: string }
): Promise<{
  success: boolean;
  user?: AuthSessionUser;
  teachers?: Teacher[];
  error?: string;
}> {
  return requestGas(gasUrl, 'POST', 'loginWithCredentials', payload, 20000);
}

export async function changeOwnPasswordInGas(
  gasUrl: string,
  payload: { username: string; currentPassword: string; newPassword: string }
): Promise<{ success: boolean; message?: string; error?: string }> {
  const newPasswordHash = await hashPasswordGs2Client(payload.newPassword);
  return requestGas(
    gasUrl,
    'POST',
    'changeOwnPassword',
    {
      username: payload.username,
      currentPassword: payload.currentPassword,
      newPasswordHash,
      passwordUpdatedAt: new Date().toISOString(),
    },
    25000
  );
}

export interface GasTeacherCredentialEntry {
  id: string;
  name?: string;
  email?: string;
  username: string;
  role: TeacherRole;
  homeroomClassroomId?: string;
  homeroomClassName?: string;
  roleTitle?: string;
  passwordHash?: string;
  passwordUpdatedAt?: string;
}

export async function saveTeacherCredentialsBatchToGas(
  gasUrl: string,
  entries: GasTeacherCredentialEntry[]
): Promise<{
  success: boolean;
  teachers?: Teacher[];
  spreadsheetUrl?: string;
  error?: string;
}> {
  return requestGas(
    gasUrl,
    'POST',
    'saveTeacherCredentialsBatch',
    { entries },
    30000
  );
}
