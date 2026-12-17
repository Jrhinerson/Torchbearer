import { WorkspaceSettings, KeyboardSettings } from './WorkspaceSettings'
import { useEffect, useState } from 'react'
import {
  autoConnectGitHub,
  connectGitHub,
  disconnectGitHub,
  getGitHubConnection,
  getGitHubHealth,
  scanGitHub,
  type GitHubCLIAccount,
  type GitHubConnection,
  type GitHubHealth,
} from './api'
import { navigateTo } from '../../lib/navigation'
import { useProjects } from '../projects/projectState'
import { isActiveProject } from '../projects/api'
import ProjectIcon from '../projects/ProjectIcon'
import type { OperationsOverview } from '../tasks/api'
import { AgentLogo } from '../tasks/TaskAgent'
import ManageProjects from '../projects/ManageProjects'
import ProjectSettings from '../projects/ProjectSettings'
import ThemeSettings from './ThemeSettings'
import './connections.css'

const capabilityLabels = {
  repositories: 'Repository access',
  projects: 'GitHub Projects',
  pull_requests: 'Pull requests',
  checks: 'GitHub checks',
  git: 'Local Git',
} satisfies Record<keyof GitHubHealth, string>

export default function SettingsPage({
  projectId = '',
  section,
  summary,
}: {
  projectId?: string
  section: string
  summary: OperationsOverview | null
}) {
  const { projects, clones } = useProjects()
  const active = projects.filter(isActiveProject)
  const sections = [
    ['appearance', 'Appearance'],
    ['projects', 'Projects & defaults'],
    ['agents', 'Agents & CLIs'],
    ['github', 'GitHub connection'],
    ['shortcuts', 'Keyboard shortcuts'],
  ]
  const current = projectId
    ? 'projects'
    : sections.some(([key]) => key === section)
      ? section
      : 'appearance'
  const overview = current === 'appearance'
  const [connection, setConnection] = useState<GitHubConnection | null>(null)
  const [health, setHealth] = useState<GitHubHealth | null>(null)
  const [accounts, setAccounts] = useState<GitHubCLIAccount[] | null>(null)
  const [login, setLogin] = useState('')
  const [guidance, setGuidance] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const account = connection?.account
  const connecting = accounts !== null
  const canChange = account && !account.reauthorization_required

  useEffect(() => {
    const controller = new AbortController()
    getGitHubConnection(controller.signal)
      .then(async (result) => {
        if (controller.signal.aborted) return
        setConnection(result)
        if (result.available) {
          const verified = await autoConnectGitHub(controller.signal)
          if (!controller.signal.aborted) setConnection(verified)
        }
      })
      .catch((cause: Error) => {
        if (!controller.signal.aborted) setError(cause.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false)
      })
    return () => controller.abort()
  }, [])

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusy(false)
    }
  }

  function rescan() {
    void run(async () => {
      if (!connection) setConnection(await getGitHubConnection())
      setAccounts([])
      setGuidance('')
      const { accounts: found, guidance: help } = await scanGitHub()
      setAccounts(found)
      setGuidance(help)
      setLogin((previous) =>
        found.some((item) => item.login === previous)
          ? previous
          : (found.find((item) => item.active)?.login ?? found[0]?.login ?? ''),
      )
    })
  }

  function link() {
    void run(async () => {
      setConnection(await connectGitHub(login))
      setHealth(null)
      setAccounts(null)
      setGuidance('')
    })
  }

  function disconnect() {
    void run(async () => {
      setConnection(await disconnectGitHub())
      setHealth(null)
      setAccounts(null)
      setGuidance('')
      setLogin('')
    })
  }

  function testConnection() {
    void run(async () => {
      setHealth(null)
      setHealth(await getGitHubHealth())
    })
  }

  return (
    <section
      className="settings-page"
      data-section={current}
      aria-labelledby="settings-heading"
    >
      <div className="settings-index">
        <h1 id="settings-heading">Settings</h1>
        <nav aria-label="Settings categories">
          {sections.map(([key, label]) => (
            <button
              className="button button-quiet"
              key={key}
              aria-current={current === key ? 'page' : undefined}
              onClick={() =>
                navigateTo(
                  key === 'appearance'
                    ? '/settings'
                    : '/settings?section=' + key,
                )
              }
            >
              {label}
            </button>
          ))}
        </nav>
      </div>
      <div className="settings-body">
        {projectId && <ProjectSettings key={projectId} projectId={projectId} />}
        {overview && (
          <>
            <ThemeSettings />
            <WorkspaceSettings />
          </>
        )}
        {current === 'shortcuts' && <KeyboardSettings />}
        {overview && <h2>Connections</h2>}
        <div className="settings-overview" data-overview={overview}>
          {overview && (
            <section className="surface settings-summary">
              <h3>Active projects · {active.length}</h3>
              {active.slice(0, 3).map((p) => (
                <button
                  className="button button-quiet"
                  key={p.id}
                  onClick={() => navigateTo('/settings?project=' + p.id)}
                >
                  <ProjectIcon project={p} />
                  <span>
                    <strong>{p.name}</strong>
                    <small>
                      {clones.find((c) => c.project_id === p.id)?.state ??
                        (p.default_routing_mode ?? 'frontier').replace(
                          '_',
                          ' ',
                        )}{' '}
                      ·{' '}
                      {p.default_routing_mode === 'local_only'
                        ? 'Pi'
                        : (p.default_frontier_agent ?? 'Codex')}
                    </small>
                  </span>
                  →
                </button>
              ))}
              <button
                className="button button-link"
                onClick={() => navigateTo('/settings?section=projects')}
              >
                Manage projects
              </button>
            </section>
          )}
          {(overview || current === 'github') && (
            <section
              className="connections-section"
              aria-label={overview ? 'GitHub connection' : 'Connections'}
            >
              {!overview && (
                <header className="settings-section-header">
                  <h2 id="connections-heading">Connections</h2>
                  <p>Connect the accounts you use for your work.</p>
                </header>
              )}
              <article
                className="surface connection-card"
                aria-labelledby="github-heading"
              >
                <div className="connection-header">
                  <svg
                    className="connection-icon"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path d="M12 .75a11.25 11.25 0 0 0-3.56 21.92c.56.1.77-.24.77-.54v-2.1c-3.13.68-3.79-1.33-3.79-1.33-.51-1.3-1.25-1.65-1.25-1.65-1.02-.7.08-.69.08-.69 1.13.08 1.73 1.16 1.73 1.16 1 1.72 2.64 1.22 3.28.93.1-.73.4-1.22.71-1.5-2.5-.29-5.13-1.25-5.13-5.56 0-1.23.44-2.23 1.16-3.02-.12-.28-.5-1.43.11-2.98 0 0 .95-.3 3.1 1.15a10.8 10.8 0 0 1 5.63 0c2.15-1.46 3.09-1.15 3.09-1.15.61 1.55.23 2.7.11 2.98.72.79 1.16 1.8 1.16 3.02 0 4.32-2.63 5.27-5.14 5.55.4.35.76 1.03.76 2.08v3.1c0 .3.2.65.78.54A11.25 11.25 0 0 0 12 .75Z" />
                  </svg>
                  <div className="connection-heading">
                    <h3 id="github-heading">GitHub</h3>
                    <p>
                      Automatically connects using your saved GitHub CLI
                      account.
                    </p>
                  </div>
                  <span className="badge">
                    {account?.reauthorization_required
                      ? 'Sign-in required'
                      : account
                        ? 'Connected'
                        : 'Not connected'}
                  </span>
                </div>

                {account && (
                  <div className="connection-account">
                    {account.avatar_url === '' ? (
                      <span
                        className="github-account-avatar github-account-initials"
                        aria-hidden="true"
                      >
                        {(account.name || account.login)
                          .split(/[\s-]+/)
                          .slice(0, 2)
                          .map((part) => part[0]?.toUpperCase())
                          .join('')}
                      </span>
                    ) : (
                      <img
                        className="github-account-avatar"
                        src={
                          account.avatar_url ??
                          `https://avatars.githubusercontent.com/u/${account.id}?s=96`
                        }
                        width={44}
                        height={44}
                        alt=""
                      />
                    )}
                    <div>
                      <a
                        href={`https://github.com/${account.login}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        @{account.login}
                      </a>
                      {account.name && <p>{account.name}</p>}
                    </div>
                  </div>
                )}

                {!connection && busy && (
                  <p role="status">Loading connections...</p>
                )}
                {account?.reauthorization_required && (
                  <p className="feedback feedback-info">
                    Choose a saved GitHub CLI account to reconnect.
                  </p>
                )}
                {connection && !connection.available && (
                  <p className="feedback feedback-info">
                    {connection.unavailable_reason}
                  </p>
                )}
                {guidance && (
                  <p className="feedback feedback-info" role="status">
                    {guidance}
                  </p>
                )}
                {error && (
                  <p className="feedback feedback-error" role="alert">
                    {error}
                  </p>
                )}

                {connecting && accounts.length > 0 && (
                  <div className="connection-actions">
                    <label className="field-label">
                      GitHub CLI account
                      <select
                        className="field"
                        value={login}
                        disabled={busy}
                        onChange={(event) => setLogin(event.target.value)}
                      >
                        {accounts.map((item) => (
                          <option key={item.login} value={item.login}>
                            @{item.login}
                            {item.active ? ' (active in gh)' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="button button-primary"
                      disabled={busy || !login}
                      onClick={link}
                    >
                      Connect
                    </button>
                  </div>
                )}
                <div className="connection-actions">
                  {canChange && !connecting && (
                    <button
                      type="button"
                      className="button button-primary"
                      disabled={busy || !connection?.available}
                      onClick={rescan}
                    >
                      Change account
                    </button>
                  )}
                  <button
                    type="button"
                    className="button button-secondary"
                    disabled={busy || connection?.available === false}
                    aria-busy={busy}
                    onClick={rescan}
                  >
                    Rescan
                  </button>
                  {account && (
                    <button
                      type="button"
                      className="button button-quiet"
                      disabled={busy}
                      onClick={disconnect}
                    >
                      Disconnect
                    </button>
                  )}
                </div>
              </article>
              {!overview && account && (
                <article className="surface connection-card github-health">
                  <div className="connection-header">
                    <h3 className="connection-heading">Connection health</h3>
                    <button
                      className="button button-secondary"
                      disabled={busy || !canChange}
                      onClick={testConnection}
                    >
                      Test connection
                    </button>
                  </div>
                  <dl>
                    {Object.entries(capabilityLabels).map(([name, label]) => {
                      const result = health?.[name as keyof GitHubHealth]
                      return (
                        <div className="github-capability" key={name}>
                          <dt>{label}</dt>
                          <dd data-status={result?.status}>
                            {result?.detail ??
                              'Run a connection test to verify access.'}
                          </dd>
                        </div>
                      )
                    })}
                  </dl>
                  {connection?.last_successful_refresh && (
                    <small>
                      Last successful refresh ·{' '}
                      {new Date(
                        connection.last_successful_refresh,
                      ).toLocaleString()}
                    </small>
                  )}
                </article>
              )}
            </section>
          )}
        </div>
        {(overview || current === 'agents') && (
          <section className="surface settings-summary">
            <h3>Agents &amp; CLIs</h3>
            {summary?.worker.capacity != null && (
              <div className="workflow-hint">
                <p>
                  Worker capacity · {summary.worker.capacity}{' '}
                  {summary.worker.capacity === 1 ? 'slot' : 'slots'}
                </p>
                <p>
                  Set <code>TORCHBEARER_CONCURRENT_TASKS</code> before starting
                  the worker to change capacity.
                </p>
              </div>
            )}
            <div className="agent-health">
              {summary?.agents.map((agent) => (
                <div key={agent.id} data-ready={agent.available}>
                  <AgentLogo agent={agent.id} />
                  <div>
                    {agent.label}
                    <small>
                      {agent.available ? 'Available' : 'Not installed'}
                    </small>
                  </div>
                </div>
              )) ?? 'Checking availability…'}
            </div>
          </section>
        )}
        {!projectId && current === 'projects' && (
          <section className="connections-section" aria-label="Projects">
            <ManageProjects />
          </section>
        )}
      </div>
    </section>
  )
}
