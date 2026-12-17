import { createHash } from 'crypto'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  spawn: vi.fn(),
  unref: vi.fn(),
  openPath: vi.fn(),
  quit: vi.fn(),
  checkAdminPrivileges: vi.fn(),
  getAppConfig: vi.fn(),
  getControledMihomoConfig: vi.fn(),
  existsSync: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  get: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getVersion: () => '2.0.0', quit: h.quit },
  shell: { openPath: h.openPath }
}))
vi.mock('child_process', () => ({ spawn: h.spawn, exec: vi.fn(), execSync: vi.fn() }))
vi.mock('fs', () => ({ existsSync: h.existsSync }))
vi.mock('fs/promises', () => ({ copyFile: vi.fn(), rm: vi.fn(async () => {}), writeFile: vi.fn() }))
vi.mock('os', () => ({ default: { release: () => '10.0.22631' } }))
vi.mock('i18next', () => ({ default: { t: (key: string) => key } }))
vi.mock('../window', () => ({ mainWindow: null }))
vi.mock('../utils/logger', () => ({
  appLogger: { info: h.info, warn: h.warn, error: h.error }
}))
vi.mock('../utils/dirs', () => ({
  dataDir: () => '/updates',
  exeDir: () => '/app',
  exePath: () => '/app/app.exe',
  isPortable: () => false,
  resourcesFilesDir: () => '/resources'
}))
vi.mock('../config', () => ({
  getAppConfig: h.getAppConfig,
  getControledMihomoConfig: h.getControledMihomoConfig
}))
vi.mock('../core/manager', () => ({ checkAdminPrivileges: h.checkAdminPrivileges }))
vi.mock('../utils/chromeRequest', () => ({ get: h.get }))

let autoUpdater: typeof import('./autoUpdater')
const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

function installerPath(version: string): string {
  return path.join('/updates', `clash-party-windows-${version}-${process.arch}-setup.exe`)
}

beforeEach(async () => {
  vi.resetModules()
  vi.resetAllMocks()
  setPlatform('win32')
  h.existsSync.mockReturnValue(true)
  h.getAppConfig.mockResolvedValue({})
  h.getControledMihomoConfig.mockResolvedValue({ 'mixed-port': 7890 })
  h.checkAdminPrivileges.mockResolvedValue(true)
  h.spawn.mockReturnValue({ unref: h.unref })
  h.unref.mockReturnValue(undefined)
  h.openPath.mockResolvedValue('')
  h.quit.mockReturnValue(undefined)
  h.info.mockResolvedValue(undefined)
  h.warn.mockResolvedValue(undefined)
  h.error.mockResolvedValue(undefined)
  autoUpdater = await import('./autoUpdater')
})

afterEach(() => {
  if (platformDescriptor) {
    Object.defineProperty(process, 'platform', platformDescriptor)
  }
})

describe('application update source', () => {
  const releases = 'https://github.com/AntarcticBruin/clash-party/releases'
  const manifest = `${releases}/latest/download/latest.yml`
  const version = '2.0.6'

  it('checks the fork through the selected GitHub proxy', async () => {
    h.getAppConfig.mockResolvedValue({ githubProxy: 'https://proxy.example' })
    h.get.mockResolvedValue({ status: 200, data: `version: ${version}\nchangelog: fixes` })

    await expect(autoUpdater.checkUpdate()).resolves.toEqual({ version, changelog: 'fixes' })
    expect(h.get.mock.calls.map(([url]) => url)).toEqual([`https://proxy.example/${manifest}`])
  })

  it('retries proxy 404s and treats a missing GitHub manifest as no update', async () => {
    h.get.mockResolvedValue({ status: 404, data: 'Not Found' })

    await expect(autoUpdater.checkUpdate()).resolves.toBeUndefined()
    const urls = h.get.mock.calls.map(([url]) => url as string)
    expect(urls.length).toBeGreaterThan(1)
    expect(urls.every((url) => url.endsWith(manifest))).toBe(true)
    expect(urls.at(-1)).toBe(manifest)
  })

  it('still reports failed requests to GitHub', async () => {
    h.getAppConfig.mockResolvedValue({ githubProxy: 'direct' })
    h.get.mockResolvedValue({ status: 503, data: 'Unavailable' })

    await expect(autoUpdater.checkUpdate()).rejects.toThrow('status 503')
  })

  it.each(['api', 'checksum'])(
    'downloads and verifies the fork installer via %s',
    async (source) => {
      h.existsSync.mockReturnValue(false)
      h.getAppConfig.mockResolvedValue({ githubProxy: 'direct' })
      const file = path.basename(installerPath(version))
      const url = `${releases}/download/v${version}/${file}`
      const api = `https://api.github.com/repos/AntarcticBruin/clash-party/releases/tags/v${version}`
      const data = Buffer.from('test installer')
      const hash = createHash('sha256').update(data).digest('hex')
      if (source === 'api') {
        h.get.mockResolvedValueOnce({
          status: 200,
          data: { assets: [{ name: file, digest: `sha256:${hash}` }] }
        })
      } else {
        h.get.mockRejectedValueOnce(new Error('rate limited'))
        h.get.mockResolvedValueOnce({ status: 200, data: hash })
      }
      h.get.mockResolvedValueOnce({ status: 200, data })

      await autoUpdater.downloadAndInstallUpdate(version)

      expect(h.get.mock.calls.map(([address]) => address)).toEqual(
        source === 'api' ? [api, url] : [api, `${url}.sha256`, url]
      )
      expect(h.spawn).toHaveBeenCalledTimes(1)
    }
  )
})

describe('downloadAndInstallUpdate on Windows', () => {
  it('spawns the installer detached as admin and quits the app', async () => {
    await autoUpdater.downloadAndInstallUpdate('1.2.3')

    expect(h.spawn).toHaveBeenCalledWith(
      installerPath('1.2.3'),
      ['/S', '--updated', '--force-run'],
      {
        detached: true,
        stdio: 'ignore'
      }
    )
    expect(h.unref).toHaveBeenCalledTimes(1)
    expect(h.quit).toHaveBeenCalledTimes(1)
    expect(h.openPath).not.toHaveBeenCalled()
  })

  it('throws when spawn fails and the shell.openPath fallback returns an error', async () => {
    h.spawn.mockImplementation(() => {
      throw new Error('spawn failed')
    })
    h.openPath.mockResolvedValue('Access is denied')

    await expect(autoUpdater.downloadAndInstallUpdate('1.2.3')).rejects.toThrow(
      'Failed to execute installer: spawn failed. Fallback also failed: Access is denied'
    )
    expect(h.openPath).toHaveBeenCalledWith(installerPath('1.2.3'))
    expect(h.quit).not.toHaveBeenCalled()
    expect(h.info).not.toHaveBeenCalledWith('Opened installer with shell.openPath as fallback')
  })
})
