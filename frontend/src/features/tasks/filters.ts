import type { Task } from './api'
import { taskCardStatus } from './taskCardStatus'

export const initialFilters = {
  query: '',
  attention: '',
  agent: '',
}
export type Filters = typeof initialFilters

export function attentionKind(task: Task) {
  if (task.completed_at) return ''
  if (task.operations?.request_id) return 'blocked'
  if (
    ['blocked', 'failed', 'interrupted', 'cancelled'].includes(
      task.latest_run?.state ?? '',
    )
  )
    return 'blocked'
  return task.status === 'final_approval' ||
    task.latest_run?.state === 'succeeded'
    ? 'approval'
    : ''
}

export function matchesTask(task: Task, f: Filters) {
  const text = [
    task.title,
    task.description,
    task.project?.name,
    task.github_repository,
    task.github_issue_number ? '#' + task.github_issue_number : '',
    task.workflow_snapshot?.name,
    task.operations?.reason,
    task.branch,
  ].join(' ')
  return (
    (!f.agent || taskCardStatus(task).agent === f.agent) &&
    (!f.attention || attentionKind(task) === f.attention) &&
    text.toLowerCase().includes(f.query.trim().toLowerCase())
  )
}
