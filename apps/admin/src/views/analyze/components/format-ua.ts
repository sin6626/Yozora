import type { UA } from '~/models/analyze'

const FROZEN_CHROMIUM_VERSION_RE = /^(\d+)\.0\.0\.0$/

export function formatBrowser(browser?: UA.Browser | null): string {
  const name = browser?.name?.trim()
  const rawVersion = browser?.version?.trim()
  const version = rawVersion?.replace(FROZEN_CHROMIUM_VERSION_RE, '$1')
  const parts = [name, version].filter(Boolean)
  return parts.length > 0 ? parts.join(' ') : 'N/A'
}

export function formatOs(os?: UA.Os | null): string {
  const name = os?.name?.trim()
  const version = os?.version?.trim()
  const parts = [name, version].filter(Boolean)
  return parts.length > 0 ? parts.join(' ') : 'N/A'
}
