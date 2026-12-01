import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  agentLabel,
  cancelRun,
  getTaskFlowUpdate,
  getWorkspace,
  getWorkspaceFingerprint,
  performAction,
  updateTaskSettings,
} from './api'
import type {
  Repository,
  Routing,
  TaskFlowData,
  RunState,
  Task,
  TaskAction,
  WorkspaceChanges,
} from './api'
import { useProjectReadiness } from '../projects/useProjectReadiness'
import { RepositoryPicker } from './RepositoryPicker'
import { TaskRoutingEditor } from './TaskRouting'
import { WorkflowConversation } from './WorkflowConversation'
import { taskStageLabel } from './workflowLabels'
import { TaskFlow } from './TaskFlow'
import { DecisionInspector } from './DecisionInspector'
import { TaskWorkflowEditor } from './WorkflowChoice'
import { TaskBrowserPane } from './TaskBrowserPane'
import { BrowserDivider } from './BrowserDivider'
import type { BrowserAnnotation } from './browserApi'

const taskTabs = [
  { id: 'workspace', label: 'Workspace' },
  { id: 'changes', label: 'Changes' },
] as const

const states: Record<RunState, string> = {
  queued: 'Queued',
  running: 'Running',
  succeeded: 'Awaiting review',
  blocked: 'Blocked',
  failed: 'Failed',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
}
const isActive = (task: Task) =>
  task.latest_run?.state === 'queued' || task.latest_run?.state === 'running'

export function CardWorkflow({
  task,
  expanded,
  repositories,
  routing,
  onTask,
  onReview,
}: {
  task: Task
  expanded: boolean
  repositories: Repository[]
  routing: Routing | null
  onTask: (task: Task) => void
  onReview: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = task.latest_run
  const readiness = useProjectReadiness(
    task.project?.id,
    expanded && task.status === 'backlog' && !run,
  )
  const canExecute = readiness
    ? readiness.state === 'ready'
    : Boolean(task.repository)
  const repository = repositories.find((item) => item.id === task.repository)
  async function change(operation: () => Promise<Task>) {
    setBusy(true)
    setError('')
    try {
      onTask(await operation())
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not update task.',
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="card-workflow">
      <p className="workflow-hint">
        {routing?.approaches.find((mode) => mode.id === task.routing_mode)
          ?.label ?? 'Routing needed'}
        {task.frontier_agent
          ? ` - ${agentLabel(task.frontier_agent, routing)}`
          : ''}
      </p>
      {(task.workspace_mode === 'local' || task.base_branch) && (
        <p className="workflow-hint">
          {task.workspace_mode === 'local'
            ? 'Local checkout'
            : `New worktree from ${task.base_branch}`}
        </p>
      )}
      {task.status === 'backlog' ? (
        <>
          <button
            type="button"
            className="button button-secondary step-button"
            disabled={
              busy ||
              isActive(task) ||
              !canExecute ||
              !task.routing_mode ||
              Boolean(run && run.state !== 'succeeded')
            }
            onClick={() => void change(() => performAction(task, 'start'))}
          >
            {busy ? 'Starting…' : 'Start planning'}
          </button>
          {!run ? (
            <>
              <button
                type="button"
                className="button button-quiet step-button"
                disabled={busy || !canExecute || !task.routing_mode}
                onClick={() =>
                  void change(async () => {
                    const updated = await performAction(task, 'refine')
                    onReview()
                    return updated
                  })
                }
              >
                Refine task
              </button>
              <p className="workflow-hint">
                Optional: clarify the goal first. Starting refinement fixes this
                task's project and agent choices.
              </p>
            </>
          ) : (
            <>
              <p className={`run-state state-${run.state}`}>
                Refinement:{' '}
                {run.state === 'succeeded'
                  ? 'Ready to plan'
                  : states[run.state]}
              </p>
              <button
                className="button button-secondary step-button"
                onClick={onReview}
              >
                View refinement
              </button>
            </>
          )}
          {!task.routing_mode && (
            <p className="workflow-hint">
              Open the task title to choose routing.
            </p>
          )}
          {!canExecute && (
            <p className="workflow-hint">
              {readiness?.message ??
                'Open the task title to choose a repository.'}
            </p>
          )}
        </>
      ) : (
        <>
          <p className="repository-name" title={repository?.path}>
            {repository?.name}
          </p>
          <p
            className={`run-state state-${task.completed_at ? 'approved' : run?.state}`}
          >
            {task.completed_at
              ? 'Approved'
              : task.status === 'final_approval'
                ? 'Awaiting final approval'
                : run
                  ? states[run.state]
                  : 'Ready'}
            {run && (
              <span>
                {agentLabel(run.agent, routing)} · Run {run.sequence}
              </span>
            )}
          </p>
          {run?.error && (
            <p className="feedback feedback-error form-error">{run.error}</p>
          )}
          <button
            type="button"
            className="button button-secondary step-button"
            onClick={onReview}
          >
            {task.completed_at
              ? 'View history'
              : isActive(task)
                ? 'View run'
                : 'Review step'}
          </button>
        </>
      )}
      {error && (
        <p role="alert" className="feedback feedback-error form-error">
          {error}
        </p>
      )}
    </div>
  )
}

export function TaskSettingsDialog({
  task,
  repositories,
  routing,
  onTask,
  onAdded,
  onClose,
}: {
  task: Task
  repositories: Repository[]
  routing: Routing | null
  onTask: (task: Task) => void
  onAdded: (repository: Repository) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const previous = document.activeElement
    dialog.current?.showModal()
    closeButton.current?.focus()
    return () => {
      if (previous instanceof HTMLElement) previous.focus()
    }
  }, [])

  async function chooseRepository(id: string) {
    if (!id) return
    setBusy(true)
    setError('')
    try {
      onTask(await updateTaskSettings(task, { repository: id }))
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not update task.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="surface surface-overlay task-dialog"
      aria-labelledby="task-settings-heading"
      onClose={onClose}
    >
      <div className="dialog-heading">
        <div>
          <p className="eyebrow">Task settings</p>
          <h2 id="task-settings-heading">{task.title}</h2>
        </div>
        <button
          ref={closeButton}
          type="button"
          className="button button-quiet button-icon close-dialog-button"
          aria-label="Close task settings"
          onClick={() => dialog.current?.close()}
        >
          ×
        </button>
      </div>
      <TaskRoutingEditor
        key={`${task.id}:${task.routing_mode}:${task.frontier_agent}`}
        task={task}
        routing={routing}
        disabled={busy || Boolean(task.latest_run)}
        onTask={onTask}
      />
      <TaskWorkflowEditor task={task} onTask={onTask} />
      <RepositoryPicker
        repositories={repositories}
        value={task.repository ?? ''}
        onChange={(id) => void chooseRepository(id)}
        onAdded={onAdded}
        disabled={busy || Boolean(task.latest_run) || !task.routing_mode}
      />
      {error && (
        <p role="alert" className="feedback feedback-error form-error">
          {error}
        </p>
      )}
    </dialog>
  )
}

export function WorkflowDialog({
  task,
  onTask,
  onClose,
  routing,
  refreshToken,
  selectedRunId,
  onInspectRun,
}: {
  task: Task
  onTask: (task: Task) => void
  onClose: () => void
  routing: Routing | null
  refreshToken?: string
  selectedRunId?: string | null
  onInspectRun?: (id: string | null) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const [history, setHistory] = useState<TaskFlowData | null>(null)
  const flowEtag = useRef<string | undefined>(undefined)
  const workspaceCache = useRef<WorkspaceChanges | null>(null)
  const diffFingerprint = useRef<string | null>(null)
  const [workspace, setWorkspace] = useState<WorkspaceChanges | null>(null)
  const [workspaceError, setWorkspaceError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const [tab, setTab] = useState<(typeof taskTabs)[number]['id']>('workspace')
  const [browserOpen, setBrowserOpen] = useState(false)
  const browserToggle = useRef<HTMLButtonElement>(null)
  const [browserSplit, setBrowserSplit] = useState(45)
  const [browserPopup, setBrowserPopup] = useState<Window | null>(null)
  const browserDocked = browserOpen && tab === 'workspace' && !browserPopup
  const changeBrowserPopup = useCallback((popup: Window | null) => {
    setBrowserPopup(popup)
    if (!popup) {
      setBrowserOpen(true)
      setTab('workspace')
    }
  }, [])
  const [inspectorOpen, setInspectorOpen] = useState(
    () => window.matchMedia('(min-width: 1101px)').matches,
  )
  const [flowOpen, setFlowOpen] = useState(
    () => window.matchMedia('(min-width: 1101px)').matches,
  )
  const [focusComposer, setFocusComposer] = useState(0)
  const [browserAnnotations, setBrowserAnnotations] = useState<
    BrowserAnnotation[]
  >([])
  const [localInspectedRunId, setLocalInspectedRunId] = useState<string | null>(
    null,
  )
  const inspectedRunId =
    selectedRunId === undefined ? localInspectedRunId : selectedRunId
  const setInspectedRunId = onInspectRun ?? setLocalInspectedRunId
  const acting = useRef(false)
  const run = history?.runs.find((item) => item.id === task.latest_run?.id)
  const active = isActive(task)
  const reviewCurrent = Boolean(
    run?.review_fingerprint &&
    workspace?.fingerprint === run.review_fingerprint,
  )
  const canApprove = Boolean(
    run &&
    task.routing_mode &&
    run.state === 'succeeded' &&
    run.result.outcome === 'complete' &&
    reviewCurrent &&
    !active &&
    !task.completed_at &&
    !loadError &&
    !history?.read_only &&
    history?.revision === task.revision &&
    history?.latest_run_id === task.latest_run?.id,
  )
  const next = task.status === 'backlog' ? 'plan' : task.next_stage
  const missingAgent =
    next &&
    next !== 'final_approval' &&
    (!task.stage_agents[next] ||
      routing?.agents.find((agent) => agent.id === task.stage_agents[next])
        ?.available === false)

  useEffect(() => {
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    return () => {
      previous?.focus()
    }
  }, [])

  useEffect(() => {
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    dialog.current?.showModal()
    closeButton.current?.focus()
    return () => {
      document.body.style.overflow = overflow
    }
  }, [])

  useEffect(() => {
    const media = window.matchMedia('(min-width: 1101px)')
    function resize() {
      setInspectorOpen(media.matches)
      setFlowOpen(media.matches)
    }
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const update = await getTaskFlowUpdate(
          task.id,
          controller.signal,
          flowEtag.current,
        )
        if (controller.signal.aborted) return
        flowEtag.current = update.etag ?? undefined
        if (update.data) {
          setHistory(update.data)
          if (update.data.revision > task.revision) onTask(update.data.task)
        }
        setLoadError('')
        if (task.workspace_path && !active) {
          try {
            const current = await getWorkspaceFingerprint(
              task.id,
              controller.signal,
            )
            if (controller.signal.aborted) return
            let snapshot = workspaceCache.current
            if (!snapshot || snapshot.fingerprint !== current.fingerprint) {
              snapshot = {
                preview_loaded: false,
                fingerprint: current.fingerprint,
                diff: '',
                truncated: false,
              }
              diffFingerprint.current = null
            }
            if (
              tab === 'changes' &&
              diffFingerprint.current !== current.fingerprint
            ) {
              snapshot = await getWorkspace(task.id, controller.signal)
              if (controller.signal.aborted) return
              diffFingerprint.current = snapshot.fingerprint
            }
            if (!controller.signal.aborted) {
              workspaceCache.current = snapshot
              setWorkspace(snapshot)
              setWorkspaceError('')
            }
          } catch (cause) {
            if (!controller.signal.aborted) {
              setWorkspace(null)
              setWorkspaceError(
                cause instanceof Error
                  ? cause.message
                  : 'Could not load code changes.',
              )
            }
          }
        } else {
          setWorkspace(null)
        }
      } catch (cause) {
        if (!controller.signal.aborted)
          setLoadError(
            cause instanceof Error ? cause.message : 'Could not load runs.',
          )
      } finally {
        if (!controller.signal.aborted)
          if (!refreshToken) timer = setTimeout(() => void load(), 2000)
      }
    }
    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [
    task.id,
    task.revision,
    onTask,
    refreshToken,
    task.latest_run?.id,
    task.latest_run?.state,
    task.workspace_path,
    active,
    reload,
    tab,
  ])

  async function act(action: TaskAction | 'cancel', message = '') {
    if (acting.current) return false
    acting.current = true
    setBusy(true)
    setError('')
    try {
      const updated =
        action === 'cancel'
          ? await cancelRun(task)
          : await performAction(task, action, run, message)
      onTask(updated)
      setReload((value) => value + 1)
      return true
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not update this task.',
      )
      setReload((value) => value + 1)
      return false
    } finally {
      acting.current = false
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="surface surface-overlay task-dialog workflow-dialog planning-dialog task-workspace-dialog"
      aria-labelledby="workflow-heading"
      onCancel={(event) => {
        if (busy) event.preventDefault()
      }}
      onClose={onClose}
    >
      <div className="dialog-heading">
        <div className="workspace-title">
          <p className="planning-context">
            <span>{task.project?.name || 'Task'}</span>
            <span aria-hidden="true">/</span>
            <span>{taskStageLabel(task, task.status)}</span>
          </p>
          <h2 id="workflow-heading">{task.title}</h2>
          <p
            className="workflow-hint workflow-header-hint"
            title={
              task.workflow_snapshot?.name ?? 'Legacy engineering workflow'
            }
          >
            {task.workflow_snapshot?.name ?? 'Legacy engineering workflow'}
          </p>
        </div>
        <div className="workspace-tabs">
          <div
            className="workspace-view-tabs"
            role="tablist"
            aria-label="Task views"
          >
            {taskTabs.map(({ id: view, label }, index) => (
              <button
                className="button button-quiet"
                type="button"
                role="tab"
                id={`task-${view}-tab`}
                aria-controls={`task-${view}-panel`}
                aria-selected={tab === view}
                tabIndex={tab === view ? 0 : -1}
                key={view}
                onClick={() => setTab(view)}
                onKeyDown={(event) => {
                  const last = taskTabs.length - 1
                  const target = {
                    ArrowLeft: index === 0 ? last : index - 1,
                    ArrowRight: index === last ? 0 : index + 1,
                    Home: 0,
                    End: last,
                  }[event.key]
                  if (target === undefined) return
                  event.preventDefault()
                  const next = taskTabs[target].id
                  setTab(next)
                  dialog.current
                    ?.querySelector<HTMLElement>(`#task-${next}-tab`)
                    ?.focus()
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            className="button button-quiet"
            type="button"
            aria-controls="task-browser-panel"
            ref={browserToggle}
            aria-pressed={browserDocked || Boolean(browserPopup)}
            onClick={() => {
              if (browserPopup && !browserPopup.closed) {
                browserPopup.focus()
              } else {
                setBrowserOpen(!browserDocked)
                setTab('workspace')
              }
            }}
          >
            <svg
              className="browser-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              aria-hidden="true"
            >
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <path d="M14 5v14" />
            </svg>
            Browser
          </button>
        </div>
        <button
          ref={closeButton}
          type="button"
          className="button button-quiet button-icon close-dialog-button"
          aria-label="Close task review"
          disabled={busy}
          onClick={() => dialog.current?.close()}
        >
          ×
        </button>
      </div>
      {!task.completed_at && !task.routing_mode && (
        <TaskRoutingEditor
          task={task}
          routing={routing}
          disabled={busy || active}
          onTask={onTask}
        />
      )}
      {loadError && (
        <p role="alert" className="feedback feedback-error form-error">
          {loadError}{' '}
          <button
            className="button button-link"
            onClick={() => setReload((value) => value + 1)}
          >
            Reload runs
          </button>
        </p>
      )}
      {!history && !loadError && <p role="status">Loading runs…</p>}
      <div
        className={`selected-task-layout${browserDocked ? ' browser-docked' : ''}`}
        style={{ '--browser-split': `${browserSplit}%` } as CSSProperties}
      >
        <div className="selected-task-content">
          <div
            hidden={tab !== 'changes'}
            role="tabpanel"
            id="task-changes-panel"
            aria-labelledby="task-changes-tab"
            className="workspace-changes"
          >
            <h3>Current workspace changes</h3>
            {workspaceError ? (
              <p role="alert">{workspaceError}</p>
            ) : workspace && workspace.preview_loaded !== false ? (
              <>
                <pre className="run-log">
                  {workspace.diff || 'No code changes.'}
                </pre>
                {workspace.truncated && (
                  <p>
                    Preview truncated. Review the full diff in the task
                    checkout.
                  </p>
                )}
              </>
            ) : (
              <p>
                {active
                  ? 'Changes are available after the current attempt finishes.'
                  : task.workspace_path
                    ? 'Loading code changes…'
                    : 'No task workspace is available.'}
              </p>
            )}
          </div>
          <div
            hidden={tab !== 'workspace'}
            role="tabpanel"
            id="task-workspace-panel"
            aria-labelledby="task-workspace-tab"
            className="workspace-main"
          >
            {history && (
              <details
                className="workspace-flow"
                open={flowOpen}
                onToggle={(event) => setFlowOpen(event.currentTarget.open)}
              >
                <summary>Workflow</summary>
                <TaskFlow
                  flow={history}
                  routing={routing}
                  onRun={(id) => {
                    setInspectedRunId(id)
                    setInspectorOpen(true)
                    if (browserDocked) setBrowserOpen(false)
                  }}
                />
              </details>
            )}
            {history && (
              <WorkflowConversation
                key={
                  task.id +
                  ':' +
                  task.status +
                  ':' +
                  (task.latest_run?.stage === 'retro' ? 'retro' : 'workflow')
                }
                showApproval={
                  browserDocked ||
                  !inspectorOpen ||
                  Boolean(inspectedRunId && inspectedRunId !== run?.id)
                }
                focusRequest={focusComposer}
                browserAnnotations={browserAnnotations}
                onRemoveBrowserAnnotation={(id) =>
                  setBrowserAnnotations((current) =>
                    current.filter((annotation) => annotation.id !== id),
                  )
                }
                onClearBrowserAnnotations={() => setBrowserAnnotations([])}
                task={task}
                history={history}
                run={run}
                routing={routing}
                active={active}
                busy={busy}
                error={inspectorOpen && !browserDocked ? '' : error}
                canApprove={canApprove && !missingAgent}
                approvalHint={
                  workspaceError ||
                  (!reviewCurrent
                    ? workspace
                      ? 'Workspace changes have made this result stale. Request a new reply before approving.'
                      : 'Checking the workspace before approval…'
                    : missingAgent
                      ? 'The agent for ' +
                        taskStageLabel(task, next!) +
                        ' must be configured and installed before continuing.'
                      : '')
                }
                onMessage={(action, message) => act(action, message)}
                onRetry={() =>
                  void act(
                    run?.stage === 'refine' || run?.stage === 'retro'
                      ? run.stage
                      : 'retry',
                  )
                }
                onStop={() => void act('cancel')}
                onRetrospective={() => void act('retro')}
                onApprove={() =>
                  void act(
                    task.status === 'backlog'
                      ? 'start'
                      : task.status === 'final_approval'
                        ? 'final_approve'
                        : 'approve',
                  )
                }
              />
            )}
          </div>
        </div>
        {browserDocked && (
          <BrowserDivider split={browserSplit} onResize={setBrowserSplit} />
        )}
        <TaskBrowserPane
          taskId={task.id}
          docked={browserDocked}
          popup={browserPopup}
          onPopupChange={changeBrowserPopup}
          onClose={() => {
            setBrowserOpen(false)
            browserToggle.current?.focus()
          }}
          readOnly={Boolean(history?.read_only || routing?.read_only)}
          canAnnotate={Boolean(
            history &&
            !history.read_only &&
            !busy &&
            (!task.completed_at || task.latest_run?.stage === 'retro'),
          )}
          onAttach={(annotation) => {
            setBrowserAnnotations((current) => [...current, annotation])
            setTab('workspace')
            if (browserPopup) window.focus()
            setFocusComposer((value) => value + 1)
          }}
        />
        {history && (
          <details
            className="workspace-inspector"
            hidden={browserDocked}
            open={inspectorOpen}
            onToggle={(event) => setInspectorOpen(event.currentTarget.open)}
          >
            <summary>Evidence &amp; actions</summary>
            <DecisionInspector
              task={task}
              history={history}
              onInspectRun={setInspectedRunId}
              run={
                history.runs.find((attempt) => attempt.id === inspectedRunId) ??
                run
              }
              routing={routing}
              historical={Boolean(inspectedRunId && inspectedRunId !== run?.id)}
              onLatest={() => setInspectedRunId(null)}
              canApprove={canApprove && !missingAgent}
              approvalHint={
                workspaceError ||
                (!reviewCurrent
                  ? 'Review is unavailable until the current workspace matches this result.'
                  : missingAgent
                    ? 'Install the next agent before continuing.'
                    : '')
              }
              busy={busy}
              actionsCurrent={
                !history.read_only &&
                !loadError &&
                history.revision === task.revision &&
                history.latest_run_id === task.latest_run?.id
              }
              onAction={(descriptor) => {
                if (
                  descriptor.action === 'settings' ||
                  descriptor.label === 'Answer question'
                ) {
                  setTab('workspace')
                  setInspectorOpen(
                    window.matchMedia('(min-width: 1101px)').matches,
                  )
                  setFocusComposer((value) => value + 1)
                } else void act(descriptor.action)
              }}
              error={error}
              onConversation={() => {
                setTab('workspace')
                setInspectorOpen(
                  window.matchMedia('(min-width: 1101px)').matches,
                )
                setFocusComposer((value) => value + 1)
              }}
              onApprove={() =>
                void act(
                  task.status === 'backlog'
                    ? 'start'
                    : task.status === 'final_approval'
                      ? 'final_approve'
                      : 'approve',
                )
              }
            />
          </details>
        )}
      </div>
    </dialog>
  )
}
