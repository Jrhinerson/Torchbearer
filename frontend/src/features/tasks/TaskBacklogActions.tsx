import { useEffect, useState } from 'react'
import { navigateTo } from '../../lib/navigation'
import { useProjectReadiness } from '../projects/useProjectReadiness'
import {
  deleteTask,
  listRepositories,
  type Repository,
  type Routing,
  type Task,
  type TaskAction,
} from './api'
import TaskComposer from './TaskComposer'
import { canEditBacklogTask } from './taskCardStatus'

export function TaskBacklogActions({
  task,
  routing,
  scope,
  boardUrl,
  busy,
  onTask,
  act,
}: {
  task: Task
  routing: Routing | null
  scope: string
  boardUrl: string
  busy: boolean
  onTask: (updated: Task) => void
  act: (action: TaskAction) => Promise<boolean>
}) {
  const readiness = useProjectReadiness(task.project?.id, !task.latest_run)
  const [repositories, setRepositories] = useState<Repository[]>([])
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')
  const canEdit = canEditBacklogTask(task)
  const ready = readiness
    ? readiness.state === 'ready'
    : Boolean(task.repository)
  const start =
    ready &&
    task.routing_mode &&
    (!task.latest_run || task.latest_run.state === 'succeeded')

  useEffect(() => {
    if (!editing) return
    const request = new AbortController()
    void listRepositories(request.signal).then(setRepositories, () => {})
    return () => request.abort()
  }, [editing])

  async function remove() {
    if (!window.confirm(`Delete "${task.title}"? This cannot be undone.`))
      return
    setDeleting(true)
    setError('')
    try {
      await deleteTask(task.id)
      navigateTo(boardUrl)
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not delete the task.',
      )
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="task-backlog-actions">
      <button
        className="button button-primary"
        disabled={!start || busy || deleting}
        onClick={() => void act('start')}
      >
        Start planning
      </button>
      {!task.latest_run && (
        <button
          className="button button-secondary"
          disabled={!start || busy || deleting}
          onClick={() => void act('refine')}
        >
          Refine task
        </button>
      )}
      {canEdit && (
        <>
          <button
            className="button button-secondary"
            disabled={busy || deleting}
            onClick={() => setEditing(true)}
          >
            Edit task
          </button>
          <button
            className="button button-quiet"
            disabled={busy || deleting}
            onClick={() => void remove()}
          >
            Delete task
          </button>
        </>
      )}
      {!ready && (
        <p>{readiness?.message || 'Choose a Git project to start planning.'}</p>
      )}
      {error && <p role="alert">{error}</p>}
      {editing && canEdit && (
        <TaskComposer
          mode={{ kind: 'edit', task }}
          routing={routing}
          repositories={repositories}
          scope={scope}
          onSave={onTask}
          onClose={() => setEditing(false)}
          onStartError={setError}
        />
      )}
    </div>
  )
}
