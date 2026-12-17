import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import {
  deleteTask,
  getOperations,
  getRouting,
  getTask,
  githubIssueUrl,
  listRepositories,
  operationsPageSize,
  reconcileOperations,
  watchOperations,
} from './api'
import type { ReactNode } from 'react'
import type {
  OperationsOverview,
  OperationsGroup,
  Repository,
  Routing,
  Task,
  TaskCard,
} from './api'
import { OperationsSummaryContext } from './operationsSummary'
import TaskRoute from './TaskRoute'
import { TaskAgent } from './TaskAgent'
import { canEditBacklogTask, taskCardStatus } from './taskCardStatus'
import TaskComposer from './TaskComposer'
import type { TaskComposerMode } from './TaskComposer'
import { CardWorkflow } from './CardWorkflow'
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

const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
})

// Keep loaded columns when returning from a task workspace.
const boardLimits = new Map<string, Partial<Record<OperationsGroup, number>>>()

function isFullTask(task: TaskCard): task is Task {
  return 'description' in task
}

function CardDetails({
  card,
  expanded,
  children,
}: {
  card: TaskCard
  expanded: boolean
  children: (task: Task) => ReactNode
}) {
  const [details, setDetails] = useState<Task>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const id = card.id
  const revision = card.revision
  const task = isFullTask(card) ? card : details
  const needsDetails = !task || task.revision < revision

  useEffect(() => {
    if (!expanded || !needsDetails) return
    const controller = new AbortController()
    void getTask(id, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return
        setDetails(result)
        setError('')
      },
      (cause) => {
        if (!controller.signal.aborted)
          setError(
            cause instanceof Error
              ? cause.message
              : 'Could not load task details.',
          )
      },
    )
    return () => controller.abort()
  }, [expanded, id, needsDetails, retry, revision])

  return (
    <>
      {expanded &&
        needsDetails &&
        (error ? (
          <div className="feedback feedback-error" role="alert">
            {error}{' '}
            <button
              type="button"
              className="button button-link"
              onClick={() => setRetry(retry + 1)}
            >
              Retry
            </button>
          </div>
        ) : (
          <p role="status">Loading task details…</p>
        ))}
      {task && children(task)}
    </>
  )
}

export default function Board({
  scope,
  expandedTasks,
  onToggleTask,
  returningTaskId,
}: {
  scope: string
  expandedTasks: Set<string>
  onToggleTask: (id: string) => void
  returningTaskId?: string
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
  const restoreTaskFocus = useRef(returningTaskId)
  const loadedTaskFocus = useRef<string>(undefined)
  const [routing, setRouting] = useState<Routing | null>(null)
  const [repositories, setRepositories] = useState<Repository[]>([])
  const [pendingTaskActions, setPendingTaskActions] = useState(
    new Set<string>(),
  )
  const composerTrigger = useRef<HTMLElement | null>(undefined)
  const openingTask = useRef<AbortController | null>(null)
  const [syncError, setSyncError] = useState('')
  const mutation = useRef(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [reload, setReload] = useState(0)
  const [githubPickerOpen, setGitHubPickerOpen] = useState(false)
  const [composer, setComposer] = useState<TaskComposerMode | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<{
    id: string
    message: string
  } | null>(null)
  const [announcement, setAnnouncement] = useState('')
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

  async function selectTask(task: TaskCard, trigger?: HTMLElement) {
    openingTask.current?.abort()
    if (!canEditBacklogTask(task) || overview?.read_only) {
      navigateTo(workspaceUrl(task.id, scope))
      return
    }
    const controller = new AbortController()
    openingTask.current = controller
    const latest = await getTask(task.id, controller.signal).catch((cause) => {
      if (isFullTask(task)) return task
      if (!controller.signal.aborted)
        setSyncError(
          cause instanceof Error ? cause.message : 'Could not open the task.',
        )
    })
    if (controller.signal.aborted) return
    openingTask.current = null
    if (!latest) return
    if (!canEditBacklogTask(latest)) {
      navigateTo(workspaceUrl(latest.id, scope))
      return
    }
    composerTrigger.current = trigger ?? null
    setComposer({ kind: 'edit', task: latest })
  }

  useEffect(() => () => openingTask.current?.abort(), [scope])
  useEffect(() => () => paging.current?.abort(), [scope])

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
    restoreTaskFocus.current = undefined
    if (
      document.activeElement === document.body ||
      document.activeElement?.matches('main')
    ) {
      document
        .querySelector<HTMLElement>(`.task-title-button[data-task-id="${id}"]`)
        ?.focus()
    }
  }, [currentScope])

  function openComposer(issue?: GitHubIssue) {
    openingTask.current?.abort()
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

  function importIssue(issue: GitHubIssue) {
    setGitHubPickerOpen(false)
    openComposer(issue)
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
      if (!scope || (task.project?.id ?? 'none') === scope)
        setTasks((current) => [task, ...current])
      setReload((value) => value + 1)
      setAnnouncement(`Added ${task.title} to the backlog.`)
    }
  }

  function setTaskActionPending(taskId: string, pending: boolean) {
    setPendingTaskActions((current) => {
      const next = new Set(current)
      if (pending) next.add(taskId)
      else next.delete(taskId)
      return next
    })
  }

  async function handleDelete(task: TaskCard) {
    if (!window.confirm(`Delete "${task.title}"? This cannot be undone.`))
      return
    setDeletingId(task.id)
    setDeleteError(null)
    setAnnouncement('')
    try {
      await deleteTask(task.id)
      mutation.current++
      setTasks((current) => current.filter((item) => item.id !== task.id))
      setReload((value) => value + 1)
      setAnnouncement(`Deleted ${task.title} from the backlog.`)
      newTaskButton.current?.focus()
    } catch (error) {
      setDeleteError({
        id: task.id,
        message:
          error instanceof Error
            ? error.message
            : 'Could not delete your task.',
      })
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <>
      <header className="operations-heading">
        <h1>
          {scopedProject?.name ??
            (scope === 'none' ? 'No project' : 'Operations')}
        </h1>
        <div className="operations-task-actions">
          <button
            type="button"
            className="button button-secondary"
            ref={githubPickerButton}
            onClick={() => {
              openingTask.current?.abort()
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
            GitHub
          </button>
          <button
            type="button"
            className="button button-primary new-task-button"
            aria-busy={loading}
            ref={newTaskButton}
            onClick={() => openComposer()}
            disabled={taskCreationDisabled}
          >
            <span aria-hidden="true">+</span> New Task
          </button>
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
      {overview && currentScope && (
        <p className="operations-counts" role="status">
          {overview.agents.reduce((total, agent) => total + agent.running, 0)}{' '}
          running ·{' '}
          {overview.agents.reduce((total, agent) => total + agent.queued, 0)}{' '}
          queued · {overview.counts.needs_you} need you
        </p>
      )}
      {routing && !routing.worker.available && !overview?.read_only && (
        <p className="feedback feedback-warning worker-notice" role="status">
          Agent worker is offline. Queued runs will start when Torchbearer’s
          launcher is running.
        </p>
      )}
      {syncError && (
        <p role="alert" className="feedback feedback-error form-error">
          {syncError} The board will retry automatically.
        </p>
      )}
      <div
        className="operations-board-panel"
        hidden={(overview !== null && !currentScope) || invalidScope}
      >
        <div
          className="board-scroll"
          role="region"
          aria-label="Operations columns"
          tabIndex={0}
        >
          <div className="kanban-board operations-board">
            {columns.map((column) => {
              const columnTasks = tasks.filter(
                (task) => (task.operations?.group ?? 'backlog') === column.id,
              )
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
                  </div>
                  <p className="workflow-hint column-description">
                    {column.description}
                  </p>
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
                            className="surface surface-raised task-card"
                            data-activity={
                              taskCardStatus(task).activity === 'running'
                                ? task.operations?.running
                                  ? 'running'
                                  : 'idle'
                                : taskCardStatus(task).activity
                            }
                            aria-label={task.title}
                            data-selected={
                              composer?.kind === 'edit' &&
                              composer.task.id === task.id
                            }
                          >
                            <div className="task-card-heading">
                              <p className="task-project">
                                <span title={task.project?.path}>
                                  {task.project?.name ??
                                    (task.github_repository || 'No project')}
                                  {task.project?.removed &&
                                    ' · Removed project'}
                                </span>
                                {task.github_repository &&
                                  task.github_issue_number && (
                                    <>
                                      {' '}
                                      <a
                                        className="task-issue-link"
                                        href={githubIssueUrl(
                                          task.github_repository,
                                          task.github_issue_number,
                                        )}
                                        target="_blank"
                                        rel="noreferrer"
                                        aria-label={`GitHub #${task.github_issue_number}`}
                                        title={task.github_repository}
                                      >
                                        #{task.github_issue_number}
                                      </a>
                                    </>
                                  )}
                              </p>
                              <TaskAgent task={task} routing={routing} />
                            </div>
                            <div className="task-card-title-row">
                              <h3>
                                <button
                                  type="button"
                                  className="task-title-button"
                                  data-task-id={task.id}
                                  aria-label={`Open ${task.title}`}
                                  disabled={pendingTaskActions.has(task.id)}
                                  onClick={(event) =>
                                    selectTask(task, event.currentTarget)
                                  }
                                >
                                  {task.title}
                                </button>
                              </h3>
                              <button
                                type="button"
                                className="button button-quiet button-icon task-collapse-button"
                                aria-label={`${expandedTasks.has(task.id) ? 'Collapse' : 'Expand'} ${task.title}`}
                                aria-expanded={expandedTasks.has(task.id)}
                                aria-controls={`task-details-${task.id}`}
                                onClick={() => onToggleTask(task.id)}
                              >
                                <svg
                                  viewBox="0 0 16 16"
                                  aria-hidden="true"
                                  focusable="false"
                                >
                                  <path d="m4 6 4 4 4-4" />
                                </svg>
                              </button>
                            </div>
                            <TaskRoute task={task} />
                            <div
                              className="task-card-details"
                              id={`task-details-${task.id}`}
                              hidden={!expandedTasks.has(task.id)}
                            >
                              <p className="task-workflow-label">
                                {task.workflow_snapshot?.name ??
                                  task.operations?.workflow_name ??
                                  'Engineering workflow'}
                              </p>
                              <p
                                className="task-operation-state"
                                data-group={task.operations?.group}
                              >
                                {task.operations?.stage_label && (
                                  <span>{task.operations.stage_label} · </span>
                                )}
                                {task.operations?.reason ??
                                  taskCardStatus(task).label}
                              </p>
                              <CardDetails
                                card={task}
                                expanded={expandedTasks.has(task.id)}
                              >
                                {(details) => (
                                  <>
                                    {details.description && (
                                      <p className="task-description">
                                        {details.description}
                                      </p>
                                    )}
                                    <fieldset
                                      className="demo-action-group"
                                      disabled={
                                        overview?.read_only ||
                                        details.revision < task.revision
                                      }
                                    >
                                      <CardWorkflow
                                        task={details}
                                        expanded={expandedTasks.has(task.id)}
                                        busy={pendingTaskActions.has(task.id)}
                                        repositories={repositories}
                                        routing={routing}
                                        onBusyChange={(busy) =>
                                          setTaskActionPending(task.id, busy)
                                        }
                                        onTask={updateTask}
                                        onReview={selectTask}
                                      />
                                    </fieldset>
                                  </>
                                )}
                              </CardDetails>
                              <footer className="task-footer">
                                <span>
                                  Added{' '}
                                  <time dateTime={task.created_at}>
                                    {dateFormat.format(
                                      new Date(task.created_at),
                                    )}
                                  </time>
                                </span>
                                {task.status === 'backlog' &&
                                  !task.latest_run && (
                                    <button
                                      type="button"
                                      className="button button-destructive button-icon delete-task-button"
                                      aria-busy={deletingId === task.id}
                                      aria-label={`Delete ${task.title}`}
                                      title={
                                        deletingId === task.id
                                          ? 'Deleting task…'
                                          : 'Delete task'
                                      }
                                      disabled={
                                        deletingId !== null ||
                                        overview?.read_only
                                      }
                                      onClick={() => handleDelete(task)}
                                    >
                                      <svg
                                        viewBox="0 0 24 24"
                                        aria-hidden="true"
                                        focusable="false"
                                      >
                                        <path d="M3 6h18M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M5 6l1 14a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-14M10 10v7M14 10v7" />
                                      </svg>
                                    </button>
                                  )}
                              </footer>
                              {deleteError?.id === task.id && (
                                <p
                                  className="feedback feedback-error form-error"
                                  role="alert"
                                >
                                  {deleteError.message}
                                </p>
                              )}
                            </div>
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
                </section>
              )
            })}
          </div>
        </div>
      </div>

      {githubPickerOpen && (
        <GitHubIssuePicker
          onDismiss={() => {
            setGitHubPickerOpen(false)
            requestAnimationFrame(() => githubPickerButton.current?.focus())
          }}
          onSelect={importIssue}
        />
      )}
      {composer && (
        <TaskComposer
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
