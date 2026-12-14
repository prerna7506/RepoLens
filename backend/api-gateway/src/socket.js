const { Server } = require('socket.io');
const { verifyAccessToken } = require('./utils/jwt');
const { logger } = require('./utils/logger');
const pool = require('./db/db_connection');
let io;

function initSocket(server) {
  io = new Server(server, {
    cors: {
      origin: process.env.FRONTEND_URL || 'http://localhost:4200',
      credentials: true
    }
  });

  // JWT auth middleware
  io.use((socket, next) => {
    const token = socket.handshake.auth.token;
    if (!token) return next(new Error('Unauthorized'));
    try {
      const payload = verifyAccessToken(token);
      socket.data.userId = payload.sub;
      socket.data.username = payload.username;
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    logger.info('socket_connected', { userId: socket.data.userId });

    // Join repo room
    socket.on('join:repo', async (repoId) => {
      try {
        const owned = await pool.query(
          'SELECT 1 FROM repos WHERE id = $1 AND user_id = $2',
          [repoId, socket.data.userId]
        );
        if (!owned.rows[0]) {
          socket.emit('repo:error', { error: 'Repo not found' });
          return;
        }
      } catch (err) {
        logger.error('join_repo_failed', { error: err.message, repoId });
        socket.emit('repo:error', { error: 'Could not join repo' });
        return;
      }

      // Leave the previous repo room so broadcasts don't leak across repos
      if (socket.data.repoId && socket.data.repoId !== repoId) {
        socket.leave(socket.data.repoId);
      }

      socket.join(repoId);
      socket.data.repoId = repoId;

      socket.to(repoId).emit('user:joined', {
        userId: socket.data.userId,
        username: socket.data.username
      });

      logger.info('user_joined_repo', { userId: socket.data.userId, repoId });
    });

    // Broadcast new query to room
    socket.on('query:new', (data) => {
      const repoId = socket.data.repoId;
      if (!repoId || typeof data?.answer !== 'string') return;
      socket.to(repoId).emit('query:shared', {
        username: socket.data.username,
        question: data.question,
        answer: data.answer,
        citations: data.citations,
        timestamp: new Date().toISOString()
      });
    });

    // Broadcast file viewing presence
    socket.on('cursor:file', (data) => {
      const repoId = socket.data.repoId;
      if (!repoId || !data) return;
      socket.to(repoId).emit('cursor:file', {
        userId: socket.data.userId,
        username: socket.data.username,
        filePath: data.filePath,
        line: data.line
      });
    });

    // Handle disconnect
    socket.on('disconnect', () => {
      const repoId = socket.data.repoId;
      if (repoId) {
        socket.to(repoId).emit('user:left', {
          userId: socket.data.userId,
          username: socket.data.username
        });
      }
      logger.info('socket_disconnected', { userId: socket.data.userId });
    });
  });

  return io;
}

function getIO() { return io; }

module.exports = { initSocket, getIO };