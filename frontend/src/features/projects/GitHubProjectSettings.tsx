import { useEffect, useRef, useState } from 'react'
import GitHubProjectIssuePicker from '../tasks/GitHubProjectIssuePicker'
import { listWorkflows, type WorkflowDefinition } from '../workflows/api'
import {
  getProjectBranches,
  updateProject,
  type Project,
  type ProjectBranches,
} from './api'
import GitHubRepositoryPicker from './GitHubRepositoryPicker'
import { useProjects } from './projectState'

function settingsFor(project: Project) {
  return {
    github_repository: project.github_repository ?? '',
    github_project_node: project.github_project_node ?? '',
    github_base_branch: project.github_base_branch ?? '',
    github_workflow: project.github_workflow ?? null,
    github_branch_pattern: project.github_branch_pattern ?? '',
    github_refresh_issues: project.github_refresh_issues ?? true,
    github_default_source: project.github_default_source ?? true,
  }
}

export default function GitHubProjectSettings({
  project,
}: {
  project: Project
}) {
  const { upsert, refresh } = useProjects()
  const [base, setBase] = useState(project)
  const [form, setForm] = useState(() => settingsFor(project))
  const [branches, setBranches] = useState<ProjectBranches>()
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>([])
  const [browse, setBrowse] = useState(false)
  const [browseProjects, setBrowseProjects] = useState(false)
  const [boardTitle, setBoardTitle] = useState('')
  const boardDialog = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const stale = base.revision !== project.revision
  const origin = branches?.github_origin
  const saved = settingsFor(base)
  const example = form.github_branch_pattern
    .replaceAll('{issue}', '135')
    .replaceAll('{slug}', 'fix-duplicate-webhook-deliveries')

  useEffect(() => {
    const controller = new AbortController()
    Promise.all([
      getProjectBranches(project.id, controller.signal),
      listWorkflows(controller.signal),
    ])
      .then(([availableBranches, availableWorkflows]) => {
        if (controller.signal.aborted) return
        setBranches(availableBranches)
        setWorkflows(availableWorkflows)
      })
      .catch((cause: Error) => {
        if (!controller.signal.aborted) setError(cause.message)
      })
    return () => controller.abort()
  }, [project.id])

  useEffect(() => {
    if (browseProjects) boardDialog.current?.showModal()
  }, [browseProjects])

  function update<K extends keyof typeof form>(
    key: K,
    value: (typeof form)[K],
  ) {
    setForm((previous) => ({ ...previous, [key]: value }))
    setMessage('')
  }

  function reset() {
    setBase(project)
    setForm(settingsFor(project))
    setError('')
    setMessage('')
  }

  async function save() {
    if (busy || stale) return
    setBusy(true)
    setError('')
    setMessage('')
    const changes = Object.fromEntries(
      (Object.keys(form) as (keyof typeof form)[])
        .filter((key) => saved[key] !== form[key])
        .map((key) => [key, form[key]]),
    )
    try {
      const updated = await updateProject(base, changes)
      setBase(updated)
      setForm(settingsFor(updated))
      upsert(updated)
      setMessage('GitHub defaults saved.')
    } catch (cause) {
      setError((cause as Error).message)
      refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <form
        className="project-add project-github-settings"
        aria-label="Project GitHub settings"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <header className="project-panel-heading">
          <h3>GitHub</h3>
          {saved.github_repository && (
            <a
              href={`https://github.com/${saved.github_repository}`}
              target="_blank"
              rel="noreferrer"
            >
              Open repository
            </a>
          )}
        </header>
        <div className="project-github-fields">
          <label className="field-label">
            Repository
            <input
              className="field"
              placeholder="owner/repository"
              value={form.github_repository}
              onChange={(event) =>
                update('github_repository', event.target.value)
              }
            />
            {saved.github_repository &&
              saved.github_repository === form.github_repository && (
                <small>
                  Repository verified
                  {origin
                    ? origin === saved.github_repository.toLowerCase()
                      ? ' · Local origin matches'
                      : ` · Local origin points to ${origin}`
                    : ''}
                </small>
              )}
          </label>
          <label className="field-label">
            Base branch
            <select
              className="field"
              value={form.github_base_branch}
              onChange={(event) =>
                update('github_base_branch', event.target.value)
              }
            >
              <option value="">Use checkout default</option>
              {Array.from(
                new Set([
                  ...(branches?.branches ?? []),
                  form.github_base_branch,
                ]),
              )
                .filter(Boolean)
                .map((branch) => (
                  <option key={branch} value={branch}>
                    {branch}
                  </option>
                ))}
            </select>
          </label>
          <div className="field-label">
            <span>GitHub Project</span>
            <div className="project-row-actions">
              <button
                type="button"
                className="button button-secondary"
                onClick={() => setBrowseProjects(true)}
              >
                {boardTitle && form.github_project_node
                  ? boardTitle
                  : form.github_project_node
                    ? 'Change linked board'
                    : 'Choose a board'}
              </button>
              {form.github_project_node && (
                <button
                  type="button"
                  className="button button-link"
                  onClick={() => {
                    update('github_project_node', '')
                    setBoardTitle('')
                  }}
                >
                  Clear board
                </button>
              )}
            </div>
          </div>
          <label className="field-label">
            Default workflow
            <select
              className="field"
              value={form.github_workflow ?? ''}
              onChange={(event) =>
                update('github_workflow', event.target.value || null)
              }
            >
              <option value="">Use work type assignment</option>
              {workflows.map((workflow) => (
                <option key={workflow.key} value={workflow.key}>
                  {workflow.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field-label">
            Issue updates
            <select
              className="field"
              value={String(form.github_refresh_issues)}
              onChange={(event) =>
                update('github_refresh_issues', event.target.value === 'true')
              }
            >
              <option value="true">Manual refresh</option>
              <option value="false">Pause issue refresh</option>
            </select>
          </label>
          <label className="field-label">
            Branch name pattern
            <input
              className="field"
              placeholder="feature/{issue}-{slug}"
              value={form.github_branch_pattern}
              onChange={(event) =>
                update('github_branch_pattern', event.target.value)
              }
            />
            {example && (
              <small>
                Example · <code>{example}</code>
              </small>
            )}
          </label>
        </div>
        <div className="project-row-actions">
          <button
            className="button button-secondary"
            type="button"
            aria-expanded={browse}
            onClick={() => setBrowse(!browse)}
          >
            Browse repositories
          </button>
          {origin && (
            <button
              className="button button-link"
              type="button"
              onClick={() => update('github_repository', origin)}
            >
              Use local origin
            </button>
          )}
        </div>
        {browse && (
          <GitHubRepositoryPicker
            disabled={busy}
            onSelect={(repository) => {
              update('github_repository', repository.name)
              setBrowse(false)
            }}
          />
        )}
        <label className="project-github-checkbox">
          <input
            type="checkbox"
            checked={form.github_default_source}
            onChange={(event) =>
              update('github_default_source', event.target.checked)
            }
          />
          Use this repository when importing into {project.name}
        </label>
        {error && (
          <p role="alert" className="feedback feedback-error">
            {error}
          </p>
        )}
        {message && <p role="status">{message}</p>}
        {stale && (
          <p role="alert">
            Project settings changed. Reload the saved GitHub defaults.
          </p>
        )}
        <div className="project-row-actions">
          <button className="button button-primary" disabled={busy || stale}>
            Save GitHub defaults
          </button>
          <button
            className="button button-secondary"
            type="button"
            disabled={busy}
            onClick={reset}
          >
            {stale ? 'Reload saved defaults' : 'Discard'}
          </button>
        </div>
      </form>
      {browseProjects && (
        <dialog
          ref={boardDialog}
          className="surface surface-overlay task-dialog"
          aria-label="Choose a GitHub Project"
          onClose={() => setBrowseProjects(false)}
        >
          <div className="dialog-heading">
            <h2>Choose a GitHub Project</h2>
            <button
              className="button button-quiet"
              aria-label="Close GitHub Project picker"
              onClick={() => setBrowseProjects(false)}
            >
              ×
            </button>
          </div>
          <GitHubProjectIssuePicker
            renderIssue={() => null}
            onProjectSelect={(board) => {
              update('github_project_node', board.id)
              setBoardTitle(board.title)
              setBrowseProjects(false)
            }}
          />
        </dialog>
      )}
    </>
  )
}
