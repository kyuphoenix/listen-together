const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const neteaseService = require('./neteaseApi');
const configService = require('./configService');

const ROOMS_STORAGE_FILE = path.join(__dirname, '..', 'data', 'rooms_storage.json');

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
   * 从磁盘读取持久化长期房间
   */
  loadPersistentRooms() {
    try {
      if (fs.existsSync(ROOMS_STORAGE_FILE)) {
        const raw = fs.readFileSync(ROOMS_STORAGE_FILE, 'utf-8');
        const list = JSON.parse(raw);
        if (Array.isArray(list)) {
          for (const r of list) {
            if (!r.id || r.isTemporary) continue;
            const room = {
              id: r.id,
              name: r.name || `音乐空间 ${r.id}`,
              createdAt: r.createdAt || Date.now(),
              lastJoinedAt: r.lastJoinedAt || Date.now(),
              ownerSocketId: null,
              ownerUserId: r.ownerUserId || null,
              adminUserIds: new Set(r.adminUserIds || []),
              members: new Map(),
              playlist: r.playlist || [],
              currentIndex: typeof r.currentIndex === 'number' ? r.currentIndex : -1,
              isPlaying: false, // 服务端重启后保持静止，等待成员重连进入后再激活
              anchorSeconds: typeof r.anchorSeconds === 'number' ? r.anchorSeconds : 0,
              anchorTimestamp: Date.now(),
              lastUpdateTimestamp: Date.now(),
              loopMode: r.loopMode || 'list',
              isTemporary: false,
              isVisible: r.isVisible !== false,
              bitrate: r.bitrate || 320000,
              passwordHash: r.passwordHash || null,
              hasPassword: Boolean(r.passwordHash),
              version: r.version || 1,
              savedState: r.savedState || null
            };
            this.rooms.set(room.id, room);
          }
          console.log(`[RoomManager] Restored ${this.rooms.size} persistent rooms from disk storage`);
        }
      }
    } catch (e) {
      console.warn('[RoomManager] Failed to load persistent rooms:', e.message);
    }
  }

  /**
   * 保存关键长期房间数据至磁盘
   */
  savePersistentRooms() {
    try {
      const dataDir = path.dirname(ROOMS_STORAGE_FILE);
      if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

      const list = [];
      for (const room of this.rooms.values()) {
        if (room.isTemporary) continue;
        list.push({
          id: room.id,
          name: room.name,
          createdAt: room.createdAt,
          lastJoinedAt: room.lastJoinedAt,
          ownerUserId: room.ownerUserId,
          adminUserIds: Array.from(room.adminUserIds),
          playlist: room.playlist,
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
      fs.writeFileSync(ROOMS_STORAGE_FILE, JSON.stringify(list, null, 2), 'utf-8');
    } catch (e) {
      console.error('[RoomManager] Save persistent rooms error:', e.message);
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
    const elapsed = Math.max(0, (Date.now() - (room.anchorTimestamp || Date.now())) / 1000);
    const total = baseSeconds + elapsed;
    const currentSong = room.currentIndex >= 0 && room.currentIndex < room.playlist.length
      ? room.playlist[room.currentIndex]
      : null;
    const maxDuration = currentSong ? (currentSong.duration || Infinity) : Infinity;
    return Math.min(total, maxDuration);
  }

  /**
   * 创建房间
   */
  createRoom(name, hostName = '房主', options = {}, hostSocketId = null, hostUserId = null) {
    const id = this.generateRoomId();
    const isTemporary = !!options.isTemporary;
    const isVisible = options.isVisible !== false;
    const bitrate = parseInt(options.bitrate) || 320000;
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
      loopMode: 'list',
      isTemporary, // 是否临时房间
      isVisible, // 是否公开显示在大厅
      bitrate, // 房间播放音质
      passwordHash, // SHA-256 密码哈希（不持久化明文密码）
      hasPassword, // 是否需要密码（公开属性）
      savedState: null // 普通房间全员离线保存状态
    };

    this.rooms.set(id, room);
    console.log(`[RoomManager] Room created: ${room.name} (${id}), isTemporary: ${isTemporary}, isVisible: ${isVisible}, bitrate: ${bitrate}, hasPassword: ${hasPassword}`);

    if (!isTemporary) {
      this.savePersistentRooms();
    }

    return room;
  }

  getRoom(roomId) {
    if (!roomId) return null;
    return this.rooms.get(roomId.toUpperCase()) || this.rooms.get(roomId) || null;
  }

  getMemberRole(room, socketId) {
    const member = room.members.get(socketId);
    if (!member) return 'none';
    if (member.userId === room.ownerUserId || member.socketId === room.ownerSocketId) {
      return 'owner';
    }
    if (room.adminUserIds.has(member.userId) || room.adminUserIds.has(member.socketId)) {
      return 'admin';
    }
    return 'member';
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

      const currentSong = room.currentIndex >= 0 && room.currentIndex < room.playlist.length
        ? room.playlist[room.currentIndex]
        : null;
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
    let role = 'member';

    // 清理同一用户在房间内的旧连接（例如同一浏览器刷新、重连或多标签）
    for (const [oldSocketId, m] of room.members.entries()) {
      if (m.userId === actualUserId && oldSocketId !== socketId) {
        room.members.delete(oldSocketId);
      }
    }

    if (room.members.size === 0) {
      if (room.ownerUserId && room.ownerUserId === actualUserId) {
        role = 'owner';
        room.ownerSocketId = socketId;
      } else if (!room.ownerUserId) {
        role = 'owner';
        room.ownerUserId = actualUserId;
        room.ownerSocketId = socketId;
      } else {
        if (room.adminUserIds.has(actualUserId)) role = 'admin';
        else role = 'member';
      }

      // 普通房间全员离线后重新进人，恢复之前保存的歌曲与秒数并刷新直链
      if (room.savedState) {
        console.log(`[RoomManager] Restoring room ${room.id} saved state: songId=${room.savedState.songId}, seconds=${room.savedState.currentSeconds}`);
        const savedSongId = room.savedState.songId;
        const savedSeconds = room.savedState.currentSeconds || 0;

        if (savedSongId && room.playlist.length > 0) {
          const songIndex = room.playlist.findIndex(s => s.id == savedSongId);
          if (songIndex !== -1) {
            room.currentIndex = songIndex;
            room.anchorSeconds = savedSeconds;
            room.anchorTimestamp = Date.now();
            room.isPlaying = true;
            room.version++;
            room.lastUpdateTimestamp = Date.now();

            try {
              const freshUrlResult = await neteaseService.getSongUrl(savedSongId, room.bitrate);
              room.playlist[songIndex].url = freshUrlResult.url;
              room.playlist[songIndex].streamUrl = `/api/stream?id=${savedSongId}`;
            } catch (err) {
              console.warn('[RoomManager] Failed to fetch fresh song url on restore:', err.message);
            }
          }
        }
        room.savedState = null;
      } else if (room.playlist.length > 0 && room.currentIndex >= 0 && !room.isPlaying) {
        // 重启或首位成员重入激活
        room.anchorTimestamp = Date.now();
        room.isPlaying = true;
        room.version++;
      }
    } else {
      if (actualUserId === room.ownerUserId) {
        role = 'owner';
        room.ownerSocketId = socketId;
      } else if (room.adminUserIds.has(actualUserId)) {
        role = 'admin';
      }
    }

    room.members.set(socketId, {
      socketId,
      userId: actualUserId,
      username: username || `听友_${socketId.slice(0, 4)}`,
      role
    });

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
        console.log(`[RoomManager] User ${member.username} (${member.role}) left room ${roomId}. Remaining: ${room.members.size}`);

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

    targetMember.role = 'admin';
    room.adminUserIds.add(targetMember.userId);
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

    targetMember.role = 'member';
    if (targetMember.userId) room.adminUserIds.delete(targetMember.userId);
    room.adminUserIds.delete(targetSocketId);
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

    if (settings.bitrate) {
      const newBitrate = parseInt(settings.bitrate);
      if ([128000, 320000, 999000].includes(newBitrate)) {
        room.bitrate = newBitrate;
        if (room.currentIndex >= 0 && room.playlist[room.currentIndex]) {
          const currentSong = room.playlist[room.currentIndex];
          try {
            const freshUrl = await neteaseService.getSongUrl(currentSong.id, room.bitrate);
            currentSong.url = freshUrl.url;
          } catch (e) {
            console.warn('[RoomManager] Failed to refresh song with new bitrate:', e.message);
          }
        }
      }
    }

    if (settings.isVisible !== undefined) {
      room.isVisible = !!settings.isVisible;
    }

    if (settings.name && settings.name.trim()) {
      room.name = settings.name.trim();
    }

    room.version++;
    if (!room.isTemporary) this.savePersistentRooms();
    return room;
  }

  getRoomState(room) {
    if (!room) return null;
    const currentSong = room.currentIndex >= 0 && room.currentIndex < room.playlist.length
      ? room.playlist[room.currentIndex]
      : null;

    const membersList = Array.from(room.members.values()).map(m => ({
      socketId: m.socketId,
      userId: m.userId,
      username: m.username,
      role: this.getMemberRole(room, m.socketId)
    }));

    const curSec = this.getCurrentPlaybackSeconds(room);

    return {
      id: room.id,
      name: room.name,
      isTemporary: room.isTemporary,
      isVisible: room.isVisible,
      bitrate: room.bitrate,
      hasPassword: room.hasPassword,
      ownerUserId: room.ownerUserId,
      ownerSocketId: room.ownerSocketId,
      memberCount: room.members.size,
      members: membersList,
      playlist: room.playlist,
      currentIndex: room.currentIndex,
      currentSong,
      currentSeconds: curSec,
      anchorSeconds: room.anchorSeconds || 0,
      anchorTimestamp: room.anchorTimestamp || Date.now(),
      isPlaying: room.isPlaying,
      version: room.version || 1,
      serverTime: Date.now(),
      timestamp: Date.now()
    };
  }

  async addSong(roomId, songData, username = '房内听友') {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');

    const maxLen = configService.getRawConfig().room?.maxPlaylistLength || 100;
    if (room.playlist.length >= maxLen) {
      throw new Error(`歌单已达到最大上限（${maxLen}首）`);
    }

    const targetBitrate = room.bitrate || 320000;
    const urlResult = await neteaseService.getSongUrl(songData.id, targetBitrate);

    const songItem = {
      uid: `${songData.id}_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
      id: songData.id,
      name: songData.name,
      artists: songData.artists,
      album: songData.album,
      cover: songData.cover,
      duration: songData.duration || 180,
      url: urlResult.url,
      streamUrl: `/api/stream?id=${songData.id}`,
      isFallback: !!urlResult.isFallback,
      isMatched: !!urlResult.isMatched,
      addedBy: username,
      addedAt: Date.now()
    };

    room.playlist.push(songItem);
    room.version++;

    if (room.currentIndex === -1 || !room.isPlaying) {
      room.currentIndex = room.playlist.length - 1;
      room.anchorSeconds = 0;
      room.anchorTimestamp = Date.now();
      room.isPlaying = true;
      room.lastUpdateTimestamp = Date.now();
    }

    if (!room.isTemporary) this.savePersistentRooms();
    return { room, songItem };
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
    if (!this.canControlPlayback(room, callerSocketId)) {
      throw new Error('权限不足：仅房主和管理员可以移除歌曲');
    }

    const index = room.playlist.findIndex(s => s.uid === songUid);
    if (index === -1) return room;

    const isCurrentPlaying = index === room.currentIndex;
    room.playlist.splice(index, 1);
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
   * 异步切歌核心方法（带版本号竞态控制）
   */
  async resolveSongAndAdvance(room, targetIndex) {
    if (!room || targetIndex < 0 || targetIndex >= room.playlist.length) return;

    const opVersion = ++room.version;
    room.currentIndex = targetIndex;
    room.anchorSeconds = 0;
    room.anchorTimestamp = Date.now();
    room.isPlaying = true;
    room.lastUpdateTimestamp = Date.now();

    const targetSong = room.playlist[targetIndex];

    try {
      const freshUrl = await neteaseService.getSongUrl(targetSong.id, room.bitrate);
      // 竞态防御：若期间有更新的切歌或操作发生，放弃当前较旧请求响应
      if (room.version !== opVersion) {
        console.log(`[RoomManager] Stale advance discarded for room ${room.id} (op: ${opVersion}, cur: ${room.version})`);
        return;
      }
      targetSong.url = freshUrl.url;
      targetSong.isFallback = !!freshUrl.isFallback;
      targetSong.isMatched = !!freshUrl.isMatched;
    } catch (e) {
      console.warn(`[RoomManager] Failed to fetch song URL on advance:`, e.message);
    }

    if (this.io) {
      this.io.to(`room:${room.id}`).emit('room_state', this.getRoomState(room));
      this.io.to(`room:${room.id}`).emit('song_changed', {
        currentIndex: room.currentIndex,
        currentSong: room.playlist[room.currentIndex],
        version: room.version
      });
    }

    if (!room.isTemporary) this.savePersistentRooms();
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

    if (!room.isTemporary) this.savePersistentRooms();
    return room;
  }

  seekPlayback(roomId, seconds, callerSocketId) {
    const room = this.getRoom(roomId);
    if (!room) throw new Error('房间不存在');
    if (!this.canControlPlayback(room, callerSocketId)) {
      throw new Error('权限不足：仅房主和管理员可以调整播放进度');
    }

    const currentSong = room.playlist[room.currentIndex];
    const maxDuration = currentSong ? currentSong.duration : 0;
    const targetSec = Math.max(0, Math.min(seconds, maxDuration));

    room.anchorSeconds = targetSec;
    room.anchorTimestamp = Date.now();
    room.version++;
    room.lastUpdateTimestamp = Date.now();

    if (!room.isTemporary) this.savePersistentRooms();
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
    this.deletedRoomIds.add(room.id);
    if (this.deletedRoomIds.size > 2000) {
      const first = this.deletedRoomIds.values().next().value;
      this.deletedRoomIds.delete(first);
    }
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
      this.clockTick = (this.clockTick || 0) + 1;

      // 每 30 秒执行一次长期未活跃房间自动清理检查
      if (this.clockTick % 30 === 0) {
        this.checkInactiveRooms();
      }

      // 每 15 秒发送一次低频校准信号 (Low-frequency calibration)
      const isCalibrationTick = this.clockTick % 15 === 0;

      for (const [roomId, room] of this.rooms.entries()) {
        if (!room.isPlaying || room.currentIndex === -1 || room.playlist.length === 0) {
          continue;
        }

        const currentSong = room.playlist[room.currentIndex];
        if (!currentSong) continue;

        const curSeconds = this.getCurrentPlaybackSeconds(room);

        // 自然播放结束检测
        if (curSeconds >= currentSong.duration) {
          if (room.playlist.length > 1) {
            const nextIndex = (room.currentIndex + 1) % room.playlist.length;
            this.resolveSongAndAdvance(room, nextIndex);
          } else {
            // 单曲循环重播
            room.anchorSeconds = 0;
            room.anchorTimestamp = Date.now();
            room.version++;
            if (this.io) {
              this.io.to(`room:${roomId}`).emit('playback_sync', {
                songUid: currentSong.uid,
                songId: currentSong.id,
                currentSeconds: 0,
                anchorSeconds: 0,
                anchorTimestamp: room.anchorTimestamp,
                duration: currentSong.duration,
                isPlaying: room.isPlaying,
                version: room.version,
                timestamp: Date.now()
              });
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
            duration: currentSong.duration,
            isPlaying: room.isPlaying,
            version: room.version,
            timestamp: Date.now()
          });
        }
      }
    }, 1000);

    if (this.clockTimer && typeof this.clockTimer.unref === 'function') {
      this.clockTimer.unref();
    }
  }

  stopGlobalClock() {
    if (this.clockTimer) {
      clearInterval(this.clockTimer);
      this.clockTimer = null;
    }
  }
}

module.exports = new RoomManager();
