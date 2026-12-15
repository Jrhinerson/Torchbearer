import { useState } from 'react'
import type { FormEvent } from 'react'
import {
  agentLabel,
  type OperationsOverview,
  type Routing,
  type Run,
  type Task,
  type TaskAction,
} from './api'
import { taskApprovalLabel, taskStageLabel } from './workflowLabels'

export type TaskMutation = (
  action: TaskAction | 'cancel',
  message?: string,
) => Promise<boolean>

export function ReviewDecision({
  task,
  run,
  routing,
  canApprove,
  busy,
  hint,
  onApprove,
  onRequest,
  onConversation,
}: {
  task: Task
  run: Run
  routing: Routing | null
  canApprove: boolean
  busy: boolean
  hint: string
  onApprove: () => void
  onRequest?: () => void
  onConversation: () => void
}) {
  const next = task.next_stage
  const nextAgent =
    next && next !== 'final_approval' ? task.stage_agents[next] : null
  const implementation =
    task.status === 'integrate' &&
    task.workflow_snapshot?.execution_mode !== 'decision'
  const tests = run.result.tests ?? []
  const passed = tests.filter((test) => test.outcome === 'pass').length
  return (
    <>
      <span className="status-pill" data-tone="waiting">
        Approval needed
      </span>
      <h2>
        {implementation
          ? 'Review changes'
          : task.status === 'plan'
            ? 'Review plan'
            : task.operations?.reason || 'Review result'}
      </h2>
      {run.result.summary && <p>{run.result.summary}</p>}
      {tests.length > 0 && (
        <section className="rail-section">
          <h3>
            Checks{' '}
            <small>
              {passed} of {tests.length} passed
            </small>
          </h3>
          <ul className="rail-checks">
            {tests.map((test, index) => (
              <li key={index}>
                <span className={test.outcome === 'pass' ? 'check-pass' : ''}>
                  {test.outcome === 'pass' ? '✓' : '•'}
                </span>{' '}
                <code>{test.command}</code>
                <small>{test.outcome}</small>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="rail-section">
        <h3>Ask yourself</h3>
        <p>Does the agent’s approach address the task and its edge cases?</p>
        <button className="button button-link" onClick={onConversation}>
          Read the conversation →
        </button>
      </section>
      <section className="rail-section">
        <h3>After approval</h3>
        {next ? (
          <>
            <p>
              {nextAgent && `${agentLabel(nextAgent, routing)} → `}
              {taskStageLabel(task, next)}
            </p>
            <small>
              {implementation
                ? 'Starts a separate review of these changes. Nothing will be merged.'
                : next === 'final_approval'
                  ? 'Opens the final approval step.'
                  : 'Starts the next workflow stage.'}
            </small>
          </>
        ) : (
          <p>Marks the task complete and preserves its review history.</p>
        )}
        {hint && (
          <p className="workflow-hint" role="status">
            {hint}
          </p>
        )}
      </section>
      <div className="rail-actions">
        <button
          className="button button-primary"
          disabled={!canApprove || busy}
          onClick={onApprove}
        >
          {implementation ? 'Approve & start review' : taskApprovalLabel(task)}
        </button>
        {onRequest && (
          <button
            className="button button-secondary"
            disabled={busy}
            onClick={onRequest}
          >
            Request changes…
          </button>
        )}
      </div>
    </>
  )
}

export function ChangeRequest({
  task,
  initial,
  busy,
  error,
  onClose,
  act,
}: {
  task: Task
  initial: string
  busy: boolean
  error: string
  onClose: () => void
  act: TaskMutation
}) {
  const [instructions, setInstructions] = useState(initial)
  const stage = task.status
  const defaultAction =
    stage === 'plan'
      ? 'plan_message'
      : stage === 'final_approval'
        ? 'send_back'
        : 'revise'
  const [action, setAction] = useState<TaskAction>(defaultAction)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (instructions.trim() && (await act(action, instructions.trim())))
      onClose()
  }
  return (
    <dialog
      ref={(element) => {
        if (element && !element.open) element.showModal()
      }}
      className="surface surface-overlay task-dialog review-request-dialog"
      aria-labelledby="request-changes-heading"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}
    >
      <form onSubmit={(event) => void submit(event)}>
        <h2 id="request-changes-heading">Request changes</h2>
        <label>
          Stage to rerun
          <select
            className="field"
            value={action}
            onChange={(event) => setAction(event.target.value as TaskAction)}
          >
            {stage !== 'final_approval' && (
              <option value={defaultAction}>
                {taskStageLabel(task, stage)}
              </option>
            )}
            {stage !== 'plan' && (
              <option value="send_back">
                {taskStageLabel(
                  task,
                  stage === 'integrate' ? 'plan' : 'integrate',
                )}
              </option>
            )}
          </select>
        </label>
        <label>
          Instructions
          <textarea
            className="field"
            required
            autoFocus
            rows={5}
            maxLength={4000}
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
          />
        </label>
        {error && (
          <p className="feedback feedback-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="button button-secondary"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            className="button button-primary"
            disabled={busy || !instructions.trim()}
          >
            Send instructions
          </button>
        </div>
      </form>
    </dialog>
  )
}

export function RecoveryDecision({
  task,
  run,
  routing,
  busy,
  disabled,
  act,
}: {
  task: Task
  run: Run
  routing: Routing | null
  busy: boolean
  disabled: boolean
  act: TaskMutation
}) {
  const [intent, setIntent] = useState<'revise' | 'retry' | 'send_back'>(
    'revise',
  )
  const [instructions, setInstructions] = useState('')
  const [attach, setAttach] = useState(true)
  const stage = taskStageLabel(task, run.stage)
  const canReturn = task.status === 'integrate' || task.status === 'code_review'
  const reviseAction = task.status === 'plan' ? 'plan_message' : 'revise'
  const log = run.log || run.error
  const agent = agentLabel(run.agent, routing)
  const returnStage =
    task.status === 'code_review'
      ? taskStageLabel(task, 'integrate')
      : taskStageLabel(task, 'plan')
  function retry(event: FormEvent) {
    event.preventDefault()
    const message =
      intent === 'retry'
        ? 'Rerun the previously reported checks in the current worktree. Report the results and preserve the implementation.'
        : instructions.trim()
    if (!message) return
    const context =
      attach && log
        ? '\n\nFailure log excerpt:\n' +
          log.slice(
            Math.max(0, log.length - Math.max(0, 3960 - message.length)),
          )
        : ''
    void act(
      intent === 'revise'
        ? reviseAction
        : intent === 'retry'
          ? 'retry_checks'
          : intent,
      (message + context).slice(0, 4000),
    )
  }
  return (
    <>
      <span className="status-pill" data-tone="error">
        Action required
      </span>
      <h2>Recover this run</h2>
      <p>
        {canReturn
          ? 'Your approved plan and edits stay in place when you rerun this stage.'
          : 'Retry in the current worktree with the context from this attempt.'}
      </p>
      <form className="recovery-form" onSubmit={retry}>
        <fieldset disabled={disabled || busy}>
          <legend>Recovery action</legend>
          <label>
            <input
              type="radio"
              name="recovery"
              checked={intent === 'revise'}
              onChange={() => setIntent('revise')}
            />{' '}
            Revise {task.status === 'plan' ? 'plan' : 'implementation'}{' '}
            <small>Recommended</small>
          </label>
          <label>
            <input
              type="radio"
              name="recovery"
              checked={intent === 'retry'}
              onChange={() => setIntent('retry')}
            />{' '}
            Run checks again
          </label>
        </fieldset>
        {intent !== 'retry' && (
          <label>
            Instructions for {agent}
            <textarea
              className="field"
              rows={4}
              required
              value={instructions}
              maxLength={4000}
              disabled={disabled || busy}
              onChange={(event) => setInstructions(event.target.value)}
            />
          </label>
        )}
        {log && (
          <label className="attach-log">
            <input
              type="checkbox"
              checked={attach}
              onChange={(event) => setAttach(event.target.checked)}
            />{' '}
            Include failure log excerpt
          </label>
        )}
        <div className="rail-actions">
          <p>
            Next attempt #{run.sequence + 1} ·{' '}
            {intent === 'send_back' ? returnStage : stage}
          </p>
          <button
            className="button button-primary"
            disabled={
              disabled || busy || (intent !== 'retry' && !instructions.trim())
            }
          >
            {intent === 'retry'
              ? 'Rerun checks'
              : intent === 'send_back'
                ? `Send instructions & return to ${returnStage}`
                : 'Send instructions & retry'}
          </button>
          {canReturn && (
            <button
              type="button"
              className="button button-secondary"
              disabled={disabled || busy}
              onClick={() =>
                setIntent(intent === 'send_back' ? 'revise' : 'send_back')
              }
            >
              {intent === 'send_back'
                ? 'Keep current stage'
                : `Return to ${returnStage}`}
            </button>
          )}
        </div>
      </form>
    </>
  )
}
export function LiveDecision({
  task,
  run,
  overview,
  routing,
  disabled,
  onMessage,
  onStop,
}: {
  task: Task
  run?: Run
  overview: OperationsOverview | null
  routing: Routing | null
  disabled: boolean
  onMessage: () => void
  onStop: () => void
}) {
  const queue = (overview?.tasks ?? [])
    .filter((item) => item.latest_run?.state === 'queued')
    .sort(
      (a, b) =>
        (a.operations?.queue_position ?? Infinity) -
        (b.operations?.queue_position ?? Infinity),
    )
  const running = overview?.agents.reduce(
    (count, agent) => count + agent.running,
    0,
  )
  const worker = overview?.worker ?? routing?.worker
  const agent = run && agentLabel(run.agent, routing)
  const queued = task.latest_run?.state === 'queued'
  const stopping = task.latest_run?.cancel_requested
  return (
    <>
      <span className="status-pill" data-tone="live">
        {worker?.available ? 'Updating live' : 'Worker offline'}
      </span>
      <h2>
        {stopping
          ? 'Stopping'
          : queued
            ? 'Waiting for a worker'
            : 'Agent is working'}
      </h2>
      <p>
        {queued
          ? 'This attempt will start when a worker slot is available.'
          : `Torchbearer will notify you when ${agent ?? 'the agent'} asks a question or finishes.`}
      </p>
      <section className="rail-section">
        <h3>Worker and queue</h3>
        {worker?.capacity != null && running != null && (
          <p>
            {running} of {worker.capacity}{' '}
            {worker.capacity === 1 ? 'slot' : 'slots'} in use
          </p>
        )}
        {overview && (
          <p>
            {queue.length} queued
            {queue.length > 0 ? ` · Next: ${queue[0].title}` : ''}
          </p>
        )}
      </section>
      <p className="workflow-hint">
        {task.workspace_mode === 'worktree'
          ? 'Isolated worktree. Changes are made on the task branch.'
          : 'Local checkout. Changes are made on the selected branch.'}
      </p>
      <div className="rail-actions">
        <button className="button button-secondary" onClick={onMessage}>
          {run?.session &&
          routing?.agents.find((item) => item.id === run.agent)?.steering
            ? 'Steer agent'
            : 'Message agent'}
        </button>
        <button
          className="button button-secondary"
          disabled={disabled || stopping}
          onClick={onStop}
        >
          Stop run
        </button>
      </div>
    </>
  )
}
