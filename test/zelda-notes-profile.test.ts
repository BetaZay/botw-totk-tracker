import { describe, expect, it, vi } from 'vitest'
import { parseZeldaNotesSnapshot } from '@/domain/zelda-notes'
import { readTotkShrineClears } from '@/domain/zelda-notes-profile'
import { createNintendoClient, notesOrigin } from '../extensions/zelda-notes/auth'

const encode = (data: string) => new TextEncoder().encode(data)
function stats(dungeonClearCount: unknown) {
  return { playtimeTotal: 75, defeatTotal: 10, defeatedEnemies: {}, specialPowerCount: {}, dungeonClearCount, ignored: 'personal data' }
}
function row(value: unknown) {
  return `a:${JSON.stringify(value)}\n`
}

describe('shrine counts from the TOTK profile', () => {
  it('reads only the aggregate from a single valid profile record', () => {
    const embedded = `ignored\n${row(stats(75))}`
    const skip = `1:T${encode(embedded).length.toString(16)},${embedded}`
    for (const n of [0, 74, 152]) {
      const input = encode(`:N123\n0:I["module"]\n${skip}${row(stats(n))}`)
      expect(readTotkShrineClears(input)).toBe(n)
    }
  })

  it('discards ambiguous, invalid, missing or unrelated profile data', () => {
    for (const input of [
      '<html>sign in</html>',
      row({ dungeonClearCount: 12 }),
      row([stats(8), stats(10)]),
      row(stats(5)) + row(stats(9)),
      `${row(stats(12))}b:T9,abcd`,
      ...[-1, 153, 1.5, null, '32', undefined].map(n => row(stats(n))),
    ]) {
      expect(readTotkShrineClears(encode(input))).toBeUndefined()
    }
  })

  it('validates nested stats and forward references without following arbitrary data', () => {
    const nested = row(['$', 'div', { stats: { ...stats(140), defeatedEnemies: '$b', specialPowerCount: '$c' } }])
    expect(readTotkShrineClears(encode(nested))).toBeUndefined()
    expect(readTotkShrineClears(encode(`${nested}b:{}\nc:[]`))).toBeUndefined()
    expect(readTotkShrineClears(encode(`${nested}b:{}\nc:{"OneTouchBond":4}`))).toBe(140)
  })

  it('accepts a bounded optional count only for TOTK', () => {
    const snapshot = { game: 'totk', schemaVersion: 1, flags: {} }
    for (const shrineClears of [0, 152])
      expect(parseZeldaNotesSnapshot({ ...snapshot, shrineClears }).shrineClears).toBe(shrineClears)
    for (const shrineClears of [-1, 153, 0.5, '12'])
      expect(() => parseZeldaNotesSnapshot({ ...snapshot, shrineClears })).toThrow()
    expect(() => parseZeldaNotesSnapshot({ ...snapshot, game: 'botw', shrineClears: 30 })).toThrow()
  })

  it('uses only the fixed profile request and tolerates errors or excessive bodies', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(row(stats(43))))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response('x'.repeat(2 * 1024 * 1024 + 1)))
      .mockRejectedValueOnce(new Error('offline'))
    const client = createNintendoClient('test', undefined, fetcher)
    await expect(client.readShrineClears()).resolves.toBe(43)
    expect(fetcher).toHaveBeenCalledWith(`${notesOrigin}/totk/profile`, expect.objectContaining({
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'text/x-component', RSC: '1' },
      redirect: 'error',
    }))
    for (let i = 0; i < 3; i++)
      await expect(client.readShrineClears()).resolves.toBeUndefined()
  })
})
