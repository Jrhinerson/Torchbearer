import { useState } from 'react'
import type { FormEvent } from 'react'
import {
  agentLabel,
  answerConversationRequest,
  type ConversationRequest,
  type Routing,
  type Run,
  type Task,
} from './api'
import type { TaskMutation } from './TaskDecision'
import { PlanningMessage } from './PlanningMessage'
import { questionKey, snooze } from './waiting'
import { taskStageLabel } from './workflowLabels'

export const questionFormId = 'task-question-form'

export function TaskQuestion({
  task,
  request,
  run,
  routing,
  disabled,
  act,
  onAnswered,
}: {
  task: Task
  request?: ConversationRequest
  run: Run
  routing: Routing | null
  disabled: boolean
  act: TaskMutation
  onAnswered: (request?: ConversationRequest) => void
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [instructions, setInstructions] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const agent = agentLabel(run.agent, routing)
  const legacyAction =
    task.status === 'plan'
      ? 'plan_message'
      : task.status === 'backlog'
        ? 'refine'
        : 'revise'
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || disabled) return
    setBusy(true)
    setError('')
    try {
      if (request)
        onAnswered(
          await answerConversationRequest(
            task.id,
            request.id,
            answers,
            instructions.trim(),
          ),
        )
      else if (
        instructions.trim() &&
        (await act(legacyAction, instructions.trim()))
      )
        onAnswered()
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not send the answer.',
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="question-form surface"
      id={questionFormId}
      aria-label={request?.title ?? 'Question from ' + agent}
      onSubmit={(event) => void submit(event)}
    >
      <p className="workflow-hint">
        {agent} · {taskStageLabel(task, run.stage)}
      </p>
      <h2>{request?.title || run.result.summary || 'Resolve blocker'}</h2>
      {(request?.detail || (!request && (run.result.details || run.error))) && (
        <PlanningMessage>
          {request?.detail || run.result.details || run.error}
        </PlanningMessage>
      )}
      <fieldset disabled={busy || disabled}>
        <legend>
          {request?.kind === 'permission' ? 'Choose a response' : 'Your answer'}
        </legend>
        {request?.fields.map((field) =>
          field.options?.length && !field.free_text ? (
            <fieldset key={field.id} className="question-options">
              <legend>{field.label}</legend>
              {field.options.map((option) => (
                <label key={option.id} className="question-option">
                  <input
                    type="radio"
                    name={'answer-' + field.id}
                    value={option.id}
                    required
                    checked={answers[field.id] === option.id}
                    onChange={() =>
                      setAnswers({ ...answers, [field.id]: option.id })
                    }
                  />
                  <span>
                    <strong>{option.label}</strong>
                    {option.recommended && (
                      <small className="status-pill">Recommended</small>
                    )}
                    {option.description && <small>{option.description}</small>}
                  </span>
                </label>
              ))}
            </fieldset>
          ) : (
            <label className="question-text" key={field.id}>
              {field.label}
              <input
                className="field"
                required
                maxLength={2000}
                value={answers[field.id] ?? ''}
                onChange={(event) =>
                  setAnswers({ ...answers, [field.id]: event.target.value })
                }
              />
            </label>
          ),
        )}
        {!request ? (
          <label className="question-text">
            Answer and instructions
            <textarea
              className="field"
              rows={4}
              required
              maxLength={4000}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
            />
          </label>
        ) : (
          request.kind === 'question' && (
            <details>
              <summary>Add instructions</summary>
              <label className="question-text">
                Follow-up instructions
                <textarea
                  className="field"
                  rows={3}
                  maxLength={4000}
                  value={instructions}
                  onChange={(event) => setInstructions(event.target.value)}
                />
              </label>
              <small>Instructions are queued for the agent’s next reply.</small>
            </details>
          )
        )}
      </fieldset>
      {error && (
        <p role="alert" className="feedback feedback-error">
          {error}
        </p>
      )}
      <button
        className="sr-only"
        tabIndex={-1}
        type="submit"
        disabled={busy || disabled}
      >
        Submit response
      </button>
    </form>
  )
}

export function QuestionDecision({
  task,
  request,
  run,
  routing,
  disabled,
  onSnooze,
  onQuestion,
  onStop,
}: {
  task: Task
  request?: ConversationRequest
  run: Run
  routing: Routing | null
  disabled: boolean
  onSnooze: () => void
  onQuestion: () => void
  onStop?: () => void
}) {
  const [error, setError] = useState('')
  const agent = agentLabel(run.agent, routing)
  function defer(minutes: number) {
    const id = questionKey(task)
    if (!id) return
    try {
      const until = new Date()
      if (minutes) until.setMinutes(until.getMinutes() + minutes)
      else {
        until.setDate(until.getDate() + 1)
        until.setHours(9, 0, 0, 0)
      }
      snooze(id, until.getTime())
      onSnooze()
    } catch {
      setError('Could not save the snooze in this browser.')
    }
  }
  return (
    <>
      <span className="status-pill" data-tone="waiting">
        Waiting for you
      </span>
      <h2>
        {task.status === 'plan'
          ? 'Planning is paused'
          : `${taskStageLabel(task, run.stage)} is paused`}
      </h2>
      <section className="rail-section">
        <h3>
          {request?.kind === 'permission'
            ? 'After you respond'
            : 'After you answer'}
        </h3>
        <p>
          {agent} →{' '}
          {task.status === 'plan'
            ? 'Finish plan'
            : `Resume ${taskStageLabel(task, run.stage)}`}
        </p>
        {task.status === 'plan' && (
          <small>You will review the plan before implementation starts.</small>
        )}
      </section>
      <div className="rail-actions">
        <button
          type="submit"
          form={questionFormId}
          className="button button-primary"
          disabled={disabled}
          onClick={(event) => {
            if (!document.getElementById(questionFormId)) {
              event.preventDefault()
              onQuestion()
            }
          }}
        >
          {request?.kind === 'permission'
            ? 'Send response'
            : 'Send answer & resume'}
        </button>
        <details className="snooze-options">
          <summary className="button button-secondary">Snooze</summary>
          <div>
            {[
              [30, '30 minutes'],
              [120, '2 hours'],
              [0, 'Tomorrow at 9 AM'],
            ].map(([value, label]) => (
              <button
                type="button"
                className="button button-quiet"
                key={value}
                onClick={() => defer(Number(value))}
              >
                {label}
              </button>
            ))}
          </div>
        </details>
        {onStop && (
          <button
            type="button"
            className="button button-secondary"
            disabled={disabled}
            onClick={onStop}
          >
            Stop run
          </button>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </>
  )
}
