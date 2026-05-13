const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const db = require('../config/database');
const { authenticate } = require('../middleware/auth');

const router = express.Router();
const SALT_ROUNDS = 12;

// ─────────────────────────────────────────────
// POST /api/auth/register
// ─────────────────────────────────────────────
router.post('/register', async (req, res) => {
  const { username, email, password } = req.body;

  if (!username || !email || !password) {
    return res.status(400).json({ error: 'username, email, and password are required' });
  }

  // Username: 3-30 chars, alphanumeric + underscores
  if (!/^[a-zA-Z0-9_]{3,30}$/.test(username)) {
    return res.status(400).json({
      error: 'Username must be 3-30 characters and contain only letters, numbers, or underscores'
    });
  }

  // Basic email validation
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Invalid email address' });
  }

  // Password strength: min 8 chars
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  // Check uniqueness
  const existing = db
    .prepare('SELECT id FROM users WHERE username = ? OR email = ?')
    .get(username, email);

  if (existing) {
    return res.status(409).json({ error: 'Username or email already taken' });
  }

  try {
    const id = uuidv4();
    const hash = await bcrypt.hash(password, SALT_ROUNDS);
    const storageLimit = parseInt(process.env.STORAGE_LIMIT_GB || 15) * 1024 * 1024 * 1024;

    db.prepare(`
      INSERT INTO users (id, username, email, password, storage_limit)
      VALUES (?, ?, ?, ?, ?)
    `).run(id, username, email.toLowerCase(), hash, storageLimit);

    // Create root folder for user
    db.prepare(`
      INSERT INTO folders (id, name, parent_id, owner_id, path)
      VALUES (?, 'root', NULL, ?, '/')
    `).run(uuidv4(), id);

    const user = db.prepare('SELECT id, username, email, storage_used, storage_limit, created_at FROM users WHERE id = ?').get(id);

    return res.status(201).json({ message: 'Account created successfully', user });
  } catch (err) {
    console.error('Register error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// ─────────────────────────────────────────────
// POST /api/auth/login
// ─────────────────────────────────────────────
router.post('/login', async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ error: 'email and password are required' });
  }

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email.toLowerCase());

  if (!user) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const match = await bcrypt.compare(password, user.password);
  if (!match) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  try {
    const sessionId = uuidv4();
    const expiresIn = process.env.JWT_EXPIRES_IN || '7d';
    const token = jwt.sign({ userId: user.id, sessionId }, process.env.JWT_SECRET, { expiresIn });

    // Compute expiry date
    const expiresAt = new Date();
    const days = parseInt(expiresIn) || 7;
    expiresAt.setDate(expiresAt.getDate() + days);

    db.prepare(`
      INSERT INTO sessions (id, user_id, token, ip_address, user_agent, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      sessionId,
      user.id,
      token,
      req.ip,
      req.headers['user-agent'],
      expiresAt.toISOString()
    );

    return res.json({
      message: 'Login successful',
      token,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        storage_used: user.storage_used,
        storage_limit: user.storage_limit
      }
    });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// ─────────────────────────────────────────────
// POST /api/auth/logout
// ─────────────────────────────────────────────
router.post('/logout', authenticate, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(req.token);
  return res.json({ message: 'Logged out successfully' });
});

// ─────────────────────────────────────────────
// POST /api/auth/logout-all  (revoke all sessions)
// ─────────────────────────────────────────────
router.post('/logout-all', authenticate, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.user.id);
  return res.json({ message: 'All sessions revoked' });
});

// ─────────────────────────────────────────────
// GET /api/auth/me
// ─────────────────────────────────────────────
router.get('/me', authenticate, (req, res) => {
  const { id, username, email, storage_used, storage_limit, created_at } = req.user;
  return res.json({ id, username, email, storage_used, storage_limit, created_at });
});

// ─────────────────────────────────────────────
// GET /api/auth/sessions  (list active sessions)
// ─────────────────────────────────────────────
router.get('/sessions', authenticate, (req, res) => {
  const sessions = db
    .prepare('SELECT id, ip_address, user_agent, created_at, expires_at FROM sessions WHERE user_id = ? AND expires_at > datetime("now")')
    .all(req.user.id);
  return res.json({ sessions });
});

module.exports = router;
