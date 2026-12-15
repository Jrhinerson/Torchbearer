import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { ApiError, ApiTimeoutError } from '../../lib/api'
import { navigateTo } from '../../lib/navigation'
import {
  agentLabel,
  cancelRun,
  getRouting,
  githubIssueUrl,
  getConversationRequests,
  getTask,
  getTaskFlowUpdate,
  getWorkspaceFingerprint,
  performAction,
  updateTaskSettings,
} from './api'
import type {
  OperationsOverview,
  ConversationRequest,
  Routing,
  TaskFlowData,
  Task,
  TaskAction,
} from './api'
import { TaskBacklogActions } from './TaskBacklogActions'
import { workspaceUrl } from './workspaceUrl'
import { elapsedSince } from './waiting'
import { QuestionDecision, TaskQuestion } from './TaskQuestion'
import { TaskRoutingEditor } from './TaskRouting'
import { WorkflowConversation } from './WorkflowConversation'
import { useConversationEvents } from './useConversationEvents'
import { taskStageLabel } from './workflowLabels'
import { TaskFlow } from './TaskFlow'
import { ReviewChanges } from './ReviewChanges'
import {
  ChangeRequest,
  LiveDecision,
  RecoveryDecision,
  ReviewDecision,
} from './TaskDecision'
import {
  DecisionFindings,
  TaskChecks,
  TaskHistory,
  TaskActivity,
} from './TaskEvidence'
import { TaskBrowserPane } from './TaskBrowserPane'
import { BrowserDivider } from './BrowserDivider'
import type { BrowserAnnotation } from './browserApi'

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

export function TaskWorkspacePage({
  taskId,
  boardUrl,
  selectedRunId,
  reviewQueue,
  scope,
  summary,
}: {
  taskId: string
  boardUrl: string
  selectedRunId: string | null
  reviewQueue: Task[]
  scope: string
  summary: OperationsOverview | null
}) {
  const [history, setHistory] = useState<TaskFlowData | null>(null)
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
  const [copyFeedback, setCopyFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const [requests, setRequests] = useState<ConversationRequest[]>([])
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
  const decisionRail = useRef<HTMLElement>(null)
  const [browserSplit, setBrowserSplit] = useState(45)
  const [browserPopup, setBrowserPopup] = useState<Window | null>(null)
  const browserDocked = browserOpen && !browserPopup
  const changeBrowserPopup = useCallback((popup: Window | null) => {
    setBrowserPopup(popup)
    if (!popup) setBrowserOpen(true)
  }, [])
  const [flowOpen, setFlowOpen] = useState(false)
  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 850px)')
    const closeFlow = () => {
      if (narrow.matches) setFlowOpen(false)
    }
    narrow.addEventListener('change', closeFlow)
    return () => narrow.removeEventListener('change', closeFlow)
  }, [])
  const [focusComposer, setFocusComposer] = useState(0)
  const [browserAnnotations, setBrowserAnnotations] = useState<
    BrowserAnnotation[]
  >([])
  const [inspectedRunId, setInspectedRunId] = useState(selectedRunId)
  const [choice, setChoice] = useState<{ for: string; tab: string }>()
  const [changeRequest, setChangeRequest] = useState<string | null>(null)
  const acting = useRef(false)
  const task =
    taskUpdate && taskUpdate.revision > (history?.revision ?? -1)
      ? { ...taskUpdate, operations: history?.operations }
      : history?.task
  const active = Boolean(task && isActive(task))
  const workspacePath = task?.workspace_path
  const revision = task?.revision
  const requestId = task?.operations?.request_id
  useEffect(() => {
    if (!requestId) return
    const controller = new AbortController()
    void getConversationRequests(taskId, controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setRequests(data)
      },
      () => {},
    )
    return () => controller.abort()
  }, [taskId, requestId, reload])
  const currentWorkspace =
    !active && workspacePath && workspaceResult?.revision === revision
      ? workspaceResult
      : null
  const workspaceFingerprint = currentWorkspace?.fingerprint
  const workspaceError = currentWorkspace?.error ?? ''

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
        if (update.data) setHistory(update.data)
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
        setWorkspaceResult({
          revision: checkedRevision,
          fingerprint,
          error: '',
        })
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

  const waitingIndex = reviewQueue.findIndex((item) => item.id === task.id)
  const pageWaiting = (index: number) => {
    const item = reviewQueue[index]
    if (item) navigateTo(workspaceUrl(item.id, scope, null, true))
  }
  const currentActions =
    !history.read_only &&
    !loadError &&
    history.revision === task.revision &&
    history.latest_run_id === task.latest_run?.id
  const review = Boolean(
    run?.state === 'succeeded' &&
    run.result.outcome === 'complete' &&
    !task.completed_at &&
    !active &&
    task.status !== 'backlog',
  )
  const failed = Boolean(
    run &&
    ['failed', 'interrupted', 'cancelled'].includes(run.state) &&
    !task.completed_at &&
    !active &&
    task.status !== 'backlog',
  )
  const historical = Boolean(inspectedRunId && inspectedRunId !== run?.id)
  const isDecision = task.workflow_snapshot?.execution_mode === 'decision'
  const request = requests.find(
    (item) => item.id === requestId && !item.answered && !item.expired,
  )
  const question =
    !task.completed_at &&
    Boolean(request || requestId || run?.state === 'blocked')
  const currentQuestion =
    question && run && (!requestId || request) ? { run, request } : null
  const mode = inspectedRunId
    ? 'History'
    : question
      ? 'Question'
      : failed
        ? 'Checks'
        : review && task.status !== 'plan' && !isDecision
          ? 'Changes'
          : active
            ? 'Activity'
            : task.completed_at
              ? 'History'
              : 'Conversation'
  const tab = choice?.for === mode ? choice.tab : mode
  const selectTab = (name: string) => setChoice({ for: mode, tab: name })
  const tabs = question
    ? ['Question', 'Conversation', 'Changes', 'Checks', 'Activity', 'History']
    : ['Conversation', 'Changes', 'Checks', 'Activity', 'History']
  const approvalHint =
    workspaceError ||
    (!reviewCurrent
      ? workspaceFingerprint
        ? 'Workspace changes have made this result stale. Request a new reply before approving.'
        : 'Checking the workspace before approval…'
      : missingAgent
        ? 'Configure the agent for ' +
          taskStageLabel(task, next!) +
          ' before continuing.'
        : '')
  const approve = () =>
    void act(task.status === 'final_approval' ? 'final_approve' : 'approve')
  const conversation = () => {
    selectTab('Conversation')
    setFocusComposer((value) => value + 1)
  }
  const openRequest = (prefix = '') => {
    setError('')
    setChangeRequest(prefix)
  }
  const running = task.latest_run?.state === 'running' && !question

  return (
    <section
      className="task-workspace redesigned-workspace"
      aria-labelledby="workflow-heading"
    >
      <header className="workspace-heading">
        {backButton}
        <div className="workspace-title">
          <p className="planning-context">
            <span>{task.project?.name || 'Task'}</span>
            <span aria-hidden="true">/</span>
            <span>{taskStageLabel(task, task.status)}</span>
          </p>
          <h1 id="workflow-heading">
            {task.title}
            {task.github_issue_number && (
              <small>
                {' '}
                {task.github_repository ? (
                  <a
                    href={githubIssueUrl(
                      task.github_repository,
                      task.github_issue_number,
                    )}
                    target="_blank"
                    rel="noreferrer"
                  >
                    #{task.github_issue_number}
                  </a>
                ) : (
                  `#${task.github_issue_number}`
                )}
              </small>
            )}
          </h1>
          <div className="workspace-metadata">
            {run && (
              <span>
                {agentLabel(run.agent, routing)} · Attempt {run.sequence}
              </span>
            )}
            {task.branch && (!question || task.status !== 'plan') && (
              <button
                className="button button-quiet copy-branch"
                title={task.branch}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(task.branch)
                    setCopyFeedback('Branch copied')
                  } catch {
                    setCopyFeedback('Could not copy branch')
                  }
                }}
              >
                <code>{task.branch}</code> <span>Copy</span>
              </button>
            )}
            {copyFeedback && <small role="status">{copyFeedback}</small>}
          </div>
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
          type="button"
          className="stage-strip"
          aria-label="Workflow stages"
          aria-controls="stage-graph"
          aria-expanded={flowOpen}
          onClick={() => setFlowOpen(!flowOpen)}
        >
          {(
            ['plan', 'integrate', 'code_review', 'final_approval'] as const
          ).map((stage, i, stages) => {
            const current = stages.findIndex((s) => s === task.status)
            const done = !!task.completed_at || i < current
            return (
              <span
                key={stage}
                data-done={done}
                aria-current={i === current && !done ? 'step' : undefined}
                title={taskStageLabel(task, stage)}
              >
                {done ? '✓ ' : ''}
                {stage === 'final_approval'
                  ? 'Accept'
                  : taskStageLabel(task, stage)}
              </span>
            )
          })}
        </button>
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
      <div className="workspace-queue">
        {(review || failed || question) && !browserDocked && (
          <button
            className="button button-quiet mobile-decision-jump"
            onClick={() => {
              const rail = decisionRail.current
              rail?.focus({ preventScroll: true })
              rail?.scrollIntoView({ block: 'start' })
            }}
          >
            {question ? 'Answer' : failed ? 'Recovery' : 'Decision'} ↓
          </button>
        )}
        {running ? (
          <span className="running-label">
            Running ·{' '}
            {run?.started_at ? elapsedSince(run.started_at, true) : 'Starting'}
          </span>
        ) : waitingIndex >= 0 ? (
          <>
            <button
              className="button button-quiet"
              disabled={busy || waitingIndex === 0}
              aria-label="Previous waiting task"
              onClick={() => pageWaiting(waitingIndex - 1)}
            >
              ↑
            </button>
            <span>
              {waitingIndex + 1} of {reviewQueue.length} waiting
            </span>
            <button
              className="button button-quiet"
              disabled={busy || waitingIndex === reviewQueue.length - 1}
              aria-label="Next waiting task"
              onClick={() => pageWaiting(waitingIndex + 1)}
            >
              ↓
            </button>
          </>
        ) : (
          summary &&
          reviewQueue[0] && (
            <button
              className="button button-quiet"
              onClick={() => pageWaiting(0)}
            >
              Review remaining ({reviewQueue.length}) →
            </button>
          )
        )}
      </div>
      {!history.read_only && (
        <TaskBacklogActions
          task={task}
          routing={routing}
          scope={scope}
          boardUrl={boardUrl}
          busy={busy}
          onTask={onTask}
          act={act}
        />
      )}
      {!task.completed_at && !task.routing_mode && (
        <TaskRoutingEditor
          task={task}
          routing={routing}
          disabled={busy || active}
          onTask={onTask}
        />
      )}
      {loadFeedback}
      {error && tab !== 'Conversation' && changeRequest === null && (
        <p role="alert" className="feedback feedback-error">
          {error}
        </p>
      )}
      {changeRequest !== null && (
        <ChangeRequest
          task={task}
          initial={changeRequest}
          busy={busy}
          error={error}
          onClose={() => {
            setChangeRequest(null)
            setError('')
          }}
          act={act}
        />
      )}
      <div
        className={`selected-task-layout${browserDocked ? ' browser-docked' : ''}`}
        data-view={tab}
        data-actionable={Boolean(
          active || review || failed || question || task.completed_at,
        )}
        style={{ '--browser-split': `${browserSplit}%` } as CSSProperties}
      >
        <div className="selected-task-content" id="task-workspace-panel">
          {history && (
            <details
              id="stage-graph"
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
                  selectTab('History')
                  if (browserDocked) setBrowserOpen(false)
                }}
              />
            </details>
          )}
          <div
            role="tablist"
            aria-label="Workspace views"
            className="workspace-tabs"
          >
            {tabs.map((name, index) => (
              <button
                key={name}
                type="button"
                role="tab"
                id={`workspace-tab-${name}`}
                aria-controls={`workspace-panel-${name}`}
                aria-selected={tab === name}
                tabIndex={tab === name ? 0 : -1}
                onClick={() => selectTab(name)}
                onKeyDown={(event) => {
                  const key = event.key
                  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key))
                    return
                  event.preventDefault()
                  const nextIndex =
                    key === 'Home'
                      ? 0
                      : key === 'End'
                        ? tabs.length - 1
                        : (index +
                            (key === 'ArrowRight' ? 1 : tabs.length - 1)) %
                          tabs.length
                  selectTab(tabs[nextIndex])
                  document
                    .getElementById(`workspace-tab-${tabs[nextIndex]}`)
                    ?.focus()
                }}
              >
                {name}
              </button>
            ))}
          </div>
          {question && (
            <div
              className="workspace-evidence-panel"
              id="workspace-panel-Question"
              role="tabpanel"
              aria-labelledby="workspace-tab-Question"
              hidden={tab !== 'Question'}
            >
              {tab === 'Question' &&
                (currentQuestion ? (
                  <TaskQuestion
                    key={requestId ?? currentQuestion.run.id}
                    task={task}
                    run={currentQuestion.run}
                    request={currentQuestion.request}
                    routing={routing}
                    disabled={!currentActions || busy}
                    act={act}
                    onAnswered={(resolved) => {
                      if (resolved)
                        setRequests((current) =>
                          current.map((item) =>
                            item.id === resolved.id ? resolved : item,
                          ),
                        )
                      refreshConversation()
                    }}
                  />
                ) : (
                  <p role="status">Loading the agent’s question…</p>
                ))}
            </div>
          )}
          <div
            className="workspace-conversation-panel"
            id="workspace-panel-Conversation"
            role="tabpanel"
            aria-labelledby="workspace-tab-Conversation"
            hidden={tab !== 'Conversation'}
          >
            {isDecision && review && <DecisionFindings run={run} />}
            <WorkflowConversation
              key={
                task.id +
                ':' +
                task.status +
                ':' +
                (task.latest_run?.stage === 'retro' ? 'retro' : 'workflow')
              }
              showApproval={task.status === 'backlog'}
              externalRequestId={requestId}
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
              conversationRevision={reload}
              run={run}
              routing={routing}
              active={active}
              busy={busy}
              error={error}
              canApprove={canApprove && !missingAgent}
              approvalHint={approvalHint}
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
          </div>
          {tabs
            .filter((name) => name !== 'Conversation' && name !== 'Question')
            .map((name) => (
              <div
                key={name}
                className="workspace-evidence-panel"
                id={`workspace-panel-${name}`}
                role="tabpanel"
                aria-labelledby={`workspace-tab-${name}`}
                hidden={tab !== name}
              >
                {tab === name &&
                  (name === 'Changes' ? (
                    <ReviewChanges
                      key={task.revision}
                      task={task}
                      run={run}
                      onComment={
                        currentActions && review && !historical
                          ? (line) => openRequest(`${line}\n`)
                          : undefined
                      }
                    />
                  ) : name === 'Checks' ? (
                    <TaskChecks run={run} history={history} />
                  ) : name === 'Activity' ? (
                    <TaskActivity
                      run={
                        liveHistory?.runs.find((item) => item.id === run?.id) ??
                        run
                      }
                    />
                  ) : (
                    <TaskHistory
                      task={task}
                      history={history}
                      routing={routing}
                      run={
                        history.runs.find(
                          (item) => item.id === inspectedRunId,
                        ) ?? run
                      }
                      onRun={(id) => {
                        setInspectedRunId(id)
                        selectTab('History')
                      }}
                    />
                  ))}
              </div>
            ))}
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
            conversation()
          }}
        />
        <aside
          className="task-decision-rail"
          ref={decisionRail}
          tabIndex={-1}
          aria-label="Task details and actions"
          hidden={
            browserDocked ||
            (!active && !review && !failed && !question && !task.completed_at)
          }
        >
          {currentQuestion ? (
            <QuestionDecision
              task={task}
              run={currentQuestion.run}
              request={currentQuestion.request}
              routing={routing}
              disabled={!currentActions || busy}
              onQuestion={() => selectTab('Question')}
              onStop={
                active && !task.latest_run?.cancel_requested
                  ? () => void act('cancel')
                  : undefined
              }
              onSnooze={() => navigateTo(boardUrl)}
            />
          ) : active && !question ? (
            <LiveDecision
              task={task}
              run={run}
              overview={summary}
              routing={routing}
              disabled={!currentActions || busy}
              onMessage={conversation}
              onStop={() => void act('cancel')}
            />
          ) : review && run ? (
            <ReviewDecision
              task={task}
              run={run}
              routing={routing}
              busy={busy}
              canApprove={canApprove && !missingAgent && !historical}
              hint={
                historical
                  ? 'Choose the latest attempt in History to approve.'
                  : approvalHint
              }
              onApprove={approve}
              onRequest={
                currentActions && !historical ? () => openRequest() : undefined
              }
              onConversation={conversation}
            />
          ) : failed && run ? (
            <RecoveryDecision
              key={run.id}
              task={task}
              run={run}
              routing={routing}
              busy={busy}
              disabled={!currentActions}
              act={act}
            />
          ) : (
            <>
              <h2>
                {task.completed_at
                  ? 'Accepted'
                  : task.operations?.reason ||
                    taskStageLabel(task, task.status)}
              </h2>
              {run?.result.summary && <p>{run.result.summary}</p>}
              {task.completed_at && !active && (
                <button
                  className="button button-secondary"
                  disabled={busy || !currentActions}
                  onClick={() => {
                    if (tab !== 'Conversation') selectTab('Conversation')
                    void act('retro')
                  }}
                >
                  Run retrospective
                </button>
              )}
              <button className="button button-link" onClick={conversation}>
                View conversation
              </button>
            </>
          )}
        </aside>
      </div>
    </section>
  )
}
