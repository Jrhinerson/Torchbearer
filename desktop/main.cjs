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
      ...(windows && { preload: path.join(__dirname, 'window-chrome.cjs') }),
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
    if (service.stdin.writableEnded) return
    const deadline = setTimeout(() => service.kill(), 12_000)
    service.once('close', () => {
      clearTimeout(deadline)
      app.quit()
    })
    service.stdin.end()
  })
  app.whenReady().then(openWindow).catch(showError)
}
