import { createHash, randomBytes } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { isValidServerId, isValidUsername, verifyMinecraftSession } from './authentication.js';
import { config } from './config.js';
import { GLOBAL_ROOM, normalizeRoom, RoomManager } from './roomManager.js';
import { TokenBucketRateLimiter } from './rateLimiter.js';

const MESSAGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_MESSAGE_LENGTH = 256;
const MAX_FRAME_BYTES = 4096;
const DEDUPE_TTL_MS = 10 * 60 * 1000;
const MAX_DEDUPE_ENTRIES = 20000;

const send = (socket, payload) => {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
};

const sendError = (socket, message) => send(socket, { type: 'error', message });

function isValidText(value) {
  return typeof value === 'string'
    && [...value].length > 0
    && [...value].length <= MAX_MESSAGE_LENGTH
    && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
}

function isValidMessageId(value) {
  return typeof value === 'string' && MESSAGE_ID_PATTERN.test(value);
}

function parseFrame(data, isBinary) {
  if (isBinary || data.length > MAX_FRAME_BYTES) return null;
  try {
    const value = JSON.parse(data.toString('utf8'));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function clientAddress(request) {
  const forwarded = request.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length <= 512) {
    const parts = forwarded.split(',');
    const last = parts.at(-1)?.trim();
    if (last && last.length <= 64) return last;
  }
  return request.socket.remoteAddress ?? 'unknown';
}

function onlineUsernames(sessions) {
  return [...sessions.values()]
    .map((socket) => socket.identity.username)
    .filter(Boolean)
    .sort((left, right) => left.localeCompare(right));
}

function broadcastOnlinePlayers(sessions) {
  const message = { type: 'players.list', players: onlineUsernames(sessions) };
  for (const socket of sessions.values()) send(socket, message);
}

export function attachWebSocketServer(httpServer, {
  verifySession = verifyMinecraftSession,
  settings = config,
} = {}) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    perMessageDeflate: false,
  });
  const rooms = new RoomManager();
  const sessions = new Map();
  const authLimiter = new TokenBucketRateLimiter({
    capacity: settings.authRateCapacity,
    refillIntervalMs: settings.authRateRefillMs,
  });
  const connectionLimiter = new TokenBucketRateLimiter({
    capacity: settings.connectionRateCapacity,
    refillIntervalMs: settings.connectionRateRefillMs,
  });
  const messageLimiter = new TokenBucketRateLimiter({
    capacity: settings.messageRateCapacity,
    refillIntervalMs: settings.messageRateRefillMs,
  });
  const seenMessages = new Map();

  const dedupeMessage = (identityId, messageId) => {
    const now = Date.now();
    for (const [key, expiresAt] of seenMessages) {
      if (expiresAt > now) break;
      seenMessages.delete(key);
    }
    const key = `${identityId}:${messageId}`;
    if (seenMessages.has(key)) return false;
    seenMessages.set(key, now + DEDUPE_TTL_MS);
    if (seenMessages.size > MAX_DEDUPE_ENTRIES) {
      const firstKey = seenMessages.keys().next().value;
      if (firstKey !== undefined) seenMessages.delete(firstKey);
    }
    return true;
  };

  const cleanup = (socket) => {
    const room = rooms.leave(socket);
    const identity = socket.identity;
    if (identity && sessions.get(identity.id) === socket) {
      sessions.delete(identity.id);
      if (room) broadcastOnlinePlayers(sessions);
    }
  };

  const authenticate = async (socket, frame) => {
    if (socket.identity || socket.authInProgress) {
      sendError(socket, 'Authentication has already been attempted.');
      return;
    }
    if (Date.now() > socket.challengeExpiresAt
      || frame.serverId !== socket.serverId
      || !isValidServerId(frame.serverId)
      || !isValidUsername(frame.username)) {
      sendError(socket, 'Authentication proof is invalid or expired.');
      socket.close(1008, 'Invalid authentication');
      return;
    }
    if (!authLimiter.consume(socket.address)) {
      sendError(socket, 'Too many authentication attempts.');
      socket.close(1008, 'Rate limited');
      return;
    }

    socket.authInProgress = true;
    let identity;
    if (settings.authMode === 'offline') {
      identity = {
        id: createHash('sha256').update(frame.username.toLowerCase()).digest('hex'),
        username: frame.username,
        authMode: 'offline',
      };
    } else {
      const profile = await verifySession(frame.username, frame.serverId);
      if (profile
        && /^[0-9a-f]{32}$/i.test(profile.uuid)
        && isValidUsername(profile.username)
        && profile.username.toLowerCase() === frame.username.toLowerCase()) {
        identity = {
          id: profile.uuid.toLowerCase(),
          uuid: profile.uuid.toLowerCase(),
          username: profile.username,
          authMode: 'mojang',
        };
      }
    }
    if (socket.readyState !== WebSocket.OPEN) return;
    if (!identity) {
      sendError(socket, 'Minecraft session could not be verified.');
      socket.close(1008, 'Authentication failed');
      return;
    }

    const existing = sessions.get(identity.id);
    if (existing && existing !== socket) {
      const oldRoom = rooms.leave(existing);
      existing.close(4001, 'Account connected elsewhere');
      if (oldRoom) broadcastOnlinePlayers(sessions);
    }
    socket.identity = Object.freeze(identity);
    socket.authInProgress = false;
    clearTimeout(socket.authTimer);
    sessions.set(socket.identity.id, socket);
    rooms.join(socket, GLOBAL_ROOM);
    const welcome = {
      type: 'auth.ok',
      authMode: socket.identity.authMode,
      username: socket.identity.username,
      room: GLOBAL_ROOM,
    };
    if (socket.identity.uuid) welcome.uuid = socket.identity.uuid;
    send(socket, welcome);
    broadcastOnlinePlayers(sessions);
  };

  const handleChat = (socket, frame) => {
    if (!isValidMessageId(frame.messageId) || !isValidText(frame.text)) {
      sendError(socket, 'Message must have a valid ID and contain 1 to 256 characters.');
      return;
    }
    if (!messageLimiter.consume(socket.identity.id)) {
      sendError(socket, 'You are sending messages too quickly.');
      return;
    }
    if (!dedupeMessage(socket.identity.id, frame.messageId)) {
      sendError(socket, 'Duplicate message ignored.');
      return;
    }

    const message = {
      type: 'chat',
      messageId: frame.messageId,
      username: socket.identity.username,
      room: socket.room,
      text: frame.text,
    };
    for (const recipient of rooms.inRoom(socket.room)) {
      if (recipient !== socket) send(recipient, message);
    }
    send(socket, { ...message, type: 'chat.ack' });
  };

  const handlePrivateMessage = (socket, frame) => {
    if (!isValidMessageId(frame.messageId) || !isValidText(frame.text) || !isValidUsername(frame.username)) {
      sendError(socket, 'Private message fields are invalid.');
      return;
    }
    if (!messageLimiter.consume(socket.identity.id)) {
      sendError(socket, 'You are sending messages too quickly.');
      return;
    }
    if (!dedupeMessage(socket.identity.id, frame.messageId)) {
      sendError(socket, 'Duplicate message ignored.');
      return;
    }
    const target = [...sessions.values()].find((candidate) =>
      candidate.identity.username.toLowerCase() === frame.username.toLowerCase());
    if (!target || target === socket) {
      sendError(socket, target === socket ? 'You cannot message yourself.' : 'That player is not online.');
      return;
    }

    send(target, {
      type: 'private',
      messageId: frame.messageId,
      username: socket.identity.username,
      text: frame.text,
    });
    send(socket, {
      type: 'private.ack',
      messageId: frame.messageId,
      username: target.identity.username,
      text: frame.text,
    });
  };

  const handleFrame = async (socket, frame) => {
    if (!frame || typeof frame.type !== 'string') {
      sendError(socket, 'Invalid message format.');
      return;
    }
    if (!socket.identity) {
      if (frame.type === 'auth.proof') {
        await authenticate(socket, frame);
      } else {
        sendError(socket, 'Authenticate before sending messages.');
      }
      return;
    }

    switch (frame.type) {
      case 'chat':
        handleChat(socket, frame);
        break;
      case 'private':
        handlePrivateMessage(socket, frame);
        break;
      case 'room.join': {
        const room = normalizeRoom(frame.room);
        if (!room) {
          sendError(socket, 'Room names must be 1 to 32 letters, numbers, underscores, or hyphens.');
          break;
        }
        rooms.join(socket, room);
        send(socket, { type: 'room.joined', room });
        break;
      }
      case 'players.list':
        send(socket, { type: 'players.list', players: onlineUsernames(sessions) });
        break;
      default:
        sendError(socket, 'Unknown WinterChat action.');
    }
  };

  httpServer.on('upgrade', (request, socket, head) => {
    let pathname;
    try {
      pathname = new URL(request.url, 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== settings.websocketPath) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const origin = request.headers.origin;
    if (origin && (settings.allowedOrigins.size === 0 || !settings.allowedOrigins.has(origin))) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (!connectionLimiter.consume(clientAddress(request))) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (client) => wss.emit('connection', client, request));
  });

  wss.on('connection', (socket, request) => {
    socket.address = clientAddress(request);
    socket.serverId = createHash('sha1').update(randomBytes(32)).digest('hex');
    socket.challengeExpiresAt = Date.now() + settings.authTimeoutMs;
    send(socket, {
      type: 'auth.challenge',
      serverId: socket.serverId,
      authMode: settings.authMode,
    });
    socket.authTimer = setTimeout(() => {
      if (!socket.identity) socket.close(1008, 'Authentication timed out');
    }, settings.authTimeoutMs);
    socket.authTimer.unref();
    socket.on('message', (data, isBinary) => {
      const frame = parseFrame(data, isBinary);
      void handleFrame(socket, frame).catch(() => {
        sendError(socket, 'The request could not be processed.');
      });
    });
    socket.on('close', () => {
      clearTimeout(socket.authTimer);
      cleanup(socket);
    });
    socket.on('error', () => cleanup(socket));
  });

  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (socket.isAlive === false) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      socket.ping();
    }
  }, 30000);
  heartbeat.unref();
  wss.on('connection', (socket) => {
    socket.isAlive = true;
    socket.on('pong', () => {
      socket.isAlive = true;
    });
  });

  return {
    close() {
      clearInterval(heartbeat);
      for (const socket of wss.clients) socket.close(1001, 'Server shutting down');
      return new Promise((resolve) => wss.close(resolve));
    },
  };
}
