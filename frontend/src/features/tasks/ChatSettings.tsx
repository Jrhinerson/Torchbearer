import { useId, useRef, useState } from 'react'
import type {
  ChatSettings as Settings,
  Routing,
  Stage,
  SupportStage,
  Task,
} from './api'
import { agentLabel, thinkingLabel } from './api'
import { AgentLogo } from './TaskAgent'
import './chatSettings.css'

export function ChatSettings({
  task,
  stage,
  routing,
  disabled,
  onSave,
}: {
  task: Task
  stage: Stage | SupportStage
  routing: Routing | null
  disabled: boolean
  onSave: (stage: Stage | SupportStage, settings: Settings) => Promise<void>
}) {
  const id = useId()
  const search = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const saving = useRef(false)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [pending, setPending] = useState<Settings | null>(null)
  const selected = pending ?? task.chat_settings?.[stage] ?? {}
  const agentId = selected.agent ?? task.stage_agents[stage]
  const agent = routing?.agents.find((entry) => entry.id === agentId)
  const providerName = agentId ? agentLabel(agentId, routing) : 'Agent'
  const model = agent?.models?.find(
    (entry) => entry.id === (selected.model ?? ''),
  )
  const locked =
    disabled || !routing || Boolean(routing.read_only) || !task.routing_mode
  const canWrite =
    stage === 'integrate' &&
    task.workflow_snapshot?.execution_mode !== 'decision'
  const sandbox = selected.sandbox ?? 'default'
  const modelName = model?.label ?? selected.model ?? providerName
  const modelText = model?.id
    ? model.label
    : selected.model
      ? `${selected.model} · Unavailable`
      : `${providerName} · Default`
  const effort =
    selected.thinking && selected.thinking !== 'default'
      ? thinkingLabel(selected.thinking)
      : ''

  async function save(value: Settings) {
    if (locked || saving.current) return
    saving.current = true
    setPending(value)
    setError('')
    setStatus('Saving settings…')
    try {
      await onSave(stage, value)
      setStatus('Settings saved for the next run.')
    } catch (cause) {
      setStatus('')
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not save chat settings.',
      )
    } finally {
      setPending(null)
      saving.current = false
    }
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="button button-quiet chat-model-trigger"
        popoverTarget={id}
        disabled={locked}
        aria-haspopup="dialog"
        aria-label={`Model and thinking: ${modelName}${effort ? ` · ${effort}` : ''}`}
        title={effort ? `${modelText} · ${effort}` : modelText}
        onClick={() => requestAnimationFrame(() => search.current?.focus())}
      >
        {agentId && <AgentLogo agent={agentId} />}
        <span className="chat-model-name">{modelText}</span>
        {effort && <span className="chat-setting-muted">{effort}</span>}
        <span aria-hidden="true">⌄</span>
      </button>
      <div
        id={id}
        popover="auto"
        role="dialog"
        aria-label="Agent chat settings"
        className="chat-model-popover"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            event.currentTarget.hidePopover()
            trigger.current?.focus()
          }
        }}
      >
        <div className="chat-model-columns">
          <div className="chat-model-list">
            <label className="sr-only" htmlFor={`${id}-search`}>
              Search models
            </label>
            <input
              ref={search}
              id={`${id}-search`}
              type="search"
              className="field"
              placeholder="Search models…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="chat-model-results">
              {routing?.agents.map((provider) => {
                const models = (
                  provider.models ?? [
                    {
                      id: '',
                      label: 'Provider default',
                      thinking_levels: [],
                      speeds: ['default'],
                    },
                  ]
                ).filter((entry) =>
                  `${provider.label} ${entry.label}`
                    .toLowerCase()
                    .includes(query.toLowerCase()),
                )
                return (
                  models.length > 0 && (
                    <section
                      key={provider.id}
                      aria-label={`${provider.label} models`}
                    >
                      <h4>
                        <AgentLogo agent={provider.id} />
                        {provider.label}
                        {!provider.available && ' · Not installed'}
                      </h4>
                      {models.map((entry) => (
                        <button
                          key={entry.id}
                          type="button"
                          className="chat-model-option"
                          disabled={locked || !provider.available}
                          aria-pressed={
                            provider.id === agent?.id &&
                            entry.id === (selected.model ?? '')
                          }
                          onClick={() =>
                            void save({
                              agent: provider.id,
                              model: entry.id,
                              thinking: 'default',
                              speed: 'default',
                              sandbox,
                            })
                          }
                        >
                          <span>{entry.label}</span>
                          <span aria-hidden="true">
                            {provider.id === agent?.id &&
                            entry.id === (selected.model ?? '')
                              ? '✓'
                              : ''}
                          </span>
                        </button>
                      ))}
                    </section>
                  )
                )
              })}
              {routing &&
                !routing.agents.some((provider) =>
                  (provider.models ?? [{ label: 'Provider default' }]).some(
                    (entry) =>
                      `${provider.label} ${entry.label}`
                        .toLowerCase()
                        .includes(query.toLowerCase()),
                  ),
                ) && <p>No matching models.</p>}
            </div>
          </div>
          <div className="chat-thinking">
            <fieldset disabled={locked}>
              <legend>Thinking level</legend>
              {['default', ...(model?.thinking_levels ?? [])].map((level) => (
                <label key={level}>
                  <input
                    type="radio"
                    name={`${id}-thinking`}
                    value={level}
                    checked={(selected.thinking ?? 'default') === level}
                    onChange={() => void save({ ...selected, thinking: level })}
                  />
                  {thinkingLabel(level)}
                </label>
              ))}
            </fieldset>
            {!model?.thinking_levels.length && (
              <p>This model uses its default thinking level.</p>
            )}
            <p>{agent?.capability_note ?? 'Loading available models…'}</p>
            <button
              type="button"
              className="button button-quiet"
              disabled={locked || !task.chat_settings?.[stage]}
              onClick={() => void save({})}
            >
              Use task defaults
            </button>
          </div>
        </div>
        <div className="chat-execution-settings">
          <label className="chat-setting-control">
            Speed
            <select
              aria-label="Thinking speed"
              value={selected.speed ?? 'default'}
              disabled={locked || !model || model.speeds.length < 2}
              title="Fast uses the provider’s priority tier and may increase usage."
              onChange={(event) =>
                void save({ ...selected, speed: event.target.value })
              }
            >
              {(model?.speeds ?? ['default']).map((speed) => (
                <option key={speed} value={speed}>
                  {speed === 'fast'
                    ? '⚡ Fast'
                    : speed === 'standard'
                      ? 'Standard'
                      : 'Default'}
                </option>
              ))}
            </select>
          </label>
          <label className="chat-setting-control">
            Sandbox
            <select
              aria-label="Sandbox"
              value={sandbox}
              disabled={locked}
              title="Stage policy limits access. Claude and Pi use tool restrictions; approvals remain non-interactive."
              onChange={(event) =>
                void save({
                  ...selected,
                  sandbox: event.target.value as Settings['sandbox'],
                })
              }
            >
              <option value="default">
                Stage default · {canWrite ? 'Workspace write' : 'Read only'}
              </option>
              <option value="read-only">Read only</option>
              <option value="workspace-write" disabled={!canWrite}>
                Workspace write{!canWrite && ' · Unavailable in this stage'}
              </option>
            </select>
          </label>
        </div>
      </div>
      <span role="status" className="sr-only">
        {status}
      </span>
      {error && (
        <p role="alert" className="feedback feedback-error chat-settings-error">
          {error}
        </p>
      )}
    </>
  )
}
