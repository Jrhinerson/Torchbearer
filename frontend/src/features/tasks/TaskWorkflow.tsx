import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { ApiError, ApiTimeoutError } from '../../lib/api'
import { navigateTo } from '../../lib/navigation'
import {
  agentLabel,
  cancelRun,
  getHistoricalRun,
  getOlderRuns,
  getRouting,
  getTask,
  getTaskFlowUpdate,
  getWorkspaceFingerprint,
  performAction,
  updateTaskSettings,
} from './api'
import type {
  Repository,
  Run,
  Routing,
  TaskFlowData,
  RunState,
  Task,
  TaskAction,
} from './api'
import { useProjectReadiness } from '../projects/useProjectReadiness'
import { TaskRoutingEditor } from './TaskRouting'
import { WorkflowConversation } from './WorkflowConversation'
import { useConversationEvents } from './useConversationEvents'
import { taskStageLabel } from './workflowLabels'
import { TaskFlow } from './TaskFlow'
import { DecisionInspector } from './DecisionInspector'
import { TaskBrowserPane } from './TaskBrowserPane'
import { BrowserDivider } from './BrowserDivider'
import type { BrowserAnnotation } from './browserApi'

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

async function taskUpdateError(
  cause: unknown,
  task: Task,
  onTask: (task: Task) => void,
) {
  if (!(cause instanceof ApiTimeoutError))
    return cause instanceof Error ? cause.message : 'Could not update the task.'
  try {
    onTask(await getTask(task.id, AbortSignal.timeout(5_000)))
    return 'The update timed out. Check the refreshed task before retrying.'
  } catch {
    return 'The update timed out and its status could not be checked. Refresh the task before retrying.'
  }
}

export function CardWorkflow({
  task,
  expanded,
  busy,
  repositories,
  routing,
  onBusyChange,
  onTask,
  onReview,
}: {
  task: Task
  expanded: boolean
  busy: boolean
  repositories: Repository[]
  routing: Routing | null
  onBusyChange: (busy: boolean) => void
  onTask: (task: Task) => void
  onReview: (task: Task) => void
}) {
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
    onBusyChange(true)
    setError('')
    try {
      onTask(await operation())
    } catch (cause) {
      setError(await taskUpdateError(cause, task, onTask))
    } finally {
      onBusyChange(false)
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
                    onReview(updated)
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
                onClick={() => onReview(task)}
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
                'Open the task title to choose a Git project.'}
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
            onClick={() => onReview(task)}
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

export function TaskWorkspacePage({
  taskId,
  boardUrl,
  selectedRunId,
}: {
  taskId: string
  boardUrl: string
  selectedRunId: string | null
}) {
  const [history, setHistory] = useState<TaskFlowData | null>(null)
  const archiveLoaded = useRef(false)
  const archiveRequest = useRef<AbortController | null>(null)
  const [archiveBusy, setArchiveBusy] = useState(false)
  const [archiveError, setArchiveError] = useState('')
  const [taskUpdate, setTaskUpdate] = useState<Task | null>(null)
  const [routing, setRouting] = useState<Routing | null>(null)
  const flowEtag = useRef<string | undefined>(undefined)
  const [workspaceResult, setWorkspaceResult] = useState<{
    revision: number
    fingerprint: string | null
    error: string
  } | null>(null)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const refreshConversation = useCallback(
    () => setReload((value) => value + 1),
    [],
  )
  const liveHistory = useConversationEvents(
    taskId,
    Boolean(history && !history.read_only),
    history,
    refreshConversation,
  )
  const [browserOpen, setBrowserOpen] = useState(false)
  const browserToggle = useRef<HTMLButtonElement>(null)
  const [browserSplit, setBrowserSplit] = useState(45)
  const [browserPopup, setBrowserPopup] = useState<Window | null>(null)
  const browserDocked = browserOpen && !browserPopup
  const changeBrowserPopup = useCallback((popup: Window | null) => {
    setBrowserPopup(popup)
    if (!popup) setBrowserOpen(true)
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
  const [inspectedRunId, setInspectedRunId] = useState(selectedRunId)
  const [inspectedRun, setInspectedRun] = useState<Run>()
  const [inspectError, setInspectError] = useState('')
  const selectedAttempt = history?.runs.find(
    (attempt) => attempt.id === inspectedRunId,
  )
  const acting = useRef(false)
  const task =
    taskUpdate && taskUpdate.revision > (history?.revision ?? -1)
      ? { ...taskUpdate, operations: history?.operations }
      : history?.task
  const active = Boolean(task && isActive(task))
  const workspacePath = task?.workspace_path
  const revision = task?.revision
  const currentWorkspace =
    !active && workspacePath && workspaceResult?.revision === revision
      ? workspaceResult
      : null
  const workspaceFingerprint = currentWorkspace?.fingerprint
  const workspaceError = currentWorkspace?.error ?? ''

  useEffect(() => () => archiveRequest.current?.abort(), [taskId])

  useEffect(() => {
    setInspectError('')
    if (!inspectedRunId || selectedAttempt) return
    const controller = new AbortController()
    void getHistoricalRun(taskId, inspectedRunId, controller.signal).then(
      (attempt) => {
        if (!controller.signal.aborted) setInspectedRun(attempt)
      },
      (cause) => {
        if (!controller.signal.aborted)
          setInspectError(
            cause instanceof Error
              ? cause.message
              : 'Could not load the attempt.',
          )
      },
    )
    return () => controller.abort()
  }, [taskId, inspectedRunId, selectedAttempt])

  async function loadOlderRuns() {
    const before = history?.older_before
    if (!before || archiveRequest.current) return false
    const previouslyVisible = history.runs
    const controller = new AbortController()
    archiveRequest.current = controller
    setArchiveBusy(true)
    setArchiveError('')
    try {
      const page = await getOlderRuns(taskId, before, controller.signal)
      if (controller.signal.aborted) return false
      archiveLoaded.current = true
      setHistory((current) => {
        if (!current) return current
        const byId = new Map(
          [...page.runs, ...previouslyVisible, ...current.runs].map(
            (attempt) => [attempt.id, attempt],
          ),
        )
        return {
          ...current,
          runs: [...byId.values()].sort(
            (left, right) => right.sequence - left.sequence,
          ),
          older_before: page.older_before,
        }
      })
      return page.runs.length > 0
    } catch (cause) {
      if (!controller.signal.aborted)
        setArchiveError(
          cause instanceof Error
            ? cause.message
            : 'Could not load older attempts.',
        )
      return false
    } finally {
      if (archiveRequest.current === controller) {
        archiveRequest.current = null
        if (!controller.signal.aborted) setArchiveBusy(false)
      }
    }
  }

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
      let missing = false
      const routingRequest = getRouting(controller.signal).then(
        (configuration) => {
          if (!controller.signal.aborted) setRouting(configuration)
        },
        () => {},
      )
      try {
        const update = await getTaskFlowUpdate(
          taskId,
          controller.signal,
          flowEtag.current,
        )
        if (controller.signal.aborted) return
        flowEtag.current = update.etag ?? undefined
        const fresh = update.data
        if (fresh)
          setHistory((current) => {
            if (!current) return fresh
            const previous = new Map(
              current.runs.map((attempt) => [attempt.id, attempt]),
            )
            const runs = fresh.runs.map((attempt) => {
              const prior = previous.get(attempt.id)
              previous.delete(attempt.id)
              return prior &&
                attempt.id !== fresh.latest_run_id &&
                prior.state === attempt.state &&
                prior.finished_at === attempt.finished_at
                ? prior
                : attempt
            })
            if (!archiveLoaded.current) return { ...fresh, runs }
            return {
              ...fresh,
              runs: [...runs, ...previous.values()],
              older_before: current.older_before,
            }
          })
        setLoadError('')
      } catch (cause) {
        if (controller.signal.aborted) return
        missing = cause instanceof ApiError && cause.status === 404
        if (missing) {
          flowEtag.current = undefined
          setHistory(null)
          setTaskUpdate(null)
        }
        setLoadError(
          missing
            ? 'Task not found.'
            : cause instanceof Error
              ? cause.message
              : 'Could not load the task workspace.',
        )
      } finally {
        await routingRequest
        if (!controller.signal.aborted && !missing)
          timer = setTimeout(() => void load(), 2000)
      }
    }
    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [taskId, reload])

  useEffect(() => {
    if (!workspacePath || revision === undefined || active) return
    const checkedRevision = revision
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      try {
        const { fingerprint } = await getWorkspaceFingerprint(
          taskId,
          controller.signal,
        )
        if (controller.signal.aborted) return
        setWorkspaceResult((current) =>
          current?.revision === checkedRevision &&
          current.fingerprint === fingerprint &&
          !current.error
            ? current
            : { revision: checkedRevision, fingerprint, error: '' },
        )
      } catch (cause) {
        if (!controller.signal.aborted) {
          setWorkspaceResult({
            revision: checkedRevision,
            fingerprint: null,
            error:
              cause instanceof Error
                ? cause.message
                : 'Could not verify the task workspace.',
          })
        }
      } finally {
        if (!controller.signal.aborted)
          timer = setTimeout(() => void load(), 2000)
      }
    }
    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [taskId, workspacePath, revision, active, reload])

  function onTask(updated: Task) {
    setTaskUpdate(updated)
    setReload((value) => value + 1)
  }

  const backButton = (
    <button
      type="button"
      className="button button-secondary workspace-back"
      disabled={busy}
      onClick={() => navigateTo(boardUrl)}
    >
      <span aria-hidden="true">←</span> Back to Board
    </button>
  )
  const loadFeedback = loadError && (
    <p role="alert" className="feedback feedback-error form-error">
      {loadError}{' '}
      <button
        type="button"
        className="button button-link"
        onClick={() => setReload((value) => value + 1)}
      >
        {history ? 'Reload runs' : 'Retry'}
      </button>
    </p>
  )
  if (!task || !history)
    return (
      <section className="task-workspace" aria-labelledby="workflow-heading">
        <header className="workspace-heading">
          {backButton}
          <h1 id="workflow-heading">Task workspace</h1>
        </header>
        {loadFeedback || <p role="status">Loading task workspace…</p>}
      </section>
    )

  const run = history.runs.find((item) => item.id === task.latest_run?.id)
  const reviewCurrent = Boolean(
    run?.review_fingerprint && workspaceFingerprint === run.review_fingerprint,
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
    !history.read_only &&
    history.revision === task.revision &&
    history.latest_run_id === task.latest_run?.id,
  )
  const next = task.status === 'backlog' ? 'plan' : task.next_stage
  const missingAgent =
    next &&
    next !== 'final_approval' &&
    (!task.stage_agents[next] ||
      routing?.agents.find((agent) => agent.id === task.stage_agents[next])
        ?.available === false)

  async function act(
    action: TaskAction | 'cancel',
    message = '',
    attachments: string[] = [],
  ) {
    if (!task || acting.current) return false
    acting.current = true
    setBusy(true)
    setError('')
    try {
      const updated =
        action === 'cancel'
          ? await cancelRun(task)
          : await performAction(task, action, run, message, attachments)
      onTask(updated)
      return true
    } catch (cause) {
      setError(await taskUpdateError(cause, task, onTask))
      setReload((value) => value + 1)
      return false
    } finally {
      acting.current = false
      setBusy(false)
    }
  }

  return (
    <section className="task-workspace" aria-labelledby="workflow-heading">
      <header className="workspace-heading">
        {backButton}
        <div className="workspace-title">
          <p className="planning-context">
            <span>{task.project?.name || 'Task'}</span>
            <span aria-hidden="true">/</span>
            <span>{taskStageLabel(task, task.status)}</span>
          </p>
          <h1 id="workflow-heading">{task.title}</h1>
          <p
            className="workflow-hint workflow-header-hint"
            title={
              task.workflow_snapshot?.name ?? 'Legacy engineering workflow'
            }
          >
            {task.workflow_snapshot?.name ?? 'Legacy engineering workflow'}
          </p>
        </div>
        <button
          className="button button-quiet workspace-browser-toggle"
          type="button"
          aria-controls="task-browser-panel"
          ref={browserToggle}
          aria-pressed={browserDocked || Boolean(browserPopup)}
          onClick={() => {
            if (browserPopup && !browserPopup.closed) {
              browserPopup.focus()
            } else {
              setBrowserOpen(!browserDocked)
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
      </header>
      {!task.completed_at && !task.routing_mode && (
        <TaskRoutingEditor
          task={task}
          routing={routing}
          disabled={busy || active}
          onTask={onTask}
        />
      )}
      {loadFeedback}
      <div
        className={`selected-task-layout${browserDocked ? ' browser-docked' : ''}`}
        style={{ '--browser-split': `${browserSplit}%` } as CSSProperties}
      >
        <div className="selected-task-content" id="task-workspace-panel">
          {history && (
            <details
              className="workspace-flow"
              open={flowOpen}
              onToggle={(event) => setFlowOpen(event.currentTarget.open)}
            >
              <summary>Workflow</summary>
              <TaskFlow
                flow={history}
                currentStep={
                  history.revision === task.revision
                    ? history.current_step
                    : null
                }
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
              history={liveHistory ?? history}
              archiveBusy={archiveBusy}
              archiveError={archiveError}
              onLoadOlder={loadOlderRuns}
              conversationRevision={reload}
              run={run}
              routing={routing}
              active={active}
              busy={busy}
              error={inspectorOpen && !browserDocked ? '' : error}
              canApprove={canApprove && !missingAgent}
              approvalHint={
                workspaceError ||
                (!reviewCurrent
                  ? workspaceFingerprint
                    ? 'Workspace changes have made this result stale. Request a new reply before approving.'
                    : 'Checking the workspace before approval…'
                  : missingAgent
                    ? 'The agent for ' +
                      taskStageLabel(task, next!) +
                      ' must be configured and installed before continuing.'
                    : '')
              }
              onMessage={(action, message, attachments) =>
                act(action, message, attachments)
              }
              onSettings={async (stage, settings) => {
                if (acting.current)
                  throw new Error('Wait for the current update.')
                acting.current = true
                setBusy(true)
                try {
                  onTask(
                    await updateTaskSettings(task, {
                      chat_stage: stage,
                      chat_settings: settings,
                    }),
                  )
                } catch (cause) {
                  setReload((value) => value + 1)
                  throw cause
                } finally {
                  acting.current = false
                  setBusy(false)
                }
              }}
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
            <summary>Task details and actions</summary>
            <DecisionInspector
              task={task}
              history={history}
              onInspectRun={setInspectedRunId}
              run={
                inspectedRunId
                  ? (selectedAttempt ??
                    (inspectedRun?.id === inspectedRunId
                      ? inspectedRun
                      : undefined))
                  : run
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
                  setInspectorOpen(
                    window.matchMedia('(min-width: 1101px)').matches,
                  )
                  setFocusComposer((value) => value + 1)
                } else void act(descriptor.action)
              }}
              error={inspectError || error}
              onConversation={() => {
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
    </section>
  )
}
