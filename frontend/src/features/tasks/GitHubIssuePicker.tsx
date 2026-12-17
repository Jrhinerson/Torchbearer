import { useEffect, useRef, useState } from 'react'
import { ApiError } from '../../lib/api'
import { navigateTo } from '../../lib/navigation'
import {
  autoConnectGitHub,
  getGitHubConnection,
  verifyGitHubConnection,
} from '../settings/api'
import { useProjects } from '../projects/projectState'
import { isActiveProject } from '../projects/api'
import { createTask, listTasks, type Task, writeJson } from './api'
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
  } else if (
    connection.available &&
    connection.account?.reauthorization_required
  ) {
    connection = await verifyGitHubConnection(signal)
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
  scope,
  onAdded,
  onSelect,
}: {
  scope: string
  onAdded: (task: Task) => void
  onDismiss: () => void
  onSelect: (issue: GitHubIssue, target: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [connectionReady, setConnectionReady] = useState(false)
  const [mode, setMode] = useState<'repositories' | 'projects'>('repositories')
  const [step, setStep] = useState<Step>({ kind: 'repositories' })
  const [page, setPage] = useState(1)
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<Page<Row> | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const { projects } = useProjects()
  const [target, setTarget] = useState(scope === 'none' ? '' : scope)
  const [selected, setSelected] = useState<GitHubIssue[]>([])
  const [preview, setPreview] = useState<GitHubIssue>()
  const [query, setQuery] = useState('')
  const [existing, setExisting] = useState<Set<string>>()
  const [saving, setSaving] = useState(false)
  const [importError, setImportError] = useState('')
  const keyOf = (issue: GitHubIssue) =>
    issue.repository.toLowerCase() + '#' + issue.number
  useEffect(() => {
    const controller = new AbortController()
    listTasks(controller.signal)
      .then((tasks) => {
        if (!controller.signal.aborted)
          setExisting(
            new Set(
              tasks
                .filter((t) => t.github_issue_number)
                .map(
                  (t) =>
                    t.github_repository.toLowerCase() +
                    '#' +
                    t.github_issue_number,
                ),
            ),
          )
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setImportError('Could not check existing tasks. Reopen to retry.')
      })
    return () => controller.abort()
  }, [])

  async function addSelected() {
    if (!existing || saving) return
    setSaving(true)
    setImportError('')
    try {
      const current = await listTasks()
      const known = new Set(
        current.map(
          (t) =>
            t.github_repository.toLowerCase() + '#' + t.github_issue_number,
        ),
      )
      for (const issue of selected) {
        const key = keyOf(issue)
        if (!known.has(key)) {
          const task = await createTask({
            title: issue.title,
            description: issue.body,
            projectId: target || null,
            githubIssue: issue,
          })
          onAdded(task)
          known.add(key)
        }
        setExisting(new Set(known))
        setSelected((items) => items.filter((item) => keyOf(item) !== key))
      }
      onDismiss()
    } catch (e) {
      setImportError(
        e instanceof Error ? e.message : 'Could not add remaining issues.',
      )
    } finally {
      setSaving(false)
    }
  }

  function renderIssue(issue: GitHubIssue) {
    const key = keyOf(issue)
    if (
      ![
        key,
        issue.title,
        ...(issue.assignees ?? []).flatMap((a) => [a.name, '@' + a.login]),
      ]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase())
    )
      return null
    const duplicate = existing?.has(key)
    return (
      <li key={key} className="issue-option">
        <input
          type="checkbox"
          aria-label={'Select ' + key}
          disabled={!existing || duplicate}
          checked={selected.some((i) => keyOf(i) === key)}
          onChange={(e) => {
            setPreview(issue)
            setSelected(
              e.target.checked
                ? [...selected, issue]
                : selected.filter((item) => keyOf(item) !== key),
            )
          }}
        />
        <button
          type="button"
          className="button button-secondary github-issue-row"
          aria-pressed={!!preview && keyOf(preview) === key}
          onClick={() => setPreview(issue)}
        >
          <GitHubIssueRow issue={issue} />
          {duplicate && <small className="badge">Already on board</small>}
        </button>
      </li>
    )
  }
  const loading = !result && !error

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  useEffect(() => {
    if (mode !== 'repositories' && connectionReady) return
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

  function selectIssue(issue: GitHubIssue) {
    dialog.current?.close()
    onSelect(issue, target)
  }

  return (
    <dialog
      ref={dialog}
      className="surface surface-overlay task-dialog github-import"
      aria-labelledby="github-picker-heading"
      onCancel={(event) => {
        event.preventDefault()
        if (!saving) onDismiss()
      }}
    >
      <fieldset disabled={saving} className="demo-action-group">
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
        <input
          className="field"
          type="search"
          aria-label="Filter issues on this page"
          placeholder="Filter this page by title, #number or @assignee…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="issue-split">
          <div>
            {mode === 'projects' ? (
              <GitHubProjectIssuePicker renderIssue={renderIssue} />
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
                              event.target.value === 'closed'
                                ? 'closed'
                                : 'open',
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
                      <div className="dialog-actions">
                        <button
                          type="button"
                          className="button button-secondary"
                          onClick={() => navigateTo('/settings?section=github')}
                        >
                          Open Settings
                        </button>
                        <button
                          type="button"
                          className="button button-primary"
                          onClick={() => {
                            setConnectionReady(false)
                            setError(null)
                            setRetry((value) => value + 1)
                          }}
                        >
                          Reconnect GitHub
                        </button>
                      </div>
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
                      {result.items.map((row) =>
                        row.kind === 'issue' ? (
                          renderIssue(row.issue)
                        ) : (
                          <li key={row.repository.name}>
                            <button
                              className="button button-secondary"
                              type="button"
                              onClick={() =>
                                changePage(1, {
                                  kind: 'issues',
                                  repository: row.repository.name,
                                  state: 'open',
                                })
                              }
                            >
                              {row.repository.name}
                            </button>
                          </li>
                        ),
                      )}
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
          </div>
          <aside aria-label="Issue preview">
            <strong>Issue preview</strong>
            {preview ? (
              <>
                <h3>
                  #{preview.number} {preview.title}
                </h3>
                <small>{preview.repository}</small>
                <p>{preview.body || 'No description.'}</p>
              </>
            ) : (
              <p>
                Choose an issue to preview it. Select multiple issues to add
                them together.
              </p>
            )}
            <label>
              Target project
              <select
                className="field"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              >
                <option value="">No project</option>
                {projects.filter(isActiveProject).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          </aside>
        </div>
        {importError && (
          <p className="feedback feedback-error" role="alert">
            {importError}
          </p>
        )}
        <div className="dialog-actions">
          <span>{selected.length} selected</span>
          {selected.length > 0 && (
            <button
              className="button button-quiet"
              onClick={() => setSelected([])}
            >
              Clear
            </button>
          )}
          <button
            className="button button-secondary"
            disabled={!preview || !existing || existing.has(keyOf(preview))}
            onClick={() => preview && selectIssue(preview)}
          >
            Draft in composer
          </button>
          <button
            className="button button-primary"
            disabled={!selected.length || !existing}
            onClick={() => void addSelected()}
          >
            {saving ? 'Adding…' : 'Add ' + selected.length + ' to backlog'}
          </button>
        </div>
      </fieldset>
    </dialog>
  )
}
