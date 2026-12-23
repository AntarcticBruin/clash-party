import { useControledMihomoConfig } from '@renderer/hooks/use-controled-mihomo-config'
import BorderSwitch from '@renderer/components/base/border-switch'
import { TbDeviceIpadHorizontalBolt } from 'react-icons/tb'
import { useLocation } from 'react-router-dom'
import {
  checkAutoRun,
  checkMihomoCorePermissions,
  enableAutoRun,
  requestTunPermissions,
  restartAsAdmin,
  showErrorDialog,
  showTunPermissionDialog,
  updateTrayIconImmediate
} from '@renderer/utils/ipc'
import React from 'react'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { useTranslation } from 'react-i18next'
import SiderItem from './sider-item'
import FixedSwitchRow from './fixed-switch-row'

interface Props {
  iconOnly?: boolean
  expanded?: boolean
}

const TunSwitcher: React.FC<Props> = (props) => {
  const { t } = useTranslation()
  const { iconOnly, expanded } = props
  const location = useLocation()
  const match = location.pathname.includes('/tun') || false
  const { appConfig } = useAppConfig()
  const sysProxyEnabled = appConfig?.sysProxy?.enable ?? false
  const { controledMihomoConfig, patchControledMihomoConfig } = useControledMihomoConfig()
  const { tun } = controledMihomoConfig || {}
  const { enable } = tun || {}
  const [pendingEnable, setPendingEnable] = React.useState<boolean | null>(null)
  const togglingRef = React.useRef(false)
  const effectiveEnable = pendingEnable ?? enable ?? false

  const onChange = async (nextEnable: boolean): Promise<void> => {
    if (togglingRef.current) return
    togglingRef.current = true
    setPendingEnable(nextEnable)
    updateTrayIconImmediate(sysProxyEnabled, nextEnable)

    try {
      if (nextEnable) {
        try {
          // 检查内核权限
          const hasPermissions = await checkMihomoCorePermissions()

          if (!hasPermissions) {
            if (window.electron.process.platform === 'win32') {
              const confirmed = await showTunPermissionDialog()
              if (confirmed) {
                try {
                  const notification = new Notification(t('tun.permissions.restarting'))
                  await restartAsAdmin()
                  notification.close()
                  return
                } catch (error) {
                  console.error('Failed to restart as admin:', error)
                  await showErrorDialog(t('tun.permissions.failed'), String(error))
                  updateTrayIconImmediate(sysProxyEnabled, false)
                  return
                }
              } else {
                updateTrayIconImmediate(sysProxyEnabled, false)
                return
              }
            } else {
              // macOS/Linux下尝试自动获取权限
              try {
                await requestTunPermissions()
              } catch (error) {
                const message = String(error)
                if (!message.includes('Authentication cancelled')) {
                  console.warn('Permission grant failed:', error)
                  await showErrorDialog(t('tun.permissions.failed'), message)
                }
                updateTrayIconImmediate(sysProxyEnabled, false)
                return
              }
            }
          }
        } catch (error) {
          console.warn('Permission check failed:', error)
        }

        await patchControledMihomoConfig({ tun: { enable: true }, dns: { enable: true } })
        void checkAutoRun()
          .then((autoRunEnabled) => (autoRunEnabled ? enableAutoRun() : undefined))
          .catch((error) => {
            console.warn('Auto-run sync failed:', error)
          })
      } else {
        await patchControledMihomoConfig({ tun: { enable: false } })
      }
      window.electron.ipcRenderer.send('updateFloatingWindow')
      window.electron.ipcRenderer.send('updateTrayMenu')
    } finally {
      togglingRef.current = false
      setPendingEnable(null)
    }
  }

  if (iconOnly) {
    return (
      <SiderItem
        title={t('sider.cards.tun')}
        route="/tun"
        icon={<TbDeviceIpadHorizontalBolt className="text-[20px]" />}
        expanded={expanded}
      >
        <BorderSwitch
          aria-label={t('sider.cards.tun')}
          isShowBorder={match && effectiveEnable}
          isSelected={effectiveEnable}
          onValueChange={onChange}
        />
      </SiderItem>
    )
  }

  return (
    <FixedSwitchRow
      title={t('sider.cards.tun')}
      route="/tun"
      icon={<TbDeviceIpadHorizontalBolt />}
      active={match}
      className="tun-card"
    >
      <BorderSwitch
        aria-label={t('sider.cards.tun')}
        isSelected={effectiveEnable}
        onValueChange={onChange}
      />
    </FixedSwitchRow>
  )
}

export default TunSwitcher
