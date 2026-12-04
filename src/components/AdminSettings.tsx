import React, { useState, useRef, useEffect } from 'react';
import {
  Settings,
  Users,
  BookOpen,
  Clock,
  FileSpreadsheet,
  Plus,
  Trash2,
  CheckCircle2,
  ExternalLink,
  Shield,
  School,
  Upload,
  FileText,
  UserCheck,
  Download,
  Database,
  RefreshCw,
  AlertTriangle,
  RotateCcw,
  X,
  AlertCircle,
  FileX2,
  ArrowDownAZ,
  ListOrdered,
  Code2,
  Copy,
  FileCode2,
  PenTool,
  Link2,
  Power,
  KeyRound,
  Lock,
  Edit3,
  Eye,
  EyeOff,
} from 'lucide-react';
import schoolLogo from '../assets/school_logo.jpg';
import signatureLukmarn from '../assets/signature_lukmarn.png';
import { Classroom, Student, Teacher, Period, AppConfig, TeachingLog, TeacherRole } from '../types';
import {
  createNewSpreadsheet,
  clearTeachingLogsInSheet,
  distributeLogsAcrossClassroomSheets,
} from '../services/googleSheets';
import {
  saveStudentsToFirestore,
  saveSchoolConfigToFirestore,
  saveTeachersToFirestore,
  clearAllTeachingLogsFromFirestore,
  clearAllStudentsFromFirestore,
} from '../services/firestoreSync';
import {
  GasAllDataResponse,
  GasTeacherCredentialEntry,
  isValidGasWebAppUrl,
  normalizeGasWebAppUrl,
  testGasConnection,
  fetchAllFromGas,
  syncAllToGas,
  saveStudentsToGas,
  saveTeachersToGas,
  saveConfigToGas,
  clearLogsInGas,
  hashPasswordGs2Client,
  saveTeacherCredentialsBatchToGas,
} from '../services/gasSheetsSync';
import {
  DEFAULT_STUDENTS,
  DEFAULT_TEACHERS,
  DEFAULT_SUBJECTS,
  SUBJECTS_SCHEMA_VERSION,
  deduplicateStudents,
  sortClassroomStudents,
  stripStudentTitlePrefix,
  deriveDefaultTeacherUsername,
  resolveTeacherRole,
  StudentSortBy,
} from '../data/initialData';
import { readApiJsonSafe } from '../utils/safeApiJson';

interface AdminSettingsProps {
  classrooms: Classroom[];
  setClassrooms: React.Dispatch<React.SetStateAction<Classroom[]>>;
  students: Student[];
  setStudents: React.Dispatch<React.SetStateAction<Student[]>>;
  teachers: Teacher[];
  setTeachers: React.Dispatch<React.SetStateAction<Teacher[]>>;
  subjects: string[];
  setSubjects: React.Dispatch<React.SetStateAction<string[]>>;
  periods: Period[];
  setPeriods: React.Dispatch<React.SetStateAction<Period[]>>;
  config: AppConfig;
  setConfig: React.Dispatch<React.SetStateAction<AppConfig>>;
  onUpdateConfig?: (partial: Partial<AppConfig>, options?: { skipGasSync?: boolean }) => void;
  onClearAllLogsState?: (clearedAtIso: string) => void;
  onApplyGasPull?: (data: GasAllDataResponse) => void;
  logs?: TeachingLog[];
  setLogs?: React.Dispatch<React.SetStateAction<TeachingLog[]>>;
  accessToken: string | null;
  authToken?: string | null;
  onGoogleSignIn: () => Promise<void>;
}

export const AdminSettings: React.FC<AdminSettingsProps> = ({
  classrooms,
  setClassrooms,
  students,
  setStudents,
  teachers,
  setTeachers,
  subjects,
  setSubjects,
  periods,
  setPeriods,
  config,
  setConfig,
  onUpdateConfig,
  onClearAllLogsState,
  onApplyGasPull,
  logs = [],
  setLogs,
  accessToken,
  authToken,
  onGoogleSignIn,
}) => {
  const getAuthHeaders = (includeJson = true): Record<string, string> => ({
    ...(includeJson ? { 'Content-Type': 'application/json' } : {}),
    ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
  });

  const [activeTab, setActiveTab] = useState<
    'students' | 'teachers' | 'subjects' | 'periods' | 'sheets' | 'school' | 'backup'
  >('students');

  // Selected classroom for student management (default to first room ป.1/1)
  const [selectedClassId, setSelectedClassId] = useState<string>(classrooms[0]?.id || 'p1_1');
  const [studentSortBy, setStudentSortBy] = useState<StudentSortBy>('code');

  // Single student input
  const [newStudentCode, setNewStudentCode] = useState<string>('');
  const [newStudentName, setNewStudentName] = useState<string>('');

  // Bulk add students textarea
  const [bulkStudentsText, setBulkStudentsText] = useState<string>('');

  // Single teacher input
  const [newTeacherName, setNewTeacherName] = useState<string>('');
  const [newTeacherEmail, setNewTeacherEmail] = useState<string>('');
  const [newTeacherHomeroom, setNewTeacherHomeroom] = useState<string>(''); // Classroom ID or empty
  const [teacherSearch, setTeacherSearch] = useState<string>('');
  const [teacherFilterMode, setTeacherFilterMode] = useState<'all' | 'homeroom'>('all');
  const [uploadingSigTeacherId, setUploadingSigTeacherId] = useState<string | null>(null);

  // Teacher Credential & Role Management State
  const [isManagingCredentials, setIsManagingCredentials] = useState<boolean>(false);
  const [issuedCredentialsModal, setIssuedCredentialsModal] = useState<Array<{
    id: string;
    name: string;
    username: string;
    password: string;
    role: TeacherRole;
    homeroomClassName?: string;
  }> | null>(null);
  const [credEditTeacher, setCredEditTeacher] = useState<Teacher | null>(null);
  const [credEditUsername, setCredEditUsername] = useState<string>('');
  const [credEditRole, setCredEditRole] = useState<TeacherRole>('teacher');
  const [credEditHomeroomId, setCredEditHomeroomId] = useState<string>('');
  const [credEditPassword, setCredEditPassword] = useState<string>('');
  const [credShowPassword, setCredShowPassword] = useState<boolean>(false);
  const [credEditError, setCredEditError] = useState<string | null>(null);
  const [isSavingCredEdit, setIsSavingCredEdit] = useState<boolean>(false);

  // Add new subject
  const [newSubjectName, setNewSubjectName] = useState<string>('');

  // Google Sheet creation state
  const [isCreatingSheet, setIsCreatingSheet] = useState<boolean>(false);
  const [isDistributingSheets, setIsDistributingSheets] = useState<boolean>(false);
  const [sheetProgressMsg, setSheetProgressMsg] = useState<string | null>(null);
  const [sheetSuccessMessage, setSheetSuccessMessage] = useState<string | null>(null);
  const [isExportingGas, setIsExportingGas] = useState<boolean>(false);
  const [isSyncingToCloud, setIsSyncingToCloud] = useState<boolean>(false);

  // Google Apps Script Web App connection state
  const [gasUrlInput, setGasUrlInput] = useState<string>(config.gasWebAppUrl || '');
  const [isTestingGas, setIsTestingGas] = useState<boolean>(false);
  const [isPushingAllGas, setIsPushingAllGas] = useState<boolean>(false);
  const [isPullingAllGas, setIsPullingAllGas] = useState<boolean>(false);
  const [gasStatusInfo, setGasStatusInfo] = useState<{
    ok: boolean;
    message: string;
    spreadsheetUrl?: string;
    countsText?: string;
  } | null>(null);

  useEffect(() => {
    setGasUrlInput(config.gasWebAppUrl || '');
  }, [config.gasWebAppUrl]);

  const activeGasUrl = normalizeGasWebAppUrl(gasUrlInput || config.gasWebAppUrl);
  const isGasConfigured = isValidGasWebAppUrl(config.gasWebAppUrl);

  // In-app Confirmation Modal State (Avoids iframe window.confirm block)
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    description: string;
    confirmText: string;
    onConfirm: () => void;
    isDanger?: boolean;
  }>({
    isOpen: false,
    title: '',
    description: '',
    confirmText: 'ยืนยัน',
    onConfirm: () => {},
  });

  // In-app Toast message (Avoids iframe window.alert block)
  const [toastNotification, setToastNotification] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);

  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToastNotification({ message, type });
    setTimeout(() => setToastNotification(null), 4500);
  };

  const studentFileInputRef = useRef<HTMLInputElement | null>(null);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);
  const teacherSigInputRef = useRef<HTMLInputElement | null>(null);
  const uploadingSigTeacherIdRef = useRef<string | null>(null);

  // Filter & sort students by selected classroom
  const currentClassStudents = students.filter((s) => s.classroomId === selectedClassId);
  const sortedClassStudents = sortClassroomStudents(currentClassStudents, studentSortBy);
  const currentClass = classrooms.find((c) => c.id === selectedClassId) || classrooms[0];

  // Add single student (with duplicate check)
  const handleAddStudent = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStudentName.trim() || !selectedClassId) return;

    const cleanName = newStudentName.trim().replace(/\s+/g, ' ');
    const baseNew = stripStudentTitlePrefix(cleanName).toLowerCase();
    const isDuplicate = currentClassStudents.some(
      (s) => stripStudentTitlePrefix(s.name).toLowerCase() === baseNew
    );

    if (isDuplicate) {
      showToast(`มีรายชื่อ "${cleanName}" อยู่ในห้อง ${currentClass?.name} แล้ว (ตัดชื่อซ้ำอัตโนมัติ)`, 'error');
      return;
    }

    const student: Student = {
      id: `s_manual_${Date.now()}-${Math.random().toString(36).substring(2, 5)}`,
      code: newStudentCode.trim() || String(currentClassStudents.length + 1).padStart(2, '0'),
      name: cleanName,
      classroomId: selectedClassId,
    };

    const nextStudents = deduplicateStudents([...students, student]);
    setStudents(nextStudents);
    if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
      saveStudentsToGas(config.gasWebAppUrl!, nextStudents).catch(() => {});
    }
    setNewStudentName('');
    setNewStudentCode('');
    showToast(`เพิ่มนักเรียน ${student.name} เรียบร้อยแล้ว`);
  };

  // Bulk add students via textarea
  const handleBulkAddStudents = () => {
    if (!bulkStudentsText.trim() || !selectedClassId) return;

    const lines = bulkStudentsText.split('\n').filter((l) => l.trim().length > 0);
    const TITLE_PREFIX_RE = /^(เด็กชาย|เด็กหญิง|ด\.ช\.|ด\.ญ\.|นาย|นางสาว|นาง)$/i;
    const newStudents: Student[] = lines
      .map((line, idx) => {
        const parts = line.split(/[\t,]/).map((p) => p.trim().replace(/^"|"$/g, ''));
        let code = '';
        let name = '';

        if (parts.length >= 3 && TITLE_PREFIX_RE.test(parts[0])) {
          // Format: คำนำหน้าชื่อ, ชื่อ, นามสกุล [, ชั้น, ห้อง]
          code = String(currentClassStudents.length + idx + 1).padStart(2, '0');
          name = `${parts[0]} ${parts[1]} ${parts[2]}`.replace(/\s+/g, ' ').trim();
        } else if (parts.length >= 2) {
          code = parts[0];
          name = parts.slice(1).join(' ').replace(/\s+/g, ' ').trim();
        } else {
          const match = line.match(/^(\d+)[\.\s\-]+(.*)/);
          if (match) {
            code = match[1].trim();
            name = match[2].trim();
          } else {
            code = String(currentClassStudents.length + idx + 1).padStart(2, '0');
            name = line.trim();
          }
        }

        return {
          id: `s_manual_${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 5)}`,
          code,
          name,
          classroomId: selectedClassId,
        };
      })
      .filter((s) => s.name && !s.name.includes('คำนำหน้าชื่อ'));

    const beforeCount = students.length;
    const merged = deduplicateStudents([...students, ...newStudents]);
    const addedCount = Math.max(0, merged.length - beforeCount);
    const skippedCount = Math.max(0, newStudents.length - addedCount);

    setStudents(merged);
    if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
      saveStudentsToGas(config.gasWebAppUrl!, merged).catch(() => {});
    }
    setBulkStudentsText('');
    showToast(
      skippedCount > 0
        ? `เพิ่มนักเรียนห้อง ${currentClass?.name} สำเร็จ ${addedCount} คน (ตัดชื่อซ้ำออก ${skippedCount} คน)`
        : `เพิ่มนักเรียนลงห้อง ${currentClass?.name} สำเร็จ ${addedCount} คน`
    );
  };

  // Student CSV / text file upload
  const handleStudentFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedClassId) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      const lines = content.split('\n').filter((l) => l.trim().length > 0);
      const newItems: Student[] = [];
      const TITLE_PREFIX_RE = /^(เด็กชาย|เด็กหญิง|ด\.ช\.|ด\.ญ\.|นาย|นางสาว|นาง)$/i;

      lines.forEach((line, idx) => {
        const parts = line.split(/[\t,]/).map((p) => p.trim().replace(/^"|"$/g, ''));
        if (parts.length >= 3 && TITLE_PREFIX_RE.test(parts[0])) {
          // Format: คำนำหน้าชื่อ, ชื่อ, นามสกุล [, ชั้น, ห้อง]
          const fullName = `${parts[0]} ${parts[1]} ${parts[2]}`.replace(/\s+/g, ' ').trim();
          if (fullName && !fullName.includes('คำนำหน้าชื่อ')) {
            newItems.push({
              id: `s_manual_${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 5)}`,
              code: String(newItems.length + 1).padStart(2, '0'),
              name: fullName,
              classroomId: selectedClassId,
            });
          }
        } else if (parts.length >= 2) {
          const code = parts[0];
          const name = parts[1];
          if (name && !name.includes('ชื่อ') && !TITLE_PREFIX_RE.test(code)) {
            newItems.push({
              id: `s_manual_${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 5)}`,
              code,
              name,
              classroomId: selectedClassId,
            });
          }
        } else {
          const match = line.match(/^(\d+)[\.\s\-]+(.*)/);
          if (match) {
            newItems.push({
              id: `s_manual_${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 5)}`,
              code: match[1].trim(),
              name: match[2].trim().replace(/^"|"$/g, ''),
              classroomId: selectedClassId,
            });
          }
        }
      });

      if (newItems.length > 0) {
        const beforeCount = students.length;
        const merged = deduplicateStudents([...students, ...newItems]);
        const addedCount = Math.max(0, merged.length - beforeCount);
        const skippedCount = Math.max(0, newItems.length - addedCount);
        setStudents(merged);
        if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
          saveStudentsToGas(config.gasWebAppUrl!, merged).catch(() => {});
        }
        showToast(
          skippedCount > 0
            ? `นำเข้าห้อง ${currentClass?.name} สำเร็จ ${addedCount} คน (ตัดชื่อซ้ำออก ${skippedCount} คน)`
            : `นำเข้ารายชื่อนักเรียนลงห้อง ${currentClass?.name} สำเร็จ ${addedCount} คน`
        );
      } else {
        showToast('ไม่พบข้อมูลนักเรียนที่ถูกต้อง กรุณาตรวจสอบรูปแบบไฟล์ (เช่น 01, ชื่อ-นามสกุล)', 'error');
      }
    };
    reader.readAsText(file, 'UTF-8');
    if (studentFileInputRef.current) studentFileInputRef.current.value = '';
  };

  const handleDeleteStudent = (id: string) => {
    const nextStudents = students.filter((s) => s.id !== id);
    setStudents(nextStudents);
    if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
      saveStudentsToGas(config.gasWebAppUrl!, nextStudents).catch(() => {});
    }
    showToast('ลบนักเรียนเรียบร้อย');
  };

  const handleClearClassroomStudents = () => {
    setConfirmModal({
      isOpen: true,
      title: `ยืนยันลบนักเรียนทั้งหมดในห้อง ${currentClass?.name}?`,
      description: `คุณต้องการลบรายชื่อนักเรียนจำนวน ${currentClassStudents.length} คนในห้องนี้ใช่หรือไม่?`,
      confirmText: 'ยืนยันลบห้องนี้',
      isDanger: true,
      onConfirm: () => {
        const nextStudents = students.filter((s) => s.classroomId !== selectedClassId);
        setStudents(nextStudents);
        if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
          saveStudentsToGas(config.gasWebAppUrl!, nextStudents).catch(() => {});
        }
        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        showToast(`ลบรายชื่อนักเรียนห้อง ${currentClass?.name} ทั้งหมดเรียบร้อยแล้ว`);
      },
    });
  };

  // Explicit cloud sync of student roster for all teachers
  const [isPushingStudents, setIsPushingStudents] = useState<boolean>(false);
  const handlePushStudentsToServer = async () => {
    setIsPushingStudents(true);
    try {
      const hasGas = isValidGasWebAppUrl(config.gasWebAppUrl);
      if (hasGas) {
        await saveStudentsToGas(config.gasWebAppUrl!, students);
      }

      // 1. Write students to Google Cloud Firestore (no-op if disableFirestore is enabled)
      await saveStudentsToFirestore(students, 'lukmarn.doloh@bangmaruad.ac.th');

      // 2. Also write to server backend
      await fetch('/api/students', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          students,
          updatedBy: 'lukmarn.doloh@bangmaruad.ac.th',
        }),
      }).catch(() => {});

      showToast(
        hasGas || config.disableFirestore
          ? `ส่งข้อมูลนักเรียน ${students.length} คน ขึ้น Google Sheet (ผ่าน Google Script) เรียบร้อยแล้ว!`
          : `ส่งข้อมูลนักเรียน ${students.length} คน ขึ้นระบบคลาวด์ Firestore สำเร็จ! ครูทุกคนจะได้รับข้อมูลทันทีแบบ Real-time`
      );
    } catch (err: any) {
      showToast(`เกิดข้อผิดพลาด: ${err?.message}`, 'error');
    } finally {
      setIsPushingStudents(false);
    }
  };

  // TEACHER MANAGEMENT (WITH HOMEROOM ROLE)
  const handleAddTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTeacherName.trim()) return;

    const matchedClass = classrooms.find((c) => c.id === newTeacherHomeroom);
    const id = `t-${Date.now()}`;
    const baseTeacher: Teacher = {
      id,
      name: newTeacherName.trim(),
      email: newTeacherEmail.trim() || undefined,
      role: matchedClass ? 'homeroom' : 'teacher',
      homeroomClassroomId: matchedClass?.id,
      homeroomClassName: matchedClass?.name,
      roleTitle: matchedClass ? `ครูประจำชั้น ${matchedClass.name}` : undefined,
    };
    const teacher: Teacher = {
      ...baseTeacher,
      username: deriveDefaultTeacherUsername(baseTeacher),
    };

    const nextTeachers = [...teachers, teacher];
    setNewTeacherName('');
    setNewTeacherEmail('');
    setNewTeacherHomeroom('');
    try {
      await persistUpdatedTeachers(nextTeachers);
      showToast(
        isValidGasWebAppUrl(config.gasWebAppUrl)
          ? `เพิ่มคุณครู ${teacher.name} และซิงค์ขึ้น Google Sheet สำเร็จ!`
          : `เพิ่มคุณครู ${teacher.name} สำเร็จ`
      );
    } catch {
      showToast(`เพิ่มคุณครู ${teacher.name} สำเร็จ`);
    }
  };

  const compressSignatureFile = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์ภาพได้'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('ไฟล์ภาพไม่ถูกต้อง'));
        img.onload = () => {
          const maxW = 360;
          const maxH = 140;
          let width = img.naturalWidth || img.width || maxW;
          let height = img.naturalHeight || img.height || maxH;
          const ratio = Math.min(maxW / width, maxH / height, 1);
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));

          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(String(reader.result || ''));
            return;
          }
          ctx.clearRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/png'));
        };
        img.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
  };

  const persistUpdatedTeachers = async (nextTeachers: Teacher[]) => {
    setTeachers(nextTeachers);
    try {
      localStorage.setItem('teacher_app_teachers_v2', JSON.stringify(nextTeachers));
    } catch {}
    if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
      await saveTeachersToGas(config.gasWebAppUrl!, nextTeachers).catch(() => {});
    }
    await saveTeachersToFirestore(nextTeachers, 'lukmarn.doloh@bangmaruad.ac.th');
    fetch('/api/teachers', {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ teachers: nextTeachers }),
    }).catch(() => {});
  };

  const generateReadablePasswordClient = (length = 8): string => {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  };

  const formatRoleLabel = (role: TeacherRole, homeroomClassName?: string) => {
    if (role === 'admin') return 'แอดมิน';
    if (role === 'homeroom') return homeroomClassName ? `ครูประจำชั้น ${homeroomClassName}` : 'ครูประจำชั้น';
    return 'ครูผู้สอนทั่วไป';
  };

  const handleBatchGenerateCredentials = async (mode: 'generateMissing' | 'regenerateAllNonAdmin') => {
    setIsManagingCredentials(true);
    try {
      let handledByServer = false;
      try {
        const res = await fetch('/api/auth/teacher-credentials', {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify({ mode, gasWebAppUrl: config.gasWebAppUrl }),
        });
        const parsed = await readApiJsonSafe(res);
        if (parsed.serverAvailable) {
          const data = parsed.data;
          if (!parsed.ok || !data?.success) {
            throw new Error(data?.message || 'ไม่สามารถสร้างรหัสผ่านครูได้');
          }
          handledByServer = true;
          if (Array.isArray(data.teachers)) {
            setTeachers(data.teachers);
            localStorage.setItem('teacher_app_teachers_v2', JSON.stringify(data.teachers));
          }
          if (Array.isArray(data.issuedCredentials) && data.issuedCredentials.length > 0) {
            setIssuedCredentialsModal(data.issuedCredentials);
            showToast(
              data.sheetSynced
                ? `สร้างบัญชีครู ${data.issuedCredentials.length} ท่าน และซิงค์ลง Google Sheet สำเร็จ`
                : `สร้างบัญชีครู ${data.issuedCredentials.length} ท่าน เรียบร้อยแล้ว`
            );
          } else {
            showToast('ครูทุกท่านมีชื่อผู้ใช้และรหัสผ่านครบเรียบร้อยแล้ว', 'info');
          }
        }
      } catch (err: any) {
        const msg = String(err?.message || '').toLowerCase();
        if (err?.message && !msg.includes('fetch') && !msg.includes('network')) {
          throw err;
        }
      }

      if (!handledByServer) {
        if (!isValidGasWebAppUrl(config.gasWebAppUrl)) {
          throw new Error('กรุณาเชื่อมต่อเซิร์ฟเวอร์หรือตั้งค่า Google Apps Script URL ก่อนสร้างรหัสผ่านครู');
        }
        const nowIso = new Date().toISOString();
        const issued: Array<{
          id: string;
          name: string;
          username: string;
          password: string;
          role: TeacherRole;
          homeroomClassName?: string;
        }> = [];
        const entries: GasTeacherCredentialEntry[] = [];
        const usedUsernames = new Set(teachers.map((t) => deriveDefaultTeacherUsername(t)));

        const updatedTeachers: Teacher[] = [];
        for (const t of teachers) {
          const role = resolveTeacherRole(t);
          if (role === 'admin' || (mode === 'generateMissing' && t.hasPassword)) {
            updatedTeachers.push({ ...t, username: deriveDefaultTeacherUsername(t), role });
            continue;
          }
          let uname = deriveDefaultTeacherUsername(t);
          let suffix = 1;
          while (usedUsernames.has(uname) && deriveDefaultTeacherUsername(t) !== uname) {
            uname = `${deriveDefaultTeacherUsername(t)}${++suffix}`;
          }
          usedUsernames.add(uname);
          const pw = generateReadablePasswordClient(8);
          const gs2 = await hashPasswordGs2Client(pw);
          issued.push({
            id: t.id,
            name: t.name,
            username: uname,
            password: pw,
            role,
            homeroomClassName: t.homeroomClassName,
          });
          entries.push({
            id: t.id,
            name: t.name,
            email: t.email,
            username: uname,
            role,
            homeroomClassroomId: t.homeroomClassroomId,
            homeroomClassName: t.homeroomClassName,
            roleTitle: t.roleTitle,
            passwordHash: gs2,
            passwordUpdatedAt: nowIso,
          });
          updatedTeachers.push({
            ...t,
            username: uname,
            role,
            hasPassword: true,
            passwordUpdatedAt: nowIso,
          });
        }

        if (entries.length === 0) {
          showToast('ครูทุกท่านมีชื่อผู้ใช้และรหัสผ่านครบเรียบร้อยแล้ว', 'info');
          return;
        }
        const gasRes = await saveTeacherCredentialsBatchToGas(config.gasWebAppUrl!, entries);
        if (!gasRes?.success) {
          throw new Error(gasRes?.error || 'บันทึกรหัสผ่านลง Google Sheet ไม่สำเร็จ');
        }
        setTeachers(updatedTeachers);
        localStorage.setItem('teacher_app_teachers_v2', JSON.stringify(updatedTeachers));
        setIssuedCredentialsModal(issued);
        showToast(`สร้างบัญชีครู ${issued.length} ท่าน และบันทึกลง Google Sheet สำเร็จ!`);
      }
    } catch (err: any) {
      showToast(err?.message || 'เกิดข้อผิดพลาดในการสร้างบัญชีครู', 'error');
    } finally {
      setIsManagingCredentials(false);
    }
  };

  const openCredentialEditModal = (t: Teacher) => {
    setCredEditTeacher(t);
    setCredEditUsername(deriveDefaultTeacherUsername(t));
    setCredEditRole(resolveTeacherRole(t));
    setCredEditHomeroomId(t.homeroomClassroomId || '');
    setCredEditPassword('');
    setCredShowPassword(false);
    setCredEditError(null);
  };

  const handleSaveSingleTeacherCredential = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!credEditTeacher) return;
    setCredEditError(null);

    const cleanUsername = credEditUsername
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '');
    if (cleanUsername.length < 3) {
      setCredEditError('ชื่อผู้ใช้ต้องมีอย่างน้อย 3 ตัวอักษร (a-z, 0-9, ., _, -)');
      return;
    }
    if (credEditRole === 'homeroom' && !credEditHomeroomId) {
      setCredEditError('กรุณาเลือกห้องเรียนประจำชั้นสำหรับสิทธิ์ครูประจำชั้น');
      return;
    }
    if (credEditPassword && credEditPassword.length < 6) {
      setCredEditError('รหัสผ่านใหม่ต้องมีอย่างน้อย 6 ตัวอักษร (หรือเว้นว่างไว้เพื่อใช้รหัสผ่านเดิม)');
      return;
    }

    setIsSavingCredEdit(true);
    try {
      let handledByServer = false;
      try {
        const res = await fetch('/api/auth/teacher-credentials', {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify({
            mode: 'single',
            teacherId: credEditTeacher.id,
            username: cleanUsername,
            role: credEditRole,
            homeroomClassroomId: credEditRole === 'homeroom' ? credEditHomeroomId : '',
            password: credEditPassword || undefined,
            gasWebAppUrl: config.gasWebAppUrl,
          }),
        });
        const parsed = await readApiJsonSafe(res);
        if (parsed.serverAvailable) {
          const data = parsed.data;
          if (!parsed.ok || !data?.success) {
            throw new Error(data?.message || 'บันทึกข้อมูลบัญชีไม่สำเร็จ');
          }
          handledByServer = true;
          if (Array.isArray(data.teachers)) {
            setTeachers(data.teachers);
            localStorage.setItem('teacher_app_teachers_v2', JSON.stringify(data.teachers));
          }
          const issued = Array.isArray(data.issuedCredentials) ? data.issuedCredentials : [];
          setCredEditTeacher(null);
          if (issued.length > 0) {
            setIssuedCredentialsModal(issued);
          }
          showToast(
            data.sheetSynced
              ? `อัปเดตบัญชี "${credEditTeacher.name}" และซิงค์ลง Google Sheet สำเร็จ`
              : `อัปเดตบัญชี "${credEditTeacher.name}" เรียบร้อยแล้ว`
          );
        }
      } catch (err: any) {
        const msg = String(err?.message || '').toLowerCase();
        if (err?.message && !msg.includes('fetch') && !msg.includes('network')) {
          throw err;
        }
      }

      if (!handledByServer) {
        if (!isValidGasWebAppUrl(config.gasWebAppUrl)) {
          throw new Error('กรุณาเชื่อมต่อเซิร์ฟเวอร์หรือตั้งค่า Google Apps Script URL ก่อนแก้ไขบัญชี');
        }
        const matchedClass =
          credEditRole === 'homeroom' ? classrooms.find((c) => c.id === credEditHomeroomId) : undefined;
        const nowIso = new Date().toISOString();
        const passwordHash = credEditPassword ? await hashPasswordGs2Client(credEditPassword) : '';

        const gasRes = await saveTeacherCredentialsBatchToGas(config.gasWebAppUrl!, [
          {
            id: credEditTeacher.id,
            name: credEditTeacher.name,
            email: credEditTeacher.email,
            username: cleanUsername,
            role: credEditRole,
            homeroomClassroomId: credEditRole === 'homeroom' ? matchedClass?.id || '' : '',
            homeroomClassName: credEditRole === 'homeroom' ? matchedClass?.name || '' : '',
            roleTitle:
              credEditRole === 'homeroom' && matchedClass
                ? `ครูประจำชั้น ${matchedClass.name}`
                : credEditTeacher.roleTitle,
            passwordHash,
            passwordUpdatedAt: credEditPassword ? nowIso : credEditTeacher.passwordUpdatedAt,
          },
        ]);
        if (!gasRes?.success) {
          throw new Error(gasRes?.error || 'อัปเดตข้อมูลใน Google Sheet ไม่สำเร็จ');
        }

        const nextTeachers = teachers.map((item) => {
          if (item.id !== credEditTeacher.id) return item;
          return {
            ...item,
            username: cleanUsername,
            role: credEditRole,
            homeroomClassroomId: credEditRole === 'homeroom' ? matchedClass?.id : undefined,
            homeroomClassName: credEditRole === 'homeroom' ? matchedClass?.name : undefined,
            hasPassword: Boolean(credEditPassword || item.hasPassword),
            passwordUpdatedAt: credEditPassword ? nowIso : item.passwordUpdatedAt,
          };
        });
        setTeachers(nextTeachers);
        localStorage.setItem('teacher_app_teachers_v2', JSON.stringify(nextTeachers));
        if (credEditPassword) {
          setIssuedCredentialsModal([
            {
              id: credEditTeacher.id,
              name: credEditTeacher.name,
              username: cleanUsername,
              password: credEditPassword,
              role: credEditRole,
              homeroomClassName: matchedClass?.name,
            },
          ]);
        }
        setCredEditTeacher(null);
        showToast(`อัปเดตบัญชี "${credEditTeacher.name}" ลง Google Sheet สำเร็จ!`);
      }
    } catch (err: any) {
      setCredEditError(err?.message || 'เกิดข้อผิดพลาดในการบันทึกบัญชี');
    } finally {
      setIsSavingCredEdit(false);
    }
  };

  const handleTeacherSignatureFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetId = uploadingSigTeacherIdRef.current || uploadingSigTeacherId;
    e.target.value = '';
    if (!file || !targetId) return;

    const targetTeacher = teachers.find((t) => t.id === targetId);
    try {
      const dataUrl = await compressSignatureFile(file);
      const nextTeachers = teachers.map((t) =>
        t.id === targetId ? { ...t, signatureUrl: dataUrl } : t
      );
      await persistUpdatedTeachers(nextTeachers);
      showToast(`บันทึกลายเซ็นของ "${targetTeacher?.name || 'คุณครู'}" และซิงค์ขึ้นระบบเรียบร้อยแล้ว!`);
    } catch (err: any) {
      showToast(`อัปโหลดลายเซ็นไม่สำเร็จ: ${err?.message || 'ไฟล์ภาพไม่รองรับ'}`, 'error');
    } finally {
      uploadingSigTeacherIdRef.current = null;
      setUploadingSigTeacherId(null);
    }
  };

  const handleRemoveTeacherSignature = async (teacherId: string) => {
    const targetTeacher = teachers.find((t) => t.id === teacherId);
    try {
      const nextTeachers = teachers.map((t) =>
        t.id === teacherId ? { ...t, signatureUrl: undefined } : t
      );
      await persistUpdatedTeachers(nextTeachers);
      showToast(`ลบลายเซ็นของ "${targetTeacher?.name || 'คุณครู'}" แล้ว`, 'info');
    } catch (err: any) {
      showToast(`ลบลายเซ็นไม่สำเร็จ: ${err?.message || 'เกิดข้อผิดพลาด'}`, 'error');
    }
  };

  const handleResetTeachersToDefault = () => {
    setConfirmModal({
      isOpen: true,
      title: `คืนค่ารายชื่อครูทางการ (${DEFAULT_TEACHERS.length} ท่าน)?`,
      description: `ต้องการคืนค่ารายชื่อคุณครูทางการทั้ง ${DEFAULT_TEACHERS.length} ท่านของโรงเรียนบ้านบางมะรวด พร้อมซิงค์ขึ้นระบบคลาวด์ใช่หรือไม่?`,
      confirmText: 'คืนค่ารายชื่อ',
      onConfirm: async () => {
        const sigById = new Map(teachers.filter((t) => t.signatureUrl).map((t) => [t.id, t.signatureUrl]));
        const restored = DEFAULT_TEACHERS.map((t) => ({
          ...t,
          signatureUrl: sigById.get(t.id) || t.signatureUrl,
        }));
        setTeachers(restored);
        try {
          if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
            await saveTeachersToGas(config.gasWebAppUrl!, restored);
          }
          await saveTeachersToFirestore(restored, 'lukmarn.doloh@bangmaruad.ac.th');
          fetch('/api/teachers', {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({ teachers: restored }),
          }).catch(() => {});
          showToast(`คืนค่ารายชื่อคุณครูทางการ ${DEFAULT_TEACHERS.length} ท่าน เรียบร้อยและซิงค์ขึ้นระบบแล้ว`);
        } catch {
          showToast(`คืนค่ารายชื่อคุณครูทางการ ${DEFAULT_TEACHERS.length} ท่าน เรียบร้อย`);
        }
        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
      },
    });
  };

  const handleDeleteTeacher = (id: string) => {
    const target = teachers.find((t) => t.id === id);
    setConfirmModal({
      isOpen: true,
      title: `ยืนยันลบคุณครู ${target?.name || ''}?`,
      description: 'คุณต้องการลบรายชื่อคุณครูท่านนี้ออกจากระบบใช่หรือไม่?',
      confirmText: 'ยืนยันลบ',
      isDanger: true,
      onConfirm: async () => {
        const nextTeachers = teachers.filter((t) => t.id !== id);
        setTeachers(nextTeachers);
        localStorage.setItem('teacher_app_teachers_v2', JSON.stringify(nextTeachers));
        try {
          if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
            await saveTeachersToGas(config.gasWebAppUrl!, nextTeachers);
          }
          await saveTeachersToFirestore(nextTeachers, 'lukmarn.doloh@bangmaruad.ac.th');
          fetch('/api/teachers', {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({ teachers: nextTeachers }),
          }).catch(() => {});
        } catch {}
        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        showToast('ลบคุณครูเรียบร้อยแล้วและอัปเดตข้อมูลทันที');
      },
    });
  };

  // SUBJECT MANAGEMENT
  const handleAddSubject = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSubjectName.trim()) return;
    if (subjects.includes(newSubjectName.trim())) {
      showToast('มีวิชานี้อยู่ในระบบแล้ว', 'error');
      return;
    }
    const nextSubjects = [...subjects, newSubjectName.trim()];
    const dataVersion = new Date().toISOString();
    setSubjects(nextSubjects);
    setNewSubjectName('');
    if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
      saveConfigToGas(config.gasWebAppUrl!, {
        subjects: nextSubjects,
        subjectsVersion: SUBJECTS_SCHEMA_VERSION,
        dataVersion,
      }).catch(() => {});
    }
    saveSchoolConfigToFirestore({
      subjects: nextSubjects,
      subjectsVersion: SUBJECTS_SCHEMA_VERSION,
      dataVersion,
    }).catch(() => {});
    showToast('เพิ่มวิชาเรียบร้อยและอัปเดตให้ครูทุกคนแล้ว');
  };

  const handleDeleteSubject = (subj: string) => {
    setConfirmModal({
      isOpen: true,
      title: `ยืนยันลบวิชา "${subj}"?`,
      description: 'คุณต้องการลบวิชานี้ออกจากตัวเลือกบันทึกการสอนใช่หรือไม่?',
      confirmText: 'ยืนยันลบวิชา',
      isDanger: true,
      onConfirm: () => {
        const nextSubjects = subjects.filter((s) => s !== subj);
        const dataVersion = new Date().toISOString();
        setSubjects(nextSubjects);
        if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
          saveConfigToGas(config.gasWebAppUrl!, {
            subjects: nextSubjects,
            subjectsVersion: SUBJECTS_SCHEMA_VERSION,
            dataVersion,
          }).catch(() => {});
        }
        saveSchoolConfigToFirestore({
          subjects: nextSubjects,
          subjectsVersion: SUBJECTS_SCHEMA_VERSION,
          dataVersion,
        }).catch(() => {});
        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        showToast(`ลบวิชา "${subj}" เรียบร้อยแล้ว`);
      },
    });
  };

  const handleResetDefaultSubjects = () => {
    setConfirmModal({
      isOpen: true,
      title: 'รีเซ็ตรายวิชาเป็นชุดมาตรฐานล่าสุด?',
      description: `ต้องการอัปเดตรายวิชาเป็นชุดมาตรฐานล่าสุด (${DEFAULT_SUBJECTS.length} วิชา) และเผยแพร่ให้ครูทุกคนทันทีใช่หรือไม่?`,
      confirmText: 'อัปเดตรายวิชาทันที',
      isDanger: false,
      onConfirm: () => {
        const dataVersion = new Date().toISOString();
        setSubjects(DEFAULT_SUBJECTS);
        if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
          saveConfigToGas(config.gasWebAppUrl!, {
            subjects: DEFAULT_SUBJECTS,
            subjectsVersion: SUBJECTS_SCHEMA_VERSION,
            dataVersion,
          }).catch(() => {});
        }
        saveSchoolConfigToFirestore({
          subjects: DEFAULT_SUBJECTS,
          subjectsVersion: SUBJECTS_SCHEMA_VERSION,
          dataVersion,
        }).catch(() => {});
        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        showToast(`อัปเดตรายวิชาทั้ง ${DEFAULT_SUBJECTS.length} วิชา และเผยแพร่ให้ครูทุกคนเรียบร้อยแล้ว`);
      },
    });
  };

  // Google Apps Script Web App connection handlers (100% Free Google Sheet mode)
  const handleSaveAndTestGas = async () => {
    const trimmed = normalizeGasWebAppUrl(gasUrlInput);
    if (!trimmed) {
      showToast('กรุณาวาง URL ของ Google Apps Script Web App (.../exec) ก่อน', 'error');
      return;
    }
    if (!isValidGasWebAppUrl(trimmed)) {
      showToast(
        'รูปแบบ URL ไม่ถูกต้อง (ต้องขึ้นต้นด้วย https://script.google.com/macros/... และลงท้ายด้วย /exec)',
        'error'
      );
      return;
    }

    setIsTestingGas(true);
    setGasStatusInfo(null);
    try {
      const ping = await testGasConnection(trimmed);
      const nextPartial: Partial<AppConfig> = {
        gasWebAppUrl: trimmed,
        disableFirestore: true,
        ...(ping.spreadsheetId ? { spreadsheetId: ping.spreadsheetId } : {}),
        ...(ping.spreadsheetUrl ? { spreadsheetUrl: ping.spreadsheetUrl } : {}),
      };
      if (onUpdateConfig) {
        onUpdateConfig(nextPartial, { skipGasSync: true });
      } else {
        setConfig((prev) => ({ ...prev, ...nextPartial }));
      }
      fetch('/api/config', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ ...config, ...nextPartial }),
      }).catch(() => {});

      const countsText = `บันทึกการสอน ${ping.logsCount ?? 0} คาบ • นักเรียน ${ping.studentsCount ?? 0} คน • ครู ${ping.teachersCount ?? 0} ท่าน`;
      setGasStatusInfo({
        ok: true,
        message: 'เชื่อมต่อ Google Sheet ผ่าน Google Apps Script สำเร็จแล้ว (ปิดการใช้ Firestore อัตโนมัติ)',
        spreadsheetUrl: ping.spreadsheetUrl || config.spreadsheetUrl,
        countsText,
      });
      showToast('เชื่อมต่อ Google Sheet ผ่าน Google Apps Script สำเร็จ!');
    } catch (err: any) {
      const msg = err?.message || 'ไม่สามารถเชื่อมต่อ Google Apps Script ได้';
      setGasStatusInfo({ ok: false, message: msg });
      showToast(`เชื่อมต่อไม่สำเร็จ: ${msg}`, 'error');
    } finally {
      setIsTestingGas(false);
    }
  };

  const handleToggleDisableFirestore = (checked: boolean) => {
    const nextPartial: Partial<AppConfig> = { disableFirestore: checked };
    if (onUpdateConfig) {
      onUpdateConfig(nextPartial, { skipGasSync: true });
    } else {
      setConfig((prev) => ({ ...prev, ...nextPartial }));
    }
    fetch('/api/config', {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ ...config, ...nextPartial }),
    }).catch(() => {});
    showToast(
      checked
        ? 'ปิดการใช้ Firestore แล้ว — ระบบจะเชื่อมต่อข้อมูลผ่าน Google Sheet / Google Script ฟรี 100%'
        : 'เปิดใช้งาน Firestore ร่วมด้วยแล้ว',
      'info'
    );
  };

  const handleDisconnectGas = () => {
    const nextPartial: Partial<AppConfig> = { gasWebAppUrl: '' };
    setGasUrlInput('');
    setGasStatusInfo(null);
    if (onUpdateConfig) {
      onUpdateConfig(nextPartial, { skipGasSync: true });
    } else {
      setConfig((prev) => ({ ...prev, ...nextPartial }));
    }
    fetch('/api/config', {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ ...config, ...nextPartial }),
    }).catch(() => {});
    showToast('ยกเลิกการเชื่อมต่อ Google Apps Script URL แล้ว', 'info');
  };

  const handlePushAllToGas = async () => {
    const url = activeGasUrl;
    if (!isValidGasWebAppUrl(url)) {
      showToast('กรุณากรอกและบันทึก Google Apps Script URL ก่อนซิงค์ข้อมูล', 'error');
      return;
    }

    setIsPushingAllGas(true);
    try {
      const mergedConfig: AppConfig = {
        ...config,
        gasWebAppUrl: url,
        disableFirestore: true,
      };
      const res = await syncAllToGas(url, {
        config: mergedConfig,
        subjects,
        periods,
        classrooms,
        teachers,
        students,
        logs,
      });

      const nextPartial: Partial<AppConfig> = {
        gasWebAppUrl: url,
        disableFirestore: true,
        ...(res.spreadsheetId ? { spreadsheetId: res.spreadsheetId } : {}),
        ...(res.spreadsheetUrl ? { spreadsheetUrl: res.spreadsheetUrl } : {}),
      };
      if (onUpdateConfig) {
        onUpdateConfig(nextPartial, { skipGasSync: true });
      } else {
        setConfig((prev) => ({ ...prev, ...nextPartial }));
      }
      if (setLogs) {
        setLogs((prev) => prev.map((l) => ({ ...l, syncedToGoogleSheets: true })));
      }

      const countsText = `บันทึกการสอน ${res.logsCount ?? logs.length} คาบ • นักเรียน ${res.studentsCount ?? students.length} คน • ครู ${res.teachersCount ?? teachers.length} ท่าน`;
      setGasStatusInfo({
        ok: true,
        message: 'ส่งข้อมูลทั้งหมดขึ้น Google Sheet สำเร็จ!',
        spreadsheetUrl: res.spreadsheetUrl || config.spreadsheetUrl,
        countsText,
      });
      showToast(`ซิงค์ข้อมูลทั้งหมดขึ้น Google Sheet สำเร็จ! (${countsText})`);
    } catch (err: any) {
      const msg = err?.message || 'เกิดข้อผิดพลาดในการซิงค์ขึ้น Google Sheet';
      setGasStatusInfo({ ok: false, message: msg });
      showToast(`ซิงค์ขึ้น Sheet ไม่สำเร็จ: ${msg}`, 'error');
    } finally {
      setIsPushingAllGas(false);
    }
  };

  const handlePullAllFromGas = async () => {
    const url = activeGasUrl;
    if (!isValidGasWebAppUrl(url)) {
      showToast('กรุณากรอกและบันทึก Google Apps Script URL ก่อนดึงข้อมูล', 'error');
      return;
    }

    setIsPullingAllGas(true);
    try {
      const gasData = await fetchAllFromGas(url);
      if (onApplyGasPull) {
        onApplyGasPull(gasData);
      } else {
        if (gasData.config) {
          setConfig((prev) => ({ ...prev, ...gasData.config, gasWebAppUrl: url, disableFirestore: true }));
        }
        if (gasData.subjects?.length) setSubjects(gasData.subjects);
        if (gasData.periods?.length) setPeriods(gasData.periods);
        if (gasData.classrooms?.length) setClassrooms(gasData.classrooms);
        if (gasData.teachers) setTeachers(gasData.teachers);
        if (gasData.students) setStudents(gasData.students);
        if (gasData.logs && setLogs) setLogs(gasData.logs);
      }

      if (onUpdateConfig) {
        onUpdateConfig(
          {
            gasWebAppUrl: url,
            disableFirestore: true,
            ...(gasData.spreadsheetId ? { spreadsheetId: gasData.spreadsheetId } : {}),
            ...(gasData.spreadsheetUrl ? { spreadsheetUrl: gasData.spreadsheetUrl } : {}),
          },
          { skipGasSync: true }
        );
      }

      const countsText = `บันทึกการสอน ${gasData.logs?.length ?? 0} คาบ • นักเรียน ${gasData.students?.length ?? 0} คน • ครู ${gasData.teachers?.length ?? 0} ท่าน`;
      setGasStatusInfo({
        ok: true,
        message: 'ดึงข้อมูลล่าสุดจาก Google Sheet เข้าสู่แอปเรียบร้อยแล้ว!',
        spreadsheetUrl: gasData.spreadsheetUrl || config.spreadsheetUrl,
        countsText,
      });
      showToast(`ดึงข้อมูลจาก Google Sheet สำเร็จ! (${countsText})`);
    } catch (err: any) {
      const msg = err?.message || 'ไม่สามารถดึงข้อมูลจาก Google Sheet ได้';
      setGasStatusInfo({ ok: false, message: msg });
      showToast(`ดึงข้อมูลไม่สำเร็จ: ${msg}`, 'error');
    } finally {
      setIsPullingAllGas(false);
    }
  };

  // Create new Google Sheet automatically (OAuth fallback mode)
  const handleCreateNewGoogleSheet = async () => {
    if (!accessToken) {
      showToast('กรุณาลงชื่อเข้าใช้ Google เพื่อสร้างสเปรดชีต', 'error');
      await onGoogleSignIn();
      return;
    }

    setIsCreatingSheet(true);
    setSheetSuccessMessage(null);
    try {
      const sheet = await createNewSpreadsheet(
        accessToken,
        `บันทึกการสอนคุณครู - ${config.schoolName}`,
        config.sheetName || 'บันทึกการสอน',
        classrooms.map((c) => c.name)
      );
      const updatedConfig = {
        ...config,
        spreadsheetId: sheet.id,
        spreadsheetUrl: sheet.url,
      };
      setConfig(updatedConfig);

      // Save to Google Cloud Firestore & server
      await saveSchoolConfigToFirestore(updatedConfig);
      if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
        saveConfigToGas(config.gasWebAppUrl!, updatedConfig).catch(() => {});
      }
      fetch('/api/config', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(updatedConfig),
      }).catch((e) => console.warn('Sync to config API warning:', e));

      setSheetSuccessMessage(`สร้าง Google Sheet ใหม่สำเร็จ: ${sheet.url}`);
      showToast('สร้าง Google Sheet ใหม่สำเร็จ และบันทึกการตั้งค่าเรียบร้อย!');
    } catch (err: any) {
      showToast(`ไม่สามารถสร้างชีตได้: ${err.message}`, 'error');
    } finally {
      setIsCreatingSheet(false);
    }
  };

  // BACKUP & RESTORE & SYSTEM CLEARING (SPECIAL REQUEST)
  const handleExportBackup = () => {
    const backupData = {
      app: 'BMRClasslogs',
      version: '2.0.0',
      exportedAt: new Date().toISOString(),
      config,
      classrooms,
      students,
      teachers,
      subjects,
      periods,
      logs,
    };

    const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(backupData, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute('href', dataStr);
    downloadAnchor.setAttribute(
      'download',
      `BMRClasslogs_Backup_${config.schoolName}_${new Date().toISOString().split('T')[0]}.json`
    );
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
    showToast('ดาวน์โหลดไฟล์สำรองข้อมูล (.json) เรียบร้อยแล้ว');
  };

  const handleRestoreBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const json = JSON.parse(event.target?.result as string);
        if (!json.config && !json.students && !json.teachers) {
          throw new Error('โครงสร้างไฟล์สำรองไม่ถูกต้อง');
        }

        setConfirmModal({
          isOpen: true,
          title: 'ยืนยันกู้คืนข้อมูลระบบจากไฟล์สำรอง?',
          description: `พบข้อมูลในไฟล์สำรอง:\n- นักเรียน: ${json.students?.length || 0} คน\n- ครู: ${json.teachers?.length || 0} ท่าน\n- บันทึกการสอน: ${json.logs?.length || 0} คาบ\n\nข้อมูลปัจจุบันในระบบจะถูกแทนที่ด้วยข้อมูลจากไฟล์นี้`,
          confirmText: 'ยืนยันกู้คืนข้อมูล',
          isDanger: false,
          onConfirm: () => {
            if (json.config) setConfig(json.config);
            if (json.classrooms) setClassrooms(json.classrooms);
            if (json.students) setStudents(json.students);
            if (json.teachers) setTeachers(json.teachers);
            if (json.subjects) setSubjects(json.subjects);
            if (json.periods) setPeriods(json.periods);
            if (json.logs && setLogs) setLogs(json.logs);

            // Sync to localStorage
            if (json.logs) localStorage.setItem('teacher_app_logs_v2', JSON.stringify(json.logs));
            if (json.students) localStorage.setItem('teacher_app_students_v2', JSON.stringify(json.students));
            if (json.teachers) localStorage.setItem('teacher_app_teachers_v2', JSON.stringify(json.teachers));
            if (json.config) localStorage.setItem('teacher_app_config_v2', JSON.stringify(json.config));

            setConfirmModal((prev) => ({ ...prev, isOpen: false }));
            showToast('กู้คืนข้อมูลระบบจากไฟล์สำรองเรียบร้อยแล้ว!');
          },
        });
      } catch (err: any) {
        showToast(`ไม่สามารถกู้คืนข้อมูลได้: ${err.message}`, 'error');
      }
    };
    reader.readAsText(file, 'UTF-8');
    if (backupFileInputRef.current) backupFileInputRef.current.value = '';
  };

  // CLEAR ALL MOCK DATA (FAIL-SAFE IN-APP MODAL, FIRESTORE, SERVER & GOOGLE SHEET)
  const handleClearAllMockData = () => {
    setConfirmModal({
      isOpen: true,
      title: 'ยืนยันการล้างข้อมูลตัวอย่างทั้งหมดเพื่อเริ่มใช้งานจริง?',
      description: `ระบบจะดำเนินการ:\n1. ล้างประวัติบันทึกการสอนทั้งหมด (${logs.length} คาบ) ในแอป, Firestore${config.spreadsheetId ? ' และ Google Sheet' : ''}\n2. ล้างรายชื่อนักเรียนสมมุติทั้งหมด (${students.length} คน)\n3. รีเซ็ตรายชื่อครูให้เหลือเฉพาะบัญชีผู้ดูแลระบบ (นายลุกมาน ดอเลาะ)\n\nข้อมูลการตั้งค่าโรงเรียนและห้องเรียน 18 ห้อง (ป.1/1 - ม.3/2) ยังคงอยู่ พร้อมให้ท่านอัพโหลดรายชื่อนักเรียนและครูจริงทันที`,
      confirmText: 'ยืนยันล้างข้อมูลตัวอย่างทันที',
      isDanger: true,
      onConfirm: async () => {
        // 1. Clear Logs
        if (setLogs) setLogs([]);

        // 2. Clear Students
        setStudents([]);

        // 3. Keep admin teacher account (preserving username, role & password status)
        const existingAdmin = teachers.find((t) => t.id === 't-admin' || resolveTeacherRole(t) === 'admin');
        const cleanAdminTeacher: Teacher[] = [
          {
            id: existingAdmin?.id || 't-admin',
            name: existingAdmin?.name || 'นายลุกมาน ดอเลาะ',
            email: existingAdmin?.email || 'lukmarn.doloh@bangmaruad.ac.th',
            username: existingAdmin?.username || 'admin',
            role: 'admin',
            hasPassword: existingAdmin?.hasPassword,
            passwordUpdatedAt: existingAdmin?.passwordUpdatedAt,
            roleTitle: existingAdmin?.roleTitle || 'รองผู้อำนวยการโรงเรียนบ้านบางมะรวด',
            signatureUrl: existingAdmin?.signatureUrl,
          },
        ];
        setTeachers(cleanAdminTeacher);

        // 4. Force write directly to localStorage to guarantee immediate persistence
        const clearedAtIso = new Date().toISOString();
        localStorage.setItem('teacher_app_logs_v2', JSON.stringify([]));
        localStorage.setItem('teacher_app_deleted_log_tombstones_v1', JSON.stringify([]));
        localStorage.setItem('teacher_app_logs_cleared_at_v1', clearedAtIso);
        localStorage.setItem('teacher_app_students_v2', JSON.stringify([]));
        localStorage.setItem('teacher_app_teachers_v2', JSON.stringify(cleanAdminTeacher));
        onClearAllLogsState?.(clearedAtIso);

        // 5. Reset on server
        try {
          await fetch('/api/reset-data', {
            method: 'POST',
            headers: getAuthHeaders(false),
          });
        } catch (err) {
          console.warn('Reset server DB warning:', err);
        }

        // 6. Clear Firestore collections (if enabled) & Google Apps Script Sheet
        const hasGas = isValidGasWebAppUrl(config.gasWebAppUrl);
        try {
          await Promise.all([
            clearAllTeachingLogsFromFirestore(),
            clearAllStudentsFromFirestore('lukmarn.doloh@bangmaruad.ac.th'),
            saveTeachersToFirestore(cleanAdminTeacher, 'lukmarn.doloh@bangmaruad.ac.th'),
          ]);
          onUpdateConfig?.({ logsClearedAt: clearedAtIso });
        } catch (err) {
          console.warn('Clear Firestore warning:', err);
        }

        // 7. Clear rows in connected Google Sheet (prefer GAS Web App, fallback OAuth)
        let sheetStatusText = '';
        if (hasGas) {
          try {
            await Promise.all([
              clearLogsInGas(config.gasWebAppUrl!, clearedAtIso),
              saveStudentsToGas(config.gasWebAppUrl!, []),
              saveTeachersToGas(config.gasWebAppUrl!, cleanAdminTeacher),
              saveConfigToGas(config.gasWebAppUrl!, { logsClearedAt: clearedAtIso }),
            ]);
            sheetStatusText = ' และล้างข้อมูลใน Google Sheet (ผ่าน Google Script) เรียบร้อยแล้ว!';
          } catch (err: any) {
            console.warn('Clear GAS Sheet failed:', err);
            sheetStatusText = ` (หมายเหตุ: ล้าง Google Sheet ผ่าน Google Script ไม่สำเร็จ: ${err?.message || 'ตรวจสอบ URL'})`;
          }
        } else if (config.spreadsheetId) {
          if (accessToken) {
            try {
              await clearTeachingLogsInSheet(
                accessToken,
                config.spreadsheetId,
                config.sheetName || 'บันทึกการสอน',
                classrooms.map((c) => c.name)
              );
              sheetStatusText = ' และล้างข้อมูลใน Google Sheet เรียบร้อยแล้ว!';
            } catch (err: any) {
              console.warn('Clear Google Sheet failed:', err);
              sheetStatusText = ` (หมายเหตุ: ล้าง Google Sheet ไม่สำเร็จ: ${err?.message || 'ตรวจสอบสิทธิ์แชร์ชีต'})`;
            }
          } else {
            sheetStatusText = ' (หมายเหตุ: กรุณาเข้าสู่ระบบ Google อีกครั้งเพื่อล้างข้อมูลใน Google Sheet)';
          }
        }

        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        showToast(
          `ล้างข้อมูลตัวอย่างทั้งหมดในระบบ${config.disableFirestore ? '' : 'และ Firestore '}แล้ว${sheetStatusText}`
        );
      },
    });
  };

  // Clear ONLY teaching logs (App, Firestore/GAS, Server & Google Sheet)
  const handleClearLogsOnly = () => {
    setConfirmModal({
      isOpen: true,
      title: 'ยืนยันล้างประวัติการบันทึกการสอนทั้งหมด?',
      description: `คุณต้องการล้างประวัติการสอนจำนวน ${logs.length} คาบ ออกจากระบบ${config.disableFirestore ? '' : ', Firestore'}${config.spreadsheetId || isValidGasWebAppUrl(config.gasWebAppUrl) ? ' และ Google Sheet' : ''} ใช่หรือไม่? (รายชื่อนักเรียนและครูจะไม่ถูกลบ)`,
      confirmText: 'ล้างบันทึกการสอน',
      isDanger: true,
      onConfirm: async () => {
        const clearedAtIso = new Date().toISOString();
        if (setLogs) setLogs([]);
        localStorage.setItem('teacher_app_logs_v2', JSON.stringify([]));
        localStorage.setItem('teacher_app_deleted_log_tombstones_v1', JSON.stringify([]));
        localStorage.setItem('teacher_app_logs_cleared_at_v1', clearedAtIso);
        onClearAllLogsState?.(clearedAtIso);

        try {
          await fetch('/api/clear-logs', {
            method: 'POST',
            headers: getAuthHeaders(false),
          });
        } catch (err) {
          console.warn('Clear logs warning:', err);
        }

        try {
          await clearAllTeachingLogsFromFirestore();
          onUpdateConfig?.({ logsClearedAt: clearedAtIso });
        } catch (err) {
          console.warn('Clear logs Firestore warning:', err);
        }

        let sheetStatusText = '';
        let toastType: 'success' | 'error' | 'info' = 'success';
        if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
          try {
            await clearLogsInGas(config.gasWebAppUrl!, clearedAtIso);
            await saveConfigToGas(config.gasWebAppUrl!, { logsClearedAt: clearedAtIso }).catch(() => {});
            sheetStatusText = ' และใน Google Sheet (ผ่าน Google Script) เรียบร้อยแล้ว';
          } catch (err: any) {
            console.warn('Clear GAS logs failed:', err);
            sheetStatusText = ` แต่ล้าง Google Sheet ผ่าน Google Script ไม่สำเร็จ (${err?.message || 'ตรวจสอบ URL'})`;
            toastType = 'error';
          }
        } else if (config.spreadsheetId) {
          if (accessToken) {
            try {
              await clearTeachingLogsInSheet(
                accessToken,
                config.spreadsheetId,
                config.sheetName || 'บันทึกการสอน',
                classrooms.map((c) => c.name)
              );
              sheetStatusText = ' และใน Google Sheet เรียบร้อยแล้ว';
            } catch (err: any) {
              console.warn('Clear Google Sheet failed:', err);
              sheetStatusText = ` แต่ล้าง Google Sheet ไม่สำเร็จ (${err?.message || 'สิทธิ์ไม่เพียงพอ'})`;
              toastType = 'error';
            }
          } else {
            sheetStatusText = ' (ยังไม่สามารถล้าง Google Sheet ได้ เนื่องจาก Token หมดอายุ กรุณาเข้าสู่ระบบ Google ใหม่)';
            toastType = 'info';
          }
        }

        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        showToast(
          `ล้างประวัติการบันทึกการสอนทั้งหมดในระบบ${config.disableFirestore ? '' : 'และ Firestore '}แล้ว${sheetStatusText}`,
          toastType
        );
      },
    });
  };

  // Generate & export code.gs + index.html for script.google.com
  const buildGasPayload = async () => {
    const { urlToDataUrl } = await import('../utils/gasExporter');
    const [schoolLogoDataUrl, signatureDataUrl] = await Promise.all([
      urlToDataUrl(schoolLogo),
      urlToDataUrl(signatureLukmarn),
    ]);
    return {
      config,
      periods,
      subjects,
      classrooms,
      teachers,
      students,
      schoolLogoDataUrl,
      signatureDataUrl,
    };
  };

  const handleDownloadGasFiles = async (target: 'code' | 'html' | 'both') => {
    setIsExportingGas(true);
    try {
      const [{ generateGasCodeGs, generateGasIndexHtml, triggerFileDownload }, payload] =
        await Promise.all([import('../utils/gasExporter'), buildGasPayload()]);
      if (target === 'code' || target === 'both') {
        const codeGs = generateGasCodeGs(payload);
        triggerFileDownload('code.gs', codeGs, 'text/plain;charset=utf-8');
      }
      if (target === 'html' || target === 'both') {
        const indexHtml = generateGasIndexHtml(payload);
        if (target === 'both') {
          await new Promise((r) => setTimeout(r, 250));
        }
        triggerFileDownload('index.html', indexHtml, 'text/html;charset=utf-8');
      }
      showToast(
        target === 'both'
          ? 'ส่งออกไฟล์ code.gs และ index.html สำหรับ script.google.com เรียบร้อยแล้ว!'
          : target === 'code'
          ? 'ดาวน์โหลดไฟล์ code.gs เรียบร้อยแล้ว!'
          : 'ดาวน์โหลดไฟล์ index.html เรียบร้อยแล้ว!'
      );
    } catch (err: any) {
      showToast(`ส่งออกไฟล์ไม่สำเร็จ: ${err?.message || 'เกิดข้อผิดพลาด'}`, 'error');
    } finally {
      setIsExportingGas(false);
    }
  };

  const handleCopyGasFile = async (target: 'code' | 'html') => {
    setIsExportingGas(true);
    try {
      const [{ generateGasCodeGs, generateGasIndexHtml }, payload] = await Promise.all([
        import('../utils/gasExporter'),
        buildGasPayload(),
      ]);
      const content =
        target === 'code' ? generateGasCodeGs(payload) : generateGasIndexHtml(payload);
      await navigator.clipboard.writeText(content);
      showToast(
        target === 'code'
          ? 'คัดลอกโค้ด code.gs ลงคลิปบอร์ดแล้ว (วางใน Code.gs ได้เลย)'
          : 'คัดลอกโค้ด index.html ลงคลิปบอร์ดแล้ว (วางในไฟล์ HTML ชื่อ index ได้เลย)'
      );
    } catch (err: any) {
      showToast(`คัดลอกไม่สำเร็จ: ${err?.message || 'กรุณาใช้ปุ่มดาวน์โหลดแทน'}`, 'error');
    } finally {
      setIsExportingGas(false);
    }
  };

  // Clear ONLY students
  const handleClearStudentsOnly = () => {
    setConfirmModal({
      isOpen: true,
      title: 'ยืนยันล้างรายชื่อนักเรียนทั้งหมดทุกห้อง?',
      description: `คุณต้องการลบรายชื่อนักเรียนทั้งหมดจำนวน ${students.length} คน (ทุกห้อง ป.1/1 - ม.3/2) ใช่หรือไม่?`,
      confirmText: 'ล้างนักเรียนทั้งหมด',
      isDanger: true,
      onConfirm: async () => {
        setStudents([]);
        localStorage.setItem('teacher_app_students_v2', JSON.stringify([]));
        try {
          if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
            await saveStudentsToGas(config.gasWebAppUrl!, []);
          }
          await clearAllStudentsFromFirestore('lukmarn.doloh@bangmaruad.ac.th');
          await fetch('/api/students', {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({ students: [], updatedBy: 'lukmarn.doloh@bangmaruad.ac.th' }),
          });
        } catch {}
        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        showToast('ล้างรายชื่อนักเรียนทั้งหมดเรียบร้อยแล้ว');
      },
    });
  };

  // Restore official master data (587 students & teachers)
  const handleLoadDemoData = () => {
    setConfirmModal({
      isOpen: true,
      title: `โหลดรายชื่อนักเรียนทางการ (${DEFAULT_STUDENTS.length} คน) และคุณครู (${DEFAULT_TEACHERS.length} ท่าน)?`,
      description: `ระบบจะคืนค่ารายชื่อนักเรียนทางการทั้ง 18 ห้อง (${DEFAULT_STUDENTS.length} คน) และคุณครู (${DEFAULT_TEACHERS.length} ท่าน) ให้ตรงตามฐานข้อมูลล่าสุดของโรงเรียนบ้านบางมะรวด`,
      confirmText: 'โหลดข้อมูลทางการ',
      isDanger: false,
      onConfirm: async () => {
        const sigById = new Map(teachers.filter((t) => t.signatureUrl).map((t) => [t.id, t.signatureUrl]));
        const restoredTeachers = DEFAULT_TEACHERS.map((t) => ({
          ...t,
          signatureUrl: sigById.get(t.id) || t.signatureUrl,
        }));
        setStudents(DEFAULT_STUDENTS);
        setTeachers(restoredTeachers);
        localStorage.setItem('teacher_app_students_v2', JSON.stringify(DEFAULT_STUDENTS));
        localStorage.setItem('teacher_app_teachers_v2', JSON.stringify(restoredTeachers));
        try {
          if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
            await Promise.all([
              saveStudentsToGas(config.gasWebAppUrl!, DEFAULT_STUDENTS),
              saveTeachersToGas(config.gasWebAppUrl!, restoredTeachers),
            ]);
          }
          await Promise.all([
            saveStudentsToFirestore(DEFAULT_STUDENTS, 'lukmarn.doloh@bangmaruad.ac.th'),
            saveTeachersToFirestore(restoredTeachers, 'lukmarn.doloh@bangmaruad.ac.th'),
          ]);
        } catch {}
        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        showToast(`โหลดรายชื่อนักเรียนทางการ ${DEFAULT_STUDENTS.length} คน และคุณครู ${restoredTeachers.length} ท่าน เรียบร้อยแล้ว!`);
      },
    });
  };

  return (
    <div className="w-full max-w-4xl mx-auto space-y-4 pb-24">
      {/* Toast Notification Banner */}
      {toastNotification && (
        <div
          className={`fixed top-14 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-2xl shadow-xl flex items-center gap-2 text-xs font-bold text-white transition-all transform animate-fade-in max-w-md ${
            toastNotification.type === 'error'
              ? 'bg-rose-600 border border-rose-400'
              : 'bg-emerald-600 border border-emerald-400'
          }`}
        >
          {toastNotification.type === 'error' ? (
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
          )}
          <span>{toastNotification.message}</span>
        </div>
      )}

      {/* Settings Header */}
      <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="p-2 bg-indigo-100 text-indigo-700 rounded-xl">
            <Settings className="w-5 h-5" />
          </span>
          <div>
            <h2 className="text-base font-bold text-slate-800">
              จัดการข้อมูลระบบ (Admin Management)
            </h2>
            <p className="text-xs text-slate-500">
              อัพโหลดรายชื่อนักเรียนแยกห้อง ครูประจำชั้น วิชา และการสำรอง/กู้คืนข้อมูล
            </p>
          </div>
        </div>

        {/* Quick Backup button in header */}
        <button
          type="button"
          onClick={() => setActiveTab('backup')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 rounded-xl text-xs font-bold transition cursor-pointer self-start sm:self-auto"
        >
          <Database className="w-3.5 h-3.5" />
          <span>สำรอง/กู้คืนระบบ & ล้างข้อมูล</span>
        </button>
      </div>

      {/* Tabs */}
      <div className="flex gap-1.5 overflow-x-auto pb-1 text-xs">
        <button
          type="button"
          onClick={() => setActiveTab('students')}
          className={`px-3.5 py-2 rounded-xl font-semibold flex items-center gap-1.5 flex-shrink-0 transition cursor-pointer ${
            activeTab === 'students'
              ? 'bg-blue-600 text-white shadow-sm'
              : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <Users className="w-3.5 h-3.5" />
          <span>รายชื่อนักเรียน ({students.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('teachers')}
          className={`px-3.5 py-2 rounded-xl font-semibold flex items-center gap-1.5 flex-shrink-0 transition cursor-pointer ${
            activeTab === 'teachers'
              ? 'bg-blue-600 text-white shadow-sm'
              : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <UserCheck className="w-3.5 h-3.5" />
          <span>รายชื่อครู ({teachers.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('subjects')}
          className={`px-3.5 py-2 rounded-xl font-semibold flex items-center gap-1.5 flex-shrink-0 transition cursor-pointer ${
            activeTab === 'subjects'
              ? 'bg-blue-600 text-white shadow-sm'
              : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <BookOpen className="w-3.5 h-3.5" />
          <span>วิชาที่สอน ({subjects.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('periods')}
          className={`px-3.5 py-2 rounded-xl font-semibold flex items-center gap-1.5 flex-shrink-0 transition cursor-pointer ${
            activeTab === 'periods'
              ? 'bg-blue-600 text-white shadow-sm'
              : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <Clock className="w-3.5 h-3.5" />
          <span>ตารางคาบสอน</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('sheets')}
          className={`px-3.5 py-2 rounded-xl font-semibold flex items-center gap-1.5 flex-shrink-0 transition cursor-pointer ${
            activeTab === 'sheets'
              ? 'bg-blue-600 text-white shadow-sm'
              : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <FileSpreadsheet className="w-3.5 h-3.5" />
          <span>Google Sheet</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('school')}
          className={`px-3.5 py-2 rounded-xl font-semibold flex items-center gap-1.5 flex-shrink-0 transition cursor-pointer ${
            activeTab === 'school'
              ? 'bg-blue-600 text-white shadow-sm'
              : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
          }`}
        >
          <School className="w-3.5 h-3.5" />
          <span>ข้อมูลโรงเรียน & PIN</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('backup')}
          className={`px-3.5 py-2 rounded-xl font-bold flex items-center gap-1.5 flex-shrink-0 transition cursor-pointer ${
            activeTab === 'backup'
              ? 'bg-purple-600 text-white shadow-sm'
              : 'bg-white text-purple-700 hover:bg-purple-50 border border-purple-200'
          }`}
        >
          <Database className="w-3.5 h-3.5" />
          <span>สำรอง/กู้คืน & ล้างข้อมูล</span>
        </button>
      </div>

      {/* Tab 1: รายชื่อนักเรียน (แยกเป็นห้อง ป.1-ม.3 แต่ละชั้นมี 2 ห้อง รวม 18 ห้อง) */}
      {activeTab === 'students' && (
        <div className="space-y-4">
          {/* Central Roster Sharing Info Banner */}
          <div className="bg-gradient-to-r from-purple-50 via-indigo-50 to-blue-50 p-4 rounded-2xl border border-purple-200/80 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block"></span>
                <h4 className="text-xs font-bold text-slate-800">
                  ระบบเชื่อมโยงข้อมูลนักเรียนให้คุณครูทุกคนในโรงเรียน
                </h4>
              </div>
              <p className="text-[11px] text-slate-600">
                ข้อมูลนักเรียนที่แอดมิน (<strong>lukmarn.doloh@bangmaruad.ac.th</strong>) กำหนดไว้ รวม {students.length} คน จะถูกซิงค์ให้ครูผู้สอนทุกคนสามารถกดลิงก์ข้อมูลในหน้าบันทึกการสอนได้ทันที
              </p>
            </div>

            <button
              type="button"
              onClick={handlePushStudentsToServer}
              disabled={isPushingStudents}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-bold transition shadow-xs active:scale-95 cursor-pointer disabled:opacity-50 self-start sm:self-auto flex-shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isPushingStudents ? 'animate-spin' : ''}`} />
              <span>{isPushingStudents ? 'กำลังส่งข้อมูล...' : 'ส่งข้อมูลนักเรียนให้ครูทุกคนทันที'}</span>
            </button>
          </div>

          {/* Classroom Selection Grid */}
          <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-slate-800">
                เลือกห้องเรียนเพื่อดูและอัพโหลดรายชื่อนักเรียน (ป.1/1 - ม.3/2 รวม 18 ห้อง):
              </label>
            </div>

            <div className="grid grid-cols-6 sm:grid-cols-9 gap-1.5">
              {classrooms.map((c) => {
                const count = students.filter((s) => s.classroomId === c.id).length;
                const isSelected = selectedClassId === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setSelectedClassId(c.id)}
                    className={`p-2 rounded-xl border text-center transition cursor-pointer ${
                      isSelected
                        ? 'bg-blue-600 text-white border-blue-600 shadow-sm font-bold'
                        : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
                    }`}
                  >
                    <span className="text-xs block font-bold">{c.name}</span>
                    <span className={`text-[10px] block ${isSelected ? 'text-blue-100' : 'text-slate-400'}`}>
                      {count} คน
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Student Add & Upload Card */}
          <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-100">
              <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <Upload className="w-4 h-4 text-blue-600" />
                อัพโหลดรายชื่อนักเรียนห้อง {currentClass?.name} (เลขที่, ชื่อ-นามสกุล)
              </h3>

              <div className="flex items-center gap-2">
                <input
                  ref={studentFileInputRef}
                  type="file"
                  accept=".csv,.txt"
                  onChange={handleStudentFileUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => studentFileInputRef.current?.click()}
                  className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl flex items-center gap-1 shadow-sm active:scale-95 transition cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>อัพโหลด CSV/Text</span>
                </button>
              </div>
            </div>

            {/* Bulk Textarea */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-slate-600 block">
                หรือวางข้อความรายชื่อนักเรียน (รูปแบบ: เลขที่, ชื่อ-นามสกุล หรือ 01 นาย...):
              </label>
              <textarea
                rows={3}
                placeholder="01, เด็กชาย ดานิช ยูโซะ&#10;02, เด็กชาย ฟารุก ดาโอ๊ะ&#10;03, เด็กหญิง นูรีดา มะแซ"
                value={bulkStudentsText}
                onChange={(e) => setBulkStudentsText(e.target.value)}
                className="w-full text-xs bg-slate-50 border border-slate-200 rounded-xl p-2.5 font-sans resize-none"
              />
              <button
                type="button"
                onClick={handleBulkAddStudents}
                disabled={!bulkStudentsText.trim()}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl disabled:opacity-40 cursor-pointer"
              >
                บันทึกรายชื่อที่วางลงห้อง {currentClass?.name}
              </button>
            </div>

            {/* Single Add Form */}
            <div className="pt-2 border-t border-slate-100">
              <span className="text-[11px] font-semibold text-slate-500 block mb-1">
                หรือเพิ่มนักเรียนทีละคน:
              </span>
              <form onSubmit={handleAddStudent} className="flex gap-2 text-xs">
                <input
                  type="text"
                  placeholder="เลขที่"
                  value={newStudentCode}
                  onChange={(e) => setNewStudentCode(e.target.value)}
                  className="w-16 bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-2 text-center"
                />
                <input
                  type="text"
                  placeholder="ชื่อ-นามสกุล เช่น เด็กชาย ดานิช ยูโซะ"
                  value={newStudentName}
                  onChange={(e) => setNewStudentName(e.target.value)}
                  className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2"
                  required
                />
                <button
                  type="submit"
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white font-semibold rounded-xl flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>เพิ่ม</span>
                </button>
              </form>
            </div>
          </div>

          {/* Student List in this classroom */}
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div>
                <h3 className="text-xs font-bold text-slate-800">
                  รายชื่อนักเรียนห้อง {currentClass?.name} ({sortedClassStudents.length} คน)
                </h3>
                <p className="text-[10px] text-slate-400">
                  เรียงตาม: {studentSortBy === 'code' ? 'ลำดับที่ (เลขที่)' : 'ชื่อ-นามสกุล (ก-ฮ)'} • ตัดชื่อซ้ำอัตโนมัติ
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Sort Toggle: ลำดับที่ / ตามชื่อ */}
                <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-xl border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setStudentSortBy('code')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold flex items-center gap-1 transition cursor-pointer ${
                      studentSortBy === 'code'
                        ? 'bg-white text-blue-700 shadow-xs'
                        : 'text-slate-600 hover:text-slate-800'
                    }`}
                  >
                    <ListOrdered className="w-3.5 h-3.5" />
                    <span>เรียงตามลำดับที่</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setStudentSortBy('name')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold flex items-center gap-1 transition cursor-pointer ${
                      studentSortBy === 'name'
                        ? 'bg-white text-blue-700 shadow-xs'
                        : 'text-slate-600 hover:text-slate-800'
                    }`}
                  >
                    <ArrowDownAZ className="w-3.5 h-3.5" />
                    <span>เรียงตามชื่อ (ก-ฮ)</span>
                  </button>
                </div>

                {currentClassStudents.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearClassroomStudents}
                    className="text-xs text-rose-600 hover:text-rose-700 underline cursor-pointer"
                  >
                    ล้างรายชื่อห้องนี้ทั้งหมด
                  </button>
                )}
              </div>
            </div>

            {sortedClassStudents.length > 0 ? (
              <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
                {sortedClassStudents.map((st, idx) => (
                  <div
                    key={st.id}
                    className="p-3 flex items-center justify-between text-xs hover:bg-slate-50 transition"
                  >
                    <div className="flex items-center gap-3">
                      <span className="w-8 h-8 rounded-lg bg-blue-50 text-blue-700 font-bold flex items-center justify-center text-xs flex-shrink-0">
                        {studentSortBy === 'name' ? idx + 1 : st.code}
                      </span>
                      <div>
                        <span className="font-semibold text-slate-800 block">{st.name}</span>
                        {studentSortBy === 'name' && (
                          <span className="text-[10px] text-slate-400">เลขที่ {st.code}</span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteStudent(st.id)}
                      className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition cursor-pointer"
                      title="ลบนักเรียน"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-8 text-center text-xs text-slate-400">
                ยังไม่มีรายชื่อนักเรียนในห้อง {currentClass?.name} กรุณาอัพโหลดไฟล์หรือพิมพ์รายชื่อด้านบน
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 2: รายชื่อครูผู้สอน พร้อมกำหนดครูประจำชั้น */}
      {activeTab === 'teachers' && (
        <div className="space-y-4">
          <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-sm space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <UserCheck className="w-4 h-4 text-blue-600" />
                  จัดการรายชื่อครูผู้สอน ({teachers.length} ท่าน)
                </h3>
                <p className="text-[11px] text-slate-400">
                  รายชื่อครูทางการโรงเรียนบ้านบางมะรวด พร้อมระบบซิงค์ข้อมูลไปยังครูทุกคนทันที
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const hasGas = isValidGasWebAppUrl(config.gasWebAppUrl);
                      if (hasGas) {
                        await saveTeachersToGas(config.gasWebAppUrl!, teachers);
                      }
                      await saveTeachersToFirestore(teachers, 'lukmarn.doloh@bangmaruad.ac.th');
                      fetch('/api/teachers', {
                        method: 'POST',
                        headers: getAuthHeaders(),
                        body: JSON.stringify({ teachers }),
                      }).catch(() => {});
                      showToast(
                        hasGas
                          ? `ส่งรายชื่อครู ${teachers.length} ท่าน ขึ้น Google Sheet (ผ่าน Google Script) เรียบร้อยแล้ว!`
                          : `ส่งรายชื่อครู ${teachers.length} ท่าน ขึ้นระบบคลาวด์สำเร็จ! ครูทุกคนจะได้รับรายชื่อทันที`
                      );
                    } catch (e: any) {
                      showToast(`เกิดข้อผิดพลาด: ${e.message}`, 'error');
                    }
                  }}
                  className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-sm active:scale-95 transition cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>ซิงค์รายชื่อให้ทุกคน ({teachers.length} ท่าน)</span>
                </button>

                <button
                  type="button"
                  onClick={handleResetTeachersToDefault}
                  className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl flex items-center gap-1.5 transition cursor-pointer"
                  title={`คืนค่ารายชื่อครู ${DEFAULT_TEACHERS.length} ท่านตามรายชื่อทางการ`}
                >
                  <RotateCcw className="w-3.5 h-3.5 text-slate-500" />
                  <span>คืนค่ารายชื่อ {DEFAULT_TEACHERS.length} ท่าน</span>
                </button>
              </div>
            </div>

            {/* Credential & Role Management Toolbar */}
            <div className="p-3 rounded-xl bg-gradient-to-r from-indigo-50/90 to-purple-50/80 border border-indigo-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
              <div>
                <div className="font-bold text-indigo-950 flex items-center gap-1.5">
                  <KeyRound className="w-4 h-4 text-indigo-600" />
                  <span>จัดการบัญชีผู้ใช้ (Username / Password) และสิทธิ์ 3 ระดับ</span>
                </div>
                <p className="text-[11px] text-indigo-800/80 mt-0.5">
                  ตั้งค่าแล้ว {teachers.filter((t) => Boolean(t.hasPassword)).length}/{teachers.length} ท่าน • รหัสผ่านถูกเข้ารหัสก่อนบันทึกลง Google Sheet
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={isManagingCredentials}
                  onClick={() => void handleBatchGenerateCredentials('generateMissing')}
                  className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl text-[11px] flex items-center gap-1 shadow-xs transition cursor-pointer disabled:opacity-60"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>{isManagingCredentials ? 'กำลังสร้าง...' : 'สร้าง User & Password ให้ครูที่ยังไม่มี'}</span>
                </button>
                <button
                  type="button"
                  disabled={isManagingCredentials}
                  onClick={() =>
                    setConfirmModal({
                      isOpen: true,
                      title: 'ยืนยันรีเซ็ตรหัสผ่านครูทุกท่าน (ยกเว้นแอดมิน)?',
                      description:
                        'ระบบจะสุ่มสร้างรหัสผ่านใหม่ให้คุณครูและครูประจำชั้นทุกท่าน (บัญชีแอดมินยังคงรหัสผ่านเดิม) และซิงค์ขึ้น Google Sheet ทันที รหัสผ่านเดิมของครูจะไม่สามารถใช้งานได้อีก',
                      confirmText: 'ยืนยันรีเซ็ตรหัสผ่านทั้งหมด',
                      isDanger: true,
                      onConfirm: () => {
                        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
                        void handleBatchGenerateCredentials('regenerateAllNonAdmin');
                      },
                    })
                  }
                  className="px-3 py-1.5 bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 font-bold rounded-xl text-[11px] flex items-center gap-1 transition cursor-pointer disabled:opacity-60"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>รีเซ็ต/สร้างใหม่ทั้งหมด</span>
                </button>
              </div>
            </div>

            {/* Single Teacher Add Form */}
            <div className="pt-2 border-t border-slate-100">
              <span className="text-[11px] font-semibold text-slate-500 block mb-1.5">
                เพิ่มครูเพิ่มเติมทีละท่าน:
              </span>
              <form onSubmit={handleAddTeacher} className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs">
                <input
                  type="text"
                  placeholder="ชื่อ-นามสกุล เช่น นายลุกมาน ดอเลาะ"
                  value={newTeacherName}
                  onChange={(e) => setNewTeacherName(e.target.value)}
                  className="sm:col-span-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2"
                  required
                />
                <input
                  type="email"
                  placeholder="อีเมล (ไม่บังคับ)"
                  value={newTeacherEmail}
                  onChange={(e) => setNewTeacherEmail(e.target.value)}
                  className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2"
                />
                <select
                  value={newTeacherHomeroom}
                  onChange={(e) => setNewTeacherHomeroom(e.target.value)}
                  className="bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-2 cursor-pointer font-medium"
                >
                  <option value="">-- ไม่ระบุครูประจำชั้น --</option>
                  {classrooms.map((c) => (
                    <option key={c.id} value={c.id}>
                      ครูประจำชั้น {c.name}
                    </option>
                  ))}
                </select>
                <div className="sm:col-span-4 flex justify-end">
                  <button
                    type="submit"
                    className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white font-bold rounded-xl flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>เพิ่มครูผู้สอน</span>
                  </button>
                </div>
              </form>
            </div>
          </div>

          {/* Teacher List */}
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
            <input
              ref={teacherSigInputRef}
              type="file"
              accept="image/*"
              onChange={handleTeacherSignatureFileChange}
              className="hidden"
            />
            <div className="p-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div>
                <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <PenTool className="w-3.5 h-3.5 text-blue-600" />
                  <span>
                    รายชื่อครูผู้สอนและลายเซ็นสำหรับพิมพ์รายงาน ({teachers.length} ท่าน)
                  </span>
                </h3>
                <p className="text-[10px] text-slate-400">
                  อัปโหลดรูปลายเซ็น (แนะนำไฟล์ PNG พื้นหลังโปร่งใส) เพื่อให้ปรากฏอัตโนมัติในใบสรุปก่อนพิมพ์ของครูประจำชั้นแต่ละห้อง
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center bg-slate-100 p-0.5 rounded-xl text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setTeacherFilterMode('all')}
                    className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                      teacherFilterMode === 'all'
                        ? 'bg-white text-slate-800 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    ทั้งหมด ({teachers.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setTeacherFilterMode('homeroom')}
                    className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                      teacherFilterMode === 'homeroom'
                        ? 'bg-white text-blue-700 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    เฉพาะครูประจำชั้น ({teachers.filter((t) => Boolean(t.homeroomClassroomId)).length})
                  </button>
                </div>
                <input
                  type="text"
                  placeholder="ค้นหาชื่อครู/ห้อง..."
                  value={teacherSearch}
                  onChange={(e) => setTeacherSearch(e.target.value)}
                  className="text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 w-full sm:w-44"
                />
              </div>
            </div>
            <div className="divide-y divide-slate-100 max-h-[480px] overflow-y-auto">
              {teachers
                .filter((t) => {
                  if (teacherFilterMode === 'homeroom' && !t.homeroomClassroomId) return false;
                  if (!teacherSearch.trim()) return true;
                  return (
                    t.name.toLowerCase().includes(teacherSearch.toLowerCase()) ||
                    (t.homeroomClassName && t.homeroomClassName.includes(teacherSearch))
                  );
                })
                .map((t, idx) => {
                  const tRole = resolveTeacherRole(t);
                  const tUsername = deriveDefaultTeacherUsername(t);
                  return (
                  <div
                    key={t.id}
                    className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs hover:bg-slate-50 transition"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-7 h-7 rounded-full bg-indigo-50 text-indigo-700 font-bold flex items-center justify-center text-xs flex-shrink-0">
                        {idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-slate-800">{t.name}</span>
                          <span
                            className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                              tRole === 'admin'
                                ? 'bg-purple-100 text-purple-800'
                                : tRole === 'homeroom'
                                ? 'bg-blue-100 text-blue-800'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {formatRoleLabel(tRole, t.homeroomClassName)}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded-md text-[10px] font-semibold ${
                              t.hasPassword
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-amber-50 text-amber-700 border border-amber-200'
                            }`}
                          >
                            {t.hasPassword ? 'ตั้งรหัสผ่านแล้ว' : 'ยังไม่ตั้งรหัสผ่าน'}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-500 mt-0.5">
                          <span className="font-mono font-semibold text-indigo-700">@{tUsername}</span>
                          {t.email && <span className="truncate text-slate-400">• {t.email}</span>}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center flex-wrap gap-1.5 self-end sm:self-center flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => openCredentialEditModal(t)}
                        className="px-2.5 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-xl text-[11px] font-bold flex items-center gap-1 transition cursor-pointer"
                        title="แก้ไข Username, สิทธิ์การใช้งาน และรหัสผ่าน"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>บัญชี/รหัสผ่าน</span>
                      </button>

                      {t.signatureUrl ? (
                        <div className="flex items-center gap-1.5 bg-white border border-emerald-200 rounded-xl p-1 pl-2">
                          <img
                            src={t.signatureUrl}
                            alt={`ลายเซ็น ${t.name}`}
                            className="h-7 w-20 object-contain"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              uploadingSigTeacherIdRef.current = t.id;
                              setUploadingSigTeacherId(t.id);
                              teacherSigInputRef.current?.click();
                            }}
                            className="px-2 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded-lg text-[10px] font-bold transition cursor-pointer"
                            title="เปลี่ยนรูปลายเซ็น"
                          >
                            เปลี่ยนรูป
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveTeacherSignature(t.id)}
                            className="p-1 text-slate-400 hover:text-rose-600 rounded-lg transition cursor-pointer"
                            title="ลบลายเซ็น"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            uploadingSigTeacherIdRef.current = t.id;
                            setUploadingSigTeacherId(t.id);
                            teacherSigInputRef.current?.click();
                          }}
                          className="px-2.5 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded-xl text-[11px] font-bold flex items-center gap-1 transition cursor-pointer"
                          title="อัปโหลดไฟล์รูปลายเซ็น"
                        >
                          <Upload className="w-3 h-3" />
                          <span>เพิ่มรูปลายเซ็น</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleDeleteTeacher(t.id)}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition cursor-pointer"
                        title="ลบคุณครูท่านนี้"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  );
                })}
            </div>
          </div>
        </div>
      )}

      {/* Tab 3: วิชาที่สอน (Subjects) */}
      {activeTab === 'subjects' && (
        <div className="space-y-4">
          <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <BookOpen className="w-4 h-4 text-blue-600" />
                จัดการรายวิชาที่สอน ({subjects.length} วิชา)
              </h3>
              <button
                type="button"
                onClick={handleResetDefaultSubjects}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl flex items-center gap-1 text-[11px] transition cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>รีเซ็ตเป็นรายวิชาหลัก ({DEFAULT_SUBJECTS.length} วิชา)</span>
              </button>
            </div>

            <form onSubmit={handleAddSubject} className="flex gap-2 text-xs">
              <input
                type="text"
                placeholder="ชื่อวิชา เช่น ภาษาอาหรับ, อัล-กุรฺอาน..."
                value={newSubjectName}
                onChange={(e) => setNewSubjectName(e.target.value)}
                className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2"
                required
              />
              <button
                type="submit"
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>เพิ่มวิชา</span>
              </button>
            </form>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {subjects.map((subj) => (
                <div
                  key={subj}
                  className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/60 flex items-center justify-between text-xs"
                >
                  <span className="font-semibold text-slate-800">{subj}</span>
                  <button
                    type="button"
                    onClick={() => handleDeleteSubject(subj)}
                    className="text-slate-400 hover:text-rose-600 p-1 cursor-pointer"
                    title="ลบวิชา"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Tab 4: ตารางคาบสอน (8 คาบ) */}
      {activeTab === 'periods' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4 space-y-3">
          <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
            <Clock className="w-4 h-4 text-blue-600" />
            ตารางคาบสอนประจำวัน (คาบที่ 1 - 8)
          </h3>
          <div className="divide-y divide-slate-100">
            {periods.map((p) => (
              <div key={p.id} className="py-2.5 flex items-center justify-between text-xs">
                <div className="flex items-center gap-3">
                  <span className="w-8 h-8 rounded-lg bg-blue-50 text-blue-700 font-bold flex items-center justify-center text-xs">
                    {p.id}
                  </span>
                  <div>
                    <span className="font-bold text-slate-800 block">{p.name}</span>
                    <span className="text-[10px] text-slate-500">{p.time}</span>
                  </div>
                </div>
                <span className="px-2.5 py-1 bg-slate-100 rounded-lg text-[11px] font-mono text-slate-600">
                  {p.startTime} - {p.endTime} น.
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tab 5: ตั้งค่า Google Sheet & Google Apps Script */}
      {activeTab === 'sheets' && (
        <div className="space-y-4">
          {/* Primary Free Mode: Google Apps Script Web App Card */}
          <div className="bg-white rounded-2xl border-2 border-emerald-200 shadow-sm p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-emerald-100">
              <div className="flex items-start gap-2.5">
                <span className="p-2 bg-emerald-100 text-emerald-700 rounded-xl flex-shrink-0">
                  <Link2 className="w-5 h-5" />
                </span>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-bold text-slate-900">
                      เชื่อมต่อ Google Sheet ผ่าน Google Apps Script (ฟรี 100% — ไม่ใช้ Firestore)
                    </h3>
                    <span
                      className={`px-2.5 py-0.5 rounded-md text-[10px] font-bold border ${
                        isGasConfigured
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-amber-50 text-amber-700 border-amber-200'
                      }`}
                    >
                      {isGasConfigured ? 'เชื่อมต่อแล้ว' : 'ยังไม่ได้เชื่อมต่อ URL'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    ใช้ Google Sheet ของโรงเรียนเป็นฐานข้อมูลกลางทั้งหมด (บันทึกการสอน รายชื่อนักเรียน รายชื่อครู ลายเซ็น และการตั้งค่า) ไม่ติดโควตา Firestore และครูไม่ต้องกดแชร์สิทธิ์ Google Sheet เอง
                  </p>
                </div>
              </div>
            </div>

            {/* Disable Firestore Toggle */}
            <label className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200 cursor-pointer">
              <div className="flex items-start gap-2.5">
                <Power
                  className={`w-4 h-4 mt-0.5 flex-shrink-0 ${
                    config.disableFirestore ? 'text-emerald-600' : 'text-slate-400'
                  }`}
                />
                <div className="text-xs">
                  <span className="font-bold text-slate-900 block">
                    ปิดการใช้ Firestore (ใช้ Google Sheet ผ่าน Google Script อย่างเดียวฟรี 100%)
                  </span>
                  <span className="text-[11px] text-slate-600 block mt-0.5">
                    เมื่อเปิดโหมดนี้ ระบบจะหยุดอ่าน/เขียนข้อมูลลง Firestore ทั้งหมด เพื่อไม่ให้เกินขีดจำกัดการใช้งานฟรี
                  </span>
                </div>
              </div>
              <input
                type="checkbox"
                checked={Boolean(config.disableFirestore)}
                onChange={(e) => handleToggleDisableFirestore(e.target.checked)}
                className="w-5 h-5 accent-emerald-600 rounded cursor-pointer flex-shrink-0"
              />
            </label>

            {/* Web App URL Input */}
            <div className="space-y-2 text-xs">
              <label className="block font-bold text-slate-800">
                Google Apps Script Web App URL (<span className="font-mono text-emerald-700">.../exec</span>):
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="url"
                  placeholder="https://script.google.com/macros/s/xxxxxxxxxxxxxxxx/exec"
                  value={gasUrlInput}
                  onChange={(e) => setGasUrlInput(e.target.value)}
                  className="flex-1 bg-slate-50 border border-slate-300 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 rounded-xl px-3.5 py-2.5 font-mono text-xs text-slate-800 outline-none"
                />
                {config.spreadsheetUrl && (
                  <a
                    href={config.spreadsheetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3.5 py-2.5 bg-blue-50 text-blue-700 hover:bg-blue-100 rounded-xl border border-blue-200 flex items-center justify-center gap-1.5 font-bold whitespace-nowrap"
                  >
                    <span>เปิดดู Google Sheet</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
              {gasUrlInput.trim() && !isValidGasWebAppUrl(gasUrlInput) && (
                <p className="text-[11px] text-rose-600 font-semibold">
                  URL ต้องขึ้นต้นด้วย https://script.google.com/macros/... และลงท้ายด้วย /exec
                </p>
              )}
            </div>

            {/* GAS Actions */}
            <div className="flex flex-wrap gap-2 text-xs">
              <button
                type="button"
                onClick={handleSaveAndTestGas}
                disabled={isTestingGas || isPushingAllGas || isPullingAllGas}
                className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl flex items-center gap-1.5 shadow-sm active:scale-95 transition cursor-pointer disabled:opacity-60"
              >
                <CheckCircle2 className={`w-4 h-4 ${isTestingGas ? 'animate-pulse' : ''}`} />
                <span>{isTestingGas ? 'กำลังทดสอบการเชื่อมต่อ...' : 'บันทึกและทดสอบการเชื่อมต่อ'}</span>
              </button>

              <button
                type="button"
                onClick={handlePushAllToGas}
                disabled={isTestingGas || isPushingAllGas || isPullingAllGas || !isValidGasWebAppUrl(activeGasUrl)}
                className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl flex items-center gap-1.5 shadow-sm active:scale-95 transition cursor-pointer disabled:opacity-50"
              >
                <Upload className={`w-4 h-4 ${isPushingAllGas ? 'animate-bounce' : ''}`} />
                <span>{isPushingAllGas ? 'กำลังส่งข้อมูลขึ้น Sheet...' : 'ซิงค์ข้อมูลทั้งหมดขึ้น Sheet (Push)'}</span>
              </button>

              <button
                type="button"
                onClick={handlePullAllFromGas}
                disabled={isTestingGas || isPushingAllGas || isPullingAllGas || !isValidGasWebAppUrl(activeGasUrl)}
                className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl flex items-center gap-1.5 shadow-sm active:scale-95 transition cursor-pointer disabled:opacity-50"
              >
                <Download className={`w-4 h-4 ${isPullingAllGas ? 'animate-bounce' : ''}`} />
                <span>{isPullingAllGas ? 'กำลังดึงข้อมูลจาก Sheet...' : 'ดึงข้อมูลทั้งหมดจาก Sheet (Pull)'}</span>
              </button>

              <button
                type="button"
                disabled={isExportingGas}
                onClick={() => handleCopyGasFile('code')}
                className="px-3.5 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 font-bold rounded-xl flex items-center gap-1.5 transition cursor-pointer disabled:opacity-60"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>คัดลอก Code.gs</span>
              </button>

              <button
                type="button"
                disabled={isExportingGas}
                onClick={() => handleDownloadGasFiles('code')}
                className="px-3.5 py-2.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 font-bold rounded-xl flex items-center gap-1.5 transition cursor-pointer disabled:opacity-60"
              >
                <FileCode2 className="w-3.5 h-3.5 text-indigo-600" />
                <span>ดาวน์โหลด Code.gs</span>
              </button>

              {isGasConfigured && (
                <button
                  type="button"
                  onClick={handleDisconnectGas}
                  className="px-3 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-semibold rounded-xl flex items-center gap-1 transition cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>ยกเลิก URL</span>
                </button>
              )}
            </div>

            {/* GAS Connection Status Panel */}
            {gasStatusInfo && (
              <div
                className={`p-3.5 rounded-xl border text-xs space-y-1 ${
                  gasStatusInfo.ok
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}
              >
                <div className="flex items-center gap-1.5 font-bold">
                  {gasStatusInfo.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0" />
                  )}
                  <span>{gasStatusInfo.message}</span>
                </div>
                {gasStatusInfo.countsText && (
                  <p className="text-[11px] pl-5.5 font-medium">{gasStatusInfo.countsText}</p>
                )}
                {gasStatusInfo.spreadsheetUrl && (
                  <p className="text-[11px] pl-5.5">
                    ไฟล์ชีตที่เชื่อมอยู่:{' '}
                    <a
                      href={gasStatusInfo.spreadsheetUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline font-bold text-blue-700 break-all"
                    >
                      {gasStatusInfo.spreadsheetUrl}
                    </a>
                  </p>
                )}
              </div>
            )}

            {/* 4-Step Thai Setup Guide for Google Apps Script */}
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 text-xs space-y-2.5">
              <h4 className="font-bold text-slate-800 flex items-center gap-1.5">
                <Code2 className="w-4 h-4 text-emerald-600" />
                <span>วิธีติดตั้ง Google Apps Script เพื่อเชื่อมต่อ Google Sheet ฟรี (ทำครั้งเดียว)</span>
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="p-2.5 bg-white rounded-xl border border-slate-200/80 space-y-1">
                  <div className="font-bold text-slate-800 flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-full bg-emerald-600 text-white flex items-center justify-center text-[11px]">1</span>
                    <span>คัดลอกโค้ด Code.gs</span>
                  </div>
                  <p className="text-[11px] text-slate-600">
                    กดปุ่ม <b>"คัดลอก Code.gs"</b> หรือ <b>"ดาวน์โหลด Code.gs"</b> ด้านบน
                  </p>
                </div>
                <div className="p-2.5 bg-white rounded-xl border border-slate-200/80 space-y-1">
                  <div className="font-bold text-slate-800 flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-full bg-emerald-600 text-white flex items-center justify-center text-[11px]">2</span>
                    <span>วางใน script.google.com</span>
                  </div>
                  <p className="text-[11px] text-slate-600">
                    เปิด <b>script.google.com</b> &gt; New Project &gt; ลบโค้ดเดิมแล้ววาง <b>Code.gs</b> จากนั้นกดบันทึก
                  </p>
                </div>
                <div className="p-2.5 bg-white rounded-xl border border-slate-200/80 space-y-1">
                  <div className="font-bold text-slate-800 flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-full bg-emerald-600 text-white flex items-center justify-center text-[11px]">3</span>
                    <span>Deploy เป็น Web App</span>
                  </div>
                  <p className="text-[11px] text-slate-600">
                    กด <b>Deploy &gt; New deployment &gt; Web app</b> เลือก Execute as: <b>Me</b> และ Who has access: <b>Anyone (ทุกคน)</b>
                  </p>
                </div>
                <div className="p-2.5 bg-white rounded-xl border border-slate-200/80 space-y-1">
                  <div className="font-bold text-slate-800 flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-full bg-emerald-600 text-white flex items-center justify-center text-[11px]">4</span>
                    <span>วางลิงก์ /exec &amp; Push ข้อมูล</span>
                  </div>
                  <p className="text-[11px] text-slate-600">
                    นำ Web app URL มาวางด้านบน กด <b>"บันทึกและทดสอบการเชื่อมต่อ"</b> แล้วกด <b>"ซิงค์ข้อมูลทั้งหมดขึ้น Sheet (Push)"</b>
                  </p>
                </div>
              </div>
              <p className="text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
                <b>แนะนำ:</b> เมื่อเชื่อมต่อแล้ว แอดมินสามารถกดปุ่ม <b>"แชร์ / QR Code"</b> ที่แถบด้านบนเพื่อส่งลิงก์ให้ครูสแกนเปิดใช้งาน โดยระบบจะตั้งค่า Google Script URL ให้อัตโนมัติทุกคน
              </p>
            </div>
          </div>

          {/* Secondary / Optional OAuth Google Sheet Card */}
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5 space-y-4">
            <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
              <FileSpreadsheet className="w-5 h-5 text-emerald-600" />
              <h3 className="text-sm font-bold text-slate-800">
                การเชื่อมโยง Google Sheet โดยตรง (ตัวเลือกเสริมผ่านบัญชี Google OAuth)
              </h3>
            </div>

            <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs space-y-2.5">
              <p className="text-emerald-900 font-semibold leading-relaxed">
                ระบบจัดเก็บข้อมูลลง Google Sheet แบบ <span className="underline">2 ชั้นอัตโนมัติ</span> ทั้งใน
                <b> ชีตรวม ({config.sheetName || 'บันทึกการสอน'})</b> และ <b>แท็บแยกตามห้องเรียนทั้ง {classrooms.length} ห้อง ({classrooms[0]?.name || 'ป.1/1'} – {classrooms[classrooms.length - 1]?.name || 'ม.3/2'})</b> ทุกครั้งที่มีการบันทึก แก้ไข หรือลบคาบสอน
              </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleCreateNewGoogleSheet}
                disabled={isCreatingSheet || isDistributingSheets}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl flex items-center gap-1.5 shadow-sm active:scale-95 transition cursor-pointer disabled:opacity-60"
              >
                <Plus className="w-4 h-4" />
                <span>{isCreatingSheet ? 'กำลังสร้างชีต (รวม + 18 ห้อง)...' : 'สร้าง Google Sheet ใหม่ (ชีตรวม + 18 ห้อง)'}</span>
              </button>

              {config.spreadsheetId && (
                <button
                  type="button"
                  disabled={isCreatingSheet || isDistributingSheets}
                  onClick={async () => {
                    if (!accessToken) {
                      showToast('กรุณาลงชื่อเข้าใช้ Google เพื่อจัดเรียงข้อมูลลงแท็บห้อง', 'error');
                      await onGoogleSignIn();
                      return;
                    }
                    setIsDistributingSheets(true);
                    setSheetProgressMsg('กำลังเตรียมสร้างแท็บห้องเรียน...');
                    try {
                      const result = await distributeLogsAcrossClassroomSheets(
                        accessToken,
                        config.spreadsheetId,
                        logs,
                        config.sheetName || 'บันทึกการสอน',
                        classrooms.map((c) => c.name),
                        (msg) => setSheetProgressMsg(msg)
                      );
                      if (setLogs && logs.some((l) => !l.syncedToGoogleSheets)) {
                        setLogs((prev) => prev.map((l) => ({ ...l, syncedToGoogleSheets: true })));
                      }
                      setSheetSuccessMessage(
                        `สร้างแท็บครบ ${result.tabsTotal} แผ่น และกระจายข้อมูลสำเร็จ (เพิ่มใหม่ ${result.appendedCount} รายการ, อัปเดต ${result.updatedCount} รายการ)`
                      );
                      showToast('สร้างแท็บ 18 ห้องและกระจายข้อมูลลงแต่ละห้องเรียบร้อยแล้ว!');
                    } catch (err: any) {
                      showToast(`กระจายข้อมูลไม่สำเร็จ: ${err?.message || 'เกิดข้อผิดพลาด'}`, 'error');
                    } finally {
                      setIsDistributingSheets(false);
                      setSheetProgressMsg(null);
                    }
                  }}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl flex items-center gap-1.5 shadow-sm active:scale-95 transition cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-4 h-4 ${isDistributingSheets ? 'animate-spin' : ''}`} />
                  <span>
                    {isDistributingSheets
                      ? 'กำลังสร้างแท็บและกระจายข้อมูล...'
                      : 'สร้างแท็บ 18 ห้อง & กระจายข้อมูลเดิมเข้าแต่ละห้อง'}
                  </span>
                </button>
              )}
            </div>
            {sheetProgressMsg && (
              <p className="text-blue-700 font-semibold text-xs pt-1">{sheetProgressMsg}</p>
            )}
            {sheetSuccessMessage && (
              <p className="text-emerald-700 font-bold text-xs pt-1">{sheetSuccessMessage}</p>
            )}
          </div>

          <div className="space-y-3 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Google Spreadsheet ID:
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={config.spreadsheetId}
                  onChange={(e) => {
                    const id = e.target.value.trim();
                    setConfig({
                      ...config,
                      spreadsheetId: id,
                      spreadsheetUrl: id ? `https://docs.google.com/spreadsheets/d/${id}/edit` : '',
                    });
                  }}
                  className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 font-mono text-slate-800"
                />
                {config.spreadsheetUrl && (
                  <a
                    href={config.spreadsheetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-2 bg-blue-50 text-blue-700 hover:bg-blue-100 rounded-xl border border-blue-200 flex items-center gap-1 font-semibold"
                  >
                    เปิดดู <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                ชื่อแท็บชีต (Sheet Tab Name):
              </label>
              <input
                type="text"
                value={config.sheetName}
                onChange={(e) => setConfig({ ...config, sheetName: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2"
              />
            </div>

            {/* Save sheet config to cloud button */}
            <div className="pt-2">
              <button
                type="button"
                onClick={async () => {
                  try {
                    const hasGas = isValidGasWebAppUrl(config.gasWebAppUrl);
                    if (hasGas) {
                      await saveConfigToGas(config.gasWebAppUrl!, config);
                    }
                    await saveSchoolConfigToFirestore(config);
                    fetch('/api/config', {
                      method: 'POST',
                      headers: getAuthHeaders(),
                      body: JSON.stringify(config),
                    }).catch(() => {});
                    showToast(
                      hasGas || config.disableFirestore
                        ? 'บันทึกการตั้งค่า Google Sheet ขึ้น Google Script เรียบร้อยแล้ว!'
                        : 'บันทึกการตั้งค่า Google Sheet ขึ้นระบบกลาง Firestore เรียบร้อยแล้ว!'
                    );
                  } catch (e: any) {
                    showToast(`บันทึกไม่สำเร็จ: ${e.message}`, 'error');
                  }
                }}
                className="w-full sm:w-auto px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl shadow-sm transition active:scale-95 flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  {config.disableFirestore || isGasConfigured
                    ? 'บันทึกการตั้งค่า Google Sheet'
                    : 'บันทึกและซิงค์การตั้งค่าชีตลงระบบกลาง (Firestore)'}
                </span>
              </button>
            </div>

            {/* CRITICAL STEP-BY-STEP GUIDE: How to Share Google Sheet with Editor Access */}
            <div className="mt-4 p-4 rounded-2xl bg-gradient-to-br from-amber-50 to-orange-50 border border-amber-300 text-xs text-slate-800 space-y-3 shadow-sm">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
                <div>
                  <h4 className="font-bold text-amber-900 text-sm">
                    ⚠️ คำแนะนำสำคัญ: วิธีเปิดสิทธิ์ให้ครูทุกคนบันทึกข้อมูลลง Google Sheet ของแอดมินได้
                  </h4>
                  <p className="text-[11px] text-amber-800 mt-1 leading-relaxed">
                    ตามระบบความปลอดภัยของ Google Workspace หากแอดมิน (<b>lukmarn.doloh@bangmaruad.ac.th</b>) ไม่ได้เปิดสิทธิ์แชร์ชีต คุณครูท่านอื่นที่ลงชื่อเข้าใช้ด้วยอีเมลตนเองจะไม่สามารถส่งข้อมูลเข้าชีตได้ (จะติด Error 403: The caller does not have permission) เพื่อให้ข้อมูลของครูทุกคนบันทึกลงชีตนี้ได้ โปรดทำตามขั้นตอนนี้:
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                <div className="p-3 bg-white/90 rounded-xl border border-amber-200 space-y-1">
                  <div className="flex items-center gap-1.5 font-bold text-slate-800 text-xs">
                    <span className="w-5 h-5 rounded-full bg-amber-500 text-white flex items-center justify-center text-[11px]">1</span>
                    <span>เปิด Google Sheet</span>
                  </div>
                  <p className="text-[11px] text-slate-600">
                    คลิกปุ่ม <b>"เปิดดู"</b> สีฟ้าด้านบน เพื่อเปิดหน้าต่าง Google Spreadsheet ของท่าน
                  </p>
                </div>

                <div className="p-3 bg-white/90 rounded-xl border border-amber-200 space-y-1">
                  <div className="flex items-center gap-1.5 font-bold text-slate-800 text-xs">
                    <span className="w-5 h-5 rounded-full bg-amber-500 text-white flex items-center justify-center text-[11px]">2</span>
                    <span>กดปุ่ม "แชร์" (Share)</span>
                  </div>
                  <p className="text-[11px] text-slate-600">
                    ที่มุมขวาบนของ Google Sheet ให้กดปุ่ม <b>"แชร์" (Share)</b> สีน้ำเงิน
                  </p>
                </div>

                <div className="p-3 bg-white/90 rounded-xl border border-amber-200 space-y-1">
                  <div className="flex items-center gap-1.5 font-bold text-slate-800 text-xs">
                    <span className="w-5 h-5 rounded-full bg-amber-500 text-white flex items-center justify-center text-[11px]">3</span>
                    <span>เลือกการเข้าถึงทั่วไป</span>
                  </div>
                  <p className="text-[11px] text-slate-600">
                    ตรง <b>"การเข้าถึงทั่วไป" (General Access)</b> เปลี่ยนจาก "จำกัด" เป็น <b>"ทุกคนใน โรงเรียนบ้านบางมะรวด ที่มีลิงก์"</b> หรือ "ทุกคนที่มีลิงก์"
                  </p>
                </div>

                <div className="p-3 bg-white/90 rounded-xl border border-amber-200 space-y-1">
                  <div className="flex items-center gap-1.5 font-bold text-slate-800 text-xs">
                    <span className="w-5 h-5 rounded-full bg-amber-500 text-white flex items-center justify-center text-[11px]">4</span>
                    <span>กำหนดสิทธิ์เป็น "ผู้แก้ไข"</span>
                  </div>
                  <p className="text-[11px] text-slate-600">
                    เปลี่ยนบทบาทด้านขวาจาก "ผู้มีสิทธิ์อ่าน" (Viewer) เป็น <b>"ผู้แก้ไข" (Editor)</b> แล้วกด <b>"เสร็จสิ้น"</b>
                  </p>
                </div>
              </div>

              <div className="p-2.5 bg-blue-50/80 rounded-xl border border-blue-200 flex items-center gap-2 text-[11px] text-blue-900">
                <CheckCircle2 className="w-4 h-4 text-blue-600 flex-shrink-0" />
                <span>
                  <b>เคล็ดลับ:</b> หากมีข้อมูลของครูที่บันทึกไว้ในระบบแต่ยังไม่เข้าชีต แอดมินสามารถไปที่หน้า <b>"แดชบอร์ด"</b> แล้วกดปุ่ม <b>"ซิงค์ลง Google Sheet"</b> เพื่อส่งข้อมูลทั้งหมดเข้าชีตได้ทันทีทุกเมื่อ
                </span>
              </div>
            </div>

            {/* GAS Export Card inside Sheets Tab */}
            <div className="mt-4 p-4 rounded-2xl bg-gradient-to-br from-indigo-50 via-blue-50 to-slate-50 border border-indigo-200 space-y-3">
              <div className="flex items-start gap-2.5">
                <Code2 className="w-5 h-5 text-indigo-600 flex-shrink-0 mt-0.5" />
                <div className="flex-1">
                  <h4 className="font-bold text-indigo-950 text-sm">
                    ส่งออกไฟล์สำหรับใช้งานบน Google Apps Script (script.google.com)
                  </h4>
                  <p className="text-[11px] text-indigo-800 mt-0.5 leading-relaxed">
                    ดาวน์โหลดไฟล์ <b>code.gs</b> และ <b>index.html</b> ที่มีข้อมูลโรงเรียน ครู ({teachers.length} ท่าน) นักเรียน ({students.length} คน) และโลโก้ครบถ้วน นำไป Deploy เป็น Web App บน script.google.com พร้อมเชื่อม Google Sheet อัตโนมัติ
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isExportingGas}
                  onClick={() => handleDownloadGasFiles('both')}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl flex items-center gap-1.5 shadow-sm active:scale-95 transition cursor-pointer disabled:opacity-60"
                >
                  <Download className="w-4 h-4" />
                  <span>{isExportingGas ? 'กำลังสร้างไฟล์...' : 'ดาวน์โหลดทั้ง code.gs และ index.html'}</span>
                </button>
                <button
                  type="button"
                  disabled={isExportingGas}
                  onClick={() => handleDownloadGasFiles('code')}
                  className="px-3 py-2 bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold rounded-xl flex items-center gap-1.5 transition cursor-pointer"
                >
                  <FileCode2 className="w-3.5 h-3.5" />
                  <span>code.gs</span>
                </button>
                <button
                  type="button"
                  disabled={isExportingGas}
                  onClick={() => handleDownloadGasFiles('html')}
                  className="px-3 py-2 bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold rounded-xl flex items-center gap-1.5 transition cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>index.html</span>
                </button>
              </div>
            </div>
          </div>
          </div>
        </div>
      )}

      {/* Tab 6: ข้อมูลโรงเรียน & PIN & ผู้รับรองรายงาน */}
      {activeTab === 'school' && (
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5 space-y-4">
          <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
            <School className="w-5 h-5 text-blue-600" />
            <h3 className="text-sm font-bold text-slate-800">
              ข้อมูลสถานศึกษาและผู้รับรองรายงาน
            </h3>
          </div>

          <div className="space-y-3 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                ชื่อโรงเรียน:
              </label>
              <input
                type="text"
                value={config.schoolName}
                onChange={(e) => setConfig({ ...config, schoolName: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                หน่วยงานต้นสังกัด / สพป.:
              </label>
              <input
                type="text"
                value={config.subDistrict}
                onChange={(e) => setConfig({ ...config, subDistrict: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                ชื่อผู้พัฒนาระบบ:
              </label>
              <input
                type="text"
                value={config.developerName}
                onChange={(e) => setConfig({ ...config, developerName: e.target.value })}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2"
              />
            </div>

            {/* Approver Details */}
            <div className="p-3 bg-blue-50/60 rounded-xl border border-blue-100 space-y-2">
              <span className="font-bold text-blue-900 block text-xs">
                ผู้รับรองรายงานการสอน (แสดงในรายงาน A4):
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    ชื่อ-นามสกุล ผู้รับรอง:
                  </label>
                  <input
                    type="text"
                    value={config.approverName || 'นายลุกมาน ดอเลาะ'}
                    onChange={(e) => setConfig({ ...config, approverName: e.target.value })}
                    className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    ตำแหน่งผู้รับรอง:
                  </label>
                  <input
                    type="text"
                    value={config.approverPosition || 'รองผู้อำนวยการโรงเรียนบ้านบางมะรวด'}
                    onChange={(e) => setConfig({ ...config, approverPosition: e.target.value })}
                    className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 font-semibold"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  ภาคเรียน:
                </label>
                <input
                  type="text"
                  value={config.currentSemester}
                  onChange={(e) => setConfig({ ...config, currentSemester: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  ปีการศึกษา:
                </label>
                <input
                  type="text"
                  value={config.academicYear}
                  onChange={(e) => setConfig({ ...config, academicYear: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2"
                />
              </div>
            </div>

            {/* Credential Login (3-Role RBAC) requirement toggle */}
            <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 cursor-pointer">
              <div className="text-xs">
                <span className="font-bold text-indigo-950 block">
                  บังคับเข้าสู่ระบบด้วย Username &amp; Password พร้อมแบ่งสิทธิ์ 3 ระดับ (แนะนำ)
                </span>
                <span className="text-[11px] text-indigo-800/80 block mt-0.5">
                  แยกสิทธิ์อัตโนมัติระหว่าง ครูผู้สอนทั่วไป / ครูประจำชั้น (ดูแดชบอร์ดเฉพาะห้อง) / แอดมิน (ดูภาพรวมทั้งโรงเรียนและจัดการระบบ)
                </span>
              </div>
              <input
                type="checkbox"
                checked={config.requireCredentialLogin !== false}
                onChange={(e) => setConfig({ ...config, requireCredentialLogin: e.target.checked })}
                className="w-5 h-5 accent-indigo-600 rounded cursor-pointer flex-shrink-0"
              />
            </label>

            {/* Optional Google Login requirement toggle */}
            <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer">
              <div className="text-xs">
                <span className="font-bold text-slate-800 block">
                  บังคับเข้าสู่ระบบ Google Workspace (@{config.allowedDomain || 'bangmaruad.ac.th'}) เพิ่มเติม
                </span>
                <span className="text-[11px] text-slate-500 block mt-0.5">
                  เปิดไว้เมื่อต้องการให้ครูยืนยันตัวตนด้วยอีเมล Google ของโรงเรียนร่วมด้วย
                </span>
              </div>
              <input
                type="checkbox"
                checked={Boolean(config.requireGoogleLogin)}
                onChange={(e) => setConfig({ ...config, requireGoogleLogin: e.target.checked })}
                className="w-5 h-5 accent-blue-600 rounded cursor-pointer flex-shrink-0"
              />
            </label>

            <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1 flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-indigo-600" />
                  รหัส PIN สำรอง (ใช้เฉพาะกรณีปิดการเข้าสู่ระบบด้วย User/Password):
                </label>
                <input
                  type="password"
                  maxLength={6}
                  value={config.adminPin}
                  onChange={(e) => setConfig({ ...config, adminPin: e.target.value })}
                  disabled={config.requireCredentialLogin !== false}
                  className="w-36 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-center font-mono tracking-widest text-sm disabled:opacity-50"
                />
              </div>

              <button
                type="button"
                onClick={async () => {
                  try {
                    const dataVersion = new Date().toISOString();
                    const payload = {
                      ...config,
                      subjects,
                      subjectsVersion: SUBJECTS_SCHEMA_VERSION,
                      periods,
                      classrooms,
                      dataVersion,
                    };
                    if (isValidGasWebAppUrl(config.gasWebAppUrl)) {
                      await saveConfigToGas(config.gasWebAppUrl!, payload);
                    }
                    await saveSchoolConfigToFirestore(payload);
                    fetch('/api/config', {
                      method: 'POST',
                      headers: getAuthHeaders(),
                      body: JSON.stringify({ ...config, dataVersion }),
                    }).catch(() => {});
                    showToast('บันทึกข้อมูลโรงเรียนและอัปเดตให้ครูทุกคนเรียบร้อยแล้ว!');
                  } catch (e: any) {
                    showToast(`บันทึกไม่สำเร็จ: ${e.message}`, 'error');
                  }
                }}
                className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl shadow-sm transition active:scale-95 flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>บันทึกข้อมูลโรงเรียนขึ้นระบบกลาง</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tab 7: SPECIAL REQUEST - สำรองข้อมูล (Backup), กู้คืนข้อมูล (Restore), และล้างข้อมูลตัวอย่างเพื่อเริ่มใช้งานจริง */}
      {activeTab === 'backup' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5 space-y-4">
            <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
              <Database className="w-5 h-5 text-purple-600" />
              <div>
                <h3 className="text-sm font-bold text-slate-800">
                  ระบบสำรองข้อมูล (Backup) และกู้คืนข้อมูล (Restore)
                </h3>
                <p className="text-xs text-slate-500">
                  สำรองข้อมูลนักเรียน ครูผู้สอน คาบสอน และการตั้งค่าทั้งหมดเป็นไฟล์ JSON เพื่อป้องกันข้อมูลสูญหาย
                </p>
              </div>
            </div>

            {/* Backup & Restore Controls */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Card 1: Export Backup */}
              <div className="p-4 rounded-2xl bg-purple-50/80 border border-purple-200 space-y-2.5">
                <div className="flex items-center gap-2">
                  <Download className="w-4 h-4 text-purple-700" />
                  <span className="font-bold text-purple-900 text-xs">
                    1. สำรองข้อมูลทั้งระบบ (Backup JSON)
                  </span>
                </div>
                <p className="text-[11px] text-purple-800">
                  ดาวน์โหลดไฟล์สำรองข้อมูลรวมทุกอย่างในระบบ (นักเรียน {students.length} คน, ครู {teachers.length} ท่าน, บันทึกการสอน {logs.length} คาบ)
                </p>
                <button
                  type="button"
                  onClick={handleExportBackup}
                  className="w-full py-2.5 px-4 bg-purple-700 hover:bg-purple-800 text-white font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-sm active:scale-95 transition cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>ดาวน์โหลดไฟล์สำรองข้อมูล (.json)</span>
                </button>
              </div>

              {/* Card 2: Restore Backup */}
              <div className="p-4 rounded-2xl bg-blue-50/80 border border-blue-200 space-y-2.5">
                <div className="flex items-center gap-2">
                  <Upload className="w-4 h-4 text-blue-700" />
                  <span className="font-bold text-blue-900 text-xs">
                    2. กู้คืนข้อมูลจากไฟล์สำรอง (Restore Backup)
                  </span>
                </div>
                <p className="text-[11px] text-blue-800">
                  เลือกไฟล์สำรอง (.json) ที่เคยบันทึกไว้ เพื่อกู้คืนข้อมูลทั้งหมดกลับมาทันที
                </p>
                <input
                  ref={backupFileInputRef}
                  type="file"
                  accept=".json"
                  onChange={handleRestoreBackup}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => backupFileInputRef.current?.click()}
                  className="w-full py-2.5 px-4 bg-blue-700 hover:bg-blue-800 text-white font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-sm active:scale-95 transition cursor-pointer"
                >
                  <Upload className="w-4 h-4" />
                  <span>เลือกไฟล์เพื่อกู้คืน (.json)</span>
                </button>
              </div>
            </div>

            {/* Broadcast Master Data Update to All Users */}
            <div className="p-4 rounded-2xl bg-gradient-to-br from-emerald-50 to-teal-50 border border-emerald-200 space-y-2.5 text-xs">
              <div className="flex items-start gap-2.5">
                <RefreshCw className="w-5 h-5 text-emerald-700 flex-shrink-0 mt-0.5" />
                <div>
                  <h4 className="font-bold text-emerald-950 text-sm">
                    3. เผยแพร่ข้อมูลล่าสุดให้ครูทุกคนทันที (Broadcast Master Data)
                  </h4>
                  <p className="text-[11px] text-emerald-800 mt-0.5 leading-relaxed">
                    เมื่อแอดมินอัปเดตรายชื่อนักเรียน ครู รายวิชา คาบเรียน หรือการตั้งค่าโรงเรียน ให้กดปุ่มนี้เพื่อส่งข้อมูลชุดล่าสุดขึ้นระบบกลาง ให้เครื่องของครูทุกคนอัปเดตตรงกันทันทีโดยไม่กระทบประวัติการสอนเดิม
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isSyncingToCloud}
                onClick={async () => {
                  setIsSyncingToCloud(true);
                  try {
                    const dataVersion = new Date().toISOString();
                    const hasGas = isValidGasWebAppUrl(config.gasWebAppUrl);
                    if (hasGas) {
                      await syncAllToGas(config.gasWebAppUrl!, {
                        config: { ...config, dataVersion },
                        subjects,
                        periods,
                        classrooms,
                        teachers,
                        students,
                        logs,
                      });
                    }
                    await Promise.all([
                      saveStudentsToFirestore(students, 'lukmarn.doloh@bangmaruad.ac.th'),
                      saveTeachersToFirestore(teachers, 'lukmarn.doloh@bangmaruad.ac.th'),
                      saveSchoolConfigToFirestore({
                        ...config,
                        subjects,
                        subjectsVersion: SUBJECTS_SCHEMA_VERSION,
                        periods,
                        classrooms,
                        dataVersion,
                      }),
                    ]);
                    fetch('/api/students', {
                      method: 'POST',
                      headers: getAuthHeaders(),
                      body: JSON.stringify({ students, updatedBy: 'lukmarn.doloh@bangmaruad.ac.th' }),
                    }).catch(() => {});
                    fetch('/api/teachers', {
                      method: 'POST',
                      headers: getAuthHeaders(),
                      body: JSON.stringify({ teachers }),
                    }).catch(() => {});
                    showToast(
                      hasGas
                        ? 'ส่งข้อมูลชุดล่าสุดขึ้น Google Sheet (ผ่าน Google Script) เรียบร้อยแล้ว!'
                        : 'ส่งข้อมูลชุดล่าสุดขึ้นระบบกลางให้ครูทุกคนเรียบร้อยแล้ว!'
                    );
                  } catch (e: any) {
                    showToast(`อัปเดตไม่สำเร็จ: ${e?.message || 'เกิดข้อผิดพลาด'}`, 'error');
                  } finally {
                    setIsSyncingToCloud(false);
                  }
                }}
                className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl flex items-center gap-1.5 shadow-sm active:scale-95 transition cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`w-4 h-4 ${isSyncingToCloud ? 'animate-spin' : ''}`} />
                <span>{isSyncingToCloud ? 'กำลังส่งข้อมูลขึ้นระบบกลาง...' : 'อัปเดตข้อมูลกลางให้ผู้ใช้ทุกคนทันที'}</span>
              </button>
            </div>

            {/* Export for Google Apps Script (script.google.com) */}
            <div className="p-4 rounded-2xl bg-gradient-to-br from-indigo-50 to-blue-50 border border-indigo-200 space-y-3 text-xs">
              <div className="flex items-start gap-2.5">
                <Code2 className="w-5 h-5 text-indigo-700 flex-shrink-0 mt-0.5" />
                <div>
                  <h4 className="font-bold text-indigo-950 text-sm">
                    3. ส่งออกไฟล์สำหรับใช้งานใน Google Apps Script (script.google.com)
                  </h4>
                  <p className="text-[11px] text-indigo-800 mt-0.5 leading-relaxed">
                    ระบบจะแพ็กการตั้งค่าโรงเรียน รายชื่อครู ({teachers.length} ท่าน) รายชื่อนักเรียน ({students.length} คน) โลโก้ และลายเซ็นผู้รับรองปัจจุบัน ออกเป็นไฟล์ <b>code.gs</b> และ <b>index.html</b> สำหรับนำไป Deploy บน <b>script.google.com</b> ได้ทันที
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="p-3 bg-white/90 rounded-xl border border-indigo-200/80 space-y-2">
                  <div className="font-bold text-slate-800 flex items-center gap-1.5">
                    <FileCode2 className="w-4 h-4 text-indigo-600" />
                    <span>ไฟล์ที่ 1: code.gs (ฝั่ง Server / Google Sheet)</span>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={isExportingGas}
                      onClick={() => handleDownloadGasFiles('code')}
                      className="flex-1 py-2 px-3 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-lg flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>ดาวน์โหลด code.gs</span>
                    </button>
                    <button
                      type="button"
                      disabled={isExportingGas}
                      onClick={() => handleCopyGasFile('code')}
                      className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-lg flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>คัดลอก</span>
                    </button>
                  </div>
                </div>

                <div className="p-3 bg-white/90 rounded-xl border border-indigo-200/80 space-y-2">
                  <div className="font-bold text-slate-800 flex items-center gap-1.5">
                    <FileText className="w-4 h-4 text-blue-600" />
                    <span>ไฟล์ที่ 2: index.html (หน้าเว็บแอปทั้งหมด)</span>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={isExportingGas}
                      onClick={() => handleDownloadGasFiles('html')}
                      className="flex-1 py-2 px-3 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>ดาวน์โหลด index.html</span>
                    </button>
                    <button
                      type="button"
                      disabled={isExportingGas}
                      onClick={() => handleCopyGasFile('html')}
                      className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-lg flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>คัดลอก</span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={isExportingGas}
                  onClick={() => handleDownloadGasFiles('both')}
                  className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-xl flex items-center gap-1.5 shadow-sm active:scale-95 transition cursor-pointer disabled:opacity-60"
                >
                  <Download className="w-4 h-4" />
                  <span>{isExportingGas ? 'กำลังสร้างไฟล์...' : 'ดาวน์โหลดพร้อมกันทั้ง 2 ไฟล์ (code.gs + index.html)'}</span>
                </button>
                <span className="text-[11px] text-indigo-900">
                  ขั้นตอน: เปิด script.google.com &gt; สร้างโปรเจกต์ &gt; วาง Code.gs &gt; เพิ่มไฟล์ HTML ชื่อ index &gt; Deploy Web app
                </span>
              </div>
            </div>

            {/* Clear Mock Data for Real School Operation */}
            <div className="pt-4 border-t border-slate-100">
              <h4 className="text-xs font-bold text-slate-800 mb-2 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                การเตรียมระบบสำหรับการใช้งานจริงของโรงเรียน
              </h4>

              <div className="p-4 rounded-2xl bg-amber-50/70 border border-amber-200 space-y-3 text-xs">
                <div>
                  <span className="font-bold text-amber-950 block text-xs">
                    สถานะข้อมูลปัจจุบันในระบบ:
                  </span>
                  <div className="flex flex-wrap gap-2 mt-1.5 text-[11px]">
                    <span className="px-2 py-1 bg-white border border-amber-300 rounded-lg text-slate-700 font-medium">
                      บันทึกการสอน: <b>{logs.length} คาบ</b>
                    </span>
                    <span className="px-2 py-1 bg-white border border-amber-300 rounded-lg text-slate-700 font-medium">
                      รายชื่อนักเรียน: <b>{students.length} คน</b>
                    </span>
                    <span className="px-2 py-1 bg-white border border-amber-300 rounded-lg text-slate-700 font-medium">
                      ครูผู้สอน: <b>{teachers.length} ท่าน</b>
                    </span>
                  </div>
                </div>

                <p className="text-amber-900 leading-relaxed text-[11px]">
                  ในการใช้งานจริง แอดมินสามารถกดปุ่ม <b>"ล้างข้อมูลตัวอย่างทั้งหมดเพื่อเริ่มใช้งานจริง"</b> ด้านล่าง
                  เพื่อล้างบันทึกการสอนสมมุติและรายชื่อนักเรียนตัวอย่างทั้งหมดออกทันที
                  เพื่อให้โรงเรียนบ้านบางมะรวดเริ่มบันทึกข้อมูลจริงได้ 100%
                </p>

                {/* Primary Clear All Button */}
                <div className="pt-1 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleClearAllMockData}
                    className="px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-xl flex items-center gap-1.5 shadow-md active:scale-95 transition cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>ล้างข้อมูลตัวอย่างทั้งหมดเพื่อเริ่มใช้งานจริง</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleLoadDemoData}
                    className="px-4 py-2.5 bg-slate-800 hover:bg-slate-900 text-white font-semibold rounded-xl flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>โหลดข้อมูลตัวอย่างสำหรับการทดสอบ</span>
                  </button>
                </div>

                {/* Granular clear buttons */}
                <div className="pt-2 border-t border-amber-200/60 flex flex-wrap gap-2 text-[11px]">
                  <span className="text-amber-800 self-center">หรือเลือกล้างเฉพาะส่วน:</span>
                  <button
                    type="button"
                    onClick={handleClearLogsOnly}
                    className="px-2.5 py-1 bg-white hover:bg-rose-50 border border-slate-300 hover:border-rose-300 text-rose-700 font-semibold rounded-lg cursor-pointer"
                  >
                    ล้างเฉพาะบันทึกการสอน ({logs.length})
                  </button>
                  <button
                    type="button"
                    onClick={handleClearStudentsOnly}
                    className="px-2.5 py-1 bg-white hover:bg-rose-50 border border-slate-300 hover:border-rose-300 text-rose-700 font-semibold rounded-lg cursor-pointer"
                  >
                    ล้างเฉพาะนักเรียนทั้งหมด ({students.length})
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* FAIL-SAFE IN-APP CONFIRMATION MODAL (Replaces blocked window.confirm) */}
      {confirmModal.isOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white w-full max-w-md rounded-3xl p-6 shadow-2xl space-y-4 border border-slate-200 animate-scale-in">
            <div className="flex items-start gap-3">
              <div
                className={`w-10 h-10 rounded-2xl flex items-center justify-center flex-shrink-0 ${
                  confirmModal.isDanger
                    ? 'bg-rose-100 text-rose-600'
                    : 'bg-blue-100 text-blue-600'
                }`}
              >
                {confirmModal.isDanger ? (
                  <AlertTriangle className="w-5 h-5" />
                ) : (
                  <AlertCircle className="w-5 h-5" />
                )}
              </div>
              <div className="flex-1">
                <h3 className="text-base font-bold text-slate-900 leading-snug">
                  {confirmModal.title}
                </h3>
                <p className="text-xs text-slate-600 mt-1 whitespace-pre-line leading-relaxed">
                  {confirmModal.description}
                </p>
              </div>
            </div>

            <div className="flex gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setConfirmModal((prev) => ({ ...prev, isOpen: false }))}
                className="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-xs transition cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                onClick={confirmModal.onConfirm}
                className={`flex-1 py-2.5 rounded-xl text-white font-bold text-xs transition shadow-sm active:scale-95 cursor-pointer ${
                  confirmModal.isDanger
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-blue-600 hover:bg-blue-700'
                }`}
              >
                {confirmModal.confirmText}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* ONE-TIME ISSUED CREDENTIALS MODAL */}
      {issuedCredentialsModal && issuedCredentialsModal.length > 0 && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-2xl rounded-3xl p-5 sm:p-6 shadow-2xl space-y-4 border border-slate-200 max-h-[85vh] flex flex-col">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <KeyRound className="w-5 h-5 text-indigo-600" />
                  <span>ข้อมูล Username &amp; Password สำหรับแจ้งคุณครู ({issuedCredentialsModal.length} ท่าน)</span>
                </h3>
                <p className="text-xs text-amber-700 font-medium mt-1">
                  กรุณาคัดลอกหรือบันทึกเก็บไว้แจ้งคุณครูทันที รหัสผ่านเริ่มต้นจะแสดงเพียงครั้งนี้ครั้งเดียวเพื่อความปลอดภัย
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIssuedCredentialsModal(null)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="overflow-y-auto border border-slate-200 rounded-2xl divide-y divide-slate-100 text-xs">
              {issuedCredentialsModal.map((item) => (
                <div key={item.id} className="p-3 flex flex-wrap items-center justify-between gap-2 hover:bg-slate-50">
                  <div>
                    <div className="font-bold text-slate-800">{item.name}</div>
                    <div className="text-[11px] text-slate-500">
                      สิทธิ์: {formatRoleLabel(item.role, item.homeroomClassName)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 font-mono">
                    <span className="px-2.5 py-1 bg-indigo-50 text-indigo-800 rounded-lg border border-indigo-200 font-bold">
                      User: {item.username}
                    </span>
                    <span className="px-2.5 py-1 bg-emerald-50 text-emerald-800 rounded-lg border border-emerald-200 font-bold">
                      Pass: {item.password}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={async () => {
                  const text = issuedCredentialsModal
                    .map(
                      (item) =>
                        `${item.name} (${formatRoleLabel(item.role, item.homeroomClassName)}) | Username: ${item.username} | Password: ${item.password}`
                    )
                    .join('\n');
                  try {
                    await navigator.clipboard.writeText(text);
                    showToast('คัดลอกรายชื่อ Username และ Password ทั้งหมดเรียบร้อยแล้ว');
                  } catch {
                    showToast('ไม่สามารถคัดลอกอัตโนมัติได้ กรุณาคัดลอกจากหน้าจอ', 'error');
                  }
                }}
                className="flex-1 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Copy className="w-4 h-4" />
                <span>คัดลอกทั้งหมดเพื่อส่งแจ้งครู</span>
              </button>
              <button
                type="button"
                onClick={() => setIssuedCredentialsModal(null)}
                className="py-2.5 px-5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs cursor-pointer"
              >
                ปิดหน้าต่าง
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SINGLE TEACHER CREDENTIAL & ROLE EDIT MODAL */}
      {credEditTeacher && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-md rounded-3xl p-5 sm:p-6 shadow-2xl space-y-4 border border-slate-200">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
                  <Lock className="w-4 h-4 text-indigo-600" />
                  <span>ตั้งค่าบัญชีและสิทธิ์ครู</span>
                </h3>
                <p className="text-xs text-slate-600 font-semibold mt-0.5">{credEditTeacher.name}</p>
              </div>
              <button
                type="button"
                onClick={() => setCredEditTeacher(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {credEditError && (
              <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl font-medium">
                {credEditError}
              </div>
            )}

            <form onSubmit={handleSaveSingleTeacherCredential} className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  ชื่อผู้ใช้ (Username):
                </label>
                <input
                  type="text"
                  value={credEditUsername}
                  onChange={(e) => setCredEditUsername(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 font-mono font-semibold"
                  required
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  ระดับสิทธิ์การใช้งาน:
                </label>
                <select
                  value={credEditRole}
                  onChange={(e) => setCredEditRole(e.target.value as TeacherRole)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 font-semibold cursor-pointer"
                >
                  <option value="teacher">ครูผู้สอนทั่วไป (บันทึกสอน + ประวัติตนเอง)</option>
                  <option value="homeroom">ครูประจำชั้น (บันทึกสอน + ประวัติ + แดชบอร์ดประจำห้อง)</option>
                  <option value="admin">แอดมิน (ดูภาพรวมทั้งโรงเรียน + จัดการข้อมูลระบบ)</option>
                </select>
              </div>

              {credEditRole === 'homeroom' && (
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    ห้องเรียนที่ประจำชั้น <span className="text-rose-500">*</span>:
                  </label>
                  <select
                    value={credEditHomeroomId}
                    onChange={(e) => setCredEditHomeroomId(e.target.value)}
                    className="w-full bg-blue-50/70 border border-blue-200 rounded-xl px-3 py-2 font-semibold cursor-pointer"
                    required
                  >
                    <option value="">-- เลือกห้องเรียนประจำชั้น --</option>
                    {classrooms.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  ตั้ง/เปลี่ยนรหัสผ่านใหม่ (อย่างน้อย 6 ตัวอักษร • เว้นว่างถ้าใช้รหัสเดิม):
                </label>
                <div className="relative">
                  <input
                    type={credShowPassword ? 'text' : 'password'}
                    placeholder="เว้นว่างไว้หากไม่ต้องการเปลี่ยนรหัสผ่าน"
                    value={credEditPassword}
                    onChange={(e) => setCredEditPassword(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-3 pr-10 py-2 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setCredShowPassword((prev) => !prev)}
                    className="p-1 text-slate-400 hover:text-slate-600 absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                  >
                    {credShowPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="flex gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setCredEditTeacher(null)}
                  className="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={isSavingCredEdit}
                  className="flex-1 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold shadow-sm cursor-pointer disabled:opacity-60"
                >
                  {isSavingCredEdit ? 'กำลังบันทึก...' : 'บันทึกบัญชี & ซิงค์ชีต'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
