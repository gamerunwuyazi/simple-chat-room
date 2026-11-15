// 论坛（动态）服务：动态/评论/点赞
// 性能口径：feed 一条 SQL JOIN users 拿昵称头像，likedByMe 用 LEFT JOIN 限定当前用户；
// like_count/comment_count 冗余列在事务内维护，列表页零聚合查询。
import { pool } from '../models/database.js';
import { checkRateLimit } from '../middleware/auth.js';

const POST_CONTENT_MAX = 5000;
const COMMENT_CONTENT_MAX = 1000;
const IMAGES_MAX = 9;
const IMAGE_URL_MAX = 500;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;

function sanitizeContent(raw) {
  if (typeof raw !== 'string') return null;
  // 去掉 NUL 字符与首尾空白；内容渲染安全由前端按纯文本处理
  const cleaned = raw.replace(/\0/g, '').trim();
  if (cleaned.length < 1 || cleaned.length > POST_CONTENT_MAX) return null;
  return cleaned;
}

function sanitizeImages(raw) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) return undefined; // undefined=参数非法
  if (raw.length > IMAGES_MAX) return undefined;
  const urls = [];
  for (const item of raw) {
    if (typeof item !== 'string') return undefined;
    const url = item.trim();
    if (url.length < 1 || url.length > IMAGE_URL_MAX) return undefined;
    urls.push(url);
  }
  return urls;
}

function parseImagesColumn(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch (err) {
    return null;
  }
}

function formatPost(row) {
  return {
    id: row.id,
    userId: row.user_id,
    nickname: row.nickname,
    avatarUrl: row.avatar_url,
    content: row.content,
    images: parseImagesColumn(row.images),
    likeCount: row.like_count,
    commentCount: row.comment_count,
    likedByMe: row.liked_by_me === 1 || row.liked_by_me === true,
    createdAt: row.created_at
  };
}

function formatComment(row) {
  return {
    id: row.id,
    userId: row.user_id,
    nickname: row.nickname,
    avatarUrl: row.avatar_url,
    content: row.content,
    replyToCommentId: row.reply_to_comment_id,
    createdAt: row.created_at
  };
}

// GET /api/forum/posts?page=1&pageSize=20
export async function getPosts(req, res) {
  try {
    const userId = parseInt(req.userId, 10);

    let page = parseInt(req.query.page, 10);
    if (isNaN(page) || page < 1) page = 1;
    let pageSize = parseInt(req.query.pageSize, 10);
    if (isNaN(pageSize) || pageSize < 1) pageSize = DEFAULT_PAGE_SIZE;
    pageSize = Math.min(pageSize, MAX_PAGE_SIZE);
    const offset = (page - 1) * pageSize;

    // scope：all(默认广场) / friends(好友+自己) / mine(仅自己)，按 SQL 过滤避免前端分页串数据
    let scopeFilter = '';
    const params = [userId];
    if (req.query.scope === 'friends') {
      scopeFilter = `AND (p.user_id = ? OR p.user_id IN (
        SELECT friend_id FROM scr_friends WHERE user_id = ? AND status IN (1, 0, 4, 5, 6, 10, 11)
      ))`;
      params.push(userId, userId);
    } else if (req.query.scope === 'mine') {
      scopeFilter = 'AND p.user_id = ?';
      params.push(userId);
    }

    const [rows] = await pool.query(
      `SELECT p.id, p.user_id, u.nickname, u.avatar_url, p.content, p.images,
              p.like_count, p.comment_count, p.created_at,
              (l.id IS NOT NULL) AS liked_by_me
       FROM scr_forum_posts p
       JOIN scr_users u ON u.id = p.user_id
       LEFT JOIN scr_forum_likes l ON l.post_id = p.id AND l.user_id = ?
       WHERE p.deleted_at IS NULL ${scopeFilter}
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    );

    res.json({
      status: 'success',
      posts: rows.map(formatPost),
      page,
      pageSize,
      hasMore: rows.length === pageSize
    });
  } catch (err) {
    console.error('获取论坛动态列表失败:', err.message);
    res.status(500).json({ status: 'error', message: '获取论坛动态列表失败' });
  }
}

// POST /api/forum/posts  body {content, images?}
export async function createPost(req, res) {
  try {
    const userId = parseInt(req.userId, 10);
    const { content, images } = req.body || {};

    const rateLimitResult = await checkRateLimit(userId);
    if (!rateLimitResult.allowed) {
      return res.status(429).json({
        status: 'error',
        message: `操作过于频繁，请${rateLimitResult.retryAfter}秒后再试`,
        retryAfter: rateLimitResult.retryAfter
      });
    }

    const cleanContent = sanitizeContent(content);
    if (cleanContent === null) {
      return res.status(400).json({ status: 'error', message: '动态内容必须为 1~5000 字符' });
    }

    const cleanImages = sanitizeImages(images);
    if (cleanImages === undefined) {
      return res.status(400).json({ status: 'error', message: '图片参数非法（最多9张）' });
    }

    const [result] = await pool.execute(
      'INSERT INTO scr_forum_posts (user_id, content, images) VALUES (?, ?, ?)',
      [userId, cleanContent, cleanImages ? JSON.stringify(cleanImages) : null]
    );

    const [rows] = await pool.query(
      `SELECT p.id, p.user_id, u.nickname, u.avatar_url, p.content, p.images,
              p.like_count, p.comment_count, p.created_at,
              0 AS liked_by_me
       FROM scr_forum_posts p
       JOIN scr_users u ON u.id = p.user_id
       WHERE p.id = ?`,
      [result.insertId]
    );

    res.json({ status: 'success', post: formatPost(rows[0]) });
  } catch (err) {
    console.error('发布论坛动态失败:', err.message);
    res.status(500).json({ status: 'error', message: '发布论坛动态失败' });
  }
}

// GET /api/forum/posts/:id
export async function getPostDetail(req, res) {
  try {
    const userId = parseInt(req.userId, 10);
    const postId = parseInt(req.params.id, 10);
    if (isNaN(postId) || postId <= 0) {
      return res.status(400).json({ status: 'error', message: '参数错误：动态ID非法' });
    }

    const [postRows] = await pool.query(
      `SELECT p.id, p.user_id, u.nickname, u.avatar_url, p.content, p.images,
              p.like_count, p.comment_count, p.created_at,
              (l.id IS NOT NULL) AS liked_by_me
       FROM scr_forum_posts p
       JOIN scr_users u ON u.id = p.user_id
       LEFT JOIN scr_forum_likes l ON l.post_id = p.id AND l.user_id = ?
       WHERE p.id = ? AND p.deleted_at IS NULL`,
      [userId, postId]
    );

    if (postRows.length === 0) {
      return res.status(404).json({ status: 'error', message: '动态不存在或已删除' });
    }

    const [commentRows] = await pool.query(
      `SELECT c.id, c.user_id, u.nickname, u.avatar_url, c.content, c.reply_to_comment_id, c.created_at
       FROM scr_forum_comments c
       JOIN scr_users u ON u.id = c.user_id
       WHERE c.post_id = ? AND c.deleted_at IS NULL
       ORDER BY c.created_at ASC, c.id ASC`,
      [postId]
    );

    res.json({
      status: 'success',
      post: formatPost(postRows[0]),
      comments: commentRows.map(formatComment)
    });
  } catch (err) {
    console.error('获取论坛动态详情失败:', err.message);
    res.status(500).json({ status: 'error', message: '获取论坛动态详情失败' });
  }
}

// POST /api/forum/posts/:id/comments  body {content, replyToCommentId?}
export async function addComment(req, res) {
  const conn = await pool.getConnection();
  try {
    const userId = parseInt(req.userId, 10);
    const postId = parseInt(req.params.id, 10);
    if (isNaN(postId) || postId <= 0) {
      conn.release();
      return res.status(400).json({ status: 'error', message: '参数错误：动态ID非法' });
    }

    const rateLimitResult = await checkRateLimit(userId);
    if (!rateLimitResult.allowed) {
      conn.release();
      return res.status(429).json({
        status: 'error',
        message: `操作过于频繁，请${rateLimitResult.retryAfter}秒后再试`,
        retryAfter: rateLimitResult.retryAfter
      });
    }

    const { content, replyToCommentId } = req.body || {};
    const cleanContent = typeof content === 'string' ? content.replace(/\0/g, '').trim() : '';
    if (cleanContent.length < 1 || cleanContent.length > COMMENT_CONTENT_MAX) {
      conn.release();
      return res.status(400).json({ status: 'error', message: '评论内容必须为 1~1000 字符' });
    }

    await conn.beginTransaction();

    const [postRows] = await conn.execute(
      'SELECT id FROM scr_forum_posts WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [postId]
    );
    if (postRows.length === 0) {
      await conn.rollback();
      conn.release();
      return res.status(404).json({ status: 'error', message: '动态不存在或已删除' });
    }

    let normalizedReplyTo = null;
    if (replyToCommentId !== undefined && replyToCommentId !== null) {
      const replyTo = parseInt(replyToCommentId, 10);
      if (isNaN(replyTo) || replyTo <= 0) {
        await conn.rollback();
        conn.release();
        return res.status(400).json({ status: 'error', message: '参数错误：回复评论ID非法' });
      }
      const [replyRows] = await conn.execute(
        'SELECT id FROM scr_forum_comments WHERE id = ? AND post_id = ? AND deleted_at IS NULL',
        [replyTo, postId]
      );
      if (replyRows.length === 0) {
        await conn.rollback();
        conn.release();
        return res.status(404).json({ status: 'error', message: '回复的评论不存在' });
      }
      normalizedReplyTo = replyTo;
    }

    const [insertResult] = await conn.execute(
      'INSERT INTO scr_forum_comments (post_id, user_id, content, reply_to_comment_id) VALUES (?, ?, ?, ?)',
      [postId, userId, cleanContent, normalizedReplyTo]
    );
    await conn.execute(
      'UPDATE scr_forum_posts SET comment_count = comment_count + 1 WHERE id = ?',
      [postId]
    );

    await conn.commit();

    const [commentRows] = await pool.query(
      `SELECT c.id, c.user_id, u.nickname, u.avatar_url, c.content, c.reply_to_comment_id, c.created_at
       FROM scr_forum_comments c
       JOIN scr_users u ON u.id = c.user_id
       WHERE c.id = ?`,
      [insertResult.insertId]
    );

    res.json({ status: 'success', comment: formatComment(commentRows[0]) });
  } catch (err) {
    try { await conn.rollback(); } catch (e) { /* ignore */ }
    console.error('发表论坛评论失败:', err.message);
    res.status(500).json({ status: 'error', message: '发表论坛评论失败' });
  } finally {
    conn.release();
  }
}

// POST /api/forum/posts/:id/like —— toggle
export async function toggleLike(req, res) {
  const conn = await pool.getConnection();
  try {
    const userId = parseInt(req.userId, 10);
    const postId = parseInt(req.params.id, 10);
    if (isNaN(postId) || postId <= 0) {
      conn.release();
      return res.status(400).json({ status: 'error', message: '参数错误：动态ID非法' });
    }

    const rateLimitResult = await checkRateLimit(userId);
    if (!rateLimitResult.allowed) {
      conn.release();
      return res.status(429).json({
        status: 'error',
        message: `操作过于频繁，请${rateLimitResult.retryAfter}秒后再试`,
        retryAfter: rateLimitResult.retryAfter
      });
    }

    await conn.beginTransaction();

    const [postRows] = await conn.execute(
      'SELECT id, like_count FROM scr_forum_posts WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [postId]
    );
    if (postRows.length === 0) {
      await conn.rollback();
      conn.release();
      return res.status(404).json({ status: 'error', message: '动态不存在或已删除' });
    }

    let liked;
    let likeCount;
    const [likeRows] = await conn.execute(
      'SELECT id FROM scr_forum_likes WHERE post_id = ? AND user_id = ?',
      [postId, userId]
    );

    if (likeRows.length > 0) {
      await conn.execute('DELETE FROM scr_forum_likes WHERE id = ?', [likeRows[0].id]);
      // 冗余计数不为负：并发下限 遇 GREATEST 兜底
      await conn.execute(
        'UPDATE scr_forum_posts SET like_count = GREATEST(like_count - 1, 0) WHERE id = ?',
        [postId]
      );
      liked = false;
    } else {
      try {
        await conn.execute(
          'INSERT INTO scr_forum_likes (post_id, user_id) VALUES (?, ?)',
          [postId, userId]
        );
      } catch (insertErr) {
        // 并发 toggle 撞唯一索引：视为已点赞，按取消处理本次请求
        if (insertErr.code === 'ER_DUP_ENTRY') {
          await conn.rollback();
          conn.release();
          const [current] = await pool.execute(
            'SELECT like_count FROM scr_forum_posts WHERE id = ?',
            [postId]
          );
          return res.json({ status: 'success', liked: true, likeCount: current[0]?.like_count ?? 0 });
        }
        throw insertErr;
      }
      await conn.execute(
        'UPDATE scr_forum_posts SET like_count = like_count + 1 WHERE id = ?',
        [postId]
      );
      liked = true;
    }

    const [updated] = await conn.execute(
      'SELECT like_count FROM scr_forum_posts WHERE id = ?',
      [postId]
    );
    likeCount = updated[0].like_count;

    await conn.commit();

    res.json({ status: 'success', liked, likeCount });
  } catch (err) {
    try { await conn.rollback(); } catch (e) { /* ignore */ }
    console.error('论坛点赞操作失败:', err.message);
    res.status(500).json({ status: 'error', message: '论坛点赞操作失败' });
  } finally {
    conn.release();
  }
}

// DELETE /api/forum/posts/:id —— 仅本人，软删
export async function deletePost(req, res) {
  try {
    const userId = parseInt(req.userId, 10);
    const postId = parseInt(req.params.id, 10);
    if (isNaN(postId) || postId <= 0) {
      return res.status(400).json({ status: 'error', message: '参数错误：动态ID非法' });
    }

    const [postRows] = await pool.execute(
      'SELECT id, user_id, deleted_at FROM scr_forum_posts WHERE id = ?',
      [postId]
    );
    if (postRows.length === 0 || postRows[0].deleted_at !== null) {
      return res.status(404).json({ status: 'error', message: '动态不存在或已删除' });
    }

    if (parseInt(postRows[0].user_id, 10) !== userId) {
      return res.status(403).json({ status: 'error', message: '只能删除自己的动态' });
    }

    await pool.execute(
      'UPDATE scr_forum_posts SET deleted_at = NOW() WHERE id = ?',
      [postId]
    );

    res.json({ status: 'success', message: '动态已删除' });
  } catch (err) {
    console.error('删除论坛动态失败:', err.message);
    res.status(500).json({ status: 'error', message: '删除论坛动态失败' });
  }
}
