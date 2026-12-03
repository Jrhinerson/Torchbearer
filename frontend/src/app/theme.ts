export const palettes = ['neutral', 'grove', 'ocean', 'iris'] as const

type Palette = (typeof palettes)[number]
type Mode = 'dark' | 'light'

export type ThemePreferences = Record<Mode, Palette> & { mode: Mode }

const themeAttributes = {
  attributes: true,
  attributeFilter: ['data-theme', 'data-palette'],
}

function readPalette(value: string | undefined): Palette {
  return palettes.find((palette) => palette === value) ?? 'neutral'
}

export function getThemePreferences(): ThemePreferences {
  const root = document.documentElement
  return {
    mode: root.dataset.theme === 'light' ? 'light' : 'dark',
    dark: readPalette(root.dataset.darkPalette),
    light: readPalette(root.dataset.lightPalette),
  }
}

function applyTheme({ mode, dark, light }: ThemePreferences) {
  const { dataset } = document.documentElement
  dataset.theme = mode
  dataset.darkPalette = dark
  dataset.lightPalette = light
  dataset.palette = mode === 'dark' ? dark : light
}

export function setThemePreferences(preferences: ThemePreferences) {
  applyTheme(preferences)
  try {
    localStorage.setItem('torchbearer:theme', JSON.stringify(preferences))
  } catch {
    // The selection still applies for the current page.
  }
}

export function initializeTheme() {
  applyTheme(getThemePreferences())
  const root = document.documentElement
  const themeColor = document.querySelector<HTMLMetaElement>(
    'meta[name="theme-color"]',
  )
  if (!themeColor) return

  const syncThemeColor = () => {
    themeColor.content = getComputedStyle(root)
      .getPropertyValue('--color-canvas')
      .trim()
  }

  syncThemeColor()
  new MutationObserver(syncThemeColor).observe(root, themeAttributes)
}

export function followTheme(doc: Document) {
  const root = document.documentElement
  const target = doc.documentElement

  function syncTheme() {
    target.dataset.theme = root.dataset.theme
    target.dataset.palette = root.dataset.palette
  }

  syncTheme()
  const observer = new MutationObserver(syncTheme)
  observer.observe(root, themeAttributes)
  return () => observer.disconnect()
}
