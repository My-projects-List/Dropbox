const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../config/database');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

// ─────────────────────────────────────────────
// POST /api/shares  (create a share)
// ─────────────────────────────────────────────
router.post('/', authenticate, (req, res) => {
  const { item_id, item_type, shared_with_email, permission, is_public, expires_at } = req.body;

  if (!item_id || !item_type) {
    return res.status(400).json({ error: 'item_id and item_type are required' });
  }

  if (!['file', 'folder'].includes(item_type)) {
    return res.status(400).json({ error: 'item_type must be "file" or "folder"' });
  }

  const perm = permission || 'view';
  if (!['view', 'edit'].includes(perm)) {
    return res.status(400).json({ error: 'permission must be "view" or "edit"' });
  }

  // Verify ownership
  let item;
  if (item_type === 'file') {
    item = db.prepare('SELECT * FROM files WHERE id = ? AND owner_id = ? AND is_deleted = 0').get(item_id, req.user.id);
  } else {
    item = db.prepare('SELECT * FROM folders WHERE id = ? AND owner_id = ?').get(item_id, req.user.id);
  }
  if (!item) return res.status(404).json({ error: `${item_type} not found` });

  let sharedWithId = null;

  if (!is_public && shared_with_email) {
    const target = db.prepare('SELECT id FROM users WHERE email = ?').get(shared_with_email.toLowerCase());
    if (!target) return res.status(404).json({ error: 'User with that email not found' });
    if (target.id === req.user.id) {
      return res.status(400).json({ error: 'Cannot share with yourself' });
    }
    sharedWithId = target.id;
  }

  // Prevent duplicate shares for same user+item
  if (sharedWithId) {
    const existing = db.prepare(`
      SELECT id FROM shares WHERE item_id = ? AND item_type = ? AND shared_with_id = ?
    `).get(item_id, item_type, sharedWithId);
    if (existing) {
      // Update permission instead
      db.prepare('UPDATE shares SET permission = ?, expires_at = ? WHERE id = ?')
        .run(perm, expires_at || null, existing.id);
      const updated = db.prepare('SELECT * FROM shares WHERE id = ?').get(existing.id);
      return res.json({ message: 'Share updated', share: updated });
    }
  }

  const id = uuidv4();
  const shareToken = is_public ? uuidv4().replace(/-/g, '') : null;

  db.prepare(`
    INSERT INTO shares (id, item_id, item_type, owner_id, shared_with_id, share_token, permission, is_public, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, item_id, item_type, req.user.id, sharedWithId, shareToken, perm, is_public ? 1 : 0, expires_at || null);

  const share = db.prepare('SELECT * FROM shares WHERE id = ?').get(id);
  const shareUrl = is_public ? `/api/shares/public/${shareToken}` : null;

  return res.status(201).json({ message: 'Shared successfully', share, shareUrl });
});

// ─────────────────────────────────────────────
// GET /api/shares  (list shares created by user OR shared with user)
// ─────────────────────────────────────────────
router.get('/', authenticate, (req, res) => {
  const { type } = req.query; // 'created' | 'received'

  let shared;
  if (type === 'received') {
    shared = db.prepare(`
      SELECT s.*, u.username as owner_name
      FROM shares s
      JOIN users u ON u.id = s.owner_id
      WHERE s.shared_with_id = ?
        AND (s.expires_at IS NULL OR s.expires_at > datetime('now'))
    `).all(req.user.id);
  } else {
    shared = db.prepare(`
      SELECT s.*, u.username as shared_with_name
      FROM shares s
      LEFT JOIN users u ON u.id = s.shared_with_id
      WHERE s.owner_id = ?
    `).all(req.user.id);
  }

  return res.json({ shares: shared });
});

// ─────────────────────────────────────────────
// GET /api/shares/public/:token  (access public share)
// ─────────────────────────────────────────────
router.get('/public/:token', (req, res) => {
  const share = db.prepare(`
    SELECT * FROM shares WHERE share_token = ? AND is_public = 1
      AND (expires_at IS NULL OR expires_at > datetime('now'))
  `).get(req.params.token);

  if (!share) return res.status(404).json({ error: 'Share not found or expired' });

  let item;
  if (share.item_type === 'file') {
    item = db.prepare(`
      SELECT id, name, original_name, size, mime_type, version, created_at
      FROM files WHERE id = ? AND is_deleted = 0
    `).get(share.item_id);
  } else {
    item = db.prepare('SELECT id, name, path, created_at FROM folders WHERE id = ?').get(share.item_id);
  }

  if (!item) return res.status(404).json({ error: 'Shared item no longer exists' });

  return res.json({ item_type: share.item_type, permission: share.permission, item });
});

// ─────────────────────────────────────────────
// DELETE /api/shares/:id  (revoke a share)
// ─────────────────────────────────────────────
router.delete('/:id', authenticate, (req, res) => {
  const share = db.prepare('SELECT * FROM shares WHERE id = ? AND owner_id = ?').get(req.params.id, req.user.id);
  if (!share) return res.status(404).json({ error: 'Share not found' });

  db.prepare('DELETE FROM shares WHERE id = ?').run(share.id);
  return res.json({ message: 'Share revoked' });
});

// ─────────────────────────────────────────────
// PATCH /api/shares/:id  (update permission)
// ─────────────────────────────────────────────
router.patch('/:id', authenticate, (req, res) => {
  const { permission, expires_at } = req.body;
  const share = db.prepare('SELECT * FROM shares WHERE id = ? AND owner_id = ?').get(req.params.id, req.user.id);
  if (!share) return res.status(404).json({ error: 'Share not found' });

  if (permission && !['view', 'edit'].includes(permission)) {
    return res.status(400).json({ error: 'permission must be "view" or "edit"' });
  }

  db.prepare(`
    UPDATE shares
    SET permission = COALESCE(?, permission), expires_at = COALESCE(?, expires_at)
    WHERE id = ?
  `).run(permission || null, expires_at || null, share.id);

  const updated = db.prepare('SELECT * FROM shares WHERE id = ?').get(share.id);
  return res.json({ message: 'Share updated', share: updated });
});

module.exports = router;
