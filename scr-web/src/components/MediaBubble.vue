<template>
  <!-- 视频（type 6）：封面帧 + 中央播放按钮 + 时长角标，点击内联播放 -->
  <div v-if="mode === 'video'" class="media-bubble media-video" @click="togglePlay">
    <video
      ref="mediaRef"
      class="video-el"
      :src="src"
      :controls="playing"
      :poster="poster || undefined"
      preload="metadata"
      playsinline
      @loadedmetadata="onLoadedMetadata"
      @timeupdate="onTimeUpdate"
      @play="playing = true"
      @pause="playing = false"
      @ended="onEnded"
    ></video>
    <span v-if="!playing" class="play-overlay"><i class="fas fa-play" aria-hidden="true"></i></span>
    <span v-if="!playing" class="duration-badge">{{ durationText }}</span>
  </div>
  <!-- 音频/语音（type 7）：播放按钮 + 波形条 + 时长，点击播放有进度动画 -->
  <div v-else class="media-bubble media-audio" @click="togglePlay">
    <audio
      ref="mediaRef"
      :src="src"
      preload="metadata"
      @loadedmetadata="onLoadedMetadata"
      @timeupdate="onTimeUpdate"
      @play="playing = true"
      @pause="playing = false"
      @ended="onEnded"
    ></audio>
    <span class="audio-play"><i class="fas" :class="playing ? 'fa-pause' : 'fa-play'" aria-hidden="true"></i></span>
    <span v-if="hasWaveform" class="audio-wave">
      <span
        v-for="(bar, i) in waveBars"
        :key="i"
        class="wave-bar"
        :class="{ active: progressRatio > 0 && i / waveBars.length <= progressRatio }"
        :style="{ height: bar + '%' }"
      ></span>
    </span>
    <!-- 无波形数据时显示纯进度条 -->
    <span v-else class="audio-progress">
      <span class="audio-progress-fill" :style="{ width: progressRatio * 100 + '%' }"></span>
    </span>
    <span class="audio-duration">{{ durationText }}</span>
  </div>
</template>

<script setup>
import { ref, computed, onBeforeUnmount } from 'vue';

const props = defineProps({
  mode: { type: String, default: 'audio' }, // 'video' | 'audio'
  src: { type: String, required: true },
  duration: { type: Number, default: 0 }, // 契约 payload 的 duration（秒），取不到时回退媒体元数据
  waveform: { type: Array, default: null } // 0~100 采样，可选
});

const mediaRef = ref(null);
const playing = ref(false);
const nativeDuration = ref(0);
const currentTime = ref(0);
const poster = ref('');

const durationText = computed(() => {
  const total = Math.round(props.duration > 0 ? props.duration : nativeDuration.value);
  if (!total || Number.isNaN(total)) return '0:00';
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
});

const progressRatio = computed(() => {
  const total = props.duration > 0 ? props.duration : nativeDuration.value;
  if (!total) return 0;
  return Math.min(1, currentTime.value / total);
});

// 是否携带波形数据：有则渲染波形条，无则渲染纯进度条
const hasWaveform = computed(() => Array.isArray(props.waveform) && props.waveform.length > 0);
const waveBars = computed(() => {
  if (!hasWaveform.value) return [];
  const source = props.waveform;
  const sampled = source.length > 32 ? source.filter((_, i) => i % Math.ceil(source.length / 32) === 0) : source;
  return sampled.map((v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return 30;
    return Math.max(20, Math.min(100, n));
  });
});

function togglePlay() {
  const el = mediaRef.value;
  if (!el) return;
  if (playing.value) {
    el.pause();
  } else {
    el.play().catch(() => {});
  }
}

function onLoadedMetadata() {
  const el = mediaRef.value;
  if (!el) return;
  if (el.duration && Number.isFinite(el.duration)) {
    nativeDuration.value = el.duration;
  }
  if (props.mode === 'video' && !poster.value) {
    capturePoster(el);
  }
}

function onTimeUpdate() {
  const el = mediaRef.value;
  if (el) currentTime.value = el.currentTime || 0;
}

function onEnded() {
  playing.value = false;
  currentTime.value = 0;
}

// 取第一帧做封面：跳到 0.1s 后绘制到 canvas
function capturePoster(video) {
  const draw = () => {
    try {
      if (!video.videoWidth || !video.videoHeight) return;
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d').drawImage(video, 0, 0);
      poster.value = canvas.toDataURL('image/jpeg', 0.7);
    } catch (e) {
      // 某些编码取帧失败，保持黑底 + 播放按钮兜底
    }
  };
  video.addEventListener('seeked', draw, { once: true });
  try {
    video.currentTime = 0.1;
  } catch (e) {
    video.removeEventListener('seeked', draw);
  }
}

onBeforeUnmount(() => {
  const el = mediaRef.value;
  if (el) {
    el.pause();
  }
});
</script>

<style scoped>
.media-video {
  position: relative;
  width: 260px;
  max-width: 100%;
  border-radius: 8px;
  overflow: hidden;
  background: #1c1c1e;
  cursor: pointer;
}

.video-el {
  display: block;
  width: 100%;
  min-height: 140px;
  max-height: 300px;
  object-fit: contain;
  background: #1c1c1e;
}

.play-overlay {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  pointer-events: none;
}

.duration-badge {
  position: absolute;
  right: 6px;
  bottom: 6px;
  padding: 2px 6px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.6);
  color: #fff;
  font-size: 11px;
  line-height: 1.4;
  pointer-events: none;
}

.media-audio {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 200px;
  max-width: 260px;
  padding: 8px 10px;
  border-radius: 10px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  cursor: pointer;
}

.audio-play {
  width: 32px;
  height: 32px;
  min-width: 32px;
  border-radius: 50%;
  background: #4a9eff;
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
}

.audio-wave {
  display: flex;
  align-items: center;
  gap: 2px;
  height: 26px;
  flex: 1;
  overflow: hidden;
}

.wave-bar {
  width: 3px;
  border-radius: 2px;
  background: #c7d6ea;
  transition: background-color 0.15s ease;
}

.wave-bar.active {
  background: #4a9eff;
}

.audio-progress {
  position: relative;
  flex: 1;
  height: 4px;
  border-radius: 2px;
  background: #dbe4f0;
  overflow: hidden;
}

.audio-progress-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 0;
  border-radius: 2px;
  background: #4a9eff;
  transition: width 0.15s linear;
}

.audio-duration {
  font-size: 12px;
  color: #64748b;
  flex-shrink: 0;
}

body.dark-mode .media-audio {
  background: #21262d;
  border-color: #30363d;
}

body.dark-mode .wave-bar {
  background: #3a4450;
}

body.dark-mode .audio-progress {
  background: #30363d;
}

body.dark-mode .wave-bar.active {
  background: #4a9eff;
}

body.dark-mode .audio-duration {
  color: #8b949e;
}
</style>
