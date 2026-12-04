const { ipcRenderer } = require('electron')

window.addEventListener('DOMContentLoaded', () => {
  const root = document.documentElement
  root.dataset.windowControls = 'overlay'
  const syncTheme = () => {
    ipcRenderer.send('torchbearer:window-theme', root.dataset.theme === 'light')
  }
  syncTheme()
  new MutationObserver(syncTheme).observe(root, {
    attributes: true,
    attributeFilter: ['data-theme'],
  })
})
