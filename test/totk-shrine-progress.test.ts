import type { CatalogPoint } from '@/domain/game'
import type { ZeldaNotesMapping } from '@/domain/zelda-notes'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { categoryProgress, resolveRows, towerScope } from '@/domain/exploration'
import { mapZeldaNotesProgress } from '@/domain/zelda-notes'
import { planZeldaNotesSync } from '@/domain/zelda-notes-sync'

const read = (file: string) => JSON.parse(readFileSync(new URL(`../public/${file}.json`, import.meta.url), 'utf8'))
const catalog = read('catalogs/totk') as CatalogPoint[]
const mapping = read('zelda-notes/totk') as ZeldaNotesMapping
const updatedAt = '2026-12-10T00:00:00Z'

describe('the TOTK shrine tile', () => {
  it('counts synced visits once per shrine and keeps local clears distinct', () => {
    const location = new Uint8Array(200)
    location[1] = 128 // Location bit 15, Dungeon000.
    location[12] = 1 // Location bit 96, both variants of Dungeon081.
    const progress = mapZeldaNotesProgress({ game: 'totk', schemaVersion: 1, flags: { location } }, mapping, catalog)
    const existing = [{ profileId: 'p', pointId: 'shrine:Dungeon000', status: 'complete' as const, updatedAt }]
    const { upsert } = planZeldaNotesSync(progress, catalog, existing, 'p', updatedAt)
    const rows = resolveRows(undefined, catalog, upsert)
    expect(categoryProgress(rows, 'totk').get('shrine')).toEqual({ found: 2, done: 1, total: 152 })
    expect(categoryProgress(rows, 'totk').get('lightroot')).toEqual({ done: 0, total: 120 })
    expect(categoryProgress(rows).get('shrine')).toEqual({ done: 1, total: 152 })
  })

  it('counts clears even without a visit flag, scoped to the visible region and layer', () => {
    const points: CatalogPoint[] = [
      { id: 'clear', category: 'shrine', name: 'Cleared', region: 'North', layer: 'sky' },
      { id: 'visit', category: 'shrine', name: 'Discovered', region: 'North', layer: 'surface' },
      { id: 'other', category: 'shrine', name: 'Other', region: 'South', layer: 'sky' },
      { id: 'unseen', category: 'shrine', name: 'Unknown', region: 'North', layer: 'sky' },
    ]
    const rows = resolveRows(undefined, points, [
      { profileId: 'p', pointId: 'clear', status: 'complete', updatedAt },
      { profileId: 'p', pointId: 'visit', discovered: true, updatedAt },
      { profileId: 'p', pointId: 'other', discovered: true, updatedAt },
    ])
    const scoped = towerScope(rows, { id: 'tower', category: 'tower', name: 'North Tower', region: 'North' })
    expect(categoryProgress(scoped, 'totk').get('shrine')).toEqual({ found: 2, done: 1, total: 3 })
    const sky = scoped.filter(row => row.point.layer === 'sky')
    expect(categoryProgress(sky, 'totk').get('shrine')).toEqual({ found: 1, done: 1, total: 2 })
    expect(categoryProgress(sky, 'botw').get('shrine')).toEqual({ done: 1, total: 2 })
  })
})
