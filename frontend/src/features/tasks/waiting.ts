import type { Task } from './api'

export function questionKey(task: Task) {
  return (
    task.operations?.request_id ||
    (task.latest_run?.state === 'blocked' ? task.latest_run.id : undefined)
  )
}

export function isSnoozed(task: Task) {
  const request = questionKey(task)
  if (!request) return false
  try {
    return (
      Number(localStorage.getItem('torchbearer:snooze:' + request)) > Date.now()
    )
  } catch {
    return false
  }
}

export function snooze(requestId: string, until: number) {
  localStorage.setItem('torchbearer:snooze:' + requestId, String(until))
}

export function waitingTasks(tasks: Task[]) {
  return tasks
    .filter(
      (task) => task.operations?.group === 'needs_you' && !isSnoozed(task),
    )
    .sort(
      (a, b) =>
        Number(b.latest_run?.state === 'failed') -
          Number(a.latest_run?.state === 'failed') ||
        (a.operations?.since ?? a.updated_at).localeCompare(
          b.operations?.since ?? b.updated_at,
        ) ||
        a.id.localeCompare(b.id),
    )
}

export function elapsedSince(since: string, running = false) {
  const seconds = Math.max(
    0,
    Math.floor((Date.now() - Date.parse(since)) / 1000),
  )
  if (!Number.isFinite(seconds)) return ''
  const minutes = Math.floor(seconds / 60)
  if (running)
    return [minutes, seconds % 60]
      .map((n) => String(n).padStart(2, '0'))
      .join(':')
  if (minutes >= 1440) return Math.floor(minutes / 1440) + 'd'
  if (minutes >= 60) return Math.floor(minutes / 60) + 'h'
  return minutes ? minutes + 'm' : 'Now'
}
