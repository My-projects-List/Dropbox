const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../config/database');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────
function buildPath(folderId) {
  if (!folderId) return '/';
  const folder = db.prepare('SELECT * FROM folders WHERE id = ?').get(folderId);
  if (!folder) return '/';
  if (!folder.parent_id) return `/${folder.name}`;
  return `${buildPath(folder.parent_id)}/${folder.name}`;
}

function emitSync(req, event, data) {
  if (req.io) req.io.to(`user:${req.user.id}`).emit(event, data);
}

// Get all descendant folder IDs (for cascading deletes)
function getDescendantIds(folderId) {
  const children = db.prepare('SELECT id FROM folders WHERE parent_id = ?').all(folderId);
  let ids = [folderId];
  for (const child of children) {
    ids = ids.concat(getDescendantIds(child.id));
  }
  return ids;
}

// ─────────────────────────────────────────────
// POST /api/folders  (create folder)
// ─────────────────────────────────────────────
router.post('/', authenticate, (req, res) => {
  const { name, parent_id } = req.body;

  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Folder name is required' });
  }

  // Validate parent folder belongs to user (if specified)
  if (parent_id) {
    const parent = db.prepare('SELECT * FROM folders WHERE id = ? AND owner_id = ?').get(parent_id, req.user.id);
    if (!parent) return res.status(404).json({ error: 'Parent folder not found' });
  }

  // Check for duplicate name in same parent
  const duplicate = db.prepare(`
    SELECT id FROM folders WHERE name = ? AND parent_id IS ? AND owner_id = ?
  `).get(name.trim(), parent_id || null, req.user.id);

  if (duplicate) {
    return res.status(409).json({ error: 'A folder with that name already exists here' });
  }

  const id = uuidv4();
  const folderPath = parent_id ? `${buildPath(parent_id)}/${name.trim()}` : `/${name.trim()}`;

  db.prepare(`
    INSERT INTO folders (id, name, parent_id, owner_id, path)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, name.trim(), parent_id || null, req.user.id, folderPath);

  const folder = db.prepare('SELECT * FROM folders WHERE id = ?').get(id);
  emitSync(req, 'folder:created', { folder });
  return res.status(201).json({ message: 'Folder created', folder });
});

// ─────────────────────────────────────────────
// GET /api/folders  (list folders in a parent)
// ─────────────────────────────────────────────
router.get('/', authenticate, (req, res) => {
  const parentId = req.query.parent_id || null;

  const folders = db.prepare(`
    SELECT id, name, parent_id, owner_id, path, created_at, updated_at
    FROM folders
    WHERE owner_id = ? AND parent_id IS ?
    ORDER BY name ASC
  `).all(req.user.id, parentId);

  return res.json({ folders });
});

// ─────────────────────────────────────────────
// GET /api/folders/:id  (folder details + contents)
// ─────────────────────────────────────────────
router.get('/:id', authenticate, (req, res) => {
  const folder = db.prepare('SELECT * FROM folders WHERE id = ? AND owner_id = ?').get(req.params.id, req.user.id);
  if (!folder) return res.status(404).json({ error: 'Folder not found' });

  const subfolders = db.prepare(`
    SELECT id, name, parent_id, path, created_at FROM folders WHERE parent_id = ? AND owner_id = ?
  `).all(folder.id, req.user.id);

  const files = db.prepare(`
    SELECT id, name, size, mime_type, version, created_at, updated_at
    FROM files WHERE folder_id = ? AND owner_id = ? AND is_deleted = 0
  `).all(folder.id, req.user.id);

  return res.json({ folder, subfolders, files });
});

// ─────────────────────────────────────────────
// PATCH /api/folders/:id/rename
// ─────────────────────────────────────────────
router.patch('/:id/rename', authenticate, (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'New name is required' });

  const folder = db.prepare('SELECT * FROM folders WHERE id = ? AND owner_id = ?').get(req.params.id, req.user.id);
  if (!folder) return res.status(404).json({ error: 'Folder not found' });

  // Check for duplicate name in same parent
  const duplicate = db.prepare(`
    SELECT id FROM folders WHERE name = ? AND parent_id IS ? AND owner_id = ? AND id != ?
  `).get(name.trim(), folder.parent_id, req.user.id, folder.id);
  if (duplicate) return res.status(409).json({ error: 'A folder with that name already exists here' });

  const newPath = folder.parent_id
    ? `${buildPath(folder.parent_id)}/${name.trim()}`
    : `/${name.trim()}`;

  db.prepare(`UPDATE folders SET name = ?, path = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(name.trim(), newPath, folder.id);

  const updated = db.prepare('SELECT * FROM folders WHERE id = ?').get(folder.id);
  emitSync(req, 'folder:renamed', { folder: updated });
  return res.json({ message: 'Folder renamed', folder: updated });
});

// ─────────────────────────────────────────────
// PATCH /api/folders/:id/move
// ─────────────────────────────────────────────
router.patch('/:id/move', authenticate, (req, res) => {
  const { parent_id } = req.body;

  const folder = db.prepare('SELECT * FROM folders WHERE id = ? AND owner_id = ?').get(req.params.id, req.user.id);
  if (!folder) return res.status(404).json({ error: 'Folder not found' });

  // Prevent moving into a descendant
  if (parent_id) {
    const descendants = getDescendantIds(folder.id);
    if (descendants.includes(parent_id)) {
      return res.status(400).json({ error: 'Cannot move a folder into its own subdirectory' });
    }

    const parent = db.prepare('SELECT * FROM folders WHERE id = ? AND owner_id = ?').get(parent_id, req.user.id);
    if (!parent) return res.status(404).json({ error: 'Destination folder not found' });
  }

  const newPath = parent_id
    ? `${buildPath(parent_id)}/${folder.name}`
    : `/${folder.name}`;

  db.prepare(`UPDATE folders SET parent_id = ?, path = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(parent_id || null, newPath, folder.id);

  const updated = db.prepare('SELECT * FROM folders WHERE id = ?').get(folder.id);
  emitSync(req, 'folder:moved', { folder: updated });
  return res.json({ message: 'Folder moved', folder: updated });
});

// ─────────────────────────────────────────────
// DELETE /api/folders/:id
// ─────────────────────────────────────────────
router.delete('/:id', authenticate, (req, res) => {
  const folder = db.prepare('SELECT * FROM folders WHERE id = ? AND owner_id = ?').get(req.params.id, req.user.id);
  if (!folder) return res.status(404).json({ error: 'Folder not found' });

  const deleteRecursive = db.transaction((folderId) => {
    const allIds = getDescendantIds(folderId);

    // Soft-delete all files inside
    for (const id of allIds) {
      db.prepare(`UPDATE files SET is_deleted = 1 WHERE folder_id = ?`).run(id);
    }

    // Hard-delete folder records (cascade handles children)
    db.prepare('DELETE FROM folders WHERE id = ?').run(folderId);
  });

  deleteRecursive(folder.id);
  emitSync(req, 'folder:deleted', { folderId: folder.id });
  return res.json({ message: 'Folder and contents deleted' });
});

module.exports = router;
