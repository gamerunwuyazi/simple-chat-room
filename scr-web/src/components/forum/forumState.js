import { reactive } from 'vue';

/**
 * 论坛页面模块级状态：路由切走再切回不整页重刷，
 * feed / 评论按动态 ID 独立缓存。
 */
export const forumState = reactive({
  // 当前视图：'all' 动态广场 / 'friends' 好友动态 / 'mine' 我的空间
  // 提到共享状态，二级侧栏与页面通过它联动（tab 点击在 ForumSidebar.vue）
  activeTab: 'all',

  // feed
  posts: [],
  page: 0,
  hasMore: true,
  loading: false,
  loaded: false,
  error: null,

  // 评论：postId -> { visible, loading, error, loaded, list }
  comments: {},

  // 评论草稿与楼中楼回复目标：postId -> 文本 / 评论对象
  commentDrafts: {},
  replyTo: {},

  // 点赞心形动画：postId -> true（动画一拍后清除）
  likeBump: {},

  // 图片预览灯箱
  lightbox: { visible: false, urls: [], index: 0 }
});

export function resetForumState() {
  forumState.posts = [];
  forumState.page = 0;
  forumState.hasMore = true;
  forumState.loading = false;
  forumState.loaded = false;
  forumState.error = null;
  forumState.comments = {};
  forumState.commentDrafts = {};
  forumState.replyTo = {};
  forumState.likeBump = {};
  forumState.lightbox = { visible: false, urls: [], index: 0 };
}

/**
 * 切换 tab 时只重置 feed，保留评论/草稿缓存。
 * activeTab 由调用方先设置好，这里不改动它。
 */
export function resetFeedForTab() {
  forumState.posts = [];
  forumState.page = 0;
  forumState.hasMore = true;
  forumState.loading = false;
  forumState.loaded = false;
  forumState.error = null;
}

export function ensureCommentState(postId) {
  if (!forumState.comments[postId]) {
    forumState.comments[postId] = { visible: false, loading: false, error: null, loaded: false, list: [] };
  }
  return forumState.comments[postId];
}
