import { useEffect, useRef, useState } from 'react'
import { ApiError } from '../../lib/api'
import { navigateTo } from '../../lib/navigation'
import { autoConnectGitHub, getGitHubConnection } from '../settings/api'
import { writeJson } from './api'
import GitHubProjectIssuePicker from './GitHubProjectIssuePicker'
import GitHubIssueRow from './GitHubIssueRow'

export interface GitHubIssue {
  repository: string
  number: number
  title: string
  body: string
  assignees?: { login: string; name: string; avatar_url: string }[]
}

type Repository = { name: string }
type Step =
  | { kind: 'repositories' }
  | {
      kind: 'issues'
      repository: string
      state: 'open' | 'closed'
    }

type Row =
  | { kind: 'repository'; repository: Repository }
  | { kind: 'issue'; issue: GitHubIssue }

type Page<T> = { items: T[]; has_next: boolean }

async function ensureGitHubConnection(signal: AbortSignal) {
  let connection = await getGitHubConnection(signal)
  if (connection.available && !connection.account) {
    connection = await autoConnectGitHub(signal)
  }
  if (!connection.available) {
    throw new ApiError(connection.unavailable_reason, 503)
  }
  if (!connection.account || connection.account.reauthorization_required) {
    throw new ApiError(
      'Connect or reconnect GitHub in Settings to continue.',
      409,
    )
  }
}

async function browse(
  step: Step,
  page: number,
  signal: AbortSignal,
): Promise<Page<Row>> {
  const read = <T,>(filters: object = {}) =>
    writeJson<Page<T>>(
      'connections/github/browse/',
      'POST',
      { page, ...filters },
      signal,
    )

  switch (step.kind) {
    case 'repositories': {
      const result = await read<Repository>()
      return {
        ...result,
        items: result.items.map((repository) => ({
          kind: 'repository',
          repository,
        })),
      }
    }
    case 'issues': {
      const result = await read<GitHubIssue>({
        repository: step.repository,
        state: step.state,
      })
      return {
        ...result,
        items: result.items.map((issue) => ({ kind: 'issue', issue })),
      }
    }
  }
}

export default function GitHubIssuePicker({
  onDismiss,
  onSelect,
}: {
  onDismiss: () => void
  onSelect: (issue: GitHubIssue) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [connectionReady, setConnectionReady] = useState(false)
  const [mode, setMode] = useState<'repositories' | 'projects'>('repositories')
  const [step, setStep] = useState<Step>({ kind: 'repositories' })
  const [page, setPage] = useState(1)
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<Page<Row> | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const loading = !result && !error

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  useEffect(() => {
    if (mode !== 'repositories') return
    const controller = new AbortController()
    async function load() {
      if (!connectionReady) {
        await ensureGitHubConnection(controller.signal)
        if (!controller.signal.aborted) setConnectionReady(true)
        return
      }
      const data = await browse(step, page, controller.signal)
      if (!controller.signal.aborted) setResult(data)
    }
    load().catch((cause: unknown) => {
      if (!controller.signal.aborted)
        setError(
          cause instanceof ApiError
            ? cause
            : new ApiError('Could not load GitHub.'),
        )
    })
    return () => controller.abort()
  }, [connectionReady, mode, step, page, retry])

  function changePage(nextPage: number, nextStep = step) {
    setResult(null)
    setError(null)
    setStep(nextStep)
    setPage(nextPage)
  }

  function select(row: Row) {
    if (row.kind === 'repository')
      changePage(1, {
        kind: 'issues',
        repository: row.repository.name,
        state: 'open',
      })
    else if (row.kind === 'issue') {
      selectIssue(row.issue)
    }
  }

  function selectIssue(issue: GitHubIssue) {
    dialog.current?.close()
    onSelect(issue)
  }

  return (
    <dialog
      ref={dialog}
      className="surface surface-overlay task-dialog"
      aria-labelledby="github-picker-heading"
      onCancel={(event) => {
        event.preventDefault()
        onDismiss()
      }}
    >
      <div className="dialog-heading">
        <h2 id="github-picker-heading">Pull from GitHub</h2>
        <button
          type="button"
          className="button button-quiet button-icon close-dialog-button"
          aria-label="Close GitHub issue picker"
          onClick={onDismiss}
        >
          ×
        </button>
      </div>
      <div
        className="github-picker-controls github-browse-modes"
        role="group"
        aria-label="Browse by"
      >
        {(['repositories', 'projects'] as const).map((source) => (
          <button
            key={source}
            type="button"
            className="button button-secondary github-browse-mode"
            aria-pressed={mode === source}
            disabled={!connectionReady}
            onClick={() => {
              if (source === mode) return
              setMode(source)
              setResult(null)
              setError(null)
            }}
          >
            {source === 'repositories' ? 'Repositories' : 'GitHub Projects'}
          </button>
        ))}
      </div>
      {mode === 'projects' ? (
        <GitHubProjectIssuePicker onSelect={selectIssue} />
      ) : (
        <>
          <div className="github-picker-controls">
            {step.kind === 'issues' && (
              <button
                type="button"
                className="button button-secondary"
                onClick={() => changePage(1, { kind: 'repositories' })}
              >
                Back to repositories
              </button>
            )}
            {step.kind === 'issues' && (
              <label className="field-label">
                Issue state
                <select
                  className="field"
                  value={step.state}
                  onChange={(event) =>
                    changePage(1, {
                      ...step,
                      state:
                        event.target.value === 'closed' ? 'closed' : 'open',
                    })
                  }
                >
                  <option value="open">Open</option>
                  <option value="closed">Closed</option>
                </select>
              </label>
            )}
          </div>
          <p className="composer-description">
            {step.kind === 'repositories'
              ? 'Choose a repository.'
              : `Choose an issue from ${step.repository}.`}
          </p>
          {loading && <p role="status">Loading from GitHub…</p>}
          {error && (
            <>
              <p className="feedback feedback-error" role="alert">
                {error.message}
              </p>
              {error.status === 409 ? (
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => navigateTo('/settings')}
                >
                  Open Settings
                </button>
              ) : (
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => {
                    setError(null)
                    setRetry((value) => value + 1)
                  }}
                >
                  Try again
                </button>
              )}
            </>
          )}
          {result &&
            (result.items.length ? (
              <ul className="github-picker-list">
                {result.items.map((row) => {
                  const label =
                    row.kind === 'repository'
                      ? row.repository.name
                      : `#${row.issue.number} ${row.issue.title}`
                  const key =
                    row.kind === 'repository'
                      ? row.repository.name
                      : row.issue.number
                  return (
                    <li key={key}>
                      <button
                        className={`button button-secondary ${row.kind === 'issue' ? 'github-issue-row' : ''}`}
                        type="button"
                        onClick={() => select(row)}
                      >
                        {row.kind === 'issue' ? (
                          <GitHubIssueRow issue={row.issue} />
                        ) : (
                          label
                        )}
                      </button>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p role="status">
                {step.kind === 'issues'
                  ? 'No issues on this page.'
                  : 'No repositories on this page.'}
              </p>
            ))}
          {result && (page > 1 || result.has_next) && (
            <div className="dialog-actions">
              <button
                className="button button-secondary"
                type="button"
                disabled={page === 1}
                onClick={() => changePage(page - 1)}
              >
                Previous page
              </button>
              <button
                className="button button-secondary"
                type="button"
                disabled={!result.has_next}
                onClick={() => changePage(page + 1)}
              >
                Next page
              </button>
            </div>
          )}
        </>
      )}
    </dialog>
  )
}
