<template>
  <!-- 图片暂存条：粘贴/选择/拖拽的图片先暂存，不立即上传发送 -->
  <div class="image-staging-bar">
    <div
      v-for="img in images"
      :key="img.id"
      class="staging-thumb"
      :class="{ 'is-error': img.status === 'error', 'is-uploading': img.status === 'uploading' }"
      :title="img.status === 'error' ? `${img.error || '上传失败'}，点击重试` : '点击预览'"
      @click="handleClick(img)"
    >
      <img :src="img.previewUrl || fullUrl(img.url)" alt="待发送图片">
      <span v-if="img.status === 'uploading'" class="staging-mask">{{ img.progress }}%</span>
      <span v-else-if="img.status === 'error'" class="staging-mask is-error-mask">
        <i class="fas fa-rotate-right" aria-hidden="true"></i>
      </span>
      <button type="button" class="staging-remove" title="移除" @click.stop="$emit('remove', img)">
        <i class="fas fa-xmark" aria-hidden="true"></i>
      </button>
    </div>
  </div>
</template>

<script setup>
import { useBaseStore } from '@/stores/baseStore';

defineProps({
  images: { type: Array, default: () => [] } // { id, file, previewUrl, url, status, progress, error }
});

const emit = defineEmits(['remove', 'retry', 'preview']);

const baseStore = useBaseStore();

function fullUrl(url) {
  if (!url) return '';
  return url.startsWith('http') ? url : `${baseStore.SERVER_URL}${url}`;
}

function handleClick(img) {
  // 失败的单张点缩略图=重试，其余点击=大图预览
  if (img.status === 'error') {
    emit('retry', img);
  } else {
    emit('preview', img);
  }
}
</script>

<style scoped>
.image-staging-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 6px 2px;
}

.staging-thumb {
  position: relative;
  width: 80px;
  height: 80px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  cursor: pointer;
}

.staging-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.staging-thumb.is-error {
  border-color: rgba(229, 72, 77, 0.75);
}

.staging-thumb.is-error img {
  opacity: 0.5;
}

.staging-mask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.45);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
}

.staging-mask.is-error-mask {
  background: rgba(229, 72, 77, 0.45);
  color: #fff;
  font-size: 16px;
}

.staging-remove {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 10px;
  line-height: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.staging-remove:hover {
  background: rgba(0, 0, 0, 0.75);
}

body.dark-mode .staging-thumb {
  border-color: #30363d;
  background: #21262d;
}

body.dark-mode .staging-thumb.is-error {
  border-color: rgba(229, 72, 77, 0.75);
}
</style>
