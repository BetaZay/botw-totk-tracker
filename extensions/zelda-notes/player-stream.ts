import type { PlayerPosition } from '../../src/domain/notes-player'
import { z } from 'zod'
import { decodePosition } from '../../src/domain/notes-player'
import { notesOrigin, readBytes } from './auth'

// Public client metadata from Bentheminernz/zelda-notes-types (ISC), commit
// 079e33f690a09449e0d3d8b9c8eae2efc7d8ce2c, src/deployments/deployments.ts.
// Only the three map lifecycle operations are available to the worker.
const actions = {
  start: '70133dd2eb7d5126fda8aa9c8ff56d5a0376deadba',
  ack: '400d043452ef637b91e45e5861062b9677aa6fbf22',
  end: '70610b1c9c921932c897ffa511487e10eb0b1f06a2',
}
const versionPattern = /^[0-9a-f]{40}$/

/**
 * Keep this stream on the build advertised by the current guide. The
 * browser worker has no DOM. Read just the public Next.js script tags,
 * without loading them, executing scripts, or retaining their URLs.
 */
export function readGuideDeployment(html: string): string | undefined {
  let result: string | undefined
  for (const tag of html.matchAll(/<!--[\s\S]*?-->|<script\b([^>]{0,4096})>[\s\S]*?<\/script\s*>/gi)) {
    const src = tag[1]?.match(/\ssrc\s*=\s*["']([^"']+)["']/i)?.[1]
    if (!src || !(src.startsWith('/_next/static/chunks/') || src.startsWith(`${notesOrigin}/_next/static/chunks/`)))
      continue
    const url = new URL(src.replaceAll('&amp;', '&'), notesOrigin)
    if (url.origin !== notesOrigin || !url.pathname.startsWith('/_next/static/chunks/') || !url.pathname.endsWith('.js'))
      continue
    const values = url.searchParams.getAll('dpl')
    if (!values.length)
      continue
    if (values.length !== 1 || !versionPattern.test(values[0]) || (result !== undefined && values[0] !== result))
      return
    result = values[0]
  }
  return result
}
const guide = 'complete-guide'
const game = '1'
const page = ['__PAGE__', {}, null, null]
const section = (path: string, children: unknown[]) => [path, { children }, null, null, true]
const router = encodeURIComponent(JSON.stringify(section('', section('totk', section(guide, page)))))
const identifier = z.string().min(1).max(256)
const readyEvent = z.object({
  messageType: z.literal('open'),
  gameId: z.union([z.literal(game), z.literal(1)]).optional(),
  porterSessionId: identifier.optional(),
})
const frame = z.object({
  gameId: z.union([z.literal(game), z.literal(1)]),
  messageType: z.enum(['map_sync_player_info', 'map_sync_start_ack', 'update_save_data_flags', 'concierge_voice_info', 'memory_play', 'concierge_complete', 'memory_stop']),
  porterSessionId: identifier,
  gameSessionId: identifier,
  messageRequestId: identifier.optional(),
  needsAck: z.boolean(),
  playerPos: z.unknown().optional(),
  playerLayer: z.unknown().optional(),
  playerFront: z.unknown().optional(),
})

/** Parse only SSE data fields. Limit buffered bytes even for an unterminated event. */
async function* readEvents(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done)
        return
      buffer += decoder.decode(chunk.value, { stream: true })
      if (buffer.length > 1024 * 1024)
        throw new Error('invalid-stream')
      const blocks = buffer.split(/\r?\n\r?\n/)
      buffer = blocks.pop()!
      for (const block of blocks) {
        const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
        if (data) {
          let message: unknown
          try {
            message = JSON.parse(data)
          }
          catch {
            continue
          }
          yield message
        }
      }
    }
  }
  finally { await reader.cancel().catch(() => {}) }
}

interface StreamOptions {
  signal: AbortSignal
  deployment?: string
  bound: () => Promise<boolean>
  report: (position: PlayerPosition) => void
}

export class MapStreamError extends Error {
  constructor(readonly diagnostic: string) {
    super('map-unavailable')
  }
}

// Only the error referenced by the action result counts. Page components
// can fail independently or contain arbitrary text. Never forward a message,
// digest, request identifier or any other part of the response.
function actionFailure(text: string) {
  const lines = text.split(/\r?\n/)
  const roots = lines.filter(line => line.startsWith('0:'))
  // Restrict this line parser to JSON, errors and metadata. Length-prefixed
  // text or binary fields could otherwise contain unrelated embedded rows.
  if (roots.length !== 1 || lines.some(line => !/^[\da-f]*:(?:E?\{|\[|I\[|N\d|H[LCD]\[)/.test(line)))
    return
  const root = JSON.parse(roots[0].slice(2))
  const reference = typeof root?.a === 'string' && /^\$@([\da-f]+)$/.exec(root.a)
  if (!reference)
    return
  const rows = lines.filter(line => line.startsWith(`${reference[1]}:`))
  if (rows.length !== 1 || !rows[0].startsWith(`${reference[1]}:E{`))
    return
  return JSON.parse(rows[0].slice(reference[1].length + 2))
}

function failureKind(error: unknown) {
  const data = z.object({ message: z.string().optional(), digest: z.string().optional() }).safeParse(error)
  const message = typeof error === 'string' ? error : data.data?.message
  if (message === 'Invalid Server Actions request.')
    return 'ACTION'
  if (message && /^(?:origin mismatch|origin not allowed|origin does not match host|origin header does not match host header)\.?$/i.test(message))
    return 'ORIGIN'
  if (!message && data.data?.digest)
    return 'HIDDEN'
}

async function startFailure(response: Response) {
  const code = `START-${response.status}`
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  try {
    if (response.status === 404 && response.headers.get('x-nextjs-action-not-found') === '1')
      return 'START-404-MISSING'
    if (![400, 403, 500].includes(response.status))
      return code
    if (mime === 'text/html')
      return `${code}-HTML`
    if (mime !== 'text/x-component' && mime !== 'application/json' && mime !== 'text/plain')
      return code
    const text = new TextDecoder().decode(await readBytes(response, 64 * 1024)).trim()
    const error = mime === 'text/x-component' ? actionFailure(text) : mime === 'application/json' ? JSON.parse(text) : text
    const kind = failureKind(error)
    if (kind)
      return `${code}-${kind}`
  }
  catch {
    // A truncated, oversized or unreadable body must not erase an HTTP error.
  }
  finally {
    if (response.body && !response.body.locked)
      await response.body.cancel().catch(() => {})
  }
  return mime === 'text/x-component' ? `${code}-RSC` : code
}

// Only look at action-result rows. A nested flag in unrelated page data
// cannot stand in for a successful request. Never return service error text.
function checkAction(text: string, phase: string) {
  let accepted = false
  for (const row of text.split('\n')) {
    const match = /^[\da-f]+:(\{.*\})\r?$/i.exec(row)
    if (!match || !row.includes('"isSuccess"'))
      continue
    let result
    try {
      result = JSON.parse(match[1])
    }
    catch {
      continue
    }
    if (result.isSuccess === false)
      throw new MapStreamError(`${phase}-REFUSED`)
    if (result.isSuccess === true)
      accepted = true
  }
  if (!accepted)
    throw new MapStreamError(`${phase}-DATA`)
}

/** Use the signed-in browser session. No web page can choose a URL or action. */
export async function streamPlayer({ signal, deployment, bound, report }: StreamOptions, request: typeof fetch = fetch) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  const session = Array.from(crypto.getRandomValues(new Uint32Array(5)), value => alphabet[value % alphabet.length]).join('')
  const controller = new AbortController()
  const abort = AbortSignal.any([signal, controller.signal])
  const init = { cache: 'no-store', credentials: 'include', redirect: 'error' } as const
  const url = new URL('/continuous-connection/sse', notesOrigin)
  url.search = new URLSearchParams({ gameId: game, porterSessionId: session }).toString()
  let gameSession: string | undefined
  let phase = 'SSE'

  async function send(action: keyof typeof actions, body: string[]) {
    phase = action.toUpperCase()
    const limit = AbortSignal.timeout(8000)
    const response = await request(`${notesOrigin}/totk/${guide}`, {
      ...init,
      method: 'POST',
      headers: {
        'Accept': 'text/x-component',
        'Content-Type': 'text/plain;charset=UTF-8',
        'Next-Action': actions[action],
        'Next-Router-State-Tree': router,
        ...(deployment && versionPattern.test(deployment) ? { 'X-Deployment-Id': deployment } : {}),
      },
      signal: action === 'end' ? limit : AbortSignal.any([abort, limit]),
      body: JSON.stringify(body),
    })
    if (!response.ok && action === 'start')
      throw new MapStreamError(await startFailure(response))
    if (!response.ok || !response.headers.get('content-type')?.includes('text/x-component')) {
      await response.body?.cancel()
      throw new MapStreamError(`${phase}-${response.ok ? 'DATA' : response.status}`)
    }
    // Responses can contain unrelated data. Only inspect the result flag.
    const result = new TextDecoder().decode(await readBytes(response, 2 * 1024 * 1024))
    checkAction(result, phase)
    phase = action === 'start' ? 'SESSION' : 'EVENT'
  }

  let watchdog = setTimeout(() => controller.abort(), 20_000)
  function armWatchdog(ms: number) {
    clearTimeout(watchdog)
    watchdog = setTimeout(() => controller.abort(), ms)
  }
  try {
    if (!await bound())
      throw new Error('account-changed')
    const response = await request(url, { ...init, signal: abort, headers: { Accept: 'text/event-stream' } })
    if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream'))
      throw new MapStreamError(`SSE-${response.ok ? 'DATA' : response.status}`)
    // HTTP headers only confirm a transport. Wait for the service's JSON
    // open event before starting the map once on this stream.
    phase = 'OPEN'
    armWatchdog(20_000)
    let started = false
    for await (const event of readEvents(response.body)) {
      if (abort.aborted)
        break
      if (!started) {
        const ready = readyEvent.safeParse(event)
        if (!ready.success || (ready.data.porterSessionId !== undefined && ready.data.porterSessionId !== session))
          continue
        if (!await bound() || abort.aborted)
          return
        armWatchdog(10_000)
        await send('start', [game, session, guide])
        started = true
        armWatchdog(30_000)
        continue
      }
      const parsed = frame.safeParse(event)
      if (!parsed.success || parsed.data.porterSessionId !== session)
        continue
      const data = parsed.data
      const point = data.messageType === 'map_sync_player_info' && data.playerLayer !== undefined
        ? decodePosition({ position: data.playerPos, layer: data.playerLayer, front: data.playerFront })
        : undefined
      if (!gameSession && data.messageType !== 'map_sync_start_ack' && !point)
        continue
      if (gameSession && gameSession !== data.gameSessionId)
        continue
      if (!await bound() || abort.aborted)
        break
      if (!gameSession)
        armWatchdog(30_000)
      gameSession = data.gameSessionId
      phase = 'EVENT'
      if (point) {
        armWatchdog(30_000)
        report(point)
      }
      if (data.needsAck && data.messageRequestId)
        await send('ack', [data.messageRequestId])
    }
    if (!signal.aborted && !started)
      throw new MapStreamError('OPEN-CLOSED')
    if (!signal.aborted && !gameSession)
      throw new MapStreamError('SESSION-CLOSED')
  }
  catch (error) {
    if (error instanceof MapStreamError || (error instanceof Error && ['invalid-stream', 'account-changed'].includes(error.message)))
      throw error
    const timeout = controller.signal.aborted || (error instanceof Error && error.name === 'TimeoutError')
    throw new MapStreamError(`${phase}-${timeout ? 'TIMEOUT' : 'NETWORK'}`)
  }
  finally {
    clearTimeout(watchdog)
    controller.abort()
    if (gameSession && await bound())
      await send('end', [game, session, gameSession]).catch(() => {})
  }
}
