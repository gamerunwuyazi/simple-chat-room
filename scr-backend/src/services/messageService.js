import { pool, redisClient } from '../models/database.js';
import { filterMessageFields } from '../utils/messageFilters.js';
import { checkRateLimit } from '../middleware/auth.js';
import { validateMessageContent } from '../utils/validators.js';
import { messageConfig } from '../config/index.js';
import { runMessageTask } from '../workers/messageWorkerClient.js';

let io = null;
let broadcastProducer = null;

export function setSocketDependencies(socketIo, getOnlineUsersFn, authUserFn, producer) {
  io = socketIo;
  broadcastProducer = producer;
}

async function isGroupAdmin(groupId, userId) {
  try {
    const [groups] = await pool.execute(
      'SELECT creator_id FROM scr_groups WHERE id = ? AND deleted_at IS NULL',
      [groupId]
    );
    if (groups.length === 0) return false;

    const isOwner = parseInt(groups[0].creator_id) === parseInt(userId);
    if (isOwner) return true;

    const [members] = await pool.execute(
      'SELECT is_admin FROM scr_group_members WHERE group_id = ? AND user_id = ? AND deleted_at IS NULL',
      [groupId, userId]
    );

    return members.length > 0 && members[0].is_admin === 1;
  } catch (err) {
    console.error('检查群管理员身份失败:', err.message);
    return false;
  }
}

export async function getGlobalMessages(limit = 50, olderThan = null, userId = null) {
  try {
    return await runMessageTask('getGlobalMessages', { limit, olderThan, userId });
  } catch (err) {
    console.error('❌ 全局消息 Worker 任务失败，回退主线程逻辑:', err.message);
  }
  try {
    let query = 'SELECT m.id, m.user_id as userId, u.nickname, u.avatar_url as avatarUrl,'
      + 'm.content, m.at_userid, m.message_type as messageType, m.group_id as groupId, m.timestamp'
      + ' FROM scr_messages m'
      + ' JOIN scr_users u ON m.user_id = u.id'
      + ' WHERE m.group_id IS NULL';

    const params = [];

    let safeLimit = 20;
    try {
      safeLimit = parseInt(limit);
      if (isNaN(safeLimit) || safeLimit <= 0) {
        safeLimit = 20;
      }
    } catch (e) {
      safeLimit = 20;
    }

    const isOlderThanValid = olderThan !== null && olderThan !== undefined && olderThan !== '' && olderThan !== 0 && String(olderThan).trim() !== '';

    if (isOlderThanValid) {
      let safeOlderThan = 0;
      try {
        safeOlderThan = parseInt(olderThan);
        if (!isNaN(safeOlderThan)) {
          query += ' AND m.id < ?';
          params.push(safeOlderThan);
        }
      } catch (e) {
        // 解析失败，使用默认值0
      }
    }

    query += ' ORDER BY m.timestamp DESC, m.id DESC LIMIT ?';
    params.push(safeLimit);

    const [messages] = await pool.query(query, params);

    let readMaxId = 0;
    if (userId) {
      const readKey = `scr:read:global:${parseInt(userId)}`;
      const readValue = await redisClient.get(readKey);
      readMaxId = readValue ? parseInt(readValue) : 0;
    }

    const processedMessages = messages.map(msg => {
      let atUserIds = null;
      if (msg.at_userid) {
        try {
          const parsed = JSON.parse(msg.at_userid);
          if (Array.isArray(parsed)) {
            atUserIds = parsed.filter(id => id !== null && id !== undefined && id !== '' && !isNaN(Number(id))).map(id => Number(id));
            if (atUserIds.length === 0) atUserIds = null;
          }
        } catch (e) {
          atUserIds = null;
        }
      }
      const baseMessage = {
        id: msg.id,
        userId: msg.userId,
        nickname: msg.nickname,
        avatarUrl: msg.avatarUrl,
        content: msg.content,
        at_userid: atUserIds,
        // 实时推送用的是驼峰 atUserid，历史接口两种键都返回，
        // 否则前端刷新后拿到的历史消息没有 @ 名单（@我 气泡标识会消失）
        atUserid: atUserIds,
        messageType: msg.messageType,
        groupId: msg.groupId !== null && msg.groupId !== undefined ? parseInt(msg.groupId) : null,
        timestamp: msg.timestamp,
        isRead: userId ? (msg.id <= readMaxId || String(msg.userId) === String(userId)) : false
      };

      if (msg.groupNickname) {
        baseMessage.groupNickname = msg.groupNickname;
      }

      if (msg.messageType === 101) {
        const recallMessageId = String(msg.content || '').trim();
        if (recallMessageId && !isNaN(Number(recallMessageId))) {
          baseMessage.content = recallMessageId;
        }
      }

      if (msg.messageType === 1 && msg.content) {
        try {
          const contentData = JSON.parse(msg.content);
          if (contentData.url) {
            baseMessage.imageUrl = contentData.url;
          }
        } catch (error) {
          console.error(`解析图片消息失败: 消息ID=${msg.id}, 错误=${error.message}`);
        }
      }

      return baseMessage;
    });

    return processedMessages.reverse();
  } catch (err) {
    console.error('获取全局消息失败:', err.message);
    return [];
  }
}

export async function getGroupMessages(groupId, limit = 50, olderThan = null, userId = null) {
  try {
    return await runMessageTask('getGroupMessages', { groupId, limit, olderThan, userId });
  } catch (err) {
    console.error('❌ 群组消息 Worker 任务失败，回退主线程逻辑:', err.message);
  }
  try {
    let safeGroupId = 0;
    try {
      safeGroupId = parseInt(groupId);
      if (isNaN(safeGroupId)) {
        return [];
      }
    } catch (e) {
      return [];
    }

    let safeLimit = 20;
    try {
      safeLimit = parseInt(limit);
      if (isNaN(safeLimit) || safeLimit <= 0) {
        safeLimit = 20;
      }
    } catch (e) {
      safeLimit = 20;
    }

    let query = 'SELECT m.id, m.user_id as userId, u.nickname, u.avatar_url as avatarUrl,'
      + 'm.content, m.at_userid, m.message_type as messageType, m.group_id as groupId, m.timestamp,'
      + 'gm.group_nickname as groupNickname'
      + ' FROM scr_messages m'
      + ' JOIN scr_users u ON m.user_id = u.id'
      + ' LEFT JOIN scr_group_members gm ON m.user_id = gm.user_id AND m.group_id = gm.group_id AND gm.deleted_at IS NULL'
      + ' WHERE m.group_id = ?';
    const params = [safeGroupId];

    const isOlderThanValid = olderThan !== null && olderThan !== undefined && olderThan !== '' && olderThan !== 0 && String(olderThan).trim() !== '';
    if (isOlderThanValid) {
      let safeOlderThan = 0;
      try {
        safeOlderThan = parseInt(olderThan);
        if (!isNaN(safeOlderThan)) {
          query += ' AND m.id < ?';
          params.push(safeOlderThan);
        }
      } catch (e) {
        // 解析失败，使用默认值0
      }
    }

    query += ' ORDER BY m.timestamp DESC, m.id DESC LIMIT ?';
    params.push(safeLimit);

    const [messages] = await pool.query(query, params);

    let readMaxId = 0;
    let isGroupDisturb = false;
    if (userId) {
      // 检查用户是否对该群组设置了免打扰
      try {
        const [memberRows] = await pool.execute(
          'SELECT is_disturb FROM scr_group_members WHERE group_id = ? AND user_id = ? AND deleted_at IS NULL',
          [safeGroupId, parseInt(userId)]
        );
        if (memberRows.length > 0 && memberRows[0].is_disturb === 1) {
          isGroupDisturb = true;
        }
      } catch (e) {
        console.error('检查群组免打扰状态失败:', e.message);
      }

      if (!isGroupDisturb) {
        const readKey = `scr:read:group:${safeGroupId}:${parseInt(userId)}`;
        const readValue = await redisClient.get(readKey);
        readMaxId = readValue ? parseInt(readValue) : 0;
      }
    }

    const processedMessages = messages.map(msg => {
      let atUserIds = null;
      if (msg.at_userid) {
        try {
          const parsed = JSON.parse(msg.at_userid);
          if (Array.isArray(parsed)) {
            atUserIds = parsed.filter(id => id !== null && id !== undefined && id !== '' && !isNaN(Number(id))).map(id => Number(id));
            if (atUserIds.length === 0) atUserIds = null;
          }
        } catch (e) {
          atUserIds = null;
        }
      }
      const baseMessage = {
        id: msg.id,
        userId: msg.userId,
        nickname: msg.nickname,
        avatarUrl: msg.avatarUrl,
        content: msg.content,
        at_userid: atUserIds,
        // 实时推送用的是驼峰 atUserid，历史接口两种键都返回，
        // 否则前端刷新后拿到的历史消息没有 @ 名单（@我 气泡标识会消失）
        atUserid: atUserIds,
        messageType: msg.messageType,
        groupId: msg.groupId !== null && msg.groupId !== undefined ? parseInt(msg.groupId) : null,
        timestamp: msg.timestamp,
        isRead: userId ? (msg.id <= readMaxId || String(msg.userId) === String(userId)) : false
      };

      if (msg.groupNickname) {
        baseMessage.groupNickname = msg.groupNickname;
      }

      if (msg.messageType === 101) {
        try {
          const parsed = JSON.parse(msg.content);
          if (parsed && parsed.id) {
            baseMessage.content = msg.content;
          }
        } catch (e) {
          const recallMessageId = String(msg.content || '').trim();
          if (recallMessageId && !isNaN(Number(recallMessageId))) {
            baseMessage.content = JSON.stringify({
              id: Number(recallMessageId),
              nickname: { [msg.userId]: msg.groupNickname || msg.nickname || '用户' }
            });
          }
        }
      }

      if (msg.messageType === 1 && msg.content) {
        try {
          const contentData = JSON.parse(msg.content);
          if (contentData.url) {
            baseMessage.imageUrl = contentData.url;
          }
        } catch (error) {
          console.error(`解析图片消息失败: 消息ID=${msg.id}, 错误=${error.message}`);
        }
      }

      // 免打扰群组：强制所有消息已读
      if (isGroupDisturb) {
        baseMessage.isRead = true;
      }

      return baseMessage;
    });

    return processedMessages.reverse();
  } catch (err) {
    console.error('获取群组消息失败:', err.message);
    return [];
  }
}

export async function sendMessage(req, res) {
  try {
    const { content, groupId, at_userid } = req.body;
    const userId = req.userId;

    const rateLimitResult = await checkRateLimit(userId);
    if (!rateLimitResult.allowed) {
      return res.status(429).json({ 
        status: 'error', 
        message: `发送消息过于频繁，请${rateLimitResult.retryAfter}秒后再试`,
        code: 'RATE_LIMIT_EXCEEDED',
        retryAfter: rateLimitResult.retryAfter
      });
    }

    if (!validateMessageContent(content)) {
      console.error('❌ 消息内容格式错误或超过 10000 字符限制');
      return res.status(400).json({ status: 'error', message: '消息内容格式错误或超过 10000 字符限制' });
    }

    const [users] = await pool.execute(
        'SELECT id, nickname, avatar_url FROM scr_users WHERE id = ?',
        [userId]
    );

    if (users.length === 0) {
      console.error('❌ 用户不存在:', userId);
      return res.status(404).json({ status: 'error', message: '用户不存在' });
    }

    const user = users[0];

    const [result] = await pool.execute(
        'INSERT INTO scr_messages (user_id, content, at_userid, group_id, timestamp) VALUES (?, ?, ?, ?, NOW())',
        [userId, content, at_userid ? JSON.stringify(at_userid) : null, groupId || null]
    );

    // 同步"范围内最新消息ID"缓存，供 clear-group/global-unread 使用
    if (redisClient) {
      if (groupId) {
        redisClient.set(`scr:max_msg_id:group:${parseInt(groupId)}`, String(result.insertId)).catch(() => {});
      } else {
        redisClient.set('scr:max_msg_id:global', String(result.insertId)).catch(() => {});
      }
    }

    const rawMessage = {
      id: result.insertId,
      userId,
      nickname: user.nickname,
      avatarUrl: user.avatar_url,
      content: content,
      atUserid: at_userid,
      messageType: 0,
      groupId: groupId || null,
      timestamp: new Date()
    };

    const messageTypeStr = groupId ? 'group' : 'public';
    const newMessage = filterMessageFields(rawMessage, messageTypeStr);

    if (groupId) {
      broadcastProducer?.enqueue(`group_${groupId}`, 'message-received', newMessage);
      
    } else {
      // 公共聊天消息广播给所有已认证用户（走 Redis Streams 扇出路径，集群安全）
      broadcastProducer?.enqueue('authenticated_users', 'message-received', newMessage);
    }

    res.json({
      status: 'success',
      messageId: result.insertId,
      message: '消息发送成功'
    });

  } catch (err) {
    console.error('❌ HTTP保存消息失败:', err.message);
    res.status(500).json({ status: 'error', message: '发送消息失败' });
  }
}

export async function getOfflineMessages(req, res) {
  try {
    const userId = req.userId;
    const publicAndGroupMinId = req.query.publicAndGroupMinId ? parseInt(req.query.publicAndGroupMinId) : 0;
    const privateMinId = req.query.privateMinId ? parseInt(req.query.privateMinId) : 0;

    try {
      const result = await runMessageTask('getOfflineMessages', { userId, publicAndGroupMinId, privateMinId });
      return res.json({ status: 'success', ...result });
    } catch (err) {
      console.error('❌ 离线消息 Worker 任务失败，回退主线程逻辑:', err.message);
    }

    const threeMonthsAgo = new Date();
    threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
    
    const publicLimit = messageConfig.offlineLimits.public;
    const [publicMessages] = await pool.query(`
      SELECT 
        m.id, 
        m.user_id as userId, 
        u.nickname, 
        u.avatar_url as avatarUrl, 
        m.content, 
        m.at_userid as atUserid,
        m.message_type as messageType, 
        m.timestamp,
        'public' as type
      FROM scr_messages m 
      JOIN scr_users u ON m.user_id = u.id 
      WHERE m.group_id IS NULL 
        AND m.timestamp >= ?
        AND m.id > ?
      ORDER BY m.timestamp DESC, m.id DESC
      LIMIT ?
    `, [threeMonthsAgo, publicAndGroupMinId, publicLimit]);
    
    const [allMemberRecords] = await pool.execute(`
      SELECT group_id, joined_at, deleted_at FROM scr_group_members WHERE user_id = ?
    `, [userId]);
    
    const groupRecordsMap = new Map();
    for (const record of allMemberRecords) {
      const groupId = record.group_id;
      if (!groupRecordsMap.has(groupId)) {
        groupRecordsMap.set(groupId, []);
      }
      groupRecordsMap.get(groupId).push(record);
    }
    
    let groupMessages = [];
    if (groupRecordsMap.size > 0) {
      for (const [groupId, records] of groupRecordsMap) {
        const timeConditions = [];
        const params = [groupId, threeMonthsAgo, publicAndGroupMinId];
        
        for (const record of records) {
          if (record.deleted_at) {
            timeConditions.push(`(m.timestamp >= ? AND m.timestamp <= ?)`);
            params.push(record.joined_at, record.deleted_at);
          } else {
            timeConditions.push(`m.timestamp >= ?`);
            params.push(record.joined_at);
          }
        }
        
        const timeCondition = timeConditions.join(' OR ');
        
        const groupLimit = messageConfig.offlineLimits.group;
        params.push(groupLimit);
        
        const [groupMsgs] = await pool.query(`
          SELECT 
            m.id, 
            m.user_id as userId, 
            u.nickname, 
            u.avatar_url as avatarUrl, 
            m.content, 
            m.at_userid as atUserid,
            m.message_type as messageType, 
            m.timestamp,
            'group' as type,
            m.group_id as groupId,
            g.name as groupName,
            g.deleted_at as groupDeletedAt,
            gm.group_nickname as groupNickname
          FROM scr_messages m 
          JOIN scr_users u ON m.user_id = u.id 
          JOIN scr_groups g ON m.group_id = g.id
          LEFT JOIN scr_group_members gm ON m.user_id = gm.user_id AND m.group_id = gm.group_id AND gm.deleted_at IS NULL
          WHERE m.group_id = ?
            AND m.timestamp >= ?
            AND m.id > ?
            AND (${timeCondition})
          ORDER BY m.timestamp DESC, m.id DESC
          LIMIT ?
        `, params);
        
        groupMessages = groupMessages.concat(groupMsgs);
      }
      
      groupMessages.sort((a, b) => {
        if (b.timestamp !== a.timestamp) {
          return new Date(b.timestamp) - new Date(a.timestamp);
        }
        return b.id - a.id;
      });
      
      if (groupMessages.length > 8000) {
        groupMessages = groupMessages.slice(0, 8000);
      }
    }
    
    const privateLimit = messageConfig.offlineLimits.private;
    // 文件传输助手（自聊）：第三段 UNION ALL 补上 sender_id = receiver_id = 自己的会话
    const [privateMessages] = await pool.query(`
      SELECT * FROM (
      SELECT
        p.id,
        p.sender_id as senderId,
        p.receiver_id as receiverId,
        p.content,
        p.at_userid as atUserid,
        p.message_type as messageType,
        p.is_read as isRead,
        p.timestamp,
        'private' as type,
        u.nickname,
        u.avatar_url as avatarUrl
      FROM scr_private_messages p
      JOIN scr_users u ON p.sender_id = u.id
      WHERE ((p.sender_id = ? AND p.receiver_id != ?) OR (p.receiver_id = ? AND p.sender_id != ?))
        AND EXISTS (
          SELECT 1 FROM scr_friends cf
          WHERE cf.user_id = ?
            AND cf.friend_id = IF(p.sender_id = ?, p.receiver_id, p.sender_id)
            AND cf.status = 1
        )
        AND p.timestamp >= ?
        AND p.id > ?
      UNION ALL
      SELECT
        p.id,
        p.sender_id as senderId,
        p.receiver_id as receiverId,
        p.content,
        p.at_userid as atUserid,
        p.message_type as messageType,
        p.is_read as isRead,
        p.timestamp,
        'private' as type,
        u.nickname,
        u.avatar_url as avatarUrl
      FROM scr_private_messages p
      JOIN scr_users u ON p.sender_id = u.id
      WHERE p.sender_id = ? AND p.receiver_id = ?
        AND p.timestamp >= ?
        AND p.id > ?
      ) t
      ORDER BY t.timestamp DESC, t.id DESC
      LIMIT ?
    `, [userId, userId, userId, userId, userId, userId, threeMonthsAgo, privateMinId, userId, userId, threeMonthsAgo, privateMinId, privateLimit]);

    const processRecallMessage = (msg) => {
      if (msg.messageType === 101) {
        if (msg.type === 'group' && msg.groupId) {
          try {
            const parsed = JSON.parse(msg.content);
            if (parsed && parsed.id) {
              return msg;
            }
          } catch (e) {
            // 旧格式，需要转换
          }
          const recallMessageId = String(msg.content || '').trim();
          if (recallMessageId && !isNaN(Number(recallMessageId))) {
            msg.content = JSON.stringify({
              id: Number(recallMessageId),
              nickname: { [msg.userId || msg.senderId]: msg.groupNickname || msg.nickname || '用户' }
            });
          }
        }
      }
      return msg;
    };

    let globalReadMaxId = 0;
    if (userId) {
      try {
        const val = await redisClient.get(`scr:read:global:${userId}`);
        globalReadMaxId = val ? parseInt(val) : 0;
      } catch (e) {
        globalReadMaxId = 0;
      }
    }

    const processedPublicMessages = publicMessages.map(msg => {
      const processed = processRecallMessage(msg);
      processed.isRead = globalReadMaxId > 0 ? (msg.id <= globalReadMaxId) : false;
      return processed;
    });

    const groupReadMaxIds = {};
    if (userId) {
      const uniqueGroupIds = [...new Set(groupMessages.map(m => m.groupId))];
      for (const gid of uniqueGroupIds) {
        try {
          const val = await redisClient.get(`scr:read:group:${gid}:${userId}`);
          groupReadMaxIds[gid] = val ? parseInt(val) : 0;
        } catch (e) {
          groupReadMaxIds[gid] = 0;
        }
      }
    }

    const processedGroupMessages = groupMessages.map(msg => {
      const processed = processRecallMessage(msg);
      const maxId = groupReadMaxIds[msg.groupId] || 0;
      const isOwnMessage = String(msg.userId || msg.senderId) === String(userId);
      processed.isRead = isOwnMessage || (maxId > 0 ? (msg.id <= maxId) : false);
      return processed;
    });

    const processedPrivateMessages = privateMessages.map(processRecallMessage);

    res.json({
      status: 'success',
      publicMessages: processedPublicMessages.reverse(),
      groupMessages: processedGroupMessages.reverse(),
      privateMessages: processedPrivateMessages.reverse(),
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    console.error('❌ 获取离线消息失败:', err.message);
    res.status(500).json({ status: 'error', message: '获取离线消息失败' });
  }
}

// ---------------------------------------------------------------- 消息浏览/查找（查找消息弹窗）

// 与 groupFeatureService.SEARCH_TYPES 的 key/message_type 保持一致
const BROWSE_TYPES = {
  text: [0, 4, 5],
  image: [1],
  file: [2],
  card: [3],
  video: [6],
  audio: [7]
};

// 每页上限 20（需求硬约束）
const BROWSE_PAGE_SIZE_MAX = 20;

function escapeLike(value) {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

// 从消息内容里提取「用户能看到的文本」，用于关键词模式的安全网精筛：
// 任何未识别/JSON 原文一律返回空串，保证关键词绝不命中 payload JSON。
function extractBrowseSearchText(row) {
  const raw = row.content;
  switch (row.message_type) {
    case 0:
    case 5: {
      if (typeof raw !== 'string') return '';
      const trimmed = raw.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) return '';
      return raw;
    }
    case 2: {
      const parsed = safeBrowseJsonParse(raw);
      return parsed ? String(parsed.filename || parsed.name || '') : '';
    }
    case 3: {
      const parsed = safeBrowseJsonParse(raw);
      return parsed ? String(parsed.group_name || parsed.groupName || '') : '';
    }
    case 6:
    case 7: {
      const parsed = safeBrowseJsonParse(raw);
      return parsed ? String(parsed.filename || parsed.name || '') : '';
    }
    case 4: {
      const parsed = safeBrowseJsonParse(raw);
      if (!parsed) return '';
      const own = typeof parsed.text === 'string' ? parsed.text : '';
      return own;
    }
    default:
      return '';
  }
}

function safeBrowseJsonParse(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    return JSON.parse(trimmed);
  } catch (err) {
    return null;
  }
}

async function isGroupMemberForBrowse(groupId, userId) {
  const [rows] = await pool.execute(
    'SELECT id FROM scr_group_members WHERE group_id = ? AND user_id = ? AND deleted_at IS NULL',
    [groupId, userId]
  );
  return rows.length > 0;
}

export async function browseMessages(req, res) {
  try {
    const userId = parseInt(req.userId, 10);
    if (isNaN(userId)) {
      return res.status(401).json({ status: 'error', message: '未授权' });
    }

    const scope = String(req.query.scope || '').trim();
    if (!['public', 'group', 'private'].includes(scope)) {
      return res.status(400).json({ status: 'error', message: 'scope 必须是 public/group/private' });
    }

    let groupId = null;
    let peerId = null;
    if (scope === 'group') {
      groupId = parseInt(req.query.groupId, 10);
      if (isNaN(groupId) || groupId <= 0) {
        return res.status(400).json({ status: 'error', message: '参数错误：缺少 groupId' });
      }
      if (!(await isGroupMemberForBrowse(groupId, userId))) {
        return res.status(403).json({ status: 'error', message: '你不是该群成员' });
      }
    } else if (scope === 'private') {
      peerId = parseInt(req.query.peerId, 10);
      if (isNaN(peerId) || peerId <= 0) {
        return res.status(400).json({ status: 'error', message: '参数错误：缺少 peerId' });
      }
      // 文件传输助手（自聊会话）：peerId === userId 时放行，不做好友校验
      const isSelfChat = peerId === userId;
      // 只能浏览自己与该好友（好友关系 status=1）之间的私信，沿用离线消息的权限口径
      if (!isSelfChat) {
        const [friendRows] = await pool.execute(
          'SELECT id FROM scr_friends WHERE user_id = ? AND friend_id = ? AND status = 1',
          [userId, peerId]
        );
        if (friendRows.length === 0) {
          return res.status(403).json({ status: 'error', message: '只能查看自己与好友的私信' });
        }
      }
    }

    // 类型筛选：逗号分隔的 BROWSE_TYPES key，非法 key 直接忽略
    const requested = String(req.query.types || '')
      .split(',')
      .map((t) => t.trim())
      .filter((t) => Object.prototype.hasOwnProperty.call(BROWSE_TYPES, t));
    const typeList = requested.length > 0 ? requested : Object.keys(BROWSE_TYPES);
    const messageTypes = Array.from(new Set(typeList.flatMap((t) => BROWSE_TYPES[t])));

    const keyword = String(req.query.keyword || '').trim();
    if (keyword.length > 100) {
      return res.status(400).json({ status: 'error', message: '搜索关键词过长' });
    }
    // 浏览模式（无关键词）必须先选类型；关键词模式类型可选
    if (keyword.length === 0 && requested.length === 0) {
      return res.status(400).json({ status: 'error', message: '请选择消息类型或输入搜索关键词' });
    }

    let page = parseInt(req.query.page, 10);
    if (isNaN(page) || page < 1) page = 1;
    let pageSize = parseInt(req.query.pageSize, 10);
    if (isNaN(pageSize) || pageSize < 1) pageSize = BROWSE_PAGE_SIZE_MAX;
    pageSize = Math.min(pageSize, BROWSE_PAGE_SIZE_MAX);
    const offset = (page - 1) * pageSize;

    // 基础条件：会话范围（权限边界）+ 类型范围
    const whereConds = [];
    const params = [];
    if (scope === 'public') {
      whereConds.push('m.group_id IS NULL');
    } else if (scope === 'group') {
      whereConds.push('m.group_id = ?');
      params.push(groupId);
    } else {
      whereConds.push('((m.sender_id = ? AND m.receiver_id = ?) OR (m.receiver_id = ? AND m.sender_id = ?))');
      params.push(userId, peerId, userId, peerId);
    }
    whereConds.push(`m.message_type IN (${messageTypes.map(() => '?').join(',')})`);
    params.push(...messageTypes);

    // 关键词模式：SQL 层按「可渲染字段」限定匹配，绝不 LIKE content 原文里的 payload JSON。
    // 图片（1）没有可搜索文本，不参与关键词匹配；群名片（3）/文件名（2,6,7）/引用（4）
    // 通过 JSON_EXTRACT 只取对应字段；纯文本（0,5）要求 content 不是 JSON 开头。
    if (keyword.length > 0) {
      const like = `%${escapeLike(keyword)}%`;
      const keywordConds = [];
      const keywordParams = [];
      const categories = new Set(
        typeList.filter((t) => t !== 'image')
      );
      if (categories.has('text')) {
        keywordConds.push(
          `(m.message_type IN (0,5) AND m.content NOT LIKE '{%' AND m.content NOT LIKE '[%' AND m.content LIKE ?)`
        );
        keywordParams.push(like);
        keywordConds.push(
          `(m.message_type = 4 AND JSON_VALID(m.content) AND JSON_UNQUOTE(JSON_EXTRACT(m.content, '$.text')) LIKE ?)`
        );
        keywordParams.push(like);
      }
      if (categories.has('file') || categories.has('video') || categories.has('audio')) {
        keywordConds.push(
          `(m.message_type IN (2,6,7) AND JSON_VALID(m.content) AND (JSON_UNQUOTE(JSON_EXTRACT(m.content, '$.filename')) LIKE ? OR JSON_UNQUOTE(JSON_EXTRACT(m.content, '$.name')) LIKE ?))`
        );
        keywordParams.push(like, like);
      }
      if (categories.has('card')) {
        keywordConds.push(
          `(m.message_type = 3 AND JSON_VALID(m.content) AND (JSON_UNQUOTE(JSON_EXTRACT(m.content, '$.group_name')) LIKE ? OR JSON_UNQUOTE(JSON_EXTRACT(m.content, '$.groupName')) LIKE ?))`
        );
        keywordParams.push(like, like);
      }
      if (keywordConds.length > 0) {
        whereConds.push(`(${keywordConds.join(' OR ')})`);
        params.push(...keywordParams);
      } else {
        // 只选了图片类型却带关键词：无可匹配字段，直接空结果
        whereConds.push('1 = 0');
      }
    }

    const isPrivate = scope === 'private';
    const selectFields = isPrivate
      ? `SELECT m.id, m.sender_id, m.receiver_id, m.content, m.message_type, m.timestamp,
                m.sender_id AS user_id, u.nickname, u.avatar_url`
      : scope === 'group'
        ? `SELECT m.id, m.user_id, m.content, m.message_type, m.timestamp, m.group_id,
                  u.nickname, u.avatar_url, gm.group_nickname`
        : `SELECT m.id, m.user_id, m.content, m.message_type, m.timestamp, m.group_id,
                  u.nickname, u.avatar_url`;
    const table = isPrivate ? 'scr_private_messages' : 'scr_messages';
    const joinClause = scope === 'group'
      ? `LEFT JOIN scr_users u ON u.id = m.user_id
         LEFT JOIN scr_group_members gm ON m.user_id = gm.user_id AND m.group_id = gm.group_id AND gm.deleted_at IS NULL`
      : isPrivate
        ? 'LEFT JOIN scr_users u ON u.id = m.sender_id'
        : 'LEFT JOIN scr_users u ON u.id = m.user_id';

    const sql = `${selectFields} FROM ${table} m ${joinClause} WHERE ${whereConds.join(' AND ')}
      ORDER BY m.timestamp DESC, m.id DESC LIMIT ? OFFSET ?`;
    params.push(pageSize, offset);

    const [rows] = await pool.query(sql, params);

    // 关键词模式的安全网精筛：只保留「可渲染文本」命中关键词的行，杜绝 JSON 键名等脏命中
    let messages = rows;
    if (keyword.length > 0) {
      const needle = keyword.toLowerCase();
      messages = rows.filter((row) => {
        const text = extractBrowseSearchText(row);
        return text && text.toLowerCase().includes(needle);
      });
    }

    const resultMessages = messages.map((row) => {
      const base = {
        id: row.id,
        userId: row.user_id,
        nickname: row.nickname || '',
        avatarUrl: row.avatar_url || null,
        content: row.content,
        messageType: row.message_type,
        timestamp: row.timestamp
      };
      if (isPrivate) {
        base.senderId = row.sender_id;
        base.receiverId = row.receiver_id;
      } else {
        base.groupId = row.group_id !== null && row.group_id !== undefined ? parseInt(row.group_id) : null;
      }
      if (row.group_nickname) base.groupNickname = row.group_nickname;
      return base;
    });

    res.json({
      status: 'success',
      scope,
      types: typeList,
      keyword,
      page,
      pageSize,
      hasMore: rows.length === pageSize,
      messages: resultMessages
    });
  } catch (err) {
    console.error('❌ 消息浏览/查找失败:', err.message);
    res.status(500).json({ status: 'error', message: '消息浏览/查找失败' });
  }
}

export async function deleteDeletedSession(req, res) {
  try {
    const userId = req.headers['user-id'];
    const { type, id } = req.body;
    
    if (!userId) {
      return res.status(401).json({ status: 'error', message: '未授权' });
    }
    
    if (!type || !id) {
      return res.status(400).json({ status: 'error', message: '参数错误' });
    }
    
    if (type !== 'group' && type !== 'private') {
      return res.status(400).json({ status: 'error', message: '类型必须是 group 或 private' });
    }
    
    if (type === 'group') {
      const [result] = await pool.execute(
        'DELETE FROM scr_group_members WHERE user_id = ? AND group_id = ? AND deleted_at IS NOT NULL',
        [userId, parseInt(id)]
      );
      
      if (result.affectedRows === 0) {
        return res.status(404).json({ status: 'error', message: '未找到该群组的已删除会话记录' });
      }
    } else if (type === 'private') {
      const [updateResult5] = await pool.execute(
        'UPDATE scr_friends SET status = 0, created_at = NOW() WHERE user_id = ? AND friend_id = ? AND status = 5',
        [userId, parseInt(id)]
      );

      if (updateResult5.affectedRows > 0) {
        // 状态5已更新，继续
      } else {
        const [updateResult10] = await pool.execute(
          'UPDATE scr_friends SET status = 11, created_at = NOW() WHERE user_id = ? AND friend_id = ? AND status = 10',
          [userId, parseInt(id)]
        );

        if (updateResult10.affectedRows > 0) {
          // 状态10已更新，继续
        } else {
          const [updateResult0] = await pool.execute(
            'UPDATE scr_friends SET status = 9, created_at = NOW() WHERE user_id = ? AND friend_id = ? AND status = 0',
            [userId, parseInt(id)]
          );

          if (updateResult0.affectedRows > 0) {
            // 状态0已更新，继续
          } else {
            const [updateResult11] = await pool.execute(
              'UPDATE scr_friends SET status = 12, created_at = NOW() WHERE user_id = ? AND friend_id = ? AND status = 11',
              [userId, parseInt(id)]
            );

            if (updateResult11.affectedRows > 0) {
              // 状态11已更新，继续
            } else {
              const [deleteResult6] = await pool.execute(
                'DELETE FROM scr_friends WHERE user_id = ? AND friend_id = ? AND status = 6',
                [userId, parseInt(id)]
              );

              if (deleteResult6.affectedRows > 0) {
                // 状态6已删除，继续
              } else {
                return res.status(404).json({ status: 'error', message: '未找到该好友的已删除会话记录' });
              }
            }
          }
        }
      }
    }

    res.json({ status: 'success', message: '已删除会话记录已成功清除' });
  } catch (error) {
    console.error('❌ 删除单个已删除会话失败:', error);
    res.status(500).json({ status: 'error', message: '服务器错误，请重试' });
  }
}
