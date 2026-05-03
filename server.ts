import express from "express";
import { createServer as createViteServer } from "vite";
import { WebSocketServer, WebSocket } from "ws";
import { createServer } from "http";
import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const db = new Database("chat.db");

// Initialize DB
db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user TEXT,
    content TEXT,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

async function startServer() {
  const app = express();
  const server = createServer(app);
  const wss = new WebSocketServer({ server });

  const PORT = 3000;

  // API Routes
  app.get("/api/messages", (req, res) => {
    const messages = db.prepare("SELECT * FROM messages ORDER BY timestamp ASC LIMIT 100").all();
    res.json(messages);
  });

  // Delete messages older than 2 days
  const cleanupMessages = () => {
    try {
      const stmt = db.prepare("DELETE FROM messages WHERE timestamp < datetime('now', '-2 days')");
      const info = stmt.run();
      if (info.changes > 0) {
        console.log(`Cleaned up ${info.changes} old messages.`);
      }
    } catch (err) {
      console.error("Cleanup error:", err);
    }
  };

  // Run cleanup on startup and every hour
  cleanupMessages();
  setInterval(cleanupMessages, 60 * 60 * 1000);

  // WebSocket Logic
  interface ClientData {
    ws: WebSocket;
    username: string;
    voiceRoom: string | null;
  }
  const clients = new Map<WebSocket, ClientData>();

  function broadcastUsers() {
    const users = Array.from(clients.values()).map(c => c.username).filter(Boolean);
    const uniqueUsers = [...new Set(users)];
    const msg = JSON.stringify({ type: 'users', users: uniqueUsers });
    clients.forEach((client) => {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(msg);
      }
    });
  }

  wss.on("connection", (ws) => {
    clients.set(ws, { ws, username: "", voiceRoom: null });
    console.log("New client connected");

    ws.on("message", (data) => {
      try {
        const message = JSON.parse(data.toString());
        const client = clients.get(ws);
        if (!client) return;
        
        if (message.type === "join") {
          client.username = message.user;
          broadcastUsers();
        } else if (message.type === "chat") {
          const stmt = db.prepare("INSERT INTO messages (user, content) VALUES (?, ?)");
          const info = stmt.run(message.user, message.content);
          
          const broadcastMsg = JSON.stringify({
            type: "chat",
            id: info.lastInsertRowid,
            user: message.user,
            content: message.content,
            timestamp: new Date().toISOString()
          });

          clients.forEach((c) => {
            if (c.ws.readyState === WebSocket.OPEN) {
              c.ws.send(broadcastMsg);
            }
          });
        } else if (message.type === "join-voice") {
          client.voiceRoom = message.room;
          // Tell others in the room that someone joined
          clients.forEach((c) => {
            if (c.ws !== ws && c.voiceRoom === message.room && c.ws.readyState === WebSocket.OPEN) {
              c.ws.send(JSON.stringify({ type: 'user-joined-voice', username: client.username }));
            }
          });
        } else if (message.type === "leave-voice") {
          const room = client.voiceRoom;
          client.voiceRoom = null;
          clients.forEach((c) => {
            if (c.ws !== ws && c.voiceRoom === room && c.ws.readyState === WebSocket.OPEN) {
              c.ws.send(JSON.stringify({ type: 'user-left-voice', username: client.username }));
            }
          });
        } else if (message.type === "signal") {
          // Route WebRTC signals to specific user
          clients.forEach((c) => {
            if (c.username === message.target && c.ws.readyState === WebSocket.OPEN) {
              c.ws.send(JSON.stringify({
                type: 'signal',
                sender: client.username,
                signal: message.signal
              }));
            }
          });
        }
      } catch (err) {
        console.error("WS Message Error:", err);
      }
    });

    ws.on("close", () => {
      const client = clients.get(ws);
      if (client && client.voiceRoom) {
        clients.forEach((c) => {
          if (c.ws !== ws && c.voiceRoom === client.voiceRoom && c.ws.readyState === WebSocket.OPEN) {
            c.ws.send(JSON.stringify({ type: 'user-left-voice', username: client.username }));
          }
        });
      }
      clients.delete(ws);
      broadcastUsers();
      console.log("Client disconnected");
    });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(__dirname, "dist")));
    app.get("*", (req, res) => {
      res.sendFile(path.join(__dirname, "dist", "index.html"));
    });
  }

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });

  // Graceful shutdown
  const shutdown = () => {
    console.log('\nShutting down gracefully...');
    wss.close(() => {
      console.log('WebSocket server closed.');
    });
    server.close(() => {
      console.log('HTTP server closed.');
    });
    db.close();
    console.log('Database connection closed.');
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer();
