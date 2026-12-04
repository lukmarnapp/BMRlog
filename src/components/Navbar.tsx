import React, { useState } from 'react';
import {
  PenLine,
  LayoutDashboard,
  Settings,
  ListOrdered,
  LogOut,
  User,
  Lock,
  QrCode,
  ShieldCheck,
  KeyRound,
  GraduationCap,
} from 'lucide-react';
import { AppConfig, AuthSessionUser, TeacherRole } from '../types';
import schoolLogo from '../assets/school_logo.jpg';

interface NavbarProps {
  currentTab: 'form' | 'history' | 'dashboard' | 'settings';
  setCurrentTab: (tab: 'form' | 'history' | 'dashboard' | 'settings') => void;
  googleUser: any;
  authUser?: AuthSessionUser | null;
  userRole?: TeacherRole;
  homeroomClassName?: string;
  onLogout: () => void;
  onGoogleSignIn: () => void;
  onOpenChangePassword?: () => void;
  config: AppConfig;
  isAdminUnlocked: boolean;
  setIsAdminUnlocked: (unlocked: boolean) => void;
  onOpenQrModal: () => void;
  isHomeroomTeacher?: boolean;
  teacherName?: string;
}

export const ADMIN_EMAIL = 'lukmarn.doloh@bangmaruad.ac.th';

export const Navbar: React.FC<NavbarProps> = ({
  currentTab,
  setCurrentTab,
  googleUser,
  authUser,
  userRole,
  homeroomClassName,
  onLogout,
  onOpenChangePassword,
  config,
  isAdminUnlocked,
  setIsAdminUnlocked,
  onOpenQrModal,
  isHomeroomTeacher = false,
  teacherName = '',
}) => {
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [pendingTab, setPendingTab] = useState<'dashboard' | 'settings' | null>(null);
  const [enteredPin, setEnteredPin] = useState('');
  const [pinError, setPinError] = useState(false);

  const userEmail = (googleUser?.email || '').toLowerCase().trim();
  const isCredentialModeActive = Boolean(authUser) || config.requireCredentialLogin !== false;

  // Strictly enforce role from credential session when signed in; PIN unlock only allowed in legacy login-free mode
  const isAdmin = authUser
    ? authUser.role === 'admin'
    : userRole === 'admin' || (!isCredentialModeActive && (userEmail === ADMIN_EMAIL || isAdminUnlocked));

  const effectiveHomeroom = authUser
    ? authUser.role === 'homeroom' || isHomeroomTeacher
    : isHomeroomTeacher;

  const openAdminPinPrompt = (targetTab: 'dashboard' | 'settings' = 'settings') => {
    if (isCredentialModeActive) return;
    setPendingTab(targetTab);
    setPinModalOpen(true);
    setEnteredPin('');
    setPinError(false);
  };

  const handleTabClick = (tab: 'form' | 'history' | 'dashboard' | 'settings') => {
    if (tab === 'settings') {
      if (!isAdmin) {
        if (!isCredentialModeActive) {
          openAdminPinPrompt('settings');
        }
        return;
      }
      if (!isCredentialModeActive && !isAdminUnlocked && config.adminPin) {
        openAdminPinPrompt('settings');
        return;
      }
    }

    if (tab === 'dashboard') {
      if (!isAdmin && !effectiveHomeroom) return;
    }

    setCurrentTab(tab);
  };

  const handleVerifyPin = (e: React.FormEvent) => {
    e.preventDefault();
    if (isCredentialModeActive) {
      setPinModalOpen(false);
      return;
    }
    if (config.adminPin && enteredPin === config.adminPin) {
      setIsAdminUnlocked(true);
      setPinModalOpen(false);
      if (pendingTab) {
        setCurrentTab(pendingTab);
        setPendingTab(null);
      }
    } else {
      setPinError(true);
      setEnteredPin('');
    }
  };

  const displayName = teacherName || authUser?.name || googleUser?.displayName || googleUser?.email || '';

  return (
    <>
      {/* Top Header */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-slate-200/80 px-3 sm:px-4 py-2.5">
        <div className="max-w-4xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-full bg-white p-0.5 shadow-sm border border-amber-300 overflow-hidden flex-shrink-0">
              <img
                src={schoolLogo}
                alt="Logo"
                className="w-full h-full object-contain rounded-full"
              />
            </div>
            <div className="min-w-0">
              <h1 className="text-xs sm:text-sm font-bold text-slate-900 leading-tight truncate">
                {config.schoolName}
              </h1>
              <p className="text-[10px] text-slate-500 truncate max-w-[160px] sm:max-w-none">
                {config.subDistrict}
              </p>
            </div>
          </div>

          {/* Quick Actions (Role Badge, QR code, Change Password, & Logout) */}
          <div className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
            {/* Role indicator */}
            {isAdmin ? (
              <span className="hidden md:inline-flex items-center gap-1 px-2.5 py-1 bg-purple-100 text-purple-800 rounded-full text-[10px] font-bold border border-purple-200">
                <ShieldCheck className="w-3 h-3 text-purple-600" />
                <span>แอดมิน</span>
              </span>
            ) : effectiveHomeroom ? (
              <span className="hidden md:inline-flex items-center gap-1 px-2.5 py-1 bg-indigo-50 text-indigo-800 rounded-full text-[10px] font-bold border border-indigo-200">
                <GraduationCap className="w-3 h-3 text-indigo-600" />
                <span>ครูประจำชั้น{homeroomClassName ? ` ${homeroomClassName}` : ''}</span>
              </span>
            ) : (
              <span className="hidden md:inline-flex items-center gap-1 px-2.5 py-1 bg-blue-50 text-blue-700 rounded-full text-[10px] font-semibold border border-blue-200">
                <span>ครูผู้สอน</span>
              </span>
            )}

            {/* QR Code Share button */}
            <button
              type="button"
              onClick={onOpenQrModal}
              className="p-1.5 text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-xl transition active:scale-95 cursor-pointer flex items-center gap-1 text-xs font-semibold"
              title="สแกน QR Code เพื่อเปิดใช้งานบนมือถือ"
            >
              <QrCode className="w-4 h-4" />
              <span className="hidden sm:inline">QR</span>
            </button>

            {/* Legacy PIN Unlock / Lock ONLY when credential login is explicitly disabled */}
            {!isCredentialModeActive && (!isAdmin ? (
              <button
                type="button"
                onClick={() => openAdminPinPrompt('settings')}
                className="p-1.5 px-2.5 text-purple-700 bg-purple-50 hover:bg-purple-100 border border-purple-200 rounded-xl transition active:scale-95 cursor-pointer flex items-center gap-1 text-xs font-semibold"
                title="ปลดล็อกโหมดผู้ดูแลระบบ (กรอก PIN)"
              >
                <Lock className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">แอดมิน</span>
              </button>
            ) : isAdminUnlocked && userEmail !== ADMIN_EMAIL ? (
              <button
                type="button"
                onClick={() => {
                  setIsAdminUnlocked(false);
                  if (currentTab === 'settings' || currentTab === 'dashboard') {
                    setCurrentTab('form');
                  }
                }}
                className="p-1.5 px-2.5 text-slate-600 bg-slate-100 hover:bg-rose-50 hover:text-rose-700 border border-slate-200 rounded-xl transition active:scale-95 cursor-pointer flex items-center gap-1 text-[11px] font-semibold"
                title="ล็อกโหมดผู้ดูแลระบบ"
              >
                <Lock className="w-3 h-3" />
                <span className="hidden sm:inline">ล็อกแอดมิน</span>
              </button>
            ) : null)}

            {/* Authenticated user pill with Change Password & Logout */}
            {(authUser || googleUser) ? (
              <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-full pl-1.5 pr-1.5 py-1">
                {googleUser?.photoURL ? (
                  <img
                    src={googleUser.photoURL}
                    alt={displayName || 'User'}
                    className="w-6 h-6 rounded-full object-cover flex-shrink-0"
                  />
                ) : (
                  <div
                    className={`w-6 h-6 rounded-full text-white flex items-center justify-center text-xs flex-shrink-0 ${
                      isAdmin ? 'bg-purple-600' : effectiveHomeroom ? 'bg-indigo-600' : 'bg-blue-600'
                    }`}
                  >
                    <User className="w-3.5 h-3.5" />
                  </div>
                )}
                <div className="hidden sm:flex flex-col leading-tight max-w-[130px] pr-0.5">
                  <span className="text-[11px] font-bold text-slate-800 truncate">
                    {displayName}
                  </span>
                  {authUser?.username && (
                    <span className="text-[9px] text-slate-500 font-mono truncate">
                      @{authUser.username}
                    </span>
                  )}
                </div>

                {authUser && onOpenChangePassword && (
                  <button
                    type="button"
                    onClick={onOpenChangePassword}
                    className="p-1 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded-full transition cursor-pointer"
                    title="เปลี่ยนรหัสผ่านของฉัน"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={onLogout}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold text-rose-600 hover:text-white hover:bg-rose-600 bg-rose-50 border border-rose-200 rounded-full transition cursor-pointer"
                  title="ออกจากระบบ"
                >
                  <LogOut className="w-3 h-3" />
                  <span className="hidden sm:inline">ออก</span>
                </button>
              </div>
            ) : teacherName ? (
              <div className="hidden md:flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-full px-2.5 py-1">
                <div className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center text-[10px]">
                  <User className="w-3 h-3" />
                </div>
                <span className="text-xs font-semibold text-slate-700 max-w-[130px] truncate">
                  {teacherName}
                </span>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      {/* Bottom Floating Navigation Bar (Mobile First) */}
      <nav className="fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200/90 shadow-2xl py-2 px-3 print:hidden">
        <div
          className={`max-w-md mx-auto grid ${
            isAdmin ? 'grid-cols-4' : effectiveHomeroom ? 'grid-cols-3 max-w-sm' : 'grid-cols-2 max-w-xs'
          } gap-1`}
        >
          {/* Tab 1: บันทึกการสอน (ทุกคนเห็น) */}
          <button
            type="button"
            onClick={() => handleTabClick('form')}
            className={`flex flex-col items-center justify-center py-1.5 rounded-2xl transition cursor-pointer ${
              currentTab === 'form'
                ? 'text-blue-600 font-bold bg-blue-50/80 shadow-xs'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <PenLine className="w-5 h-5 mb-0.5" />
            <span className="text-[11px] font-semibold">บันทึกการสอน</span>
          </button>

          {/* Tab 2: ประวัติการสอน (ทุกคนเห็น) */}
          <button
            type="button"
            onClick={() => handleTabClick('history')}
            className={`flex flex-col items-center justify-center py-1.5 rounded-2xl transition cursor-pointer ${
              currentTab === 'history'
                ? 'text-blue-600 font-bold bg-blue-50/80 shadow-xs'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <ListOrdered className="w-5 h-5 mb-0.5" />
            <span className="text-[11px] font-semibold">ประวัติการสอน</span>
          </button>

          {/* Tab 3: แดชบอร์ด (แอดมิน และ ครูประจำชั้น) */}
          {(isAdmin || effectiveHomeroom) && (
            <button
              type="button"
              onClick={() => handleTabClick('dashboard')}
              className={`flex flex-col items-center justify-center py-1.5 rounded-2xl transition cursor-pointer ${
                currentTab === 'dashboard'
                  ? 'text-purple-600 font-bold bg-purple-50/80 shadow-xs'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <LayoutDashboard className="w-5 h-5 mb-0.5" />
              <span className="text-[11px] font-semibold">แดชบอร์ด</span>
            </button>
          )}

          {/* Tab 4: จัดการข้อมูล (แอดมินเท่านั้น) */}
          {isAdmin && (
            <button
              type="button"
              onClick={() => handleTabClick('settings')}
              className={`flex flex-col items-center justify-center py-1.5 rounded-2xl transition cursor-pointer ${
                currentTab === 'settings'
                  ? 'text-purple-600 font-bold bg-purple-50/80 shadow-xs'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <Settings className="w-5 h-5 mb-0.5" />
              <span className="text-[11px] font-semibold">จัดการข้อมูล</span>
            </button>
          )}
        </div>
      </nav>

      {/* Admin PIN Prompt Modal (Only rendered in legacy login-free mode) */}
      {pinModalOpen && !isCredentialModeActive && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-xs rounded-3xl p-6 shadow-2xl space-y-4 text-center">
            <div className="w-12 h-12 rounded-full bg-purple-100 text-purple-600 mx-auto flex items-center justify-center">
              <Lock className="w-6 h-6" />
            </div>

            <div>
              <h3 className="text-base font-bold text-slate-800">
                กรอกรหัส PIN แอดมิน
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                เพื่อเข้าถึงหน้าแดชบอร์ดและการตั้งค่าข้อมูลระบบ
              </p>
            </div>

            <form onSubmit={handleVerifyPin} className="space-y-3">
              <input
                type="password"
                maxLength={6}
                autoFocus
                placeholder="••••"
                value={enteredPin}
                onChange={(e) => {
                  setEnteredPin(e.target.value);
                  setPinError(false);
                }}
                className={`w-36 mx-auto text-center font-mono text-xl tracking-widest py-2 bg-slate-50 border rounded-2xl focus:bg-white focus:outline-none ${
                  pinError
                    ? 'border-rose-500 ring-2 ring-rose-200'
                    : 'border-slate-300 focus:border-purple-500'
                }`}
              />

              {pinError && (
                <p className="text-xs text-rose-600 font-medium">
                  รหัส PIN ไม่ถูกต้อง
                </p>
              )}

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPinModalOpen(false)}
                  className="flex-1 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  className="flex-1 py-2 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-semibold shadow-sm cursor-pointer"
                >
                  ยืนยัน
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
};
