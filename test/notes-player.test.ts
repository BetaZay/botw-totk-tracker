import { describe, expect, it, vi } from 'vitest'
import { decodePosition, playerChannel, playerCommand, playerUpdate } from '@/domain/notes-player'
import { readZeldaNotesPage } from '@/domain/zelda-notes-page'
import { MapStreamError, readGuideDeployment, streamPlayer } from '../extensions/zelda-notes/player-stream'

const sample = { position: [67, 135, -901], layer: 'Ground', front: [1, 0, 0] }
const deployment = 'a1b2c3d4'.repeat(5)

function guide(playerPos: unknown, game: 'botw' | 'totk' = 'totk') {
  const zeroes = (length: number) => Array.from<number>({ length }).fill(0)
  const flags = game === 'totk'
    ? { hiddenKorok: zeroes(100), location: zeroes(200), enemyDefeated: zeroes(36), korokCarry: zeroes(16) }
    : { hiddenKorok: zeroes(116), location: zeroes(44), enemyDefeated: zeroes(12) }
  const row = `1:${JSON.stringify({ completeFlagType: { ...flags, playerPos } })}\n`
  return `<script>self.__next_f.push(${JSON.stringify([1, row])})</script>`
}

describe('player position', () => {
  it('projects X/Z, keeps altitude separate and uses the reported layer', () => {
    expect(decodePosition(sample)).toMatchObject({ point: [67, -901], altitude: 135, heading: 90, layer: 'surface' })
    expect(decodePosition({ ...sample, layer: 'Underground', front: [0, 0, -1] })).toMatchObject({ layer: 'depths', heading: 0 })
    expect(decodePosition({ ...sample, layer: 'Sky', front: [-1, 0, 0] })).toMatchObject({ layer: 'sky', heading: 270 })
    expect(decodePosition({ ...sample, front: [0, 1, 0] })?.heading).toBeUndefined()
    expect(decodePosition({ position: [0, -300, 0] })?.layer).toBe('depths')
    expect(decodePosition({ position: [0, 500, 0] })?.layer).toBe('sky')
  })

  it('rejects malformed vectors, out-of-range coordinates and undeclared bridge data', () => {
    for (const position of [[], [0, 1], [0, 1, 2, 3], [Number.NaN, 0, 0], ['1', 0, 0], [6001, 0, 0], [0, -5001, 0], [0, 0, 5001]])
      expect(decodePosition({ position })).toBeUndefined()
    expect(decodePosition({ ...sample, layer: 'invalid' })).toBeUndefined()
    expect(decodePosition({ ...sample, front: [1] })).toBeUndefined()
    const command = { channel: playerChannel, id: crypto.randomUUID(), action: 'start', accountId: 'demo' }
    expect(playerCommand.safeParse(command).success).toBe(true)
    expect(playerCommand.safeParse({ ...command, url: 'https://example.invalid' }).success).toBe(false)
    expect(playerUpdate.safeParse({ status: 'live', position: { ...decodePosition(sample), privateField: 1 } }).success).toBe(false)
  })

  it('only exposes a validated position through an explicit TOTK callback', () => {
    const report = vi.fn()
    const plain = readZeldaNotesPage(guide(sample), 'totk')
    const optedIn = readZeldaNotesPage(guide(sample), 'totk', report)
    expect(optedIn).toEqual(plain)
    expect(Object.keys(plain).sort()).toEqual(['flags', 'game', 'mode', 'schemaVersion'])
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ point: [67, -901], layer: 'surface' }))
    readZeldaNotesPage(guide({ position: [10] }), 'totk', report)
    expect(report).toHaveBeenLastCalledWith(undefined)
    readZeldaNotesPage(guide(sample, 'botw'), 'botw', report)
    expect(() => readZeldaNotesPage(guide(sample, 'botw'), 'totk', report)).toThrow()
    expect(report).toHaveBeenCalledTimes(2)
  })
})

describe('guide deployment metadata', () => {
  const origin = 'https://api.lp1.87abc152.srv.nintendo.net'
  const chunk = '/_next/static/chunks/main.js'
  const script = (src: string) => `<script async src="${src}"></script>`

  it('reads a single version from same-origin chunk sources', () => {
    const relative = script(`${chunk}?v=1&amp;dpl=${deployment}&amp;lang=en`)
    const absolute = script(`${origin}/_next/static/chunks/app/totk/page.js?dpl=${deployment}`)
    expect(readGuideDeployment(relative)).toBe(deployment)
    expect(readGuideDeployment(absolute)).toBe(deployment)
    expect(readGuideDeployment(relative + absolute)).toBe(deployment)
  })

  it('ignores untrusted sources, unrelated paths and inline text', () => {
    const url = `${chunk}?dpl=${deployment}`
    for (const html of [
      script(`https://example.invalid${url}`),
      script(`//example.invalid${url}`),
      script(`/assets/main.js?dpl=${deployment}`),
      script(`/_next/static/chunks/main.css?dpl=${deployment}`),
      `<script data-src="${url}"></script>`,
      `<script>const src = "${url}"</script>`,
    ])
      expect(readGuideDeployment(html)).toBeUndefined()
  })

  it('omits missing, malformed and ambiguous versions', () => {
    const valid = script(`${chunk}?dpl=${deployment}`)
    for (const value of ['', deployment.slice(1), `${deployment}0`, deployment.toUpperCase(), 'g'.repeat(40)])
      expect(readGuideDeployment(script(`${chunk}?dpl=${value}`))).toBeUndefined()
    expect(readGuideDeployment(script(chunk))).toBeUndefined()
    expect(readGuideDeployment(script(`${chunk}?dpl=${deployment}&amp;dpl=${deployment}`))).toBeUndefined()
    expect(readGuideDeployment(valid + script(`${chunk}?dpl=${'b'.repeat(40)}`))).toBeUndefined()
  })
})

function message(session: string, changes: Record<string, unknown> = {}) {
  return {
    gameId: '1',
    messageType: 'map_sync_player_info',
    porterSessionId: session,
    gameSessionId: 'console',
    messageRequestId: 'event',
    needsAck: true,
    playerPos: sample.position,
    playerLayer: sample.layer,
    playerFront: sample.front,
    extra: 'discard',
    ...changes,
  }
}
const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`
const openEvent = event({ messageType: 'open' })

function fragmented(events: string) {
  const bytes = new TextEncoder().encode(openEvent + events)
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const width = bytes.length > 10000 ? 4096 : 7
      for (let i = 0; i < bytes.length; i += width) controller.enqueue(bytes.subarray(i, i + width))
      controller.close()
    },
  })
}

// Synthetic messages only. Nothing is sent to a network or a user profile.
function fixture(source: (session: string) => string | ReadableStream<Uint8Array>, actionResult: unknown = { isSuccess: true }) {
  const calls: string[][] = []
  const report = vi.fn()
  const bound = vi.fn(async () => true)
  const signal = new AbortController().signal
  const request = vi.fn<typeof fetch>(async (url, init) => {
    if (init?.method === 'POST') {
      calls.push(JSON.parse(String(init.body)))
      if (actionResult instanceof Response)
        return actionResult
      return new Response(`1:${JSON.stringify(actionResult)}\n`, { headers: { 'Content-Type': 'text/x-component' } })
    }
    const params = new URL(String(url)).searchParams
    expect(params.get('gameId')).toBe('1')
    const data = source(params.get('porterSessionId')!)
    const body = typeof data === 'string' ? fragmented(data) : data
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
  })
  return { calls, report, bound, request, run: (version?: string) => streamPlayer({ signal, bound, report, deployment: version }, request) }
}

describe('offline player event stream', () => {
  it.each([deployment, undefined])('sets the optional deployment header consistently on start, ack and end for %s', async (version) => {
    const mock = fixture(session => event(message(session)))
    await mock.run(version)
    const headers = mock.request.mock.calls
      .filter(([, init]) => init?.method === 'POST')
      .map(([, init]) => new Headers(init?.headers).get('X-Deployment-Id'))
    expect(headers).toEqual(Array.from({ length: 3 }).fill(version ?? null))
  })

  it('preserves START-500 and discards queued player data if the start request fails', async () => {
    const mock = fixture(session => event(message(session)), new Response('unrelated server text', { status: 500 }))
    await expect(mock.run()).rejects.toMatchObject({ diagnostic: 'START-500', message: 'map-unavailable' })
    expect(mock.calls).toEqual([['1', expect.any(String), 'complete-guide']])
    expect(mock.report).not.toHaveBeenCalled()
  })

  const root = '0:{"a":"$@a","f":"","b":"build"}\n'
  const privateRow = 'a:E{"digest":"private-id"}\n'
  const explicit = 'a:E{"message":"Origin does not match host."}\n'
  it.each([
    [root + privateRow, 'HIDDEN'],
    [`:N12345\n${root}${privateRow}`, 'HIDDEN'],
    [privateRow + root, 'HIDDEN'],
    [root + explicit, 'ORIGIN'],
    [`${root}a:E{"message":"Invalid Server Actions request."}\n`, 'ACTION'],
    [`${root}a:E{"message":"other failure","digest":"private-id"}\n`, 'RSC'],
    [root + explicit.replace('a:', 'b:') + privateRow, 'HIDDEN'],
    [root + explicit + privateRow, 'RSC'],
    [root + root + explicit, 'RSC'],
    [`${root}a:{"message":"Origin mismatch"}\n`, 'RSC'],
    [explicit, 'RSC'],
    [`${root}a:E{`, 'RSC'],
    [`${root}2:Tff,\n${explicit}`, 'RSC'],
    [root + explicit + ' '.repeat(65536), 'RSC'],
  ])('classifies only the referenced error in a failed action response (case %#)', async (body, suffix) => {
    const response = new Response(body, { status: 500, headers: { 'Content-Type': 'text/x-component; charset=utf-8' } })
    const mock = fixture(session => event(message(session)), response)
    const diagnostic = `START-500-${suffix}`
    await expect(mock.run()).rejects.toMatchObject({ diagnostic, message: 'map-unavailable' })
    expect(playerUpdate.safeParse({ status: 'snapshot', position: decodePosition(sample), diagnostic }).success).toBe(true)
    expect(mock.calls).toHaveLength(1)
    expect(mock.report).not.toHaveBeenCalled()
  })

  it.each([
    [500, 'text/html', '<title>Origin mismatch</title>', 'START-500-HTML'],
    [403, 'application/json', '{"message":"Origin not allowed","account":"private-id"}', 'START-403-ORIGIN'],
    [403, 'application/json', '{"other":{"message":"Origin mismatch"}}', 'START-403'],
    [400, 'text/plain', 'Invalid Server Actions request.', 'START-400-ACTION'],
    [500, 'text/plain', 'unrelated origin mismatch', 'START-500'],
    [500, 'text/plain', 'Origin mismatch for private-id', 'START-500'],
    [404, 'text/plain', 'unknown error', 'START-404'],
  ] as const)('limits failure details to known messages (case %#)', async (status, mime, body, diagnostic) => {
    const mock = fixture(() => '', new Response(body, { status, headers: { 'Content-Type': mime } }))
    await expect(mock.run()).rejects.toMatchObject({ diagnostic })
    expect(playerUpdate.safeParse({ status: 'unavailable', diagnostic }).success).toBe(true)
  })

  it('preserves the HTTP status on a body read failure and distinguishes a rejected fetch', async () => {
    const broken = new ReadableStream({
      start(controller) { controller.error(new TypeError('private-id')) },
    })
    const mock = fixture(() => '', new Response(broken, { status: 500, headers: { 'Content-Type': 'text/x-component' } }))
    await expect(mock.run()).rejects.toMatchObject({ diagnostic: 'START-500-RSC' })
    const failed = fixture(() => '')
    failed.request.mockResolvedValueOnce(new Response(openEvent, { headers: { 'Content-Type': 'text/event-stream' } }))
    failed.request.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(failed.run()).rejects.toMatchObject({ diagnostic: 'START-NETWORK' })
  })

  it('recognizes a missing server action and blocks arbitrary diagnostic details', async () => {
    const mock = fixture(() => '', new Response(null, { status: 404, headers: { 'x-nextjs-action-not-found': '1' } }))
    await expect(mock.run()).rejects.toMatchObject({ diagnostic: 'START-404-MISSING' })
    expect(playerUpdate.safeParse({ status: 'unavailable', diagnostic: 'START-404-MISSING' }).success).toBe(true)
    for (const diagnostic of ['START-500-private-id', 'ACK-500-HIDDEN', 'START-404-ORIGIN', 'START-500-HIDDEN-private-id'])
      expect(playerUpdate.safeParse({ status: 'unavailable', diagnostic }).success).toBe(false)
  })

  it('waits for an open event, ignores early frames and starts only once', async () => {
    const encoder = new TextEncoder()
    let controller!: ReadableStreamDefaultController<Uint8Array>
    let session!: string
    const mock = fixture((id) => {
      session = id
      return new ReadableStream<Uint8Array>({
        start(stream) {
          controller = stream
          stream.enqueue(encoder.encode([
            ': keepalive\n\ndata: {invalid}\n\n',
            event({ messageType: 'heartbeat' }),
            event({ messageType: 'open', gameId: '0' }),
            event({ messageType: 'open', porterSessionId: 'another-session' }),
            event(message(id, { messageRequestId: 'early' })),
          ].join('')))
        },
      })
    })
    const running = mock.run()
    await vi.waitFor(() => expect(controller?.desiredSize).toBe(1))
    expect(mock.calls).toEqual([])
    expect(mock.report).not.toHaveBeenCalled()
    expect(mock.bound).toHaveBeenCalledOnce()
    controller.enqueue(encoder.encode(openEvent))
    await vi.waitFor(() => expect(mock.calls).toEqual([['1', session, 'complete-guide']]))
    controller.enqueue(encoder.encode(openEvent + event(message(session))))
    controller.close()
    await running
    expect(mock.report).toHaveBeenCalledOnce()
    expect(mock.calls).toEqual([['1', session, 'complete-guide'], ['event'], ['1', session, 'console']])
  })

  it('reports a stream closed before opening without any POSTs', async () => {
    const mock = fixture(() => new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(': keepalive\n\n'))
        controller.close()
      },
    }))
    const running = mock.run()
    await expect(running).rejects.toBeInstanceOf(MapStreamError)
    await expect(running).rejects.toMatchObject({ diagnostic: 'OPEN-CLOSED' })
    expect(mock.calls).toEqual([])
    expect(mock.report).not.toHaveBeenCalled()
    expect(playerUpdate.safeParse({ status: 'unavailable', diagnostic: 'OPEN-CLOSED' }).success).toBe(true)
  })

  it('reassembles fragmented SSE and acknowledges only the bound TOTK session', async () => {
    const mock = fixture(session => [
      ': keepalive\r\n\r\ndata: {invalid}\r\n\r\n',
      event(message(session, { gameId: '0' })),
      event(message('another-session')),
      event(message(session, { messageType: 'update_save_data_flags', gameSessionId: 'previous-console', needsAck: false })),
      event(message(session, { messageType: 'map_sync_start_ack', needsAck: false })),
      event(message(session, { gameSessionId: 'other-console' })),
      `event: message\r\ndata: ${JSON.stringify(message(session)).replace(',', ',\r\ndata: ')}\r\n\r\n`,
    ].join(''))
    await mock.run()
    expect(mock.report).toHaveBeenCalledTimes(1)
    const position = mock.report.mock.calls[0][0]
    expect(position).toEqual({ point: [67, -901], altitude: 135, layer: 'surface', heading: 90, receivedAt: expect.any(Number) })
    const session = mock.calls[0][1]
    expect(mock.calls).toEqual([['1', session, 'complete-guide'], ['event'], ['1', session, 'console']])
  })

  it('never invents a live layer or emits malformed positions', async () => {
    const mock = fixture(session => [undefined, 'Unknown', 'Sky'].map(playerLayer => event(message(session, {
      playerLayer,
      playerPos: playerLayer === 'Sky' ? [0, 2] : sample.position,
    }))).join(''))
    await expect(mock.run()).rejects.toMatchObject({ diagnostic: 'SESSION-CLOSED' })
    expect(mock.report).not.toHaveBeenCalled()
    expect(mock.calls).toHaveLength(1)
  })

  it('stops before any requests if unbound and ignores updates after an account change', async () => {
    const mock = fixture(session => event(message(session)))
    mock.bound.mockResolvedValue(false)
    await expect(mock.run()).rejects.toThrow('account-changed')
    expect(mock.request).not.toHaveBeenCalled()
    mock.bound.mockResolvedValueOnce(true)
    await mock.run()
    expect(mock.calls).toEqual([])
    mock.bound.mockResolvedValueOnce(true).mockResolvedValueOnce(true)
    await expect(mock.run()).rejects.toMatchObject({ diagnostic: 'SESSION-CLOSED' })
    expect(mock.report).not.toHaveBeenCalled()
    expect(mock.calls).toHaveLength(1)
  })

  it('fails closed when start is rejected or an event exceeds the buffer limit', async () => {
    const failed = fixture(session => event(message(session)), { isSuccess: false })
    await expect(failed.run()).rejects.toThrow('map-unavailable')
    expect(failed.report).not.toHaveBeenCalled()
    const oversized = fixture(() => `data: ${'x'.repeat(1024 * 1024)}`)
    await expect(oversized.run()).rejects.toThrow('invalid-stream')
    expect(oversized.report).not.toHaveBeenCalled()
  })

  it('only reports the failing phase and response status', async () => {
    const mock = fixture(() => '')
    mock.request.mockResolvedValueOnce(new Response('ignored', { status: 503 }))
    await expect(mock.run()).rejects.toMatchObject({ diagnostic: 'SSE-503' })
    const failure = fixture(() => '', { isSuccess: false })
    await expect(failure.run()).rejects.toMatchObject({ diagnostic: 'START-REFUSED' })
    const nested = fixture(() => '', { unrelated: { isSuccess: true } })
    await expect(nested.run()).rejects.toMatchObject({ diagnostic: 'START-DATA' })
    expect(playerUpdate.safeParse({ status: 'unavailable', diagnostic: 'START-404' }).success).toBe(true)
    expect(playerUpdate.safeParse({ status: 'unavailable', diagnostic: 'untrusted response' }).success).toBe(false)
  })
})
