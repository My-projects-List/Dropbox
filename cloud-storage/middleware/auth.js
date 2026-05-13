const jwt = require('jsonwebtoken');
const db = require('../config/database');

/**
 * Verifies the JWT bearer token and attaches req.user
 */
function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid Authorization header' });
  }

  const token = authHeader.split(' ')[1];

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);

    // Check token is still in the sessions table (logout invalidation)
    const session = db
      .prepare('SELECT * FROM sessions WHERE token = ? AND expires_at > datetime("now")')
      .get(token);

    if (!session) {
      return res.status(401).json({ error: 'Session expired or revoked' });
    }

    // Fetch fresh user record
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.userId);
    if (!user) {
      return res.status(401).json({ error: 'User not found' });
    }

    req.user = user;
    req.token = token;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

module.exports = { authenticate };
