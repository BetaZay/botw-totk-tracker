import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import process from 'node:process'

// Only public place metadata is needed. Use an optional local copy to rebuild offline.
const sources = {
  source: 'https://raw.githubusercontent.com/Bentheminernz/zelda-notes-types/079e33f690a09449e0d3d8b9c8eae2efc7d8ce2c/src/utils/data/totk-save-data-places.json',
  placesSha256: 'd68cec5583b0675e445e9597e7c77d47961e22ae071667fa0134d02ed7fc582a',
  credit: 'Bentheminernz/zelda-notes-types (ISC per package.json), TOTK place metadata. Game data belongs to Nintendo.',
}
async function loadPlaces() {
  if (process.argv[2])
    return readFile(process.argv[2])
  const response = await fetch(sources.source, { signal: AbortSignal.timeout(30000) })
  if (!response.ok)
    throw new Error(`Could not load TOTK marker metadata (HTTP ${response.status})`)
  return Buffer.from(await response.arrayBuffer())
}
const bytes = await loadPlaces()
if (createHash('sha256').update(bytes).digest('hex') !== sources.placesSha256)
  throw new Error('Review the TOTK place source before updating its pinned digest')
const places = JSON.parse(bytes.toString('utf8'))
const catalog = JSON.parse(await readFile('public/catalogs/totk.json', 'utf8'))
const byId = new Map(catalog.map(point => [point.id, point]))
const layers = { Ground: 'surface', Underground: 'depths', Sky: 'sky' }
const meanings = {
  Location: 'visited',
  Challenge: 'quest-completed',
  EnemyDefeated: 'defeated',
  HiddenKorok: 'collected',
  KorokCarry: 'collected',
  Signboard: 'collected',
  Cavemaster: 'collected',
  TreasureBox: 'collected',
  Blueprint: 'collected',
  VoiceMemory: 'heard',
}
const categories = {
  hiddenKorok: 'korok',
  korokCarry: 'korok',
  mayoi: 'bubbul',
  caveEntrance: 'cave',
  gacha: 'dispenser',
  gleeok: 'gleeok',
  hinox: 'hinox',
  stoneTalus: 'talus',
  blockGolem: 'flux',
  molduga: 'molduga',
  frox: 'frox',
  villageBoss: 'rematch',
  signboard: 'addison',
  oldMap: 'old-map',
  sagesWill: 'sage-will',
  schemaStone: 'schema',
  schemaYiga: 'yiga',
  voiceTotkKohga: 'voice',
  voiceTotkRaul: 'voice',
  voiceTotkZelda: 'voice',
}

function identifier(place) {
  const { messageLabel: label, viewSubCategory: kind } = place
  if (kind === 'shrine' || kind === 'lightroot' || kind === 'skyviewTower') {
    const category = kind === 'skyviewTower' ? 'tower' : kind
    return byId.get(`${category}:${label.replace(/^Ex_/, '')}`)
  }
  if (place.saveDataFlag === 'Challenge')
    return byId.get(`quest:${label.replace(/^Info_/, '')}`)
  if (place.saveDataFlag !== 'Location' || !label.startsWith('Ex_'))
    return
  // Some labels (e.g. the four springs) describe several independent bits.
  const ids = new Set(places.filter(p => p.messageLabel === label).map(p => p.saveDataId ?? p.id))
  if (ids.size !== 1)
    return
  const matches = catalog.filter(point => point.key === `IsVisitLocation.${label.slice(3)}`)
  if (matches.length === 1)
    return matches[0]
}

// A few surface/sky/depths classifications differ in the local catalog.
// Permit only these reviewed IDs, within two X/Z units and with no rival nearby.
const layerExceptions = new Map([
  [4, 'schema:127a75c9'],
  [465, 'gleeok:f811d7cb'],
  [539, 'hinox:27ce40e5'],
  [640, 'flux:25d4c463'],
])
const distance = (place, point) => Math.hypot(place.coordinates[0] - point.at[0], place.coordinates[2] - point.at[1])

function match(place) {
  const exact = identifier(place)
  if (exact)
    return { pointIds: [exact.id], method: 'identifier' }
  const kind = place.viewSubCategory
  const category = categories[kind]
  if (!category)
    return
  const exception = layerExceptions.get(place.uid)
  const candidates = catalog.filter(point => point.category === category && point.at
    && (exception || point.layer === layers[place.layer])
    && (category !== 'korok' || point.seeds === (kind === 'korokCarry' ? 2 : 1)))
    .map(point => ({ point, d: distance(place, point) }))
    .sort((a, b) => a.d - b.d)
  if (!candidates.length)
    return
  const { point, d } = candidates[0]
  const next = candidates[1]?.d ?? Infinity
  let method = 'coordinates'
  if (exception) {
    if (point.id !== exception || d > 2 || next < 50)
      throw new Error(`Review layer mismatch for marker ${place.uid}`)
    method = 'reviewed-layer'
  }
  else if (category === 'korok') {
    // The navigation anchor can differ from the reward position. Require a
    // reciprocal nearest neighbour in the same layer and puzzle type.
    const rival = places.some(p => p.uid !== place.uid && p.viewSubCategory === kind
      && p.layer === place.layer && distance(p, point) <= d * 1.8)
    const maxDistance = kind === 'korokCarry' ? 120 : 30
    if (rival || next <= d * 1.8 || d > maxDistance)
      return
    method = 'reciprocal-coordinates'
  }
  else {
    // Boss rematches have large arenas. Bubbulfrogs can move within a cave.
    const maxDistance = { rematch: 90, bubbul: 40, schema: 20, flux: 20 }[category] ?? 10
    if (d > maxDistance || next <= Math.max(2, d * 4))
      return
  }
  return { pointIds: [point.id], method, distance: Number(d.toFixed(4)) }
}

const rows = []
const targets = new Map()
const bindings = new Map()
for (const place of places) {
  const { uid, saveDataFlag: flag, viewSubCategory: kind, searchableFlagId: visibleBit } = place
  // Skip shared enemy-type ranks and untracked blossom trees.
  if (!meanings[flag])
    continue
  const bit = place.saveDataId ?? place.id
  const row = {
    uid,
    flag,
    bit,
    kind: kind === 'shrine' ? 'dungeon' : kind,
    meaning: meanings[flag],
    visibleBit,
    completionCompatible: !['shrine', 'skyviewTower'].includes(kind) && flag !== 'Challenge',
    ...match(place),
  }
  rows.push(row)
  const id = row.pointIds?.[0]
  if (!id)
    continue
  const key = `${flag}:${bit}`
  if ((bindings.has(id) && bindings.get(id) !== key) || (targets.has(key) && targets.get(key) !== id))
    throw new Error(`Conflicting TOTK mapping at marker ${uid} (${key}, ${id})`)
  bindings.set(id, key)
  targets.set(key, id)
}

// Only propagate an assignment to alternate visibility markers sharing its bit.
for (const row of rows.filter(row => !row.pointIds)) {
  const id = targets.get(`${row.flag}:${row.bit}`)
  if (id) {
    row.pointIds = [id]
    row.method = 'shared-save-bit'
  }
  else {
    row.completionCompatible = false
    row.reason = 'unverified'
  }
}
const required = {
  HiddenKorok: 800,
  KorokCarry: 100,
  EnemyDefeated: 261,
  Cavemaster: 147,
  Signboard: 81,
  Challenge: 253,
  VoiceMemory: 240,
  TreasureBox: 51,
  Blueprint: 46,
}
for (const [flag, count] of Object.entries(required)) {
  for (let i = 0; i < count; i++) {
    if (!targets.has(`${flag}:${i}`))
      throw new Error(`Unverified TOTK assignment for ${flag} bit ${i}`)
  }
}
const output = { schemaVersion: 1, game: 'totk', sources, rows }
await writeFile('public/zelda-notes/totk.json', `${JSON.stringify(output, null, 2)}\n`)
console.log(`TOTK Zelda Notes: ${bindings.size} points, ${rows.filter(row => !row.pointIds).length} unverified markers`)
