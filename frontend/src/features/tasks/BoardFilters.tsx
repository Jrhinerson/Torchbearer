import { AgentLogo } from './TaskAgent'
import type { Task, Routing } from './api'
import { taskCardStatus } from './taskCardStatus'
import { initialFilters, attentionKind, type Filters } from './filters'
export function BoardFilters({
  tasks,
  agents,
  filters,
  onChange,
}: {
  tasks: Task[]
  agents: Routing['agents']
  filters: Filters
  onChange: (next: Filters) => void
}) {
  return (
    <div
      className="board-filters surface"
      role="group"
      aria-label="Board filters"
    >
      <input
        type="search"
        className="field"
        placeholder="Filter tasks, #issue, workflow…"
        aria-label="Search tasks"
        value={filters.query}
        onChange={(e) => onChange({ ...filters, query: e.target.value })}
      />
      <button
        className="button"
        aria-pressed={!filters.attention && !filters.agent && !filters.query}
        onClick={() =>
          onChange({ ...initialFilters, density: filters.density })
        }
      >
        All ({tasks.length})
      </button>
      {['approval', 'blocked'].map((kind) => (
        <button
          key={kind}
          className="button"
          data-attention={kind}
          aria-pressed={filters.attention === kind}
          onClick={() =>
            onChange({
              ...filters,
              attention: filters.attention === kind ? '' : kind,
            })
          }
        >
          <span className="status-dot" />
          {kind === 'approval' ? 'Awaiting approval' : 'Blocked / Failed'} (
          {tasks.filter((task) => attentionKind(task) === kind).length})
        </button>
      ))}
      {agents
        .filter((agent) =>
          tasks.some((task) => taskCardStatus(task).agent === agent.id),
        )
        .map((agent) => (
          <button
            key={agent.id}
            className="button"
            aria-pressed={filters.agent === agent.id}
            onClick={() =>
              onChange({
                ...filters,
                agent: filters.agent === agent.id ? '' : agent.id,
              })
            }
          >
            <AgentLogo agent={agent.id} />
            {agent.label}
          </button>
        ))}
      <select
        className="field"
        value={filters.density}
        aria-label="Card density"
        onChange={(e) => onChange({ ...filters, density: e.target.value })}
      >
        <option value="compact">Compact cards</option>
        <option value="comfortable">Roomy cards</option>
      </select>
    </div>
  )
}
