import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import QuickSwitch from './QuickSwitch'
import '../features/tasks/taskRedesign.css'
import {
  loadWaitingTasks,
  waitingCount,
  waitingTasks,
} from '../features/tasks/waiting'
import AppUpdates from './AppUpdates'
import type { MouseEvent } from 'react'
import { locationChanged, navigateTo } from '../lib/navigation'
import { ProjectProvider } from '../features/projects/projectState'
import ProjectSidebar from '../features/projects/ProjectSidebar'
import { projectUrl } from '../features/projects/projectUrl'
import { TaskDraftProvider } from '../features/tasks/taskDraft'
import Board from '../features/tasks/Board'
import { workspacePath, workspaceUrl } from '../features/tasks/workspaceUrl'
import {
  usePreferences,
  updatePreferences,
  canUseShortcut,
} from './preferences'
import './navigation.css'
import { OperationsSummaryContext } from '../features/tasks/operationsSummary'
import {
  getOperations,
  getOperationsSummary,
  reconcileOperations,
  watchOperations,
  type OperationsSummary,
  type OperationsOverview,
  type TaskCard,
} from '../features/tasks/api'

const WorkflowsPage = lazy(() => import('../features/workflows/WorkflowsPage'))
const SettingsPage = lazy(() => import('../features/settings/SettingsPage'))
const TaskWorkspacePage = lazy(() =>
  import('../features/tasks/TaskWorkflow').then((module) => ({
    default: module.TaskWorkspacePage,
  })),
)

const pages = [
  {
    href: '/',
    label: 'Operations',
    Component: Board,
    icon: <path d="M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v13h-4z" />,
  },
  {
    href: '/workflows',
    label: 'Workflows',
    Component: WorkflowsPage,
    icon: (
      <>
        <rect x="3" y="3" width="6" height="6" rx="1" />
        <rect x="15" y="15" width="6" height="6" rx="1" />
        <path d="M6 9v9h9M9 6h9v9" />
      </>
    ),
  },
  {
    href: '/settings',
    label: 'Settings',
    Component: SettingsPage,
    icon: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="m10 3-.5 2-2 .9-1.8-.6-2 3.4 1.5 1.4v3.8l-1.5 1.4 2 3.4 1.8-.6 2 .9.5 2h4l.5-2 2-.9 1.8.6 2-3.4-1.5-1.4v-3.8l1.5-1.4-2-3.4-1.8.6-2-.9L14 3z" />
      </>
    ),
  },
]

export default function App() {
  return (
    <ProjectProvider>
      <TaskDraftProvider>
        <AppShell />
      </TaskDraftProvider>
    </ProjectProvider>
  )
}

function AppShell() {
  const prefs = usePreferences()
  const [createRequested, requestCreate] = useState(false)
  const [overview, setOverview] = useState<OperationsSummary | null>(null)
  const [board, setBoard] = useState<OperationsOverview | null>(null)
  const [review, setReview] = useState<{
    project: string
    tasks: TaskCard[]
  } | null>(null)
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(
    null,
  )
  const [monitored, setMonitored] = useState<OperationsOverview | null>(null)
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 8000)
    return () => window.clearTimeout(timer)
  }, [notice])
  const [{ location, previousPath }, setLocation] = useState(() => ({
    location: new URL(window.location.href),
    previousPath: window.location.pathname,
  }))
  const pathname = location.pathname
  const project = location.searchParams.get('project') ?? ''
  const main = useRef<HTMLElement>(null)
  const page = pages.find(
    (item) => item.href === (pathname.replace(/\/+$/, '') || '/'),
  )
  const Page = page?.Component
  const workspaceId = workspacePath.exec(pathname)?.[1]
  const inWorkspace = Boolean(workspaceId)
  const inOperations = Page === Board || inWorkspace
  const summary = (Page === Board && !project ? board : overview) ?? board
  const observed = Page === Board && !project ? board : monitored
  const previousTasks = useRef<TaskCard[]>([])
  useEffect(() => {
    if (!observed) return
    const previous = previousTasks.current
    previousTasks.current = observed.tasks
    if (observed.read_only) return
    const active = new Set(
      previous
        .filter((task) => task.operations?.group === 'active')
        .map((task) => task.id),
    )
    const update = observed.tasks.find(
      (task) => active.has(task.id) && task.operations?.group === 'needs_you',
    )
    if (update) {
      const reason =
        update.operations?.request_id || update.latest_run?.state === 'blocked'
          ? 'Needs an answer'
          : update.latest_run?.state === 'succeeded'
            ? 'Ready for review'
            : 'Needs attention'
      setNotice({ id: update.id, text: `${reason} · ${update.title}` })
    }
  }, [observed])
  const waiting = waitingCount(
    summary?.counts.needs_you ?? 0,
    board?.tasks ?? [],
  )
  const reviewing = inWorkspace && location.searchParams.get('review') === '1'
  const reviewQueue = reviewing
    ? review?.project === project
      ? waitingTasks(review.tasks)
      : waitingTasks(board?.tasks ?? []).filter(
          (task) => !project || (task.project?.id ?? 'none') === project,
        )
    : []
  const selectedRunId = location.searchParams.get('run')
  const pageLabel = workspaceId
    ? 'Task workspace'
    : (page?.label ?? 'Page not found')
  const pageKind = workspaceId
    ? 'workspace'
    : Page === Board
      ? 'operations'
      : undefined
  const returningTaskId = workspacePath.exec(previousPath)?.[1]

  useEffect(() => {
    function handlePopState() {
      const next = new URL(window.location.href)
      setLocation(({ location }) => ({
        location: next,
        previousPath: location.pathname,
      }))
    }
    window.addEventListener(locationChanged, handlePopState)
    return () => window.removeEventListener(locationChanged, handlePopState)
  }, [])

  useEffect(() => {
    document.title = `${pageLabel} | Torchbearer`
    if (previousPath !== pathname) {
      main.current?.focus()
      window.scrollTo(0, 0)
    }
  }, [pathname, previousPath, pageLabel])

  useEffect(() => {
    if (Page === Board && !project) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let stream: EventSource | undefined
    let refreshing = false
    let pending = false
    let monitoredBoard: OperationsOverview | undefined
    function onChange() {
      if (controller.signal.aborted) return
      if (refreshing) pending = true
      else {
        clearTimeout(timer)
        void refreshSummary()
      }
    }
    async function refreshSummary() {
      refreshing = true
      try {
        const updated = await getOperationsSummary(controller.signal, '')
        if (!controller.signal.aborted) {
          setOverview(updated)
          if (
            !stream &&
            !updated.read_only &&
            updated.change_cursor !== undefined
          )
            stream = watchOperations(updated.change_cursor, onChange)
        }
        // Other pages only need enough cards to recognize active work asking for attention.
        if (
          !updated.read_only &&
          (updated.counts.active ||
            monitoredBoard?.counts.active ||
            previousTasks.current.some(
              (task) => task.operations?.group === 'active',
            ))
        ) {
          const response = await getOperations(
            controller.signal,
            '',
            { backlog: 1, done: 1 },
            undefined,
            undefined,
            monitoredBoard,
          )
          if (!controller.signal.aborted) {
            monitoredBoard = reconcileOperations(monitoredBoard, response)
            setMonitored(monitoredBoard)
          }
        }
      } catch {
        // Keep the sidebar's last known activity during a temporary failure.
      } finally {
        refreshing = false
        if (!controller.signal.aborted)
          timer = setTimeout(() => void refreshSummary(), pending ? 0 : 2000)
        pending = false
      }
    }
    void refreshSummary()
    return () => {
      controller.abort()
      clearTimeout(timer)
      stream?.close()
    }
  }, [Page, project])

  useEffect(() => {
    if (!reviewing) return
    const controller = new AbortController()
    void loadWaitingTasks(controller.signal, project).then(
      (tasks) => {
        if (!controller.signal.aborted) setReview({ project, tasks })
      },
      () => {},
    )
    return () => controller.abort()
  }, [reviewing, project, summary?.change_cursor])

  const createTask = useCallback(() => {
    if (summary?.read_only) return
    navigateTo(projectUrl(inOperations ? project : ''))
    requestCreate(true)
  }, [summary?.read_only, inOperations, project])
  useEffect(() => {
    let prefix = 0
    function handle(event: KeyboardEvent) {
      const key = event.key.toLowerCase()
      const go = prefix
      prefix = 0
      if (!canUseShortcut(event) || event.altKey || event.repeat) return
      if (key === 'g') {
        prefix = Date.now()
        return
      }
      if (key === 'o' && Date.now() - go < 1000) navigateTo('/')
      else if (key === '?') navigateTo('/settings?section=shortcuts')
      else if (key === 'n' && !event.shiftKey) createTask()
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  }, [createTask])

  function navigate(event: MouseEvent<HTMLAnchorElement>) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return

    event.preventDefault()
    const destination = event.currentTarget
    if (destination.href === window.location.href) return
    navigateTo(destination.href)
  }

  return (
    <OperationsSummaryContext.Provider value={project ? null : setBoard}>
      <div
        className="app-shell"
        data-page={pageKind}
        data-compact={prefs.sidebarCollapsed}
        data-contrast={prefs.contrast}
        data-reduce-motion={prefs.reduceMotion}
        data-focus-outlines={prefs.focusOutlines}
      >
        <header className="app-header">
          <a
            href="/"
            className="brand"
            aria-label="Torchbearer home"
            onClick={navigate}
          >
            <span className="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 24 24" focusable="false">
                <path d="M12.4 1.5c.5 3.2-3.6 4.2-3.6 6.8 0 1 .4 1.7 1 2.2-.1-2 1.2-2.9 2.5-4.1-.2 2.4 2.7 2.9 2.7 5.1 0 1.8-1.3 3-3 3-3.3 0-5.5-2-5.5-5.1 0-3.2 3.8-4.5 5.9-7.9Z" />
                <path d="M6.5 15h11l-2.7 4.1h-1.3v3.4h-3v-3.4H9.2L6.5 15Z" />
              </svg>
            </span>
            <span className="brand-name">Torchbearer</span>
          </a>
          <button
            type="button"
            className="button button-quiet sidebar-switch"
            aria-expanded={!prefs.sidebarCollapsed}
            aria-label={
              prefs.sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'
            }
            onClick={() =>
              updatePreferences({ sidebarCollapsed: !prefs.sidebarCollapsed })
            }
          >
            <svg
              width="19"
              height="19"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              aria-hidden="true"
            >
              <rect x="2" y="3" width="20" height="18" rx="2" />
              <path d="M9 3v18" />
            </svg>
          </button>
          <QuickSwitch
            project={inOperations ? project : ''}
            summary={summary}
            recentTasks={board?.tasks ?? []}
            onCreate={createTask}
          />
          <div className="header-status">
            {summary && (
              <span data-online={summary.worker.available}>
                ●{' '}
                {summary.read_only
                  ? 'Demo'
                  : summary.worker.available
                    ? 'Worker online'
                    : 'Worker offline'}
              </span>
            )}
            <AppUpdates />
          </div>
        </header>
        {notice && (
          <div className="task-update-notice surface">
            <span role="status">{notice.text}</span>
            <button
              className="button button-secondary"
              onClick={() => {
                navigateTo(workspaceUrl(notice.id, ''))
                setNotice(null)
              }}
            >
              Open task
            </button>
            <button
              className="button button-quiet"
              aria-label="Dismiss task update"
              onClick={() => setNotice(null)}
            >
              ×
            </button>
          </div>
        )}
        <div
          className="app-layout"
          data-page={inOperations ? 'operations' : undefined}
        >
          <aside className="app-sidebar">
            <nav className="app-nav" aria-label="Main navigation">
              {pages.map((item) => (
                <a
                  key={item.href}
                  href={item.href}
                  className="nav-link"
                  title={item.label}
                  aria-label={item.label}
                  aria-description={
                    item.Component === Board && waiting
                      ? `${waiting} tasks need you`
                      : undefined
                  }
                  aria-current={
                    page === item
                      ? 'page'
                      : inWorkspace && item.Component === Board
                        ? 'location'
                        : undefined
                  }
                  onClick={navigate}
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    focusable="false"
                  >
                    {item.icon}
                  </svg>
                  <span className="desktop-nav-label">{item.label}</span>
                  {item.Component === Board && (
                    <span className="mobile-nav-label" aria-hidden="true">
                      Board
                    </span>
                  )}
                  {item.Component === Board && waiting > 0 && (
                    <span
                      className="waiting-count"
                      aria-label={`${waiting} need you`}
                    >
                      {waiting}
                    </span>
                  )}
                </a>
              ))}
            </nav>
            <ProjectSidebar
              scope={
                inOperations || Page === SettingsPage ? project : 'settings'
              }
              settings={Page === SettingsPage}
              summary={summary}
            />
          </aside>
          <div className="app-content">
            <main ref={main} tabIndex={-1} aria-label={pageLabel}>
              <Suspense
                fallback={
                  <p role="status">Loading {pageLabel.toLowerCase()}…</p>
                }
              >
                {workspaceId ? (
                  <TaskWorkspacePage
                    key={`${workspaceId}:${selectedRunId ?? ''}`}
                    taskId={workspaceId}
                    boardUrl={projectUrl(project)}
                    selectedRunId={selectedRunId}
                    reviewQueue={reviewQueue}
                    scope={project}
                    summary={summary}
                  />
                ) : Page === Board ? (
                  <Board
                    createRequested={createRequested}
                    onCreateHandled={() => requestCreate(false)}
                    scope={project}
                    returningTaskId={returningTaskId}
                    globalSummary={summary}
                  />
                ) : Page === SettingsPage ? (
                  <SettingsPage
                    projectId={project}
                    summary={summary}
                    section={location.searchParams.get('section') ?? ''}
                  />
                ) : Page ? (
                  <WorkflowsPage />
                ) : (
                  <section className="placeholder-page">
                    <h1>Page not found</h1>
                    <p>Choose a page from the navigation to continue.</p>
                  </section>
                )}
              </Suspense>
            </main>
            <footer className="app-footer">
              <span>Psalm 119:105</span>
            </footer>
          </div>
        </div>
      </div>
    </OperationsSummaryContext.Provider>
  )
}
