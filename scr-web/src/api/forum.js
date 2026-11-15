import request from '@/utils/request.js';

/**
 * 论坛（动态）REST API —— 契约见 other/big-update-contract.md §4
 * 鉴权头由 request.js 拦截器统一补充（user-id + session-token）
 */

/**
 * 动态 feed 分页
 * @param {number} page 从 1 开始
 * @param {number} pageSize 默认 20
 * @param {string} scope 视图：'all'(默认广场) / 'friends'(好友动态) / 'mine'(我的空间)
 */
export function getForumPosts(page = 1, pageSize = 20, scope = 'all') {
  const params = { page, pageSize };
  if (scope && scope !== 'all') params.scope = scope;
  return request.get('/api/forum/posts', { params });
}

/**
 * 动态详情（含全量评论，评论按 created_at ASC）
 */
export function getForumPostDetail(postId) {
  return request.get(`/api/forum/posts/${postId}`);
}

/**
 * 发布动态
 * @param {string} content 1..5000
 * @param {string[]} images 图片 url 数组，最多 9 张
 */
export function createForumPost(content, images = []) {
  return request.post('/api/forum/posts', { content, images });
}

/**
 * 发表评论（replyToCommentId 为楼中楼回复目标评论 id）
 */
export function createForumComment(postId, content, replyToCommentId = null) {
  return request.post(`/api/forum/posts/${postId}/comments`, { content, replyToCommentId });
}

/**
 * 点赞 toggle，返回 { status, liked, likeCount }
 */
export function toggleForumLike(postId) {
  return request.post(`/api/forum/posts/${postId}/like`);
}

/**
 * 删除自己的动态（软删，仅本人）
 */
export function deleteForumPost(postId) {
  return request.delete(`/api/forum/posts/${postId}`);
}
