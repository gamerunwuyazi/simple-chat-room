<template>
  <div id="forum-page" class="forum-page">
    <div class="forum-main">
      <!-- 顶栏：标题 + 发布按钮 -->
      <header class="forum-bar">
        <h1 class="bar-title">{{ barTitle }}</h1>
        <span class="bar-space"></span>
        <button class="bar-publish" @click="composerOpen = true"><i class="fas fa-plus"></i>发布动态</button>
      </header>

      <!-- 窄屏降级：移动端不显示二级侧栏，这里补一组紧凑 tab -->
      <div class="forum-mobile-tabs">
        <button
          v-for="t in mobileTabs"
          :key="t.id"
          :class="['forum-mobile-tab', { active: forumState.activeTab === t.id }]"
          @click="forumState.activeTab = t.id"
        >{{ t.label }}</button>
      </div>

      <div class="forum-scroll" @scroll="handleFeedScroll">
        <div class="forum-column">
          <!-- 发布入口：看着像输入框，点了才展开发布器 -->
          <button v-if="!composerOpen" class="forum-block forum-entry" @click="composerOpen = true">
            <img v-if="myAvatarUrl" class="entry-avatar" :src="myAvatarUrl" alt="">
            <span v-else class="entry-avatar entry-avatar-fallback">{{ myInitial }}</span>
            <span class="entry-field">分享你的新鲜事…</span>
            <i class="fas fa-image entry-icon"></i>
          </button>

          <!-- 发布器卡片 -->
          <div v-else class="forum-block forum-composer">
            <div class="composer-head">
              <img v-if="myAvatarUrl" class="composer-avatar" :src="myAvatarUrl" alt="">
              <span v-else class="composer-avatar composer-avatar-fallback">{{ myInitial }}</span>
              <strong class="composer-name">{{ myName }}</strong>
              <button class="composer-close" title="收起" @click="composerOpen = false"><i class="fas fa-xmark"></i></button>
            </div>
            <textarea
              v-model="newPostContent"
              class="composer-textarea"
              rows="3"
              maxlength="5000"
              placeholder="这一刻的想法…"
              autofocus
            ></textarea>
            <div v-if="newPostImages.length > 0" class="composer-images">
              <div v-for="(img, idx) in newPostImages" :key="img.key" class="composer-thumb" :class="{ uploading: img.uploading }">
                <img v-if="img.url" :src="resolveUrl(img.url)" alt="待发布图片">
                <span v-else class="thumb-uploading"><i class="fas fa-spinner fa-spin"></i></span>
                <button class="thumb-remove" title="移除图片" @click="removeNewPostImage(idx)"><i class="fas fa-xmark"></i></button>
              </div>
              <button v-if="newPostImages.length < 9" class="composer-thumb thumb-add" title="添加图片" @click="pickImages">
                <i class="fas fa-image"></i>
              </button>
            </div>
            <div class="composer-footer">
              <span class="composer-counter">{{ newPostContent.length }}/5000</span>
              <input ref="imageInputRef" type="file" accept="image/*" multiple style="display: none;" @change="handleImageSelect">
              <button class="composer-publish" :disabled="!canPublish" @click="publishPost">
                {{ publishing ? '发布中…' : '发布' }}
              </button>
            </div>
          </div>

          <!-- 加载失败兜底 -->
          <div v-if="forumState.error && forumState.posts.length === 0" class="forum-block forum-error">
            <i class="fas fa-triangle-exclamation"></i>
            <p>{{ forumState.error }}</p>
            <button class="forum-retry" @click="loadFeed(true)">重试</button>
          </div>

          <!-- 动态卡片流 -->
          <article v-for="post in displayedPosts" :key="post.id" class="forum-block forum-post">
            <header class="post-head">
              <img v-if="postAvatarUrl(post)" class="post-avatar" :src="postAvatarUrl(post)" alt="" @error="e => e.target.style.display = 'none'">
              <span v-else class="post-avatar post-avatar-fallback">{{ avatarInitial(post.nickname) }}</span>
              <div class="post-who">
                <span class="post-name">{{ post.nickname || '未知用户' }}</span>
                <div class="post-meta">
                  <span>{{ formatTime(post.createdAt) }}</span>
                </div>
              </div>
              <button
                v-if="isMyPost(post)"
                class="post-more"
                title="删除动态"
                @click="confirmDeletePost(post)"
              ><i class="fas fa-trash-can"></i></button>
            </header>

            <!-- 正文、图片、操作缩进到与名字对齐 -->
            <div class="post-body">
              <p class="post-text">{{ post.content }}</p>

              <div v-if="post.images && post.images.length" class="post-images" :class="[`grid-${imageGridClass(post.images.length)}`]">
                <img
                  v-for="(url, idx) in post.images"
                  :key="idx"
                  :src="resolveUrl(url)"
                  class="post-image"
                  loading="lazy"
                  alt=""
                  @click="openLightbox(post.images, idx)"
                >
              </div>

              <div class="post-actions">
                <button class="post-action" :class="{ 'is-on': post.likedByMe }" :aria-pressed="post.likedByMe" @click="toggleLike(post)">
                  <i class="fa-heart" :class="[post.likedByMe ? 'fas like-pop' : 'far', { 'like-bump': forumState.likeBump[post.id] }]"></i>
                  <span>{{ post.likeCount > 0 ? post.likeCount : '赞' }}</span>
                </button>
                <button class="post-action" :class="{ 'is-on': commentState(post.id).visible }" :aria-expanded="commentState(post.id).visible" @click="toggleComments(post)">
                  <i class="far fa-comment"></i>
                  <span>{{ post.commentCount > 0 ? post.commentCount : '评论' }}</span>
                </button>
              </div>

              <!-- 评论区 -->
              <div v-if="commentState(post.id).visible" class="post-comments">
                <div v-if="commentState(post.id).loading" class="comments-loading"><i class="fas fa-spinner fa-spin"></i> 加载评论中…</div>
                <div v-else-if="commentState(post.id).error" class="comments-error">
                  <span>{{ commentState(post.id).error }}</span>
                  <button class="forum-retry" @click="loadComments(post, true)">重试</button>
                </div>
                <template v-else>
                  <div class="reply-form">
                    <img v-if="myAvatarUrl" class="reply-avatar" :src="myAvatarUrl" alt="">
                    <span v-else class="reply-avatar reply-avatar-fallback">{{ myInitial }}</span>
                    <div class="reply-form-main">
                      <span v-if="forumState.replyTo[post.id]" class="reply-target">
                        回复 @{{ forumState.replyTo[post.id].nickname }}
                        <button class="reply-cancel" @click="clearReplyTo(post)"><i class="fas fa-xmark"></i></button>
                      </span>
                      <div class="reply-input-row">
                        <input
                          v-model="forumState.commentDrafts[post.id]"
                          type="text"
                          class="reply-input"
                          maxlength="1000"
                          placeholder="写下你的评论…"
                          @keydown.enter="publishComment(post)"
                        >
                        <button class="reply-send" :disabled="!canComment(post)" @click="publishComment(post)">发送</button>
                      </div>
                    </div>
                  </div>
                  <div v-if="commentState(post.id).list.length === 0" class="comments-empty">还没有评论，来抢沙发</div>
                  <div v-for="comment in topLevelComments(post.id)" :key="comment.id" class="comment">
                    <img v-if="commentAvatarUrl(comment)" class="comment-avatar" :src="commentAvatarUrl(comment)" alt="">
                    <span v-else class="comment-avatar comment-avatar-fallback">{{ avatarInitial(comment.nickname) }}</span>
                    <div class="comment-main">
                      <div class="comment-head">
                        <span class="comment-name">{{ comment.nickname || '未知用户' }}</span>
                      </div>
                      <p class="comment-text">{{ comment.content }}</p>
                      <div class="comment-foot">
                        <span class="comment-time">{{ formatTime(comment.createdAt) }}</span>
                        <button class="comment-reply-btn" @click="setReplyTo(post, comment)">回复</button>
                      </div>
                      <!-- 楼中楼：左侧一条竖线 -->
                      <div v-if="repliesOf(post.id, comment.id).length" class="comment-replies">
                        <div v-for="reply in repliesOf(post.id, comment.id)" :key="reply.id" class="comment reply-comment">
                          <img v-if="commentAvatarUrl(reply)" class="comment-avatar sm" :src="commentAvatarUrl(reply)" alt="">
                          <span v-else class="comment-avatar sm comment-avatar-fallback">{{ avatarInitial(reply.nickname) }}</span>
                          <div class="comment-main">
                            <div class="comment-head">
                              <span class="comment-name">{{ reply.nickname || '未知用户' }}</span>
                              <span v-if="replyTargetName(post.id, reply)" class="reply-to">回复 <em>@{{ replyTargetName(post.id, reply) }}</em></span>
                            </div>
                            <p class="comment-text">{{ reply.content }}</p>
                            <div class="comment-foot">
                              <span class="comment-time">{{ formatTime(reply.createdAt) }}</span>
                              <button class="comment-reply-btn" @click="setReplyTo(post, reply)">回复</button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </template>
              </div>
            </div>
          </article>

          <!-- 分页加载状态 -->
          <div v-if="forumState.loading && forumState.posts.length > 0" class="forum-load-more"><i class="fas fa-spinner fa-spin"></i> 加载中…</div>
          <button v-else-if="forumState.hasMore && forumState.posts.length > 0 && !forumState.loading" class="forum-more" @click="loadFeed(false)">加载更多</button>
          <div v-else-if="!forumState.hasMore && forumState.posts.length > 0" class="forum-end">没有更多动态了</div>
          <div v-else-if="!forumState.loading && !forumState.error && forumState.loaded && displayedPosts.length === 0" class="forum-end forum-block">
            {{ emptyHint }}
          </div>
        </div>
      </div>
    </div>

    <!-- 右侧栏 -->
    <aside class="forum-aside">
      <section class="forum-block aside-card">
        <div class="aside-me">
          <img v-if="myAvatarUrl" class="aside-avatar" :src="myAvatarUrl" alt="">
          <span v-else class="aside-avatar aside-avatar-fallback">{{ myInitial }}</span>
          <div class="aside-me-text">
            <strong>{{ myName }}</strong>
            <span>分享你的生活点滴</span>
          </div>
        </div>
        <button class="aside-cta" @click="composerOpen = true">发一条动态</button>
      </section>
      <section class="forum-block aside-card">
        <h2 class="aside-title">发布须知</h2>
        <div class="aside-tips">
          <p>动态会展示在论坛广场中。</p>
          <p>每条动态最多配 9 张图片。</p>
          <p>评论支持楼中楼回复。</p>
        </div>
      </section>
    </aside>

    <!-- 图片灯箱 -->
    <div v-if="forumState.lightbox.visible" class="forum-lightbox" @click="closeLightbox">
      <button class="lightbox-nav prev" @click.stop="stepLightbox(-1)"><i class="fas fa-chevron-left"></i></button>
      <img :src="resolveUrl(forumState.lightbox.urls[forumState.lightbox.index])" alt="" @click.stop>
      <button class="lightbox-nav next" @click.stop="stepLightbox(1)"><i class="fas fa-chevron-right"></i></button>
      <button class="lightbox-close" @click.stop="closeLightbox"><i class="fas fa-xmark"></i></button>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue';

import modal from '@/utils/modal';
import { toast } from '@/utils/chat/config.js';
import request from '@/utils/request.js';
import { useBaseStore } from '@/stores/baseStore';
import {
  getForumPosts,
  getForumPostDetail,
  createForumPost,
  createForumComment,
  toggleForumLike,
  deleteForumPost
} from '@/api/forum.js';
import { forumState, ensureCommentState, resetFeedForTab } from '@/components/forum/forumState.js';

// 文件名保持 Forum.vue（路由契约），组件名用双词规避 vue/multi-word-component-names
defineOptions({ name: 'ForumPage' });

const PAGE_SIZE = 20;
const MAX_IMAGES = 9;

const mobileTabs = [
  { id: 'all', label: '广场' },
  { id: 'friends', label: '好友动态' },
  { id: 'mine', label: '我的空间' }
];

const baseStore = useBaseStore();
const SERVER_URL = baseStore.SERVER_URL || import.meta.env.VITE_SERVER_URL || '';

const composerOpen = ref(false);
const newPostContent = ref('');
const newPostImages = ref([]);
const publishing = ref(false);
const imageInputRef = ref(null);

const myAvatarUrl = computed(() => {
  const url = baseStore.currentUser?.avatarUrl || baseStore.currentUser?.avatar_url || '';
  if (!url || /\.svg$/i.test(url)) return '';
  return resolveUrl(url);
});
const myName = computed(() => baseStore.currentUser?.nickname || '我');
const myInitial = computed(() => (myName.value || 'U').charAt(0).toUpperCase());

const canPublish = computed(() => {
  return !publishing.value
    && newPostContent.value.trim().length > 0
    && newPostContent.value.length <= 5000
    && newPostImages.value.every(img => !img.uploading);
});

// Tab 状态在共享 forumState.activeTab（二级侧栏 ForumSidebar.vue 切换，这里 watch 重新拉 feed）
const barTitle = computed(() => ({
  all: '动态广场',
  friends: '好友动态',
  mine: '我的空间'
}[forumState.activeTab] || '动态广场'));

const emptyHint = computed(() => ({
  all: '这里还没有动态，发一条点亮广场吧',
  friends: '好友们还没发动态，去广场看看或自己发一条吧',
  mine: '你还没有发布过动态，点击上方发布一条吧'
}[forumState.activeTab] || '这里还没有动态'));

// feed 已按 scope 由后端过滤，这里直接展示
const displayedPosts = computed(() => forumState.posts);

function commentState(postId) {
  return ensureCommentState(postId);
}

function isMyPost(post) {
  return String(post.userId) === String(baseStore.currentUser?.id ?? '');
}

function resolveUrl(url) {
  if (!url) return '';
  return /^https?:/i.test(url) ? url : `${SERVER_URL}${url}`;
}

function postAvatarUrl(post) {
  const url = post.avatarUrl || '';
  if (!url || /\.svg$/i.test(url)) return '';
  return resolveUrl(url);
}

function commentAvatarUrl(comment) {
  return postAvatarUrl(comment);
}

function avatarInitial(nickname) {
  return (nickname || 'U').charAt(0).toUpperCase();
}

function imageGridClass(count) {
  if (count === 1) return 1;
  if (count === 2 || count === 4) return 2;
  return 3;
}

function formatTime(value) {
  if (!value) return '';
  const date = new Date(String(value).replace(' ', 'T'));
  if (Number.isNaN(date.getTime())) return value;
  const now = Date.now();
  const diff = now - date.getTime();
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / (60 * 1000))} 分钟前`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / (60 * 60 * 1000))} 小时前`;
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// ---------- feed ----------
async function loadFeed(reset = false) {
  if (forumState.loading) return;
  if (!reset && !forumState.hasMore) return;

  forumState.loading = true;
  forumState.error = null;
  const page = reset ? 1 : forumState.page + 1;
  try {
    const res = await getForumPosts(page, PAGE_SIZE, forumState.activeTab);
    const data = res.data || {};
    const posts = Array.isArray(data.posts) ? data.posts : [];
    if (reset) {
      forumState.posts = posts;
    } else {
      forumState.posts.push(...posts);
    }
    forumState.page = data.page || page;
    forumState.hasMore = !!data.hasMore;
    forumState.loaded = true;
  } catch (err) {
    console.error('加载论坛动态失败:', err);
    forumState.error = '动态加载失败，请稍后重试';
  } finally {
    forumState.loading = false;
  }
}

function handleFeedScroll(e) {
  const el = e.target;
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 120) {
    loadFeed(false);
  }
}

// ---------- 发布 ----------
function pickImages() {
  imageInputRef.value?.click();
}

function handleImageSelect(e) {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  const remain = MAX_IMAGES - newPostImages.value.length;
  if (files.length > remain) {
    toast.error(`最多只能上传 ${MAX_IMAGES} 张图片`);
  }
  for (const file of files.slice(0, remain)) {
    uploadNewPostImage(file);
  }
}

function uploadNewPostImage(file) {
  const item = { key: `${Date.now()}-${Math.random()}`, url: '', uploading: true };
  newPostImages.value.push(item);

  const formData = new FormData();
  formData.append('image', file);
  formData.append('userId', baseStore.currentUser?.id ?? '');

  request.post('/api/upload', formData, { headers: { 'Content-Type': 'multipart/form-data' } })
    .then(res => {
      if (!res.data?.url) throw new Error('上传响应缺少 url');
      item.url = res.data.url;
      item.uploading = false;
    })
    .catch(err => {
      console.error('论坛图片上传失败:', err);
      const idx = newPostImages.value.indexOf(item);
      if (idx !== -1) newPostImages.value.splice(idx, 1);
      toast.error(err.response?.data?.message || '图片上传失败');
    });
}

function removeNewPostImage(idx) {
  newPostImages.value.splice(idx, 1);
}

async function publishPost() {
  if (!canPublish.value) return;
  publishing.value = true;
  try {
    const images = newPostImages.value.map(img => img.url).filter(Boolean);
    const res = await createForumPost(newPostContent.value.trim(), images);
    if (res.data?.post) {
      forumState.posts.unshift(res.data.post);
      newPostContent.value = '';
      newPostImages.value = [];
      composerOpen.value = false;
      toast.success('发布成功');
    }
  } catch (err) {
    console.error('发布动态失败:', err);
    toast.error(err.response?.data?.message || '发布失败，请稍后重试');
  } finally {
    publishing.value = false;
  }
}

// ---------- 点赞 ----------
async function toggleLike(post) {
  try {
    const res = await toggleForumLike(post.id);
    const data = res.data || {};
    post.likedByMe = !!data.liked;
    post.likeCount = typeof data.likeCount === 'number' ? data.likeCount : post.likeCount;
    if (data.liked) {
      forumState.likeBump[post.id] = true;
      setTimeout(() => { delete forumState.likeBump[post.id]; }, 400);
    }
  } catch (err) {
    console.error('点赞失败:', err);
    toast.error(err.response?.data?.message || '点赞失败');
  }
}

// ---------- 评论 ----------
function toggleComments(post) {
  const state = ensureCommentState(post.id);
  state.visible = !state.visible;
  if (state.visible && !state.loaded && !state.loading) {
    loadComments(post, false);
  }
}

async function loadComments(post, force = false) {
  const state = ensureCommentState(post.id);
  if (state.loading) return;
  if (state.loaded && !force) return;

  state.loading = true;
  state.error = null;
  try {
    const res = await getForumPostDetail(post.id);
    const data = res.data || {};
    state.list = Array.isArray(data.comments) ? data.comments : [];
    state.loaded = true;
    if (data.post) {
      post.commentCount = data.post.commentCount ?? post.commentCount;
      post.likeCount = data.post.likeCount ?? post.likeCount;
      post.likedByMe = data.post.likedByMe ?? post.likedByMe;
    }
  } catch (err) {
    console.error('加载评论失败:', err);
    state.error = '评论加载失败';
  } finally {
    state.loading = false;
  }
}

function topLevelComments(postId) {
  const list = commentState(postId).list;
  return list.filter(c => !c.replyToCommentId);
}

function repliesOf(postId, commentId) {
  const list = commentState(postId).list;
  return list.filter(c => c.replyToCommentId === commentId || c.replyToCommentId === String(commentId));
}

function replyTargetName(postId, reply) {
  const list = commentState(postId).list;
  const target = list.find(c => String(c.id) === String(reply.replyToCommentId));
  return target ? (target.nickname || '') : '';
}

function setReplyTo(post, comment) {
  forumState.replyTo[post.id] = comment;
}

function clearReplyTo(post) {
  delete forumState.replyTo[post.id];
}

function canComment(post) {
  const draft = forumState.commentDrafts[post.id] || '';
  return draft.trim().length > 0 && draft.length <= 1000;
}

async function publishComment(post) {
  if (!canComment(post)) return;
  const replyTo = forumState.replyTo[post.id];
  const content = forumState.commentDrafts[post.id].trim();
  try {
    const res = await createForumComment(post.id, content, replyTo ? replyTo.id : null);
    if (res.data?.comment) {
      commentState(post.id).list.push(res.data.comment);
      post.commentCount = (post.commentCount || 0) + 1;
      forumState.commentDrafts[post.id] = '';
      clearReplyTo(post);
    }
  } catch (err) {
    console.error('发表评论失败:', err);
    toast.error(err.response?.data?.message || '评论失败，请稍后重试');
  }
}

// ---------- 删除 ----------
async function confirmDeletePost(post) {
  const confirmed = await modal.confirm('确定要删除这条动态吗？', '删除动态');
  if (!confirmed) return;
  try {
    await deleteForumPost(post.id);
    const idx = forumState.posts.findIndex(p => p.id === post.id);
    if (idx !== -1) forumState.posts.splice(idx, 1);
    delete forumState.comments[post.id];
    toast.success('已删除');
  } catch (err) {
    console.error('删除动态失败:', err);
    toast.error(err.response?.data?.message || '删除失败');
  }
}

// ---------- 灯箱 ----------
function openLightbox(urls, index) {
  forumState.lightbox.urls = urls;
  forumState.lightbox.index = index;
  forumState.lightbox.visible = true;
}

function closeLightbox() {
  forumState.lightbox.visible = false;
}

function stepLightbox(delta) {
  const total = forumState.lightbox.urls.length;
  if (total === 0) return;
  forumState.lightbox.index = (forumState.lightbox.index + delta + total) % total;
}

// 二级侧栏切换 tab 时重置 feed 并重新拉取对应 scope
watch(() => forumState.activeTab, () => {
  resetFeedForTab();
  loadFeed(true);
});

onMounted(() => {
  if (!forumState.loaded && !forumState.loading) {
    loadFeed(true);
  }
});
</script>

<style scoped>
/*
 * 动态页布局：
 * 顶栏 + 居中单列白卡流（max-width 696px）+ 右侧 264px 侧栏；帖子正文缩进对齐昵称；
 * 图片宫格 3 列/4px 间距/发丝边；操作按钮胶囊悬停底色；评论区 border-top 分隔、楼中楼竖线。
 */
.forum-page {
  /* 配色令牌：light 默认，dark 覆盖 */
  --fp-canvas: #f1f5f9;
  --fp-surface: #ffffff;
  --fp-accent: #3b82f6;
  --fp-accent-weak: #93c5fd;
  --fp-text: #1e293b;
  --fp-body: #334155;
  --fp-muted: #64748b;
  --fp-subtle: #94a3b8;
  --fp-border: #e2e8f0;
  --fp-hover: rgba(15, 23, 42, 0.06);
  --fp-field: rgba(15, 23, 42, 0.05);
  --fp-list: #e9eef5;
  --fp-danger: #ef4444;

  display: flex;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background-color: var(--fp-canvas);
  color: var(--fp-text);
}

/* 画布上的一张白面 */
.forum-block {
  min-width: 0;
  border-radius: 12px;
  background: var(--fp-surface);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.06);
}

/* ───────── 主列 ───────── */
.forum-main {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}

.forum-bar {
  display: flex;
  height: 52px;
  flex: none;
  align-items: center;
  gap: 10px;
  padding: 0 22px;
  border-bottom: 1px solid var(--fp-border);
  background: var(--fp-surface);
}

.bar-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.01em;
}

.bar-space {
  min-width: 8px;
  flex: 1;
}

.bar-publish {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: none;
  background: var(--fp-accent);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  padding: 8px 16px;
  border-radius: 8px;
  cursor: pointer;
  transition: background-color 100ms ease;
}

.bar-publish:hover {
  background: #2f74e0;
}

.bar-publish i {
  font-size: 11px;
}

.forum-scroll {
  min-height: 0;
  flex: 1;
  overflow-y: auto;
}

.forum-column {
  display: flex;
  width: 100%;
  max-width: 696px;
  flex-direction: column;
  gap: 10px;
  margin: 0 auto;
  padding: 14px 24px 44px;
}

/* ───────── 发布入口与发布器 ───────── */
.forum-entry {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px 10px 16px;
  border: none;
  text-align: left;
  cursor: pointer;
}

.entry-avatar,
.composer-avatar {
  width: 36px;
  height: 36px;
  flex: none;
  border-radius: 50%;
  object-fit: cover;
}

.entry-avatar-fallback,
.composer-avatar-fallback,
.aside-avatar-fallback,
.reply-avatar-fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--fp-accent);
  color: #fff;
  font-size: 14px;
  font-weight: 600;
}

.entry-field {
  display: flex;
  height: 34px;
  min-width: 0;
  flex: 1;
  align-items: center;
  padding: 0 12px;
  border-radius: 8px;
  background: var(--fp-field);
  color: var(--fp-subtle);
  font-size: 13.5px;
  transition: background-color 100ms ease;
}

.forum-entry:hover .entry-field {
  background: rgba(15, 23, 42, 0.08);
}

.entry-icon {
  flex: none;
  font-size: 17px;
  color: var(--fp-subtle);
  transition: color 100ms ease;
}

.forum-entry:hover .entry-icon {
  color: var(--fp-accent);
}

.forum-composer {
  padding: 12px 14px;
}

.composer-head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.composer-name {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  font-size: 14px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.composer-close {
  display: grid;
  width: 28px;
  height: 28px;
  flex: none;
  place-items: center;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--fp-subtle);
  font-size: 14px;
  cursor: pointer;
}

.composer-close:hover {
  background: var(--fp-hover);
  color: var(--fp-text);
}

.composer-textarea {
  width: 100%;
  margin-top: 8px;
  border: none;
  resize: none;
  outline: none;
  font-size: 14px;
  line-height: 1.7;
  color: var(--fp-text);
  background: transparent;
  font-family: inherit;
}

.composer-textarea::placeholder {
  color: var(--fp-subtle);
}

.composer-images {
  display: grid;
  grid-template-columns: repeat(auto-fill, 84px);
  gap: 6px;
  margin-top: 8px;
}

.composer-thumb {
  position: relative;
  width: 84px;
  height: 84px;
  overflow: hidden;
  border-radius: 6px;
  background: var(--fp-canvas);
  box-shadow: inset 0 0 0 1px var(--fp-border);
}

.composer-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.composer-thumb.uploading img,
.thumb-uploading {
  opacity: 0.6;
}

.thumb-uploading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--fp-muted);
  font-size: 18px;
}

.thumb-remove {
  position: absolute;
  top: 4px;
  right: 4px;
  display: grid;
  width: 20px;
  height: 20px;
  place-items: center;
  border: none;
  border-radius: 50%;
  background: rgba(14, 16, 24, 0.6);
  color: #fff;
  font-size: 11px;
  cursor: pointer;
  padding: 0;
}

.thumb-remove:hover {
  background: rgba(14, 16, 24, 0.82);
}

.thumb-add {
  border: 1px dashed var(--fp-border);
  background: var(--fp-canvas);
  color: var(--fp-subtle);
  font-size: 20px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: none;
}

.thumb-add:hover {
  border-color: var(--fp-accent);
  color: var(--fp-accent);
}

.composer-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 10px;
}

.composer-counter {
  font-size: 12px;
  color: var(--fp-subtle);
  font-variant-numeric: tabular-nums;
}

.composer-publish {
  border: none;
  background: var(--fp-accent);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  padding: 7px 20px;
  border-radius: 8px;
  cursor: pointer;
}

.composer-publish:disabled {
  background: var(--fp-accent-weak);
  cursor: not-allowed;
}

/* ───────── 加载失败兜底 ───────── */
.forum-error {
  padding: 40px 16px;
  text-align: center;
  color: var(--fp-muted);
}

.forum-error i {
  font-size: 28px;
  color: #f59e0b;
  margin-bottom: 10px;
}

.forum-retry {
  border: 1px solid var(--fp-accent);
  background: transparent;
  color: var(--fp-accent);
  border-radius: 8px;
  padding: 5px 16px;
  font-size: 13px;
  cursor: pointer;
}

.forum-retry:hover {
  background: rgba(59, 130, 246, 0.08);
}

/* ───────── 一条动态 ───────── */
.forum-post {
  padding: 14px 16px 6px;
}

.post-head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.post-avatar {
  width: 40px;
  height: 40px;
  flex: none;
  border-radius: 50%;
  object-fit: cover;
}

.post-avatar-fallback {
  font-size: 16px;
}

.post-who {
  min-width: 0;
  flex: 1;
}

.post-name {
  display: block;
  overflow: hidden;
  font-size: 14px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.post-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 6px;
  margin-top: 1px;
  color: var(--fp-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
}

.post-more {
  display: grid;
  width: 30px;
  height: 30px;
  flex: none;
  align-self: flex-start;
  place-items: center;
  margin: -4px -6px 0 0;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--fp-subtle);
  font-size: 14px;
  cursor: pointer;
}

.post-more:hover {
  background: var(--fp-hover);
  color: var(--fp-danger);
}

/* 正文、图片、操作缩进到与昵称对齐 */
.post-body {
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin-top: 6px;
  padding-left: 52px;
}

.post-text {
  margin: 0;
  font-size: 14px;
  line-height: 1.72;
  color: var(--fp-body);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

/* 图片宫格：一张 4:3，两张/四张两列，其余三列；发丝内边 + 悬停压暗 */
.post-images {
  display: grid;
  width: 100%;
  max-width: 402px;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}

.post-images.grid-1 {
  max-width: 300px;
  grid-template-columns: minmax(0, 1fr);
}

.post-images.grid-2 {
  max-width: 266px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.post-image {
  display: block;
  width: 100%;
  height: 100%;
  aspect-ratio: 1;
  object-fit: cover;
  border-radius: 6px;
  background: var(--fp-canvas);
  outline: 1px solid var(--fp-border);
  outline-offset: -1px;
  cursor: zoom-in;
  transition: filter 120ms ease;
}

.post-images.grid-1 .post-image {
  aspect-ratio: 4 / 3;
}

.post-image:hover {
  filter: brightness(0.93);
}

/* 操作按钮 */
.post-actions {
  display: flex;
  gap: 4px;
  margin: 0 0 6px -8px;
}

.post-action {
  display: inline-flex;
  min-width: 58px;
  height: 28px;
  align-items: center;
  gap: 5px;
  padding: 0 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--fp-muted);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background-color 100ms ease, color 100ms ease;
}

.post-action i {
  font-size: 15px;
}

.post-action:hover {
  background: var(--fp-hover);
  color: var(--fp-text);
}

.post-action.is-on,
.post-action.is-on:hover {
  color: var(--fp-accent);
}

.post-action.is-on i {
  filter: drop-shadow(0 0 0.5px var(--fp-accent));
}

.post-action span {
  pointer-events: none;
}

.like-pop {
  animation: like-pop 0.3s ease;
}

.like-bump {
  animation: like-bump 0.35s ease;
}

@keyframes like-pop {
  0% { transform: scale(1); }
  50% { transform: scale(1.35); }
  100% { transform: scale(1); }
}

@keyframes like-bump {
  0% { transform: scale(1); }
  40% { transform: scale(1.6); }
  70% { transform: scale(0.85); }
  100% { transform: scale(1); }
}

/* ───────── 评论区 ───────── */
.post-comments {
  margin-bottom: 10px;
  padding-top: 12px;
  border-top: 1px solid var(--fp-border);
}

.reply-form {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.reply-avatar {
  width: 28px;
  height: 28px;
  flex: none;
  border-radius: 50%;
  object-fit: cover;
}

.reply-avatar-fallback {
  font-size: 12px;
}

.reply-form-main {
  min-width: 0;
  flex: 1;
}

.reply-target {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--fp-accent);
  background: rgba(59, 130, 246, 0.1);
  border-radius: 6px;
  padding: 3px 8px;
  margin-bottom: 6px;
}

.reply-cancel {
  border: none;
  background: transparent;
  color: var(--fp-accent);
  cursor: pointer;
  font-size: 11px;
  padding: 0;
}

.reply-input-row {
  display: flex;
  gap: 8px;
}

.reply-input {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--fp-border);
  border-radius: 8px;
  padding: 7px 10px;
  font-size: 13px;
  outline: none;
  color: var(--fp-text);
  background: var(--fp-surface);
}

.reply-input:focus {
  border-color: var(--fp-accent);
}

.reply-send {
  border: none;
  background: var(--fp-accent);
  color: #fff;
  font-size: 13px;
  border-radius: 8px;
  padding: 0 16px;
  cursor: pointer;
}

.reply-send:disabled {
  background: var(--fp-accent-weak);
  cursor: not-allowed;
}

.comments-loading,
.comments-empty,
.comments-error {
  font-size: 12.5px;
  color: var(--fp-subtle);
  text-align: center;
  padding: 14px 0 4px;
}

.comments-error {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
}

.comment {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding-top: 12px;
}

.comment-avatar {
  width: 32px;
  height: 32px;
  flex: none;
  border-radius: 50%;
  object-fit: cover;
}

.comment-avatar.sm {
  width: 28px;
  height: 28px;
}

.comment-avatar-fallback {
  font-size: 13px;
}

.comment-main {
  min-width: 0;
  flex: 1;
}

.comment-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 6px;
  color: var(--fp-muted);
  font-size: 12px;
}

.comment-name {
  font-weight: 600;
  color: var(--fp-text);
}

.reply-to {
  color: var(--fp-muted);
}

.reply-to em {
  max-width: 180px;
  overflow: hidden;
  color: var(--fp-accent);
  font-style: normal;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.comment-text {
  margin: 2px 0 0;
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--fp-body);
  word-break: break-word;
  white-space: pre-wrap;
}

.comment-foot {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-top: 2px;
  color: var(--fp-subtle);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.comment-reply-btn {
  border: none;
  background: transparent;
  color: var(--fp-muted);
  font-size: 12px;
  cursor: pointer;
  flex-shrink: 0;
  padding: 0;
}

.comment-reply-btn:hover {
  color: var(--fp-accent);
}

/* 楼中楼：左侧一条竖线，不再垫底色 */
.comment-replies {
  margin-top: 4px;
  padding-left: 12px;
  border-left: 2px solid var(--fp-border);
}

.reply-comment {
  padding-top: 10px;
}

/* ───────── 分页状态 ───────── */
.forum-more {
  align-self: center;
  margin-top: 4px;
  border: none;
  background: var(--fp-surface);
  color: var(--fp-muted);
  font-size: 13px;
  padding: 8px 20px;
  border-radius: 8px;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.06);
  cursor: pointer;
}

.forum-more:hover {
  color: var(--fp-accent);
}

.forum-load-more,
.forum-end {
  text-align: center;
  font-size: 13px;
  color: var(--fp-subtle);
  padding: 14px 0;
}

.forum-end.forum-block {
  padding: 40px 16px;
  color: var(--fp-muted);
}

/* ───────── 右侧栏 ───────── */
.forum-aside {
  display: flex;
  width: 264px;
  flex: none;
  flex-direction: column;
  gap: 10px;
  padding: 10px;
  border-left: 1px solid var(--fp-border);
  background: var(--fp-list);
  overflow-y: auto;
}

.aside-card {
  flex: none;
  padding: 14px;
}

.aside-me {
  display: flex;
  align-items: center;
  gap: 12px;
}

.aside-avatar {
  width: 44px;
  height: 44px;
  flex: none;
  border-radius: 50%;
  object-fit: cover;
}

.aside-me-text {
  min-width: 0;
  flex: 1;
}

.aside-me-text strong {
  display: block;
  overflow: hidden;
  font-size: 15px;
  font-weight: 700;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aside-me-text span {
  display: block;
  overflow: hidden;
  color: var(--fp-muted);
  font-size: 12px;
  line-height: 1.55;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aside-cta {
  width: 100%;
  margin-top: 14px;
  border: 1px solid var(--fp-accent);
  background: transparent;
  color: var(--fp-accent);
  font-size: 13px;
  font-weight: 600;
  padding: 7px 0;
  border-radius: 8px;
  cursor: pointer;
  transition: background-color 100ms ease;
}

.aside-cta:hover {
  background: rgba(59, 130, 246, 0.08);
}

.aside-title {
  margin: 0;
  padding-bottom: 6px;
  color: var(--fp-muted);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.09em;
}

.aside-tips {
  color: var(--fp-muted);
  font-size: 12px;
  line-height: 1.8;
}

.aside-tips p {
  margin: 0;
}

/* ───────── 灯箱 ───────── */
.forum-lightbox {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.85);
  z-index: 10000;
  display: flex;
  align-items: center;
  justify-content: center;
}

.forum-lightbox img {
  max-width: 90vw;
  max-height: 90vh;
  object-fit: contain;
}

.lightbox-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  border: none;
  background: rgba(255, 255, 255, 0.15);
  color: #fff;
  font-size: 20px;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  cursor: pointer;
}

.lightbox-nav.prev { left: 16px; }
.lightbox-nav.next { right: 16px; }

.lightbox-close {
  position: absolute;
  top: 16px;
  right: 16px;
  border: none;
  background: rgba(255, 255, 255, 0.15);
  color: #fff;
  font-size: 18px;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  cursor: pointer;
}

/* ───────── 深色模式 ───────── */
body.dark-mode .forum-page {
  --fp-canvas: #0d1117;
  --fp-surface: #161b22;
  --fp-accent: #58a6ff;
  --fp-accent-weak: rgba(88, 166, 255, 0.45);
  --fp-text: #e6edf3;
  --fp-body: #c9d1d9;
  --fp-muted: #8b949e;
  --fp-subtle: #6e7681;
  --fp-border: #30363d;
  --fp-hover: rgba(255, 255, 255, 0.07);
  --fp-field: rgba(255, 255, 255, 0.05);
  --fp-list: #010409;
  --fp-danger: #f85149;
}

body.dark-mode .bar-publish,
body.dark-mode .composer-publish,
body.dark-mode .reply-send {
  color: #0d1117;
}

body.dark-mode .bar-publish:hover {
  background: #79b8ff;
}

body.dark-mode .thumb-add {
  background: #0d1117;
  border-color: var(--fp-border);
  color: var(--fp-muted);
}

body.dark-mode .forum-retry:hover,
body.dark-mode .aside-cta:hover {
  background: rgba(88, 166, 255, 0.1);
}

body.dark-mode .reply-target {
  background: rgba(88, 166, 255, 0.15);
}

body.dark-mode .post-image {
  background: #21262d;
}

body.dark-mode .forum-more {
  background: #161b22;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
}

body.dark-mode .post-more:hover {
  background: rgba(248, 81, 73, 0.15);
}

/* 窄屏降级 tab：默认隐藏，仅移动端显示 */
.forum-mobile-tabs {
  display: none;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid #e5e7eb;
  background: #f9fafb;
}

.forum-mobile-tab {
  flex: 1;
  padding: 7px 4px;
  font-size: 13px;
  color: #6b7280;
  border: none;
  border-radius: 6px;
  background: transparent;
  cursor: pointer;
}

.forum-mobile-tab.active {
  color: #2563eb;
  background: #e8f0fe;
  font-weight: 600;
}

body.dark-mode .forum-mobile-tabs {
  border-color: #30363d;
  background: #161b22;
}

body.dark-mode .forum-mobile-tab {
  color: #94a3b8;
}

body.dark-mode .forum-mobile-tab.active {
  color: #93c5fd;
  background: rgba(59, 130, 246, 0.18);
}

/* ───────── 窄屏（<720px 隐藏侧栏） ───────── */
@media (max-width: 720px) {
  .forum-aside {
    display: none;
  }

  .forum-mobile-tabs {
    display: flex;
  }

  .forum-bar {
    padding: 0 12px;
  }

  .forum-column {
    padding: 10px 12px 40px;
  }

  /* 窄屏取消缩进，正文通栏 */
  .post-body {
    padding-left: 0;
  }

  .post-actions {
    margin-left: 0;
  }
}
</style>
