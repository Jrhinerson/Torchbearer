import { ApiTimeoutError } from '../../lib/api'
import { getTask } from './api'
import type { Task } from './api'

export const isActive = (task: Task) =>
  task.latest_run?.state === 'queued' || task.latest_run?.state === 'running'

export async function taskUpdateError(
  cause: unknown,
  task: Task,
  onTask: (task: Task) => void,
) {
  if (!(cause instanceof ApiTimeoutError))
    return cause instanceof Error ? cause.message : 'Could not update the task.'
  try {
    onTask(await getTask(task.id, AbortSignal.timeout(5_000)))
    return 'The update timed out. Check the refreshed task before retrying.'
  } catch {
    return 'The update timed out and its status could not be checked. Refresh the task before retrying.'
  }
}
