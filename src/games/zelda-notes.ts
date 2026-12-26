import type { GameId } from '@/domain/game'
import type { ZeldaNotesMapping } from '@/domain/zelda-notes'
import { z } from 'zod'
import { readJsonResource } from './data-resource'

const row = z.object({
  uid: z.number().int().positive(),
  flag: z.enum(['PictureMemory', 'Location', 'HiddenKorok', 'Challenge', 'EnemyDefeated', 'EnemyDefeatedStrong', 'VoiceMemory', 'KorokCarry', 'Cavemaster', 'Signboard', 'TreasureBox', 'Blueprint']),
  bit: z.number().int().nonnegative(),
  kind: z.string(),
  meaning: z.enum(['visited', 'collected', 'quest-completed', 'defeated', 'enemy-type-defeated', 'heard']),
  visibleBit: z.number().int().nonnegative().optional(),
  pointIds: z.array(z.string()).min(1).optional(),
  method: z.string().optional(),
  distance: z.number().nonnegative().optional(),
  reason: z.string().optional(),
  completionCompatible: z.boolean(),
})
const mapping = z.object({ schemaVersion: z.literal(1), game: z.enum(['botw', 'totk']), rows: z.array(row) })
const cache = new Map<GameId, Promise<ZeldaNotesMapping>>()

export function loadZeldaNotesMapping(game: GameId = 'botw') {
  if (!cache.has(game)) {
    const request = readJsonResource(`zelda-notes/${game}.json`, 'error.catalog-load').then((data) => {
      const parsed = mapping.parse(data)
      if (parsed.game !== game)
        throw new Error('Incompatible Zelda Notes mapping')
      return parsed
    }).catch((error) => {
      cache.delete(game)
      throw error
    })
    cache.set(game, request)
  }
  return cache.get(game)!
}
