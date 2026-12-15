import { AgentLogo } from './TaskAgent'
import type { OperationsOverview } from './api'

export function AgentActivity({
  summary,
}: {
  summary: OperationsOverview | null
}) {
  if (!summary) return null
  return (
    <section className="agent-activity" aria-label="Agent task activity">
      <h2>Agents</h2>
      {summary.agents.map((agent) => (
        <div className="agent-activity-row" key={agent.id}>
          <AgentLogo agent={agent.id} />
          <span>{agent.label}</span>
          <span>
            {agent.running > 0 && (
              <span className="badge" data-state="running">
                {agent.running} running
              </span>
            )}
            {agent.queued > 0 && (
              <span className="badge" data-state="queued">
                {agent.queued} queued
              </span>
            )}
            {!agent.running &&
              !agent.queued &&
              (agent.available ? 'Idle' : 'Not installed')}
          </span>
        </div>
      ))}
    </section>
  )
}
