# Chat demo

Prototype chat app: accounts, 1:1 chats, groups, image messages.

- `server.js` — Node HTTP + WebSocket server (no framework), JSON file storage.
- `assets/index.html` — the client UI (Arabic, RTL), also served at `/`.
- `dist/chat-demo.apk` — the Android WebView build, served at `/app.apk`.

Deploy: any Docker host. The server listens on `$PORT` (default 3000) and stores
data in `$DATA_DIR` (default: the app directory).
