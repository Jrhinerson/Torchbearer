import { useId, useRef, useState } from 'react'
import { searchWorkflowSkills } from './skills'
import type { useSkillsCatalogue } from './useSkillsCatalogue'

export type SkillsCatalogue = ReturnType<typeof useSkillsCatalogue>

function WorkflowSkillPicker({
  catalogue: { skills, error, retry },
  skillIds,
  onAdd,
  disabled,
}: {
  catalogue: SkillsCatalogue
  skillIds: string[]
  onAdd: (id: string) => void
  disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const pickerId = useId()
  const searchId = useId()
  const searchInput = useRef<HTMLInputElement>(null)
  const available =
    skills?.filter((skill) => !skillIds.includes(skill.id)) ?? []
  const visible = searchWorkflowSkills(available, query)

  return (
    <div className="workflow-skill-picker">
      <button
        type="button"
        className="button button-secondary"
        aria-expanded={open}
        aria-controls={pickerId}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        {open ? 'Close skill picker' : 'Add skill'}
      </button>
      <div id={pickerId} hidden={!open}>
        {error ? (
          <div className="feedback feedback-error" role="alert">
            <p>{error}</p>
            <button
              type="button"
              className="button button-secondary"
              onClick={retry}
            >
              Try again
            </button>
          </div>
        ) : !skills ? (
          <p role="status">Loading skills…</p>
        ) : (
          <>
            <label className="field-label" htmlFor={searchId}>
              Search available skills
            </label>
            <input
              ref={searchInput}
              id={searchId}
              type="search"
              className="field"
              value={query}
              disabled={disabled}
              onChange={(event) => setQuery(event.target.value)}
            />
            {visible.length ? (
              <ul
                className="workflow-skill-options"
                aria-label="Available skills"
              >
                {visible.map((skill) => (
                  <li key={skill.id}>
                    <div>
                      <h4>{skill.name}</h4>
                      <p className="workflow-muted">{skill.description}</p>
                    </div>
                    <button
                      type="button"
                      className="button button-secondary"
                      aria-label={`Add ${skill.name}`}
                      disabled={disabled}
                      onClick={() => {
                        onAdd(skill.id)
                        searchInput.current?.focus()
                      }}
                    >
                      Add
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="workflow-muted" role="status">
                {available.length
                  ? 'No available skills match your search.'
                  : 'There are no more skills to add.'}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export function WorkflowSkills({
  skillIds,
  catalogue,
  onChange,
  disabled,
  scope = 'workflow',
}: {
  skillIds: string[]
  catalogue: SkillsCatalogue
  onChange?: (ids: string[]) => void
  disabled: boolean
  scope?: 'workflow' | 'step'
}) {
  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const names = new Map(
    catalogue.skills?.map((skill) => [skill.id, skill.name]),
  )
  const Heading = scope === 'step' ? 'h3' : 'h2'

  return (
    <section
      className={
        scope === 'step' ? 'workflow-step-skills' : 'surface workflow-skills'
      }
      aria-labelledby={headingId}
    >
      <Heading id={headingId} ref={heading} tabIndex={-1}>
        {scope === 'step' ? 'Step skills' : 'Skills'}
      </Heading>
      {skillIds.length ? (
        <ul className="workflow-attached-skills" aria-label="Attached skills">
          {skillIds.map((id) => {
            const name = names.get(id) ?? id
            return (
              <li key={id}>
                <span>{name}</span>
                {onChange && (
                  <button
                    type="button"
                    className="button button-quiet"
                    aria-label={`Remove ${name}`}
                    disabled={disabled}
                    onClick={() => {
                      onChange(skillIds.filter((item) => item !== id))
                      heading.current?.focus()
                    }}
                  >
                    Remove
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="workflow-muted">No skills attached.</p>
      )}
      {onChange && (
        <WorkflowSkillPicker
          catalogue={catalogue}
          skillIds={skillIds}
          onAdd={(id) => onChange([...skillIds, id])}
          disabled={disabled}
        />
      )}
    </section>
  )
}
