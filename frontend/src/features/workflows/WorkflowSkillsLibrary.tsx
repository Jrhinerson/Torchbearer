import { useState } from 'react'
import type { WorkflowSkill } from './api'

export function WorkflowSkillsLibrary({
  skills,
  error,
  retry,
}: {
  skills: WorkflowSkill[] | null
  error: string
  retry: () => void
}) {
  const [query, setQuery] = useState('')

  if (error) {
    return (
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
    )
  }

  if (!skills) return <p role="status">Loading skills…</p>

  const search = query.trim().toLocaleLowerCase()
  const visible = skills.filter((skill) =>
    [skill.name, skill.id, skill.description].some((text) =>
      text.toLocaleLowerCase().includes(search),
    ),
  )

  return (
    <div className="workflow-skills-library">
      <div className="workflows-toolbar">
        <div className="workflows-search">
          <label className="field-label" htmlFor="workflow-skill-search">
            Search skills
          </label>
          <input
            id="workflow-skill-search"
            className="field"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <p role="status">
          {visible.length} of {skills.length} skills
        </p>
      </div>
      {visible.length ? (
        <ul className="workflow-skills-list" aria-label="Available skills">
          {visible.map((skill) => (
            <li className="surface workflow-skill-card" key={skill.id}>
              <h2>{skill.name}</h2>
              <p>{skill.description}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="workflows-empty">
          {skills.length
            ? 'No skills match your search.'
            : 'No skills are available.'}
        </p>
      )}
    </div>
  )
}
