const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'listen.db');
const LEGACY_ROOMS_FILE = path.join(__dirname, '..', 'data', 'rooms_storage.json');
const LEGACY_TOKENS_FILE = path.join(__dirname, '..', 'data', 'admin_tokens.json');

class DatabaseService {
  constructor(dbPath = DB_PATH) {
    this.dbPath = dbPath;
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    this.db = new DatabaseSync(this.dbPath);
    this.init();
    this.migrateLegacyJson();
  }

  init() {
    // 启用 WAL 模式与同步优化提升写入吞吐与并发度
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');

    // 1. 房间持久化表 (仅持久化长期房间，临时房间仅保存在内存)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS rooms (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_joined_at INTEGER NOT NULL,
        owner_user_id TEXT,
        admin_user_ids TEXT NOT NULL,
        playlist TEXT NOT NULL,
        current_index INTEGER NOT NULL DEFAULT -1,
        anchor_seconds REAL NOT NULL DEFAULT 0,
        loop_mode TEXT NOT NULL DEFAULT 'list',
        is_visible INTEGER NOT NULL DEFAULT 1,
        bitrate INTEGER NOT NULL DEFAULT 320000,
        password_hash TEXT,
        has_password INTEGER NOT NULL DEFAULT 0,
        version INTEGER NOT NULL DEFAULT 1,
        saved_state TEXT,
        updated_at INTEGER NOT NULL
      );
    `);

    // 2. 管理员 Token 认证会话表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS admin_tokens (
        token TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);

    // 预编译常用语句
    this.stmtSelectRooms = this.db.prepare('SELECT * FROM rooms ORDER BY created_at ASC');
    this.stmtDeleteRoom = this.db.prepare('DELETE FROM rooms WHERE id = ?');
    this.stmtCountRooms = this.db.prepare('SELECT count(*) as count FROM rooms');
    this.stmtClearRooms = this.db.prepare('DELETE FROM rooms');

    this.stmtUpsertRoom = this.db.prepare(`
      INSERT INTO rooms (
        id, name, created_at, last_joined_at, owner_user_id, admin_user_ids,
        playlist, current_index, anchor_seconds, loop_mode, is_visible,
        bitrate, password_hash, has_password, version, saved_state, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      ) ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        last_joined_at = excluded.last_joined_at,
        owner_user_id = excluded.owner_user_id,
        admin_user_ids = excluded.admin_user_ids,
        playlist = excluded.playlist,
        current_index = excluded.current_index,
        anchor_seconds = excluded.anchor_seconds,
        loop_mode = excluded.loop_mode,
        is_visible = excluded.is_visible,
        bitrate = excluded.bitrate,
        password_hash = excluded.password_hash,
        has_password = excluded.has_password,
        version = excluded.version,
        saved_state = excluded.saved_state,
        updated_at = excluded.updated_at
    `);

    this.stmtSelectTokens = this.db.prepare('SELECT * FROM admin_tokens WHERE expires_at > ?');
    this.stmtUpsertToken = this.db.prepare(`
      INSERT INTO admin_tokens (token, created_at, expires_at)
      VALUES (?, ?, ?)
      ON CONFLICT(token) DO UPDATE SET expires_at = excluded.expires_at
    `);
    this.stmtDeleteToken = this.db.prepare('DELETE FROM admin_tokens WHERE token = ?');
    this.stmtClearTokens = this.db.prepare('DELETE FROM admin_tokens');
    this.stmtCleanExpiredTokens = this.db.prepare('DELETE FROM admin_tokens WHERE expires_at <= ?');
  }

  /**
   * 平滑迁移旧版 data 目录下的 rooms_storage.json 与 admin_tokens.json
   */
  migrateLegacyJson() {
    try {
      if (fs.existsSync(LEGACY_ROOMS_FILE)) {
        const rowCount = this.stmtCountRooms.get().count;
        if (rowCount === 0) {
          const raw = fs.readFileSync(LEGACY_ROOMS_FILE, 'utf-8');
          const list = JSON.parse(raw);
          if (Array.isArray(list) && list.length > 0) {
            console.log(`[DatabaseService] Migrating ${list.length} rooms from legacy rooms_storage.json to SQLite...`);
            this.savePersistentRooms(list);
          }
        }
        // 迁移完成后删除旧 JSON 文件
        try {
          fs.unlinkSync(LEGACY_ROOMS_FILE);
          console.log('[DatabaseService] Cleaned up legacy rooms_storage.json');
        } catch (e) {
          // ignore
        }
      }
    } catch (e) {
      console.warn('[DatabaseService] Legacy rooms migration warning:', e.message);
    }

    try {
      if (fs.existsSync(LEGACY_TOKENS_FILE)) {
        const raw = fs.readFileSync(LEGACY_TOKENS_FILE, 'utf-8');
        const list = JSON.parse(raw);
        if (Array.isArray(list) && list.length > 0) {
          const now = Date.now();
          console.log(`[DatabaseService] Migrating ${list.length} tokens from legacy admin_tokens.json to SQLite...`);
          for (const item of list) {
            if (item.token && item.expiresAt > now) {
              this.stmtUpsertToken.run(item.token, item.createdAt || now, item.expiresAt);
            }
          }
        }
        // 迁移完成后删除旧 JSON 文件
        try {
          fs.unlinkSync(LEGACY_TOKENS_FILE);
          console.log('[DatabaseService] Cleaned up legacy admin_tokens.json');
        } catch (e) {
          // ignore
        }
      }
    } catch (e) {
      console.warn('[DatabaseService] Legacy tokens migration warning:', e.message);
    }
  }

  // ================= 房间存储相关方法 =================

  /**
   * 读取全部持久化长期房间
   */
  getPersistentRooms() {
    try {
      const rows = this.stmtSelectRooms.all();
      return rows.map(r => ({
        id: r.id,
        name: r.name,
        createdAt: r.created_at,
        lastJoinedAt: r.last_joined_at,
        ownerUserId: r.owner_user_id || null,
        adminUserIds: new Set(JSON.parse(r.admin_user_ids || '[]')),
        playlist: JSON.parse(r.playlist || '[]'),
        currentIndex: typeof r.current_index === 'number' ? r.current_index : -1,
        anchorSeconds: typeof r.anchor_seconds === 'number' ? r.anchor_seconds : 0,
        loopMode: r.loop_mode || 'list',
        isVisible: r.is_visible !== 0,
        isTemporary: false,
        bitrate: r.bitrate || 320000,
        passwordHash: r.password_hash || null,
        hasPassword: r.has_password === 1 || Boolean(r.password_hash),
        version: r.version || 1,
        savedState: r.saved_state ? JSON.parse(r.saved_state) : null
      }));
    } catch (e) {
      console.error('[DatabaseService] Failed to get persistent rooms:', e.message);
      return [];
    }
  }

  /**
   * 保存/同步所有长期房间
   * @param {Array|Map} rooms 
   */
  savePersistentRooms(rooms) {
    try {
      const list = Array.isArray(rooms) ? rooms : Array.from(rooms.values());
      const persistentRooms = list.filter(r => !r.isTemporary);
      const activeIds = persistentRooms.map(r => r.id);

      // 删除不再存在的长期房间
      if (activeIds.length === 0) {
        this.stmtClearRooms.run();
      } else {
        const placeholders = activeIds.map(() => '?').join(',');
        this.db.prepare(`DELETE FROM rooms WHERE id NOT IN (${placeholders})`).run(...activeIds);
      }

      // Upsert 每个长期房间
      const now = Date.now();
      for (const room of persistentRooms) {
        const adminArray = room.adminUserIds instanceof Set ? Array.from(room.adminUserIds) : (Array.isArray(room.adminUserIds) ? room.adminUserIds : []);
        const playlistJson = JSON.stringify(room.playlist || []);
        const savedStateJson = room.savedState ? JSON.stringify(room.savedState) : null;
        const anchorSec = typeof room.anchorSeconds === 'number' ? room.anchorSeconds : 0;
        const passHash = room.passwordHash || null;
        const hasPass = passHash ? 1 : 0;
        const isVis = room.isVisible !== false ? 1 : 0;
        const ver = typeof room.version === 'number' ? room.version : 1;
        const cIndex = typeof room.currentIndex === 'number' ? room.currentIndex : -1;

        this.stmtUpsertRoom.run(
          room.id,
          room.name || `音乐空间 ${room.id}`,
          room.createdAt || now,
          room.lastJoinedAt || now,
          room.ownerUserId || null,
          JSON.stringify(adminArray),
          playlistJson,
          cIndex,
          anchorSec,
          room.loopMode || 'list',
          isVis,
          room.bitrate || 320000,
          passHash,
          hasPass,
          ver,
          savedStateJson,
          now
        );
      }
    } catch (e) {
      console.error('[DatabaseService] Failed to save persistent rooms:', e.message);
    }
  }

  /**
   * 删除指定房间
   */
  deletePersistentRoom(roomId) {
    if (!roomId) return;
    try {
      this.stmtDeleteRoom.run(roomId.toUpperCase());
      this.stmtDeleteRoom.run(roomId);
    } catch (e) {
      console.error('[DatabaseService] Failed to delete room:', e.message);
    }
  }

  /**
   * 清空持久化房间表
   */
  clearPersistentRooms() {
    try {
      this.stmtClearRooms.run();
    } catch (e) {
      console.error('[DatabaseService] Failed to clear rooms:', e.message);
    }
  }

  // ================= 管理员 Token 相关方法 =================

  /**
   * 加载所有未过期的 Token
   */
  loadTokens() {
    try {
      const now = Date.now();
      this.stmtCleanExpiredTokens.run(now);
      const rows = this.stmtSelectTokens.all(now);
      const map = new Map();
      for (const row of rows) {
        map.set(row.token, {
          createdAt: row.created_at,
          expiresAt: row.expires_at
        });
      }
      return map;
    } catch (e) {
      console.error('[DatabaseService] Failed to load tokens:', e.message);
      return new Map();
    }
  }

  /**
   * 保存或更新单个 Token
   */
  saveToken(token, createdAt, expiresAt) {
    try {
      this.stmtUpsertToken.run(token, createdAt, expiresAt);
    } catch (e) {
      console.error('[DatabaseService] Failed to save token:', e.message);
    }
  }

  /**
   * 同步所有 Token
   */
  syncTokens(tokensMap) {
    try {
      const now = Date.now();
      this.stmtCleanExpiredTokens.run(now);
      const activeTokens = [];
      for (const [token, data] of tokensMap.entries()) {
        if (data.expiresAt > now) {
          activeTokens.push(token);
          this.stmtUpsertToken.run(token, data.createdAt || now, data.expiresAt);
        }
      }
      if (activeTokens.length === 0) {
        this.stmtClearTokens.run();
      } else {
        const placeholders = activeTokens.map(() => '?').join(',');
        this.db.prepare(`DELETE FROM admin_tokens WHERE token NOT IN (${placeholders})`).run(...activeTokens);
      }
    } catch (e) {
      console.error('[DatabaseService] Failed to sync tokens:', e.message);
    }
  }

  /**
   * 删除指定 Token
   */
  deleteToken(token) {
    try {
      this.stmtDeleteToken.run(token);
    } catch (e) {
      console.error('[DatabaseService] Failed to delete token:', e.message);
    }
  }

  /**
   * 清空全部 Token
   */
  clearTokens() {
    try {
      this.stmtClearTokens.run();
    } catch (e) {
      console.error('[DatabaseService] Failed to clear tokens:', e.message);
    }
  }

  close() {
    try {
      this.db.close();
    } catch (e) {
      // ignore
    }
  }
}

// 单例导出
const dbService = new DatabaseService();

module.exports = dbService;
module.exports.DatabaseService = DatabaseService;
module.exports.DB_PATH = DB_PATH;
