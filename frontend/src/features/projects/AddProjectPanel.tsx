import { useEffect, useRef, useState } from 'react'
import {
  addProject,
  createManagedProject,
  getProjectsRoot,
  startClone,
  type Project,
} from './api'
import GitHubRepositoryPicker from './GitHubRepositoryPicker'
import FolderBrowser from './FolderBrowser'
import { useProjects } from './projectState'

function childPath(parent: string, name: string) {
  const separator = parent.includes('\\') ? '\\' : '/'
  return `${parent.replace(/[\\/]+$/, '')}${separator}${name}`
}

function projectSlug(name: string) {
  const slug = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64)
    .replace(/-$/, '')
  return /^(con|prn|aux|nul|(com|lpt)[0-9])$/.test(slug)
    ? `project-${slug}`
    : slug || 'project'
}

export default function AddProjectPanel({
  disabled,
  onBack,
  onBusy,
  onAdded,
}: {
  disabled?: boolean
  onBack: () => void
  onBusy?: (busy: boolean) => void
  onAdded: (project: Project) => void
}) {
  const { upsert, upsertClone, setNotice } = useProjects()
  const [source, setSource] = useState<'local' | 'clone' | 'new' | 'github'>(
    'local',
  )
  const [path, setPath] = useState('')
  const [root, setRoot] = useState('')
  const [url, setUrl] = useState('')
  const [githubRepo, setGitHubRepo] = useState('')
  const [name, setName] = useState('')
  const [browsing, setBrowsing] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const cloneRequest = useRef<{ input: string; key: string }>(null)
  const urlInput = useRef<HTMLInputElement>(null)
  const changeFolderButton = useRef<HTMLButtonElement>(null)
  const blocked = disabled || busy
  const managedParent = path || root
  const isClone = source === 'clone' || source === 'github'

  useEffect(() => {
    if (!browsing && source === 'local') changeFolderButton.current?.focus()
    if (!browsing && source === 'clone') urlInput.current?.focus()
  }, [source, browsing])

  useEffect(() => {
    if (source !== 'new') return
    const controller = new AbortController()
    getProjectsRoot(controller.signal)
      .then(({ root }) => {
        if (!controller.signal.aborted) setRoot(root)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [source])

  function changeSource(next: typeof source) {
    setSource(next)
    setPath('')
    setUrl('')
    setGitHubRepo('')
    setBrowsing(next === 'local')
    setError('')
  }

  async function handleAdd() {
    if (blocked) return
    setError('')
    setBusy(true)
    onBusy?.(true)
    try {
      if (source === 'new') {
        const result = await createManagedProject(
          name.trim(),
          path || undefined,
        )
        upsert(result.project)
        setNotice(
          result.warning ? `${result.project.name}: ${result.warning}` : '',
        )
        onAdded(result.project)
        return
      }
      const input = {
        path: path.trim(),
        ...(name.trim() && { name: name.trim() }),
      }
      if (isClone) {
        const clone = { ...input, url: url.trim() }
        const identity = JSON.stringify(clone)
        if (cloneRequest.current?.input !== identity) {
          cloneRequest.current = { input: identity, key: crypto.randomUUID() }
        }
        const result = await startClone({
          ...clone,
          request_key: cloneRequest.current.key,
        })
        upsert(result.project)
        upsertClone(result.operation)
        onAdded(result.project)
        return
      }
      const project = await addProject({ ...input, source: 'local' })
      upsert(project)
      onAdded(project)
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not add the project.',
      )
    } finally {
      setBusy(false)
      onBusy?.(false)
    }
  }

  return (
    <div className="project-add" aria-busy={busy}>
      <>
        <div className="project-panel-heading">
          <strong>Add project</strong>
          <button
            type="button"
            className="button button-link"
            disabled={blocked}
            onClick={() => onBack()}
          >
            Back to projects
          </button>
        </div>
        <div className="project-sources" aria-label="Project source">
          <button
            type="button"
            className="button button-secondary"
            aria-pressed={source === 'local'}
            disabled={blocked}
            onClick={() => changeSource('local')}
          >
            Local folder
          </button>
          <button
            type="button"
            className="button button-secondary"
            aria-pressed={source === 'clone'}
            disabled={blocked}
            onClick={() => changeSource('clone')}
          >
            Clone a Git URL
          </button>
          <button
            type="button"
            className="button button-secondary"
            aria-pressed={source === 'new'}
            disabled={blocked}
            onClick={() => changeSource('new')}
          >
            New project
          </button>
          <button
            type="button"
            className="button button-secondary"
            aria-pressed={source === 'github'}
            disabled={blocked}
            onClick={() => changeSource('github')}
          >
            GitHub
          </button>
        </div>
        {source === 'github' &&
          (githubRepo ? (
            <div className="selected-project-folder">
              <strong>{githubRepo}</strong>
              <button
                type="button"
                className="button button-link"
                disabled={blocked}
                onClick={() => changeSource('github')}
              >
                Choose another
              </button>
            </div>
          ) : (
            <GitHubRepositoryPicker
              disabled={Boolean(blocked)}
              onSelect={(repo) => {
                setGitHubRepo(repo.name)
                setUrl(repo.clone_url)
              }}
            />
          ))}
        {source === 'clone' && (
          <>
            <label className="field-label" htmlFor="project-url">
              Git URL
            </label>
            <input
              className="field"
              id="project-url"
              ref={urlInput}
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://github.com/owner/repo.git"
              disabled={blocked}
              maxLength={2048}
            />
          </>
        )}
        {isClone && (source === 'clone' || githubRepo) && (
          <>
            <label className="field-label" htmlFor="project-path">
              Clone destination
            </label>
            <div className="project-input-row">
              <input
                className="field"
                id="project-path"
                value={path}
                onChange={(event) => setPath(event.target.value)}
                placeholder="Full path to a new folder"
                disabled={blocked}
                maxLength={4096}
              />
              <button
                type="button"
                className="button button-secondary"
                disabled={blocked}
                onClick={() => setBrowsing((current) => !current)}
              >
                Browse parent
              </button>
            </div>
          </>
        )}
        {source === 'new' && (
          <div className="selected-project-folder">
            <span className="project-summary">
              <strong>Project location</strong>
              <span className="folder-current-path">
                {managedParent && name.trim()
                  ? childPath(managedParent, projectSlug(name))
                  : managedParent || 'Managed projects folder'}
              </span>
            </span>
            <button
              type="button"
              className="button button-secondary"
              onClick={() => setBrowsing(true)}
              disabled={blocked}
            >
              Browse parent
            </button>
            {path && (
              <button
                type="button"
                className="button button-link"
                onClick={() => setPath('')}
                disabled={blocked}
              >
                Use default parent
              </button>
            )}
          </div>
        )}
        {source === 'local' && path && !browsing && (
          <div className="selected-project-folder">
            <span className="project-summary">
              <strong>Selected folder</strong>
              <span className="folder-current-path">{path}</span>
            </span>
            <button
              type="button"
              className="button button-secondary"
              ref={changeFolderButton}
              disabled={blocked}
              onClick={() => setBrowsing(true)}
            >
              Change folder
            </button>
          </div>
        )}
        {browsing && (
          <FolderBrowser
            alternatives={
              source === 'local'
                ? [
                    {
                      label: 'Clone a Git URL',
                      select: () => changeSource('clone'),
                    },
                    { label: 'New project', select: () => changeSource('new') },
                    { label: 'GitHub', select: () => changeSource('github') },
                  ]
                : undefined
            }
            initialPath={source === 'local' ? path || undefined : undefined}
            onCancel={() => {
              if (source === 'local' && !path) onBack()
              else setBrowsing(false)
            }}
            onChoose={(folder) => {
              const repoName =
                url
                  .split(/[/:]/)
                  .filter(Boolean)
                  .at(-1)
                  ?.replace(/\.git$/, '') || 'repository'
              setPath(!isClone ? folder : childPath(folder, repoName))
              setBrowsing(false)
            }}
          />
        )}
        {source !== 'new' && (
          <p className="project-hint">
            {source === 'local'
              ? 'Use an existing folder on the machine running Torchbearer.'
              : 'The parent folder must exist. Git uses this machine’s credentials; you can draft tasks while Git clones.'}
          </p>
        )}
        <label className="field-label" htmlFor="project-name">
          Project name{' '}
          {source !== 'new' && (
            <span className="optional">defaults to folder name</span>
          )}
        </label>
        <input
          className="field"
          id="project-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={
            source === 'new' ? 'Name your project' : 'Optional display name'
          }
          maxLength={200}
          disabled={blocked}
        />
        <div className="project-panel-actions">
          <button
            type="button"
            className="button button-primary"
            disabled={
              blocked ||
              (source === 'new' ? !name.trim() : !path.trim()) ||
              browsing ||
              (isClone && !url.trim())
            }
            onClick={handleAdd}
          >
            {busy
              ? isClone
                ? 'Queueing clone…'
                : 'Adding project…'
              : source === 'new'
                ? 'Create project'
                : isClone
                  ? 'Clone and select project'
                  : 'Add and select project'}
          </button>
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
