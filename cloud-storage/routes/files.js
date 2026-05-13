const express = require('express');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const db = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { upload } = require('../middleware/upload');

const router = express.Router();

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────
function canAccess(userId, file, permission = 'view') {
  if (file.owner_id === userId) return true;

  const share = db.prepare(`
    SELECT * FROM shares
    WHERE item_id = ? AND item_type = 'file'
      AND (shared_with_id = ? OR is_public = 1)
      AND (expires_at IS NULL OR expires_at > datetime('now'))
  `).get(file.id, userId);

  if (!share) return false;
  if (permission === 'edit') return share.permission === 'edit';
  return true;
}

function updateStorageUsed(userId) {
  const result = db.prepare(`
    SELECT COALESCE(SUM(size), 0) as total
    FROM files WHERE owner_id = ? AND is_deleted = 0
  `).get(userId);
  db.prepare('UPDATE users SET storage_used = ? WHERE id = ?').run(result.total, userId);
}

function emitSync(req, event, data) {
  if (req.io) {
    req.io.to(`user:${req.user.id}`).emit(event, data);
  }
}

// ─────────────────────────────────────────────
// POST /api/files/upload
// ─────────────────────────────────────────────
router.post('/upload', authenticate, upload.array('files', 20), (req, res) => {
  if (!req.files || req.files.length === 0) {
    return res.status(400).json({ error: 'No files uploaded' });
  }

  const folderId = req.body.folder_id || null;

  // Validate folder ownership if specified
  if (folderId) {
    const folder = db.prepare('SELECT * FROM folders WHERE id = ? AND owner_id = ?').get(folderId, req.user.id);
    if (!folder) return res.status(404).json({ error: 'Folder not found' });
  }

  // Check storage limit
  const totalUploadSize = req.files.reduce((sum, f) => sum + f.size, 0);
  const user = db.prepare('SELECT storage_used, storage_limit FROM users WHERE id = ?').get(req.user.id);
  if (user.storage_used + totalUploadSize > user.storage_limit) {
    // Remove uploaded temp files
    req.files.forEach(f => fs.unlinkSync(f.path));
    return res.status(413).json({ error: 'Storage limit exceeded' });
  }

  const uploaded = [];

  const insertFile = db.transaction((files) => {
    for (const f of files) {
      const fileId = uuidv4();
      const versionId = uuidv4();

      // Check for existing file with same name in same folder (create new version)
      const existing = db.prepare(`
        SELECT * FROM files
        WHERE name = ? AND folder_id IS ? AND owner_id = ? AND is_deleted = 0
      `).get(f.originalname, folderId, req.user.id);

      if (existing) {
        // Save current version to history
        db.prepare(`
          INSERT INTO file_versions (id, file_id, version, storage_path, size, created_by)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(versionId, existing.id, existing.version, existing.storage_path, existing.size, req.user.id);

        // Update file record with new version
        db.prepare(`
          UPDATE files SET storage_path = ?, size = ?, version = version + 1, updated_at = datetime('now')
          WHERE id = ?
        `).run(f.path, f.size, existing.id);

        const updated = db.prepare('SELECT * FROM files WHERE id = ?').get(existing.id);
        uploaded.push(updated);
      } else {
        db.prepare(`
          INSERT INTO files (id, name, original_name, size, mime_type, folder_id, owner_id, storage_path)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(fileId, f.originalname, f.originalname, f.size, f.mimetype, folderId, req.user.id, f.path);

        const newFile = db.prepare('SELECT * FROM files WHERE id = ?').get(fileId);
        uploaded.push(newFile);
      }
    }
  });

  try {
    insertFile(req.files);
    updateStorageUsed(req.user.id);
    emitSync(req, 'file:uploaded', { files: uploaded, folderId });
    return res.status(201).json({ message: 'Files uploaded successfully', files: uploaded });
  } catch (err) {
    console.error('Upload error:', err);
    req.files.forEach(f => { try { fs.unlinkSync(f.path); } catch (_) {} });
    return res.status(500).json({ error: 'Upload failed' });
  }
});

// ─────────────────────────────────────────────
// GET /api/files  (list files in a folder)
// ─────────────────────────────────────────────
router.get('/', authenticate, (req, res) => {
  const folderId = req.query.folder_id || null;

  const files = db.prepare(`
    SELECT id, name, original_name, size, mime_type, folder_id, owner_id, version, created_at, updated_at
    FROM files
    WHERE owner_id = ? AND folder_id IS ? AND is_deleted = 0
    ORDER BY name ASC
  `).all(req.user.id, folderId);

  return res.json({ files });
});

// ─────────────────────────────────────────────
// GET /api/files/:id/download
// ─────────────────────────────────────────────
router.get('/:id/download', authenticate, (req, res) => {
  const file = db.prepare('SELECT * FROM files WHERE id = ? AND is_deleted = 0').get(req.params.id);

  if (!file) return res.status(404).json({ error: 'File not found' });
  if (!canAccess(req.user.id, file, 'view')) {
    return res.status(403).json({ error: 'Access denied' });
  }

  if (!fs.existsSync(file.storage_path)) {
    return res.status(404).json({ error: 'File data not found on server' });
  }

  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(file.original_name)}"`);
  res.setHeader('Content-Type', file.mime_type || 'application/octet-stream');
  res.setHeader('Content-Length', file.size);

  const stream = fs.createReadStream(file.storage_path);
  stream.pipe(res);
});

// ─────────────────────────────────────────────
// GET /api/files/:id  (file metadata)
// ─────────────────────────────────────────────
router.get('/:id', authenticate, (req, res) => {
  const file = db.prepare(`
    SELECT id, name, original_name, size, mime_type, folder_id, owner_id, version, created_at, updated_at
    FROM files WHERE id = ? AND is_deleted = 0
  `).get(req.params.id);

  if (!file) return res.status(404).json({ error: 'File not found' });
  if (!canAccess(req.user.id, file, 'view')) {
    return res.status(403).json({ error: 'Access denied' });
  }

  return res.json({ file });
});

// ─────────────────────────────────────────────
// PATCH /api/files/:id/rename
// ─────────────────────────────────────────────
router.patch('/:id/rename', authenticate, (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'New name is required' });

  const file = db.prepare('SELECT * FROM files WHERE id = ? AND is_deleted = 0').get(req.params.id);
  if (!file) return res.status(404).json({ error: 'File not found' });
  if (!canAccess(req.user.id, file, 'edit')) return res.status(403).json({ error: 'Access denied' });

  db.prepare(`UPDATE files SET name = ?, original_name = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(name.trim(), name.trim(), file.id);

  const updated = db.prepare('SELECT * FROM files WHERE id = ?').get(file.id);
  emitSync(req, 'file:renamed', { file: updated });
  return res.json({ message: 'File renamed', file: updated });
});

// ─────────────────────────────────────────────
// PATCH /api/files/:id/move
// ─────────────────────────────────────────────
router.patch('/:id/move', authenticate, (req, res) => {
  const { folder_id } = req.body; // null = root

  const file = db.prepare('SELECT * FROM files WHERE id = ? AND is_deleted = 0').get(req.params.id);
  if (!file) return res.status(404).json({ error: 'File not found' });
  if (file.owner_id !== req.user.id) return res.status(403).json({ error: 'Access denied' });

  if (folder_id) {
    const folder = db.prepare('SELECT * FROM folders WHERE id = ? AND owner_id = ?').get(folder_id, req.user.id);
    if (!folder) return res.status(404).json({ error: 'Destination folder not found' });
  }

  db.prepare(`UPDATE files SET folder_id = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(folder_id || null, file.id);

  const updated = db.prepare('SELECT * FROM files WHERE id = ?').get(file.id);
  emitSync(req, 'file:moved', { file: updated });
  return res.json({ message: 'File moved', file: updated });
});

// ─────────────────────────────────────────────
// DELETE /api/files/:id
// ─────────────────────────────────────────────
router.delete('/:id', authenticate, (req, res) => {
  const file = db.prepare('SELECT * FROM files WHERE id = ? AND is_deleted = 0').get(req.params.id);
  if (!file) return res.status(404).json({ error: 'File not found' });
  if (file.owner_id !== req.user.id) return res.status(403).json({ error: 'Access denied' });

  // Soft delete
  db.prepare(`UPDATE files SET is_deleted = 1, updated_at = datetime('now') WHERE id = ?`).run(file.id);
  updateStorageUsed(req.user.id);
  emitSync(req, 'file:deleted', { fileId: file.id });
  return res.json({ message: 'File deleted' });
});

// ─────────────────────────────────────────────
// GET /api/files/:id/versions
// ─────────────────────────────────────────────
router.get('/:id/versions', authenticate, (req, res) => {
  const file = db.prepare('SELECT * FROM files WHERE id = ? AND is_deleted = 0').get(req.params.id);
  if (!file) return res.status(404).json({ error: 'File not found' });
  if (!canAccess(req.user.id, file, 'view')) return res.status(403).json({ error: 'Access denied' });

  const versions = db.prepare(`
    SELECT fv.id, fv.version, fv.size, fv.created_at, u.username as created_by
    FROM file_versions fv
    JOIN users u ON u.id = fv.created_by
    WHERE fv.file_id = ?
    ORDER BY fv.version DESC
  `).all(file.id);

  return res.json({ current_version: file.version, versions });
});

// ─────────────────────────────────────────────
// POST /api/files/:id/versions/:version/restore
// ─────────────────────────────────────────────
router.post('/:id/versions/:version/restore', authenticate, (req, res) => {
  const file = db.prepare('SELECT * FROM files WHERE id = ? AND is_deleted = 0').get(req.params.id);
  if (!file) return res.status(404).json({ error: 'File not found' });
  if (file.owner_id !== req.user.id) return res.status(403).json({ error: 'Access denied' });

  const versionRecord = db.prepare(`
    SELECT * FROM file_versions WHERE file_id = ? AND version = ?
  `).get(file.id, parseInt(req.params.version));

  if (!versionRecord) return res.status(404).json({ error: 'Version not found' });

  // Save current as a version entry
  db.prepare(`
    INSERT INTO file_versions (id, file_id, version, storage_path, size, created_by)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(uuidv4(), file.id, file.version, file.storage_path, file.size, req.user.id);

  // Restore
  db.prepare(`
    UPDATE files SET storage_path = ?, size = ?, version = version + 1, updated_at = datetime('now')
    WHERE id = ?
  `).run(versionRecord.storage_path, versionRecord.size, file.id);

  const updated = db.prepare('SELECT * FROM files WHERE id = ?').get(file.id);
  emitSync(req, 'file:restored', { file: updated });
  return res.json({ message: `Restored to version ${req.params.version}`, file: updated });
});

module.exports = router;
