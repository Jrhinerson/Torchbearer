import { useEffect, useRef, useState } from 'react'
import { addProject, type Project } from './api'
import FolderBrowser from './FolderBrowser'
import { useProjects } from './projectState'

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
  const { upsert } = useProjects()
  const [source, setSource] = useState<'local' | 'clone'>('local')
  const [path, setPath] = useState('')
  const [url, setUrl] = useState('')
  const [name, setName] = useState('')
  const [browsing, setBrowsing] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const urlInput = useRef<HTMLInputElement>(null)
  const changeFolderButton = useRef<HTMLButtonElement>(null)
  const blocked = disabled || busy

  useEffect(() => {
    if (!browsing && source === 'local') changeFolderButton.current?.focus()
    if (!browsing && source === 'clone') urlInput.current?.focus()
  }, [source, browsing])

  function changeSource(next: typeof source) {
    setSource(next)
    setPath('')
    setBrowsing(next === 'local')
    setError('')
  }

  async function handleAdd() {
    if (blocked) return
    setError('')
    setBusy(true)
    onBusy?.(true)
    try {
      const project = await addProject({
        source,
        path: path.trim(),
        ...(name.trim() && { name: name.trim() }),
        ...(source === 'clone' && { url: url.trim() }),
      })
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
        </div>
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
        {source === 'clone' && (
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
            onClone={
              source === 'local' ? () => changeSource('clone') : undefined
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
              setPath(
                source === 'local'
                  ? folder
                  : `${folder.replace(/[\\/]$/, '')}${folder.includes('\\') ? '\\' : '/'}${repoName}`,
              )
              setBrowsing(false)
            }}
          />
        )}
        <p className="project-hint">
          {source === 'local'
            ? 'Use an existing folder on the machine running Torchbearer.'
            : 'The parent folder must exist. Git uses this machine?s credentials; cloning can take up to two minutes.'}
        </p>
        <label className="field-label" htmlFor="project-name">
          Project name <span className="optional">defaults to folder name</span>
        </label>
        <input
          className="field"
          id="project-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Optional display name"
          maxLength={200}
          disabled={blocked}
        />
        <div className="project-panel-actions">
          <button
            type="button"
            className="button button-primary"
            disabled={
              blocked ||
              !path.trim() ||
              browsing ||
              (source === 'clone' && !url.trim())
            }
            onClick={handleAdd}
          >
            {busy
              ? source === 'clone'
                ? 'Cloning repository?'
                : 'Adding project?'
              : source === 'clone'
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
