const guests = require('../services/guestService');

module.exports = function setupGuestRoutes(app, io, roomManager) {
  app.get('/api/guest', guests.bootstrap);
  app.put('/api/guest', (req, res) => guests.setName(req, res, (id, username) => {
    const affected = new Set();
    const channel = `guest:${id}`;
    for (const socketId of io.sockets.adapter.rooms.get(channel) || []) {
      const socket = io.sockets.sockets.get(socketId);
      if (!socket) continue;
      socket.data.guest.username = username;
      const room = roomManager.getRoom(socket.data.roomId);
      const member = room?.members.get(socketId);
      if (member) {
        member.username = username;
        affected.add(room);
      }
    }
    io.to(channel).emit('guest_updated', { username, userId: id });
    for (const room of affected) io.to(`room:${room.id}`).emit('room_state', roomManager.getRoomState(room));
  }));
};
