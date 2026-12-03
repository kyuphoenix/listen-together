const guests = require('../services/guestService');
const neteaseService = require('../services/neteaseApi');

/**
 * 房间实时 WebSocket 事件分发处理
 */
function setupRoomSocketHandlers(io, roomManager) {
  io.use((socket, next) => {
    const guest = guests.fromCookie(socket.request.headers.cookie);
    if (!guest) return next(new Error('匿名会话已失效，请刷新页面'));
    socket.data.guest = guest;
    next();
  });
  io.on('connection', (socket) => {
    const guest = socket.data.guest;
    if (!guest.username) {
      guest.username = guests.assignRandomHandle(guest.id);
    }
    socket.join(`guest:${guest.id}`);
    socket.emit('guest_updated', { username: guest.username, userId: guest.id });
    let entering = false;
    socket.use(([event, data], next) => {
      if (Date.now() >= guest.expiresAt) return socket.disconnect(true);
      if (event !== 'leave_room' && (!data || typeof data !== 'object' || Array.isArray(data))) {
        return socket.emit('error_message', { message: '请求格式错误' });
      }
      next();
    });

    async function enter(create, data) {
      if (entering) return socket.emit('error_message', { message: '正在进入房间，请稍候' });
      if (!guest.username) {
        guest.username = guests.assignRandomHandle(guest.id);
        socket.emit('guest_updated', { username: guest.username, userId: guest.id });
      }
      const current = roomManager.getRoom(socket.data.roomId);
      if (current && (create || current.id !== String(data.roomId).toUpperCase())) {
        return socket.emit('error_message', { message: '请先退出当前房间' });
      }
      entering = true;
      let roomId = data.roomId;
      try {
        let recoveryCode;
        if (create) {
          const room = roomManager.createRoom(data.roomName, guest.username, {
            isTemporary: data.isTemporary, isVisible: data.isVisible, level: data.level, bitrate: data.bitrate,
            loopMode: data.loopMode, voteThreshold: data.voteThreshold, password: data.password
          }, socket.id, guest.id);
          roomId = room.id;
          try { recoveryCode = roomManager.issueRecoveryCode(room); }
          catch (err) { roomManager.deleteRoom(roomId); throw err; }
        }
        const room = await roomManager.addMember(roomId, socket.id, guest.username, guest.id, data.password);
        if (!socket.connected) {
          roomManager.removeMember(socket.id);
          return;
        }
        room.members.get(socket.id).username = guest.username;
        socket.data.roomId = room.id;
        socket.join(`room:${room.id}`);
        socket.emit(create ? 'created_room_success' : 'joined_room_success', { roomId: room.id, recoveryCode });
        io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
        if (!create) io.to(`room:${room.id}`).emit('system_notice', { message: `${guest.username} 加入了房间` });
        io.emit('rooms_updated', roomManager.listRooms());
      } catch (err) {
        const event = ['NEED_PASSWORD', 'WRONG_PASSWORD'].includes(err.code) ? 'password_required' : 'error_message';
        socket.emit(event, { message: err.message, code: err.code || 'ERROR', roomId });
      } finally { entering = false; }
    }
    socket.on('join_room', data => enter(false, data));
    socket.on('create_room', data => enter(true, data));
    socket.on('recover_room', ({ roomId, recoveryCode }) => {
      try {
        if (!guest.username) throw new Error('请先设置全局昵称');
        const result = roomManager.recoverOwner(roomId, recoveryCode, guest.id);
        socket.emit('recovery_success', { roomId: result.room.id, recoveryCode: result.recoveryCode });
        io.to(`room:${result.room.id}`).emit('room_state', roomManager.getRoomState(result.room));
      } catch (err) { socket.emit('error_message', { message: err.message, code: err.code }); }
    });

    // 房主删除房间 (从服务器彻底销毁)
    socket.on('delete_room', ({ roomId }) => {
      try {
        const room = roomManager.getRoom(roomId);
        if (!room) {
          return socket.emit('error_message', { message: '房间不存在' });
        }
        if (!roomManager.isOwner(room, socket.id)) {
          return socket.emit('error_message', { message: '权限不足：只有房主可以删除房间' });
        }

        roomManager.deleteRoom(roomId, socket.id);
        io.to(`room:${room.id}`).emit('room_deleted', {
          roomId,
          message: '房主已删除该房间'
        });
        io.in(`room:${room.id}`).socketsLeave(`room:${room.id}`);
        io.emit('rooms_updated', roomManager.listRooms());
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 离开房间
    socket.on('leave_room', () => {
      const res = roomManager.removeMember(socket.id);
      if (res) {
        socket.data.roomId = null;
        socket.leave(`room:${res.room.id}`);
        if (!res.destroyed) {
          io.to(`room:${res.room.id}`).emit('room_state', roomManager.getRoomState(res.room));
          io.to(`room:${res.room.id}`).emit('system_notice', {
            message: `${res.member.username} 离开了房间`
          });
        }
        io.emit('rooms_updated', roomManager.listRooms());
      }
    });

    // 设置管理员（仅房主）
    socket.on('set_admin', ({ roomId, targetSocketId }) => {
      try {
        const { room, targetMember } = roomManager.setAdmin(roomId, socket.id, targetSocketId);
        io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `👑 房主已将 ${targetMember.username} 设为房间管理员`
        });
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 取消管理员（仅房主）
    socket.on('revoke_admin', ({ roomId, targetSocketId }) => {
      try {
        const { room, targetMember } = roomManager.revokeAdmin(roomId, socket.id, targetSocketId);
        io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `👑 房主已取消 ${targetMember.username} 的管理员身份`
        });
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 房主修改房间设置（音质、可见性、名称）
    socket.on('update_room_settings', async ({ roomId, settings }) => {
      try {
        const room = await roomManager.updateRoomSettings(roomId, socket.id, settings);
        io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `👑 房主更新了房间设置`
        });
        io.emit('rooms_updated', roomManager.listRooms());
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 搜索歌曲（全体成员可用）
    socket.on('search_music', async ({ keywords, limit = 20, page = 1 }, callback) => {
      const result = await neteaseService.searchSongs(keywords, limit, page);
      if (typeof callback === 'function') {
        callback(result);
      } else {
        socket.emit('search_result', result);
      }
    });

    // 添加歌曲到歌单（全体成员可用）
    socket.on('add_to_playlist', async ({ roomId, song }, callback) => {
      try {
        const { room, songItem } = await roomManager.addSong(roomId, song, guest.username, socket.id);
        const state = roomManager.getRoomState(room);

        io.to(`room:${room.id}`).emit('room_state', state);
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `${guest.username} 添加了《${song.name}》`
        });

        if (typeof callback === 'function') {
          callback({ success: true, songItem });
        }
      } catch (err) {
        console.error('[Socket] add_to_playlist error:', err);
        if (typeof callback === 'function') {
          callback({ success: false, message: err.message });
        } else {
          socket.emit('error_message', { message: err.message });
        }
      }
    });

    // 直链过期自愈上报：服务端按歌曲 ID 重新解析后广播给房内全体成员
    socket.on('refresh_song_url', async ({ roomId, songUid }, callback) => {
      try {
        const result = await roomManager.refreshSongUrl(roomId, songUid, socket.id);
        if (typeof callback === 'function') callback({ success: true, ...result });
      } catch (err) {
        console.error('[Socket] refresh_song_url error:', err);
        if (typeof callback === 'function') callback({ success: false, message: err.message });
      }
    });

    // 批量导入歌单/专辑（全体成员可用）：一次提交多首，服务端按上限截断
    socket.on('add_songs_to_playlist', async ({ roomId, songs }, callback) => {
      try {
        const { room, added, skipped } = await roomManager.addSongs(roomId, songs, guest.username, socket.id);
        io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `${guest.username} 导入了 ${added} 首歌${skipped > 0 ? `，${skipped} 首超出歌单上限未添加` : ''}`
        });
        if (typeof callback === 'function') callback({ success: true, added, skipped });
      } catch (err) {
        console.error('[Socket] add_songs_to_playlist error:', err);
        if (typeof callback === 'function') callback({ success: false, message: err.message });
        else socket.emit('error_message', { message: err.message });
      }
    });

    // 调整歌单播放顺序（鉴权：房主与管理员）
    socket.on('reorder_playlist', ({ roomId, fromIndex, toIndex }) => {
      try {
        const room = roomManager.reorderPlaylist(roomId, fromIndex, toIndex, socket.id);
        io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `${guest.username} 调整了歌单顺序`
        });
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 删除歌单中的歌曲（鉴权：房主与管理员）
    socket.on('remove_song', ({ roomId, songUid }) => {
      try {
        const room = roomManager.removeSong(roomId, songUid, socket.id);
        io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `${guest.username} 移除了歌曲`
        });
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 发起房间投票（切歌或移出歌曲）
    socket.on('initiate_vote', ({ roomId, type, songUid }) => {
      try {
        const result = roomManager.initiateVote(roomId, socket.id, { type, songUid });
        if (result.immediate) {
          io.to(`room:${roomId}`).emit('system_notice', {
            message: `${guest.username} 发起的投票已直接通过并执行`
          });
        }
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 参与房间投票表决
    socket.on('cast_vote', ({ roomId, voteId, decision }) => {
      try {
        roomManager.castVote(roomId, socket.id, voteId, decision);
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 播放指定歌曲（鉴权：房主与管理员）
    socket.on('play_song_at', ({ roomId, index }) => {
      try {
        const targetIndex = parseInt(index, 10);
        const room = roomManager.playSongAt(roomId, targetIndex, socket.id);
        const rawSong = room.playlist[targetIndex];
        const hydratedSong = roomManager.hydrateSong(room, rawSong);
        const songName = hydratedSong?.name || rawSong?.name || '未知歌曲';
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `${guest.username} 切到了《${songName}》`
        });
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 播放/暂停（鉴权：房主与管理员）
    socket.on('toggle_playback', ({ roomId, isPlaying }) => {
      try {
        const room = roomManager.togglePlayback(roomId, isPlaying, socket.id);
        const currentSong = room.playlist[room.currentIndex];
        const state = roomManager.getRoomState(room);

        io.to(`room:${room.id}`).emit('playback_sync', {
          songUid: currentSong?.uid,
          songId: currentSong?.id,
          currentSeconds: room.anchorSeconds,
          anchorSeconds: room.anchorSeconds,
          anchorTimestamp: room.anchorTimestamp,
          duration: currentSong?.duration,
          isPlaying: room.isPlaying,
          isSeek: true,
          version: room.version,
          timestamp: Date.now()
        });
        io.to(`room:${room.id}`).emit('room_state', state);
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `${guest.username} ${room.isPlaying ? '恢复' : '暂停'}了播放`
        });
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 切歌（鉴权：房主与管理员）
    socket.on('skip_song', ({ roomId, direction }) => {
      try {
        const room = roomManager.skipSong(roomId, direction, socket.id);
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `${guest.username} 切歌了`
        });
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 拖动进度条（鉴权：房主与管理员）
    socket.on('report_duration', ({ songUid, duration }) => {
      roomManager.reportDuration(socket.data.roomId, songUid, duration, socket.id);
    });

    // 客户端媒体缓冲就绪握手（方案2：消除大文件 Hi-Res 缓冲延迟导致的 7-8s 跳过前奏缺陷）
    socket.on('media_buffer_ready', ({ roomId, songUid }) => {
      try {
        roomManager.confirmBufferReady(roomId, songUid, socket.id);
      } catch { /* ignore */ }
    });

    socket.on('seek_playback', ({ roomId, seconds }) => {
      try {
        const room = roomManager.seekPlayback(roomId, seconds, socket.id);
        const currentSong = room.playlist[room.currentIndex];
        const state = roomManager.getRoomState(room);

        io.to(`room:${room.id}`).emit('playback_sync', {
          songUid: currentSong?.uid,
          songId: currentSong?.id,
          currentSeconds: room.anchorSeconds,
          anchorSeconds: room.anchorSeconds,
          anchorTimestamp: room.anchorTimestamp,
          duration: currentSong?.duration,
          isPlaying: room.isPlaying,
          isSeek: true,
          version: room.version,
          timestamp: Date.now()
        });
        io.to(`room:${room.id}`).emit('room_state', state);
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 断开连接处理
    socket.on('disconnect', () => {
      const res = roomManager.removeMember(socket.id);
      if (res) {
        if (!res.destroyed) {
          io.to(`room:${res.room.id}`).emit('room_state', roomManager.getRoomState(res.room));
          io.to(`room:${res.room.id}`).emit('system_notice', {
            message: `${res.member.username} 离开了房间`
          });
        }
        io.emit('rooms_updated', roomManager.listRooms());
      }
    });
  });
}

module.exports = setupRoomSocketHandlers;
