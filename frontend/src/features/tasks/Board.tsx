import { usePreferences } from '../../app/preferences'
import { useBoardOrder } from './useBoardOrder'
import './boardLayout.css'
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import {
  getOperations,
  getRouting,
  listRepositories,
  operationsPageSize,
  reconcileOperations,
  watchOperations,
} from './api'
import type {
  OperationsGroup,
  OperationsOverview,
  OperationsSummary,
  Repository,
  Routing,
  Task,
  TaskCard,
} from './api'
import { OperationsSummaryContext } from './operationsSummary'
import TaskRoute from './TaskRoute'
import ProjectIcon from '../projects/ProjectIcon'
import {
  elapsedSince,
  isSnoozed,
  loadWaitingTasks,
  waitingCount,
  waitingTasks,
} from './waiting'
import { taskStageLabel } from './workflowLabels'
import { TaskAgent } from './TaskAgent'
import { taskCardStatus } from './taskCardStatus'
import TaskComposer from './TaskComposer'
import type { TaskComposerMode } from './TaskComposer'
import { workspaceUrl } from './workspaceUrl'
import CloneStatus from '../projects/CloneStatus'
import GitHubIssuePicker from './GitHubIssuePicker'
import type { GitHubIssue } from './GitHubIssuePicker'
import { isActiveProject } from '../projects/api'
import { useProjects } from '../projects/projectState'
import { navigateTo } from '../../lib/navigation'
import { useTaskDraft } from './taskDraft'

const columns = [
  {
    id: 'backlog',
    title: 'Backlog',
    description: 'Capture the problem and desired outcome.',
  },
  {
    id: 'active',
    title: 'Active',
    description: 'Running or queued agent work.',
  },
  {
    id: 'needs_you',
    title: 'Needs you',
    description: 'Decisions, approvals, and recovery.',
  },
  {
    id: 'done',
    title: 'Done',
    description: 'Accepted work and its retained evidence.',
  },
] as const

function nextAction(task: TaskCard) {
  const state = task.operations
  const stage = state?.stage_label || taskStageLabel(task, task.status)
  if (isSnoozed(task)) return 'Question snoozed · ' + stage
  if (state?.request_id || state?.state === 'blocked')
    return 'Answer question · ' + stage
  if (state?.state === 'failed') return 'Check failed · ' + stage
  if (state?.group === 'active') {
    if (state.state === 'queued') {
      const position = state.queue_position
      if (!position) return 'Queued'
      const lastTwo = position % 100
      const suffix =
        lastTwo >= 11 && lastTwo <= 13
          ? 'th'
          : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[
              position % 10
            ] || 'th'
      return `Queued · ${position}${suffix}`
    }
    return state.running
      ? (state.live_status || state.reason) + ' · ' + stage
      : state.reason
  }
  if (state?.group === 'done') return 'Approved'
  if (state?.group === 'backlog') return 'Plan task'
  if (state?.state === 'succeeded' && task.status === 'integrate')
    return (
      (task.workflow_snapshot?.execution_mode === 'decision'
        ? 'Review findings'
        : 'Review changes') +
      ' · ' +
      stage
    )
  return (state?.reason ?? taskCardStatus(task).label) + ' · ' + stage
}

// Keep loaded columns when returning from a task workspace.
const boardLimits = new Map<string, Partial<Record<OperationsGroup, number>>>()

export default function Board({
  scope,
  createRequested,
  onCreateHandled,
  returningTaskId,
  globalSummary,
}: {
  scope: string
  createRequested: boolean
  onCreateHandled: () => void
  returningTaskId?: string
  globalSummary: OperationsSummary | null
}) {
  const {
    projects,
    clones,
    loading: projectsLoading,
    error: projectsError,
  } = useProjects()
  const scopedProject = projects.find(
    (item) => item.id === scope && isActiveProject(item),
  )
  const knownScope =
    !scope ||
    scope === 'none' ||
    /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(scope)
  const invalidScope =
    !knownScope ||
    Boolean(
      scope &&
      scope !== 'none' &&
      !scopedProject &&
      !projectsLoading &&
      !projectsError,
    )
  const { draft, prefill } = useTaskDraft()
  const publishSummary = useContext(OperationsSummaryContext)
  const [overview, setOverview] = useState<OperationsOverview | null>(null)
  const [tasks, setTasks] = useState<TaskCard[]>([])
  const [loadingMore, setLoadingMore] = useState<OperationsGroup | null>(null)
  const paging = useRef<AbortController | null>(null)
  const reviewRequest = useRef<AbortController | null>(null)
  const [view, setView] = useState<'board' | 'list'>('board')
  const { collapseDone } = usePreferences()
  const [folded, setFolded] = useState(collapseDone)
  const [mobileColumn, setMobileColumn] =
    useState<(typeof columns)[number]['id']>('needs_you')
  const waiting = waitingTasks(tasks)
  const waitingTotal = waitingCount(
    overview?.counts.needs_you ?? waiting.length,
    tasks,
  )
  const running =
    overview?.agents.reduce((total, agent) => total + agent.running, 0) ?? 0
  const queued =
    overview?.agents.reduce((total, agent) => total + agent.queued, 0) ?? 0
  const workerOverview = (scope ? globalSummary : overview) ?? overview
  const inUse =
    workerOverview?.agents.reduce((count, agent) => count + agent.running, 0) ??
    0
  const capacity = workerOverview?.worker.capacity
  const restoreTaskFocus = useRef(returningTaskId)
  const loadedTaskFocus = useRef<string>(undefined)
  const [routing, setRouting] = useState<Routing | null>(null)
  const [repositories, setRepositories] = useState<Repository[]>([])
  const composerTrigger = useRef<HTMLElement | null | undefined>(undefined)
  const [syncError, setSyncError] = useState('')
  const mutation = useRef(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [reload, setReload] = useState(0)
  const [githubPickerOpen, setGitHubPickerOpen] = useState(false)
  const [composer, setComposer] = useState<TaskComposerMode | null>(null)
  const [startError, setStartError] = useState('')
  const [announcement, setAnnouncement] = useState('')
  const { backlog, cardProps } = useBoardOrder(tasks, scope, setAnnouncement)
  const newTaskButton = useRef<HTMLButtonElement>(null)
  const githubPickerButton = useRef<HTMLButtonElement>(null)
  const currentScope = overview?.filters.project === scope
  const taskCreationDisabled =
    loading ||
    !currentScope ||
    invalidScope ||
    Boolean(loadError) ||
    overview?.read_only

  const updateTask = useCallback(
    (task: Task) => {
      mutation.current++
      setTasks((current) => {
        if (scope && (task.project?.id ?? 'none') !== scope) {
          return current.filter((item) => item.id !== task.id)
        }
        return current.map((item) =>
          item.id === task.id
            ? { ...task, operations: task.operations ?? item.operations }
            : item,
        )
      })
      setReload((value) => value + 1)
    },
    [scope],
  )

  useEffect(
    () => () => {
      paging.current?.abort()
      reviewRequest.current?.abort()
    },
    [scope],
  )

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let stream: EventSource | undefined
    let refreshing = false
    let pending = false
    let initial = true
    let snapshot: OperationsOverview | undefined
    function onChange() {
      if (controller.signal.aborted) return
      if (refreshing) pending = true
      else {
        clearTimeout(timer)
        void refresh()
      }
    }
    async function refresh() {
      refreshing = true
      const version = mutation.current
      try {
        const [response, configuration, registered] = await Promise.all([
          getOperations(
            controller.signal,
            knownScope ? scope : '',
            boardLimits.get(scope),
            returningTaskId,
            undefined,
            snapshot,
          ),
          initial
            ? getRouting(controller.signal, false)
            : Promise.resolve(null),
          initial ? listRepositories(controller.signal) : Promise.resolve(null),
        ])
        if (!controller.signal.aborted && version === mutation.current) {
          const updated = reconcileOperations(snapshot, response)
          const changed =
            !snapshot ||
            updated.tasks !== snapshot.tasks ||
            updated.change_cursor !== snapshot.change_cursor ||
            updated.worker.available !== snapshot.worker.available ||
            JSON.stringify(updated.agents) !== JSON.stringify(snapshot.agents)
          snapshot = updated
          if (changed) {
            setTasks(updated.tasks)
            setOverview(updated)
            publishSummary?.(updated)
          }
          if (
            !stream &&
            !updated.read_only &&
            updated.change_cursor !== undefined
          )
            stream = watchOperations(updated.change_cursor, onChange)
          if (configuration) setRouting(configuration)
          else if (changed)
            setRouting((current) =>
              current
                ? { ...current, agents: updated.agents, worker: updated.worker }
                : current,
            )
          if (registered) setRepositories(registered)
          setLoadError('')
          setSyncError('')
          initial = false
        }
      } catch (cause) {
        snapshot = undefined
        if (!controller.signal.aborted) {
          const message =
            cause instanceof Error
              ? cause.message
              : 'Could not refresh the board.'
          if (initial) setLoadError(message)
          else setSyncError(message)
        }
      } finally {
        refreshing = false
        if (!controller.signal.aborted) {
          setLoading(false)
          timer = setTimeout(() => void refresh(), pending ? 0 : 2000)
          pending = false
        }
      }
    }
    void refresh()
    return () => {
      controller.abort()
      clearTimeout(timer)
      stream?.close()
    }
  }, [reload, publishSummary, scope, knownScope, returningTaskId])

  async function loadMore(group: OperationsGroup, cursor: string) {
    if (paging.current && !paging.current.signal.aborted) return
    const controller = new AbortController()
    paging.current = controller
    setLoadingMore(group)
    const version = ++mutation.current
    try {
      const page = await getOperations(
        controller.signal,
        scope,
        {},
        undefined,
        { group, cursor },
      )
      if (controller.signal.aborted) return
      const limits = boardLimits.get(scope) ?? {}
      const limit = (limits[group] ?? operationsPageSize) + page.tasks.length
      boardLimits.set(scope, { ...limits, [group]: limit })
      if (version === mutation.current) {
        const visible = new Set(tasks.map((task) => task.id))
        loadedTaskFocus.current = page.tasks.find(
          (task) => !visible.has(task.id),
        )?.id
        setTasks((current) => {
          const ids = new Set(current.map((task) => task.id))
          return [...current, ...page.tasks.filter((task) => !ids.has(task.id))]
        })
        setOverview(
          (current) =>
            current && {
              ...current,
              cursors: { ...current.cursors, [group]: page.cursors?.[group] },
            },
        )
      }
      setReload((value) => value + 1)
    } catch (cause) {
      if (!controller.signal.aborted)
        setSyncError(
          cause instanceof Error ? cause.message : 'Could not load more tasks.',
        )
    } finally {
      if (paging.current === controller) {
        paging.current = null
        setLoadingMore(null)
      }
    }
  }

  useEffect(() => {
    const id = loadedTaskFocus.current
    if (!id) return
    loadedTaskFocus.current = undefined
    const focused = document.activeElement
    if (focused === document.body || focused?.matches('[data-load-more-tasks]'))
      document
        .querySelector<HTMLElement>(`.task-title-button[data-task-id="${id}"]`)
        ?.focus()
  }, [tasks])

  useEffect(() => {
    const id = restoreTaskFocus.current
    if (!id || !currentScope) return
    const previous = tasks.find((task) => task.id === id)
    restoreTaskFocus.current = undefined
    if (!previous) return
    if (previous.operations?.group === 'done') setFolded(false)
    if (window.matchMedia('(max-width: 760px)').matches)
      setMobileColumn(previous.operations?.group ?? 'backlog')
    requestAnimationFrame(() => {
      if (
        document.activeElement === document.body ||
        document.activeElement?.matches('main')
      ) {
        document
          .querySelector<HTMLElement>(
            `.task-title-button[data-task-id="${id}"]`,
          )
          ?.focus()
      }
    })
  }, [currentScope, tasks])

  function openComposer(issue?: GitHubIssue) {
    if (draft.fresh) {
      const project =
        projects.find((item) => item.id === draft.project?.id) ?? draft.project
      if (scope) prefill(scopedProject ?? null)
      else if (project && !isActiveProject(project)) prefill(null)
    }
    composerTrigger.current = issue
      ? githubPickerButton.current
      : newTaskButton.current
    setComposer({ kind: 'create', issue })
  }

  useEffect(() => {
    if (createRequested && !taskCreationDisabled && !composer) {
      newTaskButton.current?.click()
      onCreateHandled()
    }
  }, [createRequested, taskCreationDisabled, composer, onCreateHandled])
  function importIssue(issue: GitHubIssue, target: string) {
    setGitHubPickerOpen(false)
    openComposer(issue)
    prefill(projects.find((item) => item.id === target) ?? null)
  }

  useLayoutEffect(() => {
    if (composer || composerTrigger.current === undefined) return
    const trigger = composerTrigger.current
    composerTrigger.current = undefined
    if (document.activeElement !== document.body) return
    if (trigger?.isConnected) trigger.focus()
    if (document.activeElement === document.body) newTaskButton.current?.focus()
  }, [composer])

  function closeComposer() {
    setComposer(null)
  }

  function saveComposer(task: Task) {
    if (composer?.kind === 'edit') {
      updateTask(task)
      setAnnouncement(`Saved changes to ${task.title}.`)
    } else {
      mutation.current++
      if (!scope || (task.project?.id ?? 'none') === scope) {
        setTasks((current) => [task, ...current])
        setMobileColumn('backlog')
      }
      setReload((value) => value + 1)
      setAnnouncement(`Added ${task.title} to the backlog.`)
    }
  }

  async function reviewWaiting() {
    if (!overview?.cursors?.needs_you) {
      if (waiting[0]) navigateTo(workspaceUrl(waiting[0].id, scope, null, true))
      return
    }
    reviewRequest.current?.abort()
    const controller = new AbortController()
    reviewRequest.current = controller
    try {
      const queue = await loadWaitingTasks(controller.signal, scope)
      if (!controller.signal.aborted && queue[0])
        navigateTo(workspaceUrl(queue[0].id, scope, null, true))
    } catch (cause) {
      if (!controller.signal.aborted)
        setSyncError(
          cause instanceof Error
            ? cause.message
            : 'Could not load waiting tasks.',
        )
    }
  }

  return (
    <>
      <div className="operations-redesign">
        <header className="operations-heading">
          <div>
            <h1>
              {scopedProject?.name ??
                (scope === 'none' ? 'No project' : 'Operations')}
            </h1>
            {overview && currentScope && (
              <p className="operations-counts" role="status">
                {running} running · {queued} queued ·{' '}
                <strong>{waitingTotal} need you</strong>
              </p>
            )}
          </div>
          <div className="operations-task-actions">
            <div className="board-view" aria-label="Board view">
              <button
                className="button"
                aria-pressed={view === 'board'}
                onClick={() => setView('board')}
              >
                Board
              </button>
              <button
                className="button"
                aria-pressed={view === 'list'}
                onClick={() => setView('list')}
              >
                List
              </button>
            </div>

            <button
              type="button"
              className="button button-secondary"
              aria-label="GitHub"
              ref={githubPickerButton}
              onClick={() => {
                setGitHubPickerOpen(true)
              }}
              disabled={taskCreationDisabled}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M12 .75a11.25 11.25 0 0 0-3.56 21.92c.56.1.77-.24.77-.54v-2.1c-3.13.68-3.79-1.33-3.79-1.33-.51-1.3-1.25-1.65-1.25-1.65-1.02-.7.08-.69.08-.69 1.13.08 1.73 1.16 1.73 1.16 1 1.72 2.64 1.22 3.28.93.1-.73.4-1.22.71-1.5-2.5-.29-5.13-1.25-5.13-5.56 0-1.23.44-2.23 1.16-3.02-.12-.28-.5-1.43.11-2.98 0 0 .95-.3 3.1 1.15a10.8 10.8 0 0 1 5.63 0c2.15-1.46 3.09-1.15 3.09-1.15.61 1.55.23 2.7.11 2.98.72.79 1.16 1.8 1.16 3.02 0 4.32-2.63 5.27-5.14 5.55.4.35.76 1.03.76 2.08v3.1c0 .3.2.65.78.54A11.25 11.25 0 0 0 12 .75Z" />
              </svg>
              <span className="github-label">GitHub</span>
            </button>
            <button
              type="button"
              className="button button-secondary new-task-button"
              aria-busy={loading}
              ref={newTaskButton}
              onClick={() => openComposer()}
              disabled={taskCreationDisabled}
            >
              <span aria-hidden="true">+</span> New Task
            </button>
            {currentScope && waitingTotal > 0 && (
              <button
                className="button button-primary waiting-entry"
                onClick={() => void reviewWaiting()}
              >
                Review {waitingTotal} waiting <span aria-hidden="true">→</span>
              </button>
            )}
          </div>
        </header>
        {scopedProject && (
          <CloneStatus
            clone={clones.find((clone) => clone.project_id === scope)}
            disabled={overview?.read_only}
          />
        )}
        {invalidScope && (
          <p className="feedback feedback-warning" role="status">
            This project is unavailable.{' '}
            <a
              href="/"
              onClick={(event) => {
                event.preventDefault()
                navigateTo('/')
              }}
            >
              Show all projects
            </a>
          </p>
        )}
        {overview?.read_only && (
          <p className="feedback feedback-warning" role="status">
            Read-only demo: 40 fictional tasks. Agent execution and changes are
            disabled; queued and running records are simulated.
          </p>
        )}
        {routing && !routing.worker.available && !overview?.read_only && (
          <p className="feedback feedback-warning worker-notice" role="status">
            Agent worker is offline. Queued runs will start when Torchbearer’s
            launcher is running.
          </p>
        )}
        {startError && (
          <div className="feedback feedback-error" role="alert">
            {startError}
            <button
              className="button button-link"
              onClick={() => setStartError('')}
            >
              Dismiss
            </button>
          </div>
        )}
        {syncError && (
          <p role="alert" className="feedback feedback-error form-error">
            {syncError} The board will retry automatically.
          </p>
        )}
        {currentScope && !invalidScope && (
          <div className="board-toolbar">
            <div className="board-mobile-tabs" aria-label="Board columns">
              {[columns[2], columns[1], columns[0], columns[3]].map(
                (column) => (
                  <button
                    className="button button-quiet"
                    key={column.id}
                    aria-pressed={mobileColumn === column.id}
                    onClick={() => setMobileColumn(column.id)}
                  >
                    {column.title}{' '}
                    <span>
                      {column.id === 'needs_you'
                        ? waitingTotal
                        : overview?.counts[column.id]}
                    </span>
                  </button>
                ),
              )}
            </div>
          </div>
        )}
        <div
          data-view={view}
          data-done-folded={folded && view === 'board'}
          data-mobile-column={mobileColumn}
          className="operations-board-panel"
          hidden={(overview !== null && !currentScope) || invalidScope}
        >
          <div
            className="board-scroll"
            role="region"
            aria-label="Operations columns"
            tabIndex={0}
          >
            {view === 'list' && (
              <div className="list-head" aria-hidden="true">
                {[
                  'Task',
                  'Project',
                  'Agent',
                  'Workflow',
                  'Next action',
                  'Time',
                ].map((label) => (
                  <span key={label}>{label}</span>
                ))}
              </div>
            )}
            <div className="kanban-board operations-board">
              {columns.map((column) => {
                const group = tasks.filter(
                  (task) => (task.operations?.group ?? 'backlog') === column.id,
                )
                const columnTasks =
                  column.id === 'backlog'
                    ? backlog
                    : column.id === 'needs_you'
                      ? [...waitingTasks(group), ...group.filter(isSnoozed)]
                      : column.id === 'active'
                        ? group.toSorted(
                            (a, b) =>
                              (a.operations?.queue_position ?? 0) -
                              (b.operations?.queue_position ?? 0),
                          )
                        : group
                const isBacklog = column.id === 'backlog'
                const total = overview?.counts[column.id] ?? columnTasks.length
                const cursor = overview?.cursors?.[column.id]
                return (
                  <section
                    className="workflow-column"
                    data-stage={column.id}
                    key={column.id}
                    aria-labelledby={`${column.id}-heading`}
                    aria-busy={isBacklog && loading}
                  >
                    <div className="column-heading">
                      <h2 id={`${column.id}-heading`}>
                        <span className="status-dot" aria-hidden="true" />
                        {column.title}
                      </h2>
                      <span
                        className="badge task-count"
                        aria-label={`${total} ${column.title} tasks`}
                      >
                        {total}
                      </span>
                      {column.id === 'done' && view === 'board' && (
                        <button
                          type="button"
                          className="button button-quiet fold-done"
                          aria-label={folded ? 'Expand Done' : 'Collapse Done'}
                          aria-expanded={!folded}
                          onClick={() => setFolded(!folded)}
                        >
                          {folded ? '+' : '−'}
                        </button>
                      )}
                    </div>
                    <p className="sr-only">{column.description}</p>
                    {isBacklog && loading ? (
                      <p className="state-message" role="status">
                        Loading your tasks…
                      </p>
                    ) : isBacklog && loadError ? (
                      <div
                        className="feedback feedback-error error-state"
                        role="alert"
                      >
                        <p>{loadError}</p>
                        <button
                          className="button button-link"
                          onClick={() => {
                            setLoading(true)
                            setLoadError('')
                            setReload((value) => value + 1)
                          }}
                        >
                          Try again
                        </button>
                      </div>
                    ) : columnTasks.length === 0 ? (
                      <p className="column-empty-state">No tasks yet.</p>
                    ) : (
                      <ul className="task-list">
                        {columnTasks.map((task) => (
                          <li key={task.id}>
                            <article
                              className="task-tile surface"
                              aria-label={task.title}
                              data-attention={
                                isSnoozed(task)
                                  ? ''
                                  : task.latest_run?.state === 'failed'
                                    ? 'failed'
                                    : column.id === 'needs_you'
                                      ? 'waiting'
                                      : ''
                              }
                            >
                              <a
                                className="task-title-button"
                                data-task-id={task.id}
                                {...cardProps(task)}
                                href={workspaceUrl(
                                  task.id,
                                  scope,
                                  null,
                                  column.id === 'needs_you' && !isSnoozed(task),
                                )}
                                aria-label={`Open ${task.title}`}
                                onClick={(event) => {
                                  if (
                                    event.metaKey ||
                                    event.ctrlKey ||
                                    event.shiftKey ||
                                    event.altKey
                                  )
                                    return
                                  event.preventDefault()
                                  navigateTo(event.currentTarget.href)
                                }}
                              >
                                <div className="tile-meta">
                                  <div className="tile-project">
                                    {task.project && (
                                      <ProjectIcon project={task.project} />
                                    )}
                                    <span>
                                      {task.project?.name ||
                                        task.github_repository ||
                                        'No project'}
                                      {task.project?.removed &&
                                        ' · Removed project'}
                                    </span>
                                    {task.github_issue_number && (
                                      <small>#{task.github_issue_number}</small>
                                    )}
                                  </div>
                                  <TaskAgent task={task} routing={routing} />
                                </div>
                                <div className="tile-workflow">
                                  <h3>{task.title}</h3>
                                  <p className="tile-workflow-name">
                                    {task.workflow_snapshot?.name ??
                                      task.operations?.workflow_name ??
                                      'Engineering workflow'}
                                  </p>
                                  <TaskRoute task={task} />
                                </div>
                                <div className="tile-state">
                                  <span className="tile-next">
                                    {nextAction(task)}
                                  </span>
                                  <time
                                    dateTime={
                                      task.operations?.since ?? task.updated_at
                                    }
                                  >
                                    {elapsedSince(
                                      task.operations?.since ?? task.updated_at,
                                      task.operations?.running &&
                                        column.id === 'active',
                                    )}
                                  </time>
                                </div>
                              </a>
                            </article>
                          </li>
                        ))}
                      </ul>
                    )}
                    {cursor && (
                      <button
                        type="button"
                        className="button button-link"
                        disabled={Boolean(loadingMore)}
                        data-load-more-tasks
                        aria-label={`Load more ${column.title} tasks`}
                        onClick={() => void loadMore(column.id, cursor)}
                      >
                        {loadingMore === column.id ? 'Loading…' : 'Load more'}
                      </button>
                    )}
                    {column.id === 'active' &&
                      capacity &&
                      workerOverview?.worker.available && (
                        <p className="worker-capacity">
                          {inUse >= capacity
                            ? 'Worker at capacity · '
                            : 'Worker · '}
                          {inUse} of {capacity}{' '}
                          {capacity === 1 ? 'slot' : 'slots'}{' '}
                          <a
                            href="/settings?section=agents"
                            onClick={(event) => {
                              event.preventDefault()
                              navigateTo(event.currentTarget.href)
                            }}
                          >
                            Manage
                          </a>
                        </p>
                      )}
                  </section>
                )
              })}
            </div>
          </div>
        </div>
      </div>
      {githubPickerOpen && (
        <GitHubIssuePicker
          scope={scope}
          onAdded={saveComposer}
          onDismiss={() => {
            setGitHubPickerOpen(false)
            requestAnimationFrame(() => githubPickerButton.current?.focus())
          }}
          onSelect={importIssue}
        />
      )}
      {composer && (
        <TaskComposer
          onStartError={setStartError}
          scope={scope}
          onImport={() => {
            setComposer(null)
            setGitHubPickerOpen(true)
          }}
          mode={composer}
          routing={routing}
          repositories={repositories}
          onClose={closeComposer}
          onSave={saveComposer}
          onProjectChange={(updated) => {
            mutation.current++
            setTasks((current) =>
              current.map((task) =>
                task.project?.id === updated.id
                  ? { ...task, project: updated }
                  : task,
              ),
            )
          }}
        />
      )}
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </>
  )
}
