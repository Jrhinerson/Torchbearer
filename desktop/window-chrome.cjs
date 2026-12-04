const { contextBridge, ipcRenderer } = require('electron')

if (process.argv.includes('--torchbearer-updates')) {
  contextBridge.exposeInMainWorld('torchbearerUpdates', {
    snapshot: () => ipcRenderer.invoke('torchbearer:update-state'),
    action: (action) => ipcRenderer.invoke('torchbearer:update-action', action),
    subscribe(callback) {
      const listener = (_event, state) => callback(state)
      ipcRenderer.on('torchbearer:update-state', listener)
      return () =>
        ipcRenderer.removeListener('torchbearer:update-state', listener)
    },
  })
}

window.addEventListener('DOMContentLoaded', () => {
  if (!process.argv.includes('--torchbearer-overlay')) return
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
