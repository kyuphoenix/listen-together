const crypto = require('crypto');
const neteaseService = require('./neteaseApi');
const configService = require('./configService');
const songStore = require('./songStore');
const db = require('./db');

const QUALITY_LEVELS = { standard: 128000, exhigh: 320000, lossless: 999000, hires: 1999000 };
function bitrateToLevel(br) {
  const n = Number(br) || 320000;
  if (n > 999000) return 'hires';
  if (n > 320000) return 'lossless';
  if (n > 128000) return 'exhigh';
  return 'standard';
}
function normalizeLevel(levelOrBr) {
  if (typeof levelOrBr === 'string') {
    const s = levelOrBr.trim().toLowerCase();
    if (QUALITY_LEVELS[s]) return s;
    const n = parseInt(s, 10);
    if (!isNaN(n)) return bitrateToLevel(n);
  }
  if (typeof levelOrBr === 'number') {
    return bitrateToLevel(levelOrBr);
  }
  return 'exhigh';
}
function levelToBitrate(level) {
  return QUALITY_LEVELS[level] || 320000;
}

// 距离播完还有这么多秒时，提前解析下一首直链，给客户端留出预缓冲时间。
const PREFETCH_LEAD_SECONDS = 15;
const URL_PRUNE_INTERVAL_TICKS = 3600;
// 切歌/歌曲自然播完时，服务端向后预留的未来缓冲空白期（毫秒），确保全体客户端有充足时间缓冲起播而不跳变
const SONG_TRANSITION_DELAY_MS = 4000;
const HIRES_TRANSITION_DELAY_MS = 8000;

/**
 * 房间数据管理与生命周期调度
 * 核心优化：
 * 1. 锚点时间 (anchorSeconds + anchorTimestamp) 代替整秒跳变与高频广播
 * 2. 异步切歌/Seek 竞态控制版本号 (version)
 * 3. 房间密码哈希存储 (SHA-256)，不持久化/内存暴露明文
 * 4. 关键重要状态（歌单、配置、播放状态）落盘与重启恢复
 */
class RoomManager {
  constructor() {
    this.rooms = new Map();
    this.newRooms = new WeakSet(); // Only newly created rooms may receive an initial recovery code.
    this.deletedRoomIds = new Set();
    this.clockTick = 0;
    this.io = null;
    this.loadPersistentRooms();
    this.startGlobalClock();
  }

  setIo(io) {
    this.io = io;
  }

  hashRoomPassword(roomId, password) {
    if (!password || typeof password !== 'string') return null;
    const trimmed = password.trim();
    if (!trimmed) return null;
    const normalizedId = (roomId || '').toUpperCase();
    return crypto.createHash('sha256').update(`${normalizedId}:${trimmed}`).digest('hex');
  }

  generateRoomId() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let id = '';
    for (let i = 0; i < 6; i++) {
      id += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return this.rooms.has(id) ? this.generateRoomId() : id;
  }

  /**
   * 从 SQLite 数据库读取持久化长期房间
   */
  loadPersistentRooms() {
    try {
      const list = db.getPersistentRooms();
      for (const r of list) {
        if (!r.id || r.isTemporary) continue;
        const room = {
          id: r.id,
          name: r.name || `音乐空间 ${r.id}`,
          createdAt: r.createdAt || Date.now(),
          lastJoinedAt: r.lastJoinedAt || Date.now(),
          ownerSocketId: null,
          ownerUserId: r.ownerUserId || null,
          adminUserIds: r.adminUserIds instanceof Set ? r.adminUserIds : new Set(r.adminUserIds || []),
          members: new Map(),
          // 歌单只保存歌曲 ID 引用，元数据与直链统一从全局歌曲缓存水合。
          playlist: this.normalizePlaylist(r.playlist || []),
          currentIndex: typeof r.currentIndex === 'number' ? r.currentIndex : -1,
          isPlaying: false, // 服务端重启后保持静止，等待成员重连进入后再激活
          anchorSeconds: typeof r.anchorSeconds === 'number' ? r.anchorSeconds : 0,
          anchorTimestamp: Date.now(),
          lastUpdateTimestamp: Date.now(),
          loopMode: r.loopMode || 'list',
          voteThreshold: typeof r.voteThreshold === 'number' ? r.voteThreshold : 50,
          activeVote: null,
          isTemporary: false,
          isVisible: r.isVisible !== false,
          level: bitrateToLevel(r.bitrate || 320000),
          bitrate: r.bitrate || 320000,
          passwordHash: r.passwordHash || null,
          hasPassword: Boolean(r.passwordHash),
          version: r.version || 1,
          savedState: r.savedState || null,
          cookiePool: db.getRoomCookies(r.id),
          cookiePoolCursor: 0
        };
        this.rooms.set(room.id, room);
      }
      console.log(`[RoomManager] Restored ${this.rooms.size} persistent rooms from SQLite database`);
    } catch (e) {
      console.warn('[RoomManager] Failed to load persistent rooms from SQLite:', e.message);
    }
  }

  /**
   * 保存关键长期房间数据至 SQLite 数据库
   */
  savePersistentRooms() {
    try {
      const list = [];
      for (const room of this.rooms.values()) {
        if (room.isTemporary) continue;
        // 兼容直接写入歌单的旧调用：先确保元数据进入全局缓存，落库仍只保存引用。
        for (const item of room.playlist) {
          if (item?.name && !songStore.getSong(item.id)) {
            songStore.upsert({
              id: item.id, name: item.name, artists: item.artists || item.artist,
              album: item.album, cover: item.cover, duration: item.duration
            });
          }
        }
        list.push({
          id: room.id,
          name: room.name,
          createdAt: room.createdAt,
          lastJoinedAt: room.lastJoinedAt,
          ownerUserId: room.ownerUserId,
          adminUserIds: Array.from(room.adminUserIds),
          // 只落库歌曲引用，元数据与直链由全局缓存按 ID 水合。
          playlist: room.playlist.map(item => ({
            uid: item.uid,
            id: String(item.id),
            ...(item.addedBy ? { addedBy: item.addedBy } : {}),
            ...(Number.isFinite(item.addedAt) ? { addedAt: item.addedAt } : {}),
            ...(Number(item.duration) > 0 ? { duration: Number(item.duration) } : {})
          })),
          currentIndex: room.currentIndex,
          anchorSeconds: this.getCurrentPlaybackSeconds(room),
          loopMode: room.loopMode,
          isVisible: room.isVisible,
          isTemporary: false,
          bitrate: room.bitrate,
          passwordHash: room.passwordHash,
          hasPassword: room.hasPassword,
          version: room.version,
          savedState: room.savedState
        });
      }
      db.savePersistentRooms(list);
    } catch (e) {
      console.error('[RoomManager] Save persistent rooms to SQLite error:', e.message);
    }
  }

  /**
   * 计算当前动态播放秒数（基于锚点时间）
   */
  getCurrentPlaybackSeconds(room) {
    if (!room) return 0;
    const baseSeconds = room.anchorSeconds || 0;
    if (!room.isPlaying) {
      return baseSeconds;
    }
    const now = Date.now();
    if (room.anchorTimestamp && now < room.anchorTimestamp) {
      return baseSeconds;
    }
    const elapsed = Math.max(0, (now - (room.anchorTimestamp || now)) / 1000);
    const total = baseSeconds + elapsed;
    const currentSong = room.currentIndex >= 0 && room.currentIndex < room.playlist.length
      ? room.playlist[room.currentIndex]
      : null;
    const maxDuration = currentSong ? (this.getSongDuration(currentSong) || Infinity) : Infinity;
    return Math.min(total, maxDuration);
  }


  /**
   * 歌单条目只保存歌曲 ID（+ 房间内的操作句柄 uid），
   * 名称、封面、时长和直链统一从全局歌曲缓存按 ID 解析。
   */
  normalizePlaylist(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(item => item && item.id).map(item => {
      const id = String(item.id);
      // 旧版本把完整歌曲对象写进歌单；升级时把其中的元数据补录进全局缓存，
      // 之后落库只保留引用。缺失元数据的新条目交给后续接口补全。
      if (!songStore.getSong(id) && (item.name || item.cover || Number(item.duration) > 0)) {
        songStore.upsert({
          id,
          name: item.name,
          artists: item.artists || item.artist,
          album: item.album,
          cover: item.cover,
          duration: item.duration,
          fee: item.fee
        });
      }
      const meta = songStore.getSong(id);
      return {
        uid: typeof item.uid === 'string' && item.uid ? item.uid : `${id}_${Math.random().toString(36).slice(2, 7)}`,
        id,
        ...(meta ? { name: meta.name, artists: meta.artists, album: meta.album, cover: meta.cover } : {}),
        ...(this.getSongDuration({ id, duration: item.duration }) > 0
          ? { duration: this.getSongDuration({ id, duration: item.duration }) } : {}),
        ...(item.addedBy ? { addedBy: item.addedBy } : {}),
        ...(Number.isFinite(item.addedAt) ? { addedAt: item.addedAt } : {})
      };
    });
  }

  /**
   * 把缓存里的歌曲信息与当前房间码率的直链合成为客户端可见条目。
   * 直链以全局缓存为准：别的房间刷新过后，这里立即拿到最新地址。
   */
  hydrateSong(room, item) {
    if (!item) return null;
    const id = String(item.id);
    const meta = songStore.getSong(id);
    const cached = songStore.getAudio(id, room.bitrate);
    const actualBitrate = (cached && Number.isFinite(cached.br) && cached.br > 0)
      ? cached.br
      : (Number.isFinite(item.actualBitrate) && item.actualBitrate > 0 ? item.actualBitrate : (item.bitrate || room.bitrate || 320000));
    const level = room.level || bitrateToLevel(room.bitrate);
    return {
      ...item,
      ...(meta ? { name: meta.name, artists: meta.artists, album: meta.album, cover: meta.cover } : {}),
      duration: this.getSongDuration(item),
      url: cached?.url || item.url || null,
      actualBitrate,
      bitrate: actualBitrate,
      level,
      size: cached?.size || item.size || 0,
      mediaType: cached?.type || item.mediaType || (actualBitrate >= 999000 ? 'flac' : 'mp3'),
      streamUrl: `/api/stream?id=${id}&br=${room.bitrate}`
    };
  }

  getSongDuration(item) {
    if (!item) return 0;
    const meta = songStore.getSong(item.id);
    if (meta && Number(meta.duration) > 0) return Number(meta.duration);
    return Number(item.duration) > 0 ? Number(item.duration) : 0;
  }

  getCookiePoolSummary(room) {
    const pool = Array.isArray(room?.cookiePool) ? room.cookiePool : [];
    return {
      totalCount: pool.length,
      validCount: pool.filter(c => c.isValid).length
    };
  }

  getPublicCookiePool(room, viewerUserId = null) {
    const pool = Array.isArray(room?.cookiePool) ? room.cookiePool : [];
    return pool.map(entry => ({
      id: entry.id,
      contributorName: entry.contributorName || '房内听友',
      isMine: Boolean(viewerUserId && entry.userId === viewerUserId),
      accountId: entry.accountId || '',
      nickname: entry.nickname || '网易云用户',
      avatarUrl: entry.avatarUrl || '',
      vipType: Number(entry.vipType || 0),
      isValid: Boolean(entry.isValid),
      invalidReason: entry.invalidReason || '',
      lastCheckedAt: Number(entry.lastCheckedAt || 0),
      lastUsedAt: Number(entry.lastUsedAt || 0),
      createdAt: Number(entry.createdAt || 0)
    }));
  }

  emitCookiePoolUpdated(room) {
    if (!room || !this.io) return;
    this.io.to(`room:${room.id}`).emit('room_cookies_updated', {
      roomId: room.id,
      ...this.getCookiePoolSummary(room)
    });
  }

  upsertRoomCookie(roomId, userId, username, account, cookie) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (!userId || !cookie) throw new Error('参数无效');
    if (!Array.isArray(room.cookiePool)) room.cookiePool = [];
    const now = Date.now();
    const existingIdx = room.cookiePool.findIndex(c => c.userId === userId);
    const entry = {
      id: existingIdx >= 0 ? room.cookiePool[existingIdx].id : `ck_${crypto.randomUUID()}`,
      roomId: room.id,
      userId,
      contributorName: username || '房内听友',
      accountId: String(account?.accountId || ''),
      nickname: String(account?.nickname || '网易云用户'),
      avatarUrl: String(account?.avatarUrl || ''),
      vipType: Number(account?.vipType || 0),
      cookie,
      isValid: true,
      invalidReason: '',
      lastCheckedAt: now,
      lastUsedAt: 0,
      createdAt: existingIdx >= 0 ? room.cookiePool[existingIdx].createdAt : now
    };
    if (existingIdx >= 0) room.cookiePool[existingIdx] = entry;
    else room.cookiePool.push(entry);
    if (!room.isTemporary) db.upsertRoomCookie(entry);
    this.emitCookiePoolUpdated(room);
    return entry;
  }

  removeRoomCookie(roomId, cookieId, callerUserId) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (!Array.isArray(room.cookiePool)) return false;
    const idx = room.cookiePool.findIndex(c => c.id === cookieId);
    if (idx === -1) throw new Error('未找到对应的 Cookie 记录');
    const entry = room.cookiePool[idx];
    if (entry.userId !== callerUserId) {
      const err = new Error('权限不足：只能移除自己贡献的 Cookie');
      err.statusCode = 403;
      throw err;
    }
    room.cookiePool.splice(idx, 1);
    if (room.cookiePoolCursor >= room.cookiePool.length) room.cookiePoolCursor = 0;
    if (!room.isTemporary) db.deleteRoomCookie(room.id, cookieId);
    this.emitCookiePoolUpdated(room);
    return true;
  }

  markRoomCookieInvalid(room, entry, reason) {
    if (!room || !entry) return;
    entry.isValid = false;
    entry.invalidReason = reason || '直链解析失败，Cookie 可能已失效';
    entry.lastCheckedAt = Date.now();
    if (!room.isTemporary) db.updateRoomCookieStatus(entry);
    this.emitCookiePoolUpdated(room);
  }

  /**
   * 解析单曲直链：
   * 1. 若房间有专属有效 Cookie 池，按轮询顺序使用房间 Cookie 解析；失效自动标记并切换下一个。
   * 2. 若无房间 Cookie 或全部失效，回退至全局缓存与服务端共享配置。
   * force=true 时跳过快取，用于直链失效后的重新解析。
   */
  async resolveSongAudio(room, song, { force = false } = {}) {
    const bitrate = room.bitrate || 320000;
    const level = room.level || bitrateToLevel(bitrate);
    if (!force && room.prefetch?.songUid === song.uid && room.prefetch.url) {
      return { url: room.prefetch.url, cached: true };
    }

    const pool = Array.isArray(room.cookiePool) ? room.cookiePool : [];
    const validEntries = pool.filter(c => c.isValid && c.cookie);
    if (validEntries.length > 0) {
      const startCursor = (room.cookiePoolCursor || 0) % validEntries.length;
      room.cookiePoolCursor = (startCursor + 1) % validEntries.length;

      for (let i = 0; i < validEntries.length; i++) {
        const entry = validEntries[(startCursor + i) % validEntries.length];
        if (!entry.isValid) continue;
        const result = await neteaseService.getSongUrl(song.id, level, {
          force: true,
          skipCache: true,
          skipUnblockMatch: true,
          cookieOverride: entry.cookie
        });
        const now = Date.now();
        entry.lastUsedAt = now;
        if (result?.success && result?.url) {
          entry.lastCheckedAt = now;
          if (!room.isTemporary) db.updateRoomCookieStatus(entry);
          return { ...result, usedCookieId: entry.id };
        }
        const reason = (result?.bizCode === 301 || result?.bizCode === 401 || result?.statusCode === 401)
          ? `登录态已失效或过期 (code ${result.bizCode || result.statusCode})`
          : (result?.message || '使用该 Cookie 解析直链失败');
        this.markRoomCookieInvalid(room, entry, reason);
      }
    }

    if (!force) {
      // 所有房间共享同一份缓存：同一首歌在有效期内直接复用，不再请求上游。
      const cached = songStore.getAudio(song.id, bitrate);
      if (cached?.url) return { ...cached, cached: true };
    }
    const result = await neteaseService.getSongUrl(song.id, level, force ? { force: true } : undefined);
    if (result?.url) songStore.putAudio(song.id, bitrate, result);
    return result || {};
  }

  /**
   * 提前解析下一首直链并广播给房间成员，供客户端预缓冲。
   * 同一首只预取一次；并发预取合并。
   */
  async prefetchNextSong(room, index) {
    const song = room.playlist[index];
    if (!song) return null;
    if (room.prefetch?.songUid === song.uid && room.prefetch.url) return room.prefetch;
    if (room.prefetchInflight === song.uid) return null;
    const bitrate = room.bitrate || 320000;
    const level = room.level || bitrateToLevel(bitrate);
    let url = room.prefetch?.songUid === song.uid ? room.prefetch.url : '';
    if (!url) {
      const hasValidRoomCookies = Array.isArray(room.cookiePool) && room.cookiePool.some(c => c.isValid && c.cookie);
      if (hasValidRoomCookies) {
        room.prefetchInflight = song.uid;
        try {
          const result = await this.resolveSongAudio(room, song, { force: true });
          url = result?.url || '';
        } catch { /* 预取失败不阻塞播放，切歌时会再解析 */ }
        finally { room.prefetchInflight = null; }
      } else {
        const cached = songStore.getAudio(song.id, bitrate);
        if (cached?.url) {
          url = cached.url;
        } else {
          room.prefetchInflight = song.uid;
          try {
            const result = await neteaseService.getSongUrl(song.id, level);
            if (result?.url) songStore.putAudio(song.id, bitrate, result);
            url = result?.url || '';
          } catch { /* 预取失败不阻塞播放，切歌时会再解析 */ }
          finally { room.prefetchInflight = null; }
        }
      }
    }
    if (!url || this.rooms.get(room.id) !== room) return null;
    room.prefetch = { songUid: song.uid, songId: song.id, url, at: Date.now() };
    this.io?.to(`room:${room.id}`).emit('song_url_prefetched', {
      songUid: song.uid, songId: song.id, url, streamUrl: `/api/stream?id=${song.id}&br=${bitrate}`
    });
    return room.prefetch;
  }

  /**
   * 创建房间
   */
  createRoom(name, hostName = '房主', options = {}, hostSocketId = null, hostUserId = null) {
    const id = this.generateRoomId();
    const isTemporary = !!options.isTemporary;
    const isVisible = options.isVisible !== false;
    const level = normalizeLevel(options.level || options.bitrate);
    const bitrate = levelToBitrate(level);
    const loopMode = options.loopMode === 'consume' ? 'consume' : 'list';
    const voteThreshold = Math.max(10, Math.min(100, parseInt(options.voteThreshold) || 50));
    const passwordHash = this.hashRoomPassword(id, options.password);
    const hasPassword = Boolean(passwordHash);

    const room = {
      id,
      name: name && name.trim() ? name.trim() : `音乐空间 ${id}`,
      createdAt: Date.now(),
      lastJoinedAt: Date.now(),
      ownerSocketId: hostSocketId,
      ownerUserId: hostUserId || hostSocketId,
      adminUserIds: new Set(),
      members: new Map(),
      playlist: [],
      currentIndex: -1,
      isPlaying: false,
      anchorSeconds: 0,
      anchorTimestamp: Date.now(),
      version: 1, // 递增版本号，用于控制异步竞态
      lastUpdateTimestamp: Date.now(),
      loopMode,
      voteThreshold,
      activeVote: null,
      isTemporary, // 是否临时房间
      isVisible, // 是否公开显示在大厅
      level, // 房间播放音质等级
      bitrate, // 房间播放音质码率
      passwordHash, // SHA-256 密码哈希（不持久化明文密码）
      hasPassword, // 是否需要密码（公开属性）
      savedState: null, // 普通房间全员离线保存状态
      cookiePool: [], // 房间专属 Cookie 贡献池（严格隔离，仅本房间使用）
      cookiePoolCursor: 0 // Cookie 池轮询游标
    };

    this.rooms.set(id, room);
    this.newRooms.add(room);
    console.log(`[RoomManager] Room created: ${room.name} (${id}), isTemporary: ${isTemporary}, isVisible: ${isVisible}, bitrate: ${bitrate}, hasPassword: ${hasPassword}`);

    if (!isTemporary) {
      this.savePersistentRooms();
    }

    return room;
  }

  issueRecoveryCode(room) {
    if (room?.isTemporary) return undefined;
    if (!this.newRooms.has(room) || this.rooms.get(room.id) !== room) {
      throw new Error('仅新建长期房间可签发恢复码');
    }
    const code = crypto.randomBytes(32).toString('base64url');
    const hash = crypto.createHash('sha256').update(code).digest('hex');
    if (!db.issueRecoveryCode(room.id, hash)) throw new Error('无法签发房主恢复码');
    return code;
  }

  recoverOwner(roomId, code, newUserId) {
    const invalid = () => Object.assign(new Error('房间或恢复码无效'), { code: 'INVALID_RECOVERY_CODE' });
    const room = typeof roomId === 'string' && this.getRoom(roomId);
    if (!room || room.isTemporary || typeof code !== 'string' || code.length !== 43 ||
        !/^[A-Za-z0-9_-]+$/.test(code) || typeof newUserId !== 'string' || !newUserId.trim()) {
      throw invalid();
    }
    const oldHash = crypto.createHash('sha256').update(code).digest('hex');
    const recoveryCode = crypto.randomBytes(32).toString('base64url');
    const newHash = crypto.createHash('sha256').update(recoveryCode).digest('hex');
    const admins = new Set(room.adminUserIds);
    admins.delete(room.ownerUserId);
    admins.delete(newUserId);
    const version = room.version + 1;
    // Compare-and-swap in SQLite before changing any live privileges or returning the new code.
    if (!db.recoverOwner(room.id, oldHash, newHash, newUserId, admins, version)) throw invalid();
    room.ownerUserId = newUserId;
    room.adminUserIds = admins;
    room.version = version;
    this.refreshMemberRoles(room);
    return { room, recoveryCode };
  }

  getRoom(roomId) {
    if (!roomId) return null;
    return this.rooms.get(roomId.toUpperCase()) || this.rooms.get(roomId) || null;
  }

  getMemberRole(room, socketId) {
    const member = room.members.get(socketId);
    if (!member) return 'none';
    if (member.userId === room.ownerUserId) {
      return 'owner';
    }
    if (room.adminUserIds.has(member.userId)) {
      return 'admin';
    }
    return 'member';
  }

  refreshMemberRoles(room) {
    room.ownerSocketId = null;
    for (const member of room.members.values()) {
      member.role = this.getMemberRole(room, member.socketId);
      if (member.role === 'owner' && !room.ownerSocketId) room.ownerSocketId = member.socketId;
    }
  }

  canControlPlayback(room, socketId) {
    const role = this.getMemberRole(room, socketId);
    return role === 'owner' || role === 'admin';
  }

  isOwner(room, socketId) {
    return this.getMemberRole(room, socketId) === 'owner';
  }

  listRooms() {
    const list = [];
    for (const [id, room] of this.rooms.entries()) {
      if (room.isVisible === false) continue;

      const rawSong = room.currentIndex >= 0 && room.currentIndex < room.playlist.length
        ? room.playlist[room.currentIndex]
        : null;
      const currentSong = rawSong ? this.hydrateSong(room, rawSong) : null;
      list.push({
        id: room.id,
        name: room.name,
        memberCount: room.members.size,
        songCount: room.playlist.length,
        currentSong: currentSong ? {
          name: currentSong.name,
          artists: currentSong.artists,
          cover: currentSong.cover
        } : null,
        isPlaying: room.isPlaying,
        isTemporary: room.isTemporary,
        isVisible: room.isVisible,
        level: room.level || bitrateToLevel(room.bitrate),
        bitrate: room.bitrate,
        hasPassword: room.hasPassword,
        createdAt: room.createdAt
      });
    }
    return list.sort((a, b) => b.createdAt - a.createdAt);
  }

  async addMember(roomId, socketId, username, userId = null, password = null) {
    const room = this.getRoom(roomId);
    if (!room) {
      const upperId = roomId ? roomId.toUpperCase() : '';
      if (this.deletedRoomIds.has(upperId) || this.deletedRoomIds.has(roomId)) {
        const err = new Error('该房间已删除');
        err.code = 'ROOM_DELETED';
        throw err;
      }
      const err = new Error('找不到该房间');
      err.code = 'ROOM_NOT_FOUND';
      throw err;
    }

    const actualUserId = userId || socketId;

    // 房间密码校验：房主免密进入，他人加入必须验证哈希
    if (room.hasPassword) {
      const isOwner = (room.ownerUserId && room.ownerUserId === actualUserId);
      if (!isOwner) {
        if (!password || !String(password).trim()) {
          const err = new Error('该房间需要密码');
          err.code = 'NEED_PASSWORD';
          throw err;
        }
        const testHash = this.hashRoomPassword(room.id, String(password).trim());
        if (testHash !== room.passwordHash) {
          const err = new Error('房间密码错误');
          err.code = 'WRONG_PASSWORD';
          throw err;
        }
      }
    }

    room.lastJoinedAt = Date.now();
    const firstMember = room.members.size === 0;
    if (firstMember && !room.ownerUserId && this.newRooms.has(room)) room.ownerUserId = actualUserId;
    const member = { socketId, userId: actualUserId, username: username || `听友_${socketId.slice(0, 4)}` };
    // Register before any await, so disconnect and concurrent joins see this membership.
    room.members.set(socketId, member);
    this.refreshMemberRoles(room);

    if (firstMember) {
      // 普通房间全员离线后重新进人，恢复之前保存的歌曲与秒数并刷新直链
      if (room.savedState) {
        console.log(`[RoomManager] Restoring room ${room.id} saved state: songId=${room.savedState.songId}, seconds=${room.savedState.currentSeconds}`);
        const savedSongId = room.savedState.songId;
        const savedSeconds = room.savedState.currentSeconds || 0;
        room.savedState = null;

        if (savedSongId && room.playlist.length > 0) {
          const songIndex = room.playlist.findIndex(s => s.id == savedSongId);
          if (songIndex !== -1) {
            room.currentIndex = songIndex;
            room.anchorSeconds = savedSeconds;
            room.anchorTimestamp = Date.now();
            room.isPlaying = true;
            room.version++;
            room.lastUpdateTimestamp = Date.now();

            const restoreVersion = room.version;
            const song = room.playlist[songIndex];
            try {
              const freshUrlResult = await this.resolveSongAudio(room, song);
              if (this.rooms.get(room.id) === room && room.version === restoreVersion && room.playlist[room.currentIndex] === song) {
                song.url = freshUrlResult.url || null;
                if (!song.url) room.isPlaying = false;
              }
            } catch (err) {
              console.warn('[RoomManager] Failed to fetch fresh song url on restore:', err.message);
            }
          }
        }
      } else if (room.playlist.length > 0 && room.currentIndex >= 0 && !room.isPlaying) {
        // 重启或首位成员重入激活
        room.anchorTimestamp = Date.now();
        room.isPlaying = true;
        room.version++;
      }
    }

    if (this.rooms.get(room.id) !== room || room.members.get(socketId) !== member) {
      throw new Error('加入已取消');
    }

    if (!room.isTemporary) {
      this.savePersistentRooms();
    }

    return room;
  }

  removeMember(socketId) {
    for (const [roomId, room] of this.rooms.entries()) {
      if (room.members.has(socketId)) {
        const member = room.members.get(socketId);
        room.members.delete(socketId);
        this.refreshMemberRoles(room);
        console.log(`[RoomManager] User ${member.username} (${member.role}) left room ${roomId}. Remaining: ${room.members.size}`);

        if (room.activeVote) {
          if (room.members.size === 0) {
            clearTimeout(room.activeVote.timer);
            room.activeVote = null;
          } else if (this.checkVotePassed(room, room.activeVote)) {
            this.applyVoteResult(room, room.activeVote, true, '投票通过');
          }
        }

        if (room.members.size === 0) {
          if (room.isTemporary) {
            // 临时房间：成员全离线，彻底销毁
            console.log(`[RoomManager] ⚡ Temporary room ${roomId} has 0 members. Auto-destroying room...`);
            this.rooms.delete(roomId);
            return { room, member, destroyed: true };
          } else {
            // 普通房间：保存当前歌曲id和秒数
            console.log(`[RoomManager] 💾 Persistent room ${roomId} has 0 members. Saving state...`);
            const currentSong = room.currentIndex >= 0 ? room.playlist[room.currentIndex] : null;
            const curSec = this.getCurrentPlaybackSeconds(room);
            room.isPlaying = false;
            room.anchorSeconds = curSec;
            room.anchorTimestamp = Date.now();
            room.version++;
            room.savedState = {
              songId: currentSong ? currentSong.id : null,
              currentSeconds: curSec,
              savedAt: Date.now()
            };
            this.savePersistentRooms();
            return { room, member, destroyed: false };
          }
        }

        return { room, member, destroyed: false };
      }
    }
    return null;
  }

  setAdmin(roomId, callerSocketId, targetSocketId) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (!this.isOwner(room, callerSocketId)) {
      throw new Error('权限不足：只有房主可以设置管理员');
    }

    const targetMember = room.members.get(targetSocketId);
    if (!targetMember) throw new Error('目标成员不存在或已离线');
    if (targetMember.role === 'owner') throw new Error('不能将房主设置为管理员');

    room.adminUserIds.add(targetMember.userId);
    this.refreshMemberRoles(room);
    room.version++;
    if (!room.isTemporary) this.savePersistentRooms();
    return { room, targetMember };
  }

  revokeAdmin(roomId, callerSocketId, targetSocketId) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (!this.isOwner(room, callerSocketId)) {
      throw new Error('权限不足：只有房主可以取消管理员');
    }

    const targetMember = room.members.get(targetSocketId);
    if (!targetMember) throw new Error('目标成员不存在或已离线');

    if (targetMember.role === 'owner') throw new Error('不能取消房主权限');
    room.adminUserIds.delete(targetMember.userId);
    this.refreshMemberRoles(room);
    room.version++;
    if (!room.isTemporary) this.savePersistentRooms();
    return { room, targetMember };
  }

  async updateRoomSettings(roomId, callerSocketId, settings) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (!this.isOwner(room, callerSocketId)) {
      throw new Error('权限不足：只有房主可以修改房间专属设置');
    }

    if (settings.level || settings.bitrate) {
      const newLevel = normalizeLevel(settings.level || settings.bitrate);
      const newBitrate = levelToBitrate(newLevel);
      if (newBitrate !== room.bitrate || newLevel !== room.level) {
        const currentSong = room.playlist[room.currentIndex];
        if (currentSong) {
          const member = room.members.get(callerSocketId);
          let freshUrl;
          try {
            freshUrl = await neteaseService.getSongUrl(currentSong.id, newLevel);
          } catch (e) {
            console.warn('[RoomManager] Failed to refresh song with new bitrate:', e.message);
          }
          // Recovery or disconnect may revoke this caller while the lookup is pending.
          if (this.rooms.get(room.id) !== room || room.members.get(callerSocketId) !== member || !this.isOwner(room, callerSocketId)) {
            throw new Error('权限不足：只有房主可以修改房间专属设置');
          }
          if (!freshUrl?.url) throw new Error(freshUrl?.message || '当前下载来源无法解析歌曲');
          if (room.playlist[room.currentIndex] === currentSong) {
            currentSong.url = freshUrl.url;
            currentSong.actualBitrate = freshUrl.br || newBitrate;
            currentSong.mediaType = freshUrl.type || (currentSong.actualBitrate >= 999000 ? 'flac' : 'mp3');
            currentSong.streamUrl = `/api/stream?id=${currentSong.id}&level=${newLevel}&br=${newBitrate}`;
          }
        }
        room.level = newLevel;
        room.bitrate = newBitrate;
      }
    }

    if (settings.isVisible !== undefined) {
      room.isVisible = !!settings.isVisible;
    }

    if (settings.name && settings.name.trim()) {
      room.name = settings.name.trim();
    }

    if (settings.voteThreshold !== undefined) {
      const v = parseInt(settings.voteThreshold);
      if (Number.isInteger(v) && v >= 10 && v <= 100) {
        room.voteThreshold = v;
      }
    }

    if (settings.loopMode !== undefined) {
      if (['list', 'consume'].includes(settings.loopMode)) {
        room.loopMode = settings.loopMode;
      }
    }

    room.version++;
    if (!room.isTemporary) this.savePersistentRooms();
    return room;
  }

  getRoomState(room) {
    if (!room) return null;
    const playlist = room.playlist.map(item => this.hydrateSong(room, item));
    const currentSong = room.currentIndex >= 0 && room.currentIndex < playlist.length
      ? playlist[room.currentIndex]
      : null;

    const membersList = Array.from(room.members.values()).map(m => ({
      socketId: m.socketId,
      username: m.username,
      role: this.getMemberRole(room, m.socketId)
    }));

    const curSec = this.getCurrentPlaybackSeconds(room);

    return {
      id: room.id,
      name: room.name,
      isTemporary: room.isTemporary,
      isVisible: room.isVisible,
      level: room.level || bitrateToLevel(room.bitrate),
      bitrate: room.bitrate,
      hasPassword: room.hasPassword,
      ownerSocketId: room.ownerSocketId,
      memberCount: room.members.size,
      members: membersList,
      playlist,
      currentIndex: room.currentIndex,
      currentSong,
      currentSeconds: curSec,
      anchorSeconds: room.anchorSeconds || 0,
      anchorTimestamp: room.anchorTimestamp || Date.now(),
      isPlaying: room.isPlaying,
      loopMode: room.loopMode || 'list',
      voteThreshold: room.voteThreshold ?? 50,
      cookiePoolCount: this.getCookiePoolSummary(room).totalCount,
      cookiePoolValidCount: this.getCookiePoolSummary(room).validCount,
      activeVote: room.activeVote ? {
        voteId: room.activeVote.id,
        type: room.activeVote.type,
        targetSongName: room.activeVote.targetSongName,
        initiatorName: room.activeVote.initiatorName,
        voteThreshold: room.activeVote.threshold,
        currentApprovals: this.countVoteApprovals(room, room.activeVote),
        totalMembers: room.members.size,
        duration: Math.max(0, Math.ceil((room.activeVote.expiresAt - Date.now()) / 1000))
      } : null,
      version: room.version || 1,
      serverTime: Date.now(),
      timestamp: Date.now()
    };
  }

  async addSong(roomId, songData, username = '房内听友', callerSocketId) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    const member = room.members.get(callerSocketId);
    const checkCanAdd = () => {
      if (this.rooms.get(room.id) !== room) throw new Error('房间不存在');
      if (callerSocketId !== undefined && (!member || room.members.get(callerSocketId) !== member)) {
        throw new Error('权限不足：请先加入房间');
      }
      const maxLen = configService.getRawConfig().room?.maxPlaylistLength || 100;
      if (room.playlist.length >= maxLen) throw new Error(`歌单已达到最大上限（${maxLen}首）`);
    };
    checkCanAdd();

    const targetBitrate = room.bitrate || 320000;
    // 先登记元数据到全局缓存，再解析直链（命中缓存时不会再请求上游）。
    songStore.upsert({
      id: songData.id,
      name: songData.name,
      artists: songData.artists,
      album: songData.album,
      cover: songData.cover,
      duration: Number.isFinite(songData.duration) && songData.duration > 0 ? songData.duration : 0
    });
    const urlResult = await this.resolveSongAudio(room, { uid: '', id: String(songData.id) });
    if (!urlResult?.url) throw new Error(urlResult?.message || '当前下载来源无法解析歌曲');
    if (Number(urlResult.duration) > 0) {
      songStore.upsert({ id: songData.id, duration: Number(urlResult.duration) });
    }

    // 歌单只保存歌曲 ID 引用；名称、封面、直链由全局缓存按 ID 水合。
    const songItem = {
      uid: `${songData.id}_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
      id: String(songData.id),
      addedBy: username,
      addedByUserId: member?.userId || null,
      addedAt: Date.now()
    };

    checkCanAdd();
    room.playlist.push(songItem);
    room.version++;

    if (room.currentIndex === -1) {
      room.currentIndex = room.playlist.length - 1;
      room.anchorSeconds = 0;
      room.anchorTimestamp = Date.now() + 2500;
      room.waitingBuffer = true;
      room.bufferHandshakeUid = songItem.uid;
      room.isPlaying = true;
      room.lastUpdateTimestamp = Date.now();
    }

    if (!room.isTemporary) this.savePersistentRooms();
    // 回给调用方（socket 确认）的是水合后的完整条目，歌单里仍只保存引用。
    return { room, songItem: this.hydrateSong(room, songItem) };
  }

  // 批量导入不逐首解析直链：几十首串行请求上游会拖慢、限流。
  // 歌单里非当前曲目的 url 保持 null，真正切到该曲时由 resolveSongAndAdvance 解析。
  async addSongs(roomId, songs, username = '房内听友', callerSocketId) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    const member = room.members.get(callerSocketId);
    const checkCanAdd = () => {
      if (this.rooms.get(room.id) !== room) throw new Error('房间不存在');
      if (callerSocketId !== undefined && (!member || room.members.get(callerSocketId) !== member)) {
        throw new Error('权限不足：请先加入房间');
      }
    };
    checkCanAdd();
    if (!Array.isArray(songs) || songs.length === 0) throw new Error('没有可导入的歌曲');
    if (songs.length > 500) throw new Error('单次最多导入 500 首歌曲');

    const maxLen = configService.getRawConfig().room?.maxPlaylistLength || 100;
    if (room.playlist.length >= maxLen) throw new Error(`歌单已达到最大上限（${maxLen}首）`);
    // 保持上游顺序；重复歌曲允许保留（现场版、不同音源常重复导入）。
    const candidates = songs.filter(song => song && /^[1-9]\d*$/.test(String(song.id)));
    if (candidates.length === 0) throw new Error('没有可导入的歌曲');
    const allowed = Math.max(0, maxLen - room.playlist.length);
    const added = [];
    for (const song of candidates.slice(0, allowed)) {
      songStore.upsert({
        id: song.id,
        name: song.name,
        artists: song.artists,
        album: song.album,
        cover: song.cover,
        duration: song.duration
      });
      added.push({
        uid: `${song.id}_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
        id: String(song.id),
        addedBy: username,
        addedByUserId: member?.userId || null,
        addedAt: Date.now(),
        ...(Number.isFinite(song.duration) && song.duration > 0 ? { duration: Math.round(song.duration) } : {})
      });
    }

    checkCanAdd();
    room.playlist.push(...added);
    room.version++;
    room.lastUpdateTimestamp = Date.now();

    // 空房间导入后直接以第一首作为当前曲目，并立即解析可播放直链。
    if (room.currentIndex === -1 && added.length > 0) {
      room.currentIndex = room.playlist.length - added.length;
      room.anchorSeconds = 0;
      room.anchorTimestamp = Date.now();
      room.isPlaying = true;
      const isHires = room.level === 'hires' || room.level === 'lossless' || (room.bitrate && room.bitrate >= 999000);
      await this.resolveSongAndAdvance(room, room.currentIndex, { transitionDelay: isHires ? 6000 : 2500 });
    }

    if (!room.isTemporary) this.savePersistentRooms();
    return { room, added: added.length, skipped: candidates.length - added.length };
  }

  reorderPlaylist(roomId, fromIndex, toIndex, callerSocketId) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (!this.canControlPlayback(room, callerSocketId)) {
      throw new Error('权限不足：仅房主和管理员可以调整歌单顺序');
    }

    if (fromIndex < 0 || fromIndex >= room.playlist.length || toIndex < 0 || toIndex >= room.playlist.length) {
      throw new Error('移动索引超出范围');
    }

    const currentPlayingSong = room.currentIndex >= 0 ? room.playlist[room.currentIndex] : null;

    const [movedItem] = room.playlist.splice(fromIndex, 1);
    room.playlist.splice(toIndex, 0, movedItem);

    if (currentPlayingSong) {
      room.currentIndex = room.playlist.findIndex(item => item.uid === currentPlayingSong.uid);
    }

    room.version++;
    if (!room.isTemporary) this.savePersistentRooms();
    return room;
  }

  removeSong(roomId, songUid, callerSocketId) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');

    const index = room.playlist.findIndex(s => s.uid === songUid);
    if (index === -1) return room;

    const targetSong = room.playlist[index];
    const member = callerSocketId ? room.members.get(callerSocketId) : null;
    const canControl = this.canControlPlayback(room, callerSocketId);
    const isAdder = Boolean(member && (
      (targetSong.addedByUserId && member.userId && targetSong.addedByUserId === member.userId) ||
      (targetSong.addedBy && member.username && targetSong.addedBy === member.username)
    ));

    if (!canControl && !isAdder) {
      throw new Error('权限不足：仅房主、管理员或点歌者本人可以移除歌曲');
    }

    const isCurrentPlaying = index === room.currentIndex;
    const removed = room.playlist[index];
    room.playlist.splice(index, 1);
    if (room.prefetch?.songUid === removed.uid) room.prefetch = null;
    room.version++;

    if (room.playlist.length === 0) {
      room.currentIndex = -1;
      room.isPlaying = false;
      room.anchorSeconds = 0;
      room.anchorTimestamp = Date.now();
    } else if (isCurrentPlaying) {
      if (room.currentIndex >= room.playlist.length) {
        room.currentIndex = 0;
      }
      room.anchorSeconds = 0;
      room.anchorTimestamp = Date.now();
      room.lastUpdateTimestamp = Date.now();
    } else if (index < room.currentIndex) {
      room.currentIndex -= 1;
    }

    if (!room.isTemporary) this.savePersistentRooms();
    return room;
  }

  /**
   * 直链过期自愈：任一成员上报后重新解析，把新直链广播给房间内所有成员。
   * 同一首歌的并发/短时重复上报合并为一次上游请求，避免一次断流打爆解析额度。
   */
  async refreshSongUrl(roomId, songUid, callerSocketId) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (!room.members.has(callerSocketId)) throw new Error('权限不足：请先加入房间');
    const song = room.playlist.find(item => item.uid === songUid);
    if (!song) throw new Error('歌曲不在当前歌单中');

    const now = Date.now();
    if (!room.urlRefreshAt) room.urlRefreshAt = new Map();
    const lastRefresh = room.urlRefreshAt.get(song.id) || 0;
    const streamUrl = `/api/stream?id=${song.id}&br=${room.bitrate}`;

    if (now - lastRefresh < 5000) {
      return { refreshed: false, url: song.url, streamUrl };
    }
    room.urlRefreshAt.set(song.id, now);

    // 清理已缓存的失效直链，确保强制获取最新上游地址
    songStore.deleteAudio(song.id, room.bitrate);

    const result = await this.resolveSongAudio(room, song, { force: true });
    if (!result?.url) throw new Error(result?.message || '当前下载来源无法解析歌曲');
    if (this.rooms.get(room.id) !== room || !room.playlist.includes(song)) {
      throw new Error('歌曲已不在当前歌单中');
    }

    if (room.prefetch?.songUid === song.uid) room.prefetch = null;
    song.url = result.url;
    if (Number(result.duration) > 0) songStore.upsert({ id: song.id, duration: Number(result.duration) });
    if (!room.isTemporary) this.savePersistentRooms();

    // 不递增 version：播放锚点未变，客户端只需替换音频源。
    this.io?.to(`room:${room.id}`).emit('song_url_refreshed', {
      songUid: song.uid, songId: song.id, url: song.url,
      streamUrl
    });
    return { refreshed: true, url: song.url, streamUrl };
  }

  /**
   * 异步切歌核心方法（带版本号竞态控制）
   */
  getTransitionDelay(room) {
    const isHiresOrLossless = room.level === 'hires' || room.level === 'lossless' || (room.bitrate && room.bitrate >= 999000);
    return isHiresOrLossless ? HIRES_TRANSITION_DELAY_MS : SONG_TRANSITION_DELAY_MS;
  }

  async resolveSongAndAdvance(room, targetIndex, { transitionDelay } = {}) {
    if (!room || targetIndex < 0 || targetIndex >= room.playlist.length) return;

    const opVersion = ++room.version;
    room.currentIndex = targetIndex;
    room.isPlaying = true;
    room.lastUpdateTimestamp = Date.now();

    const targetSong = room.playlist[targetIndex];

    try {
      const freshUrl = await this.resolveSongAudio(room, targetSong);
      if (room.prefetch?.songUid === targetSong.uid) room.prefetch = null;
      // 竞态防御：若期间有更新的切歌或操作发生，放弃当前较旧请求响应
      if (room.version !== opVersion) {
        console.log(`[RoomManager] Stale advance discarded for room ${room.id} (op: ${opVersion}, cur: ${room.version})`);
        return;
      }
      if (!freshUrl?.url) throw new Error(freshUrl?.message || '当前下载来源无法解析歌曲');
      targetSong.url = freshUrl.url;
      if (freshUrl.br) targetSong.actualBitrate = freshUrl.br;
      if (freshUrl.type) targetSong.mediaType = freshUrl.type;
      if (Number(freshUrl.duration) > 0) songStore.upsert({ id: targetSong.id, duration: Number(freshUrl.duration) });
      if (!room.isTemporary) this.savePersistentRooms();
    } catch (e) {
      if (room.version !== opVersion) return;
      room.isPlaying = false;
      targetSong.url = null;
      if (this.io) {
        this.io.to(`room:${room.id}`).emit('room_state', this.getRoomState(room));
        this.io.to(`room:${room.id}`).emit('error_message', { message: e.message || '无法从所选下载来源获取直链，已暂停播放' });
      }
      return;
    }

    // 设置锚点：在直链成功解析并即将广播给客户端时，设定未来锚点留出较充裕的缓冲空白期
    // Hi-Res 与无损大文件默认赋予 8s 缓冲等待期，标准音质 4s，配合主控端就绪握手瞬时起播
    const delay = transitionDelay !== undefined ? transitionDelay : this.getTransitionDelay(room);
    room.anchorSeconds = 0;
    room.anchorTimestamp = Date.now() + (delay > 0 ? delay : 0);
    room.waitingBuffer = true;
    room.bufferHandshakeUid = targetSong.uid;

    if (this.io) {
      this.io.to(`room:${room.id}`).emit('room_state', this.getRoomState(room));
      this.io.to(`room:${room.id}`).emit('song_changed', {
        currentIndex: room.currentIndex,
        currentSong: this.hydrateSong(room, room.playlist[room.currentIndex]),
        version: room.version
      });
    }
  }

  /**
   * 客户端缓冲就绪握手确认（方案2：消除大文件 Hi-Res 缓冲延迟导致的 7-8s 跳过前奏缺陷）
   */
  confirmBufferReady(roomId, songUid, socketId) {
    const room = this.getRoom(roomId);
    if (!room || !room.isPlaying || room.currentIndex < 0) return null;
    const currentSong = room.playlist[room.currentIndex];
    if (!currentSong || currentSong.uid !== songUid) return null;

    // 鉴权：房主、管理员、单人房间听众或当前首个在线成员
    const isController = this.canControlPlayback(room, socketId);
    const isEligible = isController || room.members.size === 1 ||
      [...room.members.keys()].indexOf(socketId) === 0;
    if (!isEligible) return null;

    const now = Date.now();
    // 仅在当前处于起播准备阶段（waitingBuffer 为 true，或还在初始 0 秒窗口内）响应握手
    const isInitialBufferWindow = room.waitingBuffer || (room.anchorSeconds === 0 && (now < room.anchorTimestamp || now - room.anchorTimestamp < 15000));
    if (!isInitialBufferWindow) return null;

    room.waitingBuffer = false;
    room.anchorSeconds = 0;
    // 预留 500ms 网络广播延迟，实现主控就绪后各端整齐在第 0 秒起播
    room.anchorTimestamp = now + 500;
    room.version++;
    room.lastUpdateTimestamp = now;

    if (this.io) {
      this.io.to(`room:${room.id}`).emit('playback_sync', {
        songUid: currentSong.uid,
        songId: currentSong.id,
        currentSeconds: 0,
        anchorSeconds: 0,
        anchorTimestamp: room.anchorTimestamp,
        duration: currentSong.duration,
        isPlaying: room.isPlaying,
        version: room.version,
        serverTime: now,
        timestamp: now
      });
    }
    return room;
  }

  playSongAt(roomId, index, callerSocketId) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (!this.canControlPlayback(room, callerSocketId)) {
      throw new Error('权限不足：仅房主和管理员可以切换歌曲');
    }

    if (index < 0 || index >= room.playlist.length) {
      throw new Error('歌曲索引超出范围');
    }

    this.resolveSongAndAdvance(room, index);
    return room;
  }

  togglePlayback(roomId, shouldPlay, callerSocketId) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (!this.canControlPlayback(room, callerSocketId)) {
      throw new Error('权限不足：仅房主和管理员可以控制播放/暂停');
    }

    if (room.currentIndex === -1 && room.playlist.length > 0) {
      room.currentIndex = 0;
    }

    const curSec = this.getCurrentPlaybackSeconds(room);
    const newPlayState = typeof shouldPlay === 'boolean' ? shouldPlay : !room.isPlaying;
    room.isPlaying = newPlayState;
    room.anchorSeconds = curSec;
    room.anchorTimestamp = Date.now();
    room.version++;
    room.lastUpdateTimestamp = Date.now();

    return room;
  }

  // Some search providers omit duration. Learn it once from the controller's
  // loaded media metadata, never replacing a known duration or a different track.
  reportDuration(roomId, songUid, seconds, socketId) {
    const room = this.getRoom(roomId);
    if (!room?.members.has(socketId)) return;
    // In an ownerless listening session the first online listener may supply
    // missing metadata only (no playback-control permission is granted).
    if (!this.canControlPlayback(room, socketId) && (room.members.keys().next().value !== socketId ||
        [...room.members.keys()].some(id => this.canControlPlayback(room, id)))) return;
    const song = room.playlist[room.currentIndex];
    if (!song || song.uid !== songUid || this.getSongDuration(song) > 0 ||
        !Number.isFinite(seconds) || seconds <= 0 || seconds > 86400) return;
    songStore.upsert({ id: song.id, duration: Math.round(seconds) });
    if (!room.isTemporary) this.savePersistentRooms();
    this.io?.to(`room:${room.id}`).emit('room_state', this.getRoomState(room));
  }

  seekPlayback(roomId, seconds, callerSocketId) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (!this.canControlPlayback(room, callerSocketId)) {
      throw new Error('权限不足：仅房主和管理员可以调整播放进度');
    }

    const currentSong = room.playlist[room.currentIndex];
    const maxDuration = currentSong ? this.getSongDuration(currentSong) : 0;
    const targetSec = Math.max(0, Math.min(seconds, maxDuration));

    room.anchorSeconds = targetSec;
    room.anchorTimestamp = Date.now();
    room.version++;
    room.lastUpdateTimestamp = Date.now();

    return room;
  }

  skipSong(roomId, direction = 1, callerSocketId) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (!this.canControlPlayback(room, callerSocketId)) {
      throw new Error('权限不足：仅房主和管理员可以切歌');
    }
    if (room.playlist.length === 0) return room;

    let nextIndex = room.currentIndex + direction;
    if (nextIndex >= room.playlist.length) {
      nextIndex = 0;
    } else if (nextIndex < 0) {
      nextIndex = room.playlist.length - 1;
    }

    this.resolveSongAndAdvance(room, nextIndex);
    return room;
  }

  countVoteApprovals(room, vote) {
    if (!vote || !room) return 0;
    let count = 0;
    for (const [socketId, decision] of vote.votes.entries()) {
      if (room.members.has(socketId) && decision === 'approve') {
        count++;
      }
    }
    return count;
  }

  checkVotePassed(room, vote) {
    const approvals = this.countVoteApprovals(room, vote);
    const total = room.members.size;
    if (total === 0) return false;
    const ratio = (approvals / total) * 100;
    return ratio >= vote.threshold;
  }

  initiateVote(roomId, callerSocketId, { type, songUid }) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    const member = room.members.get(callerSocketId);
    if (!member) throw new Error('权限不足：请先加入房间');

    if (room.activeVote) {
      if (Date.now() < room.activeVote.expiresAt) {
        throw new Error('当前已有正在进行的投票，请稍候');
      }
      clearTimeout(room.activeVote.timer);
      room.activeVote = null;
    }

    if (!['skip', 'remove_song'].includes(type)) {
      throw new Error('无效的投票类型');
    }

    let targetSongName = '当前歌曲';
    if (type === 'skip') {
      if (room.playlist.length === 0 || room.currentIndex < 0) {
        throw new Error('当前歌单为空，无法切歌');
      }
      const hydrated = this.hydrateSong(room, room.playlist[room.currentIndex]);
      targetSongName = hydrated?.name || '当前歌曲';
    } else if (type === 'remove_song') {
      const song = room.playlist.find(s => s.uid === songUid);
      if (!song) throw new Error('歌曲不在当前歌单中');
      const isAdder = Boolean(
        (song.addedByUserId && member.userId && song.addedByUserId === member.userId) ||
        (song.addedBy && member.username && song.addedBy === member.username)
      );
      if (isAdder) {
        this.removeSong(roomId, songUid, callerSocketId);
        return { immediate: true, vote: { type: 'remove_song', songUid, targetSongName: this.hydrateSong(room, song)?.name } };
      }
      const hydrated = this.hydrateSong(room, song);
      targetSongName = hydrated?.name || '未知歌曲';
    }

    const voteId = crypto.randomBytes(8).toString('hex');
    const durationSec = 20;
    const vote = {
      id: voteId,
      type,
      songUid: type === 'remove_song' ? songUid : null,
      targetSongName,
      initiatorSocketId: callerSocketId,
      initiatorName: member.username,
      votes: new Map([ [callerSocketId, 'approve'] ]),
      threshold: room.voteThreshold || 50,
      createdAt: Date.now(),
      expiresAt: Date.now() + durationSec * 1000,
      timer: null
    };

    vote.timer = setTimeout(() => {
      this.concludeVote(room.id, voteId, 'timeout');
    }, durationSec * 1000);

    room.activeVote = vote;

    // 检查是否单人或已达通过门槛
    if (this.checkVotePassed(room, vote)) {
      this.applyVoteResult(room, vote, true, '投票通过');
      return { immediate: true, vote };
    }

    if (this.io) {
      this.io.to(`room:${room.id}`).emit('vote_started', {
        voteId,
        type,
        targetSongName,
        initiatorName: member.username,
        initiatorSocketId: callerSocketId,
        duration: durationSec,
        voteThreshold: vote.threshold,
        currentApprovals: 1,
        totalMembers: room.members.size
      });
    }

    return { immediate: false, vote };
  }

  castVote(roomId, callerSocketId, voteId, decision) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (!room.members.has(callerSocketId)) throw new Error('权限不足：请先加入房间');
    const vote = room.activeVote;
    if (!vote || vote.id !== voteId || Date.now() >= vote.expiresAt) {
      throw new Error('投票已结束或不存在');
    }
    if (!['approve', 'reject'].includes(decision)) {
      throw new Error('无效的表决选项');
    }

    vote.votes.set(callerSocketId, decision);
    const approvals = this.countVoteApprovals(room, vote);
    const total = room.members.size;
    const ratio = total > 0 ? (approvals / total) * 100 : 0;

    if (this.io) {
      this.io.to(`room:${room.id}`).emit('vote_progress', {
        voteId,
        currentApprovals: approvals,
        totalMembers: total,
        ratio: Math.round(ratio)
      });
    }

    if (ratio >= vote.threshold) {
      this.applyVoteResult(room, vote, true, '投票通过（通过率已达标）');
    }
  }

  concludeVote(roomId, voteId, reason) {
    const room = this.getRoom(roomId);
    if (!room || !room.activeVote || room.activeVote.id !== voteId) return;
    const vote = room.activeVote;
    const passed = this.checkVotePassed(room, vote);
    this.applyVoteResult(room, vote, passed, passed ? '投票通过' : '投票超时，赞成率未达标');
  }

  applyVoteResult(room, vote, passed, reason) {
    clearTimeout(vote.timer);
    room.activeVote = null;

    if (this.io) {
      this.io.to(`room:${room.id}`).emit('vote_ended', {
        voteId: vote.id,
        passed,
        reason,
        type: vote.type,
        targetSongName: vote.targetSongName
      });
    }

    if (!passed) return;

    if (vote.type === 'skip') {
      if (room.playlist.length > 0) {
        const nextIndex = (room.currentIndex + 1) % room.playlist.length;
        this.resolveSongAndAdvance(room, nextIndex);
      }
    } else if (vote.type === 'remove_song') {
      const index = room.playlist.findIndex(s => s.uid === vote.songUid);
      if (index !== -1) {
        const isCurrentPlaying = index === room.currentIndex;
        const removed = room.playlist[index];
        room.playlist.splice(index, 1);
        if (room.prefetch?.songUid === removed.uid) room.prefetch = null;
        room.version++;

        if (room.playlist.length === 0) {
          room.currentIndex = -1;
          room.isPlaying = false;
          room.anchorSeconds = 0;
          room.anchorTimestamp = Date.now();
        } else if (isCurrentPlaying) {
          if (room.currentIndex >= room.playlist.length) {
            room.currentIndex = 0;
          }
          this.resolveSongAndAdvance(room, room.currentIndex);
        } else if (index < room.currentIndex) {
          room.currentIndex -= 1;
        }

        if (!room.isTemporary) this.savePersistentRooms();
        if (this.io) {
          this.io.to(`room:${room.id}`).emit('room_state', this.getRoomState(room));
          this.io.to(`room:${room.id}`).emit('system_notice', { message: `投票通过：已将《${vote.targetSongName}》移出歌单` });
        }
      }
    }
  }

  deleteRoom(roomId, callerSocketId = null) {
    const room = this.getRoom(roomId);
    if (!room) {
      const upperId = roomId ? roomId.toUpperCase() : '';
      if (this.deletedRoomIds.has(upperId) || this.deletedRoomIds.has(roomId)) {
        const err = new Error('该房间已删除');
        err.code = 'ROOM_DELETED';
        throw err;
      }
      const err = new Error('找不到该房间');
      err.code = 'ROOM_NOT_FOUND';
      throw err;
    }

    if (callerSocketId && !this.isOwner(room, callerSocketId)) {
      throw new Error('权限不足：只有房主可以删除房间');
    }

    this.rooms.delete(room.id);
    if (Array.isArray(room.cookiePool)) room.cookiePool = [];
    this.deletedRoomIds.add(room.id);
    if (this.deletedRoomIds.size > 2000) {
      const first = this.deletedRoomIds.values().next().value;
      this.deletedRoomIds.delete(first);
    }
    db.deleteAllRoomCookies(room.id);
    db.deletePersistentRoom(room.id);
    this.savePersistentRooms();
    console.log(`[RoomManager] Room ${room.id} deleted. Total deleted tracked: ${this.deletedRoomIds.size}`);
    return true;
  }

  dissolveRoom(roomId) {
    try {
      return this.deleteRoom(roomId);
    } catch (e) {
      return false;
    }
  }

  /**
   * 检查长期房间未活跃状态：n天无人加入则自动删除 (n由admin配置)
   */
  checkInactiveRooms(overrideMaxDays = null) {
    const maxDays = overrideMaxDays !== null ? overrideMaxDays : (configService.getRawConfig().room?.maxInactiveDays || 7);
    const maxInactiveMs = maxDays * 24 * 60 * 60 * 1000;
    const now = Date.now();
    let deletedCount = 0;

    for (const [roomId, room] of this.rooms.entries()) {
      if (!room.isTemporary && room.members.size === 0) {
        const lastActivity = room.lastJoinedAt || room.createdAt || now;
        const inactiveTime = now - lastActivity;
        if (inactiveTime >= maxInactiveMs) {
          console.log(`[RoomManager] ⌛ Persistent room ${roomId} (${room.name}) inactive for >= ${maxDays} days. Auto-deleting room...`);
          this.deleteRoom(roomId);
          deletedCount++;
          if (this.io) {
            this.io.emit('rooms_updated', this.listRooms());
          }
        }
      }
    }
    return deletedCount;
  }

  clearRoomPlaylist(roomId) {
    const room = this.getRoom(roomId);
    if (!room) return null;
    room.playlist = [];
    room.prefetch = null;
    room.currentIndex = -1;
    room.anchorSeconds = 0;
    room.anchorTimestamp = Date.now();
    room.isPlaying = false;
    room.version++;
    if (!room.isTemporary) this.savePersistentRooms();
    return room;
  }

  /**
   * 全局调度时钟：
   * 1. 取消每秒全量广播，改为内部计算自然播完切歌
   * 2. 低频校准广播（每 15 秒向活跃房间发送一次低开销校准包）
   * 3. 彻底减少 93% 以上的网络推送开销与整秒跳变问题
   */
  startGlobalClock() {
    this.clockTimer = setInterval(() => {
      this.onClockTick();
    }, 1000);
    if (this.clockTimer && typeof this.clockTimer.unref === 'function') {
      this.clockTimer.unref();
    }
  }

  onClockTick() {
    this.clockTick = (this.clockTick || 0) + 1;

    // 每 30 秒执行一次长期未活跃房间自动清理检查
    if (this.clockTick % 30 === 0) {
      this.checkInactiveRooms();
    }

    // 每 15 秒发送一次低频校准信号 (Low-frequency calibration)
    const isCalibrationTick = this.clockTick % 15 === 0;

    // 每小时清理 7 天未更新的直链缓存
    if (this.clockTick % URL_PRUNE_INTERVAL_TICKS === 0) {
      songStore.prune();
    }

      for (const [roomId, room] of this.rooms.entries()) {
        if (!room.isPlaying || room.currentIndex === -1 || room.playlist.length === 0) {
          continue;
        }

        const rawSong = room.playlist[room.currentIndex];
        if (!rawSong) continue;
        const currentSong = this.hydrateSong(room, rawSong);

        const curSeconds = this.getCurrentPlaybackSeconds(room);
        const duration = this.getSongDuration(currentSong);

        // 自然播放结束检测
        if (duration > 0 && curSeconds >= duration) {
          if (room.loopMode === 'consume') {
            const finishedUid = currentSong.uid;
            const index = room.playlist.findIndex(s => s.uid === finishedUid);
            if (index !== -1) {
              room.playlist.splice(index, 1);
              if (room.prefetch?.songUid === finishedUid) room.prefetch = null;
              room.version++;
            }
            if (room.playlist.length === 0) {
              room.currentIndex = -1;
              room.isPlaying = false;
              room.anchorSeconds = 0;
              room.anchorTimestamp = Date.now();
              if (!room.isTemporary) this.savePersistentRooms();
              if (this.io) {
                this.io.to(`room:${roomId}`).emit('room_state', this.getRoomState(room));
              }
            } else {
              if (room.currentIndex >= room.playlist.length) {
                room.currentIndex = 0;
              }
              this.resolveSongAndAdvance(room, room.currentIndex);
            }
          } else {
            if (room.playlist.length > 1) {
              const nextIndex = (room.currentIndex + 1) % room.playlist.length;
              this.resolveSongAndAdvance(room, nextIndex);
            } else {
              // 单曲循环重播：同样留出充裕缓冲空白期并启用就绪握手
              room.anchorSeconds = 0;
              room.anchorTimestamp = Date.now() + this.getTransitionDelay(room);
              room.waitingBuffer = true;
              room.bufferHandshakeUid = currentSong.uid;
              room.version++;
              room.prefetch = null;
              if (this.io) {
                this.io.to(`room:${roomId}`).emit('playback_sync', {
                  songUid: currentSong.uid,
                  songId: currentSong.id,
                  currentSeconds: 0,
                  anchorSeconds: 0,
                  anchorTimestamp: room.anchorTimestamp,
                  duration,
                  isPlaying: room.isPlaying,
                  version: room.version,
                  serverTime: Date.now(),
                  timestamp: Date.now()
                });
              }
            }
          }
        } else if (isCalibrationTick && this.io && room.members.size > 0) {
          // 低频漂移校准包
          this.io.to(`room:${roomId}`).emit('playback_sync', {
            songUid: currentSong.uid,
            songId: currentSong.id,
            currentSeconds: Math.floor(curSeconds),
            anchorSeconds: room.anchorSeconds,
            anchorTimestamp: room.anchorTimestamp,
            duration,
            isPlaying: room.isPlaying,
            version: room.version,
            serverTime: Date.now(),
            timestamp: Date.now()
          });
        }

        // 如果处于 waitingBuffer 状态且已超过安全超时窗口（超时无就绪握手），自动解除等待避免挂起
        if (room.waitingBuffer && Date.now() > room.anchorTimestamp + 2000) {
          room.waitingBuffer = false;
        }

        // 方案4：激进预缓冲（Hi-Res/无损提前50秒预取，标准音质提前25秒，短音频自适应）
        const prefetchLead = this.getPrefetchLeadSeconds(room, duration);
        if (duration > 0 && room.playlist.length > 1 &&
            duration - curSeconds <= prefetchLead) {
          this.prefetchNextSong(room, (room.currentIndex + 1) % room.playlist.length);
        }
      }
    }

  /**
   * 计算音质自适应的提前预取阈值秒数
   */
  getPrefetchLeadSeconds(room, duration) {
    const isHiresOrLossless = room.level === 'hires' || room.level === 'lossless' || (room.bitrate && room.bitrate >= 999000);
    const targetLead = isHiresOrLossless ? 50 : 25;
    return duration > 0 ? Math.min(targetLead, Math.max(15, Math.floor(duration * 0.5))) : targetLead;
  }

  stopGlobalClock() {
    if (this.clockTimer) {
      clearInterval(this.clockTimer);
      this.clockTimer = null;
    }
  }
}

module.exports = new RoomManager();
