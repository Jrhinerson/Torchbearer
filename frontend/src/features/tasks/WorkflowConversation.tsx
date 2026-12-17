import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  agentLabel,
  addConversationAttachment,
  answerConversationRequest,
  changeConversationInput,
  getConversationInputs,
  getConversationAttachments,
  getConversationRequests,
  sendConversationInput,
  removeConversationAttachment,
} from './api'
import type {
  Routing,
  ConversationInput,
  ConversationAttachment,
  ConversationRequest,
  Run,
  RunActivityItem,
  RunHistory,
  Stage,
  SupportStage,
  Task,
} from './api'
import { PlanningMessage } from './PlanningMessage'
import { AgentRequest } from './AgentRequests'
import { ConversationAttachments } from './ConversationAttachments'
import { MessageActions } from './MessageActions'
import { AgentLogo } from './TaskAgent'
import { ChatSettings } from './ChatSettings'
import { thinkingLabel } from './api'
import type { ChatSettings as Settings } from './api'
import { annotationFeedback, browserTargetLabel } from './browserApi'
import type { BrowserAnnotation } from './browserApi'
import {
  formatElapsed,
  formatEstimatedCost,
  formatTokens,
} from './usageFormatting'
import {
  stageLabels,
  taskStageLabel,
  taskApprovalLabel,
} from './workflowLabels'

const conversationDrafts = new Map<string, string>()
const noSteers: ConversationInput[] = []

type MessageAction = 'plan_message' | 'revise' | 'send_back' | SupportStage
const messageLimit = 4000

export function WorkflowConversation({
  task,
  history,
  archiveBusy,
  archiveError,
  onLoadOlder,
  conversationRevision = 0,
  run,
  routing,
  active,
  busy,
  canApprove,
  approvalHint,
  error,
  onMessage,
  onRetry,
  onStop,
  onApprove,
  onRetrospective,
  onSettings,
  showApproval = true,
  externalRequestId,
  approvalInThread = false,
  focusRequest = 0,
  browserAnnotations,
  onRemoveBrowserAnnotation,
  onClearBrowserAnnotations,
}: {
  task: Task
  showApproval?: boolean
  externalRequestId?: string | null
  approvalInThread?: boolean
  focusRequest?: number
  browserAnnotations: BrowserAnnotation[]
  onRemoveBrowserAnnotation: (id: string) => void
  onClearBrowserAnnotations: () => void
  history: RunHistory
  archiveBusy: boolean
  archiveError: string
  onLoadOlder: () => Promise<boolean>
  conversationRevision?: number
  run: Run | undefined
  routing: Routing | null
  active: boolean
  busy: boolean
  canApprove: boolean
  approvalHint: string
  error: string
  onMessage: (
    action: MessageAction,
    message: string,
    attachments: string[],
  ) => Promise<boolean>
  onRetry: () => void
  onStop: () => void
  onApprove: () => void
  onRetrospective: () => void
  onSettings: (stage: Stage | SupportStage, settings: Settings) => Promise<void>
}) {
  const planning = task.status === 'plan'
  const completed = Boolean(task.completed_at)
  const refining = task.status === 'backlog'
  const retrospective = completed && task.latest_run?.stage === 'retro'
  const support = refining || retrospective
  const readOnly = Boolean(history.read_only) || (completed && !retrospective)
  const [inputs, setInputs] = useState<ConversationInput[]>([])
  const [requests, setRequests] = useState<ConversationRequest[]>([])
  const [attachments, setAttachments] = useState<ConversationAttachment[]>([])
  const [inputError, setInputError] = useState('')
  const [inputBusy, setInputBusy] = useState(false)
  const [editing, setEditing] = useState<string>()
  const inputRequest = useRef<{
    id: string
    run: string
    kind: 'steer' | 'queue'
    text: string
    attachments: string[]
  } | null>(null)
  useEffect(() => {
    if (history.read_only) return
    const request = new AbortController()
    void getConversationInputs(task.id, request.signal).then(
      (messages) => {
        if (!request.signal.aborted) setInputs(messages)
      },
      () => {},
    )
    void getConversationRequests(task.id, request.signal).then(
      (pending) => {
        if (!request.signal.aborted) setRequests(pending)
      },
      () => {},
    )
    return () => request.abort()
  }, [task.id, history.read_only, conversationRevision])
  useEffect(() => {
    if (history.read_only) return
    const request = new AbortController()
    void getConversationAttachments(task.id, request.signal).then(
      (items) => {
        if (!request.signal.aborted) setAttachments(items)
      },
      () => {},
    )
    return () => request.abort()
  }, [task.id, history.read_only])

  async function onAnswer(id: string, answers: Record<string, string>) {
    const resolved = await answerConversationRequest(task.id, id, answers)
    setRequests((previous) =>
      previous.map((request) => (request.id === id ? resolved : request)),
    )
  }
  const finalReview = task.status === 'final_approval' && !retrospective
  const currentStage = refining
    ? 'refine'
    : retrospective
      ? 'retro'
      : task.status
  const [draft, updateDraft] = useState(
    () => conversationDrafts.get(task.id) ?? '',
  )
  function setDraft(value: string) {
    if (value) conversationDrafts.set(task.id, value)
    else conversationDrafts.delete(task.id)
    updateDraft(value)
  }
  const feedback =
    [draft.trim(), ...browserAnnotations.map(annotationFeedback)]
      .filter(Boolean)
      .join('\n\n') ||
    (!editing && attachments.length ? 'Review the attached context.' : '')
  const overLimit = feedback.length > messageLimit
  const [action, setAction] = useState<MessageAction>(
    refining
      ? 'refine'
      : retrospective
        ? 'retro'
        : planning
          ? 'plan_message'
          : finalReview
            ? 'send_back'
            : 'revise',
  )
  const submitting = useRef(false)
  const thread = useRef<HTMLOListElement>(null)
  const archiveAnchor = useRef<{
    height: number
    top: number
    sequence: number
  } | null>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (focusRequest) composer.current?.focus()
  }, [focusRequest])
  const followReplies = useRef(true)
  const [following, setFollowing] = useState(true)
  const attempts = useMemo(
    () => [...history.runs].sort((a, b) => a.sequence - b.sequence),
    [history.runs],
  )
  const steersByRun = useMemo(() => {
    const byRun = new Map<string, ConversationInput[]>()
    for (const item of inputs) {
      if (item.kind !== 'steer' || item.state !== 'sent') continue
      const messages = byRun.get(item.run)
      if (messages) messages.push(item)
      else byRun.set(item.run, [item])
    }
    return byRun
  }, [inputs])
  const oldestSequence = attempts[0]?.sequence
  const liveRun = active
    ? attempts.find((attempt) => attempt.id === task.latest_run?.id)
    : undefined
  const returnStage = task.status === 'integrate' ? 'plan' : 'integrate'
  const target = (action === 'send_back' ? returnStage : currentStage) as
    Stage | SupportStage
  const agent = task.stage_agents[target]
  const name = agent ? agentLabel(agent, routing) : 'Agent'
  const workspaceBranch = task.branch || task.base_branch
  const openingMessage = [
    task.title,
    task.description !== task.title ? task.description : '',
  ]
    .filter(Boolean)
    .join('\n\n')
  const unavailable = Boolean(
    agent &&
    routing?.agents.find((entry) => entry.id === agent)?.available === false,
  )
  const liveAgent = routing?.agents.find(
    (entry) => entry.id === task.latest_run?.agent,
  )
  const canQueue = Boolean(
    active && liveAgent?.interactive && !finalReview && !readOnly,
  )
  const canSteer =
    canQueue &&
    liveAgent?.steering &&
    liveRun?.session &&
    task.latest_run?.state === 'running'
  const supportsImages = Boolean(
    routing?.agents.find((entry) => entry.id === agent)?.images,
  )
  const providerCommands = run?.input_context?.provider_commands ?? []
  const canSend = Boolean(
    run &&
    task.routing_mode &&
    agent &&
    !unavailable &&
    (!active || canQueue) &&
    !busy &&
    !inputBusy &&
    !readOnly,
  )
  const ready = run?.state === 'succeeded'
  const retryable =
    run &&
    (support || !ready) &&
    !finalReview &&
    (!planning ||
      ['failed', 'cancelled', 'interrupted'].includes(run.state) ||
      (run.state === 'blocked' && !run.result.summary && !run.result.details))
  const sendLabel = refining
    ? 'Send answers'
    : retrospective
      ? 'Send retrospective feedback'
      : planning
        ? 'Send message'
        : action === 'send_back'
          ? 'Send back to ' + taskStageLabel(task, returnStage)
          : 'Request revision'
  const inputLabel = refining
    ? 'Refinement answers or instructions'
    : retrospective
      ? 'Retrospective focus or feedback'
      : planning
        ? 'Message your planning agent'
        : 'Revision or rework instructions'
  const consequence = support
    ? refining
      ? 'Refinement keeps this task in Backlog'
      : 'Retrospectives preserve final approval'
    : planning
      ? 'Approve before implementation'
      : action === 'send_back'
        ? 'Sending returns the task to ' + taskStageLabel(task, returnStage)
        : 'Sending reruns ' + taskStageLabel(task, task.status)

  useLayoutEffect(() => {
    const element = thread.current
    if (!element) return
    const anchor = archiveAnchor.current
    if (anchor && oldestSequence < anchor.sequence) {
      followReplies.current = false
      element.scrollTop = anchor.top + element.scrollHeight - anchor.height
      archiveAnchor.current = null
    }
    // Follow new content and layout changes only while the reader is at the end.
    // Observing rows also covers expanded diagnostics and Markdown reflow.
    const observer = new ResizeObserver(() => {
      if (followReplies.current) element.scrollTop = element.scrollHeight
      const atEnd =
        element.scrollHeight - element.scrollTop - element.clientHeight < 60
      followReplies.current = atEnd
      setFollowing(atEnd)
    })
    observer.observe(element)
    for (const row of element.children) observer.observe(row)
    if (followReplies.current) element.scrollTop = element.scrollHeight
    return () => observer.disconnect()
  }, [history.runs, active, oldestSequence])

  useLayoutEffect(() => {
    const element = composer.current
    if (!element) return
    function resize() {
      element!.style.height = 'auto'
      element!.style.height = String(element!.scrollHeight) + 'px'
      if (followReplies.current && thread.current)
        thread.current.scrollTop = thread.current.scrollHeight
    }
    resize()
    let width = element.getBoundingClientRect().width
    let frame = 0
    const observer = new ResizeObserver(() => {
      const currentWidth = element.getBoundingClientRect().width
      if (width !== currentWidth) {
        width = currentWidth
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(resize)
      }
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [draft, readOnly])

  function jumpToLatest() {
    followReplies.current = true
    setFollowing(true)
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight
  }

  async function send(kind: 'queue' | 'steer' = 'queue') {
    if ((!canSend && !editing) || !feedback || overLimit || submitting.current)
      return
    submitting.current = true
    jumpToLatest()
    try {
      setInputError('')
      if (editing) {
        setInputBusy(true)
        setInputs(await changeConversationInput(task.id, editing, feedback))
        setEditing(undefined)
      } else if (canQueue && task.latest_run) {
        setInputBusy(true)
        const desired = {
          run: task.latest_run.id,
          kind,
          text: feedback,
          attachments: attachments.map((item) => item.id),
        }
        const pending = inputRequest.current
        inputRequest.current =
          pending &&
          pending.run === desired.run &&
          pending.kind === kind &&
          pending.text === feedback &&
          pending.attachments.join() === desired.attachments.join()
            ? pending
            : { ...desired, id: crypto.randomUUID() }
        const accepted = await sendConversationInput(
          task.id,
          inputRequest.current,
        )
        setInputs((previous) => [
          ...previous.filter((item) => item.id !== accepted.id),
          accepted,
        ])
        inputRequest.current = null
      } else if (
        !(await onMessage(
          action,
          feedback,
          attachments.map((item) => item.id),
        ))
      ) {
        return
      }
      if (!editing) setAttachments([])
      setDraft('')
      onClearBrowserAnnotations()
    } catch (cause) {
      setInputError(
        cause instanceof Error
          ? cause.message
          : 'The message could not be sent.',
      )
    } finally {
      setInputBusy(false)
      submitting.current = false
      composer.current?.focus()
    }
  }

  async function removeInput(id: string) {
    try {
      setInputError('')
      setInputs(await changeConversationInput(task.id, id))
      if (editing === id) {
        setEditing(undefined)
        setDraft('')
      }
    } catch (cause) {
      setInputError(
        cause instanceof Error
          ? cause.message
          : 'The message could not be removed.',
      )
    }
  }

  async function changeAttachment(
    name: string,
    image?: string,
    remove = false,
  ) {
    setInputBusy(true)
    setInputError('')
    try {
      if (remove) {
        await removeConversationAttachment(task.id, name)
        setAttachments((items) => items.filter((item) => item.id !== name))
      } else {
        const added = await addConversationAttachment(task.id, name, image)
        setAttachments((items) => [...items, added])
      }
    } catch (cause) {
      setInputError(
        cause instanceof Error
          ? cause.message
          : 'Could not update the attachment.',
      )
    } finally {
      setInputBusy(false)
    }
  }

  const approval = showApproval &&
    ready &&
    !active &&
    !readOnly &&
    !retrospective && (
      <div className="planning-approval">
        <div>
          <p className="planning-message-summary">
            {finalReview
              ? 'Ready for final approval'
              : taskStageLabel(task, currentStage) + ' ready for review'}
          </p>
          <p className="workflow-hint">
            {approvalHint ||
              (refining
                ? 'Review the settled decisions before starting Plan.'
                : finalReview
                  ? 'Review the delivered result before giving final approval.'
                  : 'Approve this result when you are ready to move forward.')}
          </p>
        </div>
        <button
          className="button button-secondary"
          type="button"
          disabled={busy || !canApprove}
          onClick={onApprove}
        >
          {taskApprovalLabel(task)}
        </button>
      </div>
    )

  return (
    <section
      className="planning-conversation"
      aria-label={taskStageLabel(task, currentStage) + ' conversation'}
    >
      <div className="planning-thread">
        <ol
          ref={thread}
          className="planning-messages"
          aria-label={planning ? 'Planning conversation' : 'Task conversation'}
          tabIndex={0}
          onScroll={() => {
            const element = thread.current!
            followReplies.current =
              element.scrollHeight - element.scrollTop - element.clientHeight <
              60
            setFollowing(followReplies.current)
          }}
        >
          <li className="planning-message planning-message-user">
            <span className="sr-only">You</span>
            <div className="planning-user-bubble">
              {task.description && task.description !== task.title && (
                <p className="planning-message-summary">{task.title}</p>
              )}
              <PlanningMessage>
                {task.description || task.title}
              </PlanningMessage>
            </div>
            <MessageActions text={openingMessage} timestamp={task.created_at} />
          </li>
          {history.older_before && (
            <li className="planning-message">
              <button
                type="button"
                className="button button-link"
                disabled={archiveBusy}
                onClick={() => {
                  const element = thread.current
                  if (element)
                    archiveAnchor.current = {
                      height: element.scrollHeight,
                      top: element.scrollTop,
                      sequence: oldestSequence,
                    }
                  void onLoadOlder().then((loaded) => {
                    if (!loaded) archiveAnchor.current = null
                  })
                }}
              >
                {archiveBusy
                  ? 'Loading older attempts…'
                  : 'Load older attempts'}
              </button>
              {archiveError && (
                <p role="alert" className="feedback feedback-error">
                  {archiveError}
                </p>
              )}
            </li>
          )}
          {attempts.map((attempt, index) => (
            <Fragment key={attempt.id}>
              {index > 0 && attempts[index - 1].stage !== attempt.stage && (
                <li className="workflow-stage-marker">
                  <span>{taskStageLabel(task, attempt.stage)}</span>
                </li>
              )}
              <ConversationTurn
                run={attempt}
                routing={routing}
                current={attempt.id === task.latest_run?.id}
                steers={steersByRun.get(attempt.id) ?? noSteers}
                live={
                  attempt.id === liveRun?.id &&
                  !task.latest_run?.cancel_requested
                }
              />
              {requests
                .filter(
                  (request) =>
                    request.run === attempt.id &&
                    request.id !== externalRequestId,
                )
                .map((request) => (
                  <li
                    key={request.id}
                    className="planning-message planning-message-agent"
                  >
                    <AgentRequest request={request} onAnswer={onAnswer} />
                  </li>
                ))}
            </Fragment>
          ))}
          {active &&
            !requests.some(
              (request) => !request.answered && !request.expired,
            ) &&
            ((!liveRun?.activity?.length && !liveRun?.live_text) ||
              task.latest_run?.cancel_requested) && (
              <li className="planning-message planning-message-agent">
                <p role="status" className="planning-reply-status">
                  <span className="planning-thinking-dot" aria-hidden="true" />
                  {task.latest_run?.cancel_requested
                    ? 'Stopping reply…'
                    : task.latest_run?.state === 'queued'
                      ? 'Waiting to reply…'
                      : 'Thinking…'}
                </p>
              </li>
            )}
          {finalReview && (
            <li className="workflow-stage-marker">
              <span>Final Approval · Human review</span>
            </li>
          )}
          {finalReview && run?.stage === 'code_review' && (
            <li className="workflow-evidence">
              <section aria-label="Final approval brief">
                <h3>{run.result.summary}</h3>
                {run.input_context?.artifacts?.implementation?.result
                  .summary && (
                  <p>
                    {run.input_context.artifacts.implementation.result.summary}
                  </p>
                )}
                <p className="workflow-hint">
                  Review the delivered behavior, how to try it, validation
                  evidence, and remaining risks before approving.
                </p>
              </section>
            </li>
          )}
          {approvalInThread && approval && (
            <li className="planning-message">{approval}</li>
          )}
        </ol>
        {!following && (
          <button
            className="button button-secondary planning-jump"
            type="button"
            onClick={jumpToLatest}
          >
            <svg aria-hidden="true" viewBox="0 0 20 20">
              <path d="M10 3v14m-5-5 5 5 5-5" />
            </svg>
            Jump to latest
          </button>
        )}
      </div>
      <div className="planning-footer">
        {completed && (
          <p className="run-state state-approved workflow-completed">
            Approved · {new Date(task.completed_at!).toLocaleString()}
            <span>
              This task is complete. Its conversation and review history are
              preserved.
            </span>
          </p>
        )}
        {showApproval && ready && !active && !completed && (
          <div className="planning-approval">
            <div>
              <p className="planning-message-summary">
                {finalReview
                  ? 'Ready for final approval'
                  : taskStageLabel(task, currentStage) + ' ready for review'}
              </p>
              <p className="workflow-hint">
                {approvalHint ||
                  (refining
                    ? 'Review decisions before starting Plan.'
                    : 'Workspace matches the reviewed result.')}
              </p>
            </div>
            {!planning && !refining && !readOnly && (
              <button
                type="button"
                className="button button-secondary"
                disabled={busy}
                onClick={() => {
                  setAction('send_back')
                  composer.current?.focus()
                }}
              >
                Send back
              </button>
            )}
            <button
              type="button"
              className="button button-primary"
              disabled={busy || !canApprove || readOnly}
              onClick={onApprove}
            >
              {taskApprovalLabel(task)}
            </button>
          </div>
        )}
        {readOnly ? (
          <button
            type="button"
            className="button button-secondary"
            disabled={
              history.read_only || busy || active || !run || !task.routing_mode
            }
            onClick={onRetrospective}
          >
            Run retrospective
          </button>
        ) : (
          <>
            {!approvalInThread && approval}
            <p className="planning-workspace-context">
              <span>
                {task.workspace_mode === 'local'
                  ? 'Local checkout'
                  : 'Worktree'}
              </span>
              {workspaceBranch && (
                <span
                  className="planning-workspace-branch"
                  title={workspaceBranch}
                >
                  {workspaceBranch}
                </span>
              )}
            </p>
            <form
              className="planning-composer"
              onSubmit={(event) => {
                event.preventDefault()
                void send()
              }}
            >
              {inputs.some((item) => item.state !== 'sent') && (
                <ul
                  className="composer-browser-annotations"
                  aria-label="Conversation follow-ups"
                >
                  {inputs
                    .filter((item) => item.state !== 'sent')
                    .map((item) => (
                      <li key={item.id}>
                        <div className="composer-browser-note">
                          <span>
                            {item.error ||
                              (item.kind === 'steer'
                                ? 'Sending instruction'
                                : 'Queued for the next reply')}
                          </span>
                          <span>{item.text}</span>
                        </div>
                        {item.kind === 'queue' && item.state === 'pending' && (
                          <button
                            type="button"
                            className="button button-quiet"
                            onClick={() => {
                              setEditing(item.id)
                              setDraft(item.text)
                              composer.current?.focus()
                            }}
                          >
                            Edit
                          </button>
                        )}
                        {item.state === 'failed' && (
                          <button
                            type="button"
                            className="button button-quiet"
                            onClick={() => {
                              setDraft(item.text)
                              composer.current?.focus()
                            }}
                          >
                            Use draft
                          </button>
                        )}
                        {item.state !== 'sending' && (
                          <button
                            type="button"
                            className="button button-quiet"
                            onClick={() => void removeInput(item.id)}
                          >
                            Remove
                          </button>
                        )}
                      </li>
                    ))}
                </ul>
              )}
              {inputError && (
                <p role="alert" className="feedback feedback-error">
                  {inputError}
                </p>
              )}
              {(supportsImages ||
                task.workspace_path ||
                attachments.length > 0) && (
                <ConversationAttachments
                  items={attachments}
                  images={supportsImages}
                  workspace={Boolean(task.workspace_path)}
                  disabled={busy || inputBusy || Boolean(editing)}
                  onAdd={changeAttachment}
                  onRemove={(id) => changeAttachment(id, undefined, true)}
                />
              )}
              {browserAnnotations.length > 0 && (
                <ul
                  className="composer-browser-annotations"
                  aria-label="Browser annotations"
                >
                  {browserAnnotations.map((annotation) => (
                    <li key={annotation.id} className="annotation-chip">
                      <code aria-hidden="true">
                        {annotation.kind === 'region'
                          ? '▧'
                          : (annotation.selector?.match(/^[a-z0-9-]+/i)?.[0] ??
                            '</>')}
                      </code>
                      <div className="composer-browser-note">
                        <span title={annotation.url}>
                          {new URL(annotation.url).host} ·{' '}
                          {browserTargetLabel(annotation)}
                        </span>
                        <span>{annotation.comment}</span>
                      </div>
                      <button
                        className="button button-quiet"
                        type="button"
                        disabled={busy}
                        aria-label={`Remove browser annotation: ${annotation.comment}`}
                        onClick={() => onRemoveBrowserAnnotation(annotation.id)}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {providerCommands.length > 0 && (
                <select
                  className="planning-mode"
                  aria-label="Agent commands"
                  value=""
                  disabled={busy || inputBusy || Boolean(editing)}
                  onChange={(event) => {
                    if (event.target.value) {
                      setDraft(`/${event.target.value} `)
                      composer.current?.focus()
                    }
                  }}
                >
                  <option value="">Agent commands</option>
                  {providerCommands.map((command) => (
                    <option
                      key={command.name}
                      value={command.name}
                      title={command.description}
                    >
                      /{command.name}
                    </option>
                  ))}
                </select>
              )}
              {overLimit && (
                <p className="feedback feedback-error" role="status">
                  Shorten the draft or remove annotations to fit 4,000
                  characters.
                </p>
              )}
              <label className="sr-only" htmlFor="workflow-message">
                {inputLabel}
              </label>
              <textarea
                ref={composer}
                id="workflow-message"
                className="field"
                rows={2}
                maxLength={messageLimit}
                value={draft}
                readOnly={busy}
                aria-describedby="workflow-message-help"
                placeholder={
                  refining
                    ? 'Answer questions or clarify the task…'
                    : retrospective
                      ? 'Focus the retrospective on a specific concern…'
                      : planning
                        ? 'Ask a question or refine the plan…'
                        : finalReview
                          ? 'Describe changes to send back to Integrate…'
                          : 'Add revision or rework instructions…'
                }
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault()
                    void send()
                  }
                }}
              />
              <div className="planning-composer-actions">
                <div className="planning-composer-context">
                  {planning || finalReview || support ? (
                    <span className="planning-mode">
                      {support
                        ? taskStageLabel(task, currentStage)
                        : planning
                          ? 'Plan'
                          : 'Request changes'}
                    </span>
                  ) : (
                    <select
                      className="planning-mode workflow-message-action"
                      aria-label="Message action"
                      value={action}
                      disabled={busy || active}
                      onChange={(event) =>
                        setAction(event.target.value as MessageAction)
                      }
                    >
                      <option value="revise">
                        {'Revise ' + taskStageLabel(task, task.status)}
                      </option>
                      <option value="send_back">
                        {'Send back to ' + taskStageLabel(task, returnStage)}
                      </option>
                    </select>
                  )}
                  {retryable && !active && (
                    <button
                      className="button button-quiet planning-retry"
                      type="button"
                      disabled={busy || !task.routing_mode || !run}
                      onClick={onRetry}
                    >
                      {refining
                        ? 'Refine again'
                        : retrospective
                          ? 'Run retrospective again'
                          : planning
                            ? 'Retry reply'
                            : 'Retry step'}
                    </button>
                  )}
                </div>
                <ChatSettings
                  key={target}
                  task={task}
                  stage={target}
                  routing={routing}
                  disabled={busy || active}
                  onSave={onSettings}
                />
                <div className="planning-turn-actions">
                  {active ? (
                    <button
                      className="button button-secondary button-icon planning-send planning-stop"
                      type="button"
                      aria-label="Stop reply"
                      title="Stop reply"
                      disabled={
                        busy || Boolean(task.latest_run?.cancel_requested)
                      }
                      onClick={onStop}
                    >
                      <svg aria-hidden="true" viewBox="0 0 20 20">
                        <rect x="5" y="5" width="10" height="10" rx="1.5" />
                      </svg>
                    </button>
                  ) : null}
                  {canSteer && !editing && attachments.length === 0 && (
                    <button
                      type="button"
                      className="button button-secondary"
                      disabled={!canSend || !feedback || overLimit}
                      onClick={() => void send('steer')}
                    >
                      Steer now
                    </button>
                  )}
                  {(!active || canQueue || editing) && (
                    <button
                      className="button button-primary button-icon planning-send"
                      type="submit"
                      aria-label={
                        editing
                          ? 'Save queued message'
                          : canQueue
                            ? 'Queue message'
                            : sendLabel
                      }
                      title={
                        editing
                          ? 'Save queued message'
                          : canQueue
                            ? 'Queue message'
                            : sendLabel
                      }
                      aria-busy={busy || inputBusy}
                      disabled={
                        (!canSend && !editing) || !feedback || overLimit
                      }
                    >
                      <svg aria-hidden="true" viewBox="0 0 20 20">
                        <path d="M10 16V4m-5 5 5-5 5 5" />
                      </svg>
                    </button>
                  )}
                </div>
              </div>
            </form>
            <p id="workflow-message-help" className="planning-composer-hint">
              {unavailable
                ? name + ' must be installed before sending.'
                : 'Enter to send · Shift+Enter for a new line · ' + consequence}
            </p>
          </>
        )}
        {error && (
          <p role="alert" className="feedback feedback-error form-error">
            {error}
          </p>
        )}
      </div>
    </section>
  )
}

const ConversationTurn = memo(function ConversationTurn({
  run,
  routing,
  current,
  live,
  steers,
}: {
  run: Run
  routing: Routing | null
  current: boolean
  live: boolean
  steers: ConversationInput[]
}) {
  const hasReply = Boolean(run.result.summary || run.result.details)
  const partialReply = !hasReply && run.live_text
  const activity = run.activity ?? []
  const failure =
    run.state === 'cancelled'
      ? 'Reply stopped.'
      : run.state === 'interrupted'
        ? 'Reply interrupted. Retry when you are ready.'
        : run.state === 'failed' || (run.state === 'blocked' && !hasReply)
          ? run.error ||
            'The agent could not reply. Try again or send a message.'
          : ''
  return (
    <>
      {run.feedback && (
        <li className="planning-message planning-message-user">
          <span className="sr-only">You</span>
          <div className="planning-user-bubble">
            <PlanningMessage>{run.feedback}</PlanningMessage>
            {Boolean(run.input_context?.conversation_context?.length) && (
              <ul className="attachment-names" aria-label="Turn attachments">
                {run.input_context?.conversation_context?.map((item, index) => (
                  <li key={index}>{item.name}</li>
                ))}
              </ul>
            )}
          </div>
          <MessageActions text={run.feedback} timestamp={run.created_at} />
        </li>
      )}
      {steers.map((message) => (
        <li key={message.id} className="planning-message planning-message-user">
          <span className="sr-only">You steered this reply</span>
          <div className="planning-user-bubble">
            <PlanningMessage>{message.text}</PlanningMessage>
          </div>
        </li>
      ))}
      {(hasReply ||
        partialReply ||
        failure ||
        activity.length > 0 ||
        run.log) && (
        <li
          className="planning-message planning-message-agent workflow-run"
          data-stage={run.stage}
          data-current-run={current}
          data-run-id={run.id}
          aria-label={
            stageLabels[run.stage] +
            ' · ' +
            agentLabel(run.agent, routing) +
            ' · Run ' +
            run.sequence
          }
        >
          <p className="workflow-run-meta">
            <AgentLogo agent={run.agent} />
            <span>{agentLabel(run.agent, routing)}</span>
            {run.execution_settings && (
              <span
                className="chat-setting-muted"
                title="Settings captured when this run was queued"
              >
                {run.execution_settings.model || 'Provider default'}
                {' · ' +
                  thinkingLabel(run.execution_settings.thinking ?? 'default')}
                {run.execution_settings.speed &&
                  run.execution_settings.speed !== 'default' &&
                  ' · ' + run.execution_settings.speed}
                {' · ' +
                  (run.execution_settings.effective_sandbox ?? 'Stage default')}
              </span>
            )}
            <span className="workflow-run-stage">
              {stageLabels[run.stage]} · Run {run.sequence}
            </span>
          </p>
          <RunUsageDetails run={run} />
          {activity.length > 0 && (
            <RunActivity activity={activity} live={live} />
          )}
          {partialReply && <PlanningMessage>{partialReply}</PlanningMessage>}
          {run.result.summary && (
            <p className="planning-message-summary">{run.result.summary}</p>
          )}
          {run.result.details && (
            <PlanningMessage>{run.result.details}</PlanningMessage>
          )}
          {failure && <p className="planning-reply-error">{failure}</p>}
          {Boolean(run.result.tests?.length) && (
            <section
              aria-label={
                run.stage === 'integrate'
                  ? 'Implementation validation'
                  : 'Validation evidence'
              }
            >
              <ul className="test-report workflow-test-report">
                {run.result.tests!.map((test, index) => (
                  <li key={index}>
                    <strong
                      className={'test-outcome test-outcome-' + test.outcome}
                    >
                      {test.outcome === 'pass'
                        ? 'Passed'
                        : test.outcome === 'fail'
                          ? 'Failed'
                          : 'Not run'}
                    </strong>
                    <code>{test.command}</code>
                    <p>{test.details}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {run.log && (
            <div className="planning-diagnostics">
              <details>
                <summary>
                  {run.stage === 'plan' ? 'Reply diagnostics' : 'Execution log'}
                </summary>
                {run.cli_version && (
                  <p className="workflow-hint">{run.cli_version}</p>
                )}
                <pre className="run-log">{run.log}</pre>
              </details>
            </div>
          )}
          {hasReply && (
            <MessageActions
              text={[run.result.summary, run.result.details]
                .filter(Boolean)
                .join('\n\n')}
              timestamp={run.finished_at || run.created_at}
            />
          )}
        </li>
      )}
    </>
  )
})

function RunUsageDetails({ run }: { run: Run }) {
  const usage = run.usage
  if (run.duration_ms == null && !usage) return null

  const input = usage?.input_tokens
  const output = usage?.output_tokens
  const estimatedCost = usage?.estimated_cost_usd
  const partial = usage?.partial_metrics ?? []
  return (
    <div className="run-usage" role="group" aria-label="Run usage">
      {run.duration_ms != null && <span>{formatElapsed(run.duration_ms)}</span>}
      {input != null && (
        <span>
          {formatTokens(input)} input tokens
          {partial.includes('input_tokens') && ' (partial)'}
        </span>
      )}
      {output != null && (
        <span>
          {formatTokens(output)} output tokens
          {partial.includes('output_tokens') && ' (partial)'}
        </span>
      )}
      {input == null && output == null && <span>Tokens unavailable</span>}
      <span>
        {estimatedCost == null
          ? 'Cost unavailable'
          : `Estimated cost ${formatEstimatedCost(estimatedCost)}${partial.includes('estimated_cost_usd') ? ' (partial)' : ''}`}
      </span>
      {usage?.models.length ? <span>{usage.models.join(', ')}</span> : null}
    </div>
  )
}

function RunActivity({
  activity,
  live,
}: {
  activity: RunActivityItem[]
  live: boolean
}) {
  const list = (
    <ol className="run-activity-list">
      {activity.map((item) => (
        <li key={item.id}>
          <strong>{item.label}</strong>
          <span className="run-activity-state">
            {item.status === 'running'
              ? live
                ? 'Running'
                : 'Completion unconfirmed'
              : item.status === 'failed'
                ? 'Failed'
                : 'Completed'}
            {item.duration_ms !== null &&
              ` · ${formatElapsed(item.duration_ms)}`}
          </span>
          {item.target && <code>{item.target}</code>}
        </li>
      ))}
    </ol>
  )
  return live ? (
    <section className="run-activity" aria-label="Live activity">
      <h4>Live activity</h4>
      {list}
    </section>
  ) : (
    <details className="run-activity">
      <summary>Activity</summary>
      {list}
    </details>
  )
}
