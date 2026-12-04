import React, { useState, useEffect, useRef, useMemo, Suspense } from 'react';
import {
  DEFAULT_PERIODS,
  DEFAULT_SUBJECTS,
  SUBJECTS_SCHEMA_VERSION,
  DEFAULT_CLASSROOMS,
  DEFAULT_STUDENTS,
  DEFAULT_TEACHERS,
  DEFAULT_CONFIG,
  deduplicateTeachers,
  deduplicateStudents,
  filterBlockedPeople,
  resolveOfficialThaiTeacherNameByEmail,
  TARGET_SPREADSHEET_ID,
  TARGET_SPREADSHEET_URL,
} from './data/initialData';
import {
  Period,
  Classroom,
  Student,
  Teacher,
  TeachingLog,
  AppConfig,
  DeletedLogTombstone,
  AuthSessionUser,
  AuthStatusInfo,
  TeacherRole,
} from './types';
import { initAuth, googleSignIn, logout as fbLogout, getRememberedAuthUser } from './services/firebase';
import { ensureCameraPermissionOnce } from './utils/cameraPermission';
import {
  updateTeachingLogInSheet,
  deleteTeachingLogFromSheet,
  fetchTeachingLogsFromSheet,
} from './services/googleSheets';
import {
  subscribeSchoolConfig,
  saveSchoolConfigToFirestore,
  subscribeStudents,
  saveStudentsToFirestore,
  fetchStudentsFromFirestore,
  subscribeTeachingLogs,
  fetchTeachingLogsAndTombstonesFromFirestore,
  saveTeachingLogToFirestore,
  markTeachingLogDeletedInFirestore,
  deleteTeachingLogFromFirestore,
  updateLogSyncStatusInFirestore,
  subscribeTeachers,
  saveTeachersToFirestore,
  ensureBundledRostersMigrated,
  testFirestoreConnection,
  subscribeFirestoreQuotaStatus,
  getFirestoreQuotaStatus,
  setFirestoreDisabled,
  FirestoreQuotaStatus,
  FirestoreLogScope,
} from './services/firestoreSync';
import {
  isValidGasWebAppUrl,
  fetchAllFromGas,
  fetchLogsFromGas,
  saveTeachingLogToGas,
  deleteTeachingLogInGas,
  saveConfigToGas,
  fetchAuthStatusFromGas,
  claimAdminInGas,
  loginWithCredentialsInGas,
  changeOwnPasswordInGas,
  GasAllDataResponse,
} from './services/gasSheetsSync';
import { Navbar } from './components/Navbar';
import { SecureTeacherLogin } from './components/SecureTeacherLogin';
import { ShareQrModal } from './components/ShareQrModal';
import { ChunkErrorBoundary } from './components/ChunkErrorBoundary';
import { lazyWithRetry } from './utils/lazyWithRetry';
import { readApiJsonSafe } from './utils/safeApiJson';
import {
  Wifi,
  WifiOff,
  CloudUpload,
  CheckCircle2,
  Loader2,
  AlertTriangle,
  KeyRound,
  X,
  Eye,
  EyeOff,
} from 'lucide-react';

const TeacherLogForm = lazyWithRetry(() =>
  import('./components/TeacherLogForm').then((m) => ({ default: m.TeacherLogForm }))
);
const TeacherLogHistory = lazyWithRetry(() =>
  import('./components/TeacherLogHistory').then((m) => ({ default: m.TeacherLogHistory }))
);
const AdminDashboard = lazyWithRetry(() =>
  import('./components/AdminDashboard').then((m) => ({ default: m.AdminDashboard }))
);
const AdminSettings = lazyWithRetry(() =>
  import('./components/AdminSettings').then((m) => ({ default: m.AdminSettings }))
);

// Local storage keys
const STORAGE_KEYS = {
  LOGS: 'teacher_app_logs_v2',
  CLASSROOMS: 'teacher_app_classrooms_v2',
  STUDENTS: 'teacher_app_students_v2',
  TEACHERS: 'teacher_app_teachers_v2',
  SUBJECTS: 'teacher_app_subjects_v3',
  PERIODS: 'teacher_app_periods_v2',
  CONFIG: 'teacher_app_config_v2',
  TEACHER_NAME: 'teacher_app_saved_name_v2',
  DELETED_LOG_IDS: 'teacher_app_deleted_log_ids_v2',
  DELETED_TOMBSTONES: 'teacher_app_deleted_log_tombstones_v1',
  LOGS_CLEARED_AT: 'teacher_app_logs_cleared_at_v1',
  PENDING_CLOUD_LOGS: 'teacher_app_pending_firestore_logs_v1',
};

function getIsoMs(iso?: string | null): number {
  if (!iso) return 0;
  const ts = new Date(iso).getTime();
  return Number.isFinite(ts) ? ts : 0;
}

function getLogRevisionTime(log: Partial<TeachingLog> | undefined | null): number {
  if (!log) return 0;
  return getIsoMs(log.updatedAt || log.createdAt || '');
}

function sortTeachingLogs(list: TeachingLog[]): TeachingLog[] {
  return [...list].sort((a, b) => {
    const timeA = new Date(`${a.date}T${a.time || '00:00'}`).getTime();
    const timeB = new Date(`${b.date}T${b.time || '00:00'}`).getTime();
    if (timeB !== timeA) return timeB - timeA;
    return getLogRevisionTime(b) - getLogRevisionTime(a);
  });
}

function stripTombstoneFields(log: TeachingLog): TeachingLog {
  const { isDeleted: _d, deletedAt: _da, sheetDeletePending: _sp, ...clean } = log;
  return clean;
}

export default function App() {
  // Navigation tab
  const [currentTab, setCurrentTab] = useState<'form' | 'history' | 'dashboard' | 'settings'>('form');
  const [isAdminUnlocked, setIsAdminUnlocked] = useState<boolean>(false);
  const [qrModalOpen, setQrModalOpen] = useState<boolean>(false);

  // Online status & Auto-sync state
  const [isOnline, setIsOnline] = useState<boolean>(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [autoSyncState, setAutoSyncState] = useState<{
    isSyncing: boolean;
    pendingCount: number;
    syncedCount: number;
    message: string | null;
  }>({
    isSyncing: false,
    pendingCount: 0,
    syncedCount: 0,
    message: null,
  });

  const isSyncingRef = useRef<boolean>(false);
  const [tombstoneVersion, setTombstoneVersion] = useState<number>(0);
  const [firestoreQuotaStatus, setFirestoreQuotaStatus] = useState<FirestoreQuotaStatus>(() =>
    getFirestoreQuotaStatus()
  );

  const deletedTombstonesRef = useRef<Map<string, DeletedLogTombstone>>((() => {
    const map = new Map<string, DeletedLogTombstone>();
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.DELETED_TOMBSTONES);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          parsed.forEach((t: any) => {
            if (t && t.id) {
              map.set(String(t.id), {
                id: String(t.id),
                deletedAt: t.deletedAt || new Date().toISOString(),
                sheetDeleted: Boolean(t.sheetDeleted),
              });
            }
          });
        }
      }
      const legacySession = sessionStorage.getItem(STORAGE_KEYS.DELETED_LOG_IDS);
      if (legacySession) {
        const parsedIds = JSON.parse(legacySession);
        if (Array.isArray(parsedIds)) {
          parsedIds.forEach((id: any) => {
            const key = String(id);
            if (!map.has(key)) {
              map.set(key, { id: key, deletedAt: new Date().toISOString(), sheetDeleted: false });
            }
          });
        }
      }
    } catch {}
    return map;
  })());

  const cloudLogsRef = useRef<TeachingLog[]>([]);
  const hasCloudSnapshotRef = useRef<boolean>(false);
  const sheetLogsRef = useRef<TeachingLog[]>([]);
  const hasSheetDataRef = useRef<boolean>(false);
  const gasLogsRef = useRef<TeachingLog[]>([]);
  const hasGasDataRef = useRef<boolean>(false);
  const isPullingGasRef = useRef<boolean>(false);
  const serverLogsRef = useRef<TeachingLog[]>([]);
  const hasServerDataRef = useRef<boolean>(false);
  const logsClearedAtRef = useRef<string>(localStorage.getItem(STORAGE_KEYS.LOGS_CLEARED_AT) || '');
  const pendingLocalUpsertsRef = useRef<Map<string, TeachingLog>>((() => {
    const map = new Map<string, TeachingLog>();
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.PENDING_CLOUD_LOGS);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const clearedMs = getIsoMs(localStorage.getItem(STORAGE_KEYS.LOGS_CLEARED_AT) || '');
          parsed.forEach((l: any) => {
            if (!l || !l.id || l.isDeleted) return;
            const rev = getLogRevisionTime(l);
            if (clearedMs > 0 && rev <= clearedMs) return;
            const tomb = deletedTombstonesRef.current.get(String(l.id));
            if (tomb && getIsoMs(tomb.deletedAt) >= rev) return;
            map.set(String(l.id), l as TeachingLog);
          });
        }
      }
    } catch {}
    return map;
  })());
  const isFlushingPendingCloudRef = useRef<boolean>(false);
  const sheetAuthErrorCacheRef = useRef<Map<string, string>>(new Map());
  const lastServerEtagRef = useRef<string>('');
  const skipNextStudentPostRef = useRef<boolean>(true);
  const skipNextTeacherPostRef = useRef<boolean>(true);
  const didMountStorageWriteRef = useRef<boolean>(false);
  const didMigrateSubjectsToCloudRef = useRef<boolean>(false);
  const cloudUnsubsRef = useRef<(() => void)[]>([]);
  const logsUnsubRef = useRef<(() => void) | null>(null);
  const activeLogScopeKeyRef = useRef<string>('');
  const listenersAttachedRef = useRef<boolean>(false);
  const lastSyncedLoginUidRef = useRef<string | null>(null);
  const lastInteractiveLoginAtRef = useRef<number>(0);
  const isLoginSyncRunningRef = useRef<boolean>(false);
  const isPullingSheetRef = useRef<boolean>(false);
  const loginSyncBannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Auth state (credential tokens & user session live strictly in React memory, never in localStorage/sessionStorage)
  const [authToken, setAuthToken] = useState<string | null>(null);
  const authTokenRef = useRef<string | null>(null);
  authTokenRef.current = authToken;
  const [authUser, setAuthUser] = useState<AuthSessionUser | null>(null);
  const authUserRef = useRef<AuthSessionUser | null>(null);
  authUserRef.current = authUser;
  const [authStatus, setAuthStatus] = useState<AuthStatusInfo | null>(null);
  const [isCredentialLoading, setIsCredentialLoading] = useState<boolean>(false);

  // Self-service Change Password Modal State
  const [changePwModalOpen, setChangePwModalOpen] = useState<boolean>(false);
  const [cpCurrentPw, setCpCurrentPw] = useState<string>('');
  const [cpNewPw, setCpNewPw] = useState<string>('');
  const [cpConfirmPw, setCpConfirmPw] = useState<string>('');
  const [cpShowPw, setCpShowPw] = useState<boolean>(false);
  const [cpError, setCpError] = useState<string | null>(null);
  const [cpSuccess, setCpSuccess] = useState<string | null>(null);
  const [isChangingPw, setIsChangingPw] = useState<boolean>(false);

  const getApiAuthHeaders = (extra?: Record<string, string>): Record<string, string> => ({
    ...(authTokenRef.current ? { Authorization: `Bearer ${authTokenRef.current}` } : {}),
    ...(extra || {}),
  });

  // Google auth state (restores optimistically from localStorage on frame 1 when Firebase is used)
  const [googleUser, setGoogleUser] = useState<any>(() => {
    const remembered = getRememberedAuthUser();
    return remembered
      ? {
          uid: remembered.uid,
          email: remembered.email,
          displayName: remembered.displayName,
          photoURL: remembered.photoURL,
          isOptimistic: true,
        }
      : null;
  });
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState<boolean>(false);
  const [authErrorMessage, setAuthErrorMessage] = useState<string | null>(null);
  const [hasNewVersion, setHasNewVersion] = useState<boolean>(false);

  // Administrator & Role resolution
  const ADMIN_EMAIL = 'lukmarn.doloh@bangmaruad.ac.th';
  const UNASSIGNED_HOMEROOM_TEST_EMAILS = new Set(['deputy.lukmarn@bangmaruad.ac.th']);
  const userEmail = (authUser?.email || googleUser?.email || '').toLowerCase().trim();

  // App Master Data (initialized from localStorage or default)
  const [periods, setPeriods] = useState<Period[]>(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.PERIODS);
    return saved ? JSON.parse(saved) : DEFAULT_PERIODS;
  });

  const [subjects, setSubjects] = useState<string[]>(() => {
    const SCHEMA_KEY = 'teacher_app_subjects_schema_v1';
    try {
      localStorage.removeItem('teacher_app_subjects_v2');
      const storedVersion = localStorage.getItem(SCHEMA_KEY);
      const saved = localStorage.getItem(STORAGE_KEYS.SUBJECTS);
      if (saved && storedVersion === SUBJECTS_SCHEMA_VERSION) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
      localStorage.setItem(SCHEMA_KEY, SUBJECTS_SCHEMA_VERSION);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const merged = Array.from(new Set([...DEFAULT_SUBJECTS, ...parsed]));
          localStorage.setItem(STORAGE_KEYS.SUBJECTS, JSON.stringify(merged));
          return merged;
        }
      }
    } catch {}
    return DEFAULT_SUBJECTS;
  });

  const [classrooms, setClassrooms] = useState<Classroom[]>(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.CLASSROOMS);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0 && parsed[0]?.homeroomTeacherName) {
          return parsed;
        }
      } catch {}
    }
    return DEFAULT_CLASSROOMS;
  });

  const [students, setStudents] = useState<Student[]>(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.STUDENTS);
    if (saved) {
      try {
        const parsed = deduplicateStudents(JSON.parse(saved));
        if (Array.isArray(parsed) && parsed.length >= DEFAULT_STUDENTS.length) {
          return parsed;
        }
      } catch {}
    }
    return DEFAULT_STUDENTS;
  });

  const [teachers, setTeachers] = useState<Teacher[]>(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.TEACHERS);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        const deduped = deduplicateTeachers(parsed);
        const hasHomerooms = deduped.some((t: any) => t.homeroomClassroomId === 'p1_1');
        if (Array.isArray(deduped) && deduped.length >= DEFAULT_TEACHERS.length && hasHomerooms) {
          return deduped;
        }
        if (Array.isArray(deduped) && deduped.length > 0 && hasHomerooms) {
          const sigById = new Map(deduped.filter((t: Teacher) => t.signatureUrl).map((t: Teacher) => [t.id, t.signatureUrl]));
          return DEFAULT_TEACHERS.map((t) => ({
            ...t,
            signatureUrl: sigById.get(t.id) || t.signatureUrl,
          }));
        }
      } catch {}
    }
    return DEFAULT_TEACHERS;
  });

  const [config, setConfig] = useState<AppConfig>(() => {
    let base: AppConfig = DEFAULT_CONFIG;
    try {
      const saved = localStorage.getItem(STORAGE_KEYS.CONFIG);
      if (saved) {
        const parsed = JSON.parse(saved);
        base = {
          ...DEFAULT_CONFIG,
          ...parsed,
          spreadsheetId: parsed.spreadsheetId || TARGET_SPREADSHEET_ID,
          spreadsheetUrl: parsed.spreadsheetUrl || TARGET_SPREADSHEET_URL,
          requireCredentialLogin:
            parsed.requireCredentialLogin !== undefined ? parsed.requireCredentialLogin : true,
        };
      }
    } catch {}
    if (typeof window !== 'undefined') {
      try {
        const params = new URLSearchParams(window.location.search);
        const paramGasUrl = (params.get('gasUrl') || params.get('scriptUrl') || '').trim();
        if (paramGasUrl && isValidGasWebAppUrl(paramGasUrl)) {
          base = {
            ...base,
            gasWebAppUrl: paramGasUrl,
            disableFirestore: true,
          };
          localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(base));
        }
      } catch {}
    }
    setFirestoreDisabled(Boolean(base.disableFirestore));
    return base;
  });
  const configRef = useRef<AppConfig>(config);
  configRef.current = config;

  // Derived role & privilege check (strictly enforces authUser role when credential mode is active)
  const isCredentialMode = Boolean(authUser) || config.requireCredentialLogin !== false;
  const isAdmin = authUser
    ? authUser.role === 'admin'
    : !isCredentialMode && (userEmail === ADMIN_EMAIL || isAdminUnlocked);
  const isAdminRef = useRef<boolean>(isAdmin);
  isAdminRef.current = isAdmin;

  // Clean ?gasUrl= query param from browser address bar after bootstrap
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('gasUrl') || url.searchParams.has('scriptUrl')) {
        url.searchParams.delete('gasUrl');
        url.searchParams.delete('scriptUrl');
        window.history.replaceState({}, document.title, url.toString());
      }
    } catch {}
  }, []);

  const [teacherName, setTeacherName] = useState<string>(() => {
    const remembered = getRememberedAuthUser();
    if (remembered?.email) {
      const officialName = resolveOfficialThaiTeacherNameByEmail(remembered.email);
      if (officialName) return officialName;
    }
    return localStorage.getItem(STORAGE_KEYS.TEACHER_NAME) || '';
  });

  const teachersRef = useRef<Teacher[]>(teachers);
  useEffect(() => {
    teachersRef.current = teachers;
  }, [teachers]);

  // Helper to determine the homeroom classroom ID for the current logged-in teacher
  const homeroomClassroomId = useMemo(() => {
    // Test homeroom account with no specific classroom lock
    if (UNASSIGNED_HOMEROOM_TEST_EMAILS.has(userEmail)) {
      return undefined;
    }

    // 1. Match by email in teachers list
    const matchedByEmail = teachers.find(
      (t) => t.email && userEmail && t.email.toLowerCase().trim() === userEmail && t.homeroomClassroomId
    );
    if (matchedByEmail?.homeroomClassroomId) return matchedByEmail.homeroomClassroomId;

    // 2. Match by active teacherName in teachers list (with homeroomClassroomId)
    const cleanCurrent = (teacherName || '').replace(/^(นางสาว|นาง|นาย|ครู)/, '').trim().toLowerCase();
    if (!cleanCurrent) return undefined;

    const matchedByName = teachers.find((t) => {
      if (!t.homeroomClassroomId) return false;
      const cleanT = t.name.replace(/^(นางสาว|นาง|นาย|ครู)/, '').trim().toLowerCase();
      return cleanT.includes(cleanCurrent) || cleanCurrent.includes(cleanT);
    });
    if (matchedByName?.homeroomClassroomId) return matchedByName.homeroomClassroomId;

    // 3. Match against classrooms homeroomTeacherName
    const matchedByClass = classrooms.find((c) => {
      if (!c.homeroomTeacherName) return false;
      const cleanH = c.homeroomTeacherName.replace(/^(นางสาว|นาง|นาย|ครู)/, '').trim().toLowerCase();
      return cleanH.includes(cleanCurrent) || cleanCurrent.includes(cleanH);
    });
    return matchedByClass?.id;
  }, [teachers, classrooms, userEmail, teacherName]);

  const isHomeroomTeacher = Boolean(homeroomClassroomId) || UNASSIGNED_HOMEROOM_TEST_EMAILS.has(userEmail);

  const effectiveHomeroomClassroomId = authUser
    ? authUser.role === 'homeroom'
      ? authUser.homeroomClassroomId || homeroomClassroomId
      : undefined
    : homeroomClassroomId;
  const effectiveIsHomeroomTeacher = authUser
    ? authUser.role === 'homeroom' && Boolean(effectiveHomeroomClassroomId)
    : isHomeroomTeacher;
  const effectiveHomeroomClassName =
    authUser?.homeroomClassName ||
    classrooms.find((c) => c.id === effectiveHomeroomClassroomId)?.name;
  const userRole: TeacherRole = isAdmin
    ? 'admin'
    : effectiveIsHomeroomTeacher
    ? 'homeroom'
    : 'teacher';
  const isTeacherIdentityLocked = Boolean(authUser && authUser.role !== 'admin');

  const firestoreLogScope = useMemo<FirestoreLogScope>(() => {
    if (isAdmin || (!authUser && UNASSIGNED_HOMEROOM_TEST_EMAILS.has(userEmail))) {
      return { role: 'admin', email: authUser?.email || googleUser?.email || userEmail };
    }
    if (effectiveHomeroomClassroomId) {
      return {
        role: 'homeroom',
        email: authUser?.email || googleUser?.email || userEmail,
        teacherName,
        classroomId: effectiveHomeroomClassroomId,
      };
    }
    return {
      role: 'teacher',
      email: authUser?.email || googleUser?.email || userEmail,
      teacherName,
    };
  }, [isAdmin, authUser, userEmail, googleUser?.email, effectiveHomeroomClassroomId, teacherName]);

  const firestoreLogScopeRef = useRef<FirestoreLogScope>(firestoreLogScope);
  firestoreLogScopeRef.current = firestoreLogScope;

  // Enforce access control:
  // Admin: form, history, dashboard, settings
  // Homeroom teacher: form, history, dashboard
  // Regular teacher: form, history
  useEffect(() => {
    if (!isAdmin && !effectiveIsHomeroomTeacher && (currentTab === 'dashboard' || currentTab === 'settings')) {
      setCurrentTab('form');
    } else if (!isAdmin && effectiveIsHomeroomTeacher && currentTab === 'settings') {
      setCurrentTab('dashboard');
    }
  }, [isAdmin, effectiveIsHomeroomTeacher, currentTab]);

  // Teaching Logs - Initial state is clean & empty; also filters out any known deleted tombstones or pre-clear records
  const [logs, setLogs] = useState<TeachingLog[]>(() => {
    const saved = localStorage.getItem(STORAGE_KEYS.LOGS);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const clearedMs = getIsoMs(logsClearedAtRef.current);
          return parsed.filter((l: any) => {
            if (!l || !l.id || l.id.startsWith('LOG-sample-') || l.isDeleted) return false;
            const tomb = deletedTombstonesRef.current.get(l.id);
            if (tomb && getIsoMs(tomb.deletedAt) >= getLogRevisionTime(l)) return false;
            if (clearedMs > 0 && getLogRevisionTime(l) <= clearedMs) return false;
            return true;
          });
        }
      } catch {
        return [];
      }
    }
    return [];
  });
  const logsRef = useRef<TeachingLog[]>(logs);
  logsRef.current = logs;

  const persistTombstones = () => {
    try {
      const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
      for (const [id, tomb] of deletedTombstonesRef.current.entries()) {
        if (tomb.sheetDeleted && getIsoMs(tomb.deletedAt) < cutoff) {
          deletedTombstonesRef.current.delete(id);
        }
      }
      localStorage.setItem(
        STORAGE_KEYS.DELETED_TOMBSTONES,
        JSON.stringify(Array.from(deletedTombstonesRef.current.values()))
      );
      setTombstoneVersion((v) => v + 1);
    } catch {}
  };

  const persistPendingUpserts = () => {
    try {
      localStorage.setItem(
        STORAGE_KEYS.PENDING_CLOUD_LOGS,
        JSON.stringify(Array.from(pendingLocalUpsertsRef.current.values()))
      );
    } catch {}
  };

  const applyClearTimestamp = (clearedAtIso?: string) => {
    if (!clearedAtIso) return;
    const incomingMs = getIsoMs(clearedAtIso);
    const currentMs = getIsoMs(logsClearedAtRef.current);
    if (incomingMs <= currentMs) return;

    logsClearedAtRef.current = clearedAtIso;
    localStorage.setItem(STORAGE_KEYS.LOGS_CLEARED_AT, clearedAtIso);

    cloudLogsRef.current = cloudLogsRef.current.filter((l) => getLogRevisionTime(l) > incomingMs);
    sheetLogsRef.current = sheetLogsRef.current.filter((l) => getLogRevisionTime(l) > incomingMs);
    gasLogsRef.current = gasLogsRef.current.filter((l) => getLogRevisionTime(l) > incomingMs);
    serverLogsRef.current = serverLogsRef.current.filter((l) => getLogRevisionTime(l) > incomingMs);
    for (const [id, pending] of pendingLocalUpsertsRef.current.entries()) {
      if (getLogRevisionTime(pending) <= incomingMs) {
        pendingLocalUpsertsRef.current.delete(id);
      }
    }
    persistPendingUpserts();
    for (const [id, tomb] of deletedTombstonesRef.current.entries()) {
      if (getIsoMs(tomb.deletedAt) <= incomingMs) {
        deletedTombstonesRef.current.delete(id);
      }
    }
    persistTombstones();
  };

  const ingestIncomingTombstones = (tombstones?: DeletedLogTombstone[]) => {
    if (!Array.isArray(tombstones) || tombstones.length === 0) return;
    let changed = false;
    const clearedMs = getIsoMs(logsClearedAtRef.current);

    tombstones.forEach((t) => {
      if (!t || !t.id) return;
      const tombMs = getIsoMs(t.deletedAt);
      if (clearedMs > 0 && tombMs <= clearedMs) return;

      const existing = deletedTombstonesRef.current.get(t.id);
      if (!existing) {
        deletedTombstonesRef.current.set(t.id, {
          id: t.id,
          deletedAt: t.deletedAt || new Date().toISOString(),
          sheetDeleted: Boolean(t.sheetDeleted),
        });
        changed = true;
      } else {
        const exMs = getIsoMs(existing.deletedAt);
        const nextSheetDeleted =
          tombMs > exMs ? Boolean(t.sheetDeleted) : existing.sheetDeleted || Boolean(t.sheetDeleted);
        const nextDeletedAt = tombMs > exMs ? t.deletedAt : existing.deletedAt;
        if (nextSheetDeleted !== existing.sheetDeleted || nextDeletedAt !== existing.deletedAt) {
          deletedTombstonesRef.current.set(t.id, {
            id: t.id,
            deletedAt: nextDeletedAt,
            sheetDeleted: nextSheetDeleted,
          });
          changed = true;
        }
      }

      const pending = pendingLocalUpsertsRef.current.get(t.id);
      if (pending && tombMs >= getLogRevisionTime(pending)) {
        pendingLocalUpsertsRef.current.delete(t.id);
        persistPendingUpserts();
      }
    });

    if (changed) {
      persistTombstones();
    }
  };

  // Authoritative reconciliation: builds live logs from Firestore + Google Sheet + server DB + pending optimistic writes
  // Preserves local/cached photos & signatures when merging against lightweight Sheet rows.
  const reconcileLogsState = () => {
    const clearedMs = getIsoMs(logsClearedAtRef.current);

    setLogs((prev) => {
      const candidateMap = new Map<string, TeachingLog>();
      const localMediaCache = new Map<string, { photoUrl?: string; signatureUrl?: string }>();
      prev.forEach((p) => {
        if (p?.id && (p.photoUrl || p.signatureUrl)) {
          localMediaCache.set(p.id, { photoUrl: p.photoUrl, signatureUrl: p.signatureUrl });
        }
      });

      const consider = (raw: TeachingLog) => {
        if (!raw || !raw.id || raw.id.startsWith('LOG-sample-') || raw.isDeleted) return;
        const candidate = stripTombstoneFields(raw);
        const candRev = getLogRevisionTime(candidate);

        if (clearedMs > 0 && candRev <= clearedMs) return;

        const tomb = deletedTombstonesRef.current.get(candidate.id);
        if (tomb) {
          const tombMs = getIsoMs(tomb.deletedAt);
          if (tombMs >= candRev) return;
          // Re-created or updated strictly after tombstone -> clear stale tombstone
          deletedTombstonesRef.current.delete(candidate.id);
          persistTombstones();
        }

        const cachedMedia = localMediaCache.get(candidate.id);
        const enrichedCandidate: TeachingLog = {
          ...candidate,
          photoUrl: candidate.photoUrl || cachedMedia?.photoUrl || '',
          signatureUrl: candidate.signatureUrl || cachedMedia?.signatureUrl || '',
        };

        const existing = candidateMap.get(enrichedCandidate.id);
        if (!existing) {
          candidateMap.set(enrichedCandidate.id, enrichedCandidate);
          return;
        }

        const existingRev = getLogRevisionTime(existing);
        const candWins = candRev > existingRev;
        const winner = candWins ? enrichedCandidate : existing;
        const loser = candWins ? existing : enrichedCandidate;
        candidateMap.set(enrichedCandidate.id, {
          ...winner,
          photoUrl: winner.photoUrl || loser.photoUrl || '',
          signatureUrl: winner.signatureUrl || loser.signatureUrl || '',
          syncedToGoogleSheets: Boolean(winner.syncedToGoogleSheets || loser.syncedToGoogleSheets),
          absentStudentIds:
            winner.absentStudentIds.length >= loser.absentStudentIds.length
              ? winner.absentStudentIds
              : loser.absentStudentIds,
        });
      };

      const hasRemoteAuthority =
        hasCloudSnapshotRef.current ||
        hasServerDataRef.current ||
        hasSheetDataRef.current ||
        hasGasDataRef.current;
      if (!hasRemoteAuthority) {
        prev.forEach(consider);
      } else {
        if (hasGasDataRef.current) {
          gasLogsRef.current.forEach(consider);
        }
        if (hasSheetDataRef.current) {
          sheetLogsRef.current.forEach(consider);
        }
        cloudLogsRef.current.forEach(consider);
        serverLogsRef.current.forEach(consider);
        if (!hasCloudSnapshotRef.current && !hasGasDataRef.current) {
          prev.forEach((p) => {
            if (p && !p.syncedToGoogleSheets) consider(p);
          });
        }
      }
      pendingLocalUpsertsRef.current.forEach(consider);

      // Prune pendingLocalUpserts once Firestore cloud snapshot or GAS reflects >= revision
      let pendingPruned = false;
      for (const [id, pending] of pendingLocalUpsertsRef.current.entries()) {
        const pendingRev = getLogRevisionTime(pending);
        const cloudMatch = cloudLogsRef.current.find((l) => l.id === id);
        const gasMatch = gasLogsRef.current.find((l) => l.id === id);
        const syncedRev = Math.max(getLogRevisionTime(cloudMatch), getLogRevisionTime(gasMatch));
        if (syncedRev >= pendingRev && syncedRev > 0) {
          pendingLocalUpsertsRef.current.delete(id);
          pendingPruned = true;
        }
      }
      if (pendingPruned) {
        persistPendingUpserts();
      }

      return sortTeachingLogs(Array.from(candidateMap.values()));
    });
  };

  const flushPendingLogsToFirestore = async (forceRetry = false) => {
    if (isFlushingPendingCloudRef.current) return;
    if (configRef.current.disableFirestore) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (!forceRetry && getFirestoreQuotaStatus().writeExhausted) return;
    if (pendingLocalUpsertsRef.current.size === 0) return;

    isFlushingPendingCloudRef.current = true;
    try {
      const entries = Array.from(pendingLocalUpsertsRef.current.values());
      let changed = false;
      for (const pendingLog of entries) {
        if (!forceRetry && getFirestoreQuotaStatus().writeExhausted) break;
        const ok = await saveTeachingLogToFirestore(pendingLog, forceRetry).catch(() => false);
        if (ok) {
          if (authTokenRef.current) {
            fetch('/api/logs', {
              method: 'POST',
              headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
              body: JSON.stringify(pendingLog),
            }).catch(() => {});
          }
          if (hasCloudSnapshotRef.current) {
            pendingLocalUpsertsRef.current.delete(pendingLog.id);
            changed = true;
          }
        }
      }
      if (changed) {
        persistPendingUpserts();
        reconcileLogsState();
      }
    } finally {
      isFlushingPendingCloudRef.current = false;
    }
  };

  // Save changes to localStorage (skip synchronous JSON stringify on first hydration pass)
  useEffect(() => {
    if (!didMountStorageWriteRef.current) return;
    localStorage.setItem(STORAGE_KEYS.LOGS, JSON.stringify(logs));
  }, [logs]);

  useEffect(() => {
    if (!didMountStorageWriteRef.current) return;
    localStorage.setItem(STORAGE_KEYS.CLASSROOMS, JSON.stringify(classrooms));
  }, [classrooms]);

  useEffect(() => {
    if (!didMountStorageWriteRef.current) return;
    localStorage.setItem(STORAGE_KEYS.STUDENTS, JSON.stringify(students));
    if (skipNextStudentPostRef.current) {
      skipNextStudentPostRef.current = false;
      return;
    }
    // Push to server only when admin actively modified students
    if (isAdminRef.current && authTokenRef.current) {
      fetch('/api/students', {
        method: 'POST',
        headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          students,
          updatedBy: 'lukmarn.doloh@bangmaruad.ac.th',
        }),
      }).catch((err) => console.warn('Auto sync students to server failed:', err));
    }
  }, [students]);

  useEffect(() => {
    if (!didMountStorageWriteRef.current) return;
    localStorage.setItem(STORAGE_KEYS.TEACHERS, JSON.stringify(teachers));
    if (skipNextTeacherPostRef.current) {
      skipNextTeacherPostRef.current = false;
      return;
    }
    if (isAdminRef.current && authTokenRef.current && teachers.length > 0) {
      fetch('/api/teachers', {
        method: 'POST',
        headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ teachers }),
      }).catch(() => {});
    }
  }, [teachers]);

  useEffect(() => {
    if (!didMountStorageWriteRef.current) return;
    localStorage.setItem(STORAGE_KEYS.SUBJECTS, JSON.stringify(subjects));
  }, [subjects]);

  useEffect(() => {
    if (!didMountStorageWriteRef.current) return;
    localStorage.setItem(STORAGE_KEYS.PERIODS, JSON.stringify(periods));
  }, [periods]);

  useEffect(() => {
    if (!didMountStorageWriteRef.current) return;
    localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(config));
  }, [config]);

  useEffect(() => {
    if (!didMountStorageWriteRef.current) {
      didMountStorageWriteRef.current = true;
      return;
    }
    localStorage.setItem(STORAGE_KEYS.TEACHER_NAME, teacherName);
  }, [teacherName]);

  // Helper to resolve Thai teacher name from Google account or teacher roster
  const resolveThaiTeacherName = (user: any, teacherList: Teacher[] = teachersRef.current): string => {
    if (!user) return 'ครูผู้สอน';
    const email = (user.email || '').toLowerCase().trim();

    // 1. Check teacher list for matched email
    const matched = teacherList.find((t) => t.email && t.email.toLowerCase().trim() === email);
    if (matched) return matched.name;

    // 2. Check official email-to-Thai-name mapping
    const officialByEmail = resolveOfficialThaiTeacherNameByEmail(email);
    if (officialByEmail) return officialByEmail;

    // 3. Check if displayName is in Thai (contains Thai characters)
    const displayName = user.displayName || '';
    if (/[\u0E00-\u0E7F]/.test(displayName)) {
      return displayName;
    }

    // 4. Default fallback based on common school users or email prefix
    if (email.startsWith('lukmarn')) {
      return 'นายลุกมาน ดอเลาะ';
    }

    return displayName || 'ครูผู้สอน';
  };

  // Auto-authorize camera permission on first use and remember for subsequent visits
  useEffect(() => {
    ensureCameraPermissionOnce();
  }, []);

  const exchangeGoogleTokenForSession = async (fbUser: any, gToken: string | null) => {
    if (!fbUser) return;
    if (authTokenRef.current && authUserRef.current) return;

    const fbEmail = (fbUser.email || '').toLowerCase().trim();
    if (gToken) {
      try {
        const res = await fetch('/api/auth/google-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ accessToken: gToken }),
        });
        const parsed = await readApiJsonSafe(res);
        if (parsed.serverAvailable) {
          if (parsed.ok && parsed.data?.success && parsed.data?.user && parsed.data?.token) {
            lastServerEtagRef.current = '';
            setAuthToken(parsed.data.token);
            setAuthUser(parsed.data.user);
            setTeacherName(parsed.data.user.name);
            return;
          }
          if (res.status === 401 || res.status === 403) {
            if (parsed.data?.message) setAuthErrorMessage(parsed.data.message);
            return;
          }
        }
      } catch {
        // Static host fallback below
      }
    }

    // Static host fallback when /api/auth/google-login is unavailable
    if (fbEmail && !authUserRef.current) {
      const matched = teachersRef.current.find(
        (t) => t.email && t.email.toLowerCase().trim() === fbEmail
      );
      const isAdm = fbEmail === ADMIN_EMAIL;
      const resolvedName = resolveThaiTeacherName(fbUser, teachersRef.current);
      const role: TeacherRole = isAdm
        ? 'admin'
        : matched?.homeroomClassroomId
        ? 'homeroom'
        : 'teacher';
      setAuthUser({
        id: matched?.id || `g_${fbUser.uid || 'user'}`,
        name: resolvedName,
        username: matched?.username || fbEmail.split('@')[0],
        role,
        email: fbEmail,
        homeroomClassroomId: matched?.homeroomClassroomId,
        homeroomClassName: matched?.homeroomClassName,
        roleTitle: matched?.roleTitle,
      });
    }
  };

  // Firebase auth initialization (runs in background while UI renders immediately)
  useEffect(() => {
    const unsubscribe = initAuth(
      (user, token) => {
        setGoogleUser(user);
        setAccessToken(token);
        setAuthErrorMessage(null);
        if (!authUserRef.current) {
          const resolvedName = resolveThaiTeacherName(user, teachersRef.current);
          setTeacherName(resolvedName);
        }
        ensureCameraPermissionOnce();
        void exchangeGoogleTokenForSession(user, token);

        const justSignedInInteractively =
          lastSyncedLoginUidRef.current === user.uid &&
          Date.now() - lastInteractiveLoginAtRef.current < 5000;
        if (!justSignedInInteractively) {
          lastSyncedLoginUidRef.current = user.uid;
          void syncDatabaseOnLogin(user, {
            accessTokenOverride: token,
            reason: 'session-login',
          });
        }
      },
      () => {
        lastSyncedLoginUidRef.current = null;
        detachFirestoreListeners();
        setGoogleUser(null);
        setAccessToken(null);
      }
    );
    return () => unsubscribe();
  }, []);

  // Re-sync Thai teacher name if master teacher list arrives from cloud or email mapping matches
  useEffect(() => {
    if (!googleUser?.email) return;
    const resolved = resolveThaiTeacherName(googleUser, teachers);
    if (resolved && /[\u0E00-\u0E7F]/.test(resolved)) {
      setTeacherName(resolved);
    }
  }, [teachers, googleUser]);

  // Clear Sheet auth error cooldown whenever token refreshes / user re-authenticates
  useEffect(() => {
    sheetAuthErrorCacheRef.current.clear();
  }, [accessToken]);

  // SPECIAL FEATURE: AUTO-SYNC WHEN CONNECTED TO INTERNET OR WHEN LOGS / PENDING DELETES CHANGE
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      triggerAutoSync();
      flushPendingLogsToFirestore(true);
      void syncFromGas({ full: false, silent: true });
    };

    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [accessToken, config.spreadsheetId, config.gasWebAppUrl, logs, tombstoneVersion]);

  // Auto-sync function: updates/appends unsynced logs IN PLACE and deletes pending tombstones via GAS Web App or Google Sheets API
  const triggerAutoSync = async (options?: {
    accessTokenOverride?: string | null;
    spreadsheetIdOverride?: string;
    sheetNameOverride?: string;
    gasUrlOverride?: string;
  }): Promise<number> => {
    if (isSyncingRef.current) return 0;
    const effectiveGasUrl = options?.gasUrlOverride ?? configRef.current.gasWebAppUrl;
    const hasGasApi = isValidGasWebAppUrl(effectiveGasUrl);
    const effectiveToken = options?.accessTokenOverride ?? accessToken;
    const effectiveSpreadsheetId = options?.spreadsheetIdOverride ?? configRef.current.spreadsheetId;
    if (!navigator.onLine || (!hasGasApi && (!effectiveToken || !effectiveSpreadsheetId))) return 0;

    const unsyncedUpserts = logsRef.current.filter((l) => {
      if (l.syncedToGoogleSheets || l.isDeleted) return false;
      const errRev = sheetAuthErrorCacheRef.current.get(`upsert:${l.id}`);
      return errRev !== (l.updatedAt || l.createdAt || '');
    });

    const pendingDeletes = Array.from(deletedTombstonesRef.current.values()).filter((t) => {
      if (t.sheetDeleted) return false;
      const errRev = sheetAuthErrorCacheRef.current.get(`delete:${t.id}`);
      return errRev !== t.deletedAt;
    });

    const totalWork = unsyncedUpserts.length + pendingDeletes.length;
    if (totalWork === 0) return 0;

    isSyncingRef.current = true;
    setAutoSyncState({
      isSyncing: true,
      pendingCount: totalWork,
      syncedCount: 0,
      message: hasGasApi
        ? `กำลังซิงค์ข้อมูล ${totalWork} รายการ ไปยัง Google Script (Sheet ฟรี)...`
        : `กำลังซิงค์ข้อมูลอัปเดต ${totalWork} รายการ ไปยัง Google Sheets อัตโนมัติ...`,
    });

    let successCount = 0;
    const sheetName = options?.sheetNameOverride || configRef.current.sheetName || 'บันทึกการสอน';

    // 1. Update/Append unsynced active logs
    for (const log of unsyncedUpserts) {
      try {
        if (hasGasApi && effectiveGasUrl) {
          await saveTeachingLogToGas(effectiveGasUrl, log);
        } else if (effectiveToken && effectiveSpreadsheetId) {
          await updateTeachingLogInSheet(effectiveToken, effectiveSpreadsheetId, log, sheetName);
        }
        const syncedLog: TeachingLog = {
          ...log,
          syncedToGoogleSheets: true,
        };
        pendingLocalUpsertsRef.current.set(syncedLog.id, syncedLog);
        reconcileLogsState();
        await updateLogSyncStatusInFirestore(log.id, true);
        if (authTokenRef.current) {
          fetch(`/api/logs/${log.id}`, {
            method: 'PUT',
            headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ syncedToGoogleSheets: true, updatedAt: log.updatedAt }),
          }).catch(() => {});
        }
        successCount++;
      } catch (err: any) {
        console.warn('Auto-sync upsert log failed:', log.id, err);
        if (err?.status === 401 || err?.status === 403) {
          sheetAuthErrorCacheRef.current.set(`upsert:${log.id}`, log.updatedAt || log.createdAt || '');
        }
      }
    }

    // 2. Execute pending Sheet deletions queued by teachers or offline sessions
    const ackedDeleteIds: string[] = [];
    for (const tomb of pendingDeletes) {
      try {
        let removed = false;
        if (hasGasApi && effectiveGasUrl) {
          const delRes = await deleteTeachingLogInGas(effectiveGasUrl, tomb.id, tomb.classroomName);
          removed = Boolean(delRes?.success);
        } else if (effectiveToken && effectiveSpreadsheetId) {
          removed = await deleteTeachingLogFromSheet(
            effectiveToken,
            effectiveSpreadsheetId,
            tomb.id,
            sheetName,
            { classroomName: tomb.classroomName }
          );
        }
        if (removed) {
          deletedTombstonesRef.current.set(tomb.id, { ...tomb, sheetDeleted: true });
          ackedDeleteIds.push(tomb.id);
          await deleteTeachingLogFromFirestore(tomb.id);
          successCount++;
        }
      } catch (err: any) {
        console.warn('Auto-sync delete log failed:', tomb.id, err);
        if (err?.status === 401 || err?.status === 403) {
          sheetAuthErrorCacheRef.current.set(`delete:${tomb.id}`, tomb.deletedAt);
        }
      }
    }

    if (ackedDeleteIds.length > 0) {
      persistTombstones();
      if (authTokenRef.current) {
        fetch('/api/deleted-logs/ack', {
          method: 'POST',
          headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ ids: ackedDeleteIds }),
        }).catch(() => {});
      }
    }

    if (successCount > 0) {
      setAutoSyncState({
        isSyncing: false,
        pendingCount: 0,
        syncedCount: successCount,
        message: `ซิงค์ข้อมูลอัปเดตไปยัง Google Sheets สำเร็จ ${successCount} รายการแล้ว`,
      });
      setTimeout(() => {
        setAutoSyncState({
          isSyncing: false,
          pendingCount: 0,
          syncedCount: 0,
          message: null,
        });
      }, 4500);
    } else {
      setAutoSyncState({
        isSyncing: false,
        pendingCount: 0,
        syncedCount: 0,
        message: null,
      });
    }

    isSyncingRef.current = false;
    return successCount;
  };

  // One-time Admin migration to bundled Firestore documents (students_bundle + teachers_bundle = 2 docs total)
  useEffect(() => {
    if (!isAdmin || config.disableFirestore) return;
    const BUNDLE_MIGRATED_KEY = 'teacher_app_bundled_rosters_migrated_v1';
    if (localStorage.getItem(BUNDLE_MIGRATED_KEY) === 'true') return;
    ensureBundledRostersMigrated(DEFAULT_STUDENTS, teachersRef.current, ADMIN_EMAIL)
      .then(() => {
        if (!getFirestoreQuotaStatus().exhausted) {
          localStorage.setItem(BUNDLE_MIGRATED_KEY, 'true');
        }
      })
      .catch(() => {});
  }, [isAdmin, config.disableFirestore]);

  // Check for newly deployed app versions (/version.json) on mount and tab focus
  useEffect(() => {
    const currentBuildId = (import.meta as any).env?.VITE_APP_BUILD_ID;
    if (!currentBuildId) return;

    let lastCheckedAt = 0;
    const checkAppVersion = async () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const now = Date.now();
      if (now - lastCheckedAt < 60000) return;
      lastCheckedAt = now;
      try {
        const res = await fetch(`/version.json?t=${now}`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        if (data?.buildId && data.buildId !== currentBuildId) {
          setHasNewVersion(true);
        }
      } catch {
        // Ignore offline/network version check error
      }
    };

    const timer = setTimeout(checkAppVersion, 4000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        checkAppVersion();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const applyCloudConfig = (cloudConfig: Partial<AppConfig> | null) => {
    if (!cloudConfig) return;
    if (cloudConfig.logsClearedAt) {
      applyClearTimestamp(cloudConfig.logsClearedAt);
      reconcileLogsState();
    }
    if (cloudConfig.subjectsVersion === SUBJECTS_SCHEMA_VERSION) {
      if (Array.isArray(cloudConfig.subjects) && cloudConfig.subjects.length > 0) {
        setSubjects(cloudConfig.subjects);
      }
    } else if (isAdminRef.current && !didMigrateSubjectsToCloudRef.current) {
      didMigrateSubjectsToCloudRef.current = true;
      saveSchoolConfigToFirestore({
        subjects: DEFAULT_SUBJECTS,
        subjectsVersion: SUBJECTS_SCHEMA_VERSION,
        dataVersion: new Date().toISOString(),
      }).catch(() => {});
    }
    if (Array.isArray(cloudConfig.periods) && cloudConfig.periods.length > 0) {
      setPeriods(cloudConfig.periods);
    }
    if (Array.isArray(cloudConfig.classrooms) && cloudConfig.classrooms.length > 0) {
      setClassrooms(cloudConfig.classrooms);
    }
    setConfig((prev) => ({
      ...prev,
      spreadsheetId: cloudConfig.spreadsheetId || prev.spreadsheetId,
      spreadsheetUrl: cloudConfig.spreadsheetUrl || prev.spreadsheetUrl,
      sheetName: cloudConfig.sheetName || prev.sheetName,
      schoolName: cloudConfig.schoolName || prev.schoolName,
      subDistrict: cloudConfig.subDistrict || prev.subDistrict,
      developerName: cloudConfig.developerName || prev.developerName,
      approverName: cloudConfig.approverName || prev.approverName,
      approverPosition: cloudConfig.approverPosition || prev.approverPosition,
      academicYear: cloudConfig.academicYear || prev.academicYear,
      currentSemester: cloudConfig.currentSemester || prev.currentSemester,
      logsClearedAt: cloudConfig.logsClearedAt || prev.logsClearedAt,
      subjectsVersion: cloudConfig.subjectsVersion || prev.subjectsVersion,
      dataVersion: cloudConfig.dataVersion || prev.dataVersion,
      gasWebAppUrl: cloudConfig.gasWebAppUrl || prev.gasWebAppUrl,
      disableFirestore:
        cloudConfig.disableFirestore !== undefined ? cloudConfig.disableFirestore : prev.disableFirestore,
    }));
  };

  const applyCloudStudents = (cloudStudents: Student[]) => {
    if (!Array.isArray(cloudStudents) || cloudStudents.length === 0) return;
    const cleanCloud = deduplicateStudents(cloudStudents);
    if (cleanCloud.length === 0) return;
    skipNextStudentPostRef.current = true;
    setStudents((prev) => {
      if (!isAdminRef.current) return cleanCloud;
      const cleanPrev = deduplicateStudents(prev);
      return cleanPrev.length > 0 ? cleanPrev : cleanCloud;
    });
  };

  const applyCloudTeachers = (cloudTeachers: Teacher[]) => {
    if (!Array.isArray(cloudTeachers) || cloudTeachers.length === 0) return;
    let dedupedCloud = deduplicateTeachers(cloudTeachers);
    if (dedupedCloud.length === 0) return;
    const missingDefault44 = DEFAULT_TEACHERS.find(
      (dt) =>
        dt.id === 't-44' &&
        !dedupedCloud.some((ct) => ct.id === dt.id || (dt.email && ct.email?.toLowerCase().trim() === dt.email))
    );
    if (missingDefault44 && dedupedCloud.length >= DEFAULT_TEACHERS.length - 2) {
      dedupedCloud = deduplicateTeachers([...dedupedCloud, missingDefault44]);
    }
    skipNextTeacherPostRef.current = true;
    setTeachers((prev) => {
      if (!isAdminRef.current) return dedupedCloud;
      const cleanPrev = deduplicateTeachers(prev);
      if (cleanPrev.length === 0) return dedupedCloud;
      const cloudMap = new Map(dedupedCloud.map((t) => [t.id, t]));
      const mergedPrev = cleanPrev.map((t) => {
        const cloudT = cloudMap.get(t.id);
        if (!t.signatureUrl && cloudT?.signatureUrl) {
          return { ...t, signatureUrl: cloudT.signatureUrl };
        }
        return t;
      });
      if (
        missingDefault44 &&
        !mergedPrev.some((t) => t.id === missingDefault44.id || t.email?.toLowerCase().trim() === missingDefault44.email)
      ) {
        return deduplicateTeachers([...mergedPrev, missingDefault44]);
      }
      return mergedPrev;
    });
  };

  const applyServerAppData = (data: any) => {
    if (!data) return;
    if (data.logsClearedAt || data.config?.logsClearedAt) {
      applyClearTimestamp(data.logsClearedAt || data.config?.logsClearedAt);
    }

    if (data.config) {
      setConfig((prev) => ({
        ...prev,
        spreadsheetId: data.config.spreadsheetId || prev.spreadsheetId || TARGET_SPREADSHEET_ID,
        spreadsheetUrl: data.config.spreadsheetUrl || prev.spreadsheetUrl || TARGET_SPREADSHEET_URL,
        sheetName: data.config.sheetName || prev.sheetName,
        schoolName: data.config.schoolName || prev.schoolName,
        logsClearedAt: data.config.logsClearedAt || prev.logsClearedAt,
        gasWebAppUrl: prev.gasWebAppUrl || data.config.gasWebAppUrl || '',
        disableFirestore:
          data.config.disableFirestore !== undefined
            ? Boolean(data.config.disableFirestore)
            : prev.disableFirestore,
        requireGoogleLogin:
          data.config.requireGoogleLogin !== undefined
            ? Boolean(data.config.requireGoogleLogin)
            : prev.requireGoogleLogin,
        requireCredentialLogin:
          data.config.requireCredentialLogin !== undefined
            ? Boolean(data.config.requireCredentialLogin)
            : prev.requireCredentialLogin,
      }));
    }

    if (Array.isArray(data.students) && data.students.length > 0) {
      const cleanStudents = deduplicateStudents(data.students);
      skipNextStudentPostRef.current = true;
      setStudents((prev) => {
        if (!isAdminRef.current) return cleanStudents.length >= DEFAULT_STUDENTS.length ? cleanStudents : DEFAULT_STUDENTS;
        const cleanPrev = deduplicateStudents(prev);
        return cleanPrev.length < DEFAULT_STUDENTS.length ? DEFAULT_STUDENTS : cleanPrev;
      });
    }

    if (Array.isArray(data.teachers) && data.teachers.length > 0) {
      const dedupedCentral = deduplicateTeachers(data.teachers);
      skipNextTeacherPostRef.current = true;
      setTeachers((prev) => {
        const cleanPrev = deduplicateTeachers(prev);
        const prevMap = new Map(cleanPrev.map((t) => [t.id, t]));
        if (!isAdminRef.current) {
          const base = dedupedCentral.length >= DEFAULT_TEACHERS.length ? dedupedCentral : DEFAULT_TEACHERS;
          return base.map((t) => {
            const oldT = prevMap.get(t.id);
            return {
              ...t,
              signatureUrl: t.signatureUrl || oldT?.signatureUrl,
            };
          });
        }
        if (cleanPrev.length < DEFAULT_TEACHERS.length) {
          return DEFAULT_TEACHERS;
        }
        const centralMap = new Map(dedupedCentral.map((t) => [t.id, t]));
        return cleanPrev.map((t) => {
          const centralT = centralMap.get(t.id);
          return {
            ...t,
            username: centralT?.username || t.username,
            role: centralT?.role || t.role,
            hasPassword: centralT?.hasPassword !== undefined ? centralT.hasPassword : t.hasPassword,
            passwordUpdatedAt: centralT?.passwordUpdatedAt || t.passwordUpdatedAt,
            signatureUrl: t.signatureUrl || centralT?.signatureUrl,
          };
        });
      });
    }

    if (Array.isArray(data.deletedLogs) && data.deletedLogs.length > 0) {
      ingestIncomingTombstones(data.deletedLogs);
    }
    if (data.authenticated !== false && Array.isArray(data.logs)) {
      hasServerDataRef.current = true;
      serverLogsRef.current = data.logs;
      reconcileLogsState();
    }
  };

  const detachLogsListener = () => {
    if (logsUnsubRef.current) {
      try {
        logsUnsubRef.current();
      } catch {}
      logsUnsubRef.current = null;
    }
    activeLogScopeKeyRef.current = '';
  };

  const attachScopedLogsListener = (scope: FirestoreLogScope) => {
    detachLogsListener();
    activeLogScopeKeyRef.current = JSON.stringify(scope);
    logsUnsubRef.current = subscribeTeachingLogs((cloudLogs, tombstones) => {
      hasCloudSnapshotRef.current = true;
      cloudLogsRef.current = Array.isArray(cloudLogs) ? cloudLogs : [];
      if (tombstones && tombstones.length > 0) {
        ingestIncomingTombstones(tombstones);
      }
      reconcileLogsState();
      flushPendingLogsToFirestore();
    }, scope);
  };

  const detachFirestoreListeners = () => {
    detachLogsListener();
    cloudUnsubsRef.current.forEach((unsub) => {
      try {
        unsub();
      } catch {}
    });
    cloudUnsubsRef.current = [];
    listenersAttachedRef.current = false;
  };

  const attachFirestoreListeners = (forceReattach = false) => {
    if (configRef.current.disableFirestore) {
      detachFirestoreListeners();
      return;
    }
    if (!forceReattach && listenersAttachedRef.current) return;
    detachFirestoreListeners();
    listenersAttachedRef.current = true;

    testFirestoreConnection();
    const unsubConfig = subscribeSchoolConfig(applyCloudConfig);
    const unsubStudents = subscribeStudents(applyCloudStudents);
    const unsubTeachers = subscribeTeachers(applyCloudTeachers);
    cloudUnsubsRef.current = [unsubConfig, unsubStudents, unsubTeachers];
    attachScopedLogsListener(firestoreLogScopeRef.current);
  };

  // Sync runtime disableFirestore flag and tear down Firestore listeners immediately when switched off
  useEffect(() => {
    const disabled = Boolean(config.disableFirestore);
    setFirestoreDisabled(disabled);
    if (disabled) {
      detachFirestoreListeners();
      cloudLogsRef.current = [];
      hasCloudSnapshotRef.current = false;
    } else if (googleUser && !listenersAttachedRef.current && !firestoreQuotaStatus.readExhausted) {
      attachFirestoreListeners(true);
    }
  }, [config.disableFirestore, googleUser, firestoreQuotaStatus.readExhausted]);

  // Immediately detach active Firestore listeners if daily read & write quotas are hit so background retries stop
  useEffect(() => {
    if (firestoreQuotaStatus.readExhausted && firestoreQuotaStatus.writeExhausted) {
      detachFirestoreListeners();
    }
  }, [firestoreQuotaStatus.readExhausted, firestoreQuotaStatus.writeExhausted]);

  // Re-scope only teachingLogs listener cleanly if role/homeroomClassroomId resolves after auth
  useEffect(() => {
    if (!googleUser || !listenersAttachedRef.current || configRef.current.disableFirestore) return;
    const nextKey = JSON.stringify(firestoreLogScope);
    if (nextKey !== activeLogScopeKeyRef.current) {
      attachScopedLogsListener(firestoreLogScope);
    }
  }, [googleUser, firestoreLogScope]);

  const applyGasFullData = (data: GasAllDataResponse, options?: { forceReplaceRosters?: boolean }) => {
    if (!data || !data.success) return;
    const clearedTs = data.logsClearedAt || data.config?.logsClearedAt;
    if (clearedTs) {
      applyClearTimestamp(clearedTs);
    }

    if (data.config || data.spreadsheetId || data.spreadsheetUrl) {
      setConfig((prev) => ({
        ...prev,
        spreadsheetId: data.spreadsheetId || data.config?.spreadsheetId || prev.spreadsheetId,
        spreadsheetUrl: data.spreadsheetUrl || data.config?.spreadsheetUrl || prev.spreadsheetUrl,
        sheetName: data.config?.sheetName || prev.sheetName,
        schoolName: data.config?.schoolName || prev.schoolName,
        subDistrict: data.config?.subDistrict || prev.subDistrict,
        developerName: data.config?.developerName || prev.developerName,
        approverName: data.config?.approverName || prev.approverName,
        approverPosition: data.config?.approverPosition || prev.approverPosition,
        academicYear: data.config?.academicYear || prev.academicYear,
        currentSemester: data.config?.currentSemester || prev.currentSemester,
        logsClearedAt: clearedTs || prev.logsClearedAt,
        requireGoogleLogin:
          data.config?.requireGoogleLogin !== undefined
            ? data.config.requireGoogleLogin
            : prev.requireGoogleLogin,
        requireCredentialLogin:
          data.config?.requireCredentialLogin !== undefined
            ? data.config.requireCredentialLogin
            : prev.requireCredentialLogin,
      }));
    }

    if (Array.isArray(data.subjects) && data.subjects.length > 0) {
      setSubjects(data.subjects);
    }
    if (Array.isArray(data.periods) && data.periods.length > 0) {
      setPeriods(data.periods);
    }
    if (Array.isArray(data.classrooms) && data.classrooms.length > 0) {
      setClassrooms(data.classrooms);
    }

    if (Array.isArray(data.students) && data.students.length > 0) {
      if (options?.forceReplaceRosters) {
        const cleanStudents = deduplicateStudents(data.students);
        if (cleanStudents.length > 0) {
          skipNextStudentPostRef.current = true;
          setStudents(cleanStudents);
        }
      } else {
        applyCloudStudents(data.students);
      }
    }

    if (Array.isArray(data.teachers) && data.teachers.length > 0) {
      if (options?.forceReplaceRosters) {
        const cleanTeachers = deduplicateTeachers(data.teachers);
        if (cleanTeachers.length > 0) {
          skipNextTeacherPostRef.current = true;
          setTeachers(cleanTeachers);
        }
      } else {
        applyCloudTeachers(data.teachers);
      }
    }

    if (Array.isArray(data.tombstones) && data.tombstones.length > 0) {
      ingestIncomingTombstones(data.tombstones);
    }
    if (Array.isArray(data.logs)) {
      hasGasDataRef.current = true;
      gasLogsRef.current = data.logs;
      reconcileLogsState();
    }
  };

  const syncFromGas = async (options?: { full?: boolean; silent?: boolean }): Promise<number> => {
    const gasUrl = configRef.current.gasWebAppUrl;
    if (!isValidGasWebAppUrl(gasUrl) || !gasUrl || isPullingGasRef.current || !navigator.onLine) {
      return 0;
    }
    isPullingGasRef.current = true;
    try {
      if (options?.full) {
        const fullData = await fetchAllFromGas(gasUrl);
        applyGasFullData(fullData);
        return Array.isArray(fullData.logs) ? fullData.logs.length : 0;
      }
      const logsData = await fetchLogsFromGas(gasUrl);
      if (logsData.logsClearedAt) {
        applyClearTimestamp(logsData.logsClearedAt);
      }
      if (logsData.spreadsheetUrl || logsData.spreadsheetId) {
        setConfig((prev) => ({
          ...prev,
          spreadsheetId: logsData.spreadsheetId || prev.spreadsheetId,
          spreadsheetUrl: logsData.spreadsheetUrl || prev.spreadsheetUrl,
        }));
      }
      if (Array.isArray(logsData.tombstones) && logsData.tombstones.length > 0) {
        ingestIncomingTombstones(logsData.tombstones);
      }
      if (Array.isArray(logsData.logs)) {
        hasGasDataRef.current = true;
        gasLogsRef.current = logsData.logs;
        reconcileLogsState();
        return logsData.logs.length;
      }
      return 0;
    } catch (err) {
      if (!options?.silent) {
        console.warn('Pull data from Google Apps Script failed:', err);
      }
      return 0;
    } finally {
      isPullingGasRef.current = false;
    }
  };

  const pullLogsFromGoogleSheet = async (
    tokenOverride?: string | null,
    options?: { silent?: boolean }
  ): Promise<number> => {
    if (isPullingSheetRef.current) return 0;
    const effectiveToken = tokenOverride ?? accessToken;
    const effectiveSpreadsheetId = configRef.current.spreadsheetId;
    if (!effectiveToken || !effectiveSpreadsheetId || !navigator.onLine) return 0;

    isPullingSheetRef.current = true;
    try {
      const sheetLogs = await fetchTeachingLogsFromSheet(
        effectiveToken,
        effectiveSpreadsheetId,
        configRef.current.sheetName || 'บันทึกการสอน',
        {
          classrooms,
          periods,
          students,
        }
      );
      hasSheetDataRef.current = true;
      sheetLogsRef.current = sheetLogs;
      reconcileLogsState();
      return sheetLogs.length;
    } catch (err) {
      if (!options?.silent) {
        console.warn('Pull logs from Google Sheet failed:', err);
      }
      return 0;
    } finally {
      isPullingSheetRef.current = false;
    }
  };

  // Free GAS Web App polling (30s interval + tab focus + URL change)
  useEffect(() => {
    if (!isOnline || !isValidGasWebAppUrl(config.gasWebAppUrl)) return;

    void syncFromGas({ full: true, silent: true });

    const interval = setInterval(() => {
      if (navigator.onLine && document.visibilityState === 'visible') {
        void syncFromGas({ full: false, silent: true });
      }
    }, 30000);

    const handleVisible = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void syncFromGas({ full: false, silent: true });
      }
    };
    document.addEventListener('visibilitychange', handleVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisible);
    };
  }, [config.gasWebAppUrl, isOnline]);

  // Free fallback: automatically pull logs from Google Sheet whenever Firestore is disabled (without GAS) or hits read quota limit
  useEffect(() => {
    if (!googleUser || !accessToken || !config.spreadsheetId || !isOnline) return;
    if (isValidGasWebAppUrl(config.gasWebAppUrl)) return;
    if (!config.disableFirestore && !firestoreQuotaStatus.readExhausted) return;

    void pullLogsFromGoogleSheet(accessToken, { silent: true });
    if (!isAdmin && !isHomeroomTeacher) return;

    const timer = setInterval(() => {
      if (navigator.onLine) {
        void pullLogsFromGoogleSheet(accessToken, { silent: true });
      }
    }, 60000);
    return () => clearInterval(timer);
  }, [config.disableFirestore, config.gasWebAppUrl, googleUser, accessToken, config.spreadsheetId, isOnline, firestoreQuotaStatus.readExhausted, isAdmin, isHomeroomTeacher]);

  // Automatic database sync triggered on every login (interactive sign-in or restored auth session)
  const syncDatabaseOnLogin = async (
    user: any,
    options: { accessTokenOverride?: string | null; reason: 'interactive-login' | 'session-login' }
  ) => {
    if (!user) return;
    if (isLoginSyncRunningRef.current) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    const isInteractive = options.reason === 'interactive-login';
    const userIsAdmin = (user.email || '').toLowerCase().trim() === ADMIN_EMAIL;

    isLoginSyncRunningRef.current = true;
    if (loginSyncBannerTimerRef.current) {
      clearTimeout(loginSyncBannerTimerRef.current);
      loginSyncBannerTimerRef.current = null;
    }

    if (isInteractive) {
      setAutoSyncState({
        isSyncing: true,
        pendingCount: 0,
        syncedCount: 0,
        message: 'กำลังซิงค์ข้อมูลกับฐานข้อมูลอัตโนมัติ...',
      });
    }

    // Attach role-scoped Firestore listeners once authenticated (only when Firestore is enabled)
    if (!configRef.current.disableFirestore) {
      const shouldReattach = !listenersAttachedRef.current || (isInteractive && Boolean(getFirestoreQuotaStatus().readExhausted));
      attachFirestoreListeners(shouldReattach);
    }

    try {
      // Pull backup snapshot from central Express server (0 Firestore Read Units)
      try {
        const serverRes = await fetch('/api/app-data', {
          cache: 'no-store',
          headers: getApiAuthHeaders(),
        });
        const parsed = await readApiJsonSafe(serverRes);
        if (parsed.serverAvailable && parsed.ok && parsed.data) {
          applyServerAppData(parsed.data);
        }
      } catch {
        // Offline / static host without /api/app-data
      }

      // Flush any locally saved offline/pending logs up to Firestore & central server on login
      await flushPendingLogsToFirestore(true);

      // Refresh Thai teacher name using the latest synced roster
      const latestName = resolveThaiTeacherName(user, teachersRef.current);
      if (latestName) {
        setTeacherName(latestName);
      }

      // Ensure bundled rosters exist if Admin logs in (only when Firestore is enabled)
      if (userIsAdmin && !configRef.current.disableFirestore) {
        const BUNDLE_MIGRATED_KEY = 'teacher_app_bundled_rosters_migrated_v1';
        if (localStorage.getItem(BUNDLE_MIGRATED_KEY) !== 'true') {
          ensureBundledRostersMigrated(DEFAULT_STUDENTS, teachersRef.current, ADMIN_EMAIL)
            .then(() => {
              if (!getFirestoreQuotaStatus().exhausted) {
                localStorage.setItem(BUNDLE_MIGRATED_KEY, 'true');
              }
            })
            .catch(() => {});
        }
      }

      // Sync any unsynced logs/deletes with Google Sheet (via GAS or Sheets API) AND pull latest logs
      let sheetSyncedCount = 0;
      let sheetPulledCount = 0;
      const effectiveToken = options.accessTokenOverride ?? accessToken;
      const hasGasApi = isValidGasWebAppUrl(configRef.current.gasWebAppUrl);

      if (hasGasApi) {
        sheetSyncedCount = await triggerAutoSync({ gasUrlOverride: configRef.current.gasWebAppUrl });
        sheetPulledCount = await syncFromGas({ full: true, silent: true });
      } else if (effectiveToken && configRef.current.spreadsheetId) {
        sheetSyncedCount = await triggerAutoSync({
          accessTokenOverride: effectiveToken,
          spreadsheetIdOverride: configRef.current.spreadsheetId,
          sheetNameOverride: configRef.current.sheetName,
        });
        if (
          configRef.current.disableFirestore ||
          getFirestoreQuotaStatus().readExhausted ||
          userIsAdmin ||
          isInteractive
        ) {
          sheetPulledCount = await pullLogsFromGoogleSheet(effectiveToken, { silent: true });
        }
      }

      if (isInteractive && !isSyncingRef.current && sheetSyncedCount === 0) {
        const readOk = !configRef.current.disableFirestore && !getFirestoreQuotaStatus().readExhausted;
        const msg = hasGasApi
          ? `ซิงค์ข้อมูลผ่าน Google Script (Sheet ฟรี) สำเร็จ (${sheetPulledCount} คาบ)`
          : readOk
          ? 'ซิงค์ข้อมูลกับฐานข้อมูลอัตโนมัติเรียบร้อยแล้ว'
          : sheetPulledCount > 0 || hasSheetDataRef.current
          ? `ดึงข้อมูลจาก Google Sheet ฟรีสำเร็จ (${sheetPulledCount} รายการ)`
          : hasServerDataRef.current
          ? 'ซิงค์ข้อมูลล่าสุดจากเซิร์ฟเวอร์สำรองเรียบร้อยแล้ว'
          : null;
        if (msg) {
          setAutoSyncState({
            isSyncing: false,
            pendingCount: 0,
            syncedCount: 0,
            message: msg,
          });
          loginSyncBannerTimerRef.current = setTimeout(() => {
            setAutoSyncState((prev) => (prev.isSyncing ? prev : { ...prev, message: null }));
          }, 3500);
        } else {
          setAutoSyncState((prev) => (prev.isSyncing ? { ...prev, isSyncing: false, message: null } : prev));
        }
      }
    } catch (err) {
      console.warn('Auto database sync on login encountered a warning:', err);
      if (isInteractive) {
        setAutoSyncState((prev) => (prev.isSyncing ? { ...prev, isSyncing: false, message: null } : prev));
      }
    } finally {
      isLoginSyncRunningRef.current = false;
    }
  };

  // Refresh auth status (checks server first, then GAS fallback)
  const refreshAuthStatus = async () => {
    try {
      const res = await fetch('/api/auth/status', { cache: 'no-store' });
      const parsed = await readApiJsonSafe(res);
      if (parsed.serverAvailable && parsed.ok && parsed.data?.success) {
        setAuthStatus({
          hasAdminAccount: Boolean(parsed.data.hasAdminAccount),
          hasEnvAdminBootPassword: Boolean(parsed.data.hasEnvAdminBootPassword),
          teacherAccountsCount: Number(parsed.data.teacherAccountsCount || 0),
          totalTeachers: Number(parsed.data.totalTeachers || 0),
          mode: 'server',
        });
        return;
      }
    } catch {
      // Static host fallback below
    }

    const gasUrl = configRef.current.gasWebAppUrl;
    if (isValidGasWebAppUrl(gasUrl) && gasUrl) {
      try {
        const gasStatus = await fetchAuthStatusFromGas(gasUrl);
        if (gasStatus) {
          setAuthStatus({
            hasAdminAccount: Boolean(gasStatus.hasAdminAccount),
            hasEnvAdminBootPassword: Boolean(gasStatus.hasEnvAdminBootPassword),
            teacherAccountsCount: Number(gasStatus.teacherAccountsCount || 0),
            totalTeachers: Number(gasStatus.totalTeachers || 0),
            mode: 'gas',
          });
        }
      } catch {}
    }
  };

  // Real-time Quota Subscription & Secondary API polling fallback
  useEffect(() => {
    const unsubQuota = subscribeFirestoreQuotaStatus(setFirestoreQuotaStatus);
    void refreshAuthStatus();

    // Secondary API polling fallback with ETag 304 support
    let isMounted = true;
    const fetchCentralData = async () => {
      try {
        const headers = getApiAuthHeaders(
          lastServerEtagRef.current ? { 'If-None-Match': lastServerEtagRef.current } : undefined
        );
        const res = await fetch('/api/app-data', { headers });
        if (res.status === 304 || !res.ok) return;
        const parsed = await readApiJsonSafe(res);
        if (!parsed.serverAvailable || !parsed.data) return;
        const etag = res.headers.get('ETag');
        if (etag) lastServerEtagRef.current = etag;
        if (!isMounted) return;
        applyServerAppData(parsed.data);
      } catch {
        // Fallback to local storage gracefully if offline
      }
    };

    fetchCentralData();
    const interval = setInterval(fetchCentralData, 45000);

    return () => {
      isMounted = false;
      clearInterval(interval);
      unsubQuota();
      detachFirestoreListeners();
    };
  }, [authToken]);

  useEffect(() => {
    void refreshAuthStatus();
  }, [config.gasWebAppUrl]);

  // Dedicated manual sync for teachers to pull latest student roster from admin / GAS / Firestore
  const handleSyncStudentsFromAdmin = async (): Promise<{ success: boolean; count: number; message: string }> => {
    try {
      // 1. If GAS Web App is configured, fetch students from Google Sheet via GAS (free!)
      const gasUrl = configRef.current.gasWebAppUrl;
      if (isValidGasWebAppUrl(gasUrl) && gasUrl) {
        try {
          const gasData = await fetchAllFromGas(gasUrl);
          if (Array.isArray(gasData.students) && gasData.students.length > 0) {
            const cleanGasStudents = deduplicateStudents(gasData.students);
            setStudents(cleanGasStudents);
            localStorage.setItem(STORAGE_KEYS.STUDENTS, JSON.stringify(cleanGasStudents));
            return {
              success: true,
              count: cleanGasStudents.length,
              message: `ดึงรายชื่อนักเรียนจาก Google Sheet ผ่าน Google Script สำเร็จ ${cleanGasStudents.length} คน`,
            };
          }
        } catch {}
      }

      // 2. Try Firestore if enabled
      if (!configRef.current.disableFirestore) {
        const firestoreStudents = deduplicateStudents(await fetchStudentsFromFirestore(true));
        if (firestoreStudents.length >= DEFAULT_STUDENTS.length) {
          setStudents(firestoreStudents);
          localStorage.setItem(STORAGE_KEYS.STUDENTS, JSON.stringify(firestoreStudents));
          return {
            success: true,
            count: firestoreStudents.length,
            message: `ลิงก์ข้อมูลนักเรียนจากระบบคลาวด์แอดมิน (lukmarn.doloh@bangmaruad.ac.th) สำเร็จ ${firestoreStudents.length} คน (เรียลไทม์)`,
          };
        }
      }

      // 3. Fallback to server API
      const res = await fetch('/api/admin-students', {
        headers: getApiAuthHeaders(),
      });
      const parsed = await readApiJsonSafe(res);
      if (parsed.serverAvailable && parsed.ok && parsed.data) {
        const data = parsed.data;
        const apiStudents = deduplicateStudents(Array.isArray(data.students) ? data.students : []);
        if (apiStudents.length >= DEFAULT_STUDENTS.length) {
          setStudents(apiStudents);
          localStorage.setItem(STORAGE_KEYS.STUDENTS, JSON.stringify(apiStudents));
          return {
            success: true,
            count: apiStudents.length,
            message: `ลิงก์ข้อมูลนักเรียนจากแอดมิน (${data.adminEmail || 'lukmarn.doloh@bangmaruad.ac.th'}) สำเร็จ ${apiStudents.length} คน`,
          };
        }
      }

      // 4. Fallback to official 587 students database
      setStudents(DEFAULT_STUDENTS);
      localStorage.setItem(STORAGE_KEYS.STUDENTS, JSON.stringify(DEFAULT_STUDENTS));
      return {
        success: true,
        count: DEFAULT_STUDENTS.length,
        message: `โหลดข้อมูลนักเรียนทางการของโรงเรียนครบทั้ง 18 ห้อง สำเร็จ ${DEFAULT_STUDENTS.length} คน`,
      };
    } catch (err: any) {
      setStudents(DEFAULT_STUDENTS);
      localStorage.setItem(STORAGE_KEYS.STUDENTS, JSON.stringify(DEFAULT_STUDENTS));
      return {
        success: true,
        count: DEFAULT_STUDENTS.length,
        message: `โหลดข้อมูลนักเรียนทางการทั้ง 18 ห้อง สำเร็จ ${DEFAULT_STUDENTS.length} คน`,
      };
    }
  };

  // Trigger reactive auto-sync whenever GAS or Sheets is configured and new pending edits/deletes arrive
  useEffect(() => {
    const canSync = isValidGasWebAppUrl(config.gasWebAppUrl) || Boolean(accessToken && config.spreadsheetId);
    if (isOnline && canSync) {
      const hasPendingWork =
        logs.some((l) => !l.syncedToGoogleSheets && !l.isDeleted) ||
        Array.from(deletedTombstonesRef.current.values()).some((t) => !t.sheetDeleted);
      if (!hasPendingWork) return;
      const timer = setTimeout(() => {
        triggerAutoSync();
      }, 1400);
      return () => clearTimeout(timer);
    }
  }, [accessToken, config.spreadsheetId, config.gasWebAppUrl, isOnline, logs, tombstoneVersion]);

  const handleCredentialLogin = async (username: string, password: string) => {
    setAuthErrorMessage(null);
    setIsCredentialLoading(true);
    try {
      let handledByServer = false;
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        });
        const parsed = await readApiJsonSafe(res);
        if (parsed.serverAvailable) {
          const data = parsed.data;
          if (!parsed.ok || !data?.success || !data?.user) {
            throw new Error(data?.message || 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
          }
          handledByServer = true;
          lastServerEtagRef.current = '';
          authTokenRef.current = data.token || null;
          setAuthToken(data.token || null);
          setAuthUser(data.user);
          setTeacherName(data.user.name);
          setCurrentTab(data.user.role === 'homeroom' ? 'dashboard' : 'form');
          ensureCameraPermissionOnce();
          void handleRefreshLogs();
        }
      } catch (err: any) {
        const msg = String(err?.message || '').toLowerCase();
        if (err?.message && !msg.includes('fetch') && !msg.includes('network')) {
          throw err;
        }
      }

      if (!handledByServer) {
        const gasUrl = configRef.current.gasWebAppUrl;
        if (!isValidGasWebAppUrl(gasUrl) || !gasUrl) {
          throw new Error(
            'หน้าเว็บนี้เป็นโหมด Static (ไม่พบเซิร์ฟเวอร์ /api) และยังไม่ได้ตั้งค่า Google Apps Script URL — หากเป็นแอดมิน กรุณากดปุ่ม "เข้าสู่ระบบด้วย @bangmaruad.ac.th" ด้านล่างเพื่อเข้าตั้งค่า Google Apps Script URL หรือใช้งานผ่านลิงก์ระบบหลัก'
          );
        }
        const gasRes = await loginWithCredentialsInGas(gasUrl, { username, password });
        if (!gasRes?.success || !gasRes?.user) {
          throw new Error(gasRes?.error || 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
        }
        if (Array.isArray(gasRes.teachers) && gasRes.teachers.length > 0) {
          setTeachers(deduplicateTeachers(gasRes.teachers));
        }
        setAuthUser(gasRes.user);
        setTeacherName(gasRes.user.name);
        setCurrentTab(gasRes.user.role === 'homeroom' ? 'dashboard' : 'form');
        ensureCameraPermissionOnce();
        void syncFromGas({ full: true, silent: true });
      }
    } catch (err: any) {
      setAuthErrorMessage(err?.message || 'เข้าสู่ระบบไม่สำเร็จ โปรดตรวจสอบชื่อผู้ใช้และรหัสผ่าน');
    } finally {
      setIsCredentialLoading(false);
    }
  };

  const handleClaimAdmin = async (username: string, password: string) => {
    setAuthErrorMessage(null);
    setIsCredentialLoading(true);
    try {
      let handledByServer = false;
      try {
        const res = await fetch('/api/auth/claim-admin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        });
        const parsed = await readApiJsonSafe(res);
        if (parsed.serverAvailable) {
          const data = parsed.data;
          if (!parsed.ok || !data?.success || !data?.user) {
            throw new Error(data?.message || 'ไม่สามารถตั้งค่าบัญชีแอดมินได้');
          }
          handledByServer = true;
          lastServerEtagRef.current = '';
          authTokenRef.current = data.token || null;
          setAuthToken(data.token || null);
          setAuthUser(data.user);
          setTeacherName(data.user.name);
          setAuthStatus((prev) => ({
            hasAdminAccount: true,
            hasEnvAdminBootPassword: prev?.hasEnvAdminBootPassword || false,
            teacherAccountsCount: Math.max(1, prev?.teacherAccountsCount || 1),
            totalTeachers: prev?.totalTeachers || teachersRef.current.length,
            mode: 'server',
          }));
          setCurrentTab('settings');
          ensureCameraPermissionOnce();
          void handleRefreshLogs();
        }
      } catch (err: any) {
        const msg = String(err?.message || '').toLowerCase();
        if (err?.message && !msg.includes('fetch') && !msg.includes('network')) {
          throw err;
        }
      }

      if (!handledByServer) {
        const gasUrl = configRef.current.gasWebAppUrl;
        if (!isValidGasWebAppUrl(gasUrl) || !gasUrl) {
          throw new Error(
            'หน้าเว็บนี้เป็นโหมด Static (ไม่พบเซิร์ฟเวอร์ /api) และยังไม่ได้ตั้งค่า Google Apps Script URL — กรุณาเข้าสู่ระบบด้วย @bangmaruad.ac.th เพื่อตั้งค่า Google Apps Script URL ก่อน'
          );
        }
        const gasRes = await claimAdminInGas(gasUrl, { username, password });
        if (!gasRes?.success || !gasRes?.user) {
          throw new Error(gasRes?.error || 'ไม่สามารถตั้งค่าบัญชีแอดมินได้');
        }
        if (Array.isArray(gasRes.teachers) && gasRes.teachers.length > 0) {
          setTeachers(deduplicateTeachers(gasRes.teachers));
        }
        setAuthUser(gasRes.user);
        setTeacherName(gasRes.user.name);
        setAuthStatus((prev) => ({
          hasAdminAccount: true,
          hasEnvAdminBootPassword: false,
          teacherAccountsCount: 1,
          totalTeachers: prev?.totalTeachers || teachersRef.current.length,
          mode: 'gas',
        }));
        setCurrentTab('settings');
        ensureCameraPermissionOnce();
        void syncFromGas({ full: true, silent: true });
      }
    } catch (err: any) {
      setAuthErrorMessage(err?.message || 'ตั้งค่าบัญชีแอดมินไม่สำเร็จ');
    } finally {
      setIsCredentialLoading(false);
    }
  };

  const handleChangeOwnPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authUser) return;
    setCpError(null);
    setCpSuccess(null);

    if (cpNewPw.length < 6) {
      setCpError('รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร');
      return;
    }
    if (cpNewPw !== cpConfirmPw) {
      setCpError('รหัสผ่านใหม่และการยืนยันรหัสผ่านไม่ตรงกัน');
      return;
    }

    setIsChangingPw(true);
    try {
      let handledByServer = false;
      if (authTokenRef.current) {
        try {
          const res = await fetch('/api/auth/change-password', {
            method: 'POST',
            headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              currentPassword: cpCurrentPw,
              newPassword: cpNewPw,
            }),
          });
          const parsed = await readApiJsonSafe(res);
          if (parsed.serverAvailable) {
            const data = parsed.data;
            if (!parsed.ok || !data?.success) {
              throw new Error(data?.message || 'เปลี่ยนรหัสผ่านไม่สำเร็จ');
            }
            handledByServer = true;
          }
        } catch (err: any) {
          const msg = String(err?.message || '').toLowerCase();
          if (err?.message && !msg.includes('fetch') && !msg.includes('network')) {
            throw err;
          }
        }
      }

      if (!handledByServer) {
        const gasUrl = configRef.current.gasWebAppUrl;
        if (!isValidGasWebAppUrl(gasUrl) || !gasUrl) {
          throw new Error('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์หรือ Google Script URL เพื่อเปลี่ยนรหัสผ่านได้');
        }
        const gasRes = await changeOwnPasswordInGas(gasUrl, {
          username: authUser.username,
          currentPassword: cpCurrentPw,
          newPassword: cpNewPw,
        });
        if (!gasRes?.success) {
          throw new Error(gasRes?.error || 'เปลี่ยนรหัสผ่านไม่สำเร็จ');
        }
      }

      setCpCurrentPw('');
      setCpNewPw('');
      setCpConfirmPw('');
      setCpSuccess('เปลี่ยนรหัสผ่านเรียบร้อยแล้ว และซิงค์ข้อมูลแล้ว');
    } catch (err: any) {
      setCpError(err?.message || 'เกิดข้อผิดพลาดในการเปลี่ยนรหัสผ่าน');
    } finally {
      setIsChangingPw(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setAuthErrorMessage(null);
    try {
      setIsSigningIn(true);
      const res = await googleSignIn({
        forceSelectAccount: !googleUser && !getRememberedAuthUser(),
      });
      if (res) {
        lastInteractiveLoginAtRef.current = Date.now();
        lastSyncedLoginUidRef.current = res.user.uid;
        setGoogleUser(res.user);
        setAccessToken(res.accessToken);
        setAuthErrorMessage(null);
        const resolvedName = resolveThaiTeacherName(res.user, teachersRef.current);
        setTeacherName(resolvedName);
        await exchangeGoogleTokenForSession(res.user, res.accessToken);
        ensureCameraPermissionOnce();
        void syncDatabaseOnLogin(res.user, {
          accessTokenOverride: res.accessToken,
          reason: 'interactive-login',
        });
      }
    } catch (err: any) {
      if (
        err?.code === 'auth/popup-closed-by-user' ||
        err?.code === 'auth/cancelled-popup-request' ||
        err?.message?.includes('popup-closed-by-user')
      ) {
        // User voluntarily closed the login popup
        return;
      }
      console.warn('Sign-in failed:', err);
      setAuthErrorMessage(err.message || 'การเข้าสู่ระบบไม่สำเร็จ โปรดลองอีกครั้ง');
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleLogout = async () => {
    if (authTokenRef.current) {
      fetch('/api/auth/logout', {
        method: 'POST',
        headers: getApiAuthHeaders(),
      }).catch(() => {});
    }
    lastSyncedLoginUidRef.current = null;
    detachFirestoreListeners();
    await fbLogout();
    authTokenRef.current = null;
    authUserRef.current = null;
    setAuthToken(null);
    setAuthUser(null);
    setGoogleUser(null);
    setAccessToken(null);
    setIsAdminUnlocked(false);
    serverLogsRef.current = [];
    hasServerDataRef.current = false;
    gasLogsRef.current = [];
    hasGasDataRef.current = false;
    cloudLogsRef.current = [];
    hasCloudSnapshotRef.current = false;
    lastServerEtagRef.current = '';
    setLogs([]);
    if (configRef.current.requireCredentialLogin !== false) {
      setTeacherName('');
    }
    setCurrentTab('form');
    void refreshAuthStatus();
  };

  // Manual refresh for latest teaching logs & deletion tombstones from Google Apps Script / Firestore / Google Sheet / Server
  const handleRefreshLogs = async () => {
    const gasUrl = configRef.current.gasWebAppUrl;
    const hasGasApi = isValidGasWebAppUrl(gasUrl);
    const [gasResult, cloudResult, serverResult, sheetResult] = await Promise.allSettled([
      hasGasApi && gasUrl ? fetchAllFromGas(gasUrl) : Promise.resolve(null),
      configRef.current.disableFirestore
        ? Promise.resolve(null)
        : fetchTeachingLogsAndTombstonesFromFirestore(firestoreLogScopeRef.current),
      fetch('/api/app-data', { headers: getApiAuthHeaders() }).then(async (r) => {
        const parsed = await readApiJsonSafe(r);
        return parsed.serverAvailable && parsed.ok ? parsed.data : null;
      }),
      !hasGasApi && accessToken && configRef.current.spreadsheetId
        ? fetchTeachingLogsFromSheet(
            accessToken,
            configRef.current.spreadsheetId,
            configRef.current.sheetName || 'บันทึกการสอน',
            { classrooms, periods, students }
          )
        : Promise.resolve(null),
    ]);

    if (gasResult.status === 'fulfilled' && gasResult.value) {
      applyGasFullData(gasResult.value);
    }
    if (cloudResult.status === 'fulfilled' && cloudResult.value) {
      hasCloudSnapshotRef.current = true;
      cloudLogsRef.current = cloudResult.value.activeLogs;
      ingestIncomingTombstones(cloudResult.value.tombstones);
    }
    if (serverResult.status === 'fulfilled' && serverResult.value) {
      applyServerAppData(serverResult.value);
    }
    if (sheetResult.status === 'fulfilled' && Array.isArray(sheetResult.value)) {
      hasSheetDataRef.current = true;
      sheetLogsRef.current = sheetResult.value;
    }

    reconcileLogsState();
  };

  // Log operations (immediate GAS Web App or Google Sheet upsert/update, Firestore persistence if enabled, and server backup)
  const handleSaveLog = async (newLog: TeachingLog) => {
    const nowIso = new Date().toISOString();
    const stampedLog: TeachingLog = {
      ...stripTombstoneFields(newLog),
      updatedAt: newLog.updatedAt || newLog.createdAt || nowIso,
    };

    if (deletedTombstonesRef.current.has(stampedLog.id)) {
      deletedTombstonesRef.current.delete(stampedLog.id);
      persistTombstones();
    }
    pendingLocalUpsertsRef.current.set(stampedLog.id, stampedLog);
    persistPendingUpserts();
    reconcileLogsState();

    // 1. Save to Firestore (automatically skipped when disableFirestore is enabled)
    const firestoreSavePromise = saveTeachingLogToFirestore(stampedLog).catch((err) => {
      console.warn('Failed to save log to Firestore:', err);
      return false;
    });

    // 2. Backup to central server
    if (authTokenRef.current) {
      fetch('/api/logs', {
        method: 'POST',
        headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(stampedLog),
      }).catch((err) => console.warn('Failed to post log to server:', err));
    }

    const savedToFirestore = await firestoreSavePromise;
    if (savedToFirestore && hasCloudSnapshotRef.current) {
      pendingLocalUpsertsRef.current.delete(stampedLog.id);
      persistPendingUpserts();
    }

    // 3. Immediate sync via Google Apps Script Web App (no OAuth token needed) or Sheets API
    const gasUrl = configRef.current.gasWebAppUrl;
    const hasGasApi = isValidGasWebAppUrl(gasUrl);

    if (!stampedLog.syncedToGoogleSheets && hasGasApi && gasUrl) {
      try {
        await saveTeachingLogToGas(gasUrl, stampedLog);
        const syncedLog: TeachingLog = { ...stampedLog, syncedToGoogleSheets: true };
        gasLogsRef.current = [
          syncedLog,
          ...gasLogsRef.current.filter((l) => l.id !== syncedLog.id),
        ];
        hasGasDataRef.current = true;
        pendingLocalUpsertsRef.current.delete(syncedLog.id);
        persistPendingUpserts();
        reconcileLogsState();
        if (authTokenRef.current) {
          fetch(`/api/logs/${syncedLog.id}`, {
            method: 'PUT',
            headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ syncedToGoogleSheets: true, updatedAt: syncedLog.updatedAt }),
          }).catch(() => {});
        }
        return;
      } catch (err) {
        console.warn('GAS sync in handleSaveLog failed (queued for auto-retry):', err);
      }
    }

    if (!stampedLog.syncedToGoogleSheets && accessToken && config.spreadsheetId) {
      try {
        await updateTeachingLogInSheet(
          accessToken,
          config.spreadsheetId,
          stampedLog,
          config.sheetName || 'บันทึกการสอน'
        );
        const syncedLog: TeachingLog = {
          ...stampedLog,
          syncedToGoogleSheets: true,
        };
        pendingLocalUpsertsRef.current.set(syncedLog.id, syncedLog);
        persistPendingUpserts();
        reconcileLogsState();
        await updateLogSyncStatusInFirestore(syncedLog.id, true);
        if (savedToFirestore && hasCloudSnapshotRef.current) {
          pendingLocalUpsertsRef.current.delete(syncedLog.id);
          persistPendingUpserts();
        }
        if (authTokenRef.current) {
          fetch(`/api/logs/${syncedLog.id}`, {
            method: 'PUT',
            headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ syncedToGoogleSheets: true, updatedAt: syncedLog.updatedAt }),
          }).catch(() => {});
        }
      } catch (err: any) {
        console.warn('Direct sheet sync in handleSaveLog failed (queued for auto-retry):', err);
        if (err?.status === 401 || err?.status === 403) {
          sheetAuthErrorCacheRef.current.set(
            `upsert:${stampedLog.id}`,
            stampedLog.updatedAt || stampedLog.createdAt || ''
          );
        }
      }
    }
  };

  const handleUpdateLog = async (
    updatedLog: TeachingLog,
    options?: { skipSheetSync?: boolean }
  ): Promise<{ sheetSynced: boolean; sheetError?: string }> => {
    const previousClassroomName = logs.find((l) => l.id === updatedLog.id)?.classroomName;
    const nowIso = new Date().toISOString();
    const stampedLog: TeachingLog = {
      ...stripTombstoneFields(updatedLog),
      updatedAt: updatedLog.updatedAt || nowIso,
      syncedToGoogleSheets: options?.skipSheetSync ? Boolean(updatedLog.syncedToGoogleSheets) : false,
    };

    if (deletedTombstonesRef.current.has(stampedLog.id)) {
      deletedTombstonesRef.current.delete(stampedLog.id);
      persistTombstones();
    }
    pendingLocalUpsertsRef.current.set(stampedLog.id, stampedLog);
    persistPendingUpserts();
    reconcileLogsState();

    // 1. Update in Firestore (skipped if disableFirestore)
    const firestoreSavePromise = saveTeachingLogToFirestore(stampedLog).catch((err) => {
      console.warn('Failed to update log in Firestore:', err);
      return false;
    });

    // 2. Update/upsert on central server
    if (authTokenRef.current) {
      fetch(`/api/logs/${stampedLog.id}`, {
        method: 'PUT',
        headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(stampedLog),
      }).catch((err) => console.warn('Failed to update log on server:', err));
    }

    const updatedInFirestore = await firestoreSavePromise;
    if (updatedInFirestore && hasCloudSnapshotRef.current) {
      pendingLocalUpsertsRef.current.delete(stampedLog.id);
      persistPendingUpserts();
    }

    if (options?.skipSheetSync) {
      return { sheetSynced: Boolean(stampedLog.syncedToGoogleSheets) };
    }

    // 3. Update existing row via GAS Web App (priority) or Sheets API
    const gasUrl = configRef.current.gasWebAppUrl;
    if (isValidGasWebAppUrl(gasUrl) && gasUrl) {
      try {
        await saveTeachingLogToGas(gasUrl, stampedLog, { previousClassroomName });
        const syncedLog: TeachingLog = { ...stampedLog, syncedToGoogleSheets: true };
        gasLogsRef.current = [
          syncedLog,
          ...gasLogsRef.current.filter((l) => l.id !== syncedLog.id),
        ];
        hasGasDataRef.current = true;
        pendingLocalUpsertsRef.current.delete(syncedLog.id);
        persistPendingUpserts();
        reconcileLogsState();
        if (authTokenRef.current) {
          fetch(`/api/logs/${syncedLog.id}`, {
            method: 'PUT',
            headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ syncedToGoogleSheets: true, updatedAt: syncedLog.updatedAt }),
          }).catch(() => {});
        }
        return { sheetSynced: true };
      } catch (err: any) {
        console.warn('GAS update failed (queued for auto-sync):', err);
        if (!accessToken || !config.spreadsheetId) {
          return { sheetSynced: false, sheetError: err?.message };
        }
      }
    }

    if (accessToken && config.spreadsheetId) {
      try {
        await updateTeachingLogInSheet(
          accessToken,
          config.spreadsheetId,
          stampedLog,
          config.sheetName || 'บันทึกการสอน',
          { previousClassroomName }
        );
        const syncedLog: TeachingLog = {
          ...stampedLog,
          syncedToGoogleSheets: true,
        };
        pendingLocalUpsertsRef.current.set(syncedLog.id, syncedLog);
        persistPendingUpserts();
        reconcileLogsState();
        await updateLogSyncStatusInFirestore(syncedLog.id, true);
        if (updatedInFirestore && hasCloudSnapshotRef.current) {
          pendingLocalUpsertsRef.current.delete(syncedLog.id);
          persistPendingUpserts();
        }
        if (authTokenRef.current) {
          fetch(`/api/logs/${syncedLog.id}`, {
            method: 'PUT',
            headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ syncedToGoogleSheets: true, updatedAt: syncedLog.updatedAt }),
          }).catch(() => {});
        }
        return { sheetSynced: true };
      } catch (err: any) {
        console.warn('Failed to update row in central Google Sheet (queued for Admin auto-sync):', err);
        if (err?.status === 401 || err?.status === 403) {
          sheetAuthErrorCacheRef.current.set(
            `upsert:${stampedLog.id}`,
            stampedLog.updatedAt || stampedLog.createdAt || ''
          );
        }
        return { sheetSynced: false, sheetError: err?.message };
      }
    }

    return { sheetSynced: false };
  };

  const handleDeleteLog = async (
    id: string
  ): Promise<{ sheetDeleted: boolean; queuedForAdmin: boolean }> => {
    const targetClassroomName = logs.find((l) => l.id === id)?.classroomName;
    const nowIso = new Date().toISOString();
    deletedTombstonesRef.current.set(id, {
      id,
      deletedAt: nowIso,
      sheetDeleted: false,
      classroomName: targetClassroomName,
    });
    pendingLocalUpsertsRef.current.delete(id);
    gasLogsRef.current = gasLogsRef.current.filter((l) => l.id !== id);
    persistPendingUpserts();
    persistTombstones();
    reconcileLogsState();

    // 1. Mark deleted tombstone in Firestore (skipped when disabled)
    await markTeachingLogDeletedInFirestore(id, true).catch((err) =>
      console.warn('Failed to mark tombstone in Firestore:', err)
    );

    // 2. Delete on central server (records deletion tombstone too)
    if (authTokenRef.current) {
      fetch(`/api/logs/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getApiAuthHeaders(),
      }).catch((err) => console.warn('Failed to delete log on server:', err));
    }

    // 3. Delete immediately via GAS Web App if configured
    const gasUrl = configRef.current.gasWebAppUrl;
    if (isValidGasWebAppUrl(gasUrl) && gasUrl) {
      try {
        const res = await deleteTeachingLogInGas(gasUrl, id, targetClassroomName);
        if (res?.success) {
          deletedTombstonesRef.current.set(id, {
            id,
            deletedAt: nowIso,
            sheetDeleted: true,
            classroomName: targetClassroomName,
          });
          persistTombstones();
          if (authTokenRef.current) {
            fetch('/api/deleted-logs/ack', {
              method: 'POST',
              headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
              body: JSON.stringify({ ids: [id] }),
            }).catch(() => {});
          }
          return { sheetDeleted: true, queuedForAdmin: false };
        }
      } catch (err) {
        console.warn('GAS delete failed (queued for auto-sync):', err);
      }
    }

    // 4. Delete matching row(s) from central Google Sheet immediately if possible
    if (accessToken && config.spreadsheetId) {
      try {
        const deleted = await deleteTeachingLogFromSheet(
          accessToken,
          config.spreadsheetId,
          id,
          config.sheetName || 'บันทึกการสอน',
          { classroomName: targetClassroomName }
        );
        if (deleted) {
          deletedTombstonesRef.current.set(id, {
            id,
            deletedAt: nowIso,
            sheetDeleted: true,
            classroomName: targetClassroomName,
          });
          persistTombstones();
          if (authTokenRef.current) {
            fetch('/api/deleted-logs/ack', {
              method: 'POST',
              headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
              body: JSON.stringify({ ids: [id] }),
            }).catch(() => {});
          }
          await deleteTeachingLogFromFirestore(id);
          return { sheetDeleted: true, queuedForAdmin: false };
        }
      } catch (err: any) {
        console.warn('Direct Sheet delete failed (queued for Admin auto-sync):', err);
        if (err?.status === 401 || err?.status === 403) {
          sheetAuthErrorCacheRef.current.set(`delete:${id}`, nowIso);
        }
      }
    }

    return { sheetDeleted: false, queuedForAdmin: true };
  };

  const handleUpdateConfig = (
    partial: Partial<AppConfig>,
    options?: { skipGasSync?: boolean }
  ) => {
    if (partial.disableFirestore !== undefined) {
      setFirestoreDisabled(Boolean(partial.disableFirestore));
      if (partial.disableFirestore) {
        detachFirestoreListeners();
      }
    }
    const nextConfig = { ...configRef.current, ...partial };
    setConfig((prev) => ({ ...prev, ...partial }));

    if (!nextConfig.disableFirestore) {
      saveSchoolConfigToFirestore(partial).catch((err) =>
        console.warn('Failed to save config to Firestore:', err)
      );
    }

    if (!options?.skipGasSync && isValidGasWebAppUrl(nextConfig.gasWebAppUrl) && nextConfig.gasWebAppUrl) {
      saveConfigToGas(nextConfig.gasWebAppUrl, partial).catch((err) =>
        console.warn('Failed to save config to GAS:', err)
      );
    }

    if (authTokenRef.current) {
      fetch('/api/config', {
        method: 'POST',
        headers: getApiAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(partial),
      }).catch((err) => console.warn('Failed to update config on server:', err));
    }
  };

  // Authentication Gate (Credential login enabled by default; optional Google login enforcement)
  const needsLogin =
    (config.requireCredentialLogin !== false && !authUser) ||
    (Boolean(config.requireGoogleLogin) && !googleUser);

  if (needsLogin) {
    return (
      <>
        <SecureTeacherLogin
          authStatus={authStatus}
          teachers={teachers}
          onCredentialLogin={handleCredentialLogin}
          onClaimAdmin={handleClaimAdmin}
          onSignIn={handleGoogleSignIn}
          isLoading={isSigningIn || isCredentialLoading}
          errorMessage={authErrorMessage}
          onClearError={() => setAuthErrorMessage(null)}
          schoolName={config.schoolName}
          subDistrict={config.subDistrict}
          developerName={config.developerName}
          spreadsheetId={config.spreadsheetId}
          gasWebAppUrl={config.gasWebAppUrl}
          onOpenQrModal={() => setQrModalOpen(true)}
        />
        {qrModalOpen && (
          <ShareQrModal
            isOpen={qrModalOpen}
            onClose={() => setQrModalOpen(false)}
            schoolName={config.schoolName}
            gasWebAppUrl={config.gasWebAppUrl}
          />
        )}
      </>
    );
  }

  const unsyncedTotal = logs.filter((l) => !l.syncedToGoogleSheets).length;
  const tabFallback = (
    <div className="flex items-center justify-center py-16 text-slate-500 gap-2 text-sm font-medium">
      <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
      <span>กำลังเปิดหน้าจอ...</span>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-100/70 text-slate-900 font-sans antialiased flex flex-col selection:bg-blue-500 selection:text-white">
      {/* Top Navbar */}
      <Navbar
        currentTab={currentTab}
        setCurrentTab={setCurrentTab}
        googleUser={googleUser}
        authUser={authUser}
        userRole={userRole}
        homeroomClassName={effectiveHomeroomClassName}
        onLogout={handleLogout}
        onGoogleSignIn={handleGoogleSignIn}
        onOpenChangePassword={() => {
          setCpCurrentPw('');
          setCpNewPw('');
          setCpConfirmPw('');
          setCpError(null);
          setCpSuccess(null);
          setCpShowPw(false);
          setChangePwModalOpen(true);
        }}
        config={config}
        isAdminUnlocked={isAdminUnlocked}
        setIsAdminUnlocked={setIsAdminUnlocked}
        onOpenQrModal={() => setQrModalOpen(true)}
        isHomeroomTeacher={effectiveIsHomeroomTeacher}
        teacherName={teacherName}
      />

      {/* Online / Offline / Auto-Sync Status Bar */}
      <div className="bg-slate-900 text-white text-[11px] px-3 py-1 flex items-center justify-between border-b border-slate-800">
        <div className="max-w-4xl mx-auto w-full flex items-center justify-between">
          <div className="flex items-center gap-2">
            {isOnline ? (
              <span className="flex items-center gap-1 text-emerald-400 font-semibold">
                <Wifi className="w-3.5 h-3.5" />
                <span>ออนไลน์ (ซิงค์อัตโนมัติเปิดใช้งาน)</span>
              </span>
            ) : (
              <span className="flex items-center gap-1 text-amber-400 font-semibold animate-pulse">
                <WifiOff className="w-3.5 h-3.5" />
                <span>ออฟไลน์ (บันทึกลงเครื่อง จะซิงค์อัตโนมัติเมื่อต่อเน็ต)</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {isValidGasWebAppUrl(config.gasWebAppUrl) && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-600/90 text-white font-semibold">
                <span>Google Script ฟรี 100%</span>
              </span>
            )}
            {!isValidGasWebAppUrl(config.gasWebAppUrl) && !accessToken && config.spreadsheetId && (
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={isSigningIn}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-500 text-white font-semibold transition cursor-pointer disabled:opacity-60"
              >
                <CloudUpload className="w-3 h-3" />
                <span>เชื่อม Google Sheet</span>
              </button>
            )}
            {unsyncedTotal > 0 ? (
              <button
                type="button"
                onClick={() => void triggerAutoSync()}
                className="text-amber-300 hover:text-amber-200 font-medium underline cursor-pointer"
              >
                รอซิงค์อัตโนมัติ: {unsyncedTotal} คาบ (กดซิงค์)
              </button>
            ) : (
              <span className="text-slate-400 hidden sm:inline">
                {config.disableFirestore
                  ? 'ข้อมูลซิงค์กับ Google Sheet แล้ว'
                  : 'ข้อมูลทุกคาบซิงค์กับคลาวด์แล้ว'}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* FREE GOOGLE SHEET FALLBACK / FIRESTORE QUOTA BANNER (Admin only, when Firestore is active) */}
      {isAdmin && firestoreQuotaStatus.exhausted && !config.disableFirestore && (
        <div className="bg-amber-50 border-b border-amber-300 text-amber-950 text-xs px-3 py-2.5">
          <div className="max-w-4xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
              <div className="leading-snug">
                <span className="font-bold">
                  ทำงานในโหมดประหยัด / ดึงข้อมูลจาก Google Sheet ฟรี (โควตาอ่านฟรี Firestore รายวันครบชั่วคราว)
                </span>
                <span className="block text-[11px] text-amber-800">
                  {accessToken && config.spreadsheetId
                    ? 'ครูยังบันทึกได้ฟรีตามปกติ • ระบบกำลังดึงข้อมูลล่าสุดจาก Google Sheet มาแสดงบนแดชบอร์ดให้อัตโนมัติฟรี 100% (Firestore จะรีเซ็ตโควตาฟรีใหม่ในวันถัดไป)'
                    : 'ครูยังบันทึกข้อมูลได้ตามปกติ • กรุณากด "เชื่อม Google Sheet เพื่อดูข้อมูลฟรี" เพื่อดึงรายการล่าสุดทั้งหมดจาก Google Sheet มาแสดงบนแดชบอร์ดฟรี'}
                </span>
              </div>
            </div>
            <div className="flex items-center flex-wrap gap-2 flex-shrink-0">
              {!accessToken && config.spreadsheetId ? (
                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  disabled={isSigningIn}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-lg text-[11px] transition cursor-pointer disabled:opacity-60"
                >
                  <CloudUpload className="w-3 h-3" />
                  <span>เชื่อม Google Sheet เพื่อดูข้อมูลฟรี</span>
                </button>
              ) : accessToken && config.spreadsheetId ? (
                <button
                  type="button"
                  onClick={() => void handleRefreshLogs()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-lg text-[11px] transition cursor-pointer"
                >
                  <CloudUpload className="w-3 h-3" />
                  <span>ดึงข้อมูลจาก Google Sheet ฟรี</span>
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  attachFirestoreListeners(true);
                  void handleRefreshLogs();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-amber-100 text-amber-800 border border-amber-300 font-bold rounded-lg text-[11px] transition cursor-pointer"
              >
                <span>ลองเชื่อมต่อใหม่</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* NEW SYSTEM UPGRADE BANNER */}
      {hasNewVersion && (
        <div className="bg-gradient-to-r from-emerald-600 to-teal-600 text-white text-xs px-3 py-2 border-b border-emerald-700">
          <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">
              ✨ ระบบมีการอัปเดตเวอร์ชันใหม่เรียบร้อยแล้ว (ข้อมูลที่บันทึกไว้ไม่สูญหาย)
            </span>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-3 py-1 bg-white text-emerald-700 hover:bg-emerald-50 font-bold rounded-lg shadow-xs transition cursor-pointer"
            >
              รีเฟรชเพื่อรับอัปเดตทันที
            </button>
          </div>
        </div>
      )}

      {/* FLOATING AUTO-SYNC TOAST NOTIFICATION */}
      {autoSyncState.message && (
        <div className="fixed top-14 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-2xl shadow-xl flex items-center gap-2 text-xs font-bold text-white transition-all transform animate-bounce duration-300 max-w-md bg-gradient-to-r from-blue-700 via-indigo-700 to-purple-700 border border-white/20">
          {autoSyncState.isSyncing ? (
            <Loader2 className="w-4 h-4 animate-spin text-white flex-shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-300 flex-shrink-0" />
          )}
          <span>{autoSyncState.message}</span>
        </div>
      )}

      {/* Main Container */}
      <main className="flex-1 w-full max-w-4xl mx-auto px-3 sm:px-4 pt-4">
        <ChunkErrorBoundary key={currentTab}>
          <Suspense fallback={tabFallback}>
          {currentTab === 'form' && (
            <TeacherLogForm
              periods={periods}
              subjects={subjects}
              classrooms={classrooms}
              students={students}
              teachers={teachers}
              config={config}
              onUpdateConfig={handleUpdateConfig}
              onSaveLog={handleSaveLog}
              teacherName={teacherName}
              onChangeTeacherName={setTeacherName}
              googleUser={googleUser}
              accessToken={accessToken}
              authToken={authToken}
              isTeacherIdentityLocked={isTeacherIdentityLocked}
              loggedInRole={userRole}
              onGoogleSignIn={handleGoogleSignIn}
              isSigningIn={isSigningIn}
              onSyncStudentsFromAdmin={handleSyncStudentsFromAdmin}
            />
          )}

          {currentTab === 'history' && (
            <TeacherLogHistory
              logs={logs}
              config={config}
              periods={periods}
              students={students}
              subjects={subjects}
              teachers={teachers}
              classrooms={classrooms}
              accessToken={accessToken}
              currentTeacherName={teacherName}
              isAdmin={isAdmin}
              onUpdateLog={handleUpdateLog}
              onDeleteLog={handleDeleteLog}
              onGoToForm={() => setCurrentTab('form')}
            />
          )}

          {currentTab === 'dashboard' && (isAdmin || effectiveIsHomeroomTeacher) && (
            <AdminDashboard
              logs={logs}
              classrooms={classrooms}
              subjects={subjects}
              periods={periods}
              teachers={teachers}
              config={config}
              accessToken={accessToken}
              isAdmin={isAdmin}
              isHomeroomTeacher={effectiveIsHomeroomTeacher}
              homeroomClassroomId={effectiveHomeroomClassroomId}
              currentTeacherName={teacherName}
              onUpdateLog={handleUpdateLog}
              onDeleteLog={handleDeleteLog}
              onRefreshLogs={handleRefreshLogs}
              onGoogleSignIn={handleGoogleSignIn}
              firestoreQuotaExhausted={firestoreQuotaStatus.exhausted}
            />
          )}

          {currentTab === 'settings' && isAdmin && (
            <AdminSettings
              classrooms={classrooms}
              setClassrooms={setClassrooms}
              students={students}
              setStudents={setStudents}
              teachers={teachers}
              setTeachers={setTeachers}
              subjects={subjects}
              setSubjects={setSubjects}
              periods={periods}
              setPeriods={setPeriods}
              config={config}
              setConfig={setConfig}
              onUpdateConfig={handleUpdateConfig}
              onClearAllLogsState={(clearedAtIso: string) => {
                applyClearTimestamp(clearedAtIso);
                reconcileLogsState();
              }}
              onApplyGasPull={(gasData) => applyGasFullData(gasData, { forceReplaceRosters: true })}
              logs={logs}
              setLogs={setLogs}
              accessToken={accessToken}
              authToken={authToken}
              onGoogleSignIn={handleGoogleSignIn}
            />
          )}
        </Suspense>
        </ChunkErrorBoundary>
      </main>

      {/* Self-Service Change Password Modal */}
      {changePwModalOpen && authUser && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-sm rounded-3xl p-5 sm:p-6 shadow-2xl space-y-4 border border-slate-200">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
                  <KeyRound className="w-4 h-4 text-blue-600" />
                  <span>เปลี่ยนรหัสผ่านของคุณครู</span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  @{authUser.username} • {authUser.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setChangePwModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {cpError && (
              <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl font-medium">
                {cpError}
              </div>
            )}
            {cpSuccess && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs rounded-xl font-semibold">
                {cpSuccess}
              </div>
            )}

            <form onSubmit={handleChangeOwnPasswordSubmit} className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">รหัสผ่านเดิม:</label>
                <input
                  type={cpShowPw ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={cpCurrentPw}
                  onChange={(e) => setCpCurrentPw(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 font-mono"
                  required
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">รหัสผ่านใหม่ (อย่างน้อย 6 ตัวอักษร):</label>
                <div className="relative">
                  <input
                    type={cpShowPw ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={cpNewPw}
                    onChange={(e) => setCpNewPw(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-3 pr-10 py-2 font-mono"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setCpShowPw((p) => !p)}
                    className="p-1 text-slate-400 hover:text-slate-600 absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                  >
                    {cpShowPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">ยืนยันรหัสผ่านใหม่อีกครั้ง:</label>
                <input
                  type={cpShowPw ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={cpConfirmPw}
                  onChange={(e) => setCpConfirmPw(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 font-mono"
                  required
                />
              </div>

              <div className="flex gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setChangePwModalOpen(false)}
                  className="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold cursor-pointer"
                >
                  ปิด
                </button>
                <button
                  type="submit"
                  disabled={isChangingPw}
                  className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold shadow-sm cursor-pointer disabled:opacity-60"
                >
                  {isChangingPw ? 'กำลังบันทึก...' : 'เปลี่ยนรหัสผ่าน'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Share / QR Code Modal */}
      {qrModalOpen && (
        <ShareQrModal
          isOpen={qrModalOpen}
          onClose={() => setQrModalOpen(false)}
          schoolName={config.schoolName}
          gasWebAppUrl={config.gasWebAppUrl}
        />
      )}
    </div>
  );
}
