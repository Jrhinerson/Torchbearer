import { agentLabel } from './api'
import type { Routing, Run, Task, TaskFlowData, TaskUsageSummary } from './api'
import {
  formatElapsed,
  formatEstimatedCost,
  formatTokens,
} from './usageFormatting'
import { useState } from 'react'
import { ReviewChanges } from './ReviewChanges'

export function DecisionInspector({
  task,
  run,
  routing,
  canApprove,
  busy,
  onConversation,
  historical,
  onLatest,
  history,
  onInspectRun,
  onAction,
  actionsCurrent,
}: {
  task: Task
  run: Run | undefined
  routing: Routing | null
  canApprove: boolean
  busy: boolean
  onConversation: () => void
  historical: boolean
  onLatest: () => void
  history: TaskFlowData
  onInspectRun: (id: string | null) => void
  onAction: (action: TaskFlowData['actions'][number]) => void
  actionsCurrent: boolean
}) {
  const [tab, setTab] = useState('Summary')
  const checks = run?.result.tests ?? []
  const tabs = ['Summary', 'Changes', 'Checks']
  const next = task.operations?.next_agent
  const usage = history.usage_summary
  const decision =
    run?.result.artifacts?.decision ??
    run?.input_context?.artifacts?.implementation?.result.artifacts?.decision
  const recent = [
    ...history.runs.map((attempt) => ({
      id: `run-${attempt.id}`,
      runId: attempt.id,
      time: attempt.finished_at ?? attempt.started_at ?? attempt.created_at,
      label: `${agentLabel(attempt.agent, routing)} · ${attempt.stage.replaceAll('_', ' ')} · ${attempt.state}`,
    })),
    ...history.decisions.map((item) => ({
      id: `decision-${item.id}`,
      runId: (item as typeof item & { run?: string }).run ?? null,
      time: item.created_at,
      label: `You · ${item.action.replaceAll('_', ' ')}`,
    })),
  ]
    .sort((a, b) => b.time.localeCompare(a.time) || b.id.localeCompare(a.id))
    .slice(0, 5)
  return (
    <aside className="decision-inspector" aria-label="Task details and actions">
      <div role="tablist" aria-label="Review evidence" className="review-tabs">
        {tabs.map((name, i) => (
          <button
            type="button"
            role="tab"
            id={'tab-' + name}
            aria-controls="review-panel"
            key={name}
            tabIndex={tab === name ? 0 : -1}
            aria-selected={tab === name}
            onClick={() => setTab(name)}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')
                return
              event.preventDefault()
              const target =
                tabs[(i + (event.key === 'ArrowRight' ? 1 : 2)) % 3]
              setTab(target)
              document.getElementById('tab-' + target)?.focus()
            }}
          >
            {name}
            {name === 'Checks' ? ' (' + checks.length + ')' : ''}
          </button>
        ))}
      </div>
      <div
        id="review-panel"
        role="tabpanel"
        aria-labelledby={'tab-' + tab}
        className="review-content"
      >
        {tab === 'Changes' ? (
          historical ? (
            <p>File changes are only available for the current workspace.</p>
          ) : (
            <ReviewChanges key={task.revision} task={task} run={run} />
          )
        ) : tab === 'Checks' ? (
          <>
            <h3>Reported checks</h3>
            {!checks.length && <p>No checks recorded for this attempt.</p>}
            {checks.map((check, index) => (
              <section key={index}>
                <strong>{check.outcome}</strong>
                <pre>{check.command}</pre>
                <p>{check.details}</p>
              </section>
            ))}
          </>
        ) : (
          <>
            <h3>
              {historical
                ? 'Historical attempt'
                : task.completed_at
                  ? 'Accepted result'
                  : task.operations?.group === 'needs_you'
                    ? 'Decision required'
                    : 'Execution details'}
            </h3>
            <p className="inspector-title">{task.title}</p>
            <p className="task-operation-state">
              {historical
                ? `Attempt ${run?.sequence} · ${run?.stage}`
                : task.operations?.reason}
            </p>
            {run?.result.summary && <p>{run.result.summary}</p>}
            {run &&
              ['failed', 'blocked', 'cancelled', 'interrupted'].includes(
                run.state,
              ) && (
                <section aria-label="Execution blocker">
                  <h4>
                    {run.state === 'blocked'
                      ? 'Input or resolution needed'
                      : 'Execution needs attention'}
                  </h4>
                  <p className="feedback feedback-error">
                    {run.error ||
                      run.result.details ||
                      run.result.summary ||
                      `Attempt ${run.sequence} was ${run.state}. Review the workspace before retrying.`}
                  </p>
                </section>
              )}
            {!historical && !task.completed_at && (
              <section>
                <h4>Next handoff</h4>
                <p>
                  {run ? agentLabel(run.agent, routing) : 'Agent'} → You
                  {next ? ` → ${agentLabel(next, routing)}` : ''}
                </p>
              </section>
            )}
            {historical ? (
              <button className="button button-secondary" onClick={onLatest}>
                Return to latest attempt
              </button>
            ) : (
              <>
                {(history.actions ?? [])
                  .filter(
                    (action) =>
                      ![
                        'approve',
                        'final_approve',
                        'plan_message',
                        'revise',
                        'send_back',
                        'cancel',
                        'retry',
                        'refine',
                        'retro',
                      ].includes(action.action) &&
                      action.label !== 'Answer question' &&
                      !(
                        action.action === 'start' && run?.state === 'succeeded'
                      ),
                  )
                  .map((action) => {
                    const stage =
                      action.action === 'refine' || action.action === 'retro'
                        ? action.action
                        : task.status
                    const agent =
                      task.stage_agents[stage as keyof Task['stage_agents']]
                    const unavailable =
                      !['cancel', 'settings'].includes(action.action) &&
                      agent &&
                      routing?.agents.some(
                        (item) => item.id === agent && !item.available,
                      )
                    return (
                      <div key={action.action}>
                        <button
                          className="button button-secondary"
                          disabled={
                            busy ||
                            !actionsCurrent ||
                            !action.enabled ||
                            Boolean(unavailable) ||
                            (action.requires_fingerprint && !canApprove)
                          }
                          onClick={() => onAction(action)}
                        >
                          {action.label}
                        </button>
                        {action.reason && (
                          <p className="workflow-hint">{action.reason}</p>
                        )}
                        {unavailable && (
                          <p className="workflow-hint">
                            Install {agentLabel(agent!, routing)} before
                            continuing.
                          </p>
                        )}
                      </div>
                    )
                  })}
                <button
                  className="button button-secondary"
                  onClick={onConversation}
                >
                  {task.completed_at
                    ? 'View conversation'
                    : run?.state === 'blocked'
                      ? task.status === 'plan' || task.status === 'backlog'
                        ? 'Answer question'
                        : 'Resolve blocker'
                      : run &&
                          ['failed', 'cancelled', 'interrupted'].includes(
                            run.state,
                          )
                        ? 'Review failure & revise'
                        : 'Conversation & revision'}
                </button>
              </>
            )}
            {decision && (
              <section aria-label="Decision artifact">
                <h4>Decision artifact</h4>
                <p>{decision.question}</p>
                <h4>Findings</h4>
                <ul>
                  {decision.findings.map((finding, index) => (
                    <li key={index}>
                      {finding.summary}
                      <br />
                      <code>{finding.source}</code>
                    </li>
                  ))}
                </ul>
                <h4>Alternatives</h4>
                <ul>
                  {decision.options.map((option, index) => (
                    <li key={index}>
                      <strong>{option.name}</strong>: {option.tradeoffs}
                    </li>
                  ))}
                </ul>
                <h4>Recommendation</h4>
                <p>{decision.recommendation}</p>
                <h4>Limitations</h4>
                <p>{decision.limitations}</p>
              </section>
            )}

            <section aria-label="Recent task activity">
              <h4>Recent activity</h4>
              <ol className="inspector-activity">
                {recent.map((item) => (
                  <li key={item.id}>
                    <button
                      className="button button-link"
                      type="button"
                      onClick={() => onInspectRun(item.runId)}
                    >
                      {item.label}
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          </>
        )}
      </div>
      {usage && usage.attempts > 0 && <TaskUsageDetails summary={usage} />}
    </aside>
  )
}

function TaskUsageDetails({ summary }: { summary: TaskUsageSummary }) {
  const { metrics } = summary
  const rows = [
    ['Input tokens', metrics.input_tokens],
    ['Output tokens', metrics.output_tokens],
    ['Cache read tokens', metrics.cache_read_tokens],
    ['Cache write tokens', metrics.cache_write_tokens],
  ] as const
  const cost = metrics.estimated_cost_usd
  return (
    <details
      className="inspector-usage-section"
      aria-label="Task usage and cost"
    >
      <summary>Usage &amp; cost</summary>
      <dl className="inspector-usage">
        {summary.duration_ms != null && (
          <div>
            <dt>Run time</dt>
            <dd>{formatElapsed(summary.duration_ms)}</dd>
          </div>
        )}
        {rows.map(([label, metric]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              {metric.value == null
                ? 'Unavailable'
                : formatTokens(metric.value)}
              {metric.value != null && !metric.complete && ' (partial)'}
            </dd>
          </div>
        ))}
        <div>
          <dt>Estimated cost</dt>
          <dd>
            {cost.value == null
              ? 'Unavailable'
              : formatEstimatedCost(cost.value)}
            {cost.value != null && !cost.complete && ' (partial)'}
          </dd>
        </div>
      </dl>
    </details>
  )
}
