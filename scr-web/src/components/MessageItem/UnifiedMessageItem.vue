<template>
  <div 
    v-if="systemMessage"
    class="system-message-wrapper"
    :data-id="message.id"
  >
    <div class="system-message-container" :class="systemMessageType">
      <div class="system-message-text">{{ systemMessage }}</div>
    </div>
  </div>
  <div 
    v-else
    :class="['message', isOwn ? 'own-message' : 'other-message', { 'active': isActive, 'is-mention-me': isMentionMe }]"
    :data-id="message.id"
    :data-user-id="senderId"
    @contextmenu="handleContextMenu"
  >
    <div class="msg-avatar" @click="handleAvatarClick">
      <img v-if="avatarIsImage" :src="fullAvatarUrl" :alt="senderNickname" class="msg-avatar-img" @error="handleAvatarError" />
      <span v-else class="msg-avatar-initials">{{ senderInitials }}</span>
    </div>
    <div class="msg-body">
      <div v-if="!isOwn" class="msg-sender-name">{{ senderNickname }} <span class="msg-time">{{ messageTime }}</span></div>
      <div class="msg-bubble">
        <div class="msg-bubble-content" v-scroll-padding>
      <div v-if="imageUrl" class="message-image-container">
        <img 
          :src="fullImageUrl" 
          :alt="filename || '图片'"
          class="message-image"
          style="cursor: pointer;"
          @click="handleImageClick(fullImageUrl)"
        >
      </div>
      <div v-else-if="videoPayload" class="feature-message-container">
        <MediaBubble mode="video" :src="fullMediaUrl(videoPayload.url)" :duration="Number(videoPayload.duration) || 0" />
      </div>
      <div v-else-if="audioPayload" class="feature-message-container">
        <MediaBubble mode="audio" :src="fullMediaUrl(audioPayload.url)" :duration="Number(audioPayload.duration) || 0" :waveform="audioPayload.waveform" />
      </div>
      <div v-else-if="isVideoFile" class="feature-message-container">
        <MediaBubble mode="video" :src="fullFileUrl" :duration="0" />
      </div>
      <div v-else-if="isAudioFile" class="feature-message-container">
        <MediaBubble mode="audio" :src="fullFileUrl" :duration="0" />
      </div>
      <div v-else-if="fileUrl" class="file-link-container">
        <a 
          :href="fullFileUrl" 
          class="file-link" 
          target="_blank"
          style="color: #3498db; text-decoration: none;"
        >
          <span class="file-icon"><i class="fas" :class="fileIcon" aria-hidden="true"></i></span>
          <span>{{ displayFilename }}</span>
        </a>
      </div>
      <div 
        v-else-if="groupCardData" 
        class="group-card-container"
        :data-group-id="groupCardData.group_id"
        @click="handleGroupCardClick"
      >
        <div class="group-card-header">
          <img 
            v-if="groupCardAvatarUrl"
            :src="groupCardAvatarUrl"
            :alt="groupCardGroupName"
            style="width: 20px; height: 20px; border-radius: 50%; object-fit: cover; cursor: pointer;"
            @click.stop="handleImageClick(groupCardAvatarUrl)"
            @error="handleGroupCardAvatarError"
          >
          <div 
        v-else
        style="width: 20px; height: 20px; border-radius: 50%; background-color: #3498db; color: white; display: flex; align-items: center; justify-content: center; font-size: 12px; font-weight: bold;"
          >
            {{ groupCardInitials }}
          </div>
          {{ groupCardGroupName }}
        </div>
        <div class="group-card-description">
          {{ groupCardGroupDescription }}
        </div>
        <div class="group-card-footer">
          点击查看群组详情
        </div>
      </div>
      <template v-else-if="quotedMessageData">
        <div v-if="quotedMessageData.text" class="message-text">
          <p v-if="!quotedMessageData.markdone">{{ quotedMessageData.text }}</p>
          <div v-else v-html="quotedMessageParsedContent"></div>
        </div>
        <QuotedMessage :quoted-message-data="quotedMessageData.quoted" />
      </template>
      <div v-else-if="chainPayload" class="feature-message-container">
        <ChainMessage :payload="chainPayload" :message-type="props.message.messageType" />
      </div>
      <div v-else-if="votePayload" class="feature-message-container">
        <VoteMessage :payload="votePayload" />
      </div>
      <div v-else-if="parsedContent" v-html="parsedContent" class="message-text"></div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import DOMPurify from 'dompurify';
import localForage from 'localforage';
import { marked } from 'marked';
import { computed, ref, onMounted } from 'vue';

import { useBaseStore } from '@/stores/baseStore';
import { useUnifiedStore } from '@/stores/unifiedStore';
import { useModalStore } from '@/stores/modalStore';
import { useInputStore } from '@/stores/inputStore';
import { useUserStore } from '@/stores/userStore';
import { useGroupStore } from '@/stores/groupStore';
import { getFileIconClass } from '@/utils/fileIcon';
import { useFavoriteStore } from '@/stores/favoriteStore';
import { openUserAvatarPopup } from '@/stores/index.js';
import { showGroupCardPopup, getChatSocket } from '@/utils/chat';
import { formatMessageTime } from '@/utils/chat/message.js';
import { highlightMentions } from '@/utils/chat/mention.js';
import toast from '@/utils/toast';
import { useContextMenuKeyboard } from "@/composables/useContextMenuKeyboard";
import { useMessageHighlight } from "@/composables/useMessageHighlight";

import QuotedMessage from './QuotedMessage.vue';
import MediaBubble from '@/components/MediaBubble.vue';
import ChainMessage from '@/components/GroupFeature/ChainMessage.vue';
import VoteMessage from '@/components/GroupFeature/VoteMessage.vue';

let currentMessageContextMenu = null;

const props = defineProps({
  message: {
    type: Object,
    required: true
  },
  isOwn: {
    type: Boolean,
    default: false
  }
});

const baseStore = useBaseStore();
const unifiedStore = useUnifiedStore();
const modalStore = useModalStore();
const inputStore = useInputStore();
const userStore = useUserStore();
const groupStore = useGroupStore();
const favoriteStore = useFavoriteStore();

const { setupKeyboard } = useContextMenuKeyboard();
const { scrollAndHighlight } = useMessageHighlight();
const isActive = ref(false);
const avatarLoadFailed = ref(false);
const groupCardAvatarLoadFailed = ref(false);

onMounted(() => {
  const messageEl = document.querySelector(`[data-id="${props.message.id}"]`);
  if (messageEl) {
    messageEl.addEventListener('click', (e) => {
      const link = e.target.closest('a.message-link, a.file-link');
      if (link) {
        e.preventDefault();
        const href = link.getAttribute('href');
        if (href) {
          window.open(href, '_blank');
        }
      }
    });
  }
});

const messageUser = computed(() => {
  if (props.message.user) {
    return props.message.user;
  }
  return {
    id: props.message.userId,
    nickname: props.message.nickname,
    avatarUrl: props.message.avatarUrl
  };
});

const senderId = computed(() => messageUser.value.id);
const senderNickname = computed(() => {
  const nickname = messageUser.value.nickname || '未知用户';
  return nickname;
});
const senderInitials = computed(() => senderNickname.value ? senderNickname.value.charAt(0).toUpperCase() : 'U');
const senderAvatarUrl = computed(() => messageUser.value.avatarUrl);

const isSvgAvatar = computed(() => {
  if (!senderAvatarUrl.value) return false;
  return typeof senderAvatarUrl.value === 'string' && 
    (/\.(svg)$/i.test(senderAvatarUrl.value) || senderAvatarUrl.value.includes('.svg'));
});

const fullAvatarUrl = computed(() => {
  if (senderAvatarUrl.value && !isSvgAvatar.value) {
    return `${baseStore.SERVER_URL}${senderAvatarUrl.value}`;
  }
  return '';
});

const avatarIsImage = computed(() => fullAvatarUrl.value !== '' && !avatarLoadFailed.value);

function handleAvatarError() {
  avatarLoadFailed.value = true;
}

const messageTime = computed(() => {
  if (props.message.timestamp) {
    return formatMessageTime(new Date(props.message.timestamp));
  }
  return formatMessageTime(new Date());
});

const messageData = computed(() => {
  let imageUrl = props.message.imageUrl;
  let fileUrl = props.message.fileUrl;
  let filename = props.message.filename;
  let textContent = props.message.content;
  let groupCardData = null;
  let quotedMessageData = null;
  let chainPayload = null;
  let votePayload = null;
  let videoPayload = null;
  let audioPayload = null;
  let width = props.message.width;
  let height = props.message.height;
  let systemMessage = null;

  if (props.message.messageType !== undefined) {
    // 优先检查是否是已撤回的消息（通过isRecalled或isSystemMessage标记）
    if (props.message.isRecalled || props.message.isSystemMessage) {
      // 撤回消息 - content为JSON格式：{撤回人id:撤回人昵称}
      let recallNickname = '某人';
      try {
        const parsed = JSON.parse(props.message.content);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const keys = Object.keys(parsed);
          if (keys.length > 0) {
            recallNickname = parsed[keys[0]];
          }
        }
      } catch (e) {
        recallNickname = props.message.nickname || '某人';
      }
      textContent = `${recallNickname}撤回了一条消息`;
      systemMessage = typeof textContent === 'string' ? textContent : String(textContent);
    } else {
      switch (props.message.messageType) {
      case 1:
        try {
          const imageData = JSON.parse(props.message.content);
          imageUrl = imageData.url;
          filename = imageData.filename;
          if (imageData.width && imageData.height) {
            width = imageData.width;
            height = imageData.height;
          }
        } catch (error) {
          console.error('解析图片消息JSON失败:', error);
        }
        break;
      case 2:
        try {
          const fileData = JSON.parse(props.message.content);
          fileUrl = fileData.url;
          filename = fileData.filename;
        } catch (error) {
          console.error('解析文件消息JSON失败:', error);
        }
        break;
      case 3:
        try {
          groupCardData = JSON.parse(props.message.content);
          if (groupCardData.type !== 'group_card' || !groupCardData.group_id) {
            groupCardData = null;
          }
        } catch (error) {
          console.error('解析群名片消息JSON失败:', error);
          groupCardData = null;
        }
        break;
      case 4:
        try {
          const quotedData = JSON.parse(props.message.content);
          // 兼容三种字段名：quoted、quotedMessage、quoted_message
          const quotedObj = quotedData.quoted || quotedData.quotedMessage || quotedData.quoted_message;
          if (quotedObj) {
            // 如果引用的是一条引用消息(messageType=4)且其markdone为真，自动将其messageType转为5（供QuotedMessage组件判断）
            if (quotedObj.messageType === 4 && quotedObj.markdone === true) {
              quotedObj.messageType = 5;
            }
            quotedMessageData = {
              quoted: quotedObj,
              text: quotedData.text || quotedData.content || '',
              markdone: quotedData.markdone || false
            };
            textContent = quotedData.text || quotedData.content || '';
          }
        } catch (error) {}
        break;
      case 5:
        // Markdown消息，直接使用content作为文本内容
        textContent = props.message.content;
        break;
      case 6:
        // 视频：content 为 { url, filename?, duration? }
        try {
          const videoData = JSON.parse(props.message.content);
          if (videoData && videoData.url) {
            videoPayload = videoData;
            textContent = '';
          }
        } catch (error) {
          console.error('解析视频消息JSON失败:', error);
        }
        break;
      case 7:
        // 音频/语音：content 为 { url, filename, duration, waveform? }（契约第 1 节）
        try {
          const audioData = JSON.parse(props.message.content);
          if (audioData && audioData.url) {
            audioPayload = audioData;
            textContent = '';
          }
        } catch (error) {
          console.error('解析音频消息JSON失败:', error);
        }
        break;
      case 8:
      case 9:
        // 接龙头 / 参与接龙：content 为 { chainId, title, content, entryId?, entries? }（契约第 2 节）
        try {
          const chainData = JSON.parse(props.message.content);
          if (chainData && chainData.chainId) {
            chainPayload = chainData;
            textContent = '';
          }
        } catch (error) {
          console.error('解析接龙消息JSON失败:', error);
        }
        break;
      case 10:
        // 投票：content 为 { voteId, title, description, multiple, anonymous, endsAt, options }
        try {
          const voteData = JSON.parse(props.message.content);
          if (voteData && voteData.voteId && Array.isArray(voteData.options)) {
            votePayload = voteData;
            textContent = '';
          }
        } catch (error) {
          console.error('解析投票消息JSON失败:', error);
        }
        break;
      case 100:
        // 系统消息
        systemMessage = props.message.content;
        break;
      default:
        textContent = props.message.content;
        break;
    }
    }  // end else (非撤回消息的switch)
  }

  return { imageUrl, fileUrl, filename, textContent, groupCardData, quotedMessageData, chainPayload, votePayload, videoPayload, audioPayload, width, height, systemMessage };
});

const systemMessage = computed(() => messageData.value.systemMessage);
const systemMessageType = computed(() => {
  if (!systemMessage.value) return '';
  const content = systemMessage.value;
  if (content.includes('加入了群组') || content.includes('已加入')) {
    return 'system-join';
  }
  if (content.includes('退出了群组') || content.includes('已退出')) {
    return 'system-leave';
  }
  if (content.includes('群组已解散') || content.includes('删除了群组')) {
    return 'system-dismiss';
  }
  if (content.includes('已删除好友') || content.includes('解除好友关系')) {
    return 'system-friend';
  }
  if (content.includes('撤回了一条消息')) {
    return 'system-recall';
  }
  return 'system-default';
});

// 从 indexedDB 查找引用消息
async function findQuotedMessageFromIndexedDB(quotedId) {
  try {
    const prefix = `chats-${baseStore.currentUser?.id || 'guest'}`;
    const storageKey = `${prefix}-public`;
    const storageData = await localForage.getItem(storageKey);
    const allMessages = storageData?.messages || [];
    return allMessages.find(msg => String(msg.id) === String(quotedId));
  } catch (err) {
    console.error('从 indexedDB 查找引用消息失败:', err);
    return null;
  }
}

const imageUrl = computed(() => messageData.value.imageUrl);
const fileUrl = computed(() => messageData.value.fileUrl);
const filename = computed(() => messageData.value.filename);
const textContent = computed(() => messageData.value.textContent);
const groupCardData = computed(() => messageData.value.groupCardData);
const quotedMessageData = computed(() => messageData.value.quotedMessageData);
const chainPayload = computed(() => messageData.value.chainPayload);
const votePayload = computed(() => messageData.value.votePayload);
const videoPayload = computed(() => messageData.value.videoPayload);
const audioPayload = computed(() => messageData.value.audioPayload);

function fullMediaUrl(url) {
  if (!url) return '';
  return url.startsWith('http') ? url : `${baseStore.SERVER_URL}${url}`;
}
const imageWidth = computed(() => messageData.value.width);
const imageHeight = computed(() => messageData.value.height);

// 音视频文件一律走 MediaBubble 容器（旧消息无原生控件）：
// ogg 视为音频（旧录音），voice_ 前缀的 webm 是旧语音录音
const isAudioFile = computed(() => {
  if (!filename.value) return false;
  const name = filename.value.toLowerCase();
  if (/^voice_.+\.webm$/.test(name)) return true;
  const ext = name.split('.').pop();
  return ['mp3', 'wav', 'ogg', 'oga', 'opus', 'flac', 'aac', 'm4a', 'wma'].includes(ext);
});

const isVideoFile = computed(() => {
  if (!filename.value || isAudioFile.value) return false;
  const ext = filename.value.toLowerCase().split('.').pop();
  return ['mp4', 'webm', 'avi', 'mov', 'mkv', 'flv', 'wmv', 'm4v'].includes(ext);
});

const quotedMessageParsedContent = computed(() => {
  if (!quotedMessageData.value?.text || !quotedMessageData.value?.markdone) return '';
  
  let contentToParse = quotedMessageData.value.text;
  
  contentToParse = escapeHtmlForMarkdown(contentToParse);
  
  if (baseStore.SERVER_URL) {
    contentToParse = contentToParse.replace(/!\[([^\]]+)\]\(([^)]+)\)/g, (match, alt, url) => {
      const trimmedUrl = url.trim();
      if (trimmedUrl && !trimmedUrl.startsWith('http') && !trimmedUrl.startsWith('//')) {
        return `![${alt}](${baseStore.SERVER_URL}${trimmedUrl})`;
      }
      return match;
    });

    contentToParse = contentToParse.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, text, url) => {
      const trimmedUrl = url.trim();
      if (trimmedUrl && !trimmedUrl.startsWith('http') && !trimmedUrl.startsWith('//')) {
        if (/^[a-zA-Z0-9-]+\.[a-zA-Z]{2,}(\.[a-zA-Z]{2,})?(:\d+)?/.test(trimmedUrl)) {
          return `[${text}](https://${trimmedUrl})`;
        } else {
          return `[${text}](${baseStore.SERVER_URL}${trimmedUrl})`;
        }
      }
      return match;
    });

    const urlRegex = /(?<!\]\()(?<!\[)(?<!https?:\/\/[^?&"'<>\s]+\?.*)(?<!https?:\/\/[^?&"'<>\s]+&.*)(https?:\/\/(?:[^\s"'<>]+))/g;
    contentToParse = contentToParse.replace(urlRegex, '[$1]($1)');
  }

  const renderer = new marked.Renderer();
  renderer.code = function({ text, lang }) {
    const language = lang || 'text';
    const code = text;
    const encodedCode = encodeURIComponent(code);
    
    const lines = code.split('\n');
    let lineNumbers = '';
    let codeLines = '';
    lines.forEach((line, index) => {
      lineNumbers += `<pre><span class="line">${index + 1}</span></pre>`;
      codeLines += `<pre><code>${line}</code></pre>`;
    });
    
    return `<figure class="highlight">
      <div class="highlight-tools">
        <div class="macStyle">
          <div class="mac-close"></div>
          <div class="mac-minimize"></div>
          <div class="mac-maximize"></div>
        </div>
        <div class="code-lang">${language}</div>
        <div class="copy-notice"></div>
        <i class="fas fa-paste copy-button" data-code="${encodedCode}"></i>
        <i class="fa-solid fa-up-right-and-down-left-from-center fullpage-button"></i>
      </div>
      <table>
        <tbody>
          <tr>
            <td class="gutter">
              ${lineNumbers}
            </td>
            <td class="code">
              ${codeLines}
            </td>
          </tr>
        </tbody>
      </table>
    </figure>`;
  };

  renderer.codespan = function(token) {
    return `<code>` + token.text + `</code>`;
  };


  marked.setOptions({
    breaks: true,
    gfm: true,
    renderer: renderer
  });

  let parsed = marked.parse(contentToParse).trim();
  parsed = parsed.replace(/<svg[^>]*>.*?<\/svg>/gi, '[SVG图片]');
  parsed = parsed.replace(/<(?!\/?(a|img|div|span|br|p|h[1-6]|strong|em|code|pre|ul|ol|li|blockquote|figure|table|thead|tbody|tr|th|td|i)\b)[^>]*>/gi, '');

  parsed = parsed.replace(/<img/g, '<img class="message-image" style="max-width: 100%; height: auto; cursor: pointer;"');
  parsed = parsed.replace(/<table/g, '<table style="border-collapse: collapse; width: 100%; margin-bottom: 8px;"');  parsed = parsed.replace(/<a/g, '<a class="message-link" target="_blank" rel="noopener noreferrer" style="color: #3498db; text-decoration: none;"');

  return DOMPurify.sanitize(parsed);
});





const fullImageUrl = computed(() => {
  if (!imageUrl.value) return '';
  return imageUrl.value.startsWith('http') ? imageUrl.value : `${baseStore.SERVER_URL}${imageUrl.value}`;
});

const fullFileUrl = computed(() => {
  if (!fileUrl.value) return '';
  return fileUrl.value.startsWith('http') ? fileUrl.value : `${baseStore.SERVER_URL}${fileUrl.value}`;
});

const displayFilename = computed(() => filename.value || '文件');

const fileIcon = computed(() => getFileIconClass(displayFilename.value));

const groupCardAvatarUrl = computed(() => {
  if (groupCardAvatarLoadFailed.value) return '';

  if (!groupCardData.value) return '';
  const url = groupCardData.value.avatarUrl || groupCardData.value.avatar_url || '';
  if (!url) return '';
  if (url.startsWith('http')) return url;
  return `${baseStore.SERVER_URL}${url}`;
});

function handleGroupCardAvatarError() {
  groupCardAvatarLoadFailed.value = true;
}

const groupCardGroupName = computed(() => {
  if (!groupCardData.value || !groupCardData.value.group_name) return '';
  return groupCardData.value.group_name;
});

const groupCardGroupDescription = computed(() => {
  if (!groupCardData.value || !groupCardData.value.group_description) return '暂无公告';
  return groupCardData.value.group_description;
});

const groupCardInitials = computed(() => {
  const name = groupCardGroupName.value;
  return name ? name.charAt(0).toUpperCase() : 'G';
});

function escapeHtml(text) {
  if (typeof text !== 'string') return text;
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function escapeHtmlForMarkdown(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    // 注意：不要转义 '>' —— 它是 markdown 块引用语法，转义会导致 '> xxx' 无法渲染。
    // '<' 才是 HTML 标签的起始字符（真正的注入面），保持转义即可，安全性不受影响。
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// @气泡：主聊天室可被 @ 的昵称取自「在线用户」（与输入框 @ 候选同源），
// 若该组件被复用到群上下文，再并上当前群成员昵称（群昵称优先）。
const mentionNicknames = computed(() => {
  const names = [];
  (userStore.onlineUsers || []).forEach((user) => {
    if (user?.nickname) names.push(user.nickname);
  });
  (groupStore.currentGroupMembers || []).forEach((member) => {
    if (member.group_nickname) names.push(member.group_nickname);
    if (member.nickname) names.push(member.nickname);
  });
  return names;
});

const selfNicknames = computed(() => {
  const names = [];
  const current = baseStore.currentUser;
  if (current) {
    if (current.nickname) names.push(current.nickname);
    if (current.username) names.push(current.username);
  }
  const selfMember = (groupStore.currentGroupMembers || []).find(
    (member) => String(member.id) === String(current?.id ?? '')
  );
  if (selfMember?.group_nickname) names.push(selfMember.group_nickname);
  return names;
});

function applyMentionHighlight(html) {
  return highlightMentions(html, {
    nicknames: mentionNicknames.value,
    selfNicknames: selfNicknames.value
  });
}

const parsedContent = computed(() => {
  if (!textContent.value) return '';

  const isMarkdown = props.message.messageType === 5;
  
  // 对于非 Markdown 消息，也要自动识别链接
  if (!isMarkdown) {
    let escapedContent = escapeHtml(textContent.value);
    // 使用正则表达式识别 URL 并转换为可点击链接
    const urlRegex = /(https?:\/\/[^\s<>"']+)/g;
    escapedContent = escapedContent.replace(urlRegex, (url) => {
      return `<a href="${url}" class="message-link" target="_blank" rel="noopener noreferrer" style="color: #3498db; text-decoration: none;">${url}</a>`;
    });
    // 只对「已转义」的内容做 @ 标记，不自行拼 HTML
    return `<p>${applyMentionHighlight(escapedContent)}</p>`;
  }

  let contentToParse = escapeHtml(textContent.value);

  if (baseStore.SERVER_URL) {
    contentToParse = contentToParse.replace(/!\[([^\]]+)\]\(([^)]+)\)/g, (match, alt, url) => {
      const trimmedUrl = url.trim();
      if (trimmedUrl && !trimmedUrl.startsWith('http') && !trimmedUrl.startsWith('//')) {
        return `![${alt}](${baseStore.SERVER_URL}${trimmedUrl})`;
      }
      return match;
    });

    contentToParse = contentToParse.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, text, url) => {
      const trimmedUrl = url.trim();
      if (trimmedUrl && !trimmedUrl.startsWith('http') && !trimmedUrl.startsWith('//')) {
        if (/^[a-zA-Z0-9-]+\.[a-zA-Z]{2,}(\.[a-zA-Z]{2,})?(:\d+)?/.test(trimmedUrl)) {
          return `[${text}](https://${trimmedUrl})`;
        } else {
          return `[${text}](${baseStore.SERVER_URL}${trimmedUrl})`;
        }
      }
      return match;
    });

    const urlRegex = /(?<!\]\()(?<!\[)(?<!https?:\/\/[^?&"'<>\s]+\?.*)(?<!https?:\/\/[^?&"'<>\s]+&.*)(https?:\/\/(?:[^\s"'<>]+))/g;
    contentToParse = contentToParse.replace(urlRegex, '[$1]($1)');
  }

  const renderer = new marked.Renderer();
  renderer.code = function({ text, lang }) {
    const language = lang || 'text';
    const code = text;
    const encodedCode = encodeURIComponent(code);
    
    const lines = code.split('\n');
    let lineNumbers = '';
    let codeLines = '';
    lines.forEach((line, index) => {
      lineNumbers += `<pre><span class="line">${index + 1}</span></pre>`;
      codeLines += `<pre><code>${line}</code></pre>`;
    });
    

    
    return `<figure class="highlight">
      <div class="highlight-tools">
        <div class="macStyle">
          <div class="mac-close"></div>
          <div class="mac-minimize"></div>
          <div class="mac-maximize"></div>
        </div>
        <div class="code-lang">${language}</div>
        <div class="copy-notice"></div>
        <i class="fas fa-paste copy-button" data-code="${encodedCode}"></i>
        <i class="fa-solid fa-up-right-and-down-left-from-center fullpage-button"></i>
      </div>
      <table>
        <tbody>
          <tr>
            <td class="gutter">
              ${lineNumbers}
            </td>
            <td class="code">
              ${codeLines}
            </td>
          </tr>
        </tbody>
      </table>
    </figure>`;
  };

  renderer.codespan = function(token) {
    return `<code>` + token.text + `</code>`;
  };


  marked.setOptions({
    breaks: true,
    gfm: true,
    renderer: renderer
  });

  let parsed = marked.parse(contentToParse).trim();
  parsed = parsed.replace(/<svg[^>]*>.*?<\/svg>/gi, '[SVG图片]');
  parsed = parsed.replace(/<(?!\/?(a|img|div|span|br|p|h[1-6]|strong|em|code|pre|ul|ol|li|blockquote|figure|table|thead|tbody|tr|th|td|i)\b)[^>]*>/gi, '');

  parsed = parsed.replace(/<img/g, '<img class="message-image" style="max-width: 100%; height: auto; cursor: pointer;"');
  parsed = parsed.replace(/<table/g, '<table style="border-collapse: collapse; width: 100%; margin-bottom: 8px;"');  parsed = parsed.replace(/<a/g, '<a class="message-link" target="_blank" rel="noopener noreferrer" style="color: #3498db; text-decoration: none;"');

  parsed = parsed.replace(/<a([^>]*)(href="([^"]*)")([^>]*)>([^<]*)<\/a>/g, (match, attr1, hrefAttr, href, attr2, text) => {
    const hasDownloadAttr = match.includes('download');
    const isHttpLink = /^https?:\/\//i.test(href);
    const isImageLink = /\.(jpg|jpeg|png|gif|bmp|webp)$/i.test(href);
    const fileExtensions = /\.(pdf|doc|docx|txt|rtf|xls|xlsx|csv|zip|rar|7z|tar|gz|mp3|wav|ogg|flac|mp4|avi|mov|wmv|flv|exe|dll|bat|sh|ppt|pptx|js|ts|html|css|php|py|java|c|cpp|cs|go|rb|swift|kt|svg)$/i;
    const hasFileExtension = fileExtensions.test(href);

    if (isImageLink) {
      return match;
    }

    if (hasDownloadAttr || (!isHttpLink && hasFileExtension)) {
      const icon = getFileIconClass(href);

      return `<div class="file-link-container"><a${attr1} ${hrefAttr}${attr2} class="file-link" target="_blank" rel="noopener noreferrer"><span class="file-icon"><i class="fas ${icon}" aria-hidden="true"></i></span><span>${text}</span></a></div>`;
    }

    return match;
  });

  return DOMPurify.sanitize(parsed);
});

// 整条消息级别标识：命中「@我」则气泡加左边框/淡底色，便于一眼定位。
// 判定用 mention.js 生成的完整 class 串，普通 @（at-mention）不会误伤
const isMentionMe = computed(() => {
  const html = parsedContent.value;
  return typeof html === 'string' && html.includes('at-mention at-mention-self');
});

function handleAvatarClick(event) {
  event.stopPropagation();
  openUserAvatarPopup(event, messageUser.value);
}



function handleContextMenu(event) {
  event.preventDefault();
  
  const messageElement = event.currentTarget;
  const messageId = messageElement.getAttribute('data-id');
  const userId = messageElement.getAttribute('data-user-id');
  const currentUserId = baseStore.currentUser?.id;
  const senderNicknameValue = messageElement.querySelector('.msg-sender-name')?.textContent || '';
  const messageType = props.message.messageType || 0;
  
  if (!messageId) return;
  
  hideContextMenu();
  
  const contextMenu = document.createElement('div');
  contextMenu.className = 'message-context-menu';
  contextMenu.style.position = 'fixed';
  contextMenu.style.left = event.clientX + 'px';
  contextMenu.style.top = event.clientY + 'px';
  contextMenu.style.backgroundColor = 'white';
  contextMenu.style.border = '1px solid #ddd';
  contextMenu.style.borderRadius = '4px';
  contextMenu.style.boxShadow = '0 2px 10px rgba(0,0,0,0.1)';
  contextMenu.style.zIndex = '10000';
  contextMenu.style.padding = '5px 0';
  
  const quoteMenuItem = document.createElement('div');
  quoteMenuItem.className = 'context-menu-item';
  quoteMenuItem.textContent = '引用';
  quoteMenuItem.style.padding = '8px 15px';
  quoteMenuItem.style.cursor = 'pointer';
  quoteMenuItem.style.fontSize = '14px';
  quoteMenuItem.style.whiteSpace = 'nowrap';
  
  quoteMenuItem.addEventListener('click', () => {
    let quotedMsgData = {};
    if (messageType === 4) {
      const parsedContent = JSON.parse(props.message.content);
      // 直接读取引用消息JSON的content
      const innerContent = parsedContent.text || parsedContent.content || '';
      quotedMsgData = {
        id: messageId,
        userId: userId,
        nickname: senderNicknameValue,
        avatarUrl: senderAvatarUrl.value || '',
        content: innerContent,
        messageType: 0
      };
    } else {
      quotedMsgData = {
        id: messageId,
        userId: userId,
        nickname: senderNicknameValue,
        avatarUrl: senderAvatarUrl.value || '',
        content: props.message.content,
        messageType: messageType
      };
    }
    
    inputStore.setQuotedMessage(quotedMsgData);
    hideContextMenu();
  });
  
  contextMenu.appendChild(quoteMenuItem);

  // 收藏：公共聊天来源为 global。
  // 群名片/系统消息/撤回/用户信息更新/已读回执不可收藏，直接不渲染该菜单项。
  if (favoriteStore.isFavoritable(props.message)) {
    const favoriteMenuItem = document.createElement('div');
    favoriteMenuItem.className = 'context-menu-item';
    const alreadyFavorited = favoriteStore.isFavorited(messageId, 'global');
    favoriteMenuItem.textContent = alreadyFavorited ? '取消收藏' : '收藏';
    favoriteMenuItem.style.padding = '8px 15px';
    favoriteMenuItem.style.cursor = 'pointer';
    favoriteMenuItem.style.fontSize = '14px';
    favoriteMenuItem.style.whiteSpace = 'nowrap';

    favoriteMenuItem.addEventListener('click', async () => {
      try {
        const favorited = await favoriteStore.toggleFavorite(props.message, 'global');
        toast.info(favorited ? '已收藏' : '已取消收藏', 1500);
      } catch (err) {
        // 服务端限额拒绝（300条总数/100条文件类/512MB总大小/重复收藏），
        // 直接把服务端给的原因提示给用户
        toast.error(err.message || '操作失败', 2500);
      }
      hideContextMenu();
    });

    contextMenu.appendChild(favoriteMenuItem);
  }

  const showCopyMenuItem = [0, 1, 2, 5].includes(messageType);
  if (showCopyMenuItem) {
    const copyMenuItem = document.createElement('div');
    copyMenuItem.className = 'context-menu-item';
    copyMenuItem.textContent = '复制';
    copyMenuItem.style.padding = '8px 15px';
    copyMenuItem.style.cursor = 'pointer';
    copyMenuItem.style.fontSize = '14px';
    copyMenuItem.style.whiteSpace = 'nowrap';
    copyMenuItem.addEventListener('mouseenter', () => copyMenuItem.style.backgroundColor = '#f0f0f0');
    copyMenuItem.addEventListener('mouseleave', () => copyMenuItem.style.backgroundColor = 'transparent');
    copyMenuItem.addEventListener('click', async () => {
      let label = '已复制到剪贴板';
      
      if (messageType === 0) {
        const text = props.message.content || '';
        navigator.clipboard.writeText(text).catch(() => {});
      } else if (messageType === 1) {
        try {
          const imgData = JSON.parse(props.message.content);
          const imgUrl = imgData.url || '';
          if (imgUrl) {
            try {
              const fullImgUrl = imgUrl.startsWith('http') ? imgUrl : `${baseStore.SERVER_URL}${imgUrl}`;
              const response = await fetch(fullImgUrl);
              const blob = await response.blob();
              await navigator.clipboard.write([
                new ClipboardItem({ [blob.type]: blob })
              ]);
              label = '已复制图片';
            } catch {
              navigator.clipboard.writeText(imgUrl).catch(() => {});
              label = '已复制图片链接';
            }
          }
        } catch { /* ignore */ }
      } else if (messageType === 2) {
        try {
          const fileData = JSON.parse(props.message.content);
          const fileUrl = fileData.url || '';
          if (fileUrl) {
            try {
              const fullFileUrl = fileUrl.startsWith('http') ? fileUrl : `${baseStore.SERVER_URL}${fileUrl}`;
              const response = await fetch(fullFileUrl);
              const blob = await response.blob();
              await navigator.clipboard.write([
                new ClipboardItem({ [blob.type]: blob })
              ]);
              label = '已复制文件';
            } catch {
              navigator.clipboard.writeText(fileUrl).catch(() => {});
              label = '已复制文件链接';
            }
          }
        } catch { /* ignore */ }
      } else if (messageType === 5) {
        const text = props.message.content || '';
        navigator.clipboard.writeText(text).catch(() => {});
      }
      
      toast.info(label, 1500);
      hideContextMenu();
    });
    contextMenu.appendChild(copyMenuItem);
  }
  
  const deleteMenuItem = document.createElement('div');
  deleteMenuItem.className = 'context-menu-item';
  deleteMenuItem.textContent = '删除';
  deleteMenuItem.style.padding = '8px 15px';
  deleteMenuItem.style.cursor = 'pointer';
  deleteMenuItem.style.fontSize = '14px';
  deleteMenuItem.style.whiteSpace = 'nowrap';
  
  deleteMenuItem.addEventListener('click', () => {
    unifiedStore.deleteUnifiedMessage(messageId);
    hideContextMenu();
  });
  
  contextMenu.appendChild(deleteMenuItem);
  
  if (props.isOwn) {
    const menuItem = document.createElement('div');
    menuItem.className = 'context-menu-item';
    menuItem.textContent = '撤回';
    menuItem.style.padding = '8px 15px';
    menuItem.style.cursor = 'pointer';
    menuItem.style.fontSize = '14px';
    menuItem.style.whiteSpace = 'nowrap';
    
    menuItem.addEventListener('click', () => {
      const socket = getChatSocket();
      if (socket && messageId) {
        socket.emit('delete-message', {
          messageId: Number(messageId),
          sessionToken: baseStore.currentSessionToken,
          userId: Number(currentUserId)
        });
      }
      hideContextMenu();
    });
    
    contextMenu.appendChild(menuItem);
  }
  
  document.body.appendChild(contextMenu);
  
  currentMessageContextMenu = contextMenu;
  
  const cleanup = setupKeyboard(contextMenu, hideContextMenu);
  contextMenu._cleanup = cleanup;
  
  setTimeout(() => {
    document.addEventListener('click', hideContextMenu);
  }, 0);
}

function hideContextMenu() {
  if (currentMessageContextMenu) {
    if (currentMessageContextMenu._cleanup) {
      currentMessageContextMenu._cleanup();
    }
    document.body.removeChild(currentMessageContextMenu);
    currentMessageContextMenu = null;
  }
  document.removeEventListener('click', hideContextMenu);
}

function handleImageClick(url) {
  modalStore.openModal('imagePreview', url);
}

function handleGroupCardClick(event) {
  event.stopPropagation();
  showGroupCardPopup(event, groupCardData.value);
}


</script>

<style scoped>
.message {
  word-break: break-word;
}

.message-text {
  white-space: pre-wrap;
}

/* @气泡：v-html 内容不带 scoped 属性，需用 :deep 穿透 */
.message-text :deep(.at-mention) {
  display: inline;
  padding: 0 3px;
  margin: 0 1px;
  border-radius: 4px;
  color: #4a9eff;
  font-weight: 500;
  white-space: nowrap;
}

.message-text :deep(.at-mention-self) {
  color: #fff;
  background: #4a9eff;
  font-weight: 600;
}

/* 整条消息 @了我：不再做气泡级高亮，与普通消息视觉一致（@XXX 文本保留蓝色可点击标识） */

.message-text img {
  max-width: 100%;
  height: auto;
  cursor: pointer;
}

.system-message-container {
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 8px 0;
}

.system-message-text {
  padding: 6px 16px;
  border-radius: 16px;
  font-size: 13px;
  color: #999;
  background-color: #f5f5f5;
  text-align: center;
  max-width: 80%;
}

.system-message-container.system-join .system-message-text {
  color: #52c41a;
  background-color: #f6ffed;
  border: 1px solid #b7eb8f;
}

.system-message-container.system-leave .system-message-text {
  color: #faad14;
  background-color: #fffbe6;
  border: 1px solid #ffe58f;
}

.system-message-container.system-dismiss .system-message-text {
  color: #f5222d;
  background-color: #fff1f0;
  border: 1px solid #ffa39e;
}

.system-message-container.system-friend .system-message-text {
  color: #1890ff;
  background-color: #e6f7ff;
  border: 1px solid #91d5ff;
}

.system-message-container.system-recall .system-message-text {
  color: #722ed1;
  background-color: #f9f0ff;
  border: 1px solid #d3adf7;
}

.system-message-container.system-default .system-message-text {
  color: #666;
  background-color: #f0f0f0;
  border: 1px solid #e0e0e0;
}
</style>