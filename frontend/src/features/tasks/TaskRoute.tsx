import type { Task } from './api'
import { taskStageLabel } from './workflowLabels'

const stages = ['plan', 'integrate', 'code_review'] as const
const approvals = {
  plan: ['Approve plan', 'Approve investigation plan'],
  integrate: ['Approve validation', 'Approve findings'],
  code_review: ['Approve review', 'Approve decision review'],
}

export default function TaskRoute({ task }: { task: Task }) {
  const snapshot = task.workflow_snapshot
  const decision = snapshot?.execution_mode === 'decision'
  const run = task.latest_run
  const steps = stages.flatMap((stage) => {
    const labels = snapshot?.steps
      ?.filter((step) => step.stage === stage)
      .map((step) => step.label)
    return [
      ...(labels?.length ? labels : [taskStageLabel(task, stage)]).map(
        (label) => ({ stage, label, gate: false }),
      ),
      { stage, label: approvals[stage][decision ? 1 : 0], gate: true },
    ]
  })
  const waiting = run?.stage === task.status && run.state === 'succeeded'
  const current = steps.findIndex(
    (step) => step.stage === task.status && step.gate === waiting,
  )
  const route = [
    ...steps,
    {
      stage: 'final_approval',
      label: snapshot?.stage_labels?.final_approval ?? 'Final approval',
      gate: true,
    },
  ]
  const index = task.status === 'final_approval' ? steps.length : current
  const grouped = !waiting && index >= 0 && steps[index + 1]?.gate === false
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
