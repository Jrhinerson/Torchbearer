import { useState } from 'react'
import { PlanningMessage } from './PlanningMessage'
import type { ConversationRequest } from './api'

export function AgentRequest({
  request,
  onAnswer,
}: {
  request: ConversationRequest
  onAnswer: (id: string, answers: Record<string, string>) => Promise<void>
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const permission = request.kind === 'permission'
  const complete = request.answered || request.expired

  async function submit(values: Record<string, string>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await onAnswer(request.id, values)
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not send the answer.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="agent-request" aria-label={request.title}>
      <h3>{request.title}</h3>
      {request.detail && <PlanningMessage>{request.detail}</PlanningMessage>}
      {complete ? (
        <p className="workflow-hint">
          {request.answered ? 'Response sent' : 'Request closed'}
        </p>
      ) : permission ? (
        <div className="agent-request-actions">
          {request.fields[0]?.options?.map((option) => (
            <button
              key={option.id}
              type="button"
              className={
                'button ' +
                (/decline|deny|reject/i.test(option.label)
                  ? 'button-secondary'
                  : 'button-primary')
              }
              disabled={busy}
              onClick={() => void submit({ [request.fields[0].id]: option.id })}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : (
        <form
          className="agent-request-questions"
          onSubmit={(event) => {
            event.preventDefault()
            void submit(answers)
          }}
        >
          {request.fields.map((field) => (
            <label key={field.id}>
              <span>{field.label}</span>
              {field.options?.length && !field.free_text ? (
                <select
                  className="field"
                  required
                  value={answers[field.id] ?? ''}
                  onChange={(event) =>
                    setAnswers({ ...answers, [field.id]: event.target.value })
                  }
                >
                  <option value="">Choose an answer</option>
                  {field.options.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : (
                <>
                  <input
                    className="field"
                    required
                    maxLength={2000}
                    list={
                      field.options?.length
                        ? `request-options-${request.id}-${field.id}`
                        : undefined
                    }
                    value={answers[field.id] ?? ''}
                    onChange={(event) =>
                      setAnswers({ ...answers, [field.id]: event.target.value })
                    }
                  />
                  {Boolean(field.options?.length) && (
                    <datalist id={`request-options-${request.id}-${field.id}`}>
                      {field.options?.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.label}
                        </option>
                      ))}
                    </datalist>
                  )}
                </>
              )}
            </label>
          ))}
          <button
            className="button button-primary"
            type="submit"
            disabled={busy}
          >
            Send answer
          </button>
        </form>
      )}
      {error && (
        <p className="feedback feedback-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
