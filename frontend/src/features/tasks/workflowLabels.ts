import type { Run, Task, WorkflowSnapshot } from './api'

export const stageLabels: Record<Task['status'] | Run['stage'], string> = {
  backlog: 'Backlog',
  refine: 'Refinement',
  plan: 'Plan',
  integrate: 'Integrate',
  test: 'Test (legacy)',
  code_review: 'Code Review',
  final_approval: 'Final Approval',
  retro: 'Retrospective',
}

export const approvalLabels: Partial<Record<Task['status'], string>> = {
  backlog: 'Start planning',
  plan: 'Approve plan & start Integrate',
  integrate: 'Approve implementation & start Code Review',
  code_review: 'Approve code review & continue',
  final_approval: 'Give final approval',
}

export function taskStageLabel(
  task: { workflow_snapshot?: Pick<WorkflowSnapshot, 'stage_labels'> },
  stage: string,
): string {
  return (
    task.workflow_snapshot?.stage_labels?.[
      stage as keyof WorkflowSnapshot['stage_labels']
    ] ??
    stageLabels[stage as keyof typeof stageLabels] ??
    stage
  )
}

export function taskApprovalLabel(task: Task) {
  if (task.workflow_snapshot?.execution_mode === 'decision') {
    return {
      backlog: 'Start planning',
      plan: 'Approve plan & start investigation',
      integrate: 'Approve findings & start decision review',
      code_review: 'Approve decision review & continue',
      final_approval: 'Accept decision',
    }[task.status]
  }
  return approvalLabels[task.status]
}

const stages = ['plan', 'integrate', 'code_review'] as const
const approvals = {
  plan: ['Approve plan', 'Approve investigation plan'],
  integrate: ['Approve validation', 'Approve findings'],
  code_review: ['Approve review', 'Approve decision review'],
}

export type ExecutionProfile = Pick<
  WorkflowSnapshot,
  'execution_mode' | 'steps' | 'stage_labels'
>

export function executionRoute(snapshot?: ExecutionProfile) {
  const decision = snapshot?.execution_mode === 'decision'
  const steps = stages.flatMap((stage) => {
    const labels = snapshot?.steps
      ?.filter((step) => step.stage === stage)
      .map((step) => step.label)
    return [
      ...(labels?.length
        ? labels
        : [snapshot?.stage_labels?.[stage] ?? stageLabels[stage]]
      ).map((label) => ({ stage, label, gate: false })),
      { stage, label: approvals[stage][decision ? 1 : 0], gate: true },
    ]
  })
  return [
    ...steps,
    {
      stage: 'final_approval',
      label: snapshot?.stage_labels?.final_approval ?? 'Final approval',
      gate: true,
    },
  ]
}
