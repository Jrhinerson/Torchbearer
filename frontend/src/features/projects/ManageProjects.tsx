import { useState } from 'react'
import { navigateTo } from '../../lib/navigation'
import ProjectIcon from './ProjectIcon'
import {
  isActiveProject,
  removeProject,
  renameProject,
  updateProject,
  type Project,
} from './api'
import { useProjects } from './projectState'

export default function ManageProjects({
  disabled,
  onBusy,
  onBack,
  onChanged,
  projectId,
}: {
  disabled?: boolean
  onBusy?: (busy: boolean) => void
  onBack?: () => void
  onChanged?: (project: Project) => void
  projectId?: string
}) {
  const { projects: all, upsert, refresh } = useProjects()
  const projects = projectId
    ? all.filter((project) => project.id === projectId)
    : onBack
      ? all.filter(isActiveProject)
      : all
  const [editing, setEditing] = useState<{
    id: string
    revision: number
  } | null>(null)
  const [rename, setRename] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const blocked = disabled || busy

  function apply(project: Project) {
    upsert(project)
    onChanged?.(project)
  }

  async function run(action: () => Promise<void>) {
    if (blocked) return
    setError('')
    setBusy(true)
    onBusy?.(true)
    try {
      await action()
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not update the project.',
      )
      refresh()
    } finally {
      setBusy(false)
      onBusy?.(false)
    }
  }

  return (
    <div className="project-management" aria-busy={busy}>
      <>
        <div className="project-panel-heading">
          <strong>Manage projects</strong>
          {onBack && (
            <button
              type="button"
              className="button button-link"
              disabled={blocked}
              onClick={onBack}
            >
              Back to projects
            </button>
          )}
        </div>
        <p className="project-hint">
          Removing a project keeps its files and existing tasks.
        </p>
        <div className="project-list">
          {projects.map((project) => (
            <div className="managed-project" key={project.id}>
              <div className="project-summary">
                <strong className="project-name">
                  <ProjectIcon project={project} />
                  <span>{project.name}</span>
                </strong>
                <span className="project-path">{project.path}</span>
                {project.removed ? (
                  <small>Removed</small>
                ) : project.archived_at ? (
                  <small>Archived</small>
                ) : null}
              </div>
              {editing?.id === project.id ? (
                <>
                  <label className="sr-only" htmlFor="rename-project">
                    New project name
                  </label>
                  <input
                    className="field"
                    id="rename-project"
                    value={rename}
                    onChange={(event) => setRename(event.target.value)}
                    disabled={blocked}
                    maxLength={200}
                    autoFocus
                  />
                  <div className="project-row-actions">
                    <button
                      type="button"
                      className="button button-link"
                      disabled={blocked || !rename.trim()}
                      onClick={() =>
                        run(async () => {
                          const updated = await renameProject(
                            project.id,
                            rename.trim(),
                            editing.revision,
                          )
                          apply(updated)
                          setEditing(null)
                        })
                      }
                    >
                      {busy ? 'Saving…' : 'Save name'}
                    </button>
                    <button
                      type="button"
                      className="button button-link"
                      disabled={blocked}
                      onClick={() => setEditing(null)}
                    >
                      Cancel rename
                    </button>
                  </div>
                </>
              ) : !isActiveProject(project) ? (
                <button
                  type="button"
                  className="button button-secondary"
                  disabled={blocked}
                  onClick={() =>
                    void run(async () =>
                      apply(
                        await updateProject(
                          project,
                          project.removed
                            ? { removed: false }
                            : { archive: false },
                        ),
                      ),
                    )
                  }
                >
                  Restore {project.name}
                </button>
              ) : (
                <div className="project-row-actions">
                  {!projectId && (
                    <button
                      type="button"
                      className="button button-link"
                      disabled={blocked}
                      onClick={() =>
                        navigateTo(`/settings?project=${project.id}`)
                      }
                    >
                      Project settings
                    </button>
                  )}
                  {projectId && (
                    <button
                      type="button"
                      className="button button-link"
                      disabled={blocked}
                      onClick={() =>
                        void run(async () =>
                          apply(
                            await updateProject(project, {
                              pinned: !project.pinned_at,
                            }),
                          ),
                        )
                      }
                    >
                      {project.pinned_at ? 'Unpin' : 'Pin'}
                    </button>
                  )}
                  {projectId && (
                    <button
                      type="button"
                      className="button button-link"
                      disabled={blocked}
                      onClick={() =>
                        void run(async () =>
                          apply(
                            await updateProject(project, { archive: true }),
                          ),
                        )
                      }
                    >
                      Archive
                    </button>
                  )}
                  <button
                    type="button"
                    className="button button-link"
                    aria-label={`Rename ${project.name}`}
                    disabled={blocked}
                    onClick={() => {
                      setEditing({ id: project.id, revision: project.revision })
                      setRename(project.name)
                      setError('')
                    }}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    className="button button-link button-destructive remove-project-button"
                    aria-label={`Remove ${project.name}`}
                    disabled={blocked}
                    onClick={() => {
                      if (
                        !window.confirm(
                          `Remove "${project.name}" from saved projects? Its files and existing tasks will be kept.`,
                        )
                      )
                        return
                      void run(async () => {
                        await removeProject(project.id, project.revision)
                        apply({
                          ...project,
                          archived: true,
                          removed: true,
                          archived_at: null,
                          revision: project.revision + 1,
                        })
                      })
                    }}
                  >
                    Remove
                  </button>
                </div>
              )}
            </div>
          ))}
          {projects.length === 0 && (
            <p className="project-hint">No saved projects.</p>
          )}
        </div>
      </>
      {error && (
        <p className="feedback feedback-error form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
