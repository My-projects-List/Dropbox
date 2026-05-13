const jwt = require('jsonwebtoken');
const db = require('../config/database');

/**
 * Sets up Socket.io real-time sync for the cloud storage system.
 *
 * Events emitted to clients:
 *   file:uploaded   - A new file was uploaded
 *   file:renamed    - A file was renamed
 *   file:moved      - A file was moved to another folder
 *   file:deleted    - A file was soft-deleted
 *   file:restored   - A file version was restored
 *   folder:created  - A folder was created
 *   folder:renamed  - A folder was renamed
 *   folder:moved    - A folder was moved
 *   folder:deleted  - A folder was deleted
 *   sync:heartbeat  - Periodic keep-alive (every 30s)
 */
function setupSync(io) {
  // ─── Auth middleware for Socket.io ─────────
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (!token) return next(new Error('Authentication required'));

    try {
      const payload = jwt.verify(token, process.env.JWT_SECRET);
      const session = db
        .prepare('SELECT * FROM sessions WHERE token = ? AND expires_at > datetime("now")')
        .get(token);

      if (!session) return next(new Error('Session expired'));

      const user = db.prepare('SELECT id, username, email FROM users WHERE id = ?').get(payload.userId);
      if (!user) return next(new Error('User not found'));

      socket.user = user;
      socket.token = token;
      next();
    } catch (err) {
      next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.user.id;
    console.log(`[sync] User ${socket.user.username} connected (${socket.id})`);

    // Join a room scoped to this user — all their devices share one room
    socket.join(`user:${userId}`);

    // Notify other devices of this user that a new device connected
    socket.to(`user:${userId}`).emit('sync:device_connected', {
      socketId: socket.id,
      connectedAt: new Date().toISOString()
    });

    // ─── Client requests full state (initial sync) ───
    socket.on('sync:request_state', () => {
      const files = db.prepare(`
        SELECT id, name, size, mime_type, folder_id, version, updated_at
        FROM files WHERE owner_id = ? AND is_deleted = 0
      `).all(userId);

      const folders = db.prepare(`
        SELECT id, name, parent_id, path, updated_at
        FROM folders WHERE owner_id = ?
      `).all(userId);

      socket.emit('sync:state', { files, folders });
    });

    // ─── Client acknowledges receiving a sync event ──
    socket.on('sync:ack', ({ eventId }) => {
      // Could be used for delivery tracking in a production system
      console.log(`[sync] ACK from ${socket.user.username}: ${eventId}`);
    });

    // ─── Heartbeat every 30 seconds ─────────────────
    const heartbeat = setInterval(() => {
      socket.emit('sync:heartbeat', { ts: Date.now() });
    }, 30_000);

    socket.on('disconnect', (reason) => {
      clearInterval(heartbeat);
      console.log(`[sync] User ${socket.user.username} disconnected: ${reason}`);
      socket.to(`user:${userId}`).emit('sync:device_disconnected', {
        socketId: socket.id,
        disconnectedAt: new Date().toISOString()
      });
    });
  });

  return io;
}

module.exports = { setupSync };
