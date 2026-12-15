import { useState } from 'react'
import { ApiError } from '../../lib/api'
import {
  getWorkType,
  saveAssignment,
  type WorkflowDefinition,
  type WorkType,
} from './api'
import { WorkTypeCard } from './WorkTypeCard'

interface Edit {
  selection?: string
  conflict?: boolean
  notice?: string
  error?: string
}

export function AssignmentMatrix({
  workTypes,
  workflows,
  onUpdate,
  onMap,
}: {
  workTypes: WorkType[]
  workflows: WorkflowDefinition[]
  onUpdate: (updated: WorkType) => void
  onMap: (key: string) => void
}) {
  const [edits, setEdits] = useState<Record<string, Edit>>({})
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [pending, setPending] = useState('')
  const [report, setReport] = useState('')
  const selection = (item: WorkType) =>
    edits[item.key]?.selection ?? item.assigned_workflow
  const changed = (item: WorkType) => selection(item) !== item.assigned_workflow
  const dirty = workTypes.filter(changed)
  const busy = !!pending
  const visible = workTypes.filter((item) => {
    const assigned = workflows.find((w) => w.key === selection(item))?.name
    const matches = [item.name, item.description, assigned]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase())
    return (
      matches &&
      (filter === 'all' ||
        (filter === 'edited'
          ? changed(item)
          : filter === 'custom'
            ? item.assigned_workflow !== item.recommended_workflow
            : item.assigned_workflow === item.recommended_workflow))
    )
  })
  function edit(key: string, entry: Edit) {
    setEdits((previous) => ({ ...previous, [key]: entry }))
  }
  function choose(item: WorkType, value: string) {
    setReport('')
    edit(item.key, {
      ...(edits[item.key]?.conflict ? edits[item.key] : {}),
      selection: value,
    })
  }
  async function save(items: WorkType[], reload = false) {
    if (busy) return
    setReport('')
    const failures = []
    for (const item of items) {
      const key = item.key
      if (!reload && edits[key]?.conflict) {
        failures.push(item.name)
        continue
      }
      setPending(key)
      const value = selection(item)
      try {
        const result = reload
          ? await getWorkType(key)
          : await saveAssignment(item, value)
        onUpdate(result)
        edit(
          key,
          reload
            ? {
                selection: value,
                notice:
                  'Latest assignment loaded. Review your selection before saving.',
              }
            : { notice: 'Assignment saved.' },
        )
      } catch (cause) {
        failures.push(item.name)
        edit(key, {
          selection: value,
          conflict:
            reload || (cause instanceof ApiError && cause.status === 409),
          error:
            cause instanceof Error
              ? cause.message
              : 'Could not update the assignment.',
        })
      }
    }
    setPending('')
    if (failures.length)
      setReport('Review failed assignments: ' + failures.join(', '))
    else if (items.length > 1)
      setReport('Saved ' + items.length + ' assignments.')
  }
  return (
    <>
      <div className="workflows-toolbar">
        <input
          aria-label="Search work types or workflows"
          className="field workflows-search"
          type="search"
          placeholder="Filter work types or workflows…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label="Assignment status"
          className="field"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="all">All assignments</option>
          <option value="edited">Modified</option>
          <option value="custom">Custom</option>
          <option value="recommended">Recommended</option>
        </select>
        <p role="status">
          {visible.length} of {workTypes.length} work types
        </p>
      </div>
      {!visible.length && (
        <p className="workflows-empty">
          {workTypes.length
            ? 'No work types match your search.'
            : 'No work types are available.'}
        </p>
      )}
      <div className="matrix-heading" aria-hidden="true">
        <span>Work type</span>
        <span>Scope</span>
        <span>Assigned workflow</span>
        <span>Status</span>
        <span>Actions</span>
      </div>
      <ul className="work-types-list" aria-label="Work types">
        {visible.map((item) => (
          <li key={item.key}>
            <WorkTypeCard
              workType={item}
              workflows={workflows}
              selected={selection(item)}
              {...edits[item.key]}
              busy={busy}
              saving={pending === item.key}
              onChoose={(value) => choose(item, value)}
              onSave={() => void save([item])}
              onReload={() => void save([item], true)}
              onMap={() => onMap(selection(item))}
            />
          </li>
        ))}
      </ul>
      {(dirty.length > 0 || report) && (
        <div className="assignment-save surface surface-overlay">
          <div role="status">
            <strong>
              {dirty.length > 0
                ? dirty.length + ' unsaved assignment changes'
                : ''}
            </strong>{' '}
            {report || dirty.map((item) => item.name).join(', ')}
          </div>
          {dirty.length > 0 && (
            <>
              <button
                className="button button-quiet"
                disabled={busy}
                onClick={() => {
                  setEdits({})
                  setReport('')
                }}
              >
                Discard all
              </button>
              <button
                className="button button-primary"
                disabled={busy}
                onClick={() => void save(dirty)}
              >
                Save {dirty.length} {dirty.length === 1 ? 'change' : 'changes'}
              </button>
            </>
          )}
        </div>
      )}
    </>
  )
}
