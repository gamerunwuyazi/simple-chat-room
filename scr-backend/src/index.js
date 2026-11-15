// SPDX-License-Identifier: MIT
// Copyright (c) 2026 xingk_gamerunwuyazi
import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { hostname } from 'os';
import cors from 'cors';
import schedule from 'node-schedule';
import { pool, redisClient } from './models/database.js';
import { resolveDbLimits, startInstanceHeartbeat, deregisterInstance } from './config/poolBudget.js';
import { validateIPAndSession, isIPBanned, getUserSession, checkRateLimit } from './middleware/auth.js';
import { notFoundHandler, globalErrorHandler } from './middleware/errorHandler.js';
import { setupAllRoutes } from './routes/index.js';
import { setupSocketIO } from './socket/index.js';
import { cleanupExpiredBackups } from './services/favoriteBackupService.js';
import { setSocketDependencies as setGroupDeps, isGroupAdmin } from './services/groupService.js';
import { setGroupFeatureDeps } from './services/groupFeatureService.js';
import { setSocketDependencies as setMessageDeps, getGlobalMessages, getGroupMessages } from './services/messageService.js';
import { initUserService } from './services/userService.js';
import { initFileService } from './services/fileService.js';
import { validateMessageContent, filterMessageFields } from './utils/validators.js';
import { getClientIP, checkAvatarStorage } from './utils/helpers.js';
import {
  serverConfig,
  uploadConfig,
  sessionConfig,
  cronConfig
} from './config/index.js';

const app = express();
app.set('trust proxy', '127.0.0.1');
const server = http.createServer(app);

const uploadDir = path.join(process.cwd(), uploadConfig.uploadDir);
const avatarDir = path.join(process.cwd(), uploadConfig.avatarDir);

if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}
if (!fs.existsSync(avatarDir)) {
  fs.mkdirSync(avatarDir, { recursive: true });
}

const corsOptions = {
  origin: function (origin, callback) {
    callback(null, true);
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "user-id", "session-token", "x-admin-password"]
};

app.use(cors(corsOptions));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Strict-Transport-Security', 'max-age=0; includeSubDomains');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.path.includes('/admin') || req.path.includes('/private')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }

  res.setHeader('Content-Security-Policy',
      "default-src 'self'; " +
      "script-src 'self' 'unsafe-inline' https://cdn.socket.io https://cdn.jsdelivr.net; " +
      "style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data: blob: http: https:; " +
      "connect-src 'self' ws: wss: http: https:; " +
      "font-src 'self'; " +
      "object-src 'none'; " +
      "media-src 'self'; " +
      "frame-src 'none';"
  );

  next();
});

app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// 静态文件服务（必须在认证和路由之前）
app.use('/uploads', express.static(uploadDir));
app.use('/avatars', (req, res, next) => {
  res.set('Cache-Control', 'public, max-age=31536000');
  express.static(avatarDir)(req, res, next);
});

app.use(validateIPAndSession);

// API 请求日志中间件（记录到 scr_api_logs 表，异步非阻塞）
app.use((req, res, next) => {
  res.on('finish', async () => {
    if (req.path.startsWith('/api/')) {
      const clientIP = getClientIP(req);
      const userId = req.userId
        || req.body?.userId
        || req.query?.userId
        || req.headers['user-id']
        || null;
      try {
        await pool.execute(
          'INSERT INTO scr_api_logs (user_id, ip_address, api_path, request_method, timestamp) VALUES (?, ?, ?, ?, NOW())',
          [userId, clientIP, req.path, req.method]
        );
        // 注意：清理不再跟随每次请求（原每请求一次 COUNT(*)+DELETE 会放大 DB 压力并引发死锁），
        // 改由每分钟定时任务统一清理
      } catch (err) {
        if (process.env.NODE_ENV !== 'production') {
          console.warn('记录API日志失败:', err.message);
        }
      }
    }
  });
  next();
});

const { io, broadcastProducer } = setupSocketIO(server, {
  pool,
  redisClient,
  isIPBanned,
  getUserSession,
  validateMessageContent,
  checkRateLimit,
  filterMessageFields,
  isGroupAdmin,
  getGlobalMessages,
  getGroupMessages
});

const onlineUserManager = {
  getAllOnlineUsers: async () => {
    try {
      const users = await redisClient.hGetAll('scr:online_users');
      const result = [];
      for (const socketId in users) {
        result.push({ socketId, ...JSON.parse(users[socketId]) });
      }
      return result;
    } catch (err) {
      console.error('获取所有在线用户失败:', err.message);
      return [];
    }
  }
};

setGroupDeps(io, onlineUserManager.getAllOnlineUsers, broadcastProducer);
setGroupFeatureDeps(broadcastProducer);
setMessageDeps(io, undefined, undefined, broadcastProducer);

initUserService({ io, broadcastProducer });
initFileService({ io, checkAvatarStorage, broadcastProducer });

setupAllRoutes(app, io, broadcastProducer);

app.use(notFoundHandler);
app.use(globalErrorHandler);

async function initializeDatabase() {
  try {
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        username VARCHAR(255) NOT NULL,
        password VARCHAR(255) NOT NULL,
        nickname VARCHAR(255) NOT NULL,
        gender TINYINT DEFAULT 0 COMMENT '性别：0=保密，1=男，2=女',
        signature VARCHAR(500) DEFAULT NULL COMMENT '用户个性签名',
        avatar_url VARCHAR(500) DEFAULT NULL,
        last_online TIMESTAMP NULL DEFAULT NULL,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        friend_verification TINYINT(1) DEFAULT 0 COMMENT '好友验证开关',
        show_typing TINYINT(1) NOT NULL DEFAULT 1 COMMENT '是否允许发送"正在输入"状态: 0=否, 1=是',
        UNIQUE KEY username (username),
        INDEX username_index (username),
        INDEX last_online_index (last_online),
        INDEX idx_users_friend_verification (friend_verification)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_file_request_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        request_time DATETIME NOT NULL,
        ip_address VARCHAR(45) NOT NULL,
        FOREIGN KEY (user_id) REFERENCES scr_users(id) ON DELETE CASCADE,
        INDEX idx_chat_file_requests_user_time (user_id, request_time)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 多设备登录：同一 user 允许 mobile / desktop 各一条会话（同类型顶号，异类型并存），
    // 唯一约束从 user_id 改为 (user_id, device_type)
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_sessions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        device_type VARCHAR(16) NOT NULL DEFAULT 'desktop' COMMENT '设备类型: mobile/desktop',
        refresh_token VARCHAR(255) NOT NULL,
        refresh_expires DATETIME NOT NULL,
        last_active DATETIME NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES scr_users(id) ON DELETE CASCADE,
        UNIQUE KEY unique_session_user_device (user_id, device_type),
        INDEX idx_scr_sessions_refresh_token (refresh_token),
        INDEX idx_scr_sessions_user_id (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_api_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT DEFAULT NULL COMMENT '用户ID，验证后记录',
        ip_address VARCHAR(45) NOT NULL COMMENT '客户端IP',
        api_path VARCHAR(255) NOT NULL COMMENT 'API接口路径',
        request_method VARCHAR(10) NOT NULL COMMENT '请求方法',
        timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX ip_index (ip_address),
        INDEX api_path_index (api_path),
        INDEX user_id_index (user_id),
        INDEX timestamp_index (timestamp)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_groups (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        description TEXT,
        creator_id INT NOT NULL,
        avatar_url VARCHAR(500) DEFAULT NULL,
        is_mute_all TINYINT(1) DEFAULT 0 COMMENT '是否全员禁言: 0=不禁言, 1=全员禁言',
        allow_chain TINYINT(1) NOT NULL DEFAULT 1 COMMENT '是否允许普通成员发起接龙: 0=否, 1=是（群主/管理员不受限）',
        allow_vote TINYINT(1) NOT NULL DEFAULT 1 COMMENT '是否允许普通成员发起投票: 0=否, 1=是（群主/管理员不受限）',
        show_typing TINYINT(1) NOT NULL DEFAULT 0 COMMENT '群内是否广播"正在输入": 0=否, 1=是',
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        deleted_at DATETIME DEFAULT NULL,
        INDEX creator_id_index (creator_id),
        FOREIGN KEY (creator_id) REFERENCES scr_users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_friends (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        friend_id INT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        status TINYINT DEFAULT 1 COMMENT '好友状态：0=被拉黑后删除，1=正常好友，2=等待对方接受，3=等待自己接受，4=被拉黑',
        remark VARCHAR(100) DEFAULT NULL COMMENT '用户给好友设置的备注名',
        is_disturb TINYINT(1) DEFAULT 0 COMMENT '是否免打扰: 0=否, 1=是',
        FOREIGN KEY (user_id) REFERENCES scr_users(id) ON DELETE CASCADE,
        FOREIGN KEY (friend_id) REFERENCES scr_users(id) ON DELETE CASCADE,
        UNIQUE KEY unique_friendship (user_id, friend_id),
        INDEX idx_friends_user_id (user_id),
        INDEX idx_friends_friend_id (friend_id),
        INDEX idx_friends_status (status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_private_messages (
        id INT AUTO_INCREMENT PRIMARY KEY,
        sender_id INT NOT NULL,
        client_msg_id VARCHAR(64) DEFAULT NULL COMMENT '客户端消息ID：重发幂等键（同一发送者唯一）',
        receiver_id INT NOT NULL,
        content TEXT,
        at_userid TEXT,
        message_type INT NOT NULL DEFAULT 0 COMMENT '0代表文字，1代表图片，2代表文件',
        is_read TINYINT NOT NULL DEFAULT 0 COMMENT '0代表未读，1代表已读',
        timestamp TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (sender_id) REFERENCES scr_users(id) ON DELETE CASCADE,
        FOREIGN KEY (receiver_id) REFERENCES scr_users(id) ON DELETE CASCADE,
        UNIQUE KEY unique_private_client_msg (sender_id, client_msg_id),
        INDEX idx_private_messages_sender_receiver (sender_id, receiver_id),
        INDEX idx_private_messages_receiver_sender (receiver_id, sender_id),
        INDEX idx_private_messages_timestamp (timestamp)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_messages (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        content TEXT,
        message_type INT NOT NULL DEFAULT 0 COMMENT '0代表文字，1代表图片，2代表文件',
        group_id INT DEFAULT NULL,
        timestamp TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        at_userid TEXT,
        client_msg_id VARCHAR(64) DEFAULT NULL COMMENT '客户端消息ID：重发幂等键（同一用户唯一）',
        INDEX user_id_index (user_id),
        INDEX group_id_index (group_id),
        INDEX idx_group_id_sequence (group_id),
        UNIQUE KEY unique_messages_client_msg (user_id, client_msg_id),
        FOREIGN KEY (user_id) REFERENCES scr_users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_group_members (
        id INT AUTO_INCREMENT PRIMARY KEY,
        group_id INT NOT NULL,
        user_id INT NOT NULL,
        is_admin TINYINT(1) DEFAULT 0,
        is_muted DATETIME NULL DEFAULT NULL COMMENT '禁言状态: NULL=未禁言, 1=永久禁言, 时间戳=临时禁言截止时间',
        remark VARCHAR(100) DEFAULT NULL COMMENT '用户给群组设置的备注名',
        is_disturb TINYINT(1) DEFAULT 0 COMMENT '是否免打扰: 0=否, 1=是',
        group_nickname VARCHAR(50) DEFAULT NULL COMMENT '用户在该群的昵称',
        joined_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        deleted_at DATETIME DEFAULT NULL,
        INDEX group_id_index (group_id),
        INDEX user_id_index (user_id),
        FOREIGN KEY (group_id) REFERENCES scr_groups(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES scr_users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 群接龙：一条接龙 = 表头 + 若干条参与者条目（一人一条，唯一约束保证不重复接）
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_group_chains (
        id INT AUTO_INCREMENT PRIMARY KEY,
        group_id INT DEFAULT NULL COMMENT '所属群组；NULL=公共聊天室',
        creator_id INT NOT NULL,
        title VARCHAR(255) NOT NULL,
        content TEXT,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        closed_at DATETIME DEFAULT NULL COMMENT 'NULL=进行中，非 NULL=已结束',
        INDEX idx_chains_group (group_id, id),
        INDEX idx_chains_creator (creator_id),
        FOREIGN KEY (group_id) REFERENCES scr_groups(id) ON DELETE CASCADE,
        FOREIGN KEY (creator_id) REFERENCES scr_users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_group_chain_entries (
        id INT AUTO_INCREMENT PRIMARY KEY,
        chain_id INT NOT NULL,
        user_id INT NOT NULL,
        content TEXT,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_chain_entry (chain_id, user_id),
        INDEX idx_chain_entries_chain (chain_id, id),
        FOREIGN KEY (chain_id) REFERENCES scr_group_chains(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES scr_users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 群投票：status=open/closed；multiple=是否多选；anonymous=是否匿名（不返回投票人明细）
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_group_votes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        group_id INT DEFAULT NULL COMMENT '所属群组；NULL=公共聊天室',
        creator_id INT NOT NULL,
        title VARCHAR(255) NOT NULL,
        description TEXT,
        multiple TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否多选: 0=单选, 1=多选',
        anonymous TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否匿名: 0=公开, 1=匿名',
        status VARCHAR(16) NOT NULL DEFAULT 'open' COMMENT 'open/closed',
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        ends_at DATETIME DEFAULT NULL COMMENT 'NULL=不限时',
        INDEX idx_votes_group (group_id, id),
        INDEX idx_votes_creator (creator_id),
        FOREIGN KEY (group_id) REFERENCES scr_groups(id) ON DELETE CASCADE,
        FOREIGN KEY (creator_id) REFERENCES scr_users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_group_vote_options (
        id INT AUTO_INCREMENT PRIMARY KEY,
        vote_id INT NOT NULL,
        label VARCHAR(255) NOT NULL,
        sort INT NOT NULL DEFAULT 0,
        INDEX idx_vote_options_vote (vote_id, sort),
        FOREIGN KEY (vote_id) REFERENCES scr_group_votes(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_group_vote_records (
        id INT AUTO_INCREMENT PRIMARY KEY,
        vote_id INT NOT NULL,
        option_id INT NOT NULL,
        user_id INT NOT NULL,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_vote_record (vote_id, option_id, user_id),
        INDEX idx_vote_records_vote (vote_id),
        INDEX idx_vote_records_user (vote_id, user_id),
        FOREIGN KEY (vote_id) REFERENCES scr_group_votes(id) ON DELETE CASCADE,
        FOREIGN KEY (option_id) REFERENCES scr_group_vote_options(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES scr_users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_ip_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT DEFAULT NULL,
        ip_address VARCHAR(45) NOT NULL,
        action VARCHAR(50) NOT NULL,
        timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX ip_index (ip_address),
        INDEX action_index (action)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_banned_ips (
        id INT AUTO_INCREMENT PRIMARY KEY,
        ip_address VARCHAR(45) DEFAULT NULL,
        user_id INT DEFAULT NULL,
        reason VARCHAR(255) DEFAULT NULL,
        banned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMP NULL DEFAULT NULL,
        INDEX ip_index (ip_address),
        INDEX user_id_index (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_socket_event_logs (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        user_id INT DEFAULT NULL,
        ip_address VARCHAR(45) DEFAULT NULL,
        event_name VARCHAR(64) NOT NULL,
        timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_socket_log_user (user_id),
        INDEX idx_socket_log_ip (ip_address),
        INDEX idx_socket_log_event (event_name),
        INDEX idx_socket_log_time (timestamp)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 收藏表：元数据归服务端（换设备可同步）。文件类只存原始文件 URL，
    // 不复制、不单独计算过期，可用性完全跟随原文件（保留 7 天）。
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_favorites (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        message_id INT NOT NULL COMMENT '源消息ID',
        source VARCHAR(20) NOT NULL COMMENT '来源会话: global/group/private',
        category VARCHAR(10) NOT NULL COMMENT '分类: text/image/video/audio/file',
        message_type INT NOT NULL DEFAULT 0 COMMENT '源消息类型',
        content TEXT COMMENT '文字内容快照（引用消息只存引用者自身文字）',
        nickname VARCHAR(255) DEFAULT NULL COMMENT '发送者昵称快照',
        avatar_url VARCHAR(500) DEFAULT NULL COMMENT '发送者头像快照',
        filename VARCHAR(500) DEFAULT NULL COMMENT '文件类原始文件名',
        file_size BIGINT DEFAULT 0 COMMENT '文件字节数（0 表示非文件类或无文件）',
        file_url VARCHAR(500) DEFAULT NULL COMMENT '原文件URL（可用性跟随原文件7天保留期）',
        msg_timestamp BIGINT DEFAULT NULL COMMENT '源消息时间戳',
        favorited_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_favorite (user_id, source, message_id),
        FOREIGN KEY (user_id) REFERENCES scr_users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 收藏文件备份：旧设备手动上传 → 新设备 24 小时内取回。
    // 每月最多 3 次（batch 维度），过期后每小时清理。
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_favorite_backups (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        favorite_id INT NOT NULL COMMENT '对应收藏记录ID',
        batch_id VARCHAR(40) NOT NULL COMMENT '上传批次ID',
        filename VARCHAR(500) DEFAULT NULL COMMENT '原始文件名',
        file_path VARCHAR(500) NOT NULL COMMENT '服务端备份文件路径',
        file_size BIGINT DEFAULT 0 COMMENT '文件字节数',
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        expires_at DATETIME NOT NULL COMMENT '过期时间（上传后24小时）',
        INDEX idx_backup_expires (expires_at),
        INDEX idx_backup_user_exp (user_id, expires_at),
        INDEX idx_backup_user_fav (user_id, favorite_id),
        FOREIGN KEY (user_id) REFERENCES scr_users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 论坛（动态）三张表：冗余计数列在事务内维护，列表页零聚合查询
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_forum_posts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        content TEXT NOT NULL COMMENT '动态正文（纯文本或受限HTML由后端清洗）',
        images JSON DEFAULT NULL COMMENT '图片url数组，最多9张',
        like_count INT NOT NULL DEFAULT 0 COMMENT '点赞数（事务内维护）',
        comment_count INT NOT NULL DEFAULT 0,
        deleted_at DATETIME DEFAULT NULL,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_post_created (created_at DESC),
        INDEX idx_post_user (user_id, created_at DESC),
        FOREIGN KEY (user_id) REFERENCES scr_users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_forum_comments (
        id INT AUTO_INCREMENT PRIMARY KEY,
        post_id INT NOT NULL,
        user_id INT NOT NULL,
        content VARCHAR(1000) NOT NULL,
        reply_to_comment_id INT DEFAULT NULL COMMENT '楼中楼回复目标评论',
        deleted_at DATETIME DEFAULT NULL,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_comment_post (post_id, created_at),
        FOREIGN KEY (post_id) REFERENCES scr_forum_posts(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES scr_users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS scr_forum_likes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        post_id INT NOT NULL,
        user_id INT NOT NULL,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY unique_post_like (post_id, user_id),
        FOREIGN KEY (post_id) REFERENCES scr_forum_posts(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES scr_users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);
  } catch (err) {
    console.error('❌ 数据库初始化失败:', err.message);
    throw err;
  }
}

async function syncBannedIPsToRedis() {
  try {
    const [bannedRecords] = await pool.execute(
      'SELECT ip_address, user_id, reason, expires_at FROM scr_banned_ips WHERE expires_at IS NULL OR expires_at > NOW()'
    );

    await redisClient.del('scr:banned_ips');
    await redisClient.del('scr:banned_users');

    if (bannedRecords.length === 0) {
      return;
    }

    const pipeline = redisClient.multi();

    for (const record of bannedRecords) {
      if (record.ip_address) {
        const banData = {
          reason: record.reason || null,
          expires_at: record.expires_at ? record.expires_at.toISOString() : null,
          banned_by: record.banned_by || null
        };
        pipeline.hSet('scr:banned_ips', record.ip_address, JSON.stringify(banData));
      }

      if (record.user_id) {
        const banData = {
          reason: record.reason || null,
          expires_at: record.expires_at ? record.expires_at.toISOString() : null,
          banned_by: record.banned_by || null
        };
        pipeline.hSet('scr:banned_users', String(record.user_id), JSON.stringify(banData));
      }
    }

    await pipeline.exec();

    console.log(`✅ 已同步 ${bannedRecords.length} 条封禁记录到 Redis`);
  } catch (err) {
    console.error('❌ 同步封禁记录到 Redis 失败:', err.message);
  }
}

async function cleanupExpiredSessions() {
  try {
    const [result] = await pool.execute(
      'DELETE FROM scr_sessions WHERE refresh_expires < NOW()'
    );

    if (result.affectedRows > 0) {
      console.log(`🧹 已清理 ${result.affectedRows} 个过期的会话`);
    }
  } catch (err) {
    console.error('清理过期会话失败:', err.message);
  }
}

const LOG_KEEP = 5000;      // 每张日志表保留的行数
const LOG_TRIM_CHUNK = 1000; // 单次 DELETE 分块大小，短事务减少锁竞争

// 按主键 id 升序分块删除最旧的日志行：
// - 走主键索引，无 filesort
// - 单块事务短，避免一次性大 DELETE 与并发 INSERT 争抢间隙锁导致死锁
export async function trimLogTable(tableName) {
  try {
    // 表名仅来自代码内部调用，非用户输入
    const [countResult] = await pool.execute(`SELECT COUNT(*) as cnt FROM ${tableName}`);
    let excess = countResult[0].cnt - LOG_KEEP;
    if (excess <= 0) return 0;

    let deleted = 0;
    while (excess > 0) {
      const chunk = Math.min(excess, LOG_TRIM_CHUNK);
      const [result] = await pool.query(
        `DELETE FROM ${tableName} ORDER BY id ASC LIMIT ?`,
        [chunk]
      );
      if (!result.affectedRows) break;
      deleted += result.affectedRows;
      excess -= result.affectedRows;
    }
    return deleted;
  } catch (err) {
    console.error(`清理${tableName}失败:`, err.message);
    return 0;
  }
}

// 兼容旧导出名：清理 API 日志
export async function trimApiLogs() {
  return trimLogTable('scr_api_logs');
}

// API 日志 + Socket 事件日志统一清理（每分钟检查一次）
async function cleanupLogs() {
  await trimLogTable('scr_api_logs');
  await trimLogTable('scr_socket_event_logs');
}

async function cleanExpiredFiles() {
  try {
    const retentionDaysAgo = Date.now() - cronConfig.fileRetentionDays * 24 * 60 * 60 * 1000;

    if (fs.existsSync(uploadDir)) {
      const files = fs.readdirSync(uploadDir);
      let deletedFileCount = 0;

      for (const file of files) {
        const filePath = path.join(uploadDir, file);
        try {
          const stats = fs.statSync(filePath);
          const fileMtime = stats.mtime.getTime();

          if (fileMtime < retentionDaysAgo) {
            fs.unlinkSync(filePath);
            deletedFileCount++;
          }
        } catch (err) {
          console.warn(`⚠️ 无法处理文件 ${file}: ${err.message}`);
        }
      }
      deletedFileCount > 0 ? console.log(`✅ 清理了 ${deletedFileCount} 个过期文件`) : null;
    }

  } catch (err) {
    console.error('❌ 清理过期文件失败:', err.message);
  }
}

async function getOnlineUserCount() {
  try {
    return await redisClient.hLen('scr:online_users');
  } catch (err) {
    console.error('获取在线用户数量失败:', err.message);
    return 0;
  }
}

// 定时/启动清理任务的集群单实例执行封装。
// PM2 集群下每个 worker 都会注册同样的定时器，若不加控制会所有实例同时执行清理，
// 造成重复扫描、重复删除和日志刷屏。用 Redis SETNX 锁保证同一时刻只有一个实例执行：
// - 锁按任务名隔离（scr:cron-lock:<taskName>），不同任务互不影响
// - TTL 是崩溃兜底：持锁实例中途崩溃后锁自动过期，任务不会被永久阻塞
// - 正常执行完立即用 Lua 比较删除释放锁（仅持锁者可删，防止任务超过 TTL 后
//   误删已易主的新锁），保证下一个执行周期所有实例重新公平竞争
async function runOnOneInstance(taskName, ttlSeconds, task) {
  const lockKey = `scr:cron-lock:${taskName}`;
  const lockToken = `${hostname()}:${process.pid}`;
  let acquired;
  try {
    acquired = await redisClient.set(lockKey, lockToken, { NX: true, EX: ttlSeconds });
  } catch (err) {
    // Redis 不可用时退化为各实例都执行：清理任务均为幂等操作，重复执行无害，
    // 不应因锁服务故障而中断清理
    console.warn(`⚠️ 定时任务 ${taskName} 获取分布式锁失败，本实例直接执行: ${err.message}`);
    await task();
    return true;
  }
  if (acquired !== 'OK') return false;
  try {
    await task();
  } finally {
    await redisClient
      .eval(
        `if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) else return 0 end`,
        { keys: [lockKey], arguments: [lockToken] }
      )
      .catch(() => {});
  }
  return true;
}

const PORT = serverConfig.port;

async function startServer() {
  try {
    // 每天凌晨2点：清理过期文件和过期会话（集群单实例执行）
    schedule.scheduleJob(cronConfig.cleanupSchedule, async () => {
      await runOnOneInstance('cleanup-daily', 3600, async () => {
        await cleanExpiredFiles();
        await cleanupExpiredSessions();
      });
    });

    // 每小时整点：清理过期的收藏备份文件（24 小时有效期，按小时精度，集群单实例执行）
    schedule.scheduleJob('0 * * * *', () => runOnOneInstance('cleanup-favorite-backups', 3000, cleanupExpiredBackups));

    // 每分钟检查一次 API 日志 / Socket 事件日志表大小，超阈值分块清理（集群单实例执行）
    schedule.scheduleJob('* * * * *', () => runOnOneInstance('cleanup-logs', 50, cleanupLogs));

    console.log(`
__  ___/__(_)______ ______________  /____     _________  /_______ __  /_   __________________________ ___ 
_____ \\__  /__  __ \`__ \\__  __ \\_  /_  _ \\    _  ___/_  __ \\  __ \`/  __/   __  ___/  __ \\  __ \\_  __ \`__ \\
____/ /_  / _  / / / / /_  /_/ /  / /  __/    / /__ _  / / / /_/ // /_     _  /   / /_/ / /_/ /  / / / / /
/____/ /_/  /_/ /_/ /_/_  .___//_/  \\___/     \\___/ /_/ /_/\\__,_/ \\__/     /_/    \\____/\\____//_/ /_/ /_/ 
                      /_/                                                                                 
    `);

    console.log('⏰ 已设置定时任务：每天凌晨2点清理过期文件和过期会话；每分钟检查一次日志表');

    // 启动即清理一次过期文件/会话（集群单实例执行，TTL 5 分钟覆盖 PM2 重启窗口，
    // 正常完成后立即释放，滚动重启后的新 worker 仍可重新清理）
    runOnOneInstance('startup-cleanup', 300, async () => {
      await cleanExpiredFiles();
      await cleanupExpiredSessions();
    });

    await initializeDatabase();
    await syncBannedIPsToRedis();

    // 实例心跳：注册表续期 + 存活实例数超预算告警（决策已在模块加载时完成，
    // 池限额不热改；此处只维持 scr:instances 存活状态，见 config/poolBudget.js）
    const dbLimits = await resolveDbLimits();
    startInstanceHeartbeat(redisClient, dbLimits);
    const deregisterOnExit = () => deregisterInstance(redisClient);
    process.once('SIGINT', deregisterOnExit);
    process.once('SIGTERM', deregisterOnExit);

    // 启动时立即清理一次日志表（避免上次运行残留的超大日志表拖慢请求），
    // 与每分钟的定时日志清理共用同一把锁，集群内只跑一个实例
    runOnOneInstance('cleanup-logs', 50, cleanupLogs);

    // 集群安全：只让第一个启动的 worker 清空在线状态。
    // PM2 集群下多个 worker 会同时执行到这里，若每个都 del，后启动的 worker 会
    // 清掉仍在运行的 worker 维护的在线状态，导致用户集体掉线。
    // 用 Redis SETNX 锁（带 60s 过期防止死锁）确保只执行一次。
    try {
      const lockKey = 'scr:startup-clear-online-lock';
      const acquired = await redisClient.set(lockKey, `${hostname()}:${process.pid}`, {
        NX: true,
        EX: 60
      });
      if (acquired === 'OK') {
        await redisClient.del('scr:online_users');
        await redisClient.del('scr:authenticated_users');
        console.log('🧹 首个 worker 已清空在线状态缓存');
      } else {
        console.log('🕐 在线状态由其他 worker 负责清理，跳过');
      }
    } catch (err) {
      console.error('清理在线状态失败:', err.message);
    }

    // backlog=1024：压测高峰 TCP 连接排队较多，默认 511 会被打满导致新连接被拒(502)
    server.listen({ port: PORT, host: '0.0.0.0', backlog: 1024 }, () => {
      console.log('🚀 服务器启动成功!');
      console.log(`📍 服务器运行在端口 ${PORT}`);
      console.log(`🔍 健康检查地址: http://localhost:${PORT}/health`);
      console.log(`🔐 会话检查地址: http://localhost:${PORT}/session-check`);
      console.log(`📊 会话调试地址: http://localhost:${PORT}/sessions`);
      console.log(`🌐 CORS: ${serverConfig.corsOrigin}`);
      console.log(`💡 会话模式: ${sessionConfig.expireMinutes}分钟过期`);

      const storageStatus = checkAvatarStorage();
      console.log(`💾 ${storageStatus.message}`);

      console.log('\n📋 服务器配置信息:');
      console.log(`   - Ping超时: ${io.engine.opts.pingTimeout}ms`);
      console.log(`   - Ping间隔: ${io.engine.opts.pingInterval}ms`);
      console.log(`   - 连接超时: ${io.engine.opts.connectTimeout}ms`);
      console.log(`   - 升级超时: ${io.engine.opts.upgradeTimeout}ms`);
      console.log(`   - 传输方式: ${io.engine.opts.transports.join(', ')}`);
      console.log(`   - 会话模式: ${sessionConfig.expireMinutes}分钟过期`);

      console.log(`---------------------------------------------------------`);
    });
  } catch (err) {
    console.error('💥 启动服务器失败:', err.message);
    process.exit(1);
  }
}

// SIGINT/SIGTERM 的优雅关闭统一在 setupSocketIO 中处理（见 src/socket/index.js）：
// 停止广播消费者（持久化 lastId）后退出进程，避免端口被一直占用导致 EADDRINUSE。

process.on('uncaughtException', (error) => {
  console.error('💥 未捕获的异常:', error);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('💥 未处理的Promise拒绝:', reason);
});

startServer();

export { server, app, io };
