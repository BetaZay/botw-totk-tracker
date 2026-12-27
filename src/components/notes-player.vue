<script setup lang="ts">
import type { MapLayer } from '@/domain/game'
import type { FocusPadding } from '@/games/map-focus'
import * as L from 'leaflet'
import { useMapCanvas } from '@/composables/map-canvas'
import { useNotesPlayer } from '@/composables/notes-player'
import { coordinateLabel, worldToMap } from '@/domain/coordinates'
import { centerMapPoint } from '@/games/map-focus'
import { currentLocale, tr as t } from '@/modules/i18n'

const props = defineProps<{
  accountId: string
  active: boolean
  busy: boolean
  layer: MapLayer
  padding: () => FocusPadding | undefined
}>()
const emit = defineEmits<{ layer: [layer: MapLayer] }>()
const { map } = useMapCanvas()
const { enabled, position, diagnostic, version, status, start, stop } = useNotesPlayer(() => props.accountId, () => props.active)
const following = ref(false)
const reason = computed(() => {
  const code = diagnostic.value
  if (!code?.startsWith('START-'))
    return ''
  if (code.endsWith('-ORIGIN'))
    return t('player.origin-rejected')
  if (code.endsWith('-ACTION'))
    return t('player.action-rejected')
  if (code.endsWith('-HIDDEN'))
    return t('player.hidden-reason')
  if (code.endsWith('-MISSING'))
    return t('player.action-missing')
  if (code === 'START-NETWORK')
    return t('player.no-response')
  if (/^START-\d{3}/.test(code))
    return t('player.unknown-reason')
  return ''
})
let centering = false

function center() {
  const fix = position.value
  const target = map.value
  const padding = props.padding()
  if (!fix || !target || !padding || !enabled.value || !props.active || props.busy)
    return
  if (props.layer !== fix.layer)
    emit('layer', fix.layer)
  // Our own non-animated pan fires movestart synchronously. Other moves take
  // precedence over tracking, including keyboard navigation and map reset.
  centering = true
  try {
    centerMapPoint(target, fix.point, padding)
  }
  finally {
    centering = false
  }
}

function releaseCamera() {
  if (!centering)
    following.value = false
}

function begin() {
  following.value = !props.busy
  start()
}

function toggleFollow() {
  following.value = !following.value
  if (following.value)
    center()
}

watch(() => props.layer, (layer) => {
  if (layer !== position.value?.layer)
    releaseCamera()
})
watch([enabled, () => props.active, () => props.busy], ([tracking, visible, busy]) => {
  if (!tracking || !visible || busy)
    releaseCamera()
})
watch(position, () => {
  if (following.value)
    center()
}, { flush: 'post' })

watch(map, (target, _, cleanup) => {
  if (!target)
    return
  target.on('movestart zoomstart dragstart', releaseCamera)
  const pin = L.marker([0, 0], {
    interactive: false,
    keyboard: false,
    zIndexOffset: 5000,
    icon: L.divIcon({
      className: 'notes-player-marker',
      iconSize: [24, 24],
      html: '<span class="i-lucide:navigation-2" aria-hidden="true"></span>',
    }),
  })
  const stopRendering = watchEffect(() => {
    const fix = position.value
    if (!props.active || !enabled.value || !fix || fix.layer !== props.layer) {
      pin.remove()
      return
    }
    pin.setLatLng(worldToMap(fix.point)).addTo(target)
    const element = pin.getElement()
    if (element) {
      element.dataset.state = status.value
      element.classList.toggle('has-heading', Number.isFinite(fix.heading))
      element.style.setProperty('--heading', `${fix.heading ?? 0}deg`)
    }
  })
  cleanup(() => {
    stopRendering()
    pin.remove()
    target.off('movestart zoomstart dragstart', releaseCamera)
  })
}, { immediate: true })
</script>

<template>
  <div class="notes-player" role="group" :aria-label="t('player.title')" :data-state="status">
    <button v-if="status === 'off'" type="button" class="notes-player-start" @click="begin">
      <span class="i-lucide:crosshair" aria-hidden="true" />
      {{ t('player.off') }}
    </button>
    <template v-else>
      <div class="notes-player-info">
        <strong role="status">
          {{ t(`player.${status}`) }}
          <small v-if="diagnostic" translate="no">{{ diagnostic }}<template v-if="version"> · v{{ version }}</template></small>
        </strong>
        <small v-if="reason">{{ reason }}</small>
        <small v-if="position" :title="t('player.received', { time: new Date(position.receivedAt).toLocaleTimeString(currentLocale) })">
          <template v-if="status !== 'live' && status !== 'snapshot'">{{ t('player.snapshot') }} · </template>
          {{ t(`map.${position.layer}`) }} · <span translate="no">{{ coordinateLabel(position.point) }}, {{ Math.round(position.altitude) }}</span>
        </small>
      </div>
      <button v-if="!enabled" type="button" class="icon-button" :aria-label="t('player.retry')" :title="t('player.retry')" @click="begin">
        <span class="i-lucide:refresh-cw" aria-hidden="true" />
      </button>
      <template v-else-if="position">
        <button type="button" class="icon-button" :disabled="busy" :aria-label="t('player.center')" :title="t('player.center')" @click="center">
          <span class="i-lucide:crosshair" aria-hidden="true" />
        </button>
        <button type="button" class="icon-button" :disabled="busy" :aria-pressed="following" :aria-label="t('player.follow')" :title="t('player.follow')" @click="toggleFollow">
          <span class="i-lucide:navigation-2" aria-hidden="true" />
        </button>
      </template>
      <button type="button" class="icon-button" :aria-label="t(enabled ? 'player.stop' : 'point.close')" :title="t(enabled ? 'player.stop' : 'point.close')" @click="stop">
        <span class="i-lucide:x" aria-hidden="true" />
      </button>
    </template>
  </div>
</template>

<style>
.notes-player {
  --inset: 16px;
  position: absolute;
  bottom: 22px;
  left: var(--inset);
  z-index: 20;
  display: flex;
  align-items: center;
  max-width: min(338px, calc(100% - var(--inset) - 80px));
  padding: 4px;
  border: 1px solid #b6b28a42;
  border-radius: 8px;
  background: #1e2125f5;
  box-shadow: 0 4px 16px #0e0f114d;
  color: var(--ink);
  font-size: 13px;
  line-height: 1.35;
  pointer-events: auto;
}
.path-panel-open .notes-player {
  --inset: calc(var(--panel-width, 336px) + 16px);
}
.has-path-controls .notes-player {
  bottom: 82px;
}
.notes-player-start {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 5px;
  font-weight: 500;
}
.notes-player-start span {
  color: var(--gold);
}
.notes-player-start:hover,
.notes-player .icon-button[aria-pressed='true'] {
  color: var(--gold);
  background: #d1bb861a;
}
.notes-player-info {
  display: grid;
  min-width: 0;
  overflow-wrap: anywhere;
  gap: 1px;
  padding: 3px 10px 3px 7px;
}
.notes-player-info strong {
  color: var(--gold);
  font-weight: 500;
}
.notes-player-info strong small {
  display: block;
}
.notes-player[data-state='live'] strong {
  color: #8fe6d6;
}
.notes-player-info small {
  font-size: 11px;
  color: #bac2cb;
  font-variant-numeric: tabular-nums;
}
.notes-player-marker {
  display: grid;
  place-items: center;
  border: 2px solid currentColor;
  border-radius: 50%;
  background: #252931;
  box-shadow:
    0 0 0 5px #e6c47545,
    0 1px 5px #101519cc;
  color: #ffe29c;
  pointer-events: none;
}
.notes-player-marker[data-state='live'] {
  box-shadow:
    0 0 0 5px #5ddcc857,
    0 1px 5px #101519cc;
  color: #8ff7e0;
}
.notes-player-marker > span {
  font-size: 16px;
  transform: rotate(var(--heading));
}
.notes-player-marker:not(.has-heading) > span {
  display: none;
}
.notes-player-marker:not(.has-heading)::after {
  content: '';
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: currentColor;
}
</style>
