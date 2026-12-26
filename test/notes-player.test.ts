import { describe, expect, it, vi } from 'vitest'
import { decodePosition, playerChannel, playerCommand, playerUpdate } from '@/domain/notes-player'
import { readZeldaNotesPage } from '@/domain/zelda-notes-page'
import { streamPlayer } from '../extensions/zelda-notes/player-stream'

const sample = { position: [67, 135, -901], layer: 'Ground', front: [1, 0, 0] }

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

// Synthetic messages only. Nothing is sent to a network or a user profile.
function fixture(source: (session: string) => string, rejectStart = false) {
  const calls: string[][] = []
  const report = vi.fn()
  const bound = vi.fn(async () => true)
  const signal = new AbortController().signal
  const request = vi.fn<typeof fetch>(async (url, init) => {
    if (init?.method === 'POST') {
      calls.push(JSON.parse(String(init.body)))
      return new Response(`1:${JSON.stringify({ isSuccess: !rejectStart })}\n`, { headers: { 'Content-Type': 'text/x-component' } })
    }
    const params = new URL(String(url)).searchParams
    expect(params.get('gameId')).toBe('1')
    const bytes = new TextEncoder().encode(source(params.get('porterSessionId')!))
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const width = bytes.length > 10000 ? 4096 : 7
        for (let i = 0; i < bytes.length; i += width) controller.enqueue(bytes.subarray(i, i + width))
        controller.close()
      },
    })
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
  })
  return { calls, report, bound, request, run: () => streamPlayer({ signal, bound, report }, request) }
}

describe('offline player event stream', () => {
  it('reassembles fragmented SSE and acknowledges only the bound TOTK session', async () => {
    const mock = fixture(session => [
      ': keepalive\r\n\r\ndata: {invalid}\r\n\r\n',
      event(message(session, { gameId: '0' })),
      event(message('another-session')),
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
    await mock.run()
    expect(mock.report).not.toHaveBeenCalled()
  })

  it('stops before any requests if unbound and ignores updates after an account change', async () => {
    const mock = fixture(session => event(message(session)))
    mock.bound.mockResolvedValue(false)
    await expect(mock.run()).rejects.toThrow('account-changed')
    expect(mock.request).not.toHaveBeenCalled()
    mock.bound.mockResolvedValueOnce(true).mockResolvedValueOnce(true)
    await mock.run()
    expect(mock.report).not.toHaveBeenCalled()
    expect(mock.calls).toHaveLength(1)
  })

  it('fails closed when start is rejected or an event exceeds the buffer limit', async () => {
    const failed = fixture(session => event(message(session)), true)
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
    const failure = fixture(() => '', true)
    await expect(failure.run()).rejects.toMatchObject({ diagnostic: 'START-DATA' })
    expect(playerUpdate.safeParse({ status: 'unavailable', diagnostic: 'START-404' }).success).toBe(true)
    expect(playerUpdate.safeParse({ status: 'unavailable', diagnostic: 'untrusted response' }).success).toBe(false)
  })
})
