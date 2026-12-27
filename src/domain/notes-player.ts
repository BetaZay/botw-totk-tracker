import { z } from 'zod'

export const playerChannel = 'zelda-notes:totk-position:v1'
export const playerCommand = z.discriminatedUnion('action', [
  z.strictObject({ channel: z.literal(playerChannel), id: z.uuid(), action: z.literal('start'), accountId: z.string().trim().min(1).max(256) }),
  z.strictObject({ channel: z.literal(playerChannel), id: z.uuid(), action: z.literal('stop') }),
])
const position = z.strictObject({
  point: z.tuple([z.number().min(-6000).max(6000), z.number().min(-5000).max(5000)]),
  altitude: z.number().min(-5000).max(10000),
  layer: z.enum(['surface', 'depths', 'sky']),
  heading: z.number().min(0).max(360).optional(),
  receivedAt: z.number().int().positive(),
})
export type PlayerPosition = z.infer<typeof position>
// Only fixed stage names and HTTP codes can leave the worker. Never forward
// server messages, URLs, request identifiers or account data.
const diagnostic = z.union([
  z.string().regex(/^(?:SSE|OPEN|START|SESSION|ACK|EVENT)-(?:[1-5]\d\d|TIMEOUT|DATA|NETWORK|CLOSED|REFUSED)$/),
  z.string().regex(/^START-(?:(?:400|403|500)-(?:ORIGIN|ACTION|HIDDEN|RSC|HTML)|404-MISSING)$/),
])
export const playerUpdate = z.union([
  z.strictObject({ status: z.literal('live'), position }),
  z.strictObject({ status: z.literal('snapshot'), position, diagnostic: diagnostic.optional() }),
  z.strictObject({ status: z.literal('connecting'), version: z.string().regex(/^\d{1,5}(?:\.\d{1,5}){1,3}$/).optional() }),
  z.strictObject({ status: z.enum(['offline', 'unavailable', 'error']), diagnostic: diagnostic.optional() }),
])
export type PlayerUpdate = z.infer<typeof playerUpdate>
const vector = z.tuple([z.number(), z.number(), z.number()])
const wirePosition = z.object({
  position: vector,
  layer: z.enum(['Ground', 'Underground', 'Sky']).optional(),
  front: vector.optional(),
})

/** Project the game's X/Z plane. Only snapshots may omit the explicit layer. */
export function decodePosition(input: unknown): PlayerPosition | undefined {
  const data = wirePosition.safeParse(input)
  if (!data.success)
    return
  const { position: [x, altitude, z], layer, front } = data.data
  const level = layer ?? (altitude >= 500 ? 'Sky' : altitude <= -300 ? 'Underground' : 'Ground')
  const heading = front && Math.hypot(front[0], front[2]) > 0.001
    ? (Math.atan2(front[0], -front[2]) * 180 / Math.PI + 360) % 360
    : undefined
  return position.safeParse({
    point: [x, z],
    layer: level === 'Ground' ? 'surface' : level === 'Sky' ? 'sky' : 'depths',
    altitude,
    heading,
    receivedAt: Date.now(),
  }).data
}
