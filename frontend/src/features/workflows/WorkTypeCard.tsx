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
        <h2 id={'work-type-' + workType.key}>{workType.name}</h2>
        <span className="badge" data-custom={custom}>
          {changed
            ? 'Unsaved change'
            : custom
              ? 'Custom assignment'
              : 'Recommended'}
        </span>
      </header>
      <p className="work-type-description">{workType.description}</p>
      <label className="work-type-assignment">
        <small className="work-type-current">
          Assigned: {label(workType.assigned_workflow)}
        </small>
        <select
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
      <div className="work-type-actions">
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
            View map →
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
