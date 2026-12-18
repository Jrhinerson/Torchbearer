import { useEffect, useId, useState } from 'react'
import { navigateTo } from '../../lib/navigation'
import {
  getRouting,
  type Approach,
  type FrontierAgent,
  type Routing,
} from '../tasks/api'
import { listWorkTypes, type WorkType } from '../workflows/api'
import {
  isActiveProject,
  updateProject,
  type Project,
  type ProjectUpdate,
} from './api'
import CloneStatus from './CloneStatus'
import ManageProjects from './ManageProjects'
import ProjectIcon from './ProjectIcon'
import { projectUrl } from './projectUrl'
import { useProjects } from './projectState'
import { useProjectReadiness } from './useProjectReadiness'
import GitHubProjectSettings from './GitHubProjectSettings'

function Defaults({ project }: { project: Project }) {
  const { upsert, refresh } = useProjects()
  const [base, setBase] = useState(project)
  const [defaults, setDefaults] = useState(() => readDefaults(project))
  const [catalogue, setCatalogue] = useState<{
    routing: Routing
    workTypes: WorkType[]
  }>()
  const [catalogueError, setCatalogueError] = useState('')
  const [request, setRequest] = useState(0)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const id = useId()
  const stale = base.revision !== project.revision
  const disabled = busy || !catalogue || Boolean(catalogue.routing.read_only)

  useEffect(() => {
    const controller = new AbortController()
    Promise.all([
      getRouting(controller.signal),
      listWorkTypes(controller.signal),
    ])
      .then(([routing, workTypes]) => {
        if (!controller.signal.aborted) {
          setCatalogue({ routing, workTypes })
          setCatalogueError('')
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setCatalogueError(
            cause instanceof Error ? cause.message : 'Could not load defaults.',
          )
      })
    return () => controller.abort()
  }, [request])

  function reload() {
    setBase(project)
    setDefaults(readDefaults(project))
    setMessage('')
    setError('')
  }

  async function save(changes: ProjectUpdate, section: 'defaults' | 'emblem') {
    if (disabled || stale) return
    setBusy(true)
    setMessage('')
    setError('')
    try {
      const updated = await updateProject(base, changes)
      setBase(updated)
      if (section === 'defaults') setDefaults(readDefaults(updated))
      upsert(updated)
      setMessage(
        section === 'defaults'
          ? 'Project settings saved.'
          : 'Automatic project emblem applied.',
      )
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not save project settings.',
      )
      refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="project-add project-defaults"
      onSubmit={(event) => {
        event.preventDefault()
        void save(defaults, 'defaults')
      }}
      aria-label="Project defaults"
      aria-busy={busy}
    >
      <h3>Task defaults and appearance</h3>
      <label htmlFor={`${id}-mode`}>Default approach</label>
      <select
        id={`${id}-mode`}
        className="field"
        value={defaults.default_routing_mode ?? ''}
        disabled={disabled}
        onChange={(event) => {
          const mode = (event.target.value || null) as Approach | null
          setDefaults({
            ...defaults,
            default_routing_mode: mode,
            ...(mode === 'local_only' && { default_frontier_agent: null }),
          })
        }}
      >
        <option value="">Application default</option>
        {catalogue?.routing.approaches.map((item) => (
          <option key={item.id} value={item.id}>
            {item.label}
          </option>
        ))}
      </select>
      {defaults.default_routing_mode !== 'local_only' && (
        <>
          <label htmlFor={`${id}-agent`}>Default frontier agent</label>
          <select
            id={`${id}-agent`}
            className="field"
            value={defaults.default_frontier_agent ?? ''}
            disabled={disabled}
            onChange={(event) =>
              setDefaults({
                ...defaults,
                default_frontier_agent: (event.target.value ||
                  null) as FrontierAgent | null,
              })
            }
          >
            <option value="">Application default</option>
            {catalogue?.routing.agents
              .filter((agent) => agent.kind === 'frontier')
              .map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.label}
                  {agent.available ? '' : ' · Not installed'}
                </option>
              ))}
          </select>
        </>
      )}
      <label htmlFor={`${id}-type`}>Default work type</label>
      <select
        id={`${id}-type`}
        className="field"
        value={defaults.default_work_type ?? ''}
        disabled={disabled}
        onChange={(event) =>
          setDefaults({
            ...defaults,
            default_work_type: event.target.value || null,
          })
        }
      >
        <option value="">Application default</option>
        {catalogue?.workTypes.map((item) => (
          <option key={item.key} value={item.key}>
            {item.name}
          </option>
        ))}
      </select>
      <div className="project-emblem-preview">
        <ProjectIcon project={project} />
        <span>{project.emblem ? 'Automatic emblem' : 'Saved emblem'}</span>
        {project.emblem === null && (
          <button
            type="button"
            className="button button-secondary"
            disabled={disabled || stale}
            onClick={() =>
              void save({ icon: 'folder', color: 'gold' }, 'emblem')
            }
          >
            Use automatic emblem
          </button>
        )}
      </div>
      {catalogueError && (
        <p role="alert">
          {catalogueError}{' '}
          <button
            type="button"
            className="button button-link"
            onClick={() => setRequest((value) => value + 1)}
          >
            Reload options
          </button>
        </p>
      )}
      {stale && (
        <p role="alert">
          Project settings changed. Reload saved defaults before editing.
        </p>
      )}
      {error && (
        <p role="alert" className="feedback feedback-error">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      <div className="project-row-actions">
        <button
          type="submit"
          className="button button-primary"
          disabled={disabled || stale}
        >
          Save project defaults
        </button>
        <button
          type="button"
          className="button button-secondary"
          disabled={disabled || stale}
          onClick={() =>
            setDefaults({
              ...defaults,
              default_routing_mode: null,
              default_frontier_agent: null,
              default_work_type: null,
            })
          }
        >
          Use application defaults
        </button>
        {stale && (
          <button
            type="button"
            className="button button-secondary"
            disabled={busy}
            onClick={reload}
          >
            Reload saved defaults
          </button>
        )}
      </div>
    </form>
  )
}

function readDefaults(
  project: Project,
): Required<
  Pick<
    ProjectUpdate,
    'default_routing_mode' | 'default_frontier_agent' | 'default_work_type'
  >
> {
  return {
    default_routing_mode: project.default_routing_mode,
    default_frontier_agent: project.default_frontier_agent,
    default_work_type: project.default_work_type,
  }
}

export default function ProjectSettings({ projectId }: { projectId: string }) {
  const { projects, clones, loading, error, refresh } = useProjects()
  const project = projects.find((item) => item.id === projectId)
  const readiness = useProjectReadiness(project?.id)
  const [section, setSection] = useState<'general' | 'defaults' | 'github'>(
    'general',
  )
  if (!project)
    return (
      <section className="connections-section" aria-label="Project settings">
        <p role="status">
          {loading ? 'Loading project…' : error || 'Project unavailable.'}
        </p>
        {error && (
          <button
            type="button"
            className="button button-secondary"
            onClick={refresh}
          >
            Reload project
          </button>
        )}
        <button
          type="button"
          className="button button-link"
          onClick={() => navigateTo('/settings?section=projects')}
        >
          All project settings
        </button>
      </section>
    )
  return (
    <section className="connections-section" aria-label="Project settings">
      <div className="surface project-settings-panel">
        <header className="project-panel-heading">
          <h2>{project.name}</h2>
          <button
            type="button"
            className="button button-link"
            onClick={() => navigateTo('/settings?section=projects')}
          >
            All project settings
          </button>
        </header>
        <p className="project-ready-message" role="status">
          {readiness?.state === 'ready'
            ? 'Ready for agent work'
            : readiness?.message || 'Checking project folder…'}
        </p>
        {isActiveProject(project) && (
          <button
            type="button"
            className="button button-link"
            onClick={() => navigateTo(projectUrl(project.id))}
          >
            Open project
          </button>
        )}
        <CloneStatus
          clone={clones.find((clone) => clone.project_id === project.id)}
        />
        {isActiveProject(project) && (
          <nav
            className="project-row-actions"
            aria-label="Project settings sections"
          >
            {(
              [
                ['general', 'General'],
                ['defaults', 'Task defaults'],
                ['github', 'GitHub'],
              ] as const
            ).map(([key, title]) => (
              <button
                type="button"
                className={`button ${section === key ? 'button-secondary' : 'button-quiet'}`}
                aria-pressed={section === key}
                key={key}
                onClick={() => setSection(key)}
              >
                {title}
              </button>
            ))}
          </nav>
        )}
        {section === 'general' && <ManageProjects projectId={project.id} />}
        {isActiveProject(project) && section !== 'github' && (
          <Defaults key={project.id} project={project} />
        )}
        {isActiveProject(project) && section === 'github' && (
          <GitHubProjectSettings key={project.id} project={project} />
        )}
      </div>
    </section>
  )
}
