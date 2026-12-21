import { useEffect, useId, useState } from 'react'
import { listWorkflows, listWorkTypes } from '../workflows/api'
import type { WorkflowDefinition, WorkType } from '../workflows/api'

export function WorkflowChoice({
  value,
  legacy = false,
  onChange,
  disabled,
  onReady,
}: {
  value: string | null
  legacy?: boolean
  onChange: (value: string) => void
  disabled: boolean
  onReady?: (ready: boolean) => void
}) {
  const fieldId = useId()
  const [catalogue, setCatalogue] = useState<{
    workflows: WorkflowDefinition[]
    types: WorkType[]
  } | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    Promise.all([
      listWorkflows(controller.signal),
      listWorkTypes(controller.signal),
    ])
      .then(([workflows, types]) => {
        if (!controller.signal.aborted) {
          setCatalogue({ workflows, types })
          onReady?.(true)
          setError('')
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(
            cause instanceof Error
              ? cause.message
              : 'Could not load workflows.',
          )
          onReady?.(false)
        }
      })
    return () => controller.abort()
  }, [attempt, onReady])
  const type = catalogue?.types.find((entry) => entry.key === value)
  const workflow = catalogue?.workflows.find(
    (entry) => entry.key === type?.assigned_workflow,
  )
  return (
    <div className="workflow-choice">
      <label className="field-label" htmlFor={fieldId}>
        Work type
      </label>
      <select
        id={fieldId}
        className="field"
        value={value ?? ''}
        disabled={disabled || !catalogue}
        onChange={(event) => onChange(event.target.value)}
      >
        {!catalogue && (
          <option value={value ?? ''}>
            {error ? 'Work types unavailable' : 'Loading work types…'}
          </option>
        )}
        {catalogue && legacy && (
          <option value="">Legacy engineering workflow</option>
        )}
        {catalogue?.types.map((entry) => (
          <option key={entry.key} value={entry.key}>
            {entry.name}
          </option>
        ))}
      </select>
      {workflow && (
        <details className="task-workflow-preview">
          <summary>
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24">
              <rect x="3" y="3" width="7" height="7" rx="1.5" />
              <path d="M6.5 10v5a2 2 0 0 0 2 2H14" />
              <rect x="14" y="14" width="7" height="7" rx="1.5" />
            </svg>
            <span>Workflow</span>
            <strong>{workflow.name}</strong>
            <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24">
              <path d="M6 9l6 6 6-6" />
            </svg>
          </summary>
          <p>{workflow.description}</p>
        </details>
      )}
      {error && (
        <p role="alert" className="feedback feedback-error">
          {error}{' '}
          <button
            className="button button-link"
            type="button"
            disabled={disabled}
            onClick={() => {
              setError('')
              setAttempt((current) => current + 1)
            }}
          >
            Reload workflows
          </button>
        </p>
      )}
    </div>
  )
}
