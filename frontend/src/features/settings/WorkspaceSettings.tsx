import { usePreferences, updatePreferences } from '../../app/preferences'
const sections = [
  [
    'Workspace',
    [
      [
        'rememberSidebar',
        'Remember sidebar width',
        'Reopen with the last navigation layout.',
      ],
      [
        'rememberWorkflow',
        'Remember workflow visibility',
        'Keep the last desktop view across tasks.',
      ],
      [
        'collapseDone',
        'Collapse Done by default',
        'Keep completed tasks one click away.',
      ],
    ],
  ],
  [
    'Accessibility',
    [
      [
        'reduceMotion',
        'Reduce motion',
        'Skip transitions and animated progress effects.',
      ],
      ['contrast', 'Increase contrast', 'Strengthen text and borders.'],
      [
        'focusOutlines',
        'Always show focus outlines',
        'Highlight the active control for pointer and keyboard navigation.',
      ],
    ],
  ],
] as const
export function WorkspaceSettings() {
  const prefs = usePreferences()
  return (
    <div className="preference-grid">
      {sections.map(([title, options]) => (
        <section key={title} className="surface preference-card">
          <h2>{title}</h2>
          {options.map(([key, label, description]) => (
            <label key={key}>
              <span>
                {label}
                <small>{description}</small>
              </span>
              <input
                type="checkbox"
                role="switch"
                aria-label={label}
                checked={prefs[key]}
                onChange={(event) =>
                  updatePreferences({ [key]: event.target.checked })
                }
              />
            </label>
          ))}
        </section>
      ))}
    </div>
  )
}
const bindings = [
  [
    'General',
    [
      ['Quick switcher', 'Ctrl K'],
      ['New task', 'N'],
      ['Operations', 'G O'],
      ['Keyboard shortcuts', '?'],
    ],
  ],
  [
    'Task workspace',
    [
      ['Next waiting task', 'Alt ↓'],
      ['Previous waiting task', 'Alt ↑'],
      ['Toggle workflow', 'W'],
      ['Toggle focus mode', 'F'],
    ],
  ],
  [
    'Board',
    [
      ['Move between cards', '↑ ↓ ← →'],
      ['Open selected task', 'Enter'],
      ['Pick up or drop a backlog card', 'Space'],
      ['Cancel a move', 'Esc'],
    ],
  ],
  [
    'Navigation',
    [
      ['Next control', 'Tab'],
      ['Previous control', 'Shift Tab'],
      ['Toggle decision panel', 'D'],
      ['Exit focus or close a dialog', 'Esc'],
    ],
  ],
] as const
export function KeyboardSettings() {
  const prefs = usePreferences()
  return (
    <section>
      <h2>Keyboard shortcuts</h2>
      <label>
        <input
          type="checkbox"
          checked={prefs.shortcuts}
          onChange={(event) =>
            updatePreferences({ shortcuts: event.target.checked })
          }
        />{' '}
        Enable single-key shortcuts outside text fields
      </label>
      <div className="preference-grid">
        {bindings.map(([name, entries]) => (
          <section className="surface preference-card" key={name}>
            <h3>{name}</h3>
            {entries.map(([title, keys]) => (
              <div key={title} className="key-row">
                <span>{title}</span>
                {keys.split(' ').map((key) => (
                  <kbd key={key}>{key}</kbd>
                ))}
              </div>
            ))}
          </section>
        ))}
      </div>
    </section>
  )
}
