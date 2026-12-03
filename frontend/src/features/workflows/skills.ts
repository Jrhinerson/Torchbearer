import type { WorkflowSkill } from './api'

export function searchWorkflowSkills(skills: WorkflowSkill[], query: string) {
  const search = query.trim().toLocaleLowerCase()
  return skills.filter((skill) =>
    [skill.name, skill.id, skill.description].some((text) =>
      text.toLocaleLowerCase().includes(search),
    ),
  )
}
