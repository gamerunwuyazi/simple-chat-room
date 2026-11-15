<template>
  <!-- 语音录制：点击麦克风开始，录音中显示计时，可取消或确认发送（type 7） -->
  <div class="voice-recorder">
    <button v-if="!recording && !hideMic" type="button" class="voice-mic-btn" title="语音消息" @click="start">
      <i class="fas fa-microphone" aria-hidden="true"></i>
    </button>
    <div v-else-if="recording" class="voice-panel">
      <span class="voice-dot" aria-hidden="true"></span>
      <span class="voice-timer">{{ timerText }}</span>
      <button type="button" class="voice-cancel" @click="stop(false)">取消</button>
      <button type="button" class="voice-send" title="发送语音" @click="stop(true)">
        <i class="fas fa-check" aria-hidden="true"></i>
      </button>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onUnmounted } from 'vue';
import toast from '@/utils/toast';
import { uploadChatFile, sendVoiceMessage } from '@/utils/chat/message.js';

const props = defineProps({
  scope: { type: String, required: true }, // 'public' 走 group 通道 / 'private'
  targetId: { type: [String, Number], default: null },
  hideMic: { type: Boolean, default: false } // 隐藏麦克风入口按钮（入口移到「更多」面板时使用）
});

const emit = defineEmits(['recording-change']);

// 供「更多」面板的「发送语音」入口直接触发录音
defineExpose({ start });

const recording = ref(false);
const elapsed = ref(0);
let mediaRecorder = null;
let mediaStream = null;
let chunks = [];
let timerId = null;
let sendFlag = false;

const timerText = computed(() => {
  const total = elapsed.value;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
});

async function start() {
  if (recording.value) return;
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    toast.error('当前浏览器不支持语音录制', 2000);
    return;
  }
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    toast.error('无法访问麦克风，请检查权限', 2000);
    return;
  }

  let mimeType = '';
  for (const candidate of ['audio/webm;codecs=opus', 'audio/webm']) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      mimeType = candidate;
      break;
    }
  }
  try {
    mediaRecorder = mimeType ? new MediaRecorder(mediaStream, { mimeType }) : new MediaRecorder(mediaStream);
  } catch (e) {
    releaseStream();
    toast.error('录音初始化失败', 2000);
    return;
  }

  chunks = [];
  sendFlag = false;
  mediaRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };
  mediaRecorder.onstop = handleStop;
  mediaRecorder.start();

  recording.value = true;
  elapsed.value = 0;
  timerId = setInterval(() => {
    elapsed.value += 1;
  }, 1000);
  emit('recording-change', true);
}

function stop(shouldSend) {
  if (!recording.value) return;
  sendFlag = shouldSend;
  try {
    mediaRecorder?.stop();
  } catch (e) {
    handleStop();
  }
}

async function handleStop() {
  if (timerId) {
    clearInterval(timerId);
    timerId = null;
  }
  releaseStream();

  const shouldSend = sendFlag;
  const duration = Math.max(1, elapsed.value);
  recording.value = false;
  emit('recording-change', false);

  if (!shouldSend) {
    chunks = [];
    return;
  }

  const blob = new Blob(chunks, { type: mediaRecorder?.mimeType || 'audio/webm' });
  chunks = [];
  if (!blob || blob.size === 0) {
    toast.error('录音内容为空', 2000);
    return;
  }

  try {
    const file = new File([blob], `voice_${Date.now()}.webm`, { type: blob.type || 'audio/webm' });
    const data = await uploadChatFile(file);
    sendVoiceMessage({ scope: props.scope, targetId: props.targetId, url: data.url, duration });
  } catch (e) {
    toast.error(e?.message || '语音上传失败，请重试', 2500);
  }
}

function releaseStream() {
  if (mediaStream) {
    mediaStream.getTracks().forEach((track) => track.stop());
    mediaStream = null;
  }
}

onUnmounted(() => {
  if (recording.value) {
    sendFlag = false;
    try {
      mediaRecorder?.stop();
    } catch (e) {
      // 组件卸载时忽略停止异常
    }
  }
  if (timerId) {
    clearInterval(timerId);
    timerId = null;
  }
  releaseStream();
});
</script>

<style scoped>
.voice-mic-btn {
  border: none;
  background: transparent;
  color: #64748b;
  font-size: 16px;
  padding: 4px 8px;
  cursor: pointer;
}

.voice-mic-btn:hover {
  color: #4a9eff;
}

.voice-panel {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 2px 6px;
}

.voice-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #e5484d;
  animation: voice-rec-blink 1s infinite ease-in-out;
}

@keyframes voice-rec-blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.25; }
}

.voice-timer {
  font-size: 13px;
  font-weight: 600;
  color: #e5484d;
  font-variant-numeric: tabular-nums;
}

.voice-cancel {
  border: 1px solid #d4d9e0;
  background: #fff;
  color: #64748b;
  font-size: 12px;
  padding: 2px 10px;
  border-radius: 12px;
  cursor: pointer;
}

.voice-cancel:hover {
  color: #e5484d;
  border-color: rgba(229, 72, 77, 0.5);
}

.voice-send {
  border: none;
  background: #4a9eff;
  color: #fff;
  font-size: 12px;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.voice-send:hover {
  background: #3a8fe6;
}

body.dark-mode .voice-mic-btn {
  color: #8b949e;
}

body.dark-mode .voice-cancel {
  background: #21262d;
  border-color: #30363d;
  color: #8b949e;
}

@media (prefers-reduced-motion: reduce) {
  .voice-dot { animation: none; opacity: 0.8; }
}
</style>
