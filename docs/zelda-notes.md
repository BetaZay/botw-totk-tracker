# Zelda Notes data mapping

The adapter maps decoded BOTW and TOTK Zelda Notes progress to existing catalog IDs. It does not authenticate, synchronize, import profiles, or change the interface. Transport and account storage are deliberately outside this module.

## Input and output

`parseZeldaNotesSnapshot` accepts a versioned object with `game: 'botw'` or `game: 'totk'`, an optional explicit playthrough `mode`, an optional ISO `updatedAt`, and a `flags` object. Flag fields accept byte arrays or `Uint8Array`. Cookies, account identifiers and authentication tokens are not part of this format. Omitted mode stays `unknown`; the adapter does not infer Normal or Master Mode from an account.

BOTW flag fields are `pictureMemory`, `location`, `hiddenKorok`, `enemyLive`, `enemyDefeated`, `enemyDefeatedStrong`, `challenge`, `eventFlag`, `searchableFlag` and `voiceMemory`. These are decoded bitsets, not official marker UIDs. A UID identifies a map marker; `flag` and `bit` identify its saved state. Multiple markers can share one save bit.

`loadZeldaNotesMapping(game)` caches each game's mapping separately. The default is BOTW. `mapZeldaNotesProgress(input, mapping, catalog)` returns:

- `completion`: stable catalog IDs with compatible `complete` or `incomplete` values. It is a proposed read result, never a database update.
- `observations`: source marker UID, target point ID, source meaning, optional boolean value and independent marker visibility.
- `issues`: unresolved assignments, missing progress, unexpected bitset sizes, missing catalog IDs, mode mismatches and contradictory assignments.

Missing or incorrectly sized flag fields produce unknown observations and no completion records for that field. Unsupported records are not inferred from aggregate statistics. Alternate marker visibility does not invert or erase collection status. Conflicting assignments withhold the affected completion result.

## BOTW state differences

| Official data                                                              | Adapter behavior                                                                                                                             |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Shrine `Location` bit                                                      | A visit observation. Never a `Clear_DungeonXXX` completion. The official cleared-shrine aggregate cannot identify which shrines are cleared. |
| Quest `Challenge` bit                                                      | A quest-completion observation. A completed quest proves acceptance. An unset bit leaves the existing mark alone.                            |
| Lynel `EnemyDefeatedStrong` bit                                            | An enemy-type observation. Several encounter markers share a rank-wide bit; it cannot establish an individual encounter's defeat.            |
| Marker `searchableFlag` bit                                                | Controls marker visibility only.                                                                                                             |
| Per-item Korok, photograph-memory, ordinary miniboss and voice-memory bits | Compatible completion records when the point mapping is verified.                                                                            |
| Ordinary location, tower, village, stable and shop visit bits              | Visit records mapped to the corresponding collection entries.                                                                                |
| Treasure-box aggregate                                                     | No per-chest completion output.                                                                                                              |
| DLC shrines and records absent from the official catalog                   | No output; existing data is left to the eventual import policy.                                                                              |

## BOTW evidence and coverage

`scripts/zelda-notes/botw-places.json` contains static official marker metadata only. Its source URL and hashes are in `sources.json`. It contains no personal progress. `botw-korok-evidence.json` records game actor positions, hashes and explicit puzzle links for verified exceptions. Game object sources come from ZeldaMods radar.

Run `node scripts/build-zelda-notes-mapping.mjs` from the repository root to regenerate `public/zelda-notes/botw.json` and `scripts/zelda-notes/coverage.json` offline. The generator checks source integrity, prefers game identifiers and localized quest IDs, follows recorded actor evidence, and otherwise requires a well-separated coordinate match. Existing race and flower paths count as puzzle positions. Alternate markers can inherit a verified assignment only when they share the same per-object save bit. Conflicting assignments are withheld.

The current catalog has 1,725 official markers. All 900 independent Korok flags, 120 base-game shrine identities and 84 per-location medal-target defeat flags are mapped. Thirteen Korok navigation markers required individual puzzle-site review: the official approach position differs from the reward actor. `botw-site-reviews.json` records each explicit assignment, the coordinate comparison, the complete linked puzzle component, its single reward actor, and input URLs and hashes. These fixed reviews are validated separately from automatic coordinate matching; the generic matching threshold is unchanged.

The adapter also maps all 15 towers, 13 photograph memories, 40 Hinoxes, 40 Taluses, four Molduga, 132 unique quest identities and 125 voice memories. Some shop and location markers remain unresolved. Full marker-level coverage and unresolved UIDs are recorded in `coverage.json`.

The mapping uses the fixed deployment recorded in the source manifest. Future official catalog revisions require a fresh source review and regeneration.

## Tears of the Kingdom

The [public TOTK schema](https://github.com/Bentheminernz/zelda-notes-types/blob/079e33f690a09449e0d3d8b9c8eae2efc7d8ce2c/src/types/TotkCompleteGuide.ts)
describes a separate set of progress fields. Explicit sync reads supported
progress flags from the selected game's complete guide and can also retrieve
a shrine clearance total from the TOTK profile. The progress snapshot excludes
player coordinates. [Track position](zelda-notes-extension.md#track-position)
reads positions separately and never writes checklist marks.

The decoder requires `location`, `hiddenKorok`, `korokCarry` and `enemyDefeated`.
Each supported field that is present must cover its highest published bit index.
The exact padding of a live snapshot remains unverified. Extra bytes are allowed
up to 1,024 bytes per field. A missing optional field leaves its records unchanged.
An invalid or truncated field aborts the sync before the profile is updated.

The mapping distinguishes 800 single Koroks from 100 two-seed rescues. It also
covers 152 shrine discoveries, 120 Lightroots, 147 Bubbulfrogs, 81 signs, 261
boss targets, 240 voice memories, 46 blueprints, 31 Old Maps and 20 Sage's Wills.
A shrine visit does not clear the shrine. Tower visits do not establish activation.
Completed quests set matching marks, while missing completions leave existing
marks alone. Shared enemy ranks and unverified locations do not update local marks.

Run `node scripts/build-totk-notes-mapping.mjs` to regenerate the checked-in map.
An optional first argument accepts the pinned metadata file for offline builds.
The generator verifies the source digest and matches stable identifiers or
isolated coordinate matches by category and layer. Alternate markers may share
one progress bit. A point cannot be assigned to two different bits. Unverified
markers retain their reason in `public/zelda-notes/totk.json`. No account is
needed to build or test these mappings.

## TOTK shrine counts

The **Shrines** tile in Explore shows separate measures of progress.

| Label   | Source and meaning                                                                                                                                               |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Found   | Discovered shrines, including every shrine the local profile marks as cleared. A visit from Zelda Notes counts once even when a shrine has multiple map markers. |
| Cleared | Zelda Notes' total for the whole world when available. In regional views or without a Notes total, this counts local clears.                                     |
| Local   | Individual clears from an imported save or manual marks. This extra row appears alongside the world total from Zelda Notes.                                      |

Selecting a tower region scopes **Found** and **Cleared** to that region and
the selected layer. In the all-regions view the counts cover all 152 shrines.
The two clearance counts can differ. The [published profile format](https://github.com/Bentheminernz/zelda-notes-types/blob/079e33f690a09449e0d3d8b9c8eae2efc7d8ce2c/src/types/TotkProfile.ts)
provides an aggregate, `dungeonClearCount`. It cannot identify which individual
shrines were cleared. The tracker never assigns this total to specific shrines.

The extension accepts a single unambiguous profile total from 0 through 152.
When present, the TOTK snapshot carries it in the optional `shrineClears` field.
If the next successful sync lacks a valid count, the tracker removes the old
total. Changing the linked account also clears it. Profile backups exclude
the account link, sync timestamp and Notes total. Individual saved progress
and discovery annotations remain eligible for backup.

## TOTK position data

When the user starts tracking, the extension can read the guide's optional
`playerPos` for a last known position. Only a valid position event from the
active game session can produce a live marker. The tracker projects the X/Z
plane onto the map and displays X, negative Z and altitude. It uses the reported
map layer when present. For snapshots without an explicit layer, it estimates
the layer from altitude, so positions near layer boundaries may appear on the
wrong map. The arrow uses a supplied heading when available. Without a heading
the marker is a dot.

These formats come from public community references. Tests with representative
data cannot establish live update availability, refresh rates or accuracy for
an actual console session.
