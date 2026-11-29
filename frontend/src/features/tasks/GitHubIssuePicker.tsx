import { useEffect, useRef, useState } from 'react'
import { ApiError } from '../../lib/api'
import { navigateTo } from '../../lib/navigation'
import { writeJson } from './api'

export interface GitHubIssue {
  repository: string
  number: number
  title: string
  body: string
}

type Installation = { id: number; login: string }
type Repository = { name: string }
type Step =
  | { kind: 'accounts' }
  | { kind: 'repositories'; account: Installation }
  | {
      kind: 'issues'
      account: Installation
      repository: string
      state: 'open' | 'closed'
    }

type Row =
  | { kind: 'account'; account: Installation }
  | { kind: 'repository'; repository: Repository }
  | { kind: 'issue'; issue: GitHubIssue }

type Page<T> = { items: T[]; has_next: boolean }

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
    case 'accounts': {
      const result = await read<Installation>()
      return {
        ...result,
        items: result.items.map((account) => ({ kind: 'account', account })),
      }
    }
    case 'repositories': {
      const result = await read<Repository>({
        installation_id: step.account.id,
      })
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
  const [step, setStep] = useState<Step>({ kind: 'accounts' })
  const [page, setPage] = useState(1)
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<Page<Row> | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const loading = !result && !error

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    browse(step, page, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setResult(data)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setError(
            cause instanceof ApiError
              ? cause
              : new ApiError('Could not load GitHub.'),
          )
      })
    return () => controller.abort()
  }, [step, page, retry])

  function changePage(nextPage: number, nextStep = step) {
    setResult(null)
    setError(null)
    setStep(nextStep)
    setPage(nextPage)
  }

  function select(row: Row) {
    if (row.kind === 'account')
      changePage(1, { kind: 'repositories', account: row.account })
    else if (row.kind === 'repository' && step.kind === 'repositories')
      changePage(1, {
        kind: 'issues',
        account: step.account,
        repository: row.repository.name,
        state: 'open',
      })
    else if (row.kind === 'issue') {
      dialog.current?.close()
      onSelect(row.issue)
    }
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
      <div className="github-picker-controls">
        {step.kind !== 'accounts' && (
          <button
            type="button"
            className="button button-secondary"
            onClick={() =>
              changePage(
                1,
                step.kind === 'issues'
                  ? { kind: 'repositories', account: step.account }
                  : { kind: 'accounts' },
              )
            }
          >
            {step.kind === 'issues'
              ? 'Back to repositories'
              : 'Back to accounts'}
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
                  state: event.target.value === 'closed' ? 'closed' : 'open',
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
        {step.kind === 'accounts'
          ? 'Choose an account or organization where Torchbearer is installed.'
          : step.kind === 'repositories'
            ? `Choose a repository from ${step.account.login}.`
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
                row.kind === 'account'
                  ? row.account.login
                  : row.kind === 'repository'
                    ? row.repository.name
                    : `#${row.issue.number} ${row.issue.title}`
              const key =
                row.kind === 'account'
                  ? row.account.id
                  : row.kind === 'repository'
                    ? row.repository.name
                    : row.issue.number
              return (
                <li key={key}>
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => select(row)}
                  >
                    {label}
                  </button>
                </li>
              )
            })}
          </ul>
        ) : (
          <p role="status">
            {step.kind === 'accounts' && page === 1 && !result.has_next
              ? 'No installations found. Install the Torchbearer GitHub App on an account or organization and grant it access to your repositories.'
              : step.kind === 'issues'
                ? 'No issues on this page.'
                : 'No entries on this page.'}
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
    </dialog>
  )
}
