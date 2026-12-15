import type { Routing } from './api'
import { initialFilters, type Filters } from './filters'

export function BoardFilters({
  agents,
  filters,
  onChange,
}: {
  agents: Routing['agents']
  filters: Filters
  onChange: (next: Filters) => void
}) {
  const count = Object.values(filters).filter(Boolean).length
  return (
    <details
      className="board-filter-menu"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.currentTarget.open = false
          event.currentTarget.querySelector('summary')?.focus()
        }
      }}
    >
      <summary className="button button-secondary">
        Filter{count ? ` (${count})` : ''}
      </summary>
      <div className="surface board-filter-fields" aria-label="Board filters">
        <label>
          Search tasks
          <input
            type="search"
            className="field"
            value={filters.query}
            onChange={(event) =>
              onChange({ ...filters, query: event.target.value })
            }
          />
        </label>
        <label>
          Attention
          <select
            className="field"
            value={filters.attention}
            onChange={(event) =>
              onChange({ ...filters, attention: event.target.value })
            }
          >
            <option value="">All tasks</option>
            <option value="approval">Awaiting approval</option>
            <option value="blocked">Blocked or failed</option>
          </select>
        </label>
        <label>
          Agent
          <select
            className="field"
            value={filters.agent}
            onChange={(event) =>
              onChange({ ...filters, agent: event.target.value })
            }
          >
            <option value="">All agents</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.label}
              </option>
            ))}
          </select>
        </label>
        <button
          className="button button-quiet"
          onClick={() => onChange(initialFilters)}
        >
          Clear filters
        </button>
      </div>
    </details>
  )
}
