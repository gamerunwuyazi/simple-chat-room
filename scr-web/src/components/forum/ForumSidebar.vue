<template>
  <div id="secondary-sidebar">
    <div class="secondary-content" data-content="forum">
      <div class="sidebar-section">
        <div class="forum-sidebar-header">
          <i class="fas fa-rectangle-list"></i>
          <span>论坛</span>
        </div>
        <p class="forum-sidebar-hint">动态与好友分享</p>
      </div>

      <!-- 论坛视图切换：动态广场 / 好友动态 / 我的空间 -->
      <div class="sidebar-section">
        <ul class="forum-nav-list">
          <li
            v-for="tab in tabs"
            :key="tab.id"
            :class="['forum-nav-item', { active: forumState.activeTab === tab.id }]"
            :data-tab="tab.id"
            @click="switchTab(tab.id)"
          >
            <i :class="tab.icon"></i>
            <span>{{ tab.label }}</span>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>

<script setup>
import { forumState } from './forumState.js';

const tabs = [
  { id: 'all', label: '动态广场', icon: 'fas fa-globe' },
  { id: 'friends', label: '好友动态', icon: 'fas fa-user-group' },
  { id: 'mine', label: '我的空间', icon: 'fas fa-house-user' }
];

// 只改共享状态，Forum.vue watch 到变化后重置 feed 并按 scope 重新拉取
function switchTab(id) {
  if (forumState.activeTab === id) return;
  forumState.activeTab = id;
}
</script>

<style scoped>
.forum-sidebar-header {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
  font-weight: 600;
  color: #1e293b;
  padding: 4px 12px 6px;
}

.forum-sidebar-header i {
  color: #3b82f6;
}

.forum-sidebar-hint {
  margin: 0;
  padding: 0 12px;
  font-size: 12px;
  line-height: 1.6;
  color: #94a3b8;
}

.forum-nav-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.forum-nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 14px;
  font-size: 13px;
  color: #475569;
  cursor: pointer;
  border-radius: 6px;
  transition: background 0.15s ease, color 0.15s ease;
}

.forum-nav-item i {
  width: 16px;
  text-align: center;
  color: #94a3b8;
}

.forum-nav-item:hover {
  background: #f1f5f9;
}

.forum-nav-item.active {
  background: #e8f0fe;
  color: #2563eb;
  font-weight: 600;
}

.forum-nav-item.active i {
  color: #2563eb;
}

body.dark-mode .forum-sidebar-header {
  color: #c9d1d9;
}

body.dark-mode .forum-sidebar-hint {
  color: #8b949e;
}

body.dark-mode .forum-nav-item {
  color: #c9d1d9;
}

body.dark-mode .forum-nav-item i {
  color: #8b949e;
}

body.dark-mode .forum-nav-item:hover {
  background: rgba(255, 255, 255, 0.06);
}

body.dark-mode .forum-nav-item.active {
  background: rgba(59, 130, 246, 0.18);
  color: #93c5fd;
}

body.dark-mode .forum-nav-item.active i {
  color: #93c5fd;
}
</style>
