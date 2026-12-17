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
import {
  listWorkTypes,
  listWorkflows,
  type WorkType,
  type WorkflowDefinition,
} from '../workflows/api'
import {
  githubIssueUrl,
  listTasks,
  performAction,
  type Task,
  writeJson,
} from './api'
import GitHubProjectIssuePicker from './GitHubProjectIssuePicker'
import GitHubIssueRow from './GitHubIssueRow'
import { PlanningMessage } from './PlanningMessage'
import { workspaceUrl } from './workspaceUrl'
import './github.css'

export interface GitHubIssue {
  repository: string
  number: number
  title: string
  body: string
  state?: 'open' | 'closed'
  labels?: string[]
  milestone?: string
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
  return connection.account
}

async function browse(
  step: Step,
  page: number,
  signal: AbortSignal,
  filters: { query: string; label: string; assigned: boolean },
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
        ...filters,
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
  const [account, setAccount] = useState<{ id: number; login: string }>()
  const [mode, setMode] = useState<'repositories' | 'projects'>('repositories')
  const { projects } = useProjects()
  const mapped = projects.find((project) => project.id === scope)
  const [step, setStep] = useState<Step>(
    mapped?.github_repository && mapped.github_default_source
      ? { kind: 'issues', repository: mapped.github_repository, state: 'open' }
      : { kind: 'repositories' },
  )
  const [page, setPage] = useState(1)
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<Page<Row> | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [target, setTarget] = useState(scope === 'none' ? '' : scope)
  const [selected, setSelected] = useState<GitHubIssue[]>([])
  const [preview, setPreview] = useState<GitHubIssue>()
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [label, setLabel] = useState('')
  const [assigned, setAssigned] = useState(false)
  const [recent, setRecent] = useState<string[]>([])
  const [preferredState, setPreferredState] = useState<'open' | 'closed'>(
    'open',
  )
  const [existing, setExisting] = useState<Map<string, Task>>()
  const [reviewing, setReviewing] = useState(false)
  const [savedTask, setSavedTask] = useState<Task>()
  const [workTypes, setWorkTypes] = useState<WorkType[]>([])
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>([])
  const [overrides, setOverrides] = useState<
    Record<
      string,
      { project?: string; workType?: string; workflow?: string; base?: string }
    >
  >({})
  const [mobilePreview, setMobilePreview] = useState(false)
  const [saving, setSaving] = useState(false)
  const [importError, setImportError] = useState('')
  const keyOf = (issue: GitHubIssue) =>
    issue.repository.toLowerCase() + '#' + issue.number
  const recoveredAccount = useRef<number | null>(null)
  const draftKey = account && `torchbearer.github-import.${account.id}`
  const preferencesKey = account && `torchbearer.github-sources.${account.id}`
  const selectedProject = (issue: GitHubIssue) => {
    const explicitlySelected = overrides[keyOf(issue)]?.project
    if (explicitlySelected === 'automatic') return undefined
    if (explicitlySelected !== undefined) return explicitlySelected
    return target || undefined
  }
  const inferProject = (issue: GitHubIssue) => {
    const matches = projects.filter(
      (project) =>
        isActiveProject(project) &&
        project.github_repository?.toLowerCase() ===
          issue.repository.toLowerCase(),
    )
    return matches.length === 1 ? matches[0].id : undefined
  }

  useEffect(() => {
    if (!preferencesKey || !connectionReady) return
    try {
      localStorage.setItem(
        preferencesKey,
        JSON.stringify({ recent, label, assigned, preferredState }),
      )
    } catch {
      // Browsing stays available when persistent preferences are disabled.
    }
  }, [preferencesKey, connectionReady, recent, label, assigned, preferredState])

  useEffect(() => {
    if (!draftKey || !connectionReady) return
    const selectedRefs = selected.map(({ repository, number, title }) => ({
      repository,
      number,
      title,
      body: '',
    }))
    try {
      sessionStorage.setItem(
        draftKey,
        JSON.stringify({
          selected: selectedRefs,
          target,
          overrides,
          step,
          label,
          assigned,
        }),
      )
    } catch {
      // Storage may be disabled. The current modal can still complete the import.
    }
  }, [
    draftKey,
    connectionReady,
    selected,
    target,
    overrides,
    step,
    label,
    assigned,
  ])

  useEffect(() => {
    const controller = new AbortController()
    Promise.all([
      listWorkTypes(controller.signal),
      listWorkflows(controller.signal),
    ])
      .then(([types, definitions]) => {
        if (!controller.signal.aborted) {
          setWorkTypes(types)
          setWorkflows(definitions)
        }
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    listTasks(controller.signal, { includeArchived: true })
      .then((tasks) => {
        if (!controller.signal.aborted)
          setExisting(
            new Map(
              tasks
                .filter((t) => t.github_issue_number)
                .map((t) => [
                  t.github_repository.toLowerCase() +
                    '#' +
                    t.github_issue_number,
                  t,
                ]),
            ),
          )
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setImportError('Could not check existing tasks. Reopen to retry.')
      })
    return () => controller.abort()
  }, [])

  async function addSelected(start = false, issues = selected) {
    if (!existing || saving || !account) return
    setSaving(true)
    setImportError('')
    const errors: string[] = []
    for (const issue of issues) {
      const key = keyOf(issue)
      try {
        const project = selectedProject(issue)
        const result = await writeJson<{
          task: Task
          created: boolean
          start_error: string
        }>('tasks/github-import/', 'POST', {
          repository: issue.repository,
          number: issue.number,
          account_id: account.id,
          project_id: project === undefined ? undefined : project || null,
          work_type: overrides[key]?.workType || undefined,
          workflow: overrides[key]?.workflow || undefined,
          base_branch: overrides[key]?.base?.trim() || undefined,
          start,
        })
        setExisting((previous) => new Map(previous).set(key, result.task))
        setSelected((items) => items.filter((item) => keyOf(item) !== key))
        if (result.created || start) onAdded(result.task)
        if (result.start_error) {
          errors.push(result.start_error)
          setSavedTask(result.task)
        } else if (start) {
          navigateTo(workspaceUrl(result.task.id, scope))
        }
      } catch (cause) {
        errors.push(`${key}: ${(cause as Error).message}`)
        if (cause instanceof ApiError && cause.status === 409) {
          setError(cause)
          break
        }
      }
    }
    setSaving(false)
    if (!errors.length) {
      if (draftKey) sessionStorage.removeItem(draftKey)
      onDismiss()
    } else {
      setImportError(errors.join(' '))
    }
  }

  async function findIssue(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!/^https:\/\//i.test(query.trim())) {
      setSearch(query.trim())
      if (step.kind === 'issues') {
        changePage(1)
        setRetry((value) => value + 1)
      }
      return
    }
    setImportError('')
    try {
      const issue = await writeJson<GitHubIssue>(
        'connections/github/issue/',
        'POST',
        { url: query.trim() },
      )
      setPreview(issue)
      setMobilePreview(true)
    } catch (cause) {
      setImportError((cause as Error).message)
    }
  }

  function renderIssue(issue: GitHubIssue) {
    const key = keyOf(issue)
    if (
      (mode === 'projects' || step.kind === 'repositories') &&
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
    const duplicate = existing?.get(key)
    return (
      <li key={key} className="issue-option">
        <input
          type="checkbox"
          aria-label={'Select ' + key}
          disabled={!existing || Boolean(duplicate)}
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
          onClick={() => {
            setPreview(issue)
            setMobilePreview(true)
          }}
        >
          <GitHubIssueRow issue={issue} />
          {duplicate && (
            <small className="badge">
              {duplicate.archived_at ? 'Archived task' : 'Already on board'}
            </small>
          )}
        </button>
        {duplicate && (
          <button
            className="button button-link github-existing-link"
            onClick={() => navigateTo(workspaceUrl(duplicate.id, scope))}
          >
            Open task
          </button>
        )}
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
        const linked = await ensureGitHubConnection(controller.signal)
        if (controller.signal.aborted) return
        if (recoveredAccount.current !== linked.id) {
          setPreview(undefined)
          setMobilePreview(false)
          setResult(null)
          recoveredAccount.current = linked.id
          try {
            const preferences = localStorage.getItem(
              `torchbearer.github-sources.${linked.id}`,
            )
            const saved = preferences ? JSON.parse(preferences) : null
            setRecent(
              Array.isArray(saved?.recent)
                ? saved.recent
                    .filter((item: unknown) => typeof item === 'string')
                    .slice(0, 5)
                : [],
            )
            setPreferredState(
              saved?.preferredState === 'closed' ? 'closed' : 'open',
            )
            setLabel(typeof saved?.label === 'string' ? saved.label : '')
            setAssigned(saved?.assigned === true)
            const raw = sessionStorage.getItem(
              `torchbearer.github-import.${linked.id}`,
            )
            const draft = raw ? JSON.parse(raw) : null
            setSelected(draft?.selected ?? [])
            setOverrides(draft?.overrides ?? {})
            if (!scope && draft) {
              setTarget(draft.target)
              setStep(draft.step)
              setLabel(draft.label ?? '')
              setAssigned(draft.assigned ?? false)
            }
          } catch {
            setSelected([])
            setOverrides({})
            setRecent([])
            setPreferredState('open')
            setLabel('')
            setAssigned(false)
          }
        }
        setAccount(linked)
        setConnectionReady(true)
        return
      }
      const data = await browse(step, page, controller.signal, {
        query: search,
        label,
        assigned,
      })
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
  }, [connectionReady, mode, step, page, retry, search, label, assigned, scope])

  function changePage(nextPage: number, nextStep = step) {
    setResult(null)
    setError(null)
    setStep(nextStep)
    setPage(nextPage)
  }

  function selectIssue(issue: GitHubIssue) {
    dialog.current?.close()
    onSelect(issue, selectedProject(issue) ?? inferProject(issue) ?? '')
  }

  function destination(issue: GitHubIssue) {
    const key = keyOf(issue)
    const projectId = selectedProject(issue)
    const inferred = projectId === undefined ? inferProject(issue) : undefined
    const project = projects.find((item) => item.id === (projectId ?? inferred))
    const choice = overrides[key]?.workType
    const workType = workTypes.find(
      (item) =>
        item.key === (choice || project?.default_work_type || 'maintenance'),
    )
    const workflow = workflows.find(
      (item) =>
        item.key ===
        (overrides[key]?.workflow ||
          project?.github_workflow ||
          workType?.assigned_workflow),
    )
    const base =
      overrides[key]?.base || project?.github_base_branch || 'Checkout default'
    return (
      <div className="github-destination">
        <label className="field-label">
          Local project
          <select
            className="field"
            value={projectId ?? 'automatic'}
            onChange={(event) => {
              const value = event.target.value
              setOverrides((previous) => ({
                ...previous,
                [key]: {
                  ...previous[key],
                  project: value,
                },
              }))
            }}
          >
            <option value="automatic">
              {inferred && project
                ? `Match repository · ${project.name}`
                : 'Match repository automatically'}
            </option>
            <option value="">No project</option>
            {projects.filter(isActiveProject).map((item) => (
              <option value={item.id} key={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field-label">
          Work type
          <select
            className="field"
            value={choice ?? ''}
            onChange={(event) => {
              const value = event.target.value
              setOverrides((previous) => ({
                ...previous,
                [key]: { ...previous[key], workType: value },
              }))
            }}
          >
            <option value="">{workType?.name ?? 'Project default'}</option>
            {workTypes.map((item) => (
              <option value={item.key} key={item.key}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <small>Workflow · {workflow?.name ?? 'Work type assignment'}</small>
        <small>Base branch · {base}</small>
        <details className="github-destination-overrides">
          <summary>Override workflow or base branch</summary>
          <label className="field-label">
            Workflow override
            <select
              className="field"
              value={overrides[key]?.workflow ?? ''}
              onChange={(event) => {
                const value = event.target.value
                setOverrides((previous) => ({
                  ...previous,
                  [key]: { ...previous[key], workflow: value },
                }))
              }}
            >
              <option value="">Use project or work type default</option>
              {workflows.map((item) => (
                <option value={item.key} key={item.key}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field-label">
            Base branch override
            <input
              className="field"
              maxLength={250}
              placeholder={project?.github_base_branch || 'Checkout default'}
              value={overrides[key]?.base ?? ''}
              onChange={(event) => {
                const value = event.target.value
                setOverrides((previous) => ({
                  ...previous,
                  [key]: { ...previous[key], base: value },
                }))
              }}
            />
          </label>
        </details>
      </div>
    )
  }

  async function retryPlanning() {
    if (!savedTask) return
    setSaving(true)
    try {
      const task = await performAction(savedTask, 'start')
      onAdded(task)
      onDismiss()
      navigateTo(workspaceUrl(task.id, scope))
    } catch (cause) {
      setImportError((cause as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="surface surface-overlay task-dialog github-import"
      data-mobile-preview={mobilePreview && Boolean(preview) && !reviewing}
      aria-labelledby="github-picker-heading"
      onCancel={(event) => {
        event.preventDefault()
        if (saving) return
        if (reviewing) setReviewing(false)
        else if (
          mobilePreview &&
          window.matchMedia('(max-width: 680px)').matches
        )
          setMobilePreview(false)
        else onDismiss()
      }}
    >
      <fieldset disabled={saving} className="github-import-fields">
        <div className="dialog-heading">
          <h2 id="github-picker-heading">
            {reviewing
              ? `Review ${selected.length} issues`
              : 'Pull from GitHub'}
          </h2>
          <button
            type="button"
            className="button button-quiet button-icon close-dialog-button"
            aria-label="Close GitHub issue picker"
            onClick={onDismiss}
          >
            ×
          </button>
        </div>
        {reviewing ? (
          <div className="github-batch">
            {selected.map((issue) => (
              <article className="github-batch-row" key={keyOf(issue)}>
                <div>
                  <h3>{issue.title}</h3>
                  <small>
                    {issue.repository} #{issue.number}
                  </small>
                </div>
                {destination(issue)}
                <button
                  type="button"
                  className="button button-quiet"
                  aria-label={`Remove issue #${issue.number}`}
                  onClick={() =>
                    setSelected((items) =>
                      items.filter((item) => keyOf(item) !== keyOf(issue)),
                    )
                  }
                >
                  ×
                </button>
              </article>
            ))}
          </div>
        ) : (
          <>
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
                  {source === 'repositories'
                    ? 'Repositories'
                    : 'GitHub Projects'}
                </button>
              ))}
              {account && (
                <small className="github-linked-account">
                  Connected as @{account.login}
                </small>
              )}
            </div>
            <form
              className="github-search"
              onSubmit={(event) => void findIssue(event)}
            >
              <input
                className="field"
                type="search"
                aria-label="Search GitHub issues or paste a URL"
                placeholder="Search all issues or paste a GitHub issue URL"
                maxLength={2048}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <button
                className="button button-secondary"
                disabled={!connectionReady}
              >
                Search
              </button>
            </form>
            <div
              className="issue-split"
              data-show-preview={mobilePreview && Boolean(preview)}
            >
              <div>
                {mode === 'projects' ? (
                  <GitHubProjectIssuePicker
                    initialProject={mapped?.github_project_node}
                    renderIssue={renderIssue}
                  />
                ) : (
                  <>
                    <div className="github-picker-controls">
                      {step.kind === 'issues' && (
                        <button
                          type="button"
                          className="button button-secondary"
                          onClick={() =>
                            changePage(1, { kind: 'repositories' })
                          }
                        >
                          {step.repository} ⌄
                        </button>
                      )}
                      {step.kind === 'issues' && (
                        <>
                          <button
                            className="button button-secondary"
                            type="button"
                            aria-pressed={assigned}
                            onClick={() => {
                              setAssigned(!assigned)
                              changePage(1)
                            }}
                          >
                            Assigned to me
                          </button>
                          <label className="field-label">
                            Label
                            <input
                              className="field"
                              value={label}
                              maxLength={100}
                              onChange={(event) => {
                                setLabel(event.target.value)
                                changePage(1)
                              }}
                            />
                          </label>
                        </>
                      )}
                      {step.kind === 'issues' && (
                        <label className="field-label">
                          Issue state
                          <select
                            className="field"
                            value={step.state}
                            onChange={(event) => {
                              const state =
                                event.target.value === 'closed'
                                  ? 'closed'
                                  : 'open'
                              setPreferredState(state)
                              changePage(1, { ...step, state })
                            }}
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
                              onClick={() =>
                                navigateTo('/settings?section=github')
                              }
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
                      (result.items.length ||
                      (step.kind === 'repositories' && recent.length) ? (
                        <ul className="github-picker-list">
                          {(step.kind === 'repositories'
                            ? [
                                ...recent
                                  .filter(
                                    (name) =>
                                      !result.items.some(
                                        (row) =>
                                          row.kind === 'repository' &&
                                          row.repository.name.toLowerCase() ===
                                            name.toLowerCase(),
                                      ),
                                  )
                                  .map((name): Row => ({
                                    kind: 'repository',
                                    repository: { name },
                                  })),
                                ...result.items,
                              ]
                            : result.items
                          ).map((row) =>
                            row.kind === 'issue' ? (
                              renderIssue(row.issue)
                            ) : (
                              <li key={row.repository.name}>
                                <button
                                  className="button button-secondary"
                                  type="button"
                                  onClick={() => {
                                    const name = row.repository.name
                                    setRecent((items) =>
                                      [
                                        name,
                                        ...items.filter(
                                          (item) =>
                                            item.toLowerCase() !==
                                            name.toLowerCase(),
                                        ),
                                      ].slice(0, 5),
                                    )
                                    changePage(1, {
                                      kind: 'issues',
                                      repository: name,
                                      state: preferredState,
                                    })
                                  }}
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
                <button
                  type="button"
                  className="button button-quiet github-preview-back"
                  onClick={() => setMobilePreview(false)}
                >
                  ← Issues
                </button>
                {preview ? (
                  <>
                    <div className="github-preview-meta">
                      <span className="badge">
                        {preview.state ??
                          (step.kind === 'issues' ? step.state : 'Issue')}
                      </span>
                      <small>
                        #{preview.number} · {preview.repository}
                      </small>
                      <a
                        href={githubIssueUrl(
                          preview.repository,
                          preview.number,
                        )}
                        target="_blank"
                        rel="noreferrer"
                      >
                        GitHub ↗
                      </a>
                    </div>
                    <h3>{preview.title}</h3>
                    <PlanningMessage>
                      {preview.body || 'No description.'}
                    </PlanningMessage>
                    <div className="github-preview-meta">
                      {preview.labels?.map((item) => (
                        <span className="badge" key={item}>
                          {item}
                        </span>
                      ))}
                      {preview.milestone && (
                        <small>Milestone · {preview.milestone}</small>
                      )}
                      {preview.assignees?.map((item) => (
                        <small key={item.login}>@{item.login}</small>
                      ))}
                    </div>
                    {destination(preview)}
                    {!existing?.has(keyOf(preview)) && (
                      <button
                        type="button"
                        className="button button-secondary"
                        onClick={() =>
                          setSelected((items) =>
                            items.some((item) => keyOf(item) === keyOf(preview))
                              ? items.filter(
                                  (item) => keyOf(item) !== keyOf(preview),
                                )
                              : [...items, preview],
                          )
                        }
                      >
                        {selected.some((item) => keyOf(item) === keyOf(preview))
                          ? 'Remove from selection'
                          : 'Select issue'}
                      </button>
                    )}
                  </>
                ) : (
                  <p>
                    Choose an issue to preview it. Select multiple issues to add
                    them together.
                  </p>
                )}
              </aside>
            </div>
          </>
        )}
        {importError && (
          <p className="feedback feedback-error" role="alert">
            {importError}
          </p>
        )}
        <div className="dialog-actions github-import-actions">
          {reviewing && (
            <button
              className="button button-quiet"
              onClick={() => setReviewing(false)}
            >
              ← Back
            </button>
          )}
          <span>{selected.length} selected</span>
          {selected.length > 0 && (
            <button
              className="button button-quiet"
              onClick={() => setSelected([])}
            >
              Clear
            </button>
          )}
          {savedTask && (
            <button
              className="button button-secondary"
              onClick={() => void retryPlanning()}
            >
              Retry planning
            </button>
          )}
          {savedTask && (
            <button
              className="button button-link"
              onClick={() => navigateTo(workspaceUrl(savedTask.id, scope))}
            >
              Open saved task
            </button>
          )}
          {!reviewing && (
            <button
              className="button button-secondary"
              disabled={!preview || !existing || existing.has(keyOf(preview))}
              onClick={() => preview && selectIssue(preview)}
            >
              Draft in composer
            </button>
          )}
          {!reviewing &&
            preview &&
            !existing?.has(keyOf(preview)) &&
            selected.length < 2 && (
              <button
                className="button button-secondary"
                onClick={() => void addSelected(true, [preview])}
              >
                Import &amp; start planning
              </button>
            )}
          <button
            className="button button-primary"
            disabled={!selected.length || !existing || !connectionReady}
            onClick={() =>
              selected.length > 1 && !reviewing
                ? setReviewing(true)
                : void addSelected()
            }
          >
            {saving
              ? 'Adding…'
              : selected.length > 1 && !reviewing
                ? `Review ${selected.length} issues`
                : selected.length > 1
                  ? `Add ${selected.length} to backlog`
                  : 'Add to backlog'}
          </button>
        </div>
      </fieldset>
    </dialog>
  )
}
