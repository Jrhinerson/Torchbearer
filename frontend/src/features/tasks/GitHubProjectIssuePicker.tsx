import { useEffect, useState } from 'react'
import { ApiError } from '../../lib/api'
import { navigateTo } from '../../lib/navigation'
import { writeJson } from './api'
import type { GitHubIssue } from './GitHubIssuePicker'

type Board = { id: string; title: string; number: number }
type IssueState = 'open' | 'closed'
type Page = { items: Board[] | GitHubIssue[]; next: string | null }

export default function GitHubProjectIssuePicker({
  onSelect,
}: {
  onSelect: (issue: GitHubIssue) => void
}) {
  const [owners, setOwners] = useState<string[]>([])
  const [ownerInput, setOwnerInput] = useState('')
  const [customOwner, setCustomOwner] = useState(false)
  const [owner, setOwner] = useState('')
  const [ownerError, setOwnerError] = useState<ApiError | null>(null)
  const [ownerRetry, setOwnerRetry] = useState(0)
  const [board, setBoard] = useState<Board | null>(null)
  const [repositoryInput, setRepositoryInput] = useState('')
  const [repository, setRepository] = useState('')
  const [state, setState] = useState<IssueState>('open')
  const [cursors, setCursors] = useState([''])
  const [result, setResult] = useState<Page | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [retry, setRetry] = useState(0)
  const cursor = cursors[cursors.length - 1]

  useEffect(() => {
    const controller = new AbortController()
    writeJson<{ owners: string[] }>(
      'connections/github/project-owners/',
      'POST',
      {},
      controller.signal,
    )
      .then(({ owners: found }) => {
        if (controller.signal.aborted) return
        setOwners(found)
        setOwner((previous) => previous || (found[0] ?? ''))
      })
      .catch((cause: ApiError) => {
        if (!controller.signal.aborted) setOwnerError(cause)
      })
    return () => controller.abort()
  }, [ownerRetry])

  useEffect(() => {
    if (!owner) return
    const controller = new AbortController()
    const path = board ? 'project-issues/' : 'projects/'
    const filters = board ? { project: board.id, repository, state } : { owner }
    writeJson<Page>(
      `connections/github/${path}`,
      'POST',
      { ...filters, cursor },
      controller.signal,
    )
      .then((page) => {
        if (!controller.signal.aborted) setResult(page)
      })
      .catch((cause: ApiError) => {
        if (!controller.signal.aborted) setError(cause)
      })
    return () => controller.abort()
  }, [board, cursor, owner, repository, state, retry])

  function reloadPage(nextCursors = ['']) {
    setCursors(nextCursors)
    setResult(null)
    setError(null)
    setRetry((value) => value + 1)
  }

  function openBoard(next: Board | null) {
    setBoard(next)
    setRepositoryInput('')
    setRepository('')
    setState('open')
    reloadPage()
  }

  return (
    <>
      {board ? (
        <>
          <button
            type="button"
            className="button button-secondary"
            onClick={() => openBoard(null)}
          >
            Back to projects
          </button>
          <p className="composer-description">{board.title}</p>
          <form
            className="github-picker-controls"
            onSubmit={(event) => {
              event.preventDefault()
              setRepository(repositoryInput.trim())
              reloadPage()
            }}
          >
            <label className="field-label">
              Repository
              <input
                className="field"
                type="search"
                placeholder="All repositories"
                value={repositoryInput}
                maxLength={140}
                onChange={(event) => setRepositoryInput(event.target.value)}
              />
            </label>
            <label className="field-label">
              Issue state
              <select
                className="field"
                value={state}
                onChange={(event) => {
                  setState(event.target.value === 'closed' ? 'closed' : 'open')
                  reloadPage()
                }}
              >
                <option value="open">Open</option>
                <option value="closed">Closed</option>
              </select>
            </label>
            <button type="submit" className="button button-secondary">
              Apply repository filter
            </button>
          </form>
        </>
      ) : (
        <>
          <form
            className="github-picker-controls"
            onSubmit={(event) => {
              event.preventDefault()
              if (ownerInput.trim()) {
                const entered = ownerInput.trim()
                setOwner(entered)
                setCustomOwner(!owners.includes(entered))
                setOwnerError(null)
                reloadPage()
              }
            }}
          >
            <label className="field-label">
              Owner
              <select
                className="field"
                value={customOwner ? '' : owner}
                disabled={!owners.length}
                onChange={(event) => {
                  const selected = event.target.value
                  setCustomOwner(!selected)
                  if (selected) {
                    setOwner(selected)
                    reloadPage()
                  }
                }}
              >
                {!owners.length && <option value="">Loading owners...</option>}
                {owners.map((login) => (
                  <option value={login} key={login}>
                    {login}
                  </option>
                ))}
                <option value="">Other owner...</option>
              </select>
            </label>
            {customOwner && (
              <label className="field-label">
                GitHub user or organization
                <input
                  className="field"
                  value={ownerInput}
                  maxLength={39}
                  onChange={(event) => setOwnerInput(event.target.value)}
                />
              </label>
            )}
            {customOwner && (
              <button
                type="submit"
                className="button button-secondary"
                disabled={!ownerInput.trim()}
              >
                Find projects
              </button>
            )}
          </form>
          {owner && (
            <p className="composer-description">
              Choose a GitHub project from {owner}.
            </p>
          )}
        </>
      )}
      {!result && !error && !ownerError && (
        <p role="status">Loading from GitHub…</p>
      )}
      {(error || ownerError) && (
        <div className="feedback feedback-error" role="alert">
          <p>{(error || ownerError)?.message}</p>
          {(error || ownerError)?.status === 409 ? (
            <button
              type="button"
              className="button button-secondary"
              onClick={() => navigateTo('/settings')}
            >
              Open Settings
            </button>
          ) : (
            (error || ownerError) && (
              <button
                type="button"
                className="button button-secondary"
                onClick={() => {
                  if (ownerError) {
                    setOwnerError(null)
                    setOwnerRetry((value) => value + 1)
                  } else {
                    reloadPage(cursors)
                  }
                }}
              >
                Try again
              </button>
            )
          )}
        </div>
      )}
      {result && (
        <>
          {result.items.length ? (
            <ul className="github-picker-list">
              {result.items.map((item) =>
                'repository' in item ? (
                  <li key={`${item.repository}#${item.number}`}>
                    <button
                      type="button"
                      className="button button-secondary github-project-issue"
                      onClick={() => onSelect(item)}
                    >
                      <span>
                        #{item.number} {item.title}
                      </span>
                      <small>{item.repository}</small>
                    </button>
                  </li>
                ) : (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="button button-secondary"
                      onClick={() => openBoard(item)}
                    >
                      {item.title}
                    </button>
                  </li>
                ),
              )}
            </ul>
          ) : (
            <p role="status">
              {board ? 'No issues on this page.' : 'No projects on this page.'}
            </p>
          )}
          {(cursors.length > 1 || result.next) && (
            <div className="dialog-actions">
              <button
                type="button"
                className="button button-secondary"
                disabled={cursors.length === 1}
                onClick={() => reloadPage(cursors.slice(0, -1))}
              >
                Previous page
              </button>
              <button
                type="button"
                className="button button-secondary"
                disabled={!result.next}
                onClick={() => {
                  if (result.next) reloadPage([...cursors, result.next])
                }}
              >
                Next page
              </button>
            </div>
          )}
        </>
      )}
    </>
  )
}
