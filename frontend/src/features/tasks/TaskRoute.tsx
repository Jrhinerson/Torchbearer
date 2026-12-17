import type { TaskCard } from './api'
import { executionRoute } from './workflowLabels'

export default function TaskRoute({ task }: { task: TaskCard }) {
  const route = executionRoute(task.workflow_snapshot)
  const run = task.latest_run
  const waiting =
    task.status === 'final_approval' ||
    (run?.stage === task.status && run.state === 'succeeded')
  const index = route.findIndex(
    (step) => step.stage === task.status && step.gate === waiting,
  )
  const grouped = !waiting && index >= 0 && route[index + 1]?.gate === false
  return (
    <ol
      className="task-mini-route"
      aria-label="Workflow progress"
      data-running={
        task.operations?.running && task.operations.group === 'active'
      }
    >
      {route.map(({ stage, label, gate }, i) => {
        const done = !!task.completed_at || i < index
        const active =
          !done && (i === index || (grouped && !gate && stage === task.status))
        const state = done
          ? ' complete'
          : active
            ? grouped
              ? ' in current stage'
              : ' current'
            : ''
        return (
          <li
            key={i}
            data-current={active}
            data-complete={done}
            aria-current={active && !grouped ? 'step' : undefined}
            title={label + state}
          >
            <span className="sr-only">
              {label}
              {state}
            </span>
          </li>
        )
      })}
    </ol>
  )
}
