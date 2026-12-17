import { School, User } from 'lucide-react';
import { ProfileMenu } from './ProfileMenu';
import type { AuthenticatedUser } from '../types.ts';

interface SchoolAdminDashboardProps {
  user: AuthenticatedUser;
  onLogout: () => void;
}

export function SchoolAdminDashboard({ user, onLogout }: SchoolAdminDashboardProps) {
  const schoolName = user.schoolName || 'Assigned institution';

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <header className="min-h-14 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 sm:px-6 py-2 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-indigo-600 flex items-center justify-center text-white shrink-0">
            <School className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h1 className="font-semibold text-sm text-slate-900 dark:text-white truncate">School administration</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{schoolName}</p>
          </div>
        </div>
        <ProfileMenu user={user} onLogout={onLogout} />
      </header>

      <main className="max-w-5xl mx-auto w-full p-4 sm:p-6 lg:p-8 space-y-5">
        <section aria-labelledby="school-heading" className="p-5 sm:p-7 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <p className="text-sm font-medium text-indigo-700 dark:text-indigo-300 mb-1">Your school</p>
          <h2 id="school-heading" className="text-xl sm:text-2xl font-semibold tracking-tight">{schoolName}</h2>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Your school administration workspace.</p>
          <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-700 flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            <User className="w-4 h-4" aria-hidden="true" />
            <span>Signed in as <strong className="text-slate-900 dark:text-white">{user.username}</strong></span>
          </div>
        </section>
        <section aria-labelledby="coordination-heading" className="p-5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <h2 id="coordination-heading" className="text-sm font-semibold">Assessment coordination</h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            For student registration updates or assessment schedule requests, contact your platform Super Administrator.
          </p>
        </section>
      </main>
    </div>
  );
}
