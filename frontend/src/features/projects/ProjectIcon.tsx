import type { Project } from './api'

const icons: Record<Project['icon'], string> = {
  folder: '▱',
  code: '‹›',
  book: '▤',
  tool: '⚙',
}

export default function ProjectIcon({
  project,
}: {
  project: Pick<Project, 'icon' | 'color'>
}) {
  return (
    <span
      className="project-icon"
      data-color={project.color}
      aria-hidden="true"
    >
      {icons[project.icon] ?? icons.folder}
    </span>
  )
}
