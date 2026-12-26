<script setup lang="ts">
import { ToggleGroupItem, ToggleGroupRoot } from 'reka-ui'
import { tr as t } from '@/modules/i18n'

interface CategoryItem {
  id: string
  label: string
  icon: string
  progress: string
  shrineProgress?: { found: number, cleared: number, total: number, notes?: number }
  complete?: boolean
  empty?: boolean
}
const props = defineProps<{ items: CategoryItem[] }>()
const model = defineModel<string[] | null>({ required: true })
const selectedIds = computed(() => model.value ?? props.items.map(item => item.id))
const allSelected = computed(() => props.items.length > 0 && selectedIds.value.length >= props.items.length)
const noneSelected = computed(() => selectedIds.value.length === 0)
</script>

<template>
  <div v-if="items.length" class="category-toolbar">
    <span class="category-selected-count">{{ t('explore.selected-categories', { selected: selectedIds.length, total: items.length }) }}</span>
    <div class="category-toolbar-actions">
      <button type="button" class="category-toolbar-action" :disabled="allSelected" @click="model = null">
        {{ t('explore.select-all') }}
      </button>
      <button type="button" class="category-toolbar-action" :disabled="noneSelected" @click="model = []">
        {{ t('explore.clear-categories') }}
      </button>
    </div>
  </div>
  <ToggleGroupRoot type="multiple" class="category-tiles" :aria-label="t('explore.filter-categories')" :model-value="selectedIds" @update:model-value="values => model = Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string') : []">
    <div v-for="item in items" :key="item.id" class="category-tile" :data-category="item.id">
      <ToggleGroupItem
        class="category-toggle" :value="item.id" :data-complete="item.complete || undefined" :data-empty="item.empty || undefined"
        :title="item.shrineProgress?.notes === undefined ? undefined : t('explore.shrines-notes-hint', { count: item.shrineProgress.notes })"
      >
        <span class="category-symbol" :class="item.icon" aria-hidden="true" />
        <strong>{{ item.label }}</strong>
        <small v-if="item.shrineProgress" class="category-progress shrine-progress">
          <span class="shrine-found">{{ t('explore.shrines-found') }} <span>{{ item.shrineProgress.found }}/{{ item.shrineProgress.total }}</span></span>
          <template v-if="item.shrineProgress.notes !== undefined">
            <span class="shrine-notes" aria-hidden="true">{{ t('explore.shrines-cleared') }} <span>{{ item.shrineProgress.notes }}/{{ item.shrineProgress.total }}</span></span>
            <span class="sr-only">{{ t('explore.shrines-notes-hint', { count: item.shrineProgress.notes }) }}</span>
          </template>
          <span class="shrine-cleared">{{ t(item.shrineProgress.notes === undefined ? 'explore.shrines-cleared' : 'explore.shrines-local') }} <span>{{ item.shrineProgress.cleared }}/{{ item.shrineProgress.total }}</span></span>
        </small>
        <small v-else-if="item.progress" class="category-progress"><span class="sr-only">{{ t('status.complete') }} </span>{{ item.progress }}</small>
      </ToggleGroupItem>
      <slot name="actions" :item="item" />
    </div>
  </ToggleGroupRoot>
</template>

<style scoped>
.category-tiles .shrine-progress {
  display: grid;
  max-width: 100%;
  font-size: 10px;
  line-height: 1.35;
}
.shrine-progress > span:not(.sr-only) {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  column-gap: 3px;
}
.shrine-found {
  color: #e4af56;
}
.shrine-notes,
.shrine-cleared {
  color: #68b9ee;
}
.shrine-notes ~ .shrine-cleared {
  color: var(--ink);
}
</style>
