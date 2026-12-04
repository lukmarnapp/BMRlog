import React, { useMemo, useRef, useState } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  School,
  QrCode,
  FileSpreadsheet,
  KeyRound,
  User,
  Lock,
  Eye,
  EyeOff,
  Loader2,
  UserCheck,
  GraduationCap,
  Shield,
  Sparkles,
  ChevronDown,
  Info,
} from 'lucide-react';
import { AuthStatusInfo, Teacher, TeacherRole } from '../types';
import {
  DEFAULT_TEACHERS,
  deduplicateTeachers,
  deriveDefaultTeacherUsername,
  resolveTeacherRole,
} from '../data/initialData';
import { GoogleAuthButton } from './GoogleAuthButton';
import { ALLOWED_DOMAIN } from '../services/firebase';
import schoolLogo from '../assets/school_logo.jpg';

interface SecureTeacherLoginProps {
  authStatus?: AuthStatusInfo | null;
  teachers?: Teacher[];
  onCredentialLogin?: (username: string, password: string) => Promise<void>;
  onClaimAdmin?: (username: string, password: string) => Promise<void>;
  onSignIn?: () => Promise<void>;
  isLoading: boolean;
  errorMessage: string | null;
  onClearError: () => void;
  schoolName: string;
  subDistrict: string;
  developerName: string;
  spreadsheetId?: string;
  gasWebAppUrl?: string;
  onOpenQrModal?: () => void;
}

interface LoginDirectoryOption {
  teacher: Teacher;
  username: string;
  role: TeacherRole;
}

const ROLE_BADGE_MAP: Record<TeacherRole, { label: string; badgeClass: string }> = {
  admin: {
    label: 'ผู้ดูแลระบบ (แอดมิน)',
    badgeClass: 'bg-purple-100 text-purple-800 border-purple-200',
  },
  homeroom: {
    label: 'ครูประจำชั้น',
    badgeClass: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  },
  teacher: {
    label: 'ครูผู้สอนทั่วไป',
    badgeClass: 'bg-blue-100 text-blue-800 border-blue-200',
  },
};

export const SecureTeacherLogin: React.FC<SecureTeacherLoginProps> = ({
  authStatus,
  teachers,
  onCredentialLogin,
  onClaimAdmin,
  onSignIn,
  isLoading,
  errorMessage,
  onClearError,
  schoolName,
  subDistrict,
  developerName,
  spreadsheetId,
  onOpenQrModal,
}) => {
  const needsFirstAdminSetup = Boolean(
    authStatus && !authStatus.hasAdminAccount && !authStatus.hasEnvAdminBootPassword
  );

  const [username, setUsername] = useState<string>(needsFirstAdminSetup ? 'admin' : '');
  const [isCustomUsername, setIsCustomUsername] = useState<boolean>(false);
  const [password, setPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const passwordInputRef = useRef<HTMLInputElement>(null);

  // When authStatus resolves and asks for first-run setup, prefill 'admin' if username is still empty
  React.useEffect(() => {
    if (needsFirstAdminSetup && !username) {
      setUsername('admin');
    }
  }, [needsFirstAdminSetup, username]);

  // Build deduplicated & role-grouped directory for the login dropdown
  const { adminOptions, homeroomOptions, teacherOptions, optionByUsername } = useMemo(() => {
    const source = teachers && teachers.length > 0 ? teachers : DEFAULT_TEACHERS;
    const deduped = deduplicateTeachers(source);
    const admins: LoginDirectoryOption[] = [];
    const homerooms: LoginDirectoryOption[] = [];
    const generals: LoginDirectoryOption[] = [];
    const byUsername = new Map<string, LoginDirectoryOption>();

    for (const t of deduped) {
      const uname = deriveDefaultTeacherUsername(t);
      if (!uname || byUsername.has(uname)) continue;
      const role = resolveTeacherRole(t);
      const entry: LoginDirectoryOption = { teacher: t, username: uname, role };
      byUsername.set(uname, entry);
      if (role === 'admin') {
        admins.push(entry);
      } else if (role === 'homeroom') {
        homerooms.push(entry);
      } else {
        generals.push(entry);
      }
    }

    return {
      adminOptions: admins,
      homeroomOptions: homerooms,
      teacherOptions: generals,
      optionByUsername: byUsername,
    };
  }, [teachers]);

  const selectedOption = useMemo(() => {
    const clean = username.trim().toLowerCase();
    return clean ? optionByUsername.get(clean) || null : null;
  }, [username, optionByUsername]);

  const shortSheetId = spreadsheetId
    ? spreadsheetId.length > 16
      ? `${spreadsheetId.slice(0, 8)}...${spreadsheetId.slice(-6)}`
      : spreadsheetId
    : '';

  const activeError = localError || errorMessage;

  const handleDropdownChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    if (localError) setLocalError(null);
    if (errorMessage) onClearError();

    if (val === '__CUSTOM__') {
      setIsCustomUsername(true);
      setUsername('');
      return;
    }

    setIsCustomUsername(false);
    setUsername(val);

    if (val) {
      requestAnimationFrame(() => {
        passwordInputRef.current?.focus();
      });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    onClearError();

    const cleanUsername = username.trim().toLowerCase();
    if (cleanUsername.length < 3) {
      setLocalError(
        needsFirstAdminSetup || isCustomUsername
          ? 'กรุณากรอกชื่อผู้ใช้ (Username) อย่างน้อย 3 ตัวอักษร'
          : 'กรุณาเลือกชื่อคุณครู / ผู้ใช้งานจากรายการ'
      );
      return;
    }
    if (!password) {
      setLocalError('กรุณากรอกรหัสผ่าน');
      return;
    }

    if (needsFirstAdminSetup) {
      if (password.length < 6) {
        setLocalError('รหัสผ่านแอดมินต้องมีความยาวอย่างน้อย 6 ตัวอักษร');
        return;
      }
      if (password !== confirmPassword) {
        setLocalError('รหัสผ่านและการยืนยันรหัสผ่านไม่ตรงกัน');
        return;
      }
      if (onClaimAdmin) {
        await onClaimAdmin(cleanUsername, password);
      }
      return;
    }

    if (onCredentialLogin) {
      await onCredentialLogin(cleanUsername, password);
    }
  };

  const selectValue = isCustomUsername
    ? '__CUSTOM__'
    : selectedOption
    ? selectedOption.username
    : '';

  return (
    <div className="min-h-screen bg-gradient-to-b from-blue-950 via-indigo-950 to-slate-900 text-slate-100 flex flex-col justify-between p-4 sm:p-6 relative overflow-hidden">
      {/* Background glow effects */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[500px] h-[500px] bg-blue-600/15 rounded-full blur-3xl pointer-events-none"></div>
      <div className="absolute bottom-0 right-0 w-80 h-80 bg-purple-600/10 rounded-full blur-3xl pointer-events-none"></div>

      {/* Top Bar with School Jurisdiction */}
      <div className="w-full max-w-md mx-auto pt-3 text-center z-10 space-y-1.5">
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 backdrop-blur-md border border-white/20 text-xs font-semibold text-blue-200 shadow-sm">
          <School className="w-3.5 h-3.5 text-amber-300" />
          <span>{subDistrict}</span>
        </div>
        {shortSheetId && (
          <div>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-[10px] font-medium text-emerald-200">
              <FileSpreadsheet className="w-3 h-3 text-emerald-300" />
              <span>Google Sheet ID: {shortSheetId}</span>
            </span>
          </div>
        )}
      </div>

      {/* Main Login Card */}
      <div className="w-full max-w-md mx-auto my-auto z-10 py-4">
        <div className="bg-white/95 backdrop-blur-xl text-slate-900 rounded-3xl p-6 sm:p-7 shadow-2xl border border-white/60 space-y-4">
          {/* Official School Logo */}
          <div className="text-center space-y-2.5">
            <div className="relative inline-block">
              <div className="w-20 h-20 mx-auto rounded-full bg-white p-1 shadow-xl shadow-blue-500/20 border-2 border-amber-300/60 ring-4 ring-blue-100 overflow-hidden">
                <img
                  src={schoolLogo}
                  alt="ตราสัญลักษณ์โรงเรียนบ้านบางมะรวด"
                  className="w-full h-full object-contain rounded-full"
                />
              </div>
            </div>

            <div>
              <h1 className="text-xl sm:text-2xl font-black tracking-tight text-blue-950">
                {schoolName}
              </h1>
              <p className="text-[11px] font-semibold text-blue-700 mt-0.5">
                ระบบบันทึกการสอนออนไลน์ (Class Logs & Permissions)
              </p>
            </div>
          </div>

          {/* Setup / Security Banner */}
          {needsFirstAdminSetup ? (
            <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs space-y-1">
              <div className="flex items-center gap-1.5 text-amber-900 font-bold">
                <Sparkles className="w-4 h-4 text-amber-600 flex-shrink-0" />
                <span>ตั้งค่าบัญชีผู้ดูแลระบบครั้งแรก (First-Time Admin Setup)</span>
              </div>
              <p className="text-amber-800 text-[11px] leading-relaxed">
                ยังไม่มีการตั้งรหัสผ่านแอดมิน กรุณากำหนด Username และ Password สำหรับผู้ดูแลระบบเพื่อเข้าสร้างบัญชีให้ครูทุกท่าน
              </p>
            </div>
          ) : (
            <div className="p-3 rounded-2xl bg-blue-50/80 border border-blue-200/80 text-xs space-y-1">
              <div className="flex items-center gap-1.5 text-blue-950 font-bold">
                <ShieldCheck className="w-4 h-4 text-blue-600 flex-shrink-0" />
                <span>เลือกชื่อคุณครูจากรายการ แล้วกรอกรหัสผ่าน</span>
              </div>
              <p className="text-slate-600 text-[11px] leading-relaxed">
                สิทธิ์การใช้งานจะถูกกำหนดอัตโนมัติตามบทบาท (ครูผู้สอน / ครูประจำชั้น / แอดมิน)
              </p>
            </div>
          )}

          {/* Error Alert */}
          {activeError && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl text-xs space-y-1">
              <div className="flex items-center gap-1.5 font-bold text-rose-700">
                <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                <span>ไม่สามารถเข้าสู่ระบบได้</span>
              </div>
              <p className="text-[11px] leading-relaxed">{activeError}</p>
              <button
                type="button"
                onClick={() => {
                  setLocalError(null);
                  onClearError();
                }}
                className="text-[10px] text-rose-600 underline font-semibold mt-0.5 cursor-pointer"
              >
                ปิดข้อความแจ้งเตือน
              </button>
            </div>
          )}

          {/* Credential Login / First-Time Admin Claim Form */}
          <form onSubmit={handleSubmit} className="space-y-3">
            {needsFirstAdminSetup ? (
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  ชื่อผู้ใช้แอดมิน (Username)
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    autoComplete="username"
                    placeholder="admin"
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      if (localError) setLocalError(null);
                      if (errorMessage) onClearError();
                    }}
                    className="w-full pl-10 pr-3.5 py-2.5 text-xs sm:text-sm font-semibold text-slate-800 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-100 focus:outline-none transition"
                    required
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="login-teacher-select"
                    className="block text-[11px] font-bold text-slate-700"
                  >
                    ชื่อผู้ใช้งาน / คุณครู (เลือกจากรายการ)
                  </label>
                  {isCustomUsername && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsCustomUsername(false);
                        setUsername('');
                      }}
                      className="text-[10px] font-semibold text-blue-600 hover:text-blue-700 underline cursor-pointer"
                    >
                      กลับไปเลือกจากรายชื่อ
                    </button>
                  )}
                </div>

                {/* Dropdown selector */}
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <select
                    id="login-teacher-select"
                    value={selectValue}
                    onChange={handleDropdownChange}
                    className="w-full appearance-none pl-10 pr-9 py-2.5 text-xs sm:text-sm font-semibold text-slate-800 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-100 focus:outline-none transition cursor-pointer"
                    required={!isCustomUsername}
                  >
                    <option value="">-- เลือกชื่อคุณครู / ผู้ใช้งาน --</option>

                    {adminOptions.length > 0 && (
                      <optgroup label="ผู้ดูแลระบบ (แอดมิน)">
                        {adminOptions.map(({ teacher: t, username: uname }) => (
                          <option key={t.id} value={uname}>
                            {t.name} ({uname})
                          </option>
                        ))}
                      </optgroup>
                    )}

                    {homeroomOptions.length > 0 && (
                      <optgroup label="ครูประจำชั้น (มีแดชบอร์ดประจำห้อง)">
                        {homeroomOptions.map(({ teacher: t, username: uname }) => (
                          <option key={t.id} value={uname}>
                            {t.name}
                            {t.homeroomClassName ? ` — ประจำชั้น ${t.homeroomClassName}` : ''} ({uname})
                          </option>
                        ))}
                      </optgroup>
                    )}

                    {teacherOptions.length > 0 && (
                      <optgroup label="ครูผู้สอนทั่วไป">
                        {teacherOptions.map(({ teacher: t, username: uname }) => (
                          <option key={t.id} value={uname}>
                            {t.name} ({uname})
                          </option>
                        ))}
                      </optgroup>
                    )}

                    <optgroup label="ตัวเลือกเพิ่มเติม">
                      <option value="__CUSTOM__">พิมพ์ชื่อผู้ใช้ (Username) ด้วยตนเอง...</option>
                    </optgroup>
                  </select>
                  <ChevronDown className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>

                {/* Optional manual input if user chose "__CUSTOM__" */}
                {isCustomUsername && (
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      autoComplete="username"
                      placeholder="พิมพ์ Username เช่น admin หรือชื่อผู้ใช้ของครู"
                      value={username}
                      onChange={(e) => {
                        setUsername(e.target.value);
                        if (localError) setLocalError(null);
                        if (errorMessage) onClearError();
                      }}
                      className="w-full pl-10 pr-3.5 py-2.5 text-xs sm:text-sm font-semibold text-slate-800 bg-white border border-blue-300 rounded-xl focus:border-blue-500 focus:ring-2 focus:ring-blue-100 focus:outline-none transition"
                      required
                    />
                  </div>
                )}

                {/* Selected teacher role badge & password status hint */}
                {selectedOption && !isCustomUsername && (
                  <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-50 border border-slate-200/80 text-[10px]">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-md font-bold border ${ROLE_BADGE_MAP[selectedOption.role].badgeClass}`}
                      >
                        {ROLE_BADGE_MAP[selectedOption.role].label}
                        {selectedOption.role === 'homeroom' &&
                        selectedOption.teacher.homeroomClassName
                          ? ` ${selectedOption.teacher.homeroomClassName}`
                          : ''}
                      </span>
                      <span className="text-slate-500 font-mono">@{selectedOption.username}</span>
                    </div>
                    {selectedOption.teacher.hasPassword === false && (
                      <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                        <Info className="w-3 h-3 flex-shrink-0" />
                        <span>ยังไม่ได้ตั้งรหัสผ่าน (ขอรับจากแอดมิน)</span>
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                {needsFirstAdminSetup ? 'กำหนดรหัสผ่านแอดมิน (อย่างน้อย 6 ตัวอักษร)' : 'รหัสผ่าน (Password)'}
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={passwordInputRef}
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={needsFirstAdminSetup ? 'new-password' : 'current-password'}
                  placeholder="กรอกรหัสผ่านของคุณครู"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (localError) setLocalError(null);
                    if (errorMessage) onClearError();
                  }}
                  className="w-full pl-10 pr-10 py-2.5 text-xs sm:text-sm font-semibold text-slate-800 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-100 focus:outline-none transition"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="p-1.5 text-slate-400 hover:text-slate-600 absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
                  title={showPassword ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {needsFirstAdminSetup && (
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  ยืนยันรหัสผ่านแอดมินอีกครั้ง
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="พิมพ์รหัสผ่านเดิมอีกครั้ง"
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      if (localError) setLocalError(null);
                    }}
                    className="w-full pl-10 pr-3.5 py-2.5 text-xs sm:text-sm font-semibold text-slate-800 bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-100 focus:outline-none transition"
                    required
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={isLoading}
              className={`w-full py-3 px-4 rounded-xl text-white font-bold text-xs sm:text-sm shadow-lg transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 ${
                needsFirstAdminSetup
                  ? 'bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-700 hover:to-orange-700 shadow-amber-500/20'
                  : 'bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 shadow-blue-500/25'
              }`}
            >
              {isLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <KeyRound className="w-4 h-4" />
              )}
              <span>
                {isLoading
                  ? 'กำลังตรวจสอบสิทธิ์...'
                  : needsFirstAdminSetup
                  ? 'บันทึกบัญชีแอดมินและเริ่มใช้งาน'
                  : 'เข้าสู่ระบบ'}
              </span>
            </button>
          </form>

          {/* 3-Role Permission Summary */}
          <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-1.5 text-[10px] text-slate-600">
            <div className="font-bold text-slate-700 text-[11px] mb-1">ระดับสิทธิ์ผู้ใช้งาน 3 ระดับ:</div>
            <div className="flex items-start gap-1.5">
              <UserCheck className="w-3.5 h-3.5 text-blue-600 flex-shrink-0 mt-0.5" />
              <span>
                <b className="text-slate-800">ครูผู้สอนทั่วไป:</b> บันทึกการสอน อัปโหลดรูปกิจกรรม เซ็นชื่อ และดูประวัติตนเอง
              </span>
            </div>
            <div className="flex items-start gap-1.5">
              <GraduationCap className="w-3.5 h-3.5 text-indigo-600 flex-shrink-0 mt-0.5" />
              <span>
                <b className="text-slate-800">ครูประจำชั้น:</b> บันทึกการสอน + แดชบอร์ดสรุปเฉพาะห้องเรียนตนเองและพิมพ์ A4
              </span>
            </div>
            <div className="flex items-start gap-1.5">
              <Shield className="w-3.5 h-3.5 text-purple-600 flex-shrink-0 mt-0.5" />
              <span>
                <b className="text-slate-800">แอดมิน:</b> ภาพรวมทุกห้อง + จัดการรหัสผ่านครู นักเรียน และซิงค์ Google Sheet
              </span>
            </div>
          </div>

          {/* Optional Google Sign In Divider */}
          {onSignIn && !needsFirstAdminSetup && (
            <div className="pt-2 space-y-2 border-t border-slate-100">
              <p className="text-center text-[10px] text-slate-400 font-medium">
                หรือเข้าสู่ระบบด้วย Google Workspace (@{ALLOWED_DOMAIN})
              </p>
              <GoogleAuthButton
                onClick={onSignIn}
                isLoading={isLoading}
                text={`เข้าสู่ระบบด้วย @${ALLOWED_DOMAIN}`}
              />
            </div>
          )}

          {/* QR Code Share Quick Trigger */}
          {onOpenQrModal && (
            <div className="pt-1 text-center">
              <button
                type="button"
                onClick={onOpenQrModal}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:text-blue-800 bg-blue-50 hover:bg-blue-100 px-3 py-1.5 rounded-xl transition cursor-pointer"
              >
                <QrCode className="w-3.5 h-3.5" />
                <span>แสดง QR Code สำหรับสแกนเข้าใช้งานบนมือถือ</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Footer with Developer Credit */}
      <div className="w-full max-w-md mx-auto text-center pb-3 text-xs text-blue-200/80 z-10 space-y-1">
        <p className="font-semibold text-blue-100">
          ผู้พัฒนาระบบ: {developerName}
        </p>
        <p className="text-[11px] text-slate-400">
          © {schoolName} • {subDistrict}
        </p>
      </div>
    </div>
  );
};
