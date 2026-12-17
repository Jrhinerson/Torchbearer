import { useState } from 'react'
import { useProjectReadiness } from '../projects/useProjectReadiness'
import { agentLabel, performAction } from './api'
import type { Repository, Routing, RunState, Task } from './api'
import { isActive, taskUpdateError } from './taskUpdate'

const states: Record<RunState, string> = {
  queued: 'Queued',
  running: 'Running',
  succeeded: 'Awaiting review',
  blocked: 'Blocked',
  failed: 'Failed',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
}
export function CardWorkflow({
  task,
  expanded,
  busy,
  repositories,
  routing,
  onBusyChange,
  onTask,
  onReview,
}: {
  task: Task
  expanded: boolean
  busy: boolean
  repositories: Repository[]
  routing: Routing | null
  onBusyChange: (busy: boolean) => void
  onTask: (task: Task) => void
  onReview: (task: Task) => void
}) {
  const [error, setError] = useState('')
  const run = task.latest_run
  const readiness = useProjectReadiness(
    task.project?.id,
    expanded && task.status === 'backlog' && !run,
  )
  const canExecute = readiness
    ? readiness.state === 'ready'
    : Boolean(task.repository)
  const repository = repositories.find((item) => item.id === task.repository)
  async function change(operation: () => Promise<Task>) {
    onBusyChange(true)
    setError('')
    try {
      onTask(await operation())
    } catch (cause) {
      setError(await taskUpdateError(cause, task, onTask))
    } finally {
      onBusyChange(false)
    }
  }
  return (
    <div className="card-workflow">
      <p className="workflow-hint">
        {routing?.approaches.find((mode) => mode.id === task.routing_mode)
          ?.label ?? 'Routing needed'}
        {task.frontier_agent
          ? ` - ${agentLabel(task.frontier_agent, routing)}`
          : ''}
      </p>
      {(task.workspace_mode === 'local' || task.base_branch) && (
        <p className="workflow-hint">
          {task.workspace_mode === 'local'
            ? 'Local checkout'
            : `New worktree from ${task.base_branch}`}
        </p>
      )}
      {task.status === 'backlog' ? (
        <>
          <button
            type="button"
            className="button button-secondary step-button"
            disabled={
              busy ||
              isActive(task) ||
              !canExecute ||
              !task.routing_mode ||
              Boolean(run && run.state !== 'succeeded')
            }
            onClick={() => void change(() => performAction(task, 'start'))}
          >
            {busy ? 'Starting…' : 'Start planning'}
          </button>
          {!run ? (
            <>
              <button
                type="button"
                className="button button-quiet step-button"
                disabled={busy || !canExecute || !task.routing_mode}
                onClick={() =>
                  void change(async () => {
                    const updated = await performAction(task, 'refine')
                    onReview(updated)
                    return updated
                  })
                }
              >
                Refine task
              </button>
              <p className="workflow-hint">
                Optional: clarify the goal first. Starting refinement fixes this
                task's project and agent choices.
              </p>
            </>
          ) : (
            <>
              <p className={`run-state state-${run.state}`}>
                Refinement:{' '}
                {run.state === 'succeeded'
                  ? 'Ready to plan'
                  : states[run.state]}
              </p>
              <button
                className="button button-secondary step-button"
                onClick={() => onReview(task)}
              >
                View refinement
              </button>
            </>
          )}
          {!task.routing_mode && (
            <p className="workflow-hint">
              Open the task title to choose routing.
            </p>
          )}
          {!canExecute && (
            <p className="workflow-hint">
              {readiness?.message ??
                'Open the task title to choose a Git project.'}
            </p>
          )}
        </>
      ) : (
        <>
          <p className="repository-name" title={repository?.path}>
            {repository?.name}
          </p>
          <p
            className={`run-state state-${task.completed_at ? 'approved' : run?.state}`}
          >
            {task.completed_at
              ? 'Approved'
              : task.status === 'final_approval'
                ? 'Awaiting final approval'
                : run
                  ? states[run.state]
                  : 'Ready'}
            {run && (
              <span>
                {agentLabel(run.agent, routing)} · Run {run.sequence}
              </span>
            )}
          </p>
          {run?.error && (
            <p className="feedback feedback-error form-error">{run.error}</p>
          )}
          <button
            type="button"
            className="button button-secondary step-button"
            onClick={() => onReview(task)}
          >
            {task.completed_at
              ? 'View history'
              : isActive(task)
                ? 'View run'
                : 'Review step'}
          </button>
        </>
      )}
      {error && (
        <p role="alert" className="feedback feedback-error form-error">
          {error}
        </p>
      )}
    </div>
  )
}
