import {
  agentLabel,
  type Routing,
  type Run,
  type Task,
  type TaskFlowData,
} from './api'
import { PlanningMessage } from './PlanningMessage'
import { TaskUsageDetails } from './TaskUsageDetails'
import { elapsedSince } from './waiting'
import { taskStageLabel } from './workflowLabels'

function failedChecks(run: Run | undefined) {
  return (run?.result.tests ?? []).filter((check) =>
    /^(fail|failed|error)$/i.test(check.outcome),
  )
}

function previousMatchingFailure(run: Run, history: TaskFlowData) {
  const prior = history.runs
    .filter((item) => item.stage === run.stage && item.sequence < run.sequence)
    .sort((a, b) => b.sequence - a.sequence)[0]
  const signature = (check: ReturnType<typeof failedChecks>[number]) =>
    check.command.trim() + '\n' + check.details.trim()
  const current = failedChecks(run).filter((check) => check.details.trim())
  return prior?.state === 'failed' &&
    current.some((check) =>
      failedChecks(prior).some(
        (before) => signature(before) === signature(check),
      ),
    )
    ? prior
    : undefined
}

export function TaskChecks({
  run,
  history,
}: {
  run?: Run
  history: TaskFlowData
}) {
  const tests = run?.result.tests ?? []
  const failures = failedChecks(run)
  const other = tests.filter((check) => !failures.includes(check))
  const repeated = run && previousMatchingFailure(run, history)
  return (
    <section className="task-evidence">
      <h2>
        {failures.length
          ? `${failures.length} of ${tests.length} checks failed`
          : 'Reported checks'}
      </h2>
      {failures.map((check, index) => (
        <section
          className="check-result surface"
          data-failed="true"
          key={index}
        >
          <header>
            <b>Failed</b>
            <code>{check.command}</code>
          </header>
          <pre>
            {check.details || 'The agent did not report failure details.'}
          </pre>
        </section>
      ))}
      {run?.error && (
        <p role="status" className="feedback feedback-error">
          {run.error}
        </p>
      )}
      {repeated && (
        <p className="feedback feedback-warning">
          Same failure as attempt {repeated.sequence}
          {repeated.finished_at
            ? ` (${elapsedSince(repeated.finished_at)} ago)`
            : ''}
          . A plain rerun is unlikely to pass.
        </p>
      )}
      {other.length > 0 && (
        <details className="check-result surface" open={!failures.length}>
          <summary>
            {other.length}{' '}
            {other.every((check) => check.outcome === 'pass')
              ? 'passed'
              : 'other'}{' '}
            {other.length === 1 ? 'check' : 'checks'}
          </summary>
          {other.map((check, index) => (
            <section key={index}>
              <header>
                <b
                  className={
                    check.outcome === 'pass' ? 'check-pass' : undefined
                  }
                >
                  {check.outcome}
                </b>
                <code>{check.command}</code>
              </header>
              {check.details && <pre>{check.details}</pre>}
            </section>
          ))}
        </details>
      )}
      {!tests.length && <p>No checks were recorded for this attempt.</p>}
      {run?.log && (
        <details className="check-result surface">
          <summary>Execution log</summary>
          <pre>{run.log}</pre>
        </details>
      )}
    </section>
  )
}

export function DecisionFindings({ run }: { run?: Run }) {
  const decision =
    run?.result.artifacts?.decision ??
    run?.input_context?.artifacts?.implementation?.result.artifacts?.decision
  if (!decision) return null
  return (
    <section className="task-evidence" aria-label="Decision findings">
      <h2>Decision findings</h2>
      <p>{decision.question}</p>
      <div className="recommendation">
        <h3>Recommendation</h3>
        <p>{decision.recommendation}</p>
      </div>
      <h3>Findings</h3>
      <ul>
        {decision.findings.map((item, index) => (
          <li key={index}>
            {item.summary} <code>{item.source}</code>
          </li>
        ))}
      </ul>
      <h3>Alternatives</h3>
      <ul>
        {decision.options.map((item, index) => (
          <li key={index}>
            <strong>{item.name}</strong> · {item.tradeoffs}
          </li>
        ))}
      </ul>
      {decision.limitations && <p>{decision.limitations}</p>}
    </section>
  )
}

export function TaskHistory({
  selectedStep,
  onReturn,
  task,
  history,
  routing,
  run,
  onRun,
  inspectError,
  loadOlder,
  loadingOlder,
  olderError,
}: {
  task: Task
  history: TaskFlowData
  routing: Routing | null
  run?: Run
  onRun: (id: string | null) => void
  selectedStep?: string
  onReturn: () => void
  inspectError: string
  loadOlder: () => Promise<boolean>
  loadingOlder: boolean
  olderError: string
}) {
  const step = history.nodes.find((node) => node.id === selectedStep)
  const report = run?.result.workflow_steps?.find(
    (item) => item.step_id === selectedStep,
  )
  return (
    <section className="task-evidence">
      {step && (
        <section className="step-evidence" id="step-evidence" tabIndex={-1}>
          <div className="evidence-heading">
            <h2>{step.label}</h2>
            <button className="button button-link" onClick={onReturn}>
              Return to current step →
            </button>
          </div>
          {report && (
            <>
              <p>{report.summary}</p>
              {report.test_indexes?.map((i) => {
                const test = run?.result.tests?.[i]
                return test ? (
                  <p key={i}>
                    <code>{test.command}</code> · {test.outcome}
                  </p>
                ) : null
              })}
            </>
          )}
          {!report && (
            <p>
              {step.kind === 'gate' ? 'Approval' : 'Run'} ·{' '}
              {step.state.replaceAll('_', ' ')}
            </p>
          )}
        </section>
      )}
      <h2>Attempts</h2>
      {!history.runs.length && <p>No attempts yet.</p>}
      {history.runs.map((attempt) => (
        <button
          className="button button-secondary history-attempt"
          key={attempt.id}
          aria-pressed={run?.id === attempt.id}
          onClick={() =>
            onRun(attempt.id === history.latest_run_id ? null : attempt.id)
          }
        >
          Attempt {attempt.sequence} · {taskStageLabel(task, attempt.stage)} ·{' '}
          {agentLabel(attempt.agent, routing)} · {attempt.state}
        </button>
      ))}
      {history.older_before && (
        <button
          className="button button-secondary"
          disabled={loadingOlder}
          onClick={() => void loadOlder()}
        >
          {loadingOlder ? 'Loading older attempts…' : 'Load older attempts'}
        </button>
      )}
      {olderError && <p role="alert">{olderError}</p>}
      {inspectError && <p role="alert">{inspectError}</p>}
      {run && (
        <>
          <h3>Attempt {run.sequence} result</h3>
          {run.result.summary && <p>{run.result.summary}</p>}
          {run.result.details && (
            <PlanningMessage>{run.result.details}</PlanningMessage>
          )}
          <DecisionFindings run={run} />
          <TaskChecks run={run} history={history} />
        </>
      )}
      {history.decisions.length > 0 && (
        <section>
          <h3>Decisions</h3>
          <ul>
            {history.decisions.map((decision) => (
              <li key={decision.id}>
                {decision.action.replaceAll('_', ' ')} ·{' '}
                {taskStageLabel(task, decision.from_stage)} →{' '}
                {taskStageLabel(task, decision.to_stage)}
                {decision.feedback && <p>{decision.feedback}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {history.usage_summary && history.usage_summary.attempts > 0 && (
        <TaskUsageDetails summary={history.usage_summary} />
      )}
    </section>
  )
}

export function TaskActivity({ run }: { run?: Run }) {
  return (
    <section className="task-evidence">
      <h2>Activity</h2>
      {run ? (
        <>
          <ol className="run-timeline">
            {[...(run.activity ?? [])].reverse().map((event) => (
              <li key={event.id}>
                <div>
                  <strong>{event.label}</strong>
                  {event.started_at ? (
                    <time dateTime={event.started_at}>
                      {new Date(event.started_at).toLocaleTimeString()}
                    </time>
                  ) : (
                    <small>{event.status}</small>
                  )}
                </div>
                {event.target && <code>{event.target}</code>}
              </li>
            ))}
            <li>
              <div>
                <strong>
                  {run.started_at ? 'Attempt started' : 'Attempt queued'}
                </strong>
                <time dateTime={run.started_at ?? run.created_at}>
                  {new Date(
                    run.started_at ?? run.created_at,
                  ).toLocaleTimeString()}
                </time>
              </div>
            </li>
          </ol>
          {run.live_text && <PlanningMessage>{run.live_text}</PlanningMessage>}
          {run.log && (
            <details className="check-result surface">
              <summary>Execution log</summary>
              <pre>{run.log}</pre>
            </details>
          )}
        </>
      ) : (
        <p>No activity yet.</p>
      )}
    </section>
  )
}
