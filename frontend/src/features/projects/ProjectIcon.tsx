import type { Project } from './api'

const icons: Record<Project['icon'], string> = {
  folder: '▱',
  code: '‹›',
  book: '▤',
  tool: '⚙',
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

export default function ProjectIcon({
  project,
}: {
  project: Pick<Project, 'icon' | 'color' | 'emblem'>
}) {
  if (project.emblem) {
    const { monogram, color } = project.emblem
    const singleGlyph = Array.from(graphemes.segment(monogram)).length === 1
    return (
      <span
        className="project-icon project-emblem"
        style={{ backgroundColor: color }}
        aria-hidden="true"
      >
        <svg viewBox="0 0 24 24">
          <text
            x="12"
            y="12"
            dy="0.35em"
            fill="currentColor"
            textAnchor="middle"
            textLength={singleGlyph ? 10 : 16}
            lengthAdjust="spacingAndGlyphs"
          >
            {monogram}
          </text>
        </svg>
      </span>
    )
  }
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
