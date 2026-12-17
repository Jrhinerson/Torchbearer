import { executionRoute } from '../tasks/workflowLabels'
import type { WorkflowDefinition, WorkType } from './api'

export function WorkTypeCard({
  workType,
  workflows,
  selected,
  busy,
  saving,
  notice,
  error,
  conflict,
  onChoose,
  onSave,
  onReload,
  onMap,
}: {
  workType: WorkType
  workflows: WorkflowDefinition[]
  selected: string
  busy: boolean
  saving: boolean
  notice?: string
  error?: string
  conflict?: boolean
  onChoose: (key: string) => void
  onSave: () => void
  onReload: () => void
  onMap: () => void
}) {
  const profile = workflows.find(
    (item) => item.key === selected,
  )?.execution_profile
  const route = profile ? executionRoute(profile) : null
  const changed = selected !== workType.assigned_workflow
  const custom = workType.assigned_workflow !== workType.recommended_workflow
  const label = (key: string) =>
    workflows.find((w) => w.key === key)?.name ?? 'Workflow unavailable'
  return (
    <article
      className="work-type-card surface"
      aria-labelledby={'work-type-' + workType.key}
      data-edited={changed}
    >
      <header className="work-type-heading">
        <svg
          className="assignment-icon"
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="26"
          height="26"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
        >
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="1.5" />
          <path d="M6.5 10v5a2.5 2.5 0 0 0 2.5 2.5h5M10 6.5h6a2 2 0 0 1 2 2v2" />
        </svg>
        <h2 id={'work-type-' + workType.key}>{workType.name}</h2>
        {(changed || custom) && (
          <span className="badge" data-custom={custom}>
            {changed ? 'Unsaved change' : 'Custom assignment'}
          </span>
        )}
      </header>
      <label className="work-type-assignment">
        {changed && (
          <small className="work-type-current">
            Assigned: {label(workType.assigned_workflow)}
          </small>
        )}
        <select
          title={label(selected)}
          className="field"
          aria-label={'Workflow for ' + workType.name}
          value={selected}
          disabled={busy}
          onChange={(e) => onChoose(e.target.value)}
        >
          {workflows.map((workflow) => (
            <option value={workflow.key} key={workflow.key}>
              {workflow.name}
            </option>
          ))}
        </select>
      </label>
      <p className="work-type-description">{workType.description}</p>
      <div className="work-type-actions">
        {route && (
          <small>
            {route.length} steps · {route.filter((step) => step.gate).length}{' '}
            approvals
          </small>
        )}
        {changed ? (
          <>
            <button
              className="button button-secondary"
              disabled={busy || conflict}
              onClick={onSave}
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button
              className="button button-quiet"
              disabled={busy}
              onClick={() => onChoose(workType.assigned_workflow)}
            >
              Cancel
            </button>
          </>
        ) : (
          <button className="button button-quiet" onClick={onMap}>
            Edit workflow →
          </button>
        )}
        {selected !== workType.recommended_workflow && (
          <button
            type="button"
            title={'Use ' + label(workType.recommended_workflow)}
            aria-label="Use recommended workflow"
            className="button button-quiet"
            disabled={busy}
            onClick={() => onChoose(workType.recommended_workflow)}
          >
            Reset
          </button>
        )}
      </div>
      {changed && (
        <small className="work-type-preview">
          Save to assign {label(selected)} to this work type.
        </small>
      )}
      {error && (
        <div role="alert" className="feedback feedback-error">
          {error}{' '}
          {conflict && (
            <button
              className="button button-secondary"
              disabled={busy}
              onClick={onReload}
            >
              Reload assignment
            </button>
          )}
        </div>
      )}
      <p className="work-type-notice" role="status">
        {notice}
      </p>
    </article>
  )
}
