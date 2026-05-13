# Cloud Storage System

A Dropbox-like cloud file storage backend covering all functional and non-functional requirements.

## Tech Stack
- **Runtime**: Node.js + Express.js
- **Database**: SQLite (`better-sqlite3`) — swap for PostgreSQL in production
- **Auth**: JWT + bcrypt
- **File Uploads**: Multer
- **Real-time Sync**: Socket.io
- **Security**: Rate limiting, session-based token revocation, per-user storage limits

---

## Quick Start

```bash
cd cloud-storage
npm install

cp .env.example .env
# Edit .env and set a strong JWT_SECRET

npm start
# Server runs at http://localhost:3000
```

---

## Project Structure

```
cloud-storage/
├── server.js                 # Entry point — Express + Socket.io wiring
├── config/
│   └── database.js           # SQLite schema (users, files, folders, shares, versions, sessions)
├── middleware/
│   ├── auth.js               # JWT Bearer token verification
│   └── upload.js             # Multer config (per-user dirs, type filtering, size limits)
├── routes/
│   ├── auth.js               # Register, login, logout, /me, sessions
│   ├── files.js              # Upload, download, rename, move, delete, versions
│   ├── folders.js            # Create, list, rename, move, delete folders
│   ├── share.js              # Share files/folders with permissions
│   └── search.js             # Keyword search + recent files
└── services/
    └── syncService.js        # Socket.io real-time sync across devices
```

---

## API Reference

### Auth  `POST /api/auth/...`
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/register` | Create account (username, email, password) |
| POST | `/login` | Login → returns JWT token |
| POST | `/logout` | Revoke current session |
| POST | `/logout-all` | Revoke all sessions |
| GET  | `/me` | Get current user profile |
| GET  | `/sessions` | List active sessions |

### Files  `(Authorization: Bearer <token>)`
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/files/upload` | Upload files (multipart, up to 20 files) — body: `files[]`, optional `folder_id` |
| GET  | `/api/files` | List files — query: `?folder_id=` |
| GET  | `/api/files/:id` | File metadata |
| GET  | `/api/files/:id/download` | Download file |
| PATCH | `/api/files/:id/rename` | Rename — body: `{ name }` |
| PATCH | `/api/files/:id/move` | Move — body: `{ folder_id }` |
| DELETE | `/api/files/:id` | Soft-delete |
| GET  | `/api/files/:id/versions` | Version history |
| POST | `/api/files/:id/versions/:v/restore` | Restore a previous version |

### Folders
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/folders` | Create folder — body: `{ name, parent_id? }` |
| GET  | `/api/folders` | List folders — query: `?parent_id=` |
| GET  | `/api/folders/:id` | Folder details + contents |
| PATCH | `/api/folders/:id/rename` | Rename |
| PATCH | `/api/folders/:id/move` | Move — body: `{ parent_id }` |
| DELETE | `/api/folders/:id` | Delete folder and all contents |

### Sharing
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/shares` | Share item — body: `{ item_id, item_type, shared_with_email?, permission, is_public?, expires_at? }` |
| GET  | `/api/shares` | List shares — query: `?type=created\|received` |
| GET  | `/api/shares/public/:token` | Access public share (no auth needed) |
| PATCH | `/api/shares/:id` | Update permission or expiry |
| DELETE | `/api/shares/:id` | Revoke share |

### Search
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET  | `/api/search?q=keyword` | Search files & folders — optional: `type=file\|folder`, `mime_type=`, `folder_id=` |
| GET  | `/api/search/recent` | Recently modified files — optional: `?limit=20` |

---

## Real-time Sync (Socket.io)

Connect with your JWT token:
```js
const socket = io('http://localhost:3000', {
  auth: { token: '<your JWT>' }
});

// Request full state on connect (initial sync)
socket.emit('sync:request_state');
socket.on('sync:state', ({ files, folders }) => { /* hydrate UI */ });

// Listen for changes from other devices
socket.on('file:uploaded',  ({ files, folderId }) => { /* update UI */ });
socket.on('file:renamed',   ({ file }) => { /* ... */ });
socket.on('file:moved',     ({ file }) => { /* ... */ });
socket.on('file:deleted',   ({ fileId }) => { /* ... */ });
socket.on('folder:created', ({ folder }) => { /* ... */ });
socket.on('folder:deleted', ({ folderId }) => { /* ... */ });
```

---

## Capacity at Scale (500M users)

| Metric | Estimate |
|--------|----------|
| Total storage | 500M × 200 files × 1MB = **100 PB** |
| Daily uploads (1% DAU) | 100M × 2 = 200M files/day ≈ **2,300 files/sec** |
| Peak connections | **1M concurrent** (Socket.io cluster + Redis adapter) |
| Metadata DB size | ~500M × 200 rows × ~500B = **~50 TB** → shard by user_id |

**Production scaling path:**
- Replace SQLite → **PostgreSQL** (sharded) + **Redis** for sessions/cache
- Replace local `uploads/` → **S3 / GCS** object storage
- Add **Redis adapter** to Socket.io for multi-node WebSocket clusters
- Add **Elasticsearch** for full-text search at scale
- Deploy behind a **load balancer** (NGINX / ALB) with horizontal scaling
