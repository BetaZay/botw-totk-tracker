import type { PlayerPosition } from '../../src/domain/notes-player'
import { z } from 'zod'
import { decodePosition } from '../../src/domain/notes-player'
import { notesOrigin, readBytes } from './auth'

// Public client metadata from Bentheminernz/zelda-notes-types (ISC), commit
// 079e33f690a09449e0d3d8b9c8eae2efc7d8ce2c, src/deployments/deployments.ts.
// Only the three map lifecycle operations are available to the worker.
const deployment = '7a585a9634cb6548b3c453939fc761e6b728d317'
const actions = {
  start: '70133dd2eb7d5126fda8aa9c8ff56d5a0376deadba',
  ack: '400d043452ef637b91e45e5861062b9677aa6fbf22',
  end: '70610b1c9c921932c897ffa511487e10eb0b1f06a2',
}
const guide = 'complete-guide'
const game = '1'
const page = ['__PAGE__', {}, null, null]
const section = (path: string, children: unknown[]) => [path, { children }, null, null, true]
const router = encodeURIComponent(JSON.stringify(section('', section('totk', section(guide, page)))))
const identifier = z.string().min(1).max(256)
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
  bound: () => Promise<boolean>
  report: (position: PlayerPosition) => void
}

export class MapStreamError extends Error {
  constructor(readonly diagnostic: string) {
    super('map-unavailable')
  }
}

/** Use the signed-in browser session. No web page can choose a URL or action. */
export async function streamPlayer({ signal, bound, report }: StreamOptions, request: typeof fetch = fetch) {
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
        'X-Deployment-Id': deployment,
      },
      signal: action === 'end' ? limit : AbortSignal.any([abort, limit]),
      body: JSON.stringify(body),
    })
    if (!response.ok || !response.headers.get('content-type')?.includes('text/x-component')) {
      await response.body?.cancel()
      throw new MapStreamError(`${phase}-${response.ok ? 'DATA' : response.status}`)
    }
    // Responses can contain unrelated data. Only inspect the result flag.
    const result = new TextDecoder().decode(await readBytes(response, 2 * 1024 * 1024))
    if (!/"isSuccess"\s*:\s*true/.test(result) || /"isSuccess"\s*:\s*false/.test(result))
      throw new MapStreamError(`${phase}-DATA`)
    phase = 'EVENT'
  }

  let watchdog = setTimeout(() => controller.abort(), 20_000)
  try {
    if (!await bound())
      throw new Error('account-changed')
    const response = await request(url, { ...init, signal: abort, headers: { Accept: 'text/event-stream' } })
    if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream'))
      throw new MapStreamError(`SSE-${response.ok ? 'DATA' : response.status}`)
    if (abort.aborted || !await bound())
      return
    await send('start', [game, session, guide])
    for await (const event of readEvents(response.body)) {
      const parsed = frame.safeParse(event)
      if (!parsed.success || parsed.data.porterSessionId !== session)
        continue
      const data = parsed.data
      if (gameSession && gameSession !== data.gameSessionId)
        continue
      if (abort.aborted || !await bound())
        break
      gameSession = data.gameSessionId
      if (data.messageType === 'map_sync_player_info' && data.playerLayer !== undefined) {
        const point = decodePosition({ position: data.playerPos, layer: data.playerLayer, front: data.playerFront })
        if (point && !abort.aborted) {
          clearTimeout(watchdog)
          watchdog = setTimeout(() => controller.abort(), 45_000)
          report(point)
        }
      }
      if (data.needsAck && data.messageRequestId)
        await send('ack', [data.messageRequestId])
    }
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
