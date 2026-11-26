const neteaseService = require('../services/neteaseApi');

/**
 * 房间实时 WebSocket 事件分发处理
 */
function setupRoomSocketHandlers(io, roomManager) {
  io.on('connection', (socket) => {
    console.log(`[Socket] User connected: ${socket.id}`);

    // 加入房间
    socket.on('join_room', async ({ roomId, username, userId, password }) => {
      try {
        await roomManager.addMember(roomId, socket.id, username, userId, password);
        const room = roomManager.getRoom(roomId);

        socket.join(`room:${room.id}`);
        socket.emit('joined_room_success', { roomId: room.id });
        io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `${username || '新成员'} 加入了房间`
        });
        io.emit('rooms_updated', roomManager.listRooms());
      } catch (err) {
        if (err.code === 'NEED_PASSWORD' || err.code === 'WRONG_PASSWORD') {
          socket.emit('password_required', {
            message: err.message,
            code: err.code,
            roomId
          });
        } else {
          socket.emit('error_message', {
            message: err.message,
            code: err.code || 'ERROR',
            roomId
          });
        }
      }
    });

    // 创建房间
    socket.on('create_room', async ({ roomName, username, userId, isTemporary, isVisible, bitrate, password }) => {
      try {
        const room = roomManager.createRoom(
          roomName,
          username,
          { isTemporary, isVisible, bitrate, password },
          socket.id,
          userId
        );

        socket.join(`room:${room.id}`);
        await roomManager.addMember(room.id, socket.id, username, userId, password);

        socket.emit('created_room_success', { roomId: room.id });
        io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
        io.emit('rooms_updated', roomManager.listRooms());
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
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
        io.to(`room:${roomId}`).emit('room_deleted', {
          roomId,
          message: '房主已删除该房间'
        });
        io.emit('rooms_updated', roomManager.listRooms());
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 离开房间
    socket.on('leave_room', () => {
      const res = roomManager.removeMember(socket.id);
      if (res) {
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
    socket.on('add_to_playlist', async ({ roomId, song, username }, callback) => {
      try {
        const { room, songItem } = await roomManager.addSong(roomId, song, username);
        const state = roomManager.getRoomState(room);

        io.to(`room:${room.id}`).emit('room_state', state);
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `${username || '听友'} 添加了《${song.name}》`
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

    // 调整歌单播放顺序（鉴权：房主与管理员）
    socket.on('reorder_playlist', ({ roomId, fromIndex, toIndex, username }) => {
      try {
        const room = roomManager.reorderPlaylist(roomId, fromIndex, toIndex, socket.id);
        io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `${username || '管理'} 调整了歌单顺序`
        });
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 删除歌单中的歌曲（鉴权：房主与管理员）
    socket.on('remove_song', ({ roomId, songUid, username }) => {
      try {
        const room = roomManager.removeSong(roomId, songUid, socket.id);
        io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `${username || '管理'} 移除了歌曲`
        });
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 播放指定歌曲（鉴权：房主与管理员）
    socket.on('play_song_at', ({ roomId, index, username }) => {
      try {
        const room = roomManager.playSongAt(roomId, index, socket.id);
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `${username || '管理'} 切到了《${room.playlist[index]?.name}》`
        });
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 播放/暂停（鉴权：房主与管理员）
    socket.on('toggle_playback', ({ roomId, isPlaying, username }) => {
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
          version: room.version,
          timestamp: Date.now()
        });
        io.to(`room:${room.id}`).emit('room_state', state);
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `${username || '管理'} ${room.isPlaying ? '恢复' : '暂停'}了播放`
        });
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 切歌（鉴权：房主与管理员）
    socket.on('skip_song', ({ roomId, direction, username }) => {
      try {
        const room = roomManager.skipSong(roomId, direction, socket.id);
        io.to(`room:${room.id}`).emit('system_notice', {
          message: `${username || '管理'} 切歌了`
        });
      } catch (err) {
        socket.emit('error_message', { message: err.message });
      }
    });

    // 拖动进度条（鉴权：房主与管理员）
    socket.on('seek_playback', ({ roomId, seconds, username }) => {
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
