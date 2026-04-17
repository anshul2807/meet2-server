import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';

const app = express();
app.use(cors());

const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
});

// ─── Room state ────────────────────────────────────────────
// rooms: Map<roomId, { users: Map<socketId, { name, peerId }>, messages: [] }>
const rooms = new Map();

function getRoomData(roomId) {
  if (!rooms.has(roomId)) return null;
  const room = rooms.get(roomId);
  return {
    id: roomId,
    users: Array.from(room.users.entries()).map(([socketId, data]) => ({
      socketId,
      ...data,
    })),
    userCount: room.users.size,
  };
}

function broadcastRoomUsers(roomId) {
  const roomData = getRoomData(roomId);
  if (roomData) {
    io.to(roomId).emit('room:users', roomData);
  }
}

// ─── Socket.io handlers ───────────────────────────────────
io.on('connection', (socket) => {
  console.log(`✅ Connected: ${socket.id}`);

  // Create a new room
  socket.on('room:create', ({ userName }, callback) => {
    const roomId = generateRoomId();
    rooms.set(roomId, { users: new Map(), messages: [] });
    console.log(`🏠 Room created: ${roomId} by ${userName}`);
    callback({ roomId });
  });

  // Check if room exists
  socket.on('room:check', ({ roomId }, callback) => {
    const exists = rooms.has(roomId);
    callback({ exists, userCount: exists ? rooms.get(roomId).users.size : 0 });
  });

  // Join a room
  socket.on('room:join', ({ roomId, userName }) => {
    if (!rooms.has(roomId)) {
      socket.emit('room:error', { message: 'Room does not exist' });
      return;
    }

    const room = rooms.get(roomId);
    room.users.set(socket.id, { name: userName });
    socket.join(roomId);
    socket.roomId = roomId;
    socket.userName = userName;

    console.log(`👤 ${userName} (${socket.id}) joined room ${roomId}`);

    // Notify the joiner about existing users
    const existingUsers = Array.from(room.users.entries())
      .filter(([id]) => id !== socket.id)
      .map(([socketId, data]) => ({ socketId, ...data }));

    socket.emit('room:existing-users', { users: existingUsers });

    // Notify others that a new user joined
    socket.to(roomId).emit('room:user-joined', {
      socketId: socket.id,
      name: userName,
    });

    // Send chat history to the new user
    socket.emit('chat:history', { messages: room.messages });

    broadcastRoomUsers(roomId);
  });

  // ─── WebRTC Signaling ─────────────────────────────────
  socket.on('webrtc:offer', ({ to, offer }) => {
    socket.to(to).emit('webrtc:offer', {
      from: socket.id,
      offer,
    });
  });

  socket.on('webrtc:answer', ({ to, answer }) => {
    socket.to(to).emit('webrtc:answer', {
      from: socket.id,
      answer,
    });
  });

  socket.on('webrtc:ice-candidate', ({ to, candidate }) => {
    socket.to(to).emit('webrtc:ice-candidate', {
      from: socket.id,
      candidate,
    });
  });

  // ─── Media state changes ──────────────────────────────
  socket.on('media:toggle', ({ type, enabled }) => {
    if (socket.roomId) {
      socket.to(socket.roomId).emit('media:toggled', {
        socketId: socket.id,
        type,
        enabled,
      });
    }
  });

  // ─── Chat ─────────────────────────────────────────────
  socket.on('chat:message', ({ message }) => {
    if (!socket.roomId || !rooms.has(socket.roomId)) return;

    const room = rooms.get(socket.roomId);
    const chatMessage = {
      id: Date.now().toString() + Math.random().toString(36).substr(2, 4),
      sender: socket.userName,
      senderId: socket.id,
      message,
      timestamp: Date.now(),
    };

    room.messages.push(chatMessage);

    // Keep only last 200 messages
    if (room.messages.length > 200) {
      room.messages = room.messages.slice(-200);
    }

    io.to(socket.roomId).emit('chat:message', chatMessage);
  });

  // ─── Disconnect ───────────────────────────────────────
  socket.on('disconnect', () => {
    console.log(`❌ Disconnected: ${socket.id}`);

    if (socket.roomId && rooms.has(socket.roomId)) {
      const room = rooms.get(socket.roomId);
      const userName = room.users.get(socket.id)?.name || 'Unknown';

      room.users.delete(socket.id);

      // Notify others
      socket.to(socket.roomId).emit('room:user-left', {
        socketId: socket.id,
        name: userName,
      });

      broadcastRoomUsers(socket.roomId);

      // If room is empty, clean it up
      if (room.users.size === 0) {
        rooms.delete(socket.roomId);
        console.log(`🗑️  Room ${socket.roomId} deleted (empty)`);
      }
    }
  });
});

// ─── Helpers ───────────────────────────────────────────────
function generateRoomId() {
  const chars = 'abcdefghijklmnopqrstuvwxyz';
  const segments = [];
  for (let i = 0; i < 3; i++) {
    let seg = '';
    for (let j = 0; j < 3 + (i === 1 ? 1 : 0); j++) {
      seg += chars[Math.floor(Math.random() * chars.length)];
    }
    segments.push(seg);
  }
  return segments.join('-'); // e.g., "abc-defg-hij"
}

// ─── Health check ──────────────────────────────────────────
app.get('/', (_req, res) => {
  res.json({
    status: 'ok',
    rooms: rooms.size,
    connections: io.engine.clientsCount,
  });
});

// ─── Start ─────────────────────────────────────────────────
const PORT = process.env.PORT || 8080;
httpServer.listen(PORT, () => {
  console.log(`\n🚀 Meet2 signaling server running on http://localhost:${PORT}\n`);
});
