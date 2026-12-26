import { z } from 'zod'

// The profile total does not identify which individual shrines were cleared.
// https://github.com/Bentheminernz/zelda-notes-types/blob/main/src/types/TotkProfile.ts
const stats = z.object({
  playtimeTotal: z.number(),
  defeatTotal: z.number(),
  defeatedEnemies: z.object({}),
  specialPowerCount: z.object({}),
  dungeonClearCount: z.number().int().min(0).max(152),
})

/** Only a single unambiguous TOTK stats object can supply the aggregate. */
export function readTotkShrineClears(bytes: Uint8Array): number | undefined {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const records = new Map<string, unknown>()
  let at = 0
  try {
    while (at < bytes.length) {
      const colon = bytes.indexOf(58, at)
      if (colon < 0 || colon - at > 12)
        return undefined
      const key = decoder.decode(bytes.subarray(at, colon))
      if (!/^[\da-f]*$/i.test(key))
        return undefined
      at = colon + 1
      // A length-prefixed text or binary row can contain arbitrary newlines.
      if ('TAOoUSsLlGgMmV'.includes(String.fromCharCode(bytes[at]))) {
        const comma = bytes.indexOf(44, at)
        if (comma < 0 || comma - at > 8)
          return undefined
        const hex = decoder.decode(bytes.subarray(at + 1, comma))
        if (!/^[\da-f]+$/i.test(hex))
          return undefined
        at = comma + 1 + Number.parseInt(hex, 16)
        if (at > bytes.length)
          return undefined
        if (bytes[at] === 10)
          at++
        continue
      }
      const newline = bytes.indexOf(10, at)
      const end = newline < 0 ? bytes.length : newline
      if (bytes[at] === 123 || bytes[at] === 91) {
        if (records.has(key))
          return undefined
        records.set(key, JSON.parse(decoder.decode(bytes.subarray(at, end))))
      }
      at = end + 1
    }
    const candidates: Record<string, unknown>[] = []
    function visit(value: unknown, depth = 0) {
      if (depth > 80)
        throw new Error('invalid-progress')
      if (!value || typeof value !== 'object')
        return
      if ('dungeonClearCount' in value)
        candidates.push(value)
      for (const child of Object.values(value)) visit(child, depth + 1)
    }
    for (const value of records.values()) visit(value)
    if (candidates.length !== 1)
      return undefined
    const [candidate] = candidates
    const resolve = (value: unknown) => typeof value === 'string' && /^\$[\da-f]+$/i.test(value) ? records.get(value.slice(1)) : value
    const result = stats.safeParse({
      ...candidate,
      defeatedEnemies: resolve(candidate.defeatedEnemies),
      specialPowerCount: resolve(candidate.specialPowerCount),
    })
    return result.data?.dungeonClearCount
  }
  catch {
    return undefined
  }
}
