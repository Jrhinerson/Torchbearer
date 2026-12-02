import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  createTask,
  deleteTask,
  getRouting,
  listRepositories,
  getOperations,
} from './api'
import type { Repository, Routing, Task } from './api'
import type { OperationsOverview } from './api'
import { OperationsSummaryContext } from './operationsSummary'
import TaskRoute from './TaskRoute'
import { OperationsActivity } from './OperationsActivity'
import { WorkflowChoice } from './WorkflowChoice'
import { RoutingFields } from './TaskRouting'
import { TaskAgent } from './TaskAgent'
import { taskCardStatus } from './taskCardStatus'
import { CardWorkflow, TaskSettingsDialog } from './TaskWorkflow'
import { workspaceUrl } from './workspaceUrl'
import CloneStatus from '../projects/CloneStatus'
import ProjectPicker from '../projects/ProjectPicker'
import GitHubIssuePicker from './GitHubIssuePicker'
import type { GitHubIssue } from './GitHubIssuePicker'
import {
  getProjectBranches,
  isActiveProject,
  type ProjectBranches,
} from '../projects/api'
import { useProjects } from '../projects/projectState'
import { projectUrl } from '../projects/projectUrl'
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

function githubIssueUrl(repository: string, number: number) {
  const path = repository.split('/').map(encodeURIComponent).join('/')
  return `https://github.com/${path}/issues/${number}`
}

function opensTaskSettings(task: Task, readOnly?: boolean) {
  return task.status === 'backlog' && !task.latest_run && !readOnly
}

export default function Board({
  scope,
  view,
  expandedTasks,
  onToggleTask,
  returningTaskId,
}: {
  scope: string
  view: 'board' | 'activity'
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
  const { draft, update, reset, inherit, prefill, selectProject } =
    useTaskDraft()
  const { title, description } = draft
  const project =
    projects.find((item) => item.id === draft.project?.id) ?? draft.project
  const projectId = project?.id
  const cloneState = clones.find(
    (clone) => clone.project_id === projectId,
  )?.state
  const routingMode =
    draft.routingMode ?? project?.default_routing_mode ?? 'frontier'
  const frontier = draft.frontier ?? project?.default_frontier_agent ?? 'codex'
  const workType = draft.workType ?? project?.default_work_type ?? 'maintenance'
  const overridden = Boolean(
    draft.routingMode || draft.frontier || draft.workType,
  )
  const publishSummary = useContext(OperationsSummaryContext)
  const [overview, setOverview] = useState<OperationsOverview | null>(null)
  const [tasks, setTasks] = useState<Task[]>([])
  const restoreTaskFocus = useRef(returningTaskId)
  const [routing, setRouting] = useState<Routing | null>(null)
  const [repositories, setRepositories] = useState<Repository[]>([])
  const selectionTrigger = useRef<HTMLElement | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectedFallback, setSelectedFallback] = useState<Task | null>(null)
  const [syncError, setSyncError] = useState('')
  const mutation = useRef(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [reload, setReload] = useState(0)
  const [githubPickerOpen, setGitHubPickerOpen] = useState(false)
  const [issueDraft, setIssueDraft] = useState<GitHubIssue | null>(null)
  const [projectBusy, setProjectBusy] = useState(false)
  const [composerOpen, setComposerOpen] = useState(false)
  const [branchLookup, setBranchLookup] = useState<{
    projectId: string
    info?: ProjectBranches
  }>()
  const [workflowReady, setWorkflowReady] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<{
    id: string
    message: string
  } | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const titleInput = useRef<HTMLInputElement>(null)
  const newTaskButton = useRef<HTMLButtonElement>(null)
  const githubPickerButton = useRef<HTMLButtonElement>(null)
  const composer = useRef<HTMLDialogElement>(null)
  const selectedTask =
    tasks.find((task) => task.id === selectedId) ??
    (selectedFallback?.id === selectedId ? selectedFallback : undefined)
  const settingsTask =
    selectedTask && opensTaskSettings(selectedTask, overview?.read_only)
      ? selectedTask
      : undefined
  const formBusy = saving || projectBusy
  const branches =
    branchLookup?.projectId === projectId ? branchLookup?.info : undefined
  const localCheckout = draft.workspaceMode === 'local'
  const baseBranch = localCheckout ? '' : draft.baseBranch
  const branchUnavailable = Boolean(
    baseBranch && !branches?.branches.includes(baseBranch),
  )
  const workspaceReady =
    !projectId ||
    (localCheckout ? branches?.ready === true : !branchUnavailable)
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
      setTasks((current) =>
        current.map((item) =>
          item.id === task.id
            ? { ...task, operations: task.operations ?? item.operations }
            : item,
        ),
      )
      if (task.id === selectedId)
        setSelectedFallback((current) => ({
          ...task,
          operations: task.operations ?? current?.operations,
        }))
      setReload((value) => value + 1)
    },
    [selectedId],
  )

  function selectTask(task: Task) {
    if (!opensTaskSettings(task, overview?.read_only)) {
      navigateTo(workspaceUrl(task.id, scope))
      return
    }
    selectionTrigger.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    setSelectedFallback(task)
    setSelectedId(task.id)
  }

  function closeTask() {
    const id = selectedId
    const trigger = selectionTrigger.current
    setSelectedId(null)
    requestAnimationFrame(() => {
      if (trigger?.isConnected) trigger.focus()
      else if (id)
        document
          .querySelector<HTMLElement>(
            `.task-title-button[data-task-id="${id}"]`,
          )
          ?.focus()
    })
  }

  function repositoryAdded(added: Repository) {
    setRepositories((current) => [
      ...current.filter((item) => item.id !== added.id),
      added,
    ])
  }

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let initial = true
    async function refresh() {
      const version = mutation.current
      try {
        const [updated, configuration, registered] = await Promise.all([
          getOperations(controller.signal, '', knownScope ? scope : ''),
          initial ? getRouting(controller.signal) : Promise.resolve(null),
          initial ? listRepositories(controller.signal) : Promise.resolve(null),
        ])
        if (!controller.signal.aborted && version === mutation.current) {
          setTasks(updated.tasks)
          setSelectedFallback(
            (current) =>
              updated.tasks.find((task) => task.id === current?.id) ?? current,
          )
          setOverview(updated)
          publishSummary?.(updated)
          if (configuration) setRouting(configuration)
          else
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
        if (!controller.signal.aborted) {
          const message =
            cause instanceof Error
              ? cause.message
              : 'Could not refresh the board.'
          if (initial) setLoadError(message)
          else setSyncError(message)
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
          timer = setTimeout(() => void refresh(), 2000)
        }
      }
    }
    void refresh()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [reload, publishSummary, scope, knownScope])

  useEffect(() => {
    if (selectedTask && !settingsTask)
      navigateTo(workspaceUrl(selectedTask.id, scope))
  }, [selectedTask, settingsTask, scope])

  useEffect(() => {
    const id = restoreTaskFocus.current
    if (!id || !currentScope || view !== 'board') return
    restoreTaskFocus.current = undefined
    if (
      document.activeElement === document.body ||
      document.activeElement?.matches('main')
    ) {
      document
        .querySelector<HTMLElement>(`.task-title-button[data-task-id="${id}"]`)
        ?.focus()
    }
  }, [currentScope, view])

  useEffect(() => {
    if (!composerOpen || !projectId) return
    const controller = new AbortController()
    void getProjectBranches(projectId, controller.signal).then(
      (info) => {
        if (!controller.signal.aborted) setBranchLookup({ projectId, info })
      },
      () => {
        if (!controller.signal.aborted) setBranchLookup({ projectId })
      },
    )
    return () => controller.abort()
  }, [composerOpen, projectId, cloneState])

  function openComposer() {
    setSaveError('')
    if (draft.fresh) {
      if (scope) prefill(scopedProject ?? null)
      else if (project && !isActiveProject(project)) prefill(null)
    }
    composer.current?.showModal()
    setComposerOpen(true)
    titleInput.current?.focus()
  }

  function importIssue(issue: GitHubIssue) {
    setGitHubPickerOpen(false)
    setIssueDraft(issue)
    openComposer()
  }

  function closeComposer() {
    setComposerOpen(false)
    setBranchLookup(undefined)
    if (issueDraft) {
      setIssueDraft(null)
      githubPickerButton.current?.focus()
    } else {
      newTaskButton.current?.focus()
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (formBusy || !workflowReady || !workspaceReady) return
    setSaving(true)
    setSaveError('')
    setAnnouncement('')
    try {
      const task = await createTask({
        title: issueDraft?.title ?? title,
        description: issueDraft?.body ?? description,
        projectId: project?.id ?? null,
        routingMode: draft.routingMode ?? undefined,
        frontier:
          routingMode === 'local_only'
            ? undefined
            : (draft.frontier ?? undefined),
        workType: draft.workType ?? undefined,
        workspaceMode: projectId ? draft.workspaceMode : undefined,
        baseBranch: projectId ? baseBranch || undefined : undefined,
        githubIssue: issueDraft ?? undefined,
      })
      mutation.current++
      if (!scope || (task.project?.id ?? 'none') === scope)
        setTasks((current) => [task, ...current])
      setReload((value) => value + 1)
      if (!issueDraft) reset(project)
      setAnnouncement(`Added ${task.title} to the backlog.`)
      composer.current?.close()
    } catch (error) {
      setSaveError(
        error instanceof Error ? error.message : 'Could not save your task.',
      )
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete(task: Task) {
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
        <div
          className="operations-view-switch"
          role="tablist"
          aria-label="Operations views"
        >
          {(['board', 'activity'] as const).map((mode) => (
            <button
              className="button button-quiet"
              id={`operations-${mode}-tab`}
              aria-controls={`operations-${mode}-panel`}
              type="button"
              role="tab"
              aria-selected={view === mode}
              onClick={() => navigateTo(projectUrl(scope, mode))}
              key={mode}
            >
              {mode === 'board' ? 'Board' : 'Activity'}
            </button>
          ))}
        </div>
        <div className="operations-task-actions">
          <button
            type="button"
            className="button button-secondary"
            ref={githubPickerButton}
            onClick={() => setGitHubPickerOpen(true)}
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
            onClick={openComposer}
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
        hidden={
          view !== 'board' ||
          (overview !== null && !currentScope) ||
          invalidScope
        }
        id="operations-board-panel"
        role="tabpanel"
        aria-labelledby="operations-board-tab"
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
                      aria-label={`${columnTasks.length} ${column.title} tasks`}
                    >
                      {columnTasks.length}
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
                            data-selected={selectedId === task.id}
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
                                  onClick={() => selectTask(task)}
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
                                {task.operations?.workflow_name ??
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
                              {task.description && (
                                <p className="task-description">
                                  {task.description}
                                </p>
                              )}
                              <fieldset
                                className="demo-action-group"
                                disabled={overview?.read_only}
                              >
                                <CardWorkflow
                                  task={task}
                                  expanded={expandedTasks.has(task.id)}
                                  repositories={repositories}
                                  routing={routing}
                                  onTask={updateTask}
                                  onReview={selectTask}
                                />
                              </fieldset>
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
                </section>
              )
            })}
          </div>
        </div>
      </div>
      {view === 'activity' && !invalidScope && (
        <div
          id="operations-activity-panel"
          role="tabpanel"
          aria-labelledby="operations-activity-tab"
        >
          <OperationsActivity
            query=""
            project={scope}
            refreshToken={overview?.observed_at}
            onSelect={(taskId, runId) =>
              navigateTo(workspaceUrl(taskId, scope, runId))
            }
          />
        </div>
      )}

      {githubPickerOpen && (
        <GitHubIssuePicker
          onDismiss={() => {
            setGitHubPickerOpen(false)
            requestAnimationFrame(() => githubPickerButton.current?.focus())
          }}
          onSelect={importIssue}
        />
      )}
      <dialog
        ref={composer}
        className="surface surface-overlay task-dialog task-composer"
        aria-labelledby="new-task-heading"
        aria-describedby={issueDraft ? 'new-task-issue' : undefined}
        onCancel={(event) => {
          if (formBusy) event.preventDefault()
        }}
        onClose={closeComposer}
      >
        <div className="dialog-heading">
          <h2 id="new-task-heading">New task</h2>
          <button
            type="button"
            className="button button-quiet button-icon close-dialog-button"
            aria-label="Close new task"
            onClick={() => composer.current?.close()}
            disabled={formBusy}
          >
            ×
          </button>
        </div>
        <form
          className="task-composer-form"
          onSubmit={handleSubmit}
          aria-labelledby="new-task-heading"
        >
          <label className="field-label" htmlFor="task-title">
            Title <span className="required-mark">*</span>
          </label>
          <div className="task-composer-title">
            <input
              id="task-title"
              className="field"
              ref={titleInput}
              value={issueDraft?.title ?? title}
              onChange={(event) => {
                if (issueDraft)
                  setIssueDraft({ ...issueDraft, title: event.target.value })
                else update('title', event.target.value)
              }}
              placeholder="What needs to happen?"
              maxLength={200}
              required
              disabled={formBusy}
            />
            {issueDraft && (
              <a
                id="new-task-issue"
                className="button button-link"
                aria-label={`Open GitHub issue ${issueDraft.repository}#${issueDraft.number}`}
                href={githubIssueUrl(issueDraft.repository, issueDraft.number)}
                target="_blank"
                rel="noreferrer"
              >
                #{issueDraft.number}
              </a>
            )}
          </div>
          <div className="task-composer-body">
            <div className="task-composer-description">
              <label className="field-label" htmlFor="task-description">
                Description <span className="optional">optional</span>
              </label>
              <textarea
                id="task-description"
                className="field"
                value={issueDraft?.body ?? description}
                onChange={(event) => {
                  if (issueDraft)
                    setIssueDraft({ ...issueDraft, body: event.target.value })
                  else update('description', event.target.value)
                }}
                placeholder="Describe the goal, context, or a useful starting point."
                rows={8}
                maxLength={10000}
                disabled={formBusy}
              />
            </div>
            <section
              className="task-composer-details"
              aria-label="Task details"
            >
              <ProjectPicker
                selected={project}
                onSelect={(next) => {
                  if (next?.id !== projectId) setBranchLookup(undefined)
                  selectProject(next)
                }}
                disabled={formBusy}
                onBusyChange={setProjectBusy}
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
              {projectId && (
                <div className="task-workspace-fields">
                  <div>
                    <label
                      className="field-label"
                      htmlFor="task-workspace-mode"
                    >
                      Checkout
                    </label>
                    <select
                      id="task-workspace-mode"
                      className="field"
                      value={draft.workspaceMode}
                      onChange={(event) =>
                        update(
                          'workspaceMode',
                          event.target.value === 'local' ? 'local' : 'worktree',
                        )
                      }
                      disabled={formBusy}
                    >
                      <option value="worktree">New worktree</option>
                      <option value="local" disabled={!branches?.ready}>
                        Local checkout
                      </option>
                    </select>
                  </div>
                  {!localCheckout && (
                    <div>
                      <label className="field-label" htmlFor="task-base-branch">
                        Base branch
                      </label>
                      <select
                        id="task-base-branch"
                        className="field"
                        value={baseBranch}
                        onChange={(event) =>
                          update('baseBranch', event.target.value)
                        }
                        disabled={formBusy || (!branches?.ready && !baseBranch)}
                      >
                        <option value="">
                          {branches?.current_branch
                            ? `Current checkout (${branches.current_branch})`
                            : 'Current checkout (HEAD)'}
                        </option>
                        {branchUnavailable && (
                          <option value={baseBranch}>
                            {baseBranch} (unavailable)
                          </option>
                        )}
                        {branches?.branches.map((branch) => (
                          <option value={branch} key={branch}>
                            {branch}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {localCheckout && (
                    <p className="workflow-hint">
                      Agents work directly in the project folder, including
                      local changes. Current branch:{' '}
                      {branches?.current_branch ?? 'detached HEAD'}.
                    </p>
                  )}
                  {branchLookup?.projectId === projectId && !branches && (
                    <p className="workflow-hint" role="status">
                      Could not load local Git branches.
                    </p>
                  )}
                </div>
              )}
              {project && (
                <div className="project-default-hint">
                  <p className="workflow-hint">
                    {overridden
                      ? 'Changed fields override project defaults.'
                      : `Using task defaults for ${project.name}.`}
                  </p>
                  {overridden && (
                    <button
                      type="button"
                      className="button button-link"
                      disabled={formBusy}
                      onClick={inherit}
                    >
                      Use project defaults
                    </button>
                  )}
                </div>
              )}
              <RoutingFields
                mode={routingMode}
                frontier={frontier}
                routing={routing}
                disabled={formBusy}
                onMode={(value) => update('routingMode', value)}
                onFrontier={(value) => update('frontier', value)}
              />
              <WorkflowChoice
                value={workType}
                onChange={(value) => update('workType', value)}
                disabled={formBusy}
                onReady={setWorkflowReady}
              />
            </section>
          </div>
          {saveError && (
            <p className="feedback feedback-error form-error" role="alert">
              {saveError}
            </p>
          )}
          <div className="dialog-actions">
            <button
              type="button"
              className="button button-secondary"
              onClick={() => composer.current?.close()}
              disabled={formBusy}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="button button-primary"
              aria-busy={saving}
              disabled={formBusy || !workflowReady || !workspaceReady}
            >
              {saving ? 'Adding task…' : 'Add to backlog'}
              <span aria-hidden="true">↗</span>
            </button>
          </div>
        </form>
      </dialog>
      {settingsTask && (
        <TaskSettingsDialog
          key={settingsTask.id}
          task={settingsTask}
          repositories={repositories}
          routing={routing}
          onTask={updateTask}
          onAdded={repositoryAdded}
          onClose={closeTask}
        />
      )}
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </>
  )
}
