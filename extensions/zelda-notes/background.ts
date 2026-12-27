/// <reference types="chrome" />
import type { PlayerPosition, PlayerUpdate } from '../../src/domain/notes-player'
import type { NotesErrorCode, NotesReply, NotesRequest, NotesStatus } from '../../src/domain/zelda-notes-protocol'
import type { AccountSession, PendingLogin } from './auth'
import { playerChannel, playerCommand } from '../../src/domain/notes-player'
import { readZeldaNotesPage } from '../../src/domain/zelda-notes-page'
import { notesChannel, NotesConnectionError, notesErrors, notesRequestSchema } from '../../src/domain/zelda-notes-protocol'
import { accountCallback, createLogin, createNintendoClient, notesOrigin, readLoginCallback } from './auth'
import { allowedWebsite } from './origins'
import { MapStreamError, readGuideDeployment, streamPlayer } from './player-stream'

declare const __NXAPI_CLIENT_ID__: string
const clientId = __NXAPI_CLIENT_ID__
const sessionPrefix = 'zelda-notes:account-session:'
const sessionKey = (id: string) => `${sessionPrefix}${id}`
const pendingKey = 'zelda-notes:pending-login'
const errorKey = 'zelda-notes:auth-error'
let active: AbortController | undefined
let revision = 0
let acceptingCallback = false
let handlingRequest = false
let tracking: { accountId: string, stop: () => void } | undefined
let accountWrites = Promise.resolve()

function updateAccounts(work: () => Promise<void>) {
  const result = accountWrites.then(work)
  accountWrites = result.catch(() => {})
  return result
}

// Content scripts can communicate, but cannot read the credential store.
const ready = Promise.all([
  chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
  chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
])

function errorCode(error: unknown): NotesErrorCode {
  return error instanceof NotesConnectionError ? error.code : error instanceof Error && notesErrors.includes(error.message as NotesErrorCode) ? error.message as NotesErrorCode : 'network-error'
}
async function cookieHash(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}
async function clearNotesCookie() {
  const cookie = await chrome.cookies.get({ url: notesOrigin, name: 'a5_token' })
  if (cookie)
    await chrome.cookies.remove({ url: notesOrigin + cookie.path, name: cookie.name, storeId: cookie.storeId })
}
async function status(): Promise<NotesStatus> {
  await accountWrites
  const local = await chrome.storage.local.get(null)
  const accounts = Object.entries(local).flatMap(([key, value]) => {
    const session = value as Partial<AccountSession> | null
    if (!key.startsWith(sessionPrefix) || !session || typeof session.id !== 'string' || key !== sessionKey(session.id) || typeof session.nickname !== 'string' || typeof session.token !== 'string' || session.helperConsent !== true)
      return []
    return [{ id: session.id, nickname: session.nickname }]
  })
  const transient = await chrome.storage.session.get([pendingKey, errorKey])
  const pending = transient[pendingKey] as PendingLogin | undefined
  const authenticating = !!pending && pending.expires > Date.now()
  const error = transient[errorKey] as NotesErrorCode | undefined
  return { configured: !!clientId, authenticated: accounts.length > 0, accounts, authenticating, ...(error && notesErrors.includes(error) ? { error } : {}) }
}

async function handle(request: NotesRequest, position?: (fix?: PlayerPosition, deployment?: string) => void) {
  const current = revision
  await ready
  if (request.command === 'status')
    return status()
  if (request.command !== 'read-progress' || request.accountId !== tracking?.accountId)
    tracking?.stop()
  if (request.command === 'logout') {
    revision++
    active?.abort()
    await updateAccounts(() => chrome.storage.local.remove(sessionKey(request.accountId)))
    await chrome.storage.session.remove([pendingKey, errorKey])
    await clearNotesCookie()
    return status()
  }
  if (active || acceptingCallback || (await status()).authenticating)
    throw new NotesConnectionError('busy')
  if (request.command === 'login') {
    if (!clientId)
      throw new NotesConnectionError('client-not-configured')
    if (request.allowAuthenticationHelper !== true)
      throw new NotesConnectionError('consent-required')
    const login = await createLogin()
    if (current !== revision)
      throw new NotesConnectionError('login-cancelled')
    // Create the tab before navigation so the pending state exists before any callback.
    const tab = await chrome.tabs.create({ url: 'about:blank' })
    if (tab.id === undefined)
      throw new NotesConnectionError('auth-error')
    if (current !== revision) {
      await chrome.tabs.remove(tab.id).catch(() => {})
      throw new NotesConnectionError('login-cancelled')
    }
    await chrome.storage.session.remove(errorKey)
    await chrome.storage.session.set({ [pendingKey]: { state: login.state, verifier: login.verifier, tabId: tab.id, expires: Date.now() + 10 * 60_000 } satisfies PendingLogin })
    if (current !== revision) {
      await chrome.storage.session.remove(pendingKey)
      await chrome.tabs.remove(tab.id).catch(() => {})
      throw new NotesConnectionError('login-cancelled')
    }
    await chrome.tabs.update(tab.id, { url: login.url })
    return status()
  }
  const key = sessionKey(request.accountId)
  const saved = await chrome.storage.local.get(key)
  const session = saved[key] as AccountSession | undefined
  if (!session || session.id !== request.accountId)
    throw new NotesConnectionError('login-required')
  if (current !== revision)
    throw new NotesConnectionError('login-cancelled')
  const controller = new AbortController()
  active = controller
  const client = createNintendoClient(clientId, controller.signal)
  async function saveSession() {
    await updateAccounts(async () => {
      if (revision !== current)
        throw new NotesConnectionError('login-cancelled')
      await chrome.storage.local.set({ [key]: session })
    })
  }
  async function renew() {
    try {
      await client.openNotes(session!)
    }
    finally {
      // Keep valid tokens even when the Notes bootstrap fails, so a later
      // explicit sync does not repeat Nintendo and helper authorization.
      await saveSession()
    }
    const cookie = await chrome.cookies.get({ url: notesOrigin, name: 'a5_token' })
    if (!cookie)
      throw new NotesConnectionError('notes-unavailable')
    const hash = await cookieHash(cookie.value)
    if (revision !== current)
      throw new NotesConnectionError('login-cancelled')
    session!.notesCookieHash = hash
    await saveSession()
    if (revision !== current) {
      throw new NotesConnectionError('login-cancelled')
    }
  }
  try {
    const cookie = await chrome.cookies.get({ url: notesOrigin, name: 'a5_token' })
    // A cookie left by a different Nintendo account is not our authenticated session.
    if (!cookie || await cookieHash(cookie.value) !== session.notesCookieHash)
      await renew()
    const game = request.game ?? 'botw'
    const parseGuide = (html: string) => readZeldaNotesPage(html, game, position && (fix => position(fix, readGuideDeployment(html))))
    let snapshot
    try {
      snapshot = parseGuide(await client.readPage(game))
    }
    catch (error) {
      if (errorCode(error) !== 'notes-unavailable')
        throw error
      await renew()
      snapshot = parseGuide(await client.readPage(game))
    }
    if (game === 'totk' && !position) {
      const count = await client.readShrineClears()
      if (count !== undefined)
        snapshot.shrineClears = count
    }
    if (revision !== current)
      throw new NotesConnectionError('login-cancelled')
    const latestCookie = await chrome.cookies.get({ url: notesOrigin, name: 'a5_token' })
    if (!latestCookie || await cookieHash(latestCookie.value) !== session.notesCookieHash)
      throw new NotesConnectionError('notes-unavailable')
    return snapshot
  }
  finally {
    if (active === controller)
      active = undefined
  }
}

/**
 * A visible tab owns one read-only tracking session. The account and
 * cookie binding are checked before forwarding any positions to that tab.
 */
chrome.runtime.onConnect.addListener((port) => {
  const sender = port.sender
  if (port.name !== playerChannel || sender?.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.tab?.url || !allowedWebsite(sender.tab.url)) {
    port.disconnect()
    return
  }
  const owner = new AbortController()
  const { signal } = owner
  let started = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let lease = setTimeout(stop, 45_000)
  function stop() {
    if (signal.aborted)
      return
    owner.abort()
    clearTimeout(lease)
    clearTimeout(timer)
    if (tracking?.stop === stop)
      tracking = undefined
    port.disconnect()
  }
  function send(update: PlayerUpdate) {
    if (!signal.aborted)
      port.postMessage(update)
  }
  port.onDisconnect.addListener(stop)
  port.onMessage.addListener((value) => {
    if (started && value === 'visible') {
      clearTimeout(lease)
      lease = setTimeout(stop, 45_000)
      return
    }
    const command = playerCommand.safeParse(value)
    if (started || !command.success || command.data.action !== 'start' || handlingRequest || tracking)
      return stop()
    started = true
    const { accountId, id } = command.data
    tracking = { accountId, stop }
    send({ status: 'connecting', version: chrome.runtime.getManifest().version })
    void run(accountId, id).catch(stop)
  })

  async function run(accountId: string, id: string) {
    const current = revision
    const key = sessionKey(accountId)
    let diagnostic: string | undefined
    let deployment: string | undefined
    async function bound() {
      const saved = await chrome.storage.local.get(key)
      const session = saved[key] as AccountSession | undefined
      const cookie = await chrome.cookies.get({ url: notesOrigin, name: 'a5_token' })
      return !!cookie && session?.id === accountId && session.notesCookieHash === await cookieHash(cookie.value) && current === revision
    }
    async function snapshot() {
      let point: PlayerPosition | undefined
      if (handlingRequest || signal.aborted)
        return false
      handlingRequest = true
      try {
        await handle({ channel: notesChannel, direction: 'request', command: 'read-progress', accountId, game: 'totk', id }, (fix, build) => {
          point = fix
          deployment = build
        })
      }
      finally {
        handlingRequest = false
      }
      if (point)
        send({ status: 'snapshot', position: point, diagnostic })
      return point
    }
    const initial = await snapshot()
    if (signal.aborted)
      return
    let last = initial || undefined
    try {
      await streamPlayer({
        signal,
        deployment,
        bound,
        report(position) {
          last = position
          send({ status: 'live', position })
        },
      })
    }
    catch (error) {
      diagnostic = error instanceof MapStreamError ? error.diagnostic : 'EVENT-DATA'
    }
    if (signal.aborted || !await bound())
      return stop()
    diagnostic ??= 'EVENT-CLOSED'
    if (last)
      send({ status: 'snapshot', position: last, diagnostic })
    else
      send({ status: 'unavailable', diagnostic })
    // Never label guide reads as live, and never merge progress on a timer.
    const poll = async () => {
      if (signal.aborted || !await bound())
        return stop()
      if (!handlingRequest && !await snapshot())
        send({ status: 'offline', diagnostic })
      if (!signal.aborted)
        timer = setTimeout(() => void poll().catch(stop), 30_000)
    }
    timer = setTimeout(() => void poll().catch(stop), 30_000)
  }
})

async function callback(details: { url: string, tabId: number, frameId: number }) {
  if (details.frameId !== 0 || !details.url.startsWith(accountCallback) || acceptingCallback)
    return
  acceptingCallback = true
  const current = revision
  const controller = new AbortController()
  try {
    await ready
    const data = await chrome.storage.session.get(pendingKey)
    const pending = data[pendingKey] as PendingLogin | undefined
    if (!pending || pending.tabId !== details.tabId)
      return
    active = controller
    const code = readLoginCallback(details.url, details.tabId, pending)
    // Consume this attempt once, before exchanging any credentials.
    await chrome.storage.session.remove(pendingKey)
    const session = await createNintendoClient(clientId, controller.signal).exchangeCode(code, pending.verifier)
    if (current !== revision)
      return
    await clearNotesCookie()
    if (current !== revision)
      return
    const key = sessionKey(session.id)
    await updateAccounts(async () => {
      if (current === revision)
        await chrome.storage.local.set({ [key]: session })
    })
    if (current !== revision)
      return
    await chrome.storage.session.remove(errorKey)
    await chrome.tabs.remove(pending.tabId).catch(() => {})
  }
  catch (error) {
    if (current === revision) {
      await chrome.storage.session.remove(pendingKey)
      await chrome.storage.session.set({ [errorKey]: errorCode(error) })
    }
  }
  finally {
    acceptingCallback = false
    if (active === controller)
      active = undefined
  }
}

// Declarative content scripts only run on navigation. The settings tab that
// offered the download is usually already open when Chrome loads the extension.
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason !== 'install' && reason !== 'update')
    return
  const matches = chrome.runtime.getManifest().content_scripts?.[0]?.matches
  if (!matches?.length)
    return
  const tabs = await chrome.tabs.query({ url: matches })
  // A tab can close or lose site access between query and injection.
  await Promise.allSettled(tabs.map(async ({ id, url }) => {
    if (id !== undefined && url && allowedWebsite(url))
      await chrome.scripting.executeScript({ target: { tabId: id }, files: ['content.js'] })
  }))
})

chrome.webNavigation.onBeforeNavigate.addListener(details => void callback(details))
chrome.webNavigation.onErrorOccurred.addListener(details => void callback(details))
chrome.tabs.onRemoved.addListener((tabId) => {
  void chrome.storage.session.get(pendingKey).then(async (data) => {
    if ((data[pendingKey] as PendingLogin | undefined)?.tabId !== tabId)
      return
    await chrome.storage.session.remove(pendingKey)
    await chrome.storage.session.set({ [errorKey]: 'login-cancelled' })
  })
})

chrome.runtime.onMessage.addListener((input, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.tab?.url || !allowedWebsite(sender.tab.url))
    return false
  const parsed = notesRequestSchema.safeParse(input)
  if (!parsed.success)
    return false
  const request = parsed.data
  const respond = (result: { ok: true, data: unknown } | { ok: false, error: NotesErrorCode }) => {
    const reply: NotesReply = { channel: notesChannel, direction: 'response', id: request.id, ...result }
    sendResponse(reply)
  }
  const exclusive = request.command !== 'status' && request.command !== 'logout'
  if (exclusive && handlingRequest) {
    respond({ ok: false, error: 'busy' })
    return false
  }
  if (exclusive)
    handlingRequest = true
  void handle(request).then(data => respond({ ok: true, data }), error => respond({ ok: false, error: errorCode(error) })).finally(() => {
    if (exclusive)
      handlingRequest = false
  })
  return true
})
