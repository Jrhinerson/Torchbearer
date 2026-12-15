import type { TaskUsageSummary } from './api'
import {
  formatElapsed,
  formatEstimatedCost,
  formatTokens,
} from './usageFormatting'

export function TaskUsageDetails({ summary }: { summary: TaskUsageSummary }) {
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
