<script setup lang="ts">
import { Download } from 'lucide-vue-next';
import { cardTextureSource } from '#shared/domain/card-artwork';
import type { Card } from '#shared/domain/catalog';
import OrbitButton from './OrbitButton.vue';

const props = defineProps<{ code: string; image: string; name: string; catalog: ReadonlyMap<string, Card> }>();
const previewAssets = useRuntimeConfig().public.cardLocalizationPreview;
const busy = ref(false);
const message = ref('');
let controller: AbortController | undefined;

async function downloadLocalized() {
  if (busy.value) return;
  const code = props.code;
  const request = new AbortController();
  controller = request;
  busy.value = true;
  message.value = '';
  try {
    const { renderLocalizedPng, LocalizedArtworkUnavailable } = await import('~/utils/localized-artwork.mjs');
    const card = props.catalog.get(code);
    if (!card) {
      message.value = '这个版本的汉化图暂不可用。';
      return;
    }
    let image: Blob;
    try {
      image = await renderLocalizedPng(card, props.catalog, request.signal, previewAssets);
    } catch (error) {
      if (!(error instanceof LocalizedArtworkUnavailable)) throw error;
      if (!request.signal.aborted) message.value = '这个版本的汉化图暂不可用。';
      return;
    }
    if (request.signal.aborted) return;
    const url = URL.createObjectURL(image);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${code}-zh.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    if (!request.signal.aborted) message.value = '汉化图下载失败，请重试。';
  } finally {
    if (!request.signal.aborted) busy.value = false;
  }
}

onBeforeUnmount(() => controller?.abort());
</script>

<template>
  <figure class="card-detail-artwork">
    <img :src="image" :alt="name" class="p-detail-art" />
    <div class="card-downloads">
      <OrbitButton as-child variant="outline" tone="neutral" size="sm">
        <a :href="cardTextureSource(image)" :download="`${code}.png`" aria-label="下载原图"><Download aria-hidden="true" />原图</a>
      </OrbitButton>
      <OrbitButton variant="outline" tone="neutral" size="sm" aria-label="下载汉化图" :busy="busy" @click="downloadLocalized">
        <Download aria-hidden="true" />汉化图
      </OrbitButton>
    </div>
    <p v-if="message" class="download-message" role="status">{{ message }}</p>
  </figure>
</template>

<style scoped>
.card-detail-artwork {
  position: relative;
  display: grid;
  justify-items: center;
  gap: 0.5rem;
  min-width: 0;
  margin: 0;
}
.card-downloads {
  display: flex;
  justify-self: end;
  justify-content: end;
  flex-wrap: wrap;
  gap: 0.375rem;
}
.download-message {
  justify-self: end;
  margin: 0;
  color: var(--muted);
  font-size: 0.875rem;
}
@media (max-width: 600px) {
  .card-detail-artwork {
    justify-self: center;
    width: fit-content;
    max-width: 100%;
  }
}
@media (hover: hover) and (pointer: fine) and (min-width: 769px) {
  .card-detail-artwork:not(:has(.download-message)) .card-downloads {
    position: absolute;
    right: 0.5rem;
    bottom: 0.5rem;
    opacity: 0;
  }
  .card-detail-artwork:hover .card-downloads,
  .card-detail-artwork:focus-within .card-downloads {
    opacity: 1;
  }
}
</style>
