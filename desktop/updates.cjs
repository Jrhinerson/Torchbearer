function createUpdates({ updater, publish, reserveRestart, install }) {
  let state = { phase: 'idle' }
  let retry = 'check'
  let waiting
  const set = (next) => {
    state = { ...state, ...next }
    publish(state)
  }

  updater.autoDownload = false
  updater.autoInstallOnAppQuit = false
  updater.allowPrerelease = false
  updater.on('error', () => {}) // The promise for the initiating action handles errors.
  updater.on('update-available', ({ version }) =>
    set({ phase: 'available', version }),
  )
  updater.on('update-not-available', () =>
    set({ phase: 'current', version: undefined }),
  )
  updater.on('download-progress', ({ percent }) => {
    if (state.phase === 'downloading')
      set({ progress: Math.floor(Math.max(0, Math.min(100, percent))) })
  })
  updater.on('update-downloaded', ({ version }) =>
    set({ phase: 'ready', version }),
  )

  async function check(automatic = false) {
    if (!['idle', 'current', 'error'].includes(state.phase)) return
    set({ phase: 'checking', message: undefined })
    try {
      await updater.checkForUpdates()
      if (state.phase === 'checking') set({ phase: 'current' })
    } catch (error) {
      console.error('Update check failed', error)
      retry = 'check'
      set({
        phase: automatic ? 'idle' : 'error',
        message: 'Could not check for updates.',
      })
    }
  }

  async function download() {
    if (
      state.phase !== 'available' &&
      !(state.phase === 'error' && retry === 'download')
    )
      return
    set({ phase: 'downloading', progress: 0, message: undefined })
    try {
      await updater.downloadUpdate()
      if (state.phase === 'downloading') set({ phase: 'ready' })
    } catch (error) {
      console.error('Update download failed', error)
      retry = 'download'
      set({ phase: 'error', message: 'Could not download the update.' })
    }
  }

  async function restart() {
    if (!['ready', 'waiting'].includes(state.phase)) return
    set({ phase: 'reserving', message: undefined })
    try {
      if (!(await reserveRestart())) {
        set({ phase: 'waiting' })
        waiting = setTimeout(restart, 2000)
        return
      }
      set({ phase: 'installing' })
      await install(() => updater.quitAndInstall(false, true))
    } catch (error) {
      console.error('Update restart failed', error)
      set({
        phase: 'ready',
        message: 'Could not restart to install the update.',
      })
    }
  }

  return {
    snapshot: () => state,
    check,
    action(action) {
      if (action === 'check') return check()
      if (action === 'download') return download()
      if (action === 'install' && state.phase === 'ready') return restart()
      if (action === 'retry' && state.phase === 'error')
        return retry === 'check' ? check() : download()
      if (action === 'cancel' && state.phase === 'waiting') {
        clearTimeout(waiting)
        set({ phase: 'ready' })
      }
    },
    dispose() {
      clearTimeout(waiting)
    },
  }
}

module.exports = { createUpdates }
