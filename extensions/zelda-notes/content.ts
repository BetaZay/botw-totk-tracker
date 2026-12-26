import type { NotesReply } from '../../src/domain/zelda-notes-protocol'
import { playerChannel, playerCommand, playerUpdate } from '../../src/domain/notes-player'
import { notesChannel, notesRequestSchema } from '../../src/domain/zelda-notes-protocol'
import { allowedWebsite } from './origins'

// A navigation can trigger both document_start and the install-time injection.
const scope = globalThis as typeof globalThis & { zeldaNotesBridgeInstalled?: boolean }
if (window === window.top && allowedWebsite(location.href) && !scope.zeldaNotesBridgeInstalled) {
  scope.zeldaNotesBridgeInstalled = true
  let tracking: { id: string, port: chrome.runtime.Port, timer: number } | undefined
  function stop() {
    const previous = tracking
    tracking = undefined
    if (previous) {
      clearInterval(previous.timer)
      previous.port.disconnect()
    }
  }
  window.addEventListener('pagehide', stop)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden)
      stop()
  })
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== location.origin || event.data?.channel !== playerChannel || !chrome.runtime?.id)
      return
    const command = playerCommand.safeParse(event.data)
    if (!command.success)
      return
    const { id, action } = command.data
    if (action === 'stop') {
      if (tracking?.id === id)
        stop()
      return
    }
    if (document.hidden || !navigator.userActivation.isActive)
      return
    stop()
    const port = chrome.runtime.connect({ name: playerChannel })
    function reply(value: unknown) {
      const result = playerUpdate.safeParse(value)
      if (result.success && tracking?.port === port)
        window.postMessage({ channel: playerChannel, id, update: result.data }, location.origin)
    }
    port.onMessage.addListener(reply)
    port.onDisconnect.addListener(() => {
      if (tracking?.port === port) {
        reply({ status: 'error' })
        stop()
      }
    })
    const timer = window.setInterval(() => {
      if (document.hidden || !chrome.runtime?.id)
        stop()
      else port.postMessage('visible')
    }, 20_000)
    tracking = { port, timer, id }
    port.postMessage(command.data)
  })
  window.addEventListener('message', async (event) => {
    if (event.source !== window || event.origin !== location.origin || !chrome.runtime?.id)
      return
    const result = notesRequestSchema.safeParse(event.data)
    if (!result.success)
      return
    const request = result.data
    let reply: NotesReply
    try {
      reply = await chrome.runtime.sendMessage(request)
    }
    catch {
      if (!chrome.runtime?.id)
        return
      reply = { channel: notesChannel, direction: 'response', id: request.id, ok: false, error: 'extension-unavailable' }
    }
    window.postMessage(reply, location.origin)
  })
}
