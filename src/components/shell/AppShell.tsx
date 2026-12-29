'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import { WORKSPACE_ROLE_LABELS } from '@/domain/types';
import {
  CloseIcon,
  CanvasIcon,
  DashboardIcon,
  MenuIcon,
  MyWorkIcon,
  PlusIcon,
  ProjectsIcon,
  SettingsIcon,
  SidebarToggleIcon,
  SignInIcon,
  SunMoonIcon,
  TeamIcon,
} from '@/components/ui/Icons';
import { DemoTag } from '@/components/ui/Badges';
import { ErrorState, LoadingState } from '@/components/ui/StateViews';
import { InboxControl } from '@/features/inbox/InboxControl';
import { CadenceWordmark } from '@/components/ui/CadenceMark';
import { MemberAvatar } from '@/components/ui/MemberAvatar';
import { SetupWizard } from '@/features/onboarding/SetupWizard';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { hasUnsavedCanvasDrafts } from '@/features/canvas/canvas-drafts';
import { CreateTaskModal } from '@/features/tasks/CreateTaskModal';
import { TaskDetailDrawer } from '@/features/tasks/TaskDetailDrawer';
import { SessionProvider, useSession } from './SessionProvider';

const NAV_ITEMS = [
  { href: '/overview', label: 'Overview', Icon: DashboardIcon },
  { href: '/projects', label: 'Projects', Icon: ProjectsIcon },
  { href: '/canvas', label: 'Canvas', Icon: CanvasIcon },
  { href: '/my-work', label: 'My Work', Icon: MyWorkIcon },
  { href: '/team', label: 'Team', Icon: TeamIcon },
  { href: '/settings', label: 'Settings', Icon: SettingsIcon },
];

function subscribeTheme(callback: () => void) {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

function getThemeSnapshot(): 'light' | 'dark' {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

function ThemeToggle() {
  const theme = useSyncExternalStore<'light' | 'dark'>(
    subscribeTheme,
    getThemeSnapshot,
    () => 'light'
  );

  const toggle = () => {
    const next = theme === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('cadence_theme', next);
    } catch {
      // Storage may be blocked in strict browsing modes.
    }
  };

  return (
    <button
      type="button"
      onClick={toggle}
      className="cadence-btn-secondary text-xs px-2.5"
      aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
      title={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
    >
      <SunMoonIcon mode={theme} />
      <span>{theme === 'light' ? 'Dark' : 'Light'}</span>
    </button>
  );
}

function subscribeSidebar(callback: () => void) {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sidebar'] });
  return () => observer.disconnect();
}

function getSidebarSnapshot() {
  return document.documentElement.getAttribute('data-sidebar') === 'collapsed';
}

function SidebarToggle() {
  const collapsed = useSyncExternalStore(subscribeSidebar, getSidebarSnapshot, () => false);
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';

  const toggle = () => {
    const next = collapsed ? 'expanded' : 'collapsed';
    document.documentElement.setAttribute('data-sidebar', next);
    try {
      localStorage.setItem('cadence_sidebar', next);
    } catch {
      // The current choice still works if browser storage is unavailable.
    }
  };

  return (
    <button
      type="button"
      className="hidden lg:inline-flex size-9 shrink-0 items-center justify-center rounded hover:bg-(--bg-hover)"
      style={{ color: 'var(--ink-secondary)' }}
      onClick={toggle}
      aria-label={label}
      aria-controls="cadence-desktop-sidebar"
      aria-expanded={!collapsed}
      title={label}
    >
      <SidebarToggleIcon collapsed={collapsed} className="size-5" />
    </button>
  );
}

function ShellFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const contentScrollRef = useRef<HTMLElement>(null);

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0 });
    contentScrollRef.current?.scrollTo({ top: 0, left: 0 });
  }, [pathname]);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const { session, loading, error: sessionError, resourceCache, resourceScope, prefetchNavigation, beginSessionChange, refreshSession, switchDemoActor, openCreateTask, openTaskId, closeTask, createTaskModalOpen, createTaskProjectId, createTaskPhaseId, closeCreateTask } =
    useSession();
  const [mobileNavPath, setMobileNavPath] = useState<string | null>(null);
  const mobileNavOpen = mobileNavPath === pathname;
  const setMobileNavOpen = (open: boolean) => setMobileNavPath(open ? pathname : null);
  const [switchingPersona, setSwitchingPersona] = useState(false);

  const actor = session?.actor ?? null;
  const deliveryRoles = [...new Set(Object.values(session?.projectRoleNames ?? {}).flat())];
  const actorAccessLabel = actor?.workspaceRole === 'admin' ? 'Admin (Lead access)' : actor ? WORKSPACE_ROLE_LABELS[actor.workspaceRole] : '';
  const actorProfileLabel = actor ? [actor.displayName, actorAccessLabel, actor.title, ...deliveryRoles].filter(Boolean).join(' · ') : '';
  const isViewer = actor?.workspaceRole === 'viewer';
  const isDeliveryMember = actor?.workspaceRole === 'member';
  const homeHref = isDeliveryMember ? '/my-work' : '/overview';
  const canCreate = Boolean(actor && !isViewer);
  const showHeaderNewTask = canCreate && (pathname === '/my-work' || (pathname === '/' && isDeliveryMember));

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileNavPath(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);

  const handlePersonaChange = async (memberId: string) => {
    if (hasUnsavedCanvasDrafts() && !window.confirm('Switch accounts and discard pending canvas drafts?')) return;
    setSwitchingPersona(true);
    try {
      await switchDemoActor(memberId);
    } finally {
      setSwitchingPersona(false);
    }
  };

  const signOut = async () => {
    if (hasUnsavedCanvasDrafts() && !window.confirm('Sign out and discard pending canvas drafts?')) return;
    setSigningOut(true);
    setSignOutError(null);
    beginSessionChange();
    try {
      const { error } = await createSupabaseBrowserClient().auth.signOut();
      if (error) throw error;
      await refreshSession();
      router.replace('/login');
    } catch (err) {
      setSignOutError(err instanceof Error ? err.message : 'Unable to sign out.');
      await refreshSession();
    } finally {
      setSigningOut(false);
    }
  };

  const warmedScope = useRef<string | null>(null);
  useEffect(() => {
    if (!resourceScope) { warmedScope.current = null; return; }
    if (warmedScope.current === resourceScope) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      // Warm likely destinations sequentially so they do not compete with the visible page.
      const routes = homeHref === '/my-work' ? ['/api/projects', '/api/team', '/api/dashboard', '/api/team?view=directory'] : ['/api/projects', '/api/my-work', '/api/team', '/api/team?view=directory'];
      for (const route of routes) {
        if (cancelled || document.visibilityState !== 'visible') return;
        if (isViewer && route === '/api/my-work') continue;
        await resourceCache.load(resourceScope, route);
      }
      if (!cancelled) warmedScope.current = resourceScope;
    }, 2200);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [resourceCache, resourceScope, homeHref, isViewer]);

  const isAuthPage = pathname === '/login';
  const setupEmail = session?.mode === 'supabase' && !actor ? session.authEmail : null;
  if (isAuthPage || setupEmail) {
    return (
      <div className="min-h-screen flex flex-col">
        <header
          className="h-14 px-5 flex items-center justify-between"
          style={{ backgroundColor: 'var(--bg-surface)', borderBottom: '1px solid var(--border-default)' }}
        >
          <Link href="/" aria-label="Cadence home">
            <CadenceWordmark />
          </Link>
          <ThemeToggle />
        </header>
        <main className="flex-1">
          {!isAuthPage && setupEmail ? (
            <div className="max-w-4xl mx-auto mt-8 px-4"><SetupWizard authEmail={setupEmail} authEmailVerified={session?.authEmailVerified ?? false} /></div>
          ) : children}
        </main>
      </div>
    );
  }

  const sidebarContent = (
    <div className="flex flex-col h-full min-h-0">
      <div
        className="cadence-sidebar-brand-row h-14 px-4 flex items-center justify-between shrink-0"
        style={{ borderBottom: '1px solid var(--border-default)' }}
      >
        <Link href={homeHref} aria-label="Cadence home" title="Cadence home">
          <CadenceWordmark />
        </Link>
        <button
          type="button"
          className="lg:hidden p-1.5 rounded hover:bg-(--bg-hover) cadence-tap-target inline-flex items-center justify-center"
          style={{ color: 'var(--ink-secondary)' }}
          onClick={() => setMobileNavOpen(false)}
          aria-label="Close navigation menu"
        >
          <CloseIcon />
        </button>
      </div>

      <nav className="cadence-sidebar-nav flex-1 min-h-0 overflow-y-auto px-2.5 py-4 space-y-0.5" aria-label="Primary navigation">
        {NAV_ITEMS.filter(({ href }) => !isViewer || href !== '/my-work').map(({ href, label, Icon }) => {
          const active =
            href === '/overview'
              ? pathname === '/overview' || (pathname === '/' && !isDeliveryMember)
              : href === '/my-work'
                ? pathname.startsWith('/my-work') || (pathname === '/' && isDeliveryMember)
                : pathname.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              onMouseEnter={() => prefetchNavigation(href)}
              onFocus={() => prefetchNavigation(href)}
              onTouchStart={() => prefetchNavigation(href)}
              className="cadence-sidebar-link flex items-center gap-2.5 px-3 py-2 text-sm rounded transition-colors cadence-tap-target"
              style={{
                backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                color: active ? 'var(--accent-text)' : 'var(--ink-secondary)',
                fontWeight: active ? 600 : 400,
                borderLeft: active ? '2px solid var(--accent-fill)' : '2px solid transparent',
              }}
              aria-current={active ? 'page' : undefined}
              aria-label={label}
              title={label}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="cadence-sidebar-label truncate">{label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="cadence-sidebar-footer p-3 shrink-0" style={{ borderTop: '1px solid var(--border-default)' }}>
        {actor ? (
          <div className="cadence-sidebar-account flex items-center gap-2.5 px-1" role="group" aria-label={actorProfileLabel} title={actorProfileLabel}>
            <MemberAvatar name={actor.displayName} size="md" />
            <div className="cadence-sidebar-label min-w-0">
              <p className="text-xs font-semibold truncate" style={{ color: 'var(--ink-primary)' }}>
                {actor.displayName}
              </p>
              <p className="text-[11px] truncate" style={{ color: 'var(--ink-secondary)' }}>
                {actorAccessLabel}{actor.title ? ' · ' + actor.title : ''}
              </p>
            </div>
          </div>
        ) : (
          <Link href="/login" className="cadence-sidebar-signin cadence-btn-secondary w-full text-xs" aria-label="Sign in" title="Sign in">
            <SignInIcon className="cadence-sidebar-signin-icon size-4" />
            <span className="cadence-sidebar-label">Sign in</span>
          </Link>
        )}
      </div>
    </div>
  );

  return (
    <div className="h-dvh flex overflow-hidden bg-(--bg-canvas)">
      {/* Fixed Desktop rail */}
      <aside
        id="cadence-desktop-sidebar"
        className="cadence-desktop-sidebar hidden lg:flex lg:flex-col lg:w-56 lg:shrink-0 h-full min-h-0"
        style={{ backgroundColor: 'var(--bg-surface)', borderRight: '1px solid var(--border-default)' }}
      >
        {sidebarContent}
      </aside>

      {/* Mobile slide-out drawer */}
      {mobileNavOpen ? (
        <div
          className="fixed inset-0 z-40 lg:hidden flex"
          data-mobile-nav="true"
          style={{ backgroundColor: 'rgba(17, 20, 23, 0.5)' }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileNavOpen(false);
          }}
        >
          <aside
            className="w-64 max-w-[82vw] h-full"
            style={{ backgroundColor: 'var(--bg-surface)', borderRight: '1px solid var(--border-strong)' }}
          >
            {sidebarContent}
          </aside>
        </div>
      ) : null}

      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {session?.mode === 'demo' ? (
          <div
            className="px-4 py-2 shrink-0 flex flex-wrap items-center justify-between gap-2 text-xs"
            style={{
              backgroundColor: 'var(--bg-banner)',
              borderBottom: '1px solid var(--bg-banner-border)',
              color: 'var(--ink-banner)',
            }}
            role="region"
            aria-label="Synthetic demo mode controls"
          >
            <div className="flex items-center gap-2 min-w-0">
              <DemoTag />
              <span className="font-medium">
                Local synthetic environment (SQLite). No production credentials or real employee records are loaded.
              </span>
            </div>
            {session.demoActors.length > 0 && actor ? (
              <div className="flex items-center gap-2">
                <label htmlFor="demo-persona-select" className="font-medium whitespace-nowrap">
                  View as:
                </label>
                <select
                  id="demo-persona-select"
                  value={actor.id}
                  disabled={switchingPersona}
                  onChange={(e) => void handlePersonaChange(e.target.value)}
                  className="cadence-input text-xs py-1 px-2 min-h-8.5 max-w-71.25"
                  style={{ borderColor: 'var(--bg-banner-border)' }}
                >
                  {session.demoActors.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName} ({WORKSPACE_ROLE_LABELS[m.workspaceRole]})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>
        ) : null}

        <header
          className="h-14 px-4 lg:px-6 flex items-center justify-between gap-3 shrink-0"
          style={{ backgroundColor: 'var(--bg-surface)', borderBottom: '1px solid var(--border-default)' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              className="lg:hidden p-2 rounded hover:bg-(--bg-hover) cadence-tap-target inline-flex items-center justify-center"
              style={{ color: 'var(--ink-primary)' }}
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
            >
              <MenuIcon />
            </button>
            <SidebarToggle />
            <p className="text-xs font-medium truncate" style={{ color: 'var(--ink-secondary)' }}>
              {loading ? 'Loading workspace...' : (session?.workspace?.name ?? 'Private Operations Workspace')}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isViewer ? (
              <span
                className="hidden sm:inline-flex items-center px-2 py-1 text-xs font-medium rounded"
                style={{
                  backgroundColor: 'var(--status-neutral-bg)',
                  color: 'var(--status-neutral-text)',
                  border: '1px solid var(--status-neutral-border)',
                }}
              >
                Read-only Viewer
              </span>
            ) : null}
            {showHeaderNewTask ? (
              <button
                type="button"
                onClick={() => openCreateTask(null)}
                className="cadence-btn-primary text-xs"
              >
                <PlusIcon className="w-3.5 h-3.5" />
                <span>New Task</span>
              </button>
            ) : null}
            {session?.mode === 'supabase' && actor ? (
              <button type="button" className="cadence-btn-secondary text-xs" disabled={signingOut} onClick={() => void signOut()}>{signingOut ? 'Signing out...' : 'Sign out'}</button>
            ) : null}
            <InboxControl />
            <ThemeToggle />
          </div>
        </header>
        {signOutError ? <p className="px-4 py-2 text-xs" role="alert" style={{ color: 'var(--status-danger-text)' }}>{signOutError}</p> : null}

        <main ref={contentScrollRef} className="flex-1 min-w-0 min-h-0 overflow-y-auto overflow-x-hidden">
          <div className={"cadence-main-content p-4 lg:p-6 max-w-360 w-full mx-auto min-w-0" + (pathname.startsWith('/canvas/') ? ' canvas-main-content' : '')}>
          {!session && loading ? <LoadingState label="Loading workspace..." /> : !session && sessionError ? <ErrorState message={sessionError} onRetry={() => void refreshSession()} /> : session?.mode === 'unconfigured' ? (
            <div
              className="cadence-surface p-6 max-w-2xl mx-auto mt-8"
              style={{ borderColor: 'var(--status-warn-border)', backgroundColor: 'var(--status-warn-bg)', color: 'var(--status-warn-text)' }}
            >
              <h1 className="text-lg font-semibold">Workspace configuration required</h1>
              <p className="text-sm mt-2">{session.setupMessage}</p>
              <p className="text-xs mt-3">
                Copy <code className="tabular-nums">.env.example</code> to <code className="tabular-nums">.env.local</code>, configure Supabase Auth credentials or enable <code className="tabular-nums">CADENCE_DEMO_MODE=true</code> for local development, and restart the server.
              </p>
            </div>
          ) : session?.mode === 'supabase' && !session.actor ? (
            <div className="cadence-surface p-6 max-w-lg mx-auto mt-10">
              <h1 className="text-lg font-semibold" style={{ color: 'var(--ink-primary)' }}>
                Sign in required
              </h1>
              <p className="text-sm mt-2" style={{ color: 'var(--ink-secondary)' }}>
                {session.setupMessage ?? 'Sign in to create your own workspace or accept an invitation.'}
              </p>
              <Link href="/login" className="cadence-btn-primary mt-4">
                Go to sign in
              </Link>
            </div>
          ) : (
            <Fragment key={resourceScope ?? 'anonymous'}>{children}</Fragment>
          )}
          </div>
        </main>
      </div>

      <TaskDetailDrawer
        key={`task-detail:${openTaskId ?? 'closed'}`}
        taskId={openTaskId}
        onClose={closeTask}
      />
      <CreateTaskModal
        key={`create-task:${createTaskModalOpen ? `${createTaskProjectId ?? 'global'}:${createTaskPhaseId ?? 'none'}` : 'closed'}`}
        open={createTaskModalOpen}
        defaultProjectId={createTaskProjectId}
        defaultPhaseId={createTaskPhaseId}
        onClose={closeCreateTask}
      />
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      <ShellFrame>{children}</ShellFrame>
    </SessionProvider>
  );
}
