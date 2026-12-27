import type { PlayerPosition, PlayerUpdate } from '@/domain/notes-player'
import { onScopeDispose, ref, shallowRef, watch } from 'vue'
import { playerChannel, playerUpdate } from '@/domain/notes-player'

type Status = PlayerUpdate['status'] | 'off' | 'update' | 'stale'

/** Keep the position entirely in memory and only while this map is visible. */
export function useNotesPlayer(account: () => string | undefined, active: () => boolean) {
  const status = ref<Status>('off')
  const position = shallowRef<PlayerPosition>()
  const diagnostic = ref<string>()
  const version = ref<string>()
  const enabled = ref(false)
  let id: string | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  function stop() {
    clearTimeout(timeout)
    window.removeEventListener('message', receive)
    if (id)
      window.postMessage({ channel: playerChannel, action: 'stop', id }, location.origin)
    id = undefined
    position.value = undefined
    diagnostic.value = undefined
    version.value = undefined
    enabled.value = false
    status.value = 'off'
  }
  function receive(event: MessageEvent) {
    if (!id || event.source !== window || event.origin !== location.origin || event.data?.channel !== playerChannel || event.data.id !== id)
      return
    const result = playerUpdate.safeParse(event.data.update)
    if (!result.success)
      return
    clearTimeout(timeout)
    const update = result.data
    status.value = update.status
    diagnostic.value = 'diagnostic' in update ? update.diagnostic : undefined
    if ('position' in update)
      position.value = update.position
    if (update.status === 'live') {
      timeout = setTimeout(() => {
        status.value = 'stale'
      }, 15_000)
    }
    else if (update.status === 'connecting') {
      version.value = update.version
      timeout = setTimeout(() => {
        status.value = 'offline'
      }, 25_000)
    }
    else if (update.status === 'error') {
      stop()
      status.value = 'error'
    }
  }
  function start() {
    const accountId = account()
    if (!accountId || !active() || enabled.value || document.hidden)
      return
    enabled.value = true
    id = crypto.randomUUID()
    status.value = 'connecting'
    window.addEventListener('message', receive)
    timeout = setTimeout(() => {
      stop()
      status.value = 'update'
    }, 3500)
    window.postMessage({ channel: playerChannel, action: 'start', id, accountId }, location.origin)
  }
  function checkVisibility() {
    if (document.hidden)
      stop()
  }
  document.addEventListener('visibilitychange', checkVisibility)
  window.addEventListener('pagehide', stop)
  watch([account, active], stop, { flush: 'sync' })
  onScopeDispose(() => {
    document.removeEventListener('visibilitychange', checkVisibility)
    window.removeEventListener('pagehide', stop)
    stop()
  })
  return { position, diagnostic, version, enabled, status, start, stop }
}
