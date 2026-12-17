import { loadWaitingTasks, waitingCount } from '../features/tasks/waiting'
import { useState, useEffect, useRef } from 'react'
import { useProjects } from '../features/projects/projectState'
import { isActiveProject } from '../features/projects/api'
import { projectUrl } from '../features/projects/projectUrl'
import { workspaceUrl } from '../features/tasks/workspaceUrl'
import { getOperations } from '../features/tasks/api'
import type {
  OperationsOverview,
  OperationsSummary,
  TaskCard,
} from '../features/tasks/api'
import { navigateTo } from '../lib/navigation'
import { getThemePreferences, setThemePreferences } from './theme'

export default function QuickSwitch({
  summary,
  project,
  recentTasks,
  onCreate,
}: {
  summary: OperationsSummary | null
  project: string
  recentTasks: TaskCard[]
  onCreate: () => void
}) {
  const { projects } = useProjects()
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [open, setOpen] = useState(false)
  const [matches, setMatches] = useState<{
    query: string
    board: OperationsOverview
  }>()
  const [searchError, setSearchError] = useState('')
  const [reviewError, setReviewError] = useState('')
  const reviewRequest = useRef<AbortController | null>(null)
  const search = query.trim()
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const timer = window.setTimeout(
      () => {
        void getOperations(
          controller.signal,
          '',
          { backlog: 8, active: 8, needs_you: 12, done: 8 },
          undefined,
          undefined,
          undefined,
          search,
        ).then(
          (board) => {
            if (!controller.signal.aborted) {
              setMatches({ query: search, board })
              setSearchError('')
            }
          },
          () => {
            if (!controller.signal.aborted)
              setSearchError('Could not search tasks.')
          },
        )
      },
      search ? 120 : 0,
    )
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [open, search])
  function show() {
    if (document.querySelector('dialog[open]')) return
    setQuery('')
    setMatches(undefined)
    setSearchError('')
    setReviewError('')
    setIndex(0)
    setOpen(true)
    dialog.current?.showModal()
    input.current?.focus()
  }
  useEffect(() => {
    function handle(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        if (dialog.current?.open) dialog.current.close()
        else show()
      }
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  }, [])
  const results = matches?.query === search ? matches.board.tasks : recentTasks
  const scopedTasks = results.filter(
    (task) => !project || (task.project?.id ?? 'none') === project,
  )
  const count = waitingCount(
    (project && project !== 'none'
      ? summary?.project_activity?.[project]?.needs_you
      : project === 'none'
        ? scopedTasks.filter((task) => task.operations?.group === 'needs_you')
            .length
        : summary?.counts.needs_you) ?? 0,
    search ? [] : scopedTasks,
  )
  async function review() {
    reviewRequest.current?.abort()
    const controller = new AbortController()
    reviewRequest.current = controller
    setReviewError('')
    try {
      const queue = await loadWaitingTasks(
        AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        project,
      )
      if (controller.signal.aborted) return
      if (queue[0]) {
        dialog.current?.close()
        navigateTo(workspaceUrl(queue[0].id, project, null, true))
      } else setReviewError('There are no waiting tasks in this project.')
    } catch {
      if (!controller.signal.aborted)
        setReviewError('Could not load waiting tasks.')
    }
  }
  const entries = open
    ? [
        ...(count
          ? [
              {
                title: 'Review ' + count + ' waiting',
                detail: 'Start with the first waiting task',
                group: 'Quick actions',
                review: true,
              },
            ]
          : []),
        ...results.map((task) => ({
          title: task.title,
          detail: [
            task.project?.name,
            task.github_issue_number ? '#' + task.github_issue_number : '',
            task.operations?.stage_label,
            task.operations?.reason,
          ]
            .filter(Boolean)
            .join(' · '),
          group: task.operations?.group === 'needs_you' ? 'Needs you' : 'Tasks',
          run: () =>
            navigateTo(
              workspaceUrl(
                task.id,
                task.project?.id === project ? project : '',
              ),
            ),
        })),
        ...projects.filter(isActiveProject).map((item) => ({
          title: item.name,
          detail: 'Project',
          group: 'Projects',
          run: () => navigateTo(projectUrl(item.id)),
        })),
        ...(!summary?.read_only
          ? [
              {
                title: 'Create new task',
                detail: 'Backlog',
                group: 'Quick actions',
                run: onCreate,
              },
            ]
          : []),
        ...[
          ['Keyboard shortcuts', '/settings?section=shortcuts'],
          ['All projects', '/'],
          ['Workflows', '/workflows'],
          ['Settings', '/settings'],
        ].map(([title, url]) => ({
          title,
          detail: 'Go to',
          group: 'Quick actions',
          run: () => navigateTo(url),
        })),
        {
          title: 'Toggle light / dark theme',
          detail: 'Appearance',
          group: 'Quick actions',
          run: () => {
            const theme = getThemePreferences()
            setThemePreferences({
              ...theme,
              mode: theme.mode === 'dark' ? 'light' : 'dark',
            })
          },
        },
      ]
        .filter((item) =>
          (item.title + ' ' + item.detail + ' ' + item.group)
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
        )
        .sort(
          (a, b) =>
            ['Needs you', 'Quick actions', 'Projects', 'Tasks'].indexOf(
              a.group,
            ) -
            ['Needs you', 'Quick actions', 'Projects', 'Tasks'].indexOf(
              b.group,
            ),
        )
    : []
  const selected = Math.min(index, entries.length - 1)
  useEffect(() => {
    if (open)
      document
        .getElementById('jump-' + selected)
        ?.scrollIntoView({ block: 'nearest' })
  }, [selected, open])
  function choose(i: number) {
    const choice = entries[i]
    if (!choice) return
    if ('review' in choice) void review()
    else {
      dialog.current?.close()
      choice.run()
    }
  }
  return (
    <>
      <button
        className="button button-secondary jump"
        onClick={show}
        aria-label="Jump to task, project, or action"
        aria-keyshortcuts="Control+k Meta+k"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6" />
          <path d="M13 13l5 5" />
        </svg>
        <span>Jump to task, project, or action…</span>
        <kbd>Ctrl+K</kbd>
      </button>
      <dialog
        ref={dialog}
        className="surface surface-overlay switcher"
        aria-label="Quick navigation"
        onClose={() => {
          reviewRequest.current?.abort()
          setOpen(false)
        }}
      >
        <input
          ref={input}
          className="field"
          role="combobox"
          aria-expanded="true"
          aria-controls="jump-results"
          aria-activedescendant={selected >= 0 ? 'jump-' + selected : undefined}
          aria-label="Find tasks, projects and actions"
          placeholder="Find tasks, projects and actions…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setIndex(0)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter') {
              event.preventDefault()
              choose(selected)
            }
            if (
              entries.length &&
              (event.key === 'ArrowDown' || event.key === 'ArrowUp')
            ) {
              event.preventDefault()
              setIndex(
                (selected +
                  (event.key === 'ArrowDown' ? 1 : -1) +
                  entries.length) %
                  entries.length,
              )
            }
          }}
        />
        <div id="jump-results" role="listbox" aria-label="Results">
          {entries.map((item, i) => (
            <div key={i} role="presentation">
              {item.group !== entries[i - 1]?.group && <h3>{item.group}</h3>}
              <button
                tabIndex={-1}
                id={'jump-' + i}
                role="option"
                aria-selected={selected === i}
                onClick={() => choose(i)}
              >
                <strong>{item.title}</strong>
                <small>{item.detail}</small>
              </button>
            </div>
          ))}
          {reviewError && <p role="alert">{reviewError}</p>}
          {searchError ? (
            <p role="alert">{searchError}</p>
          ) : matches?.query !== search ? (
            <p role="status">Searching tasks…</p>
          ) : (
            !entries.length && <p>No matching results</p>
          )}
        </div>
        <footer>↑ ↓ Navigate · Enter Select · Esc Close</footer>
      </dialog>
    </>
  )
}
