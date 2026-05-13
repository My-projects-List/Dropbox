const express = require('express');
const db = require('../config/database');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

// ─────────────────────────────────────────────
// GET /api/search?q=keyword&type=file|folder&mime_type=image/*
// ─────────────────────────────────────────────
router.get('/', authenticate, (req, res) => {
  const { q, type, mime_type, folder_id } = req.query;

  if (!q || q.trim().length === 0) {
    return res.status(400).json({ error: 'Search query "q" is required' });
  }

  const keyword = `%${q.trim()}%`;
  const results = { files: [], folders: [] };

  // Search files
  if (!type || type === 'file') {
    let query = `
      SELECT id, name, original_name, size, mime_type, folder_id, version, created_at, updated_at
      FROM files
      WHERE owner_id = ?
        AND is_deleted = 0
        AND (name LIKE ? OR original_name LIKE ?)
    `;
    const params = [req.user.id, keyword, keyword];

    if (mime_type) {
      query += ` AND mime_type LIKE ?`;
      params.push(`%${mime_type}%`);
    }

    if (folder_id) {
      query += ` AND folder_id = ?`;
      params.push(folder_id);
    }

    query += ` ORDER BY updated_at DESC LIMIT 50`;
    results.files = db.prepare(query).all(...params);
  }

  // Also search files shared with user
  const sharedFiles = db.prepare(`
    SELECT f.id, f.name, f.original_name, f.size, f.mime_type, f.folder_id, f.version, f.created_at, f.updated_at,
           u.username as owner_name, s.permission
    FROM files f
    JOIN shares s ON s.item_id = f.id AND s.item_type = 'file'
    JOIN users u ON u.id = f.owner_id
    WHERE s.shared_with_id = ?
      AND f.is_deleted = 0
      AND (f.name LIKE ? OR f.original_name LIKE ?)
      AND (s.expires_at IS NULL OR s.expires_at > datetime('now'))
    LIMIT 20
  `).all(req.user.id, keyword, keyword);

  // Search folders
  if (!type || type === 'folder') {
    let query = `
      SELECT id, name, parent_id, path, created_at, updated_at
      FROM folders
      WHERE owner_id = ? AND name LIKE ?
    `;
    const params = [req.user.id, keyword];

    if (folder_id) {
      query += ` AND parent_id = ?`;
      params.push(folder_id);
    }

    query += ` ORDER BY name ASC LIMIT 50`;
    results.folders = db.prepare(query).all(...params);
  }

  return res.json({
    query: q.trim(),
    results: {
      files: results.files,
      shared_files: sharedFiles,
      folders: results.folders,
      total: results.files.length + sharedFiles.length + results.folders.length
    }
  });
});

// ─────────────────────────────────────────────
// GET /api/search/recent  (recently accessed/modified files)
// ─────────────────────────────────────────────
router.get('/recent', authenticate, (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 20, 100);

  const files = db.prepare(`
    SELECT id, name, size, mime_type, folder_id, version, updated_at
    FROM files
    WHERE owner_id = ? AND is_deleted = 0
    ORDER BY updated_at DESC
    LIMIT ?
  `).all(req.user.id, limit);

  return res.json({ files });
});

module.exports = router;
