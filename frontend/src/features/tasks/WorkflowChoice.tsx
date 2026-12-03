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
        <p className="workflow-hint">
          Workflow: <strong>{workflow.name}</strong>. {workflow.description}
        </p>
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
