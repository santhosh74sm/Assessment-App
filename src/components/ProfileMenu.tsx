import { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { 
  Moon, 
  Sun, 
  Monitor, 
  LogOut, 
  ChevronDown, 
  Check, 
  ShieldCheck, UserRound, ArrowRight,
  GraduationCap, 
  AlertTriangle 
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { formatClassLabel } from '../utils/formatClassLabel.ts';
import type { AuthenticatedUser } from '../types.ts';
const maleAvatar = new URL('../assets/images/onboarding/avatar-male.webp', import.meta.url).href;
const femaleAvatar = new URL('../assets/images/onboarding/avatar-female.webp', import.meta.url).href;
const defaultAvatar = new URL('../assets/images/onboarding/avatar-default.webp', import.meta.url).href;

interface ProfileMenuProps {
  user: AuthenticatedUser;
  onLogout: () => void;
  confirmMessage?: string;
  isAssessmentActive?: boolean;
  studentDashboard?: boolean;
  dashboardHeader?: boolean;
  onNavigateProfile?: () => void;
  profilePage?: boolean;
}

export function ProfileMenu({ 
  user, 
  onLogout, 
  confirmMessage,
  isAssessmentActive = false,
  studentDashboard = false,
  dashboardHeader = false,
  onNavigateProfile,
  profilePage = false,
}: ProfileMenuProps) {
  const { theme, effectiveTheme, setTheme } = useTheme();
  const studentMenu = studentDashboard && user.role === 'student';
  const [isOpen, setIsOpen] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const logoutTriggeredRef = useRef(false);
  const [menuCoords, setMenuCoords] = useState<{
    top: number;
    right: number;
    width: number;
    maxHeight: number;
  } | null>(null);

  const updatePosition = () => {
    if (!buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    // Open cleanly below the button with an 8px gap
    const belowTop = Math.round(rect.bottom + 8);
    // Align with the right of the button, keeping at least 12px from viewport edge
    const right = Math.max(12, Math.round(viewportWidth - rect.right));
    // Responsive width up to 320px, staying within available viewport width
    const width = Math.min(studentMenu ? 360 : 320, viewportWidth - 24);
    // Stay within the visible viewport vertically
    const belowSpace = viewportHeight - belowTop - 12;
    const aboveSpace = rect.top - 20;
    const placeAbove = studentMenu && belowSpace < 180 && aboveSpace > belowSpace;
    const top = placeAbove ? Math.max(12, Math.round(rect.top - 8 - Math.min(480, aboveSpace))) : studentMenu && belowSpace < 180 ? 12 : belowTop;
    const maxHeight = studentMenu ? Math.max(0, Math.round(Math.min(480, viewportHeight - top - 12))) : Math.max(180, Math.round(viewportHeight - top - 16));

    setMenuCoords({ top, right, width, maxHeight });
  };

  // Keep menu position accurate during resize or scroll
  useEffect(() => {
    if (!isOpen) return;
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && studentDashboard) menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [isOpen, studentDashboard]);

  // Close dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (
        menuRef.current && 
        !menuRef.current.contains(target) &&
        buttonRef.current &&
        !buttonRef.current.contains(target)
      ) {
        setIsOpen(false);
      }
    }
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isOpen]);

  // Handle Escape key to close menu or confirmation modal
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (showConfirmModal) {
          setShowConfirmModal(false);
        } else if (isOpen) {
          setIsOpen(false);
          buttonRef.current?.focus();
        }
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, showConfirmModal]);

  // Lock body scroll when logout confirmation modal is open
  useEffect(() => {
    if (showConfirmModal && typeof document !== 'undefined') {
      logoutTriggeredRef.current = false;
      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      const previousFocus = buttonRef.current;
      const focusable = () => Array.from(modalRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || []);
      if (studentDashboard) focusable()[0]?.focus();
      const keepFocusInside = (event: KeyboardEvent) => {
        if (event.key !== 'Tab') return;
        const buttons = focusable();
        if (!buttons.length) return;
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        if (!modalRef.current?.contains(document.activeElement)) { event.preventDefault(); first.focus(); return; }
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      };
      if (studentDashboard) document.addEventListener('keydown', keepFocusInside);
      return () => {
        if (studentDashboard) document.removeEventListener('keydown', keepFocusInside);
        document.body.style.overflow = prevOverflow;
        if (studentDashboard) {
          if (previousFocus?.isConnected) previousFocus.focus();
          else buttonRef.current?.focus();
        }
      };
    }
  }, [showConfirmModal, studentDashboard]);

  const handleLogoutClick = () => {
    setIsOpen(false);
    setShowConfirmModal(true);
  };

  const handleConfirmLogout = () => {
    if (logoutTriggeredRef.current) return;
    logoutTriggeredRef.current = true;
    setShowConfirmModal(false);
    onLogout();
  };

  const role = user?.role || 'super_admin';
  const displayName = user?.studentName || user?.name || user?.username || (role === 'super_admin' ? 'Super Admin' : 'Student');
  const studentAvatar = user.studentProfile?.completed && user.studentProfile.gender === 'male' ? maleAvatar
    : user.studentProfile?.completed && user.studentProfile.gender === 'female' ? femaleAvatar : defaultAvatar;

  const getRoleBadge = () => {
    if (role === 'super_admin') {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 dark:text-indigo-400 font-mono">
          <ShieldCheck className="w-3 h-3 text-indigo-600 dark:text-indigo-400 shrink-0" />
          Super Admin
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-violet-700 dark:text-violet-400 font-mono">
        <GraduationCap className="w-3 h-3 text-violet-600 dark:text-violet-400 shrink-0" />
        Student
      </span>
    );
  };

  return (
    <div className={`relative inline-block text-left ${studentDashboard ? 'student-dashboard-profile' : ''}`}>
      {/* Profile Trigger Button */}
      <button
        ref={buttonRef}
        id="profile-menu-button"
        type="button"
        onClick={() => {
          if (!isOpen) updatePosition();
          setIsOpen((prev) => !prev);
        }}
        aria-haspopup={studentMenu ? 'dialog' : 'true'}
        aria-controls={studentMenu ? 'student-profile-settings' : undefined}
        aria-expanded={isOpen}
        aria-label={dashboardHeader ? `Profile for ${displayName}, ${user.uniqueStudentId ? `student ID ${user.uniqueStudentId}` : 'ID unavailable'}. Open settings menu` : 'User Profile and Settings Menu'}
        className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 dark:bg-slate-900 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 transition-colors text-slate-800 dark:text-slate-200 cursor-pointer shadow-xs ${studentDashboard ? 'student-dashboard-profile-trigger' : ''}`}
      >
        {dashboardHeader ? <img src={studentAvatar} width="40" height="40" alt="" className="student-dashboard-profile-avatar" /> : <div className="w-6 h-6 rounded-md bg-indigo-600 flex items-center justify-center text-white text-xs font-bold shrink-0">{displayName.charAt(0).toUpperCase()}</div>}
        <div className={`flex flex-col text-left min-w-0 ${dashboardHeader ? 'student-dashboard-profile-labels' : 'hidden sm:flex'}`}>
          <span className="text-xs font-semibold text-slate-900 dark:text-white leading-tight max-w-[120px] truncate">
            {displayName}
          </span>
          <span className="text-[10px] text-slate-500 dark:text-slate-400 capitalize font-medium">
            {dashboardHeader ? (user.uniqueStudentId || 'ID unavailable') : role.replace('_', ' ')}
          </span>
        </div>
        <ChevronDown 
          className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`} 
        />
      </button>

      {/* Dropdown Menu rendered via Portal into document.body */}
      {isOpen && typeof document !== 'undefined' && createPortal(
        <div 
          ref={menuRef}
          id={studentMenu ? 'student-profile-settings' : undefined}
          role={studentMenu ? 'dialog' : 'menu'}
          aria-orientation={studentMenu ? undefined : 'vertical'}
          aria-label={studentMenu ? 'Profile settings' : undefined}
          aria-labelledby={studentMenu ? undefined : 'profile-menu-button'}
          style={{
            position: 'fixed',
            top: menuCoords ? `${menuCoords.top}px` : undefined,
            right: menuCoords ? `${menuCoords.right}px` : undefined,
            width: menuCoords ? `${menuCoords.width}px` : undefined,
            maxHeight: menuCoords ? `${menuCoords.maxHeight}px` : undefined,
            zIndex: 9000,
          }}
          className={`rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 focus:outline-none ${studentDashboard ? 'student-dashboard-profile-menu' : ''} ${studentMenu ? 'student-profile-popover' : ''}`}
        >
          {studentMenu ? <div className="student-profile-settings">
            <div className="student-profile-identity">
              <img src={studentAvatar} width="72" height="72" alt="" className="student-dashboard-profile-avatar" />
              <div><h4>{displayName}</h4><p>{user.uniqueStudentId || 'ID unavailable'}</p></div>
            </div>
            <button type="button" className="student-profile-info" disabled={!onNavigateProfile} onClick={() => { setIsOpen(false); onNavigateProfile?.(); }}>
              <span className="student-profile-info-icon"><UserRound aria-hidden="true" /></span>
              <span className="student-profile-info-copy"><strong>My Profile</strong><small>{profilePage ? 'You are viewing your profile' : onNavigateProfile ? 'View your information' : 'Available after your assessment'}</small></span>
              <ArrowRight className="student-profile-info-arrow" aria-hidden="true" />
            </button>
            <div className="student-profile-appearance">
              <h5>Appearance</h5>
              <div className="student-profile-theme-grid" role="group" aria-label="Appearance">
                {([['light', Sun, 'Light'], ['dark', Moon, 'Dark'], ['system', Monitor, 'System']] as const).map(([mode, Icon, label]) => <button key={mode} type="button" className={theme === mode ? 'selected' : ''} aria-pressed={theme === mode} onClick={() => setTheme(mode)}>
                  <Icon aria-hidden="true" /><span>{label}</span>{theme === mode && <Check className="student-profile-theme-check" aria-hidden="true" />}
                </button>)}
              </div>
            </div>
            <button type="button" className="student-profile-logout" onClick={handleLogoutClick}><LogOut aria-hidden="true" /><span>Log Out</span></button>
          </div> : <>
          {/* User Profile Information */}
          <div className="p-4 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                {dashboardHeader ? <img src={studentAvatar} width="40" height="40" alt="" className="student-dashboard-profile-avatar" /> : <div className="w-9 h-9 rounded-lg bg-indigo-600 flex items-center justify-center text-white font-bold text-sm shadow-xs shrink-0">{displayName.charAt(0).toUpperCase()}</div>}
                <div className="overflow-hidden">
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white truncate">{displayName}</h4>
                  <p className="text-xs text-slate-600 dark:text-slate-400 font-mono truncate font-medium">
                    {dashboardHeader ? (user.uniqueStudentId || 'ID unavailable') : (user?.username || user?.uniqueStudentId || 'admin')}
                  </p>
                  {user?.schoolAdmissionNumber && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">
                      Adm No: <span className="text-slate-700 dark:text-slate-300 font-semibold">{user.schoolAdmissionNumber}</span>
                    </p>
                  )}
                </div>
              </div>
              {!dashboardHeader && getRoleBadge()}
            </div>

            {/* School / Class Details if available */}
            {(user?.schoolName || user?.className) && (
              <div className="pt-2 text-[11px] text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/40 rounded-lg p-2 border border-slate-200 dark:border-slate-800/80 space-y-0.5">
                {user?.schoolName && (
                  <div className="truncate">
                    <span className="text-slate-500 dark:text-slate-500">School: </span>
                    <span className="text-slate-800 dark:text-slate-300 font-semibold">{user.schoolName}</span>
                  </div>
                )}
                {user?.className && (
                  <div className="truncate">
                    <span className="text-slate-500 dark:text-slate-500">Grade / Class: </span>
                    <span className="text-slate-800 dark:text-slate-300 font-semibold">
                      {formatClassLabel(user.className, user.section)}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Theme Selection */}
          <div className="p-3.5 space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 px-1">
              <span>Theme</span>
              <span className="text-[10px] text-indigo-600 dark:text-indigo-400 lowercase font-normal capitalize">
                {theme === 'system' ? `System (${effectiveTheme})` : theme}
              </span>
            </div>

            {/* Exactly 3 Theme Options */}
            <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-xl border border-slate-200 dark:border-slate-700/80">
              {/* 1. Dark */}
              <button
                type="button"
                onClick={() => setTheme('dark')}
                aria-pressed={theme === 'dark'}
                className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                  theme === 'dark'
                    ? 'bg-indigo-600 text-white shadow-xs font-semibold'
                    : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-white dark:hover:bg-slate-700/50'
                }`}
                title="Dark"
              >
                <Moon className="w-3.5 h-3.5" />
                <span>Dark</span>
                {theme === 'dark' && <Check className="w-3 h-3 ml-0.5" />}
              </button>

              {/* 2. Light */}
              <button
                type="button"
                onClick={() => setTheme('light')}
                aria-pressed={theme === 'light'}
                className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                  theme === 'light'
                    ? 'bg-indigo-600 text-white shadow-xs font-semibold'
                    : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-white dark:hover:bg-slate-700/50'
                }`}
                title="Light"
              >
                <Sun className="w-3.5 h-3.5" />
                <span>Light</span>
                {theme === 'light' && <Check className="w-3 h-3 ml-0.5" />}
              </button>

              {/* 3. System */}
              <button
                type="button"
                onClick={() => setTheme('system')}
                aria-pressed={theme === 'system'}
                className={`flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                  theme === 'system'
                    ? 'bg-indigo-600 text-white shadow-xs font-semibold'
                    : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-white dark:hover:bg-slate-700/50'
                }`}
                title="Match device setting"
              >
                <Monitor className="w-3.5 h-3.5" />
                <span>System</span>
                {theme === 'system' && <Check className="w-3 h-3 ml-0.5" />}
              </button>
            </div>
          </div>

          {/* Logout Section */}
          <div className="p-2">
            <button
              type="button"
              onClick={handleLogoutClick}
              className="w-full flex items-center justify-between px-3.5 py-2 rounded-xl text-xs font-semibold bg-rose-50/80 hover:bg-rose-100/80 text-rose-700 border border-rose-200 dark:bg-rose-950/20 dark:hover:bg-rose-950/40 dark:text-rose-300 dark:border-rose-900/40 transition-colors cursor-pointer shadow-2xs"
            >
              <div className="flex items-center gap-2">
                <LogOut className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                <span className="font-semibold">Log Out</span>
              </div>
              <span className="text-[11px] font-medium">Sign out</span>
            </button>
          </div>
          </>}
        </div>,
        document.body
      )}

      {/* Viewport-level Logout Confirmation Modal rendered in document.body via Portal */}
      {showConfirmModal && typeof document !== 'undefined' && createPortal(
        <div 
          ref={modalRef}
          className={`fixed inset-0 z-[9999] bg-slate-950/70 dark:bg-black/80 backdrop-blur-xs flex items-center justify-center p-4 sm:p-6 overflow-y-auto ${studentMenu ? 'student-dashboard-logout-modal' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby="logout-dialog-title"
          aria-describedby="logout-dialog-desc"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowConfirmModal(false);
          }}
        >
          <div 
            className={`relative bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-6 space-y-5 shadow-xl transition-all my-auto ${studentMenu ? 'student-logout-card' : ''}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={`flex items-start gap-3.5 ${studentMenu ? 'student-logout-content' : ''}`}>
              <div className={`w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60 flex items-center justify-center shrink-0 ${studentMenu ? 'student-logout-icon' : ''}`}>
                {isAssessmentActive ? (
                  <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400" />
                ) : (
                  <LogOut className="w-5 h-5 text-rose-600 dark:text-rose-400" />
                )}
              </div>
              <div className="space-y-1 flex-1 min-w-0">
                <h3 id="logout-dialog-title" className="text-base font-bold text-slate-900 dark:text-white leading-snug">
                  {isAssessmentActive ? 'Leave Test Early?' : studentMenu ? 'Ready to log out?' : 'Are you sure you want to log out?'}
                </h3>
                <p id="logout-dialog-desc" className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  {confirmMessage || (
                    isAssessmentActive
                      ? 'You are taking a test right now. If you log out, your test will end immediately and you will not be able to restart or resume it.'
                      : 'You will be logged out and taken back to the sign-in page.'
                  )}
                </p>
              </div>
            </div>

            <div className={`flex items-center justify-end gap-2.5 pt-3 border-t border-slate-200 dark:border-slate-800 ${studentMenu ? 'student-logout-actions' : ''}`}>
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="px-3.5 py-2 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 text-xs font-medium transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmLogout}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition-colors shadow-xs cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
              >
                {studentMenu && <LogOut className="w-4 h-4" aria-hidden="true" />}
                Log Out
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
