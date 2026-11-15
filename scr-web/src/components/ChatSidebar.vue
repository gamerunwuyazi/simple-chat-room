<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useRouter, useRoute } from 'vue-router';

import { useBaseStore } from '@/stores/baseStore';
import { useUnreadStore } from '@/stores/unreadStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useDraftStore } from '@/stores/draftStore';
import { useInputStore } from '@/stores/inputStore';
import { logout } from '@/utils/chat/ui';
import modal from '@/utils/modal';

const baseStore = useBaseStore();
const unreadStore = useUnreadStore();
const sessionStore = useSessionStore();
const draftStore = useDraftStore();
const inputStore = useInputStore();
const SERVER_URL = baseStore.SERVER_URL || import.meta.env.VITE_SERVER_URL || '';

const router = useRouter();
const route = useRoute();

const avatarVersion = ref(Date.now())
const avatarLoadFailed = ref(false);

function handleUserAvatarUpdate() {
  avatarVersion.value = Date.now()
  avatarLoadFailed.value = false;
}

onMounted(() => {
  window.addEventListener('user-avatar-updated', handleUserAvatarUpdate)
});

onUnmounted(() => {
  window.removeEventListener('user-avatar-updated', handleUserAvatarUpdate)
});

const activeMenuItem = computed(() => {
  const path = route.path;
  if (path === '/chat' || path === '/') {
    return 'unified-chat';
  } else if (path.startsWith('/chat/group')) {
    return 'group-chat';
  } else if (path.startsWith('/chat/private')) {
    return 'private-chat';
  } else if (path.startsWith('/chat/forum')) {
    return 'forum';
  } else if (path.startsWith('/chat/favorites')) {
    return 'favorites';
  } else if (path.startsWith('/chat/settings')) {
    return 'user-settings';
  } else {
    return 'unified-chat';
  }
});

const unifiedUnreadCount = computed(() => {
  return unreadStore.unreadMessages?.global || 0;
});

const groupUnreadCount = computed(() => {
  if (!unreadStore.unreadMessages?.groups) return 0;
  
  let mutedGroups = [];
  try {
    mutedGroups = JSON.parse(localStorage.getItem('mutedGroups') || '[]');
  } catch {
    mutedGroups = [];
  }
  
  let total = 0;
  for (const groupId in unreadStore.unreadMessages.groups) {
    if (!mutedGroups.includes(groupId)) {
      total += unreadStore.unreadMessages.groups[groupId] || 0;
    }
  }
  return total;
});

const privateUnreadCount = computed(() => {
  if (!unreadStore.unreadMessages?.private) return 0;
  
  let mutedPrivateChats = [];
  try {
    mutedPrivateChats = JSON.parse(localStorage.getItem('mutedPrivateChats') || '[]');
  } catch {
    mutedPrivateChats = [];
  }
  
  let total = 0;
  for (const userId in unreadStore.unreadMessages.private) {
    if (!mutedPrivateChats.includes(userId)) {
      total += unreadStore.unreadMessages.private[userId] || 0;
    }
  }
  return total;
});

// 一级侧栏只保留「消息」图标作为总未读角标（汇总主聊天室 + 群组 + 私信）；
// 群聊/私聊图标不显示红点，其未读只在对应页面打开后的二级侧栏会话列表展示。
const totalUnreadCount = computed(() => {
  return unifiedUnreadCount.value + groupUnreadCount.value + privateUnreadCount.value;
});

const currentUser = computed(() => {
  avatarVersion.value;
  
  if (baseStore.currentUser && baseStore.currentUser.nickname) {
    return {
      id: baseStore.currentUser.id,
      nickname: baseStore.currentUser.nickname,
      gender: baseStore.currentUser.gender,
      avatarUrl: baseStore.currentUser.avatar_url
    };
  }
  
  return null;
});

const userAvatarUrl = computed(() => {
  if (avatarLoadFailed.value) return '';
  
  const user = currentUser.value;
  if (!user) return '';
  
  let url = user.avatar || user.avatarUrl || '';
  if (url && !/\.svg$/i.test(url)) {
    const baseUrl = url.startsWith('http') ? '' : SERVER_URL;
    return `${baseUrl}${url}?v=${avatarVersion.value}`;
  }
  return '';
});

const userInitials = computed(() => {
  const user = currentUser.value;
  const nickname = user?.nickname || '';
  return nickname ? nickname.charAt(0).toUpperCase() : 'U';
});

const showAvatarImage = computed(() => {
  return userAvatarUrl.value !== '' && !avatarLoadFailed.value;
});

function handleAvatarError() {
  avatarLoadFailed.value = true;
}

async function handleMenuClick(section) {
  if (section === 'logout') {
    const confirmed = await modal.confirm('确定要退出登录吗？', '退出登录');
    if (confirmed) {
      logout();
    }
    return;
  }

  let path = '';
  if (section === 'unified-chat') {
    // 不重置面板类型：恢复上次打开的面板（chatPanelType 持久保存在 sessionStore 中）
    path = '/chat';
  } else if (section === 'group-chat') {
    path = '/chat/group';
  } else if (section === 'private-chat') {
    path = '/chat/private';
  } else if (section === 'forum') {
    path = '/chat/forum';
  } else if (section === 'favorites') {
    path = '/chat/favorites';
  } else if (section === 'user-settings') {
    path = '/chat/settings';
  }
  
  if (path) {
    // 切换页面离开前保存当前聊天面板草稿（点击时输入框 DOM 仍存在，最可靠）
    saveCurrentPanelDraft();
    router.push(path);
  }
}

// 保存当前聊天面板（主聊天室/群聊/私聊）的草稿：内容取自输入框 DOM（纯文本，供列表 [草稿] 显示）
function saveCurrentPanelDraft() {
  const panelType = sessionStore.chatPanelType;
  if (panelType === 'main') {
    const mainInput = document.getElementById('messageInput');
    if (mainInput) {
      inputStore.mainMessageInput = mainInput.innerHTML;
      draftStore.saveDraft('main', null, mainInput.textContent || '');
    }
  } else if (panelType === 'private') {
    const privateId = sessionStore.currentPrivateChatUserId;
    const input = document.getElementById('privateMessageInput');
    if (privateId && input) {
      draftStore.saveDraft('private', privateId, input.textContent || input.innerHTML || '');
      draftStore.setLastMessageToDraft('private', privateId);
    }
  } else if (panelType === 'group') {
    const groupId = sessionStore.currentGroupId;
    const input = document.getElementById('groupMessageInput');
    if (groupId && input) {
      draftStore.saveDraft('group', groupId, input.textContent || input.innerHTML || '');
      draftStore.setLastMessageToDraft('group', groupId);
    }
  }
}
</script>

<template>
  <div id="sidebar">
    <div class="sidebar-header">
        <div id="userProfile" class="user-profile">
            <div id="userAvatar" class="user-avatar">
                <template v-if="currentUser">
                    <img v-if="showAvatarImage" :src="userAvatarUrl" alt="用户头像" class="user-avatar-img" loading="lazy" width="60" height="60" style="aspect-ratio: 1/1; object-fit: cover;" @error="handleAvatarError">
                    <span v-else id="userInitials" class="user-initials">{{ userInitials }}</span>
                </template>

            </div>
        </div>
    </div>
    
    <div class="menu-section">
        <ul class="menu-list">
            <li :class="['menu-item', { active: activeMenuItem === 'unified-chat', unread: totalUnreadCount > 0 }]" data-section="unified-chat" data-label="消息" @click="handleMenuClick('unified-chat')">
                <div class="chat-avatar"><i class="fas fa-comments"></i></div>
                <span v-if="totalUnreadCount > 0" class="unread-dot">{{ totalUnreadCount > 99 ? '99+' : totalUnreadCount }}</span>
                <span class="menu-label">消息</span>
            </li>
        </ul>
    </div>

    <div class="menu-section">
        <ul class="menu-list">
            <li :class="['menu-item', { active: activeMenuItem === 'group-chat' }]" data-section="group-chat" data-label="群聊" @click="handleMenuClick('group-chat')">
                <div class="chat-avatar"><i class="fas fa-user-group"></i></div>
                <span class="menu-label">群聊</span>
            </li>
        </ul>
    </div>

    <div class="menu-section">
        <ul class="menu-list">
            <li :class="['menu-item', { active: activeMenuItem === 'private-chat' }]" data-section="private-chat" data-label="私聊" @click="handleMenuClick('private-chat')">
                <div class="chat-avatar"><i class="fas fa-user" style="font-size: 22px;"></i></div>
                <span class="menu-label">私聊</span>
            </li>
        </ul>
    </div>

    <div class="menu-section">
        <ul class="menu-list">
            <li :class="['menu-item', { active: activeMenuItem === 'forum' }]" data-section="forum" data-label="论坛" @click="handleMenuClick('forum')">
                <div class="chat-avatar"><i class="fas fa-rectangle-list"></i></div>
                <span class="menu-label">论坛</span>
            </li>
        </ul>
    </div>

    <div class="menu-section">
        <ul class="menu-list">
            <li :class="['menu-item', { active: activeMenuItem === 'favorites' }]" data-section="favorites" data-label="收藏" @click="handleMenuClick('favorites')">
                <div class="chat-avatar"><i class="fas fa-box"></i></div>
                <span class="menu-label">收藏</span>
            </li>
        </ul>
    </div>

    <div class="menu-section">
        <ul class="menu-list">
            <li :class="['menu-item', { active: activeMenuItem === 'user-settings' }]" data-section="user-settings" data-label="设置" @click="handleMenuClick('user-settings')">
                <div class="chat-avatar">
                    <i class="fas fa-gear"></i>
                </div>
                <span class="menu-label">设置</span>
            </li>
        </ul>
    </div>

    <div class="menu-section" style="margin-top: auto; margin-bottom: 20px;">
        <ul class="menu-list">
            <li class="menu-item" data-section="logout" data-label="退出登录" @click="handleMenuClick('logout')">
                <div class="chat-avatar">
                    <i class="fas fa-power-off"></i>
                </div>
                <span class="menu-label">退出登录</span>
            </li>
        </ul>
    </div>
</div>
</template>

<style scoped>
/* 侧栏整体收窄（覆盖 index.css 的 100px） */
#sidebar {
  width: 64px;
  min-width: 64px;
  max-width: 64px;
}

/* 头像框跟随收窄：全局 #userAvatar 是 60px+2px 边框=64px，正好撑满侧栏边缘显得凸出；
   缩到 44px 让四周留白（img 为 width:100% 会自适应，首字母同步缩小） */
#sidebar #userAvatar {
  width: 44px;
  height: 44px;
  min-width: 44px;
  min-height: 44px;
}

#sidebar .user-initials {
  font-size: 18px;
}

#sidebar .user-profile {
  margin-top: 10px;
}

/* 菜单项：收窄后仍保持图标在上、小字常显在下（竖向排列的紧凑按钮） */
.menu-item {
  flex-direction: column;
  justify-content: center;
  align-items: center;
  width: 52px;
  height: 52px;
  padding: 3px 0;
  margin: 4px auto;
  gap: 2px;
  box-sizing: border-box;
}

.menu-label {
  display: block;
  font-size: 11px;
  line-height: 1.1;
  white-space: nowrap;
  text-align: center;
}

body.dark-mode .menu-label {
  color: #8b949e;
}

body.dark-mode .menu-item.active .menu-label {
  color: #fff;
}

/* 图标适配紧凑按钮：固定小方框居中 */
.chat-avatar {
  position: relative;
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.chat-avatar i {
  font-size: 20px;
  line-height: 1;
}

/* 未读红点：锚定菜单按钮（非图标，避免被 hover/active 的 scale(1.2) 放大）右上角，
   尺寸进一步缩小，图标居中不被遮挡 */
#sidebar .menu-item {
  position: relative;
}

#sidebar .menu-item .chat-avatar {
  width: 24px;
  height: 24px;
}

#sidebar .menu-item .unread-dot {
  position: absolute;
  top: 2px;
  right: 3px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 7px;
  background: #ef4444;
  color: #fff;
  font-size: 10px;
  font-weight: 600;
  line-height: 14px;
  text-align: center;
  border: 1px solid var(--fp-surface, #ffffff);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
  z-index: 10;
  box-sizing: content-box;
}

body.dark-mode #sidebar .menu-item .unread-dot {
  border-color: var(--fp-surface, #161b22);
}

/* 旧版 ::after 红点与 .unread-count 兼容清理（隐藏） */
.menu-item.unread .chat-avatar::after {
  display: none;
}

.chat-avatar .unread-count {
  display: none;
}
</style>
