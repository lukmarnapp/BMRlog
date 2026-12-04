import express from 'express';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { DEFAULT_STUDENTS } from './src/data/studentsData';
import {
  TARGET_SPREADSHEET_ID,
  TARGET_SPREADSHEET_URL,
  deduplicateTeachers,
  deduplicateStudents,
  DEFAULT_TEACHERS,
  deriveDefaultTeacherUsername,
  resolveTeacherRole,
} from './src/data/initialData';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'school_database.json');

// Ensure data folder exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const SESSION_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const revokedSessionIds = new Set<string>();

// Initial default configuration
const DEFAULT_CONFIG = {
  schoolName: 'โรงเรียนบ้านบางมะรวด',
  subDistrict: 'สำนักงานเขตพื้นที่การศึกษาประถมศึกษาปัตตานี เขต 1',
  developerName: 'นายลุกมาน ดอเลาะ',
  spreadsheetId: TARGET_SPREADSHEET_ID,
  spreadsheetUrl: TARGET_SPREADSHEET_URL,
  sheetName: 'บันทึกการสอน',
  adminPin: '1234',
  currentSemester: 'ภาคเรียนที่ 2',
  academicYear: '2569',
  allowedDomain: 'bangmaruad.ac.th',
  approverName: 'นายลุกมาน ดอเลาะ',
  approverPosition: 'รองผู้อำนวยการโรงเรียนบ้านบางมะรวด',
  approverSignatureUrl: '/signature_lukmarn.png',
  gasWebAppUrl: process.env.VITE_GAS_WEB_APP_URL || '',
  disableFirestore: true,
  requireGoogleLogin: false,
  requireCredentialLogin: true,
};

// 18 classrooms (ป.1/1 - ม.3/2) พร้อมครูประจำชั้น
const DEFAULT_CLASSROOMS = [
  { id: 'p1_1', name: 'ป.1/1', grade: 'ป.1', room: '1', homeroomTeacherName: 'นางรูฮายา ยะเอ๊ะ' },
  { id: 'p1_2', name: 'ป.1/2', grade: 'ป.1', room: '2', homeroomTeacherName: 'นางสาวนูรฟาตีฮะห์ ยาโฮะ' },
  { id: 'p2_1', name: 'ป.2/1', grade: 'ป.2', room: '1', homeroomTeacherName: 'นางสาวซากีนะ อาลีเยาะ' },
  { id: 'p2_2', name: 'ป.2/2', grade: 'ป.2', room: '2', homeroomTeacherName: 'นางนูไฮนี เจ๊ะมะสาแล' },
  { id: 'p3_1', name: 'ป.3/1', grade: 'ป.3', room: '1', homeroomTeacherName: 'นางสาวนูรมา ดอเลาะ' },
  { id: 'p3_2', name: 'ป.3/2', grade: 'ป.3', room: '2', homeroomTeacherName: 'นายมัรวาน ดอเลาะ' },
  { id: 'p4_1', name: 'ป.4/1', grade: 'ป.4', room: '1', homeroomTeacherName: 'นางสาวโสรายา มะแซ' },
  { id: 'p4_2', name: 'ป.4/2', grade: 'ป.4', room: '2', homeroomTeacherName: 'นางสาวอิลฮัม สแลแม' },
  { id: 'p5_1', name: 'ป.5/1', grade: 'ป.5', room: '1', homeroomTeacherName: 'นางซอฟียะห์ เจ๊ะสนิ' },
  { id: 'p5_2', name: 'ป.5/2', grade: 'ป.5', room: '2', homeroomTeacherName: 'นางสาวนูรุลซัลวา กาเราะ' },
  { id: 'p6_1', name: 'ป.6/1', grade: 'ป.6', room: '1', homeroomTeacherName: 'นางสาวรอยดา อับดุลลาเต๊ะ' },
  { id: 'p6_2', name: 'ป.6/2', grade: 'ป.6', room: '2', homeroomTeacherName: 'นางสาวอาวาตีฟ เจะอาแว' },
  { id: 'm1_1', name: 'ม.1/1', grade: 'ม.1', room: '1', homeroomTeacherName: 'นางสาวญาณี กาดเส็น' },
  { id: 'm1_2', name: 'ม.1/2', grade: 'ม.1', room: '2', homeroomTeacherName: 'นางสาวรอฮานิ่ง สะดียามู' },
  { id: 'm2_1', name: 'ม.2/1', grade: 'ม.2', room: '1', homeroomTeacherName: 'นางสาวซาวาด๊ะ แยนา' },
  { id: 'm2_2', name: 'ม.2/2', grade: 'ม.2', room: '2', homeroomTeacherName: 'นางซียานุง อาลี' },
  { id: 'm3_1', name: 'ม.3/1', grade: 'ม.3', room: '1', homeroomTeacherName: 'นางสาวนุรซีกีน เพชรเบ็ญวาฮับ' },
  { id: 'm3_2', name: 'ม.3/2', grade: 'ม.3', room: '2', homeroomTeacherName: 'นายฮัสสัน ฮาแว' },
];

function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function computeGs2Hash(salt: string, password: string): string {
  let current = `${salt}:${password}`;
  for (let i = 0; i < 1000; i++) {
    const hex = crypto.createHash('sha256').update(current, 'utf8').digest('hex');
    current = `${salt}:${hex}`;
  }
  return current.split(':')[1];
}

function hashPasswordGs2(password: string): string {
  const salt = crypto.randomBytes(12).toString('hex');
  return `gs2$${salt}$${computeGs2Hash(salt, password)}`;
}

function verifyPasswordHash(password: string, storedHash?: string): { valid: boolean; needsUpgrade: boolean } {
  if (!storedHash || typeof password !== 'string') {
    return { valid: false, needsUpgrade: false };
  }
  const parts = storedHash.split('$');
  if (parts.length !== 3) {
    return { valid: false, needsUpgrade: false };
  }
  const [scheme, salt, digestHex] = parts;
  if (!salt || !digestHex) {
    return { valid: false, needsUpgrade: false };
  }

  try {
    if (scheme === 'scrypt') {
      const actual = crypto.scryptSync(password, salt, 64);
      const expected = Buffer.from(digestHex, 'hex');
      if (actual.length !== expected.length) return { valid: false, needsUpgrade: false };
      return { valid: crypto.timingSafeEqual(actual, expected), needsUpgrade: false };
    }
    if (scheme === 'gs2') {
      const actualHex = computeGs2Hash(salt, password);
      const actual = Buffer.from(actualHex, 'hex');
      const expected = Buffer.from(digestHex, 'hex');
      if (actual.length !== expected.length) return { valid: false, needsUpgrade: false };
      return { valid: crypto.timingSafeEqual(actual, expected), needsUpgrade: true };
    }
  } catch {
    return { valid: false, needsUpgrade: false };
  }
  return { valid: false, needsUpgrade: false };
}

function sanitizeTeacher(t: any) {
  if (!t || typeof t !== 'object') return t;
  const { passwordHash, ...rest } = t;
  const username = deriveDefaultTeacherUsername(rest);
  const role = resolveTeacherRole(rest);
  return {
    ...rest,
    username,
    role,
    hasPassword: Boolean(passwordHash),
  };
}

function sanitizeTeachersList(list: any[]): any[] {
  return (Array.isArray(list) ? list : []).map(sanitizeTeacher);
}

function sanitizePublicLoginDirectoryTeacher(t: any) {
  if (!t || typeof t !== 'object') return t;
  const username = deriveDefaultTeacherUsername(t);
  const role = resolveTeacherRole(t);
  return {
    id: t.id,
    name: t.name,
    username,
    role,
    homeroomClassroomId: t.homeroomClassroomId,
    homeroomClassName: t.homeroomClassName,
    roleTitle: t.roleTitle,
    hasPassword: Boolean(t.passwordHash),
  };
}

function mergeTeachersPreservingHashes(incoming: any[], existing: any[]): any[] {
  const existingById = new Map<string, any>();
  const existingByUsername = new Map<string, any>();
  (Array.isArray(existing) ? existing : []).forEach((t) => {
    if (!t) return;
    if (t.id) existingById.set(String(t.id), t);
    if (t.username) existingByUsername.set(String(t.username).toLowerCase().trim(), t);
  });

  const clean = deduplicateTeachers(incoming);
  return clean.map((t: any) => {
    const prev =
      existingById.get(String(t.id)) ||
      (t.username ? existingByUsername.get(String(t.username).toLowerCase().trim()) : undefined);
    const { hasPassword: _hp, passwordHash: _ph, ...rest } = t;
    return {
      ...rest,
      username: deriveDefaultTeacherUsername(rest),
      role: resolveTeacherRole(rest),
      passwordHash: prev?.passwordHash || undefined,
      passwordUpdatedAt: prev?.passwordUpdatedAt || rest.passwordUpdatedAt || undefined,
    };
  });
}

function generateReadablePassword(length = 8): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  const bytes = crypto.randomBytes(length);
  for (let i = 0; i < length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

interface SessionPayload {
  jti: string;
  sub: string;
  username: string;
  name: string;
  role: 'admin' | 'homeroom' | 'teacher';
  email?: string;
  homeroomClassroomId?: string;
  homeroomClassName?: string;
  roleTitle?: string;
  iat: number;
  exp: number;
}

function signSessionToken(user: {
  id: string;
  username: string;
  name: string;
  role: 'admin' | 'homeroom' | 'teacher';
  email?: string;
  homeroomClassroomId?: string;
  homeroomClassName?: string;
  roleTitle?: string;
}): string {
  const now = Date.now();
  const payload: SessionPayload = {
    jti: crypto.randomBytes(12).toString('hex'),
    sub: user.id,
    username: user.username,
    name: user.name,
    role: user.role,
    email: user.email,
    homeroomClassroomId: user.homeroomClassroomId,
    homeroomClassName: user.homeroomClassName,
    roleTitle: user.roleTitle,
    iat: now,
    exp: now + SESSION_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifySessionToken(token?: string): SessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  try {
    const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payloadB64).digest('base64url');
    const actualBuf = Buffer.from(sigB64, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return null;
    }
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as SessionPayload;
    if (!payload || !payload.sub || !payload.role || !payload.exp) return null;
    if (Date.now() > payload.exp) return null;
    if (revokedSessionIds.has(payload.jti)) return null;
    return payload;
  } catch {
    return null;
  }
}

function extractBearerToken(req: express.Request): string | undefined {
  const auth = String(req.headers.authorization || '');
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return undefined;
}

function getAuthenticatedSession(req: express.Request): SessionPayload | null {
  const token = extractBearerToken(req);
  return verifySessionToken(token);
}

function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return res.status(401).json({ success: false, message: 'กรุณาเข้าสู่ระบบก่อนดำเนินการ' });
  }
  (req as any).sessionUser = session;
  next();
}

function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  const session = getAuthenticatedSession(req);
  if (!session) {
    return res.status(401).json({ success: false, message: 'กรุณาเข้าสู่ระบบผู้ดูแลระบบก่อนดำเนินการ' });
  }
  if (session.role !== 'admin') {
    return res.status(403).json({ success: false, message: 'บัญชีของคุณไม่มีสิทธิ์ผู้ดูแลระบบ (Admin)' });
  }
  (req as any).sessionUser = session;
  next();
}

function cleanThaiName(name?: string): string {
  return String(name || '')
    .replace(/^(นางสาว|นาง|นาย|ว่าที่ร้อยตรี|ดร\.|ครู)/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function teacherOwnsLog(user: SessionPayload, log: any): boolean {
  if (!log) return false;
  if (user.role === 'admin') return true;
  if (log.teacherEmail && user.email && String(log.teacherEmail).toLowerCase().trim() === user.email.toLowerCase().trim()) {
    return true;
  }
  const cLog = cleanThaiName(log.teacherName);
  const cUser = cleanThaiName(user.name);
  if (!cLog || !cUser) return false;
  return cLog === cUser || cLog.includes(cUser) || cUser.includes(cLog);
}

function buildPublicSessionUser(teacherOrSession: any) {
  return {
    id: teacherOrSession.id || teacherOrSession.sub,
    name: teacherOrSession.name,
    username: deriveDefaultTeacherUsername(teacherOrSession),
    role: resolveTeacherRole(teacherOrSession),
    email: teacherOrSession.email,
    homeroomClassroomId: teacherOrSession.homeroomClassroomId,
    homeroomClassName: teacherOrSession.homeroomClassName,
    roleTitle: teacherOrSession.roleTitle,
  };
}

// Initial state
function getInitialData() {
  return {
    adminEmail: 'lukmarn.doloh@bangmaruad.ac.th',
    adminName: 'นายลุกมาน ดอเลาะ',
    config: DEFAULT_CONFIG,
    logs: [], // Empty by default
    deletedLogs: [],
    logsClearedAt: '',
    students: DEFAULT_STUDENTS,
    teachers: DEFAULT_TEACHERS.map((t) => ({ ...t })),
    classrooms: DEFAULT_CLASSROOMS,
    studentRosterUpdatedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

let dbCache: any = null;

// Read database (cached in RAM after initial load)
function readDb() {
  if (dbCache) return dbCache;
  try {
    if (!fs.existsSync(DB_FILE)) {
      const initial = getInitialData();
      fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2), 'utf-8');
      dbCache = initial;
      return dbCache;
    }
    const raw = fs.readFileSync(DB_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    let dirty = false;

    if (!parsed.config || typeof parsed.config !== 'object') {
      parsed.config = { ...DEFAULT_CONFIG };
      dirty = true;
    } else {
      if (!parsed.config.spreadsheetId) {
        parsed.config.spreadsheetId = TARGET_SPREADSHEET_ID;
        parsed.config.spreadsheetUrl = parsed.config.spreadsheetUrl || TARGET_SPREADSHEET_URL;
        dirty = true;
      }
      if (!parsed.config.spreadsheetUrl && parsed.config.spreadsheetId) {
        parsed.config.spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${parsed.config.spreadsheetId}/edit`;
        dirty = true;
      }
      if (parsed.config.requireCredentialLogin === undefined) {
        parsed.config.requireCredentialLogin = true;
        dirty = true;
      }
      if (parsed.config.disableFirestore === undefined) {
        parsed.config.disableFirestore = true;
        dirty = true;
      }
    }

    if (!Array.isArray(parsed.logs)) {
      parsed.logs = [];
      dirty = true;
    }
    if (!Array.isArray(parsed.deletedLogs)) {
      parsed.deletedLogs = [];
      dirty = true;
    } else {
      const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
      const pruned = parsed.deletedLogs.filter((d: any) => {
        if (!d || !d.id) return false;
        if (!d.sheetDeleted) return true;
        const ts = new Date(d.deletedAt || 0).getTime();
        return !Number.isFinite(ts) || ts >= cutoff;
      });
      if (pruned.length !== parsed.deletedLogs.length) {
        parsed.deletedLogs = pruned;
        dirty = true;
      }
    }
    if (!Array.isArray(parsed.students) || parsed.students.length < DEFAULT_STUDENTS.length) {
      parsed.students = DEFAULT_STUDENTS;
      parsed.studentRosterUpdatedAt = new Date().toISOString();
      dirty = true;
    } else {
      const cleanedStudents = deduplicateStudents(parsed.students);
      if (cleanedStudents.length !== parsed.students.length) {
        parsed.students = cleanedStudents;
        dirty = true;
      }
    }
    if (!Array.isArray(parsed.teachers) || parsed.teachers.length < DEFAULT_TEACHERS.length) {
      parsed.teachers = mergeTeachersPreservingHashes(DEFAULT_TEACHERS, parsed.teachers || []);
      dirty = true;
    } else {
      const mergedTeachers = mergeTeachersPreservingHashes(parsed.teachers, parsed.teachers);
      const changed =
        mergedTeachers.length !== parsed.teachers.length ||
        mergedTeachers.some(
          (mt: any, idx: number) =>
            mt.email !== parsed.teachers[idx]?.email ||
            mt.username !== parsed.teachers[idx]?.username ||
            mt.role !== parsed.teachers[idx]?.role
        );
      if (changed) {
        parsed.teachers = mergedTeachers;
        dirty = true;
      }
    }
    if (!Array.isArray(parsed.classrooms)) {
      parsed.classrooms = DEFAULT_CLASSROOMS;
      dirty = true;
    }
    if (!parsed.adminEmail) {
      parsed.adminEmail = 'lukmarn.doloh@bangmaruad.ac.th';
      dirty = true;
    }
    dbCache = parsed;
    if (dirty) {
      writeDb(parsed);
    }
    return dbCache;
  } catch (err) {
    console.error('Error reading db file:', err);
    dbCache = getInitialData();
    return dbCache;
  }
}

// Write database (updates RAM cache immediately and writes asynchronously to avoid blocking event loop)
function writeDb(data: any) {
  try {
    data.updatedAt = new Date().toISOString();
    dbCache = data;
    fs.promises.writeFile(DB_FILE, JSON.stringify(data, null, 2), 'utf-8').catch((err) => {
      console.error('Async db write error:', err);
    });
    return true;
  } catch (err) {
    console.error('Error writing db file:', err);
    return false;
  }
}

function sendCompressedJson(req: express.Request, res: express.Response, payload: any, etagValue?: string) {
  if (etagValue) {
    const etag = `"${etagValue}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'no-cache');
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
  }
  const jsonStr = JSON.stringify(payload);
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (acceptEncoding.includes('gzip') && jsonStr.length > 2048) {
    zlib.gzip(jsonStr, (err, compressed) => {
      if (err) {
        res.type('application/json').send(jsonStr);
        return;
      }
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.type('application/json').send(compressed);
    });
  } else {
    res.type('application/json').send(jsonStr);
  }
}

function parseAllowedGasUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.hostname !== 'script.google.com' && parsed.hostname !== 'script.googleusercontent.com') {
      return null;
    }
    if (!parsed.pathname.startsWith('/macros/')) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function fetchGasSafely(
  initialUrl: URL,
  method: 'GET' | 'POST',
  bodyStr?: string,
  timeoutMs = 25000
): Promise<{ status: number; contentType: string; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let currentUrl = initialUrl;
    let currentMethod: 'GET' | 'POST' = method;
    let currentBody = bodyStr;

    for (let hop = 0; hop < 6; hop++) {
      const response = await fetch(currentUrl.toString(), {
        method: currentMethod,
        headers:
          currentMethod === 'POST'
            ? { 'Content-Type': 'text/plain;charset=utf-8' }
            : undefined,
        body: currentMethod === 'POST' ? currentBody : undefined,
        redirect: 'manual',
        signal: controller.signal,
      });

      if (
        response.status === 301 ||
        response.status === 302 ||
        response.status === 303 ||
        response.status === 307 ||
        response.status === 308
      ) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error('Google Apps Script redirect missing Location header');
        }
        const resolved = new URL(location, currentUrl);
        const validated = parseAllowedGasUrl(resolved.toString());
        if (!validated) {
          throw new Error('Blocked unsafe redirect target from Google Apps Script');
        }
        currentUrl = validated;
        if (response.status === 301 || response.status === 302 || response.status === 303) {
          currentMethod = 'GET';
          currentBody = undefined;
        }
        continue;
      }

      const text = await response.text();
      return {
        status: response.status,
        contentType: response.headers.get('content-type') || 'application/json',
        text,
      };
    }
    throw new Error('Too many redirects from Google Apps Script');
  } finally {
    clearTimeout(timer);
  }
}

async function pushGasTeacherCredentialHashes(
  gasWebAppUrl: string | undefined,
  entries: Array<{
    id: string;
    name: string;
    email?: string;
    username: string;
    role: string;
    homeroomClassroomId?: string;
    homeroomClassName?: string;
    roleTitle?: string;
    passwordHash: string;
    passwordUpdatedAt?: string;
  }>
) {
  if (!gasWebAppUrl || entries.length === 0) return { synced: false };
  const parsed = parseAllowedGasUrl(gasWebAppUrl);
  if (!parsed) return { synced: false };
  try {
    const res = await fetchGasSafely(
      parsed,
      'POST',
      JSON.stringify({
        action: 'saveTeacherCredentialsBatch',
        entries,
      }),
      25000
    );
    const json = JSON.parse(res.text);
    return { synced: Boolean(json?.success), spreadsheetUrl: json?.spreadsheetUrl };
  } catch (err) {
    console.warn('Sync teacher credential hashes to GAS warning:', err);
    return { synced: false };
  }
}

async function startServer() {
  const app = express();
  const portArgIndex = process.argv.indexOf('--port');
  const portFromArgs = portArgIndex !== -1 && process.argv[portArgIndex + 1] ? parseInt(process.argv[portArgIndex + 1], 10) : null;
  // In AI Studio Cloud Run, PORT=8080 is used by Nginx as the front proxy. The app MUST run on port 3000.
  const envPort = process.env.PORT && process.env.PORT !== '8080' ? parseInt(process.env.PORT, 10) : null;
  const PORT = portFromArgs || envPort || 3000;

  app.use(express.json({ limit: '25mb' }));

  // =========================================================================
  // Auth & RBAC Endpoints
  // =========================================================================

  // Status for Login screen (no sensitive data)
  app.get('/api/auth/status', (req, res) => {
    const data = readDb();
    const teachers: any[] = Array.isArray(data.teachers) ? data.teachers : [];
    const hasAdminAccount = teachers.some(
      (t) => resolveTeacherRole(t) === 'admin' && Boolean(t.passwordHash)
    );
    const teacherAccountsCount = teachers.filter((t) => Boolean(t.passwordHash)).length;
    res.json({
      success: true,
      hasAdminAccount,
      hasEnvAdminBootPassword: Boolean(process.env.ADMIN_BOOT_PASSWORD?.trim()),
      teacherAccountsCount,
      totalTeachers: teachers.length,
      mode: 'server',
    });
  });

  // First-run one-time Admin bootstrap/claim when no admin password exists
  app.post('/api/auth/claim-admin', async (req, res) => {
    const data = readDb();
    const teachers: any[] = Array.isArray(data.teachers) ? data.teachers : [];
    const alreadyClaimed = teachers.some(
      (t) => resolveTeacherRole(t) === 'admin' && Boolean(t.passwordHash)
    );
    if (alreadyClaimed || process.env.ADMIN_BOOT_PASSWORD?.trim()) {
      return res.status(409).json({
        success: false,
        message: 'บัญชีแอดมินถูกตั้งค่าแล้ว กรุณาเข้าสู่ระบบด้วยชื่อผู้ใช้และรหัสผ่าน',
      });
    }

    const rawUsername = String(req.body?.username || 'admin')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '');
    const password = String(req.body?.password || '');

    if (rawUsername.length < 3) {
      return res.status(400).json({ success: false, message: 'ชื่อผู้ใช้ต้องมีอย่างน้อย 3 ตัวอักษร' });
    }
    if (password.length < 6) {
      return res.status(400).json({ success: false, message: 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร' });
    }

    const adminIdx = teachers.findIndex((t) => resolveTeacherRole(t) === 'admin');
    const nowIso = new Date().toISOString();
    const scryptHash = hashPasswordScrypt(password);
    const gs2Hash = hashPasswordGs2(password);

    let adminTeacher: any;
    if (adminIdx >= 0) {
      adminTeacher = {
        ...teachers[adminIdx],
        username: rawUsername,
        role: 'admin',
        passwordHash: scryptHash,
        passwordUpdatedAt: nowIso,
      };
      teachers[adminIdx] = adminTeacher;
    } else {
      adminTeacher = {
        id: 't-admin',
        name: data.adminName || 'นายลุกมาน ดอเลาะ',
        email: data.adminEmail || 'lukmarn.doloh@bangmaruad.ac.th',
        username: rawUsername,
        role: 'admin',
        roleTitle: 'รองผู้อำนวยการโรงเรียนบ้านบางมะรวด',
        passwordHash: scryptHash,
        passwordUpdatedAt: nowIso,
      };
      teachers.unshift(adminTeacher);
    }

    data.teachers = teachers;
    writeDb(data);

    // Sync admin credential hash to Google Sheet if GAS URL is configured
    const gasSync = await pushGasTeacherCredentialHashes(data.config?.gasWebAppUrl, [
      {
        id: adminTeacher.id,
        name: adminTeacher.name,
        email: adminTeacher.email,
        username: adminTeacher.username,
        role: 'admin',
        roleTitle: adminTeacher.roleTitle,
        passwordHash: gs2Hash,
        passwordUpdatedAt: nowIso,
      },
    ]);

    const user = buildPublicSessionUser(adminTeacher);
    const token = signSessionToken(user);
    res.json({
      success: true,
      token,
      user,
      sheetSynced: gasSync.synced,
    });
  });

  // Username + Password Login
  app.post('/api/auth/login', (req, res) => {
    const rawUsername = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!rawUsername || !password) {
      return res.status(400).json({ success: false, message: 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน' });
    }

    const data = readDb();
    const teachers: any[] = Array.isArray(data.teachers) ? data.teachers : [];
    const matchedIdx = teachers.findIndex((t) => {
      const u = deriveDefaultTeacherUsername(t);
      const emailPrefix = t.email ? String(t.email).split('@')[0].toLowerCase().trim() : '';
      return u === rawUsername || (emailPrefix && emailPrefix === rawUsername) || (t.email && t.email.toLowerCase().trim() === rawUsername);
    });

    if (matchedIdx < 0) {
      return res.status(401).json({ success: false, message: 'ไม่พบชื่อผู้ใช้นี้ในระบบ' });
    }

    const teacher = teachers[matchedIdx];
    const role = resolveTeacherRole(teacher);

    // Support optional ADMIN_BOOT_PASSWORD env var if admin has no DB passwordHash yet
    const envBootPw = process.env.ADMIN_BOOT_PASSWORD?.trim();
    let verified = false;
    if (teacher.passwordHash) {
      const check = verifyPasswordHash(password, teacher.passwordHash);
      verified = check.valid;
      if (verified && check.needsUpgrade) {
        teacher.passwordHash = hashPasswordScrypt(password);
        teacher.passwordUpdatedAt = new Date().toISOString();
        teachers[matchedIdx] = teacher;
        data.teachers = teachers;
        writeDb(data);
      }
    } else if (role === 'admin' && envBootPw) {
      const a = Buffer.from(password, 'utf8');
      const b = Buffer.from(envBootPw, 'utf8');
      verified = a.length === b.length && crypto.timingSafeEqual(a, b);
    } else {
      return res.status(401).json({
        success: false,
        message: 'บัญชีนี้ยังไม่ได้กำหนดรหัสผ่าน กรุณาติดต่อแอดมินเพื่อขอรหัสผ่านเข้าใช้งาน',
      });
    }

    if (!verified) {
      return res.status(401).json({ success: false, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
    }

    const user = buildPublicSessionUser(teacher);
    const token = signSessionToken(user);
    res.json({ success: true, token, user });
  });

  // Google Workspace OAuth Login (verifies Google access token directly with Google userinfo API)
  app.post('/api/auth/google-login', async (req, res) => {
    const googleAccessToken = String(req.body?.accessToken || '').trim();
    if (!googleAccessToken) {
      return res.status(400).json({ success: false, message: 'Missing Google access token' });
    }
    try {
      const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${googleAccessToken}` },
      });
      if (!userInfoRes.ok) {
        return res.status(401).json({ success: false, message: 'ไม่สามารถยืนยันบัญชี Google ได้' });
      }
      const profile: any = await userInfoRes.json();
      const email = String(profile?.email || '').toLowerCase().trim();
      if (!email || profile?.email_verified === false) {
        return res.status(401).json({ success: false, message: 'อีเมล Google ยังไม่ผ่านการยืนยัน' });
      }

      const data = readDb();
      const allowedDomain = String(data.config?.allowedDomain || 'bangmaruad.ac.th').toLowerCase().trim();
      if (allowedDomain && !email.endsWith(`@${allowedDomain}`)) {
        return res.status(403).json({
          success: false,
          message: `อนุญาตเฉพาะบัญชีโรงเรียนโดเมน @${allowedDomain} เท่านั้น`,
        });
      }

      const teachers: any[] = Array.isArray(data.teachers) ? data.teachers : [];
      const matched = teachers.find((t) => t.email && String(t.email).toLowerCase().trim() === email);
      const isAdminEmail = email === String(data.adminEmail || 'lukmarn.doloh@bangmaruad.ac.th').toLowerCase().trim();

      const resolvedTeacher = matched || {
        id: isAdminEmail ? 't-admin' : `g_${crypto.createHash('sha256').update(email).digest('hex').slice(0, 10)}`,
        name: profile?.name || email.split('@')[0],
        email,
        username: isAdminEmail ? 'admin' : email.split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, ''),
        role: isAdminEmail ? 'admin' : 'teacher',
      };

      const user = buildPublicSessionUser(resolvedTeacher);
      const token = signSessionToken(user);
      res.json({ success: true, token, user });
    } catch (err: any) {
      res.status(502).json({ success: false, message: err?.message || 'Google verification failed' });
    }
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    const session = (req as any).sessionUser as SessionPayload;
    res.json({ success: true, user: buildPublicSessionUser(session) });
  });

  app.post('/api/auth/logout', (req, res) => {
    const session = getAuthenticatedSession(req);
    if (session?.jti) {
      revokedSessionIds.add(session.jti);
    }
    res.json({ success: true });
  });

  // Authenticated user changes own password
  app.post('/api/auth/change-password', requireAuth, async (req, res) => {
    const session = (req as any).sessionUser as SessionPayload;
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');

    if (newPassword.length < 6) {
      return res.status(400).json({ success: false, message: 'รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร' });
    }

    const data = readDb();
    const teachers: any[] = Array.isArray(data.teachers) ? data.teachers : [];
    const idx = teachers.findIndex((t) => t.id === session.sub || deriveDefaultTeacherUsername(t) === session.username);
    if (idx < 0) {
      return res.status(404).json({ success: false, message: 'ไม่พบบัญชีครูในฐานข้อมูล' });
    }

    const target = teachers[idx];
    if (target.passwordHash) {
      const check = verifyPasswordHash(currentPassword, target.passwordHash);
      if (!check.valid) {
        return res.status(401).json({ success: false, message: 'รหัสผ่านเดิมไม่ถูกต้อง' });
      }
    }

    const nowIso = new Date().toISOString();
    target.passwordHash = hashPasswordScrypt(newPassword);
    target.passwordUpdatedAt = nowIso;
    teachers[idx] = target;
    data.teachers = teachers;
    writeDb(data);

    const gs2Hash = hashPasswordGs2(newPassword);
    const gasSync = await pushGasTeacherCredentialHashes(data.config?.gasWebAppUrl, [
      {
        id: target.id,
        name: target.name,
        email: target.email,
        username: deriveDefaultTeacherUsername(target),
        role: resolveTeacherRole(target),
        homeroomClassroomId: target.homeroomClassroomId,
        homeroomClassName: target.homeroomClassName,
        roleTitle: target.roleTitle,
        passwordHash: gs2Hash,
        passwordUpdatedAt: nowIso,
      },
    ]);

    res.json({
      success: true,
      message: 'เปลี่ยนรหัสผ่านเรียบร้อยแล้ว',
      sheetSynced: gasSync.synced,
    });
  });

  // Admin sets or auto-generates username/password/role for one or all teachers
  app.post('/api/auth/teacher-credentials', requireAdmin, async (req, res) => {
    const mode = String(req.body?.mode || 'single'); // 'single' | 'generateMissing' | 'regenerateAllNonAdmin'
    const data = readDb();
    const teachers: any[] = Array.isArray(data.teachers) ? data.teachers : [];
    const classrooms: any[] = Array.isArray(data.classrooms) ? data.classrooms : DEFAULT_CLASSROOMS;
    const nowIso = new Date().toISOString();

    const issuedCredentials: Array<{
      id: string;
      name: string;
      username: string;
      password: string;
      role: 'admin' | 'homeroom' | 'teacher';
      homeroomClassName?: string;
    }> = [];
    const gasEntries: Array<any> = [];

    if (mode === 'single') {
      const teacherId = String(req.body?.teacherId || '').trim();
      const idx = teachers.findIndex((t) => t.id === teacherId);
      if (idx < 0) {
        return res.status(404).json({ success: false, message: 'ไม่พบข้อมูลครูที่ระบุ' });
      }
      const target = { ...teachers[idx] };
      const rawUsername = String(req.body?.username || deriveDefaultTeacherUsername(target))
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]/g, '');
      if (rawUsername.length < 3) {
        return res.status(400).json({ success: false, message: 'ชื่อผู้ใช้ต้องมีอย่างน้อย 3 ตัวอักษร (a-z, 0-9, ., _, -)' });
      }
      const duplicateUsername = teachers.some(
        (t, i) => i !== idx && deriveDefaultTeacherUsername(t) === rawUsername
      );
      if (duplicateUsername) {
        return res.status(409).json({ success: false, message: `ชื่อผู้ใช้ "${rawUsername}" ถูกใช้โดยครูท่านอื่นแล้ว` });
      }

      let nextRole: 'admin' | 'homeroom' | 'teacher' = req.body?.role || resolveTeacherRole(target);
      if (!['admin', 'homeroom', 'teacher'].includes(nextRole)) {
        nextRole = resolveTeacherRole(target);
      }
      const requestedClassroomId =
        req.body?.homeroomClassroomId !== undefined ? String(req.body.homeroomClassroomId || '').trim() : target.homeroomClassroomId;
      if (nextRole === 'homeroom' && !requestedClassroomId) {
        return res.status(400).json({ success: false, message: 'กรุณาเลือกห้องเรียนประจำชั้นสำหรับสิทธิ์ครูประจำชั้น' });
      }
      const matchedClass = requestedClassroomId ? classrooms.find((c) => c.id === requestedClassroomId) : null;

      target.username = rawUsername;
      target.role = nextRole;
      if (nextRole === 'homeroom' && matchedClass) {
        target.homeroomClassroomId = matchedClass.id;
        target.homeroomClassName = matchedClass.name;
        if (!target.roleTitle || target.roleTitle.startsWith('ครูประจำชั้น')) {
          target.roleTitle = `ครูประจำชั้น ${matchedClass.name}`;
        }
      } else if (nextRole === 'teacher') {
        delete target.homeroomClassroomId;
        delete target.homeroomClassName;
      }

      const rawPassword = typeof req.body?.password === 'string' ? req.body.password : '';
      if (rawPassword) {
        if (rawPassword.length < 6) {
          return res.status(400).json({ success: false, message: 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร' });
        }
        target.passwordHash = hashPasswordScrypt(rawPassword);
        target.passwordUpdatedAt = nowIso;
        issuedCredentials.push({
          id: target.id,
          name: target.name,
          username: target.username,
          password: rawPassword,
          role: target.role,
          homeroomClassName: target.homeroomClassName,
        });
        gasEntries.push({
          id: target.id,
          name: target.name,
          email: target.email,
          username: target.username,
          role: target.role,
          homeroomClassroomId: target.homeroomClassroomId,
          homeroomClassName: target.homeroomClassName,
          roleTitle: target.roleTitle,
          passwordHash: hashPasswordGs2(rawPassword),
          passwordUpdatedAt: nowIso,
        });
      } else {
        gasEntries.push({
          id: target.id,
          name: target.name,
          email: target.email,
          username: target.username,
          role: target.role,
          homeroomClassroomId: target.homeroomClassroomId,
          homeroomClassName: target.homeroomClassName,
          roleTitle: target.roleTitle,
          passwordHash: '',
          passwordUpdatedAt: target.passwordUpdatedAt,
        });
      }

      teachers[idx] = target;
    } else if (mode === 'generateMissing' || mode === 'regenerateAllNonAdmin') {
      const usedUsernames = new Set<string>();
      teachers.forEach((t) => {
        if (t.username) usedUsernames.add(String(t.username).toLowerCase().trim());
      });

      for (let i = 0; i < teachers.length; i++) {
        const t = { ...teachers[i] };
        const role = resolveTeacherRole(t);
        if (role === 'admin') continue;
        if (mode === 'generateMissing' && t.passwordHash) continue;

        let username = deriveDefaultTeacherUsername(t);
        let suffix = 1;
        while (
          teachers.some((other, j) => j !== i && deriveDefaultTeacherUsername(other) === username)
        ) {
          username = `${deriveDefaultTeacherUsername(t)}${++suffix}`;
        }
        usedUsernames.add(username);

        const initialPassword = generateReadablePassword(8);
        t.username = username;
        t.role = role;
        t.passwordHash = hashPasswordScrypt(initialPassword);
        t.passwordUpdatedAt = nowIso;
        teachers[i] = t;

        issuedCredentials.push({
          id: t.id,
          name: t.name,
          username,
          password: initialPassword,
          role,
          homeroomClassName: t.homeroomClassName,
        });
        gasEntries.push({
          id: t.id,
          name: t.name,
          email: t.email,
          username,
          role,
          homeroomClassroomId: t.homeroomClassroomId,
          homeroomClassName: t.homeroomClassName,
          roleTitle: t.roleTitle,
          passwordHash: hashPasswordGs2(initialPassword),
          passwordUpdatedAt: nowIso,
        });
      }
    } else {
      return res.status(400).json({ success: false, message: 'Invalid credential action mode' });
    }

    data.teachers = teachers;
    writeDb(data);

    const gasSync = await pushGasTeacherCredentialHashes(
      req.body?.gasWebAppUrl || data.config?.gasWebAppUrl,
      gasEntries
    );

    res.json({
      success: true,
      teachers: sanitizeTeachersList(teachers),
      issuedCredentials,
      sheetSynced: gasSync.synced,
      spreadsheetUrl: gasSync.spreadsheetUrl || data.config?.spreadsheetUrl,
    });
  });

  // =========================================================================
  // Core Data Endpoints (with role-scoped filtering & stripped password hashes)
  // =========================================================================

  // API: Get central app state (Config, Shared logs, and Students from admin)
  app.get('/api/app-data', (req, res) => {
    const data = readDb();
    const session = getAuthenticatedSession(req);
    const rawConfig = data.config || DEFAULT_CONFIG;

    // Unauthenticated callers receive only non-sensitive school bootstrap info
    if (!session) {
      const publicConfig = {
        schoolName: rawConfig.schoolName,
        subDistrict: rawConfig.subDistrict,
        developerName: rawConfig.developerName,
        spreadsheetId: rawConfig.spreadsheetId || TARGET_SPREADSHEET_ID,
        spreadsheetUrl: rawConfig.spreadsheetUrl || TARGET_SPREADSHEET_URL,
        sheetName: rawConfig.sheetName,
        currentSemester: rawConfig.currentSemester,
        academicYear: rawConfig.academicYear,
        allowedDomain: rawConfig.allowedDomain,
        gasWebAppUrl: rawConfig.gasWebAppUrl || '',
        disableFirestore: Boolean(rawConfig.disableFirestore),
        requireGoogleLogin: Boolean(rawConfig.requireGoogleLogin),
        requireCredentialLogin: rawConfig.requireCredentialLogin !== false,
      };
      return sendCompressedJson(req, res, {
        success: true,
        authenticated: false,
        config: publicConfig,
        teachers: (Array.isArray(data.teachers) ? data.teachers : []).map(
          sanitizePublicLoginDirectoryTeacher
        ),
        classrooms: data.classrooms,
        updatedAt: data.updatedAt,
      });
    }

    const { adminPin: _pin, ...safeConfig } = rawConfig;
    const clientConfig = session.role === 'admin' ? rawConfig : safeConfig;
    const allLogs: any[] = Array.isArray(data.logs) ? data.logs : [];
    const scopedLogs =
      session.role === 'admin'
        ? allLogs
        : session.role === 'homeroom' && session.homeroomClassroomId
        ? allLogs.filter(
            (l) => l.classroomId === session.homeroomClassroomId || teacherOwnsLog(session, l)
          )
        : allLogs.filter((l) => teacherOwnsLog(session, l));

    sendCompressedJson(
      req,
      res,
      {
        success: true,
        authenticated: true,
        adminEmail: data.adminEmail || 'lukmarn.doloh@bangmaruad.ac.th',
        adminName: data.adminName || 'นายลุกมาน ดอเลาะ',
        config: clientConfig,
        logs: scopedLogs,
        deletedLogs: Array.isArray(data.deletedLogs) ? data.deletedLogs : [],
        logsClearedAt: data.config?.logsClearedAt || data.logsClearedAt || '',
        students: data.students,
        teachers: sanitizeTeachersList(data.teachers),
        classrooms: data.classrooms,
        studentRosterUpdatedAt: data.studentRosterUpdatedAt || data.updatedAt,
        updatedAt: data.updatedAt,
      },
      `${data.updatedAt}_${session.role}_${session.sub}`
    );
  });

  // API: Dedicated endpoint for authenticated teachers to link/sync student roster from admin
  app.get('/api/admin-students', requireAuth, (req, res) => {
    const data = readDb();
    const students = Array.isArray(data.students) ? data.students : [];

    const roomCounts: Record<string, number> = {};
    students.forEach((s: any) => {
      roomCounts[s.classroomId] = (roomCounts[s.classroomId] || 0) + 1;
    });

    sendCompressedJson(
      req,
      res,
      {
        success: true,
        adminEmail: data.adminEmail || 'lukmarn.doloh@bangmaruad.ac.th',
        adminName: data.adminName || 'นายลุกมาน ดอเลาะ',
        totalStudents: students.length,
        classroomCounts: roomCounts,
        students,
        updatedAt: data.studentRosterUpdatedAt || data.updatedAt,
      },
      data.studentRosterUpdatedAt || data.updatedAt
    );
  });

  // API: Admin updates student roster
  app.post('/api/students', requireAdmin, (req, res) => {
    const { students, updatedBy } = req.body;
    if (!Array.isArray(students)) {
      return res.status(400).json({ success: false, message: 'Invalid students payload: expected array' });
    }

    const data = readDb();
    data.students = deduplicateStudents(students);
    data.studentRosterUpdatedAt = new Date().toISOString();
    data.lastStudentUpdatedBy = updatedBy || (req as any).sessionUser?.email || 'lukmarn.doloh@bangmaruad.ac.th';

    writeDb(data);
    res.json({
      success: true,
      message: 'Student roster updated successfully',
      count: data.students.length,
      updatedAt: data.studentRosterUpdatedAt,
      adminEmail: 'lukmarn.doloh@bangmaruad.ac.th',
    });
  });

  // API: Admin updates teachers roster (strictly preserves password hashes)
  app.post('/api/teachers', requireAdmin, (req, res) => {
    const { teachers } = req.body;
    if (!Array.isArray(teachers)) {
      return res.status(400).json({ success: false, message: 'Invalid teachers payload' });
    }

    const data = readDb();
    data.teachers = mergeTeachersPreservingHashes(teachers, data.teachers || []);
    writeDb(data);
    res.json({
      success: true,
      count: data.teachers.length,
      teachers: sanitizeTeachersList(data.teachers),
    });
  });

  // API: Save or append new Teaching Log (authenticated user; non-admins forced to own teacher identity)
  app.post('/api/logs', requireAuth, (req, res) => {
    const session = (req as any).sessionUser as SessionPayload;
    const incoming = req.body;
    if (!incoming || !incoming.id) {
      return res.status(400).json({ success: false, message: 'Invalid log payload' });
    }

    const { isDeleted: _d, deletedAt: _da, sheetDeletePending: _sp, ...cleanIncoming } = incoming;
    const newLog = {
      ...cleanIncoming,
      teacherName: session.role === 'admin' ? cleanIncoming.teacherName || session.name : session.name,
      teacherEmail: session.role === 'admin' ? cleanIncoming.teacherEmail || session.email || '' : session.email || '',
      updatedAt: incoming.updatedAt || new Date().toISOString(),
    };

    const data = readDb();
    data.deletedLogs = (data.deletedLogs || []).filter((t: any) => t.id !== newLog.id);
    const existingIndex = data.logs.findIndex((l: any) => l.id === newLog.id);
    if (existingIndex >= 0) {
      if (!teacherOwnsLog(session, data.logs[existingIndex])) {
        return res.status(403).json({ success: false, message: 'ไม่มีสิทธิ์แก้ไขบันทึกของครูท่านอื่น' });
      }
      data.logs[existingIndex] = newLog;
    } else {
      data.logs.unshift(newLog);
    }

    writeDb(data);
    res.json({ success: true, log: newLog, totalLogs: data.logs.length });
  });

  // API: Update or upsert existing Teaching Log
  app.put('/api/logs/:id', requireAuth, (req, res) => {
    const session = (req as any).sessionUser as SessionPayload;
    const { id } = req.params;
    const { isDeleted: _d, deletedAt: _da, sheetDeletePending: _sp, ...partial } = req.body || {};
    const data = readDb();
    data.deletedLogs = (data.deletedLogs || []).filter((t: any) => t.id !== id);
    const index = data.logs.findIndex((l: any) => l.id === id);
    const updatedAt = partial.updatedAt || new Date().toISOString();

    if (index >= 0) {
      if (!teacherOwnsLog(session, data.logs[index])) {
        return res.status(403).json({ success: false, message: 'ไม่มีสิทธิ์แก้ไขบันทึกของครูท่านอื่น' });
      }
      data.logs[index] = {
        ...data.logs[index],
        ...partial,
        id,
        updatedAt,
      };
      writeDb(data);
      res.json({ success: true, log: data.logs[index] });
    } else {
      const upsertedLog = {
        ...partial,
        teacherName: session.role === 'admin' ? partial.teacherName || session.name : session.name,
        id,
        updatedAt,
      };
      data.logs.unshift(upsertedLog);
      writeDb(data);
      res.json({ success: true, log: upsertedLog, upserted: true });
    }
  });

  // API: Delete Log
  app.delete('/api/logs/:id', requireAuth, (req, res) => {
    const session = (req as any).sessionUser as SessionPayload;
    const { id } = req.params;
    const sheetDeleted = req.query.sheetDeleted === 'true';
    const data = readDb();
    const target = data.logs.find((l: any) => l.id === id);
    if (target && !teacherOwnsLog(session, target)) {
      return res.status(403).json({ success: false, message: 'ไม่มีสิทธิ์ลบบันทึกของครูท่านอื่น' });
    }

    data.logs = data.logs.filter((l: any) => l.id !== id);
    if (!Array.isArray(data.deletedLogs)) {
      data.deletedLogs = [];
    }
    const nowIso = new Date().toISOString();
    const existingIdx = data.deletedLogs.findIndex((t: any) => t.id === id);
    if (existingIdx >= 0) {
      data.deletedLogs[existingIdx] = {
        id,
        deletedAt: nowIso,
        sheetDeleted: sheetDeleted || Boolean(data.deletedLogs[existingIdx].sheetDeleted),
      };
    } else {
      data.deletedLogs.push({ id, deletedAt: nowIso, sheetDeleted });
    }
    writeDb(data);
    res.json({ success: true, message: 'Deleted successfully', deletedAt: nowIso });
  });

  // API: Acknowledge that deleted logs have also been deleted from Google Sheet
  app.post('/api/deleted-logs/ack', requireAuth, (req, res) => {
    const { ids } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.json({ success: true, updated: 0 });
    }
    const idSet = new Set(ids.map((x: any) => String(x)));
    const data = readDb();
    if (!Array.isArray(data.deletedLogs)) {
      data.deletedLogs = [];
    }
    let updated = 0;
    const nowIso = new Date().toISOString();
    data.deletedLogs = data.deletedLogs.map((t: any) => {
      if (idSet.has(t.id)) {
        updated++;
        return { ...t, sheetDeleted: true };
      }
      return t;
    });
    ids.forEach((rawId: any) => {
      const id = String(rawId);
      if (!data.deletedLogs.some((t: any) => t.id === id)) {
        data.deletedLogs.push({ id, deletedAt: nowIso, sheetDeleted: true });
        updated++;
      }
    });
    writeDb(data);
    res.json({ success: true, updated });
  });

  // API: Update central school Config (Admin only)
  app.post('/api/config', requireAdmin, (req, res) => {
    const newConfig = req.body;
    if (!newConfig || typeof newConfig !== 'object') {
      return res.status(400).json({ success: false, message: 'Invalid config payload' });
    }

    const data = readDb();
    data.config = { ...data.config, ...newConfig };
    writeDb(data);
    res.json({ success: true, config: data.config });
  });

  // API: Proxy requests to verified Google Apps Script Web App URLs (avoids browser CORS issues)
  app.post('/api/gas-proxy', async (req, res) => {
    try {
      const { gasUrl, method, action, payload } = req.body || {};
      if (typeof gasUrl !== 'string') {
        return res.status(400).json({ success: false, error: 'Missing gasUrl' });
      }
      const parsedUrl = parseAllowedGasUrl(gasUrl);
      if (!parsedUrl) {
        return res.status(400).json({
          success: false,
          error: 'URL ไม่ได้รับอนุญาต (ต้องเป็น https://script.google.com/macros/... เท่านั้น)',
        });
      }
      if (typeof action !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(action)) {
        return res.status(400).json({ success: false, error: 'Invalid GAS action' });
      }

      const httpMethod: 'GET' | 'POST' = method === 'GET' ? 'GET' : 'POST';
      if (httpMethod === 'GET') {
        parsedUrl.searchParams.set('action', action);
        parsedUrl.searchParams.set('_t', String(Date.now()));
      }

      const safePayload =
        payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
      const bodyStr =
        httpMethod === 'POST' ? JSON.stringify({ action, ...safePayload }) : undefined;

      const result = await fetchGasSafely(parsedUrl, httpMethod, bodyStr, 30000);
      res.status(result.status).type(result.contentType).send(result.text);
    } catch (err: any) {
      const message =
        err?.name === 'AbortError'
          ? 'การเชื่อมต่อ Google Apps Script ใช้เวลานานเกินไป'
          : err?.message || 'เกิดข้อผิดพลาดในการเชื่อมต่อ Google Apps Script';
      res.status(502).json({ success: false, error: message });
    }
  });

  // API: Clear all logs (Admin only)
  app.post('/api/clear-logs', requireAdmin, (req, res) => {
    const data = readDb();
    const clearedAt = new Date().toISOString();
    data.logs = [];
    data.deletedLogs = [];
    data.logsClearedAt = clearedAt;
    data.config = { ...(data.config || {}), logsClearedAt: clearedAt };
    writeDb(data);
    res.json({ success: true, message: 'All logs cleared', logsClearedAt: clearedAt });
  });

  // API: Reset all mock data (Admin only, preserves admin credentials)
  app.post('/api/reset-data', requireAdmin, (req, res) => {
    const data = readDb();
    const existingAdmin = (Array.isArray(data.teachers) ? data.teachers : []).find(
      (t: any) => t.id === 't-admin' || resolveTeacherRole(t) === 'admin'
    );
    data.logs = [];
    data.students = [];
    data.teachers = [
      existingAdmin || {
        id: 't-admin',
        name: 'นายลุกมาน ดอเลาะ',
        email: 'lukmarn.doloh@bangmaruad.ac.th',
        username: 'admin',
        role: 'admin',
        roleTitle: 'รองผู้อำนวยการโรงเรียนบ้านบางมะรวด',
      },
    ];
    data.updatedAt = new Date().toISOString();
    writeDb(data);
    res.json({ success: true, message: 'All mock data reset successfully' });
  });

  // Never fall through to SPA HTML for /api/* routes
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ success: false, message: 'ไม่พบปลายทาง API ที่เรียกใช้งาน' });
  });

  // Vite middleware mode in development
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.join(__dirname, 'dist')));
    app.get('*', (req, res) => {
      res.sendFile(path.join(__dirname, 'dist', 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server is running at http://0.0.0.0:${PORT}`);
  });
}

startServer();
