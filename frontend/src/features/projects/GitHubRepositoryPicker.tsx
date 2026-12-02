import { useEffect, useRef, useState } from 'react'
import { getGitHubConnection, type GitHubConnection } from '../settings/api'
import { findGitHubRepositories, type GitHubRepository } from './api'

export default function GitHubRepositoryPicker({
  onSelect,
  disabled,
}: {
  onSelect: (repository: GitHubRepository) => void
  disabled: boolean
}) {
  const [connection, setConnection] = useState<GitHubConnection | null>(null)
  const [repos, setRepos] = useState<GitHubRepository[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(true)
  const [loaded, setLoaded] = useState(false)
  const request = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    getGitHubConnection(controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setConnection(result)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setStatus(
            cause instanceof Error ? cause.message : 'Could not check GitHub.',
          )
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false)
      })
    return () => {
      controller.abort()
      request.current?.abort()
    }
  }, [])

  async function load(repository = '', cursor = '') {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setStatus('')
    try {
      const result = await findGitHubRepositories(
        repository,
        cursor,
        controller.signal,
      )
      if (controller.signal.aborted) return
      setRepos((previous) =>
        cursor
          ? [
              ...previous,
              ...result.repositories.filter(
                (item) => !previous.some((repo) => repo.name === item.name),
              ),
            ]
          : result.repositories,
      )
      setNext(result.next)
      setLoaded(true)
    } catch (cause) {
      if (!controller.signal.aborted)
        setStatus(
          cause instanceof Error
            ? cause.message
            : 'Could not load repositories.',
        )
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  if (!connection && busy) return <p role="status">Checking GitHub…</p>
  if (
    !connection?.available ||
    !connection.account ||
    connection.account.reauthorization_required
  ) {
    return (
      <p className="project-hint" role="status">
        {status ||
          connection?.unavailable_reason ||
          'Connect or reconnect GitHub in Settings to browse repositories.'}
      </p>
    )
  }
  const filter = query.trim().toLocaleLowerCase()
  const results = repos.filter(
    (repo) =>
      filter.includes('/') || repo.name.toLocaleLowerCase().includes(filter),
  )
  return (
    <section className="project-add" aria-label="GitHub repositories">
      <label htmlFor="project-github-query">Find a repository</label>
      <input
        id="project-github-query"
        className="field"
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Filter or enter owner/repository"
        disabled={disabled}
      />
      <div className="project-row-actions">
        <button
          type="button"
          className="button button-secondary"
          disabled={disabled || busy}
          onClick={() => void load()}
        >
          Browse repositories
        </button>
        <button
          type="button"
          className="button button-secondary"
          disabled={disabled || busy || !filter}
          onClick={() => void load(query.trim())}
        >
          Find exact repository
        </button>
      </div>
      {busy && <p role="status">Loading repositories…</p>}
      {status && (
        <p className="feedback feedback-error form-error" role="alert">
          {status}
        </p>
      )}
      <div className="project-list">
        {results.map((repo) => (
          <button
            key={repo.name}
            type="button"
            className="button button-quiet project-option"
            disabled={disabled || busy}
            onClick={() => onSelect(repo)}
          >
            {repo.name}
            {repo.private && ' · Private'}
          </button>
        ))}
      </div>
      {loaded && !busy && !status && !results.length && (
        <p className="project-hint">
          No matching repositories. Check the linked account’s access or use a
          Git URL.
        </p>
      )}
      {next && (
        <button
          type="button"
          className="button button-link"
          disabled={disabled || busy}
          onClick={() => void load('', next)}
        >
          Load more repositories
        </button>
      )}
    </section>
  )
}
