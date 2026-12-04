const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { test } = require('node:test')
const { createUpdates } = require('./updates.cjs')

test('offers a stable update, downloads when requested, and defers restart until idle', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const updater = new EventEmitter()
  const version = '0.2.1'
  updater.checkForUpdates = async () =>
    updater.emit('update-available', { version })
  updater.downloadUpdate = async () => {
    updater.emit('download-progress', { percent: 64.5 })
    updater.emit('update-downloaded', { version })
  }
  let busy = true
  const lifecycle = []
  updater.quitAndInstall = () => lifecycle.push('install')
  const updates = createUpdates({
    updater,
    publish: (state) =>
      lifecycle.push(
        state.phase === 'downloading' ? state.progress : state.phase,
      ),
    reserveRestart: async () => !busy,
    install: async (apply) => {
      lifecycle.push('service stopped')
      apply()
    },
  })
  assert.equal(updater.autoDownload, false)
  assert.equal(updater.autoInstallOnAppQuit, false)
  assert.equal(updater.allowPrerelease, false)
  await updates.check()
  assert.equal(updates.snapshot().phase, 'available')
  await updates.action('download')
  assert.equal(updates.snapshot().phase, 'ready')
  assert.ok(lifecycle.includes(64))
  await updates.action('install')
  assert.equal(updates.snapshot().phase, 'waiting')
  updates.action('cancel')
  assert.equal(updates.snapshot().phase, 'ready')
  await updates.action('install')
  busy = false
  t.mock.timers.tick(2000)
  await Promise.resolve()
  assert.deepEqual(lifecycle.slice(-3), [
    'installing',
    'service stopped',
    'install',
  ])
})
