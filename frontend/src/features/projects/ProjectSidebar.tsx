import { useEffect, useId, useRef, useState } from 'react'
import { navigateTo } from '../../lib/navigation'
import type { OperationsSummary } from '../tasks/api'
import ProjectIcon from './ProjectIcon'
import { projectUrl } from './projectUrl'
import AddProjectPanel from './AddProjectPanel'
import { cloneIsActive, isActiveProject, type Project } from './api'
import { useProjects } from './projectState'

export default function ProjectSidebar({
  scope,
  settings,
  summary,
}: {
  scope: string
  settings: boolean
  summary: OperationsSummary | null
}) {
  const {
    projects,
    clones,
    loading,
    error,
    refresh,

    notice,
    setNotice,
  } = useProjects()
  const [expanded, setExpanded] = useState(() => window.innerWidth > 760)
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 761px)')
    const onChange = () => setExpanded(desktop.matches)
    desktop.addEventListener('change', onChange)
    return () => desktop.removeEventListener('change', onChange)
  }, [])
  const projectListId = useId()
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)

  const dialog = useRef<HTMLDialogElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const readOnly = Boolean(summary?.read_only)
  const visible = projects
    .filter(isActiveProject)
    .sort(
      (a, b) =>
        Number(Boolean(b.pinned_at)) - Number(Boolean(a.pinned_at)) ||
        a.name.localeCompare(b.name),
    )

  function close() {
    dialog.current?.close()
    setAdding(false)
    addButton.current?.focus()
  }

  function link(label: string, id: string, project?: Project) {
    const href = settings
      ? id
        ? '/settings?project=' + encodeURIComponent(id)
        : '/settings?section=projects'
      : projectUrl(id)
    return (
      <a
        href={href}
        className="nav-link project-nav-link"
        aria-label={label}
        title={project ? label + ' · ' + project.path : label}
        aria-current={scope === id ? 'page' : undefined}
        onClick={(event) => {
          if (
            event.button ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.altKey
          )
            return
          event.preventDefault()
          navigateTo(href)
        }}
      >
        {project ? (
          <ProjectIcon project={project} />
        ) : (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden="true"
          >
            <path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z" />
          </svg>
        )}
        <span className="project-label">{label}</span>
      </a>
    )
  }

  return (
    <nav className="project-sidebar" aria-label="Projects">
      <div className="project-sidebar-heading">
        <button
          type="button"
          className="button button-quiet project-sidebar-toggle"
          aria-expanded={expanded}
          aria-controls={projectListId}
          onClick={() => setExpanded((open) => !open)}
        >
          <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
          Projects
        </button>
        <button
          ref={addButton}
          type="button"
          className="button button-quiet"
          aria-label="Add Project"
          disabled={readOnly}
          onClick={() => {
            dialog.current?.showModal()
            setAdding(true)
          }}
        >
          +
        </button>
      </div>
      <div
        id={projectListId}
        className="project-sidebar-links"
        hidden={!expanded}
      >
        <div className="project-sidebar-row">
          {link('All projects', '')}
          {summary && (
            <span className="badge">
              {Object.values(summary.counts).reduce(
                (total, count) => total + count,
                0,
              )}
            </span>
          )}
        </div>
        {visible.map((project) => {
          const counts = summary?.project_activity?.[project.id]
          const clone = clones.find((item) => item.project_id === project.id)
          return (
            <div key={project.id} className="project-sidebar-row">
              {link(project.name, project.id, project)}
              {clone && cloneIsActive(clone) && (
                <span
                  className="project-state-dot"
                  role="img"
                  aria-label="Cloning"
                  title="Cloning"
                >
                  …
                </span>
              )}
              {clone && ['failed', 'interrupted'].includes(clone.state) && (
                <span
                  className="project-state-dot"
                  role="img"
                  aria-label="Clone needs attention"
                  title="Clone needs attention"
                >
                  !
                </span>
              )}
              {summary && (
                <span className="badge">
                  {Object.values(counts ?? {}).reduce(
                    (total, count) => total + count,
                    0,
                  )}
                </span>
              )}
            </div>
          )
        })}
        {loading && <p className="project-hint">Loading projects…</p>}
        {error && (
          <button
            type="button"
            className="button button-link"
            title={error}
            onClick={refresh}
          >
            Reload projects
          </button>
        )}
      </div>
      {notice && (
        <p className="project-hint" role="status">
          {notice}{' '}
          <button
            type="button"
            className="button button-link"
            onClick={() => setNotice('')}
          >
            Dismiss
          </button>
        </p>
      )}
      <dialog
        ref={dialog}
        className="surface surface-overlay project-add-dialog"
        aria-label="Add project"
        onCancel={(event) => {
          event.preventDefault()
          if (!busy) close()
        }}
      >
        {adding && (
          <AddProjectPanel
            onBack={close}
            onBusy={setBusy}
            onAdded={(project) => {
              close()
              navigateTo(
                settings
                  ? '/settings?project=' + project.id
                  : projectUrl(project.id),
              )
            }}
          />
        )}
      </dialog>
    </nav>
  )
}
