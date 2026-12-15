import { useEffect, useId, useRef, useState } from 'react'
import { navigateTo } from '../../lib/navigation'
import type { OperationsOverview } from '../tasks/api'
import ProjectIcon from './ProjectIcon'
import { projectUrl } from './projectUrl'
import AddProjectPanel from './AddProjectPanel'
import {
  cloneIsActive,
  isActiveProject,
  updateProject,
  type Project,
} from './api'
import { useProjects } from './projectState'

export default function ProjectSidebar({
  scope,
  summary,
}: {
  scope: string
  summary: OperationsOverview | null
}) {
  const {
    projects,
    clones,
    loading,
    error,
    refresh,
    upsert,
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
  const [actionError, setActionError] = useState('')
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

  async function change(
    project: Project,
    changes: { pinned?: boolean; archive?: boolean },
  ) {
    setActionError('')
    try {
      upsert(await updateProject(project, changes))
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : 'Could not update project.',
      )
      refresh()
    }
  }

  function link(label: string, id: string, title?: string) {
    const href = projectUrl(id)
    return (
      <a
        href={href}
        className="nav-link project-nav-link"
        title={title}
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
        {label}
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
          {summary && <span className="badge">{summary.tasks.length}</span>}
        </div>
        {visible.map((project) => {
          const tasks = summary?.tasks.filter(
            (task) => task.project?.id === project.id,
          )
          const attention = tasks?.filter(
            (task) => task.operations?.group === 'needs_you',
          ).length
          const clone = clones.find((item) => item.project_id === project.id)
          const active = tasks?.filter(
            (task) => task.operations?.group === 'active',
          ).length
          return (
            <div key={project.id} className="project-sidebar-row">
              <ProjectIcon project={project} />
              {link(project.name, project.id, project.path)}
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
              {Boolean(attention || active) && (
                <span
                  className="project-state-dot"
                  role="img"
                  aria-label={attention ? 'Needs you' : 'Active'}
                  title={
                    attention ? attention + ' need you' : active + ' active'
                  }
                >
                  {attention || active}
                </span>
              )}
              {!readOnly && (
                <details className="project-menu">
                  <summary aria-label={`Actions for ${project.name}`}>
                    ⋯
                  </summary>
                  <div className="surface project-menu-items">
                    <button
                      type="button"
                      className="button button-link"
                      onClick={(event) => {
                        event.currentTarget
                          .closest('details')
                          ?.removeAttribute('open')
                        void change(project, { pinned: !project.pinned_at })
                      }}
                    >
                      {project.pinned_at ? 'Unpin' : 'Pin'}
                    </button>
                    <button
                      type="button"
                      className="button button-link"
                      onClick={(event) => {
                        event.currentTarget
                          .closest('details')
                          ?.removeAttribute('open')
                        void change(project, { archive: true })
                      }}
                    >
                      Archive
                    </button>
                    <button
                      type="button"
                      className="button button-link"
                      onClick={(event) => {
                        event.currentTarget
                          .closest('details')
                          ?.removeAttribute('open')
                        navigateTo(`/settings?project=${project.id}`)
                      }}
                    >
                      Project settings
                    </button>
                  </div>
                </details>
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
      {actionError && (
        <p className="project-hint" role="alert">
          {actionError}
        </p>
      )}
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
              navigateTo(projectUrl(project.id))
            }}
          />
        )}
      </dialog>
    </nav>
  )
}
