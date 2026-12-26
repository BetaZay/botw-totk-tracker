import type { CatalogPoint } from '@/domain/game'
import type { ZeldaNotesMapping } from '@/domain/zelda-notes'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { mapZeldaNotesProgress } from '@/domain/zelda-notes'

const read = (file: string) => JSON.parse(readFileSync(new URL(`../public/${file}.json`, import.meta.url), 'utf8'))
const mapping = read('zelda-notes/totk') as ZeldaNotesMapping
const catalog = read('catalogs/totk') as (CatalogPoint & { seeds?: number })[]
const points = new Map(catalog.map(point => [point.id, point]))
function mapFlags(flags: Record<string, Uint8Array>) {
  return mapZeldaNotesProgress({ schemaVersion: 1, game: 'totk', flags }, mapping, catalog)
}

describe('the TOTK Zelda Notes catalog', () => {
  it('keeps one bit per point and one point per bit across alternate map markers', () => {
    const byBit = new Map<string, string>()
    const byPoint = new Map<string, string>()
    for (const row of mapping.rows) {
      if (!row.pointIds) {
        expect(row.completionCompatible).toBe(false)
        continue
      }
      const [id] = row.pointIds
      const key = `${row.flag}:${row.bit}`
      expect(row.pointIds).toHaveLength(1)
      expect(points.has(id)).toBe(true)
      expect(byBit.get(key) ?? id).toBe(id)
      expect(byPoint.get(id) ?? key).toBe(key)
      byBit.set(key, id)
      byPoint.set(id, key)
    }
    for (const [category, count] of Object.entries({
      shrine: 152,
      lightroot: 120,
      cave: 197,
      well: 58,
      korok: 900,
      addison: 81,
      bubbul: 147,
      gleeok: 14,
      hinox: 69,
      talus: 87,
      molduga: 4,
      flux: 35,
      frox: 40,
      rematch: 12,
      voice: 240,
    })) {
      expect([...byPoint.keys()].filter(id => points.get(id)?.category === category), category).toHaveLength(count)
    }
  })

  it('separates the two Korok categories and reads both ends of their bitsets', () => {
    const hiddenKorok = new Uint8Array(100)
    const korokCarry = new Uint8Array(13)
    hiddenKorok[0] = 1
    hiddenKorok[99] = 128
    korokCarry[12] = 8
    const { completion } = mapFlags({ hiddenKorok, korokCarry })
    expect(completion['korok:865134f7']).toBe('complete')
    expect(completion['korok:a478e5b4']).toBe('complete')
    expect(completion['korok:3cb982aa']).toBe('incomplete')
    expect(completion['korok:a6c32a38']).toBe('complete')
    for (const row of mapping.rows.filter(row => row.flag === 'HiddenKorok' || row.flag === 'KorokCarry'))
      expect(points.get(row.pointIds![0])?.seeds).toBe(row.flag === 'HiddenKorok' ? 1 : 2)
  })

  it('keeps shrine and tower visits separate from completion and handles shared visibility variants', () => {
    const location = new Uint8Array(200)
    location[0] = 1
    location[12] = 1
    location[20] = 128
    const { completion, observations } = mapFlags({ location })
    expect(observations.filter(o => o.pointId === 'shrine:Dungeon081' && o.value)).toHaveLength(2)
    expect(completion['shrine:Dungeon081']).toBeUndefined()
    expect(completion['tower:Tower01']).toBeUndefined()
    expect(completion['lightroot:CheckPoint000']).toBe('complete')
    expect(completion['lightroot:CheckPoint001']).toBe('incomplete')
  })

  it('excludes global enemy ranks and unrelated treasure chests', () => {
    const { completion } = mapFlags({ enemyDefeated: new Uint8Array(33), treasureBox: new Uint8Array(7) })
    const ids = Object.keys(completion)
    expect(ids).toHaveLength(261 + 51)
    expect(ids.some(id => /^(?:chest|gloom|lynel):/.test(id))).toBe(false)
    expect(mapFlags({ cavemaster: new Uint8Array(18), signboard: new Uint8Array(10) }).completion).toEqual({})
  })
})
