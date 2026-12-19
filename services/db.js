const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'listen.db');

class DatabaseService {
  constructor(dbPath = DB_PATH) {
    this.dbPath = dbPath;
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    this.db = new DatabaseSync(this.dbPath);
    this.init();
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
        vote_threshold INTEGER NOT NULL DEFAULT 50,
        is_visible INTEGER NOT NULL DEFAULT 1,
        bitrate INTEGER NOT NULL DEFAULT 320000,
        password_hash TEXT,
        recovery_code_hash TEXT,
        has_password INTEGER NOT NULL DEFAULT 0,
        version INTEGER NOT NULL DEFAULT 1,
        saved_state TEXT,
        updated_at INTEGER NOT NULL
      );
    `);

    try {
      this.db.exec("ALTER TABLE rooms ADD COLUMN vote_threshold INTEGER NOT NULL DEFAULT 50;");
    } catch {}

    // 2. 管理员 Token 认证会话表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS admin_tokens (
        token TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);

    // 3. 全局歌曲缓存（元数据 + 封面）与按码率缓存的音频直链
    //    所有房间共享同一条歌曲数据，房间歌单只保存歌曲 ID 引用。
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS songs (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        artists TEXT NOT NULL DEFAULT '',
        album TEXT NOT NULL DEFAULT '',
        cover TEXT NOT NULL DEFAULT '',
        duration INTEGER NOT NULL DEFAULT 0,
        fee INTEGER,
        updated_at INTEGER NOT NULL
      );
    `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS song_urls (
        id TEXT NOT NULL,
        br INTEGER NOT NULL,
        payload TEXT NOT NULL,
        resolved_at INTEGER NOT NULL,
        PRIMARY KEY (id, br)
      );
    `);

    // 预编译常用语句
    this.stmtSelectRooms = this.db.prepare('SELECT * FROM rooms ORDER BY created_at ASC');
    this.stmtDeleteRoom = this.db.prepare('DELETE FROM rooms WHERE id = ?');
    this.stmtCountRooms = this.db.prepare('SELECT count(*) as count FROM rooms');
    this.stmtClearRooms = this.db.prepare('DELETE FROM rooms');

    this.stmtIssueRecoveryCode = this.db.prepare(`
      UPDATE rooms SET recovery_code_hash = ?, updated_at = ?
      WHERE id = ? AND recovery_code_hash IS NULL
    `);
    this.stmtRecoverOwner = this.db.prepare(`
      UPDATE rooms SET recovery_code_hash = ?, owner_user_id = ?, admin_user_ids = ?, version = ?, updated_at = ?
      WHERE id = ? AND recovery_code_hash = ?
    `);

    this.stmtUpsertRoom = this.db.prepare(`
      INSERT INTO rooms (
        id, name, created_at, last_joined_at, owner_user_id, admin_user_ids,
        playlist, current_index, anchor_seconds, loop_mode, vote_threshold, is_visible,
        bitrate, password_hash, has_password, version, saved_state, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      ) ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        last_joined_at = excluded.last_joined_at,
        -- Only the recovery CAS may replace an established owner.
        owner_user_id = COALESCE(rooms.owner_user_id, excluded.owner_user_id),
        admin_user_ids = excluded.admin_user_ids,
        playlist = excluded.playlist,
        current_index = excluded.current_index,
        anchor_seconds = excluded.anchor_seconds,
        loop_mode = excluded.loop_mode,
        vote_threshold = excluded.vote_threshold,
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

    // 歌曲缓存语句
    this.stmtUpsertSong = this.db.prepare(`
      INSERT INTO songs (id, name, artists, album, cover, duration, fee, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name, artists = excluded.artists, album = excluded.album,
        cover = excluded.cover, duration = excluded.duration, fee = excluded.fee,
        updated_at = excluded.updated_at
    `);
    this.stmtSelectSong = this.db.prepare('SELECT * FROM songs WHERE id = ?');
    this.stmtUpsertSongUrl = this.db.prepare(`
      INSERT INTO song_urls (id, br, payload, resolved_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(id, br) DO UPDATE SET
        payload = excluded.payload, resolved_at = excluded.resolved_at
    `);
    this.stmtSelectSongUrl = this.db.prepare('SELECT * FROM song_urls WHERE id = ? AND br = ?');
    this.stmtDeleteSongAudio = this.db.prepare('DELETE FROM song_urls WHERE id = ? AND br = ?');
    this.stmtClearSongAudios = this.db.prepare('DELETE FROM song_urls WHERE id = ?');
    this.stmtPruneSongUrls = this.db.prepare('DELETE FROM song_urls WHERE resolved_at < ?');
    this.stmtClearSongs = this.db.prepare('DELETE FROM songs');
    this.stmtClearSongUrls = this.db.prepare('DELETE FROM song_urls');

    // 4. 房间专属 Cookie 池表（仅持久化长期房间的贡献 Cookie，不对外回显原值）
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS room_cookies (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        contributor_name TEXT NOT NULL DEFAULT '',
        account_id TEXT NOT NULL DEFAULT '',
        nickname TEXT NOT NULL DEFAULT '',
        avatar_url TEXT NOT NULL DEFAULT '',
        vip_type INTEGER NOT NULL DEFAULT 0,
        cookie TEXT NOT NULL,
        is_valid INTEGER NOT NULL DEFAULT 1,
        invalid_reason TEXT NOT NULL DEFAULT '',
        last_checked_at INTEGER NOT NULL DEFAULT 0,
        last_used_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        UNIQUE(room_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_room_cookies_room_id ON room_cookies(room_id);
    `);
    this.stmtSelectRoomCookies = this.db.prepare('SELECT * FROM room_cookies WHERE room_id = ? ORDER BY created_at ASC');
    this.stmtUpsertRoomCookie = this.db.prepare(`
      INSERT INTO room_cookies (
        id, room_id, user_id, contributor_name, account_id, nickname, avatar_url,
        vip_type, cookie, is_valid, invalid_reason, last_checked_at, last_used_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(room_id, user_id) DO UPDATE SET
        id = excluded.id,
        contributor_name = excluded.contributor_name,
        account_id = excluded.account_id,
        nickname = excluded.nickname,
        avatar_url = excluded.avatar_url,
        vip_type = excluded.vip_type,
        cookie = excluded.cookie,
        is_valid = excluded.is_valid,
        invalid_reason = excluded.invalid_reason,
        last_checked_at = excluded.last_checked_at,
        last_used_at = excluded.last_used_at
    `);
    this.stmtUpdateRoomCookieStatus = this.db.prepare(`
      UPDATE room_cookies SET is_valid = ?, invalid_reason = ?, last_checked_at = ?, last_used_at = ?
      WHERE id = ? AND room_id = ?
    `);
    this.stmtDeleteRoomCookie = this.db.prepare('DELETE FROM room_cookies WHERE id = ? AND room_id = ?');
    this.stmtDeleteAllRoomCookies = this.db.prepare('DELETE FROM room_cookies WHERE room_id = ?');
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
        voteThreshold: typeof r.vote_threshold === 'number' ? r.vote_threshold : 50,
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
          typeof room.voteThreshold === 'number' ? room.voteThreshold : 50,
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

  // These operations must report SQLite failures to the caller, unlike periodic snapshots.
  issueRecoveryCode(roomId, hash) {
    return this.stmtIssueRecoveryCode.run(hash, Date.now(), roomId).changes === 1;
  }

  recoverOwner(roomId, oldHash, newHash, ownerUserId, adminUserIds, version) {
    return this.stmtRecoverOwner.run(
      newHash, ownerUserId, JSON.stringify([...adminUserIds]), version, Date.now(), roomId, oldHash
    ).changes === 1;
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

  // ================= 歌曲缓存相关方法 =================

  getSong(id) {
    try {
      const row = this.stmtSelectSong.get(String(id));
      return row ? this.mapSongRow(row) : null;
    } catch (e) {
      console.error('[DatabaseService] Failed to get song:', e.message);
      return null;
    }
  }

  getSongs(ids) {
    const list = [...new Set(ids.map(String))];
    const result = new Map();
    for (let i = 0; i < list.length; i += 200) {
      const chunk = list.slice(i, i + 200);
      if (chunk.length === 0) continue;
      try {
        const rows = this.db
          .prepare(`SELECT * FROM songs WHERE id IN (${chunk.map(() => '?').join(',')})`)
          .all(...chunk);
        for (const row of rows) result.set(row.id, this.mapSongRow(row));
      } catch (e) {
        console.error('[DatabaseService] Failed to get songs:', e.message);
      }
    }
    return result;
  }

  mapSongRow(row) {
    return {
      id: row.id,
      name: row.name || '',
      artists: row.artists || '',
      album: row.album || '',
      cover: row.cover || '',
      duration: row.duration || 0,
      ...(typeof row.fee === 'number' ? { fee: row.fee } : {}),
      updatedAt: row.updated_at
    };
  }

  saveSong(song) {
    try {
      this.stmtUpsertSong.run(
        String(song.id), song.name || '', song.artists || '', song.album || '',
        song.cover || '', Math.max(0, Math.round(song.duration || 0)),
        typeof song.fee === 'number' ? song.fee : null, Date.now()
      );
    } catch (e) {
      console.error('[DatabaseService] Failed to save song:', e.message);
    }
  }

  getSongAudio(id, br) {
    try {
      const row = this.stmtSelectSongUrl.get(String(id), Number(br));
      if (!row) return null;
      return { payload: JSON.parse(row.payload), resolvedAt: row.resolved_at };
    } catch (e) {
      console.error('[DatabaseService] Failed to get song url:', e.message);
      return null;
    }
  }

  saveSongAudio(id, br, payload, resolvedAt = Date.now()) {
    try {
      this.stmtUpsertSongUrl.run(String(id), Number(br), JSON.stringify(payload), resolvedAt);
    } catch (e) {
      console.error('[DatabaseService] Failed to save song url:', e.message);
    }
  }

  deleteSongAudio(id, br) {
    try {
      this.stmtDeleteSongAudio.run(String(id), Number(br));
    } catch (e) {
      console.error('[DatabaseService] Failed to delete song url:', e.message);
    }
  }

  clearSongAudios(id) {
    try {
      this.stmtClearSongAudios.run(String(id));
    } catch (e) {
      console.error('[DatabaseService] Failed to clear song urls:', e.message);
    }
  }

  pruneSongAudios(before) {
    try {
      return this.stmtPruneSongUrls.run(before).changes;
    } catch (e) {
      console.error('[DatabaseService] Failed to prune song urls:', e.message);
      return 0;
    }
  }

  clearSongs() {
    try {
      this.stmtClearSongUrls.run();
      this.stmtClearSongs.run();
    } catch (e) {
      console.error('[DatabaseService] Failed to clear songs:', e.message);
    }
  }

  getRoomCookies(roomId) {
    try {
      return this.stmtSelectRoomCookies.all(roomId).map(row => ({
        id: row.id,
        roomId: row.room_id,
        userId: row.user_id,
        contributorName: row.contributor_name || '',
        accountId: row.account_id || '',
        nickname: row.nickname || '',
        avatarUrl: row.avatar_url || '',
        vipType: Number(row.vip_type || 0),
        cookie: row.cookie,
        isValid: Boolean(row.is_valid),
        invalidReason: row.invalid_reason || '',
        lastCheckedAt: Number(row.last_checked_at || 0),
        lastUsedAt: Number(row.last_used_at || 0),
        createdAt: Number(row.created_at || 0)
      }));
    } catch (e) {
      console.error('[DatabaseService] Failed to load room cookies:', e.message);
      return [];
    }
  }

  upsertRoomCookie(entry) {
    try {
      this.stmtUpsertRoomCookie.run(
        entry.id, entry.roomId, entry.userId, entry.contributorName || '',
        entry.accountId || '', entry.nickname || '', entry.avatarUrl || '',
        Number(entry.vipType || 0), entry.cookie, entry.isValid ? 1 : 0,
        entry.invalidReason || '', Number(entry.lastCheckedAt || 0),
        Number(entry.lastUsedAt || 0), Number(entry.createdAt || Date.now())
      );
    } catch (e) {
      console.error('[DatabaseService] Failed to save room cookie:', e.message);
    }
  }

  updateRoomCookieStatus(entry) {
    try {
      this.stmtUpdateRoomCookieStatus.run(
        entry.isValid ? 1 : 0, entry.invalidReason || '',
        Number(entry.lastCheckedAt || 0), Number(entry.lastUsedAt || 0),
        entry.id, entry.roomId
      );
    } catch (e) {
      console.error('[DatabaseService] Failed to update room cookie status:', e.message);
    }
  }

  deleteRoomCookie(roomId, cookieId) {
    try {
      this.stmtDeleteRoomCookie.run(cookieId, roomId);
    } catch (e) {
      console.error('[DatabaseService] Failed to delete room cookie:', e.message);
    }
  }

  deleteAllRoomCookies(roomId) {
    try {
      this.stmtDeleteAllRoomCookies.run(roomId);
    } catch (e) {
      console.error('[DatabaseService] Failed to clear room cookies:', e.message);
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
