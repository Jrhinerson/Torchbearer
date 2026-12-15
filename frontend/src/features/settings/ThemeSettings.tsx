import { useEffect, useId, useState } from 'react'
import {
  getThemePreferences,
  palettes,
  setThemePreferences,
  type ThemePreferences,
} from '../../app/theme'
import './themeSettings.css'

const modes = ['dark', 'light'] as const
const paletteLabels: Record<(typeof palettes)[number], string> = {
  neutral: 'Neutral',
  grove: 'Grove Green',
  ocean: 'Ocean Blue',
  iris: 'Iris Purple',
}

export default function ThemeSettings() {
  const [preferences, setPreferences] = useState(getThemePreferences)
  useEffect(() => {
    const observer = new MutationObserver(() =>
      setPreferences(getThemePreferences()),
    )
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-palette'],
    })
    return () => observer.disconnect()
  }, [])
  const { mode } = preferences
  const id = useId()

  function select(next: ThemePreferences) {
    setThemePreferences(next)
    setPreferences(next)
  }

  return (
    <section className="theme-settings" aria-labelledby={`${id}-heading`}>
      <header className="settings-section-header">
        <h2 id={`${id}-heading`}>Themes</h2>
        <p>Choose a palette for each mode. This browser saves your choices.</p>
      </header>
      <div className="surface theme-settings-card">
        <fieldset className="theme-options">
          <legend>Mode</legend>
          <div className="theme-modes">
            {modes.map((option) => (
              <label className="theme-option theme-mode" key={option}>
                <input
                  className="sr-only"
                  type="radio"
                  name={`${id}-mode`}
                  checked={mode === option}
                  onChange={() => select({ ...preferences, mode: option })}
                />
                {option === 'dark' ? 'Dark' : 'Light'}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="theme-options">
          <legend>Palette</legend>
          <div className="theme-palettes">
            {palettes.map((palette) => (
              <label className="theme-option theme-palette" key={palette}>
                <input
                  className="sr-only"
                  type="radio"
                  name={`${id}-palette`}
                  checked={preferences[mode] === palette}
                  onChange={() => select({ ...preferences, [mode]: palette })}
                />
                <span
                  className="theme-preview"
                  data-theme={mode}
                  data-palette={palette}
                  aria-hidden="true"
                >
                  <span />
                  <i />
                </span>
                {paletteLabels[palette]}
              </label>
            ))}
          </div>
        </fieldset>
      </div>
    </section>
  )
}
