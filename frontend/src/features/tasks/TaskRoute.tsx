import type { Task } from './api'

const stages = [
  ['plan', 'Plan'],
  ['integrate', 'Work'],
  ['code_review', 'Review'],
  ['final_approval', 'Accept'],
] as const

export default function TaskRoute({ task }: { task: Task }) {
  const current = stages.findIndex(([id]) => id === task.status)
  return (
    <ol
      className="task-mini-route"
      aria-label="Workflow progress"
      data-running={
        task.operations?.running && task.operations.group === 'active'
      }
    >
      {stages.map(([id, label], i) => (
        <li
          key={id}
          data-current={i === current && !task.completed_at}
          data-complete={!!task.completed_at || i < current}
          aria-current={
            i === current && !task.completed_at ? 'step' : undefined
          }
          title={task.workflow_snapshot?.stage_labels?.[id] ?? label}
        >
          <span className="sr-only">
            {task.workflow_snapshot?.stage_labels?.[id] ?? label}
            {task.completed_at || i < current
              ? ' complete'
              : i === current
                ? ' current'
                : ''}
          </span>
        </li>
      ))}
    </ol>
  )
}
