const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  session,
  shell,
} = require('electron')
const { spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { createInterface } = require('node:readline')
const { createUpdates } = require('./updates.cjs')

const windows = process.platform === 'win32'
const dataDir = path.resolve(
  process.env.TORCHBEARER_DATA_DIR ||
    (windows && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Torchbearer')
      : path.join(app.getPath('appData'), 'Torchbearer')),
)
const logPath = path.join(dataDir, 'desktop.log')
let service
let mainWindow
let quitting = false
let stopped = false

function stopService() {
  if (!service || stopped) return Promise.resolve()
  return new Promise((resolve) => {
    const deadline = setTimeout(() => service.kill(), 12_000)
    service.once('close', () => {
      clearTimeout(deadline)
      resolve()
    })
    service.stdin.end()
  })
}

function enableUpdates(origin, token) {
  const { autoUpdater } = require('electron-updater')
  const sender = (event) =>
    event.sender === mainWindow?.webContents &&
    event.senderFrame === event.sender.mainFrame
  const updates = createUpdates({
    updater: autoUpdater,
    publish: (state) =>
      mainWindow?.webContents.send('torchbearer:update-state', state),
    async reserveRestart() {
      const response = await fetch(`${origin}/desktop/reserve-update/`, {
        method: 'POST',
        headers: { 'X-Torchbearer-Update': token },
        signal: AbortSignal.timeout(5000),
      })
      if (response.status === 409) return false
      if (response.status === 204) return true
      throw new Error(`Could not reserve restart (${response.status})`)
    },
    async install(quitAndInstall) {
      if (quitting) return
      quitting = true
      await stopService()
      const recover = (error) => {
        dialog.showErrorBox('Torchbearer update failed', error.message)
        app.relaunch()
        app.quit()
      }
      autoUpdater.once('error', recover)
      try {
        quitAndInstall()
      } catch (error) {
        recover(error)
      }
    },
  })
  ipcMain.handle('torchbearer:update-state', (event) =>
    sender(event) ? updates.snapshot() : null,
  )
  ipcMain.handle('torchbearer:update-action', (event, action) => {
    if (sender(event) && !quitting) void updates.action(action)
  })
  if (process.env.TORCHBEARER_DISABLE_UPDATE_CHECKS === '1') return
  const first = setTimeout(() => void updates.check(true), 15_000)
  const recurring = setInterval(
    () => void updates.check(true),
    4 * 60 * 60 * 1000,
  )
  app.once('before-quit', () => {
    clearTimeout(first)
    clearInterval(recurring)
    updates.dispose()
  })
}

function startService(token) {
  const root = app.isPackaged
    ? path.join(process.resourcesPath, 'runtime')
    : path.resolve(__dirname, '..')
  const python = path.join(
    root,
    app.isPackaged
      ? windows
        ? 'python/python.exe'
        : 'python/bin/python3'
      : windows
        ? '.venv/Scripts/python.exe'
        : '.venv/bin/python',
  )
  const frontend = path.join(root, 'frontend', app.isPackaged ? '' : 'dist')
  const portFile = path.join(dataDir, 'desktop-port')
  const port = fs.existsSync(portFile)
    ? Number(fs.readFileSync(portFile, 'utf8'))
    : 0
  const preferredPort =
    Number.isInteger(port) && port > 0 && port < 65536 ? port : 0
  const env = {
    ...process.env,
    TORCHBEARER_DATA_DIR: dataDir,
    PYTHONUTF8: '1',
    PYTHONNOUSERSITE: '1',
  }
  if (app.isPackaged) {
    delete env.PYTHONHOME
    delete env.PYTHONPATH
    env.PLAYWRIGHT_BROWSERS_PATH = path.join(root, 'browsers')
  }
  if (process.platform === 'darwin') {
    // Finder-launched apps do not usually inherit the terminal's Homebrew path.
    env.PATH = [
      env.PATH,
      '/opt/homebrew/bin',
      '/usr/local/bin',
      path.join(app.getPath('home'), '.local/bin'),
    ]
      .filter(Boolean)
      .join(path.delimiter)
  }
  fs.mkdirSync(dataDir, { recursive: true })
  const log = fs.openSync(logPath, 'w')
  try {
    service = spawn(
      python,
      [
        path.join(root, 'backend/desktop.py'),
        frontend,
        '--port',
        String(preferredPort),
      ],
      {
        cwd: dataDir,
        env,
        stdio: ['pipe', 'pipe', log],
        windowsHide: true,
      },
    )
  } finally {
    fs.closeSync(log)
  }

  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('The local service took too long to start.')),
      60_000,
    )
    const lines = createInterface({ input: service.stdout })
    lines.once('line', (line) => {
      try {
        const { port: listeningPort } = JSON.parse(line)
        if (
          !Number.isInteger(listeningPort) ||
          listeningPort < 1 ||
          listeningPort > 65535
        ) {
          throw new Error('The local service returned an invalid port.')
        }
        fs.writeFileSync(portFile, String(listeningPort))
        clearTimeout(timer)
        resolve(`http://127.0.0.1:${listeningPort}`)
      } catch (error) {
        reject(error)
      }
    })
    service.once('error', reject)
    service.once('close', (code) => {
      clearTimeout(timer)
      stopped = true
      const error = new Error(
        `The local service exited (${code ?? 'terminated'}).`,
      )
      reject(error)
      if (!quitting && mainWindow) showError(error)
    })
    service.stdin.on('error', reject)
    service.stdin.write(`${token}\n`)
  })
}

function showError(error) {
  if (quitting) return
  dialog.showErrorBox(
    'Torchbearer could not run',
    `${error.message}\n\nService log: ${logPath}`,
  )
  app.quit()
}

async function openWindow() {
  const token = randomBytes(32).toString('hex')
  const origin = await startService(token)
  if (quitting) return
  const desktopSession = session.defaultSession
  desktopSession.webRequest.onBeforeSendHeaders(
    { urls: [`${origin}/*`] },
    (details, done) => {
      done({
        requestHeaders: {
          ...details.requestHeaders,
          'X-Torchbearer-Desktop': token,
        },
      })
    },
  )

  const clipboardPermission = (permission) =>
    permission === 'clipboard-sanitized-write'
  desktopSession.setPermissionCheckHandler(
    (_contents, permission, requestingOrigin) =>
      requestingOrigin === origin && clipboardPermission(permission),
  )
  desktopSession.setPermissionRequestHandler(
    (_contents, permission, done, details) =>
      done(
        URL.canParse(details.requestingUrl) &&
          new URL(details.requestingUrl).origin === origin &&
          clipboardPermission(permission),
      ),
  )

  app.on('web-contents-created', (_event, contents) => {
    const guardNavigation = (event) => {
      if (new URL(event.url).origin === origin) return
      event.preventDefault()
    }
    contents.on('will-navigate', guardNavigation)
    contents.on('will-redirect', guardNavigation)
    contents.setWindowOpenHandler(({ url }) => {
      // The task Browser moves its existing React surface into a blank child window.
      if (url === 'about:blank' && contents === mainWindow?.webContents) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: { parent: mainWindow },
        }
      }
      if (
        URL.canParse(url) &&
        ['http:', 'https:'].includes(new URL(url).protocol)
      ) {
        void shell.openExternal(url).catch(console.error)
      }
      return { action: 'deny' }
    })
  })

  mainWindow = new BrowserWindow({
    title: 'Torchbearer',
    width: 1440,
    height: 950,
    show: false,
    ...(windows && {
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: '#00000000',
        symbolColor: '#f5f6f8',
        height: 64,
      },
    }),
    webPreferences: {
      preload: path.join(__dirname, 'window-chrome.cjs'),
      additionalArguments: [
        ...(windows ? ['--torchbearer-overlay'] : []),
        ...(app.isPackaged ? ['--torchbearer-updates'] : []),
      ],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  if (windows) {
    mainWindow.removeMenu()
    ipcMain.on('torchbearer:window-theme', (event, light) => {
      if (
        event.sender !== mainWindow?.webContents ||
        typeof light !== 'boolean'
      )
        return
      mainWindow.setTitleBarOverlay({
        symbolColor: light ? '#222832' : '#f5f6f8',
      })
    })
  }
  mainWindow.on('closed', () => {
    mainWindow = undefined
  })
  mainWindow.once('ready-to-show', () => mainWindow?.show())
  if (app.isPackaged) enableUpdates(origin, token)
  await mainWindow.loadURL(origin)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore()
    mainWindow?.focus()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', (event) => {
    quitting = true
    if (!service || stopped) return
    event.preventDefault()
    if (!service.stdin.writableEnded) void stopService().then(() => app.quit())
  })
  app.whenReady().then(openWindow).catch(showError)
}
