import { useEffect, useRef, useState } from 'react'
import { isActiveProject } from './api'
import type { Project } from './api'
import { useProjects } from './projectState'
import ProjectIcon from './ProjectIcon'
import CloneStatus from './CloneStatus'
import AddProjectPanel from './AddProjectPanel'
import ManageProjects from './ManageProjects'

type View = 'closed' | 'choose' | 'add' | 'manage'

export default function ProjectPicker({
  selected,
  onSelect,
  onProjectChange,
  onBusyChange,
  disabled,
}: {
  selected: Project | null
  onSelect: (project: Project | null) => void
  onProjectChange: (project: Project) => void
  onBusyChange: (busy: boolean) => void
  disabled: boolean
}) {
  const {
    projects: all,
    loading,
    error: loadError,
    refresh,
    notice,
    clones,
  } = useProjects()
  const projects = all.filter(isActiveProject)
  const [view, setView] = useState<View>('closed')
  const [query, setQuery] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const blocked = disabled || busy

  useEffect(() => {
    if (view === 'choose') searchInput.current?.focus()
  }, [view])

  const matches = projects
    .filter((project) =>
      `${project.name} ${project.path}`
        .toLocaleLowerCase()
        .includes(query.toLocaleLowerCase().trim()),
    )
    .sort((left, right) => left.name.localeCompare(right.name))

  function changeView(next: View) {
    setView(next)
    if (next === 'closed') requestAnimationFrame(() => trigger.current?.focus())
  }

  function select(project: Project | null) {
    onSelect(project)
    setQuery('')
    changeView('closed')
  }

  function onBusy(next: boolean) {
    setBusy(next)
    onBusyChange(next)
  }

  return (
    <div
      className="project-field"
      onKeyDown={(event) => {
        if (view !== 'closed' && event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          if (!busy) changeView('closed')
        }
        // Project fields must never submit the surrounding task form.
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement)
          event.preventDefault()
      }}
    >
      <label
        className="field-label"
        id="task-project-label"
        htmlFor="task-project"
      >
        Project <span className="optional">optional</span>
      </label>
      <button
        id="task-project"
        aria-busy={busy}
        ref={trigger}
        type="button"
        className="button button-secondary project-trigger"
        aria-labelledby="task-project-label task-project-value"
        aria-expanded={view !== 'closed'}
        aria-controls={view === 'closed' ? undefined : 'project-panel'}
        disabled={blocked}
        onClick={() => changeView(view === 'closed' ? 'choose' : 'closed')}
      >
        {selected ? (
          <ProjectIcon project={selected} />
        ) : (
          <span className="project-icon" aria-hidden="true">
            ▱
          </span>
        )}
        <span className="project-summary">
          <span id="task-project-value">
            {selected?.name ?? 'Select a project'}
          </span>
          <span className="project-path">
            {selected?.path ?? 'Choose a saved project or add one'}
          </span>
        </span>
        <span aria-hidden="true">{view === 'closed' ? '⌄' : '⌃'}</span>
      </button>
      {selected && (
        <CloneStatus
          clone={clones.find((clone) => clone.project_id === selected.id)}
          disabled={blocked}
        />
      )}
      {notice && (
        <p className="project-hint" role="status">
          {notice}
        </p>
      )}
      {loadError && (
        <div className="feedback feedback-error form-error" role="alert">
          {loadError}{' '}
          <button
            type="button"
            className="button button-link"
            onClick={refresh}
          >
            Retry projects
          </button>
        </div>
      )}
      {view !== 'closed' && (
        <section
          id="project-panel"
          className="project-panel"
          aria-label="Project picker"
        >
          {view === 'choose' && (
            <>
              <label className="sr-only" htmlFor="project-search">
                Search projects
              </label>
              <input
                className="field"
                id="project-search"
                ref={searchInput}
                type="search"
                value={query}
                disabled={blocked}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search by project name or folder…"
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && matches.length > 0) {
                    event.preventDefault()
                    select(matches[0])
                  }
                }}
              />
              <div className="project-list" aria-label="Saved projects">
                <button
                  type="button"
                  className="button button-quiet project-option"
                  aria-pressed={!selected}
                  disabled={blocked}
                  onClick={() => select(null)}
                >
                  <span className="project-summary">
                    <span>No project</span>
                    <span className="project-path">
                      Keep this task unassigned
                    </span>
                  </span>
                  {!selected && <span aria-hidden="true">✓</span>}
                </button>
                {loading && (
                  <p className="project-hint" role="status">
                    Loading projects…
                  </p>
                )}
                {matches.map((project) => (
                  <button
                    type="button"
                    key={project.id}
                    className="button button-quiet project-option"
                    aria-label={`Select ${project.name}`}
                    aria-pressed={selected?.id === project.id}
                    disabled={blocked}
                    onClick={() => select(project)}
                  >
                    <ProjectIcon project={project} />
                    <span className="project-summary">
                      <span>{project.name}</span>
                      <span className="project-path">{project.path}</span>
                    </span>
                    {selected?.id === project.id && (
                      <span aria-hidden="true">✓</span>
                    )}
                  </button>
                ))}
                {!loading && !loadError && matches.length === 0 && (
                  <p className="project-hint">
                    {projects.length
                      ? 'No projects match your search.'
                      : 'No saved projects yet. Add a folder or clone a repository.'}
                  </p>
                )}
              </div>
              <div className="project-picker-actions">
                <button
                  type="button"
                  className="button button-link"
                  disabled={blocked}
                  onClick={() => changeView('add')}
                >
                  + Add Project
                </button>
                <button
                  type="button"
                  className="button button-link"
                  disabled={blocked || projects.length === 0}
                  onClick={() => changeView('manage')}
                >
                  Manage projects
                </button>
              </div>
            </>
          )}
          {view === 'add' && (
            <AddProjectPanel
              disabled={disabled}
              onBack={() => changeView('choose')}
              onBusy={onBusy}
              onAdded={(project) => {
                onProjectChange(project)
                select(project)
              }}
            />
          )}
          {view === 'manage' && (
            <ManageProjects
              disabled={disabled}
              onBusy={onBusy}
              onBack={() => changeView('choose')}
              onChanged={(updated) => {
                if (selected?.id === updated.id)
                  onSelect(isActiveProject(updated) ? updated : null)
                onProjectChange(updated)
              }}
            />
          )}
        </section>
      )}
    </div>
  )
}
