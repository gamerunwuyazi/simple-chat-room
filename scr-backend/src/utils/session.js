import { pool, redisClient } from '../models/database.js';
import { sessionConfig } from '../config/index.js';
import { generateSessionToken } from './helpers.js';

let io = null;

export function setSocketIO(socketIo) {
  io = socketIo;
}

// 规范化设备类型：仅允许 mobile / desktop，其余一律按 desktop 处理（向后兼容）
export function normalizeDeviceType(deviceType) {
  return deviceType === 'mobile' ? 'mobile' : 'desktop';
}

// 设备级访问令牌键：desktop 沿用旧键 scr:token:<uid>（兼容存量登录），
// mobile 用独立键 scr:token:<uid>:mobile，两类设备互不覆盖、互不顶号
export function tokenKeyFor(userId, deviceType) {
  const uid = parseInt(userId);
  return normalizeDeviceType(deviceType) === 'mobile'
    ? `scr:token:${uid}:mobile`
    : `scr:token:${uid}`;
}

// 用户所有设备类型的访问令牌键（校验/注销时用）
export function allTokenKeysFor(userId) {
  const uid = parseInt(userId);
  return [`scr:token:${uid}`, `scr:token:${uid}:mobile`];
}

export async function setUserSession(userId, session, expires, refreshExpires, deviceType = 'desktop') {
  const tokenKey = tokenKeyFor(userId, deviceType);

  await redisClient.set(tokenKey, session.token);
  await redisClient.expire(tokenKey, Math.ceil((expires - Date.now()) / 1000));
}

export async function getUserSession(userId) {
  const [desktopToken, mobileToken] = await redisClient.multi()
    .get(`scr:token:${userId}`)
    .get(`scr:token:${userId}:mobile`)
    .exec();

  const [rows] = await pool.execute(
    'SELECT refresh_token, refresh_expires FROM scr_sessions WHERE user_id = ?',
    [userId]
  );
  const refreshToken = rows.length > 0 ? rows[0].refresh_token : null;

  if (!desktopToken && !mobileToken && !refreshToken) {
    return null;
  }

  return { token: desktopToken || mobileToken, refreshToken };
}

// 仅读取 Redis 中的访问令牌（无 DB 查询），供 socket 每包鉴权使用，
// 避免 socket.use 中间件每事件做一次 DB 查询导致高并发下连接池排队。
export async function getUserToken(userId) {
  const token = await redisClient.get(`scr:token:${userId}`);
  return token || null;
}

export async function saveSessionToDatabase(userId, refreshToken, refreshExpires, deviceType = 'desktop') {
  await pool.execute(
    `INSERT INTO scr_sessions (user_id, device_type, refresh_token, refresh_expires, last_active, created_at)
     VALUES (?, ?, ?, ?, NOW(), NOW())
     ON DUPLICATE KEY UPDATE
       refresh_token = VALUES(refresh_token),
       refresh_expires = VALUES(refresh_expires),
       last_active = VALUES(last_active)`,
    [userId, normalizeDeviceType(deviceType), refreshToken, new Date(refreshExpires)]
  );
}

// 同类型设备顶号：只通知并断开同 deviceType 的旧 socket，
// 其他设备类型（mobile/desktop 互异）的连接保持不动
async function kickSameDeviceSockets(userId, deviceType, message) {
  if (!io) return;
  const uid = String(parseInt(userId));
  try {
    const users = await redisClient.hGetAll('scr:online_users');
    for (const socketId in users) {
      try {
        const userData = JSON.parse(users[socketId]);
        if (!userData || String(userData.id) !== uid) continue;
        if (normalizeDeviceType(userData.deviceType) !== deviceType) continue;

        // 先通知再踢；io.in(socketId) 走 Redis 适配器，跨进程生效
        io.in(socketId).emit('account-logged-in-elsewhere', message);
        io.in(socketId).disconnectSockets(true);
      } catch (parseErr) {
        // 单条脏数据不影响其他 socket
      }
    }
  } catch (err) {
    console.error('按设备类型踢下线失败:', err.message);
  }
}

export async function createUserSession(userId, deviceType = 'desktop') {
  const device = normalizeDeviceType(deviceType);
  const token = generateSessionToken();
  const refreshToken = generateSessionToken();

  const expires = Date.now() + (sessionConfig.expireMinutes * 60 * 1000);
  const refreshExpires = Date.now() + (sessionConfig.refreshExpireDays * 24 * 60 * 60 * 1000);

  const session = { token, refreshToken, deviceType: device };

  // 同类型设备顶号：检查该设备类型是否已有会话，有则只踢同类型旧连接
  const deviceTokenKey = tokenKeyFor(userId, device);
  const existingToken = await redisClient.get(deviceTokenKey);

  if (existingToken || io) {
    const [rows] = await pool.execute(
      'SELECT id FROM scr_sessions WHERE user_id = ? AND device_type = ?',
      [parseInt(userId), device]
    );
    if (existingToken || rows.length > 0) {
      await kickSameDeviceSockets(userId, device, {
        message: '您的账号在其他设备上登录，请重新登录',
        timestamp: new Date().toISOString()
      });
    }
  }

  await setUserSession(parseInt(userId), session, expires, refreshExpires, device);
  await saveSessionToDatabase(parseInt(userId), refreshToken, refreshExpires, device);

  return { token, refreshToken, expiresIn: 20 * 60, deviceType: device };
}

export async function updateOnlineUserByUserId(userId, updates) {
  try {
    const users = await redisClient.hGetAll('scr:online_users');
    for (const socketId in users) {
      try {
        const userData = JSON.parse(users[socketId]);
        if (userData && userData.id && String(userData.id) === String(userId)) {
          const updatedUser = { ...userData, ...updates };
          await redisClient.hSet('scr:online_users', socketId, JSON.stringify(updatedUser));
        }
      } catch (parseErr) {
        console.error(`❌ 解析在线用户数据失败(socketId: ${socketId}):`, parseErr.message);
        await redisClient.hDel('scr:online_users', String(socketId));
      }
    }
  } catch (err) {
    console.error('按用户ID更新在线用户失败:', err.message);
  }
}

export async function getOnlineUser(socketId) {
  try {
    const userData = await redisClient.hGet('scr:online_users', String(socketId));
    return userData ? JSON.parse(userData) : null;
  } catch (err) {
    console.error('获取在线用户失败:', err.message);
    return null;
  }
}

export async function removeOnlineUser(socketId) {
  try {
    await redisClient.hDel('scr:online_users', String(socketId));
  } catch (err) {
    console.error('移除在线用户失败:', err.message);
  }
}

export async function getAllOnlineUsers() {
  try {
    const users = await redisClient.hGetAll('scr:online_users');
    const result = [];
    for (const socketId in users) {
      try {
        const userData = JSON.parse(users[socketId]);
        if (userData && userData.id) {
          result.push({ socketId, ...userData });
        }
      } catch (parseErr) {
        console.error('解析在线用户数据失败:', parseErr.message);
        await redisClient.hDel('scr:online_users', String(socketId));
      }
    }
    return result;
  } catch (err) {
    console.error('获取所有在线用户失败:', err.message);
    return [];
  }
}

let ipLogWritesSinceCleanup = 0;

export async function logIPAction(userId, ip, action) {
  try {
    await pool.execute(
      'INSERT INTO scr_ip_logs (user_id, ip_address, action) VALUES (?, ?, ?)',
      [userId, ip, action]
    );

    ipLogWritesSinceCleanup += 1;
    if (ipLogWritesSinceCleanup >= 100) {
      ipLogWritesSinceCleanup = 0;
      void trimIPLogs();
    }
  } catch (err) {
    console.error('记录IP日志失败:', err.message);
  }
}

const IP_LOG_KEEP = 8000;

export async function trimIPLogs() {
  try {
    const [countResult] = await pool.execute('SELECT COUNT(*) as cnt FROM scr_ip_logs');
    const currentCount = countResult[0].cnt;
    if (currentCount > IP_LOG_KEEP) {
      const toDelete = currentCount - IP_LOG_KEEP;
      await pool.query(
        'DELETE FROM scr_ip_logs ORDER BY timestamp ASC LIMIT ?',
        [toDelete]
      );
    }
  } catch (err) {
    console.error('清理IP日志失败:', err.message);
  }
}
