/**
 * Cloud Storage Server
 * ─────────────────────────────────────────────────────
 * A Dropbox-like cloud file storage backend built with:
 *   - Express.js (REST API)
 *   - Socket.io  (real-time device sync)
 *   - SQLite via better-sqlite3 (metadata)
 *   - Multer  (file uploads)
 *   - JWT + bcrypt (authentication)
 */

require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');

// ─── Routes ────────────────────────────────────────────
const authRoutes    = require('./routes/auth');
const fileRoutes    = require('./routes/files');
const folderRoutes  = require('./routes/folders');
const shareRoutes   = require('./routes/share');
const searchRoutes  = require('./routes/search');

// ─── Services ──────────────────────────────────────────
const { setupSync } = require('./services/syncService');

// ─── Init ──────────────────────────────────────────────
const app    = express();
const server = http.createServer(app);
const io     = new Server(server, {
  cors: {
    origin: process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : '*',
    methods: ['GET', 'POST']
  }
});

const PORT = process.env.PORT || 3000;

// ─── Ensure upload directory exists ────────────────────
const UPLOAD_DIR = process.env.UPLOAD_DIR || './uploads';
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

// ─── Global Middleware ─────────────────────────────────
app.use(cors({
  origin: process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : '*',
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Attach Socket.io instance to every request for real-time sync events
app.use((req, _res, next) => {
  req.io = io;
  next();
});

// ─── Rate Limiting ─────────────────────────────────────
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 500,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later.' }
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { error: 'Too many auth attempts, please try again later.' }
});

app.use(globalLimiter);

// ─── Health Check ──────────────────────────────────────
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime()
  });
});

// ─── API Routes ────────────────────────────────────────
app.use('/api/auth',    authLimiter, authRoutes);
app.use('/api/files',   fileRoutes);
app.use('/api/folders', folderRoutes);
app.use('/api/shares',  shareRoutes);
app.use('/api/search',  searchRoutes);

// ─── 404 Handler ───────────────────────────────────────
app.use((_req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

// ─── Global Error Handler ──────────────────────────────
app.use((err, _req, res, _next) => {
  console.error('[error]', err.message || err);

  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: `File size exceeds ${process.env.MAX_FILE_SIZE_MB || 100}MB limit` });
  }

  return res.status(err.status || 500).json({
    error: err.message || 'Internal server error'
  });
});

// ─── Real-time Sync ────────────────────────────────────
setupSync(io);

// ─── Start Server ──────────────────────────────────────
server.listen(PORT, () => {
  console.log(`
╔═══════════════════════════════════════════╗
║       Cloud Storage Server Running        ║
╠═══════════════════════════════════════════╣
║  HTTP  : http://localhost:${PORT}             ║
║  WS    : ws://localhost:${PORT}               ║
╚═══════════════════════════════════════════╝
  `);
});

module.exports = { app, server, io };
