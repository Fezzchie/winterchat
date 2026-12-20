import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import { TokenBucketRateLimiter } from '../src/rateLimiter.js';
import { normalizeRoom } from '../src/roomManager.js';
import { attachWebSocketServer } from '../src/websocketHandler.js';

test('room names are normalized and restricted', () => {
  assert.equal(normalizeRoom('Build_01'), 'build_01');
  assert.equal(normalizeRoom('a'.repeat(33)), null);
  assert.equal(normalizeRoom('room with spaces'), null);
});

test('token bucket refills over time', () => {
  let now = 1000;
  const limiter = new TokenBucketRateLimiter({
    capacity: 2,
    refillIntervalMs: 1000,
    now: () => now,
  });
  assert.equal(limiter.consume('player'), true);
  assert.equal(limiter.consume('player'), true);
  assert.equal(limiter.consume('player'), false);
  now += 1000;
  assert.equal(limiter.consume('player'), true);
});

test('offline mode accepts a supplied name without calling Mojang', async (context) => {
  const server = createServer();
  const handler = attachWebSocketServer(server, {
    verifySession: async () => {
      throw new Error('Mojang verification must not run in offline mode.');
    },
    settings: {
      websocketPath: '/ws',
      authMode: 'offline',
      authTimeoutMs: 5000,
      connectionRateCapacity: 30,
      connectionRateRefillMs: 1000,
      authRateCapacity: 10,
      authRateRefillMs: 1000,
      messageRateCapacity: 10,
      messageRateRefillMs: 1000,
      allowedOrigins: new Set(),
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await handler.close();
    await new Promise((resolve) => server.close(resolve));
  });

  const url = `ws://127.0.0.1:${server.address().port}/ws`;
  const player = await offlineClient(url, 'ClanMate');
  const peer = await offlineClient(url, 'SecondMate');
  context.after(() => {
    player.close();
    peer.close();
  });

  const messageId = 'c0a80123-4567-489a-8abc-0123456789ac';
  const received = waitForFrame(peer, (frame) => frame.type === 'chat' && frame.messageId === messageId);
  player.send(JSON.stringify({ type: 'chat', messageId, text: 'Offline clan chat works' }));
  assert.equal((await received).username, 'ClanMate');
});

function waitForFrame(socket, predicate, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for WebSocket frame')), timeoutMs);
    const onMessage = (data) => {
      const message = JSON.parse(data.toString());
      if (predicate(message)) {
        clearTimeout(timer);
        socket.off('message', onMessage);
        resolve(message);
      }
    };
    socket.on('message', onMessage);
  });
}

async function authenticatedClient(url, username, uuid) {
  const socket = new WebSocket(url);
  const challengePromise = waitForFrame(socket, (frame) => frame.type === 'auth.challenge');
  await once(socket, 'open');
  const challenge = await challengePromise;
  const welcomePromise = waitForFrame(socket, (frame) => frame.type === 'auth.ok');
  socket.send(JSON.stringify({
    type: 'auth.proof',
    username,
    serverId: challenge.serverId,
  }));
  const welcome = await welcomePromise;
  assert.equal(welcome.uuid, uuid);
  assert.equal(welcome.authMode, 'mojang');
  return socket;
}

async function offlineClient(url, username) {
  const socket = new WebSocket(url);
  const challengePromise = waitForFrame(socket, (frame) => frame.type === 'auth.challenge');
  await once(socket, 'open');
  const challenge = await challengePromise;
  assert.equal(challenge.authMode, 'offline');
  const welcomePromise = waitForFrame(socket, (frame) => frame.type === 'auth.ok');
  socket.send(JSON.stringify({
    type: 'auth.proof',
    username,
    serverId: challenge.serverId,
  }));
  const welcome = await welcomePromise;
  assert.equal(welcome.authMode, 'offline');
  assert.equal(welcome.username, username);
  assert.equal(welcome.uuid, undefined);
  return socket;
}

test('global chat is verified, routed to other clients, and acknowledged once to sender', async (context) => {
  const server = createServer();
  const handler = attachWebSocketServer(server, {
    verifySession: async (username) => ({
      uuid: {
        Winter: '11111111111141118111111111111111',
        Alex: '22222222222242228222222222222222',
        Sam: '33333333333343338333333333333333',
      }[username],
      username,
    }),
    settings: {
      websocketPath: '/ws',
      authMode: 'mojang',
      authTimeoutMs: 5000,
      connectionRateCapacity: 30,
      connectionRateRefillMs: 1000,
      authRateCapacity: 10,
      authRateRefillMs: 1000,
      messageRateCapacity: 10,
      messageRateRefillMs: 1000,
      allowedOrigins: new Set(),
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await handler.close();
    await new Promise((resolve) => server.close(resolve));
  });

  const url = `ws://127.0.0.1:${server.address().port}/ws`;
  const winter = await authenticatedClient(url, 'Winter', '11111111111141118111111111111111');
  const alex = await authenticatedClient(url, 'Alex', '22222222222242228222222222222222');
  context.after(() => {
    winter.close();
    alex.close();
  });

  const messageId = 'c0a80123-4567-489a-8abc-0123456789ab';
  const incoming = waitForFrame(alex, (frame) => frame.type === 'chat' && frame.messageId === messageId);
  const ack = waitForFrame(winter, (frame) => frame.type === 'chat.ack' && frame.messageId === messageId);
  winter.send(JSON.stringify({ type: 'chat', messageId, text: 'Hello from Winter' }));
  assert.equal((await incoming).username, 'Winter');
  assert.equal((await ack).text, 'Hello from Winter');

  const invalidMessage = waitForFrame(winter, (frame) =>
    frame.type === 'error' && frame.message.startsWith('Message must have'));
  winter.send(JSON.stringify({
    type: 'chat',
    messageId: 'c0a80123-4567-489a-8abc-0123456789ad',
    text: 'x'.repeat(257),
  }));
  await invalidMessage;

  const duplicateError = waitForFrame(winter, (frame) => frame.type === 'error' && frame.message === 'Duplicate message ignored.');
  winter.send(JSON.stringify({ type: 'chat', messageId, text: 'Hello from Winter' }));
  await duplicateError;
});

test('room chat stays isolated while the online list spans rooms', async (context) => {
  const server = createServer();
  const handler = attachWebSocketServer(server, {
    verifySession: async (username) => ({
      uuid: username === 'Winter' ? '11111111111141118111111111111111' : '22222222222242228222222222222222',
      username,
    }),
    settings: {
      websocketPath: '/ws',
      authMode: 'mojang',
      authTimeoutMs: 5000,
      connectionRateCapacity: 30,
      connectionRateRefillMs: 1000,
      authRateCapacity: 10,
      authRateRefillMs: 1000,
      messageRateCapacity: 10,
      messageRateRefillMs: 1000,
      allowedOrigins: new Set(),
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await handler.close();
    await new Promise((resolve) => server.close(resolve));
  });

  const url = `ws://127.0.0.1:${server.address().port}/ws`;
  const winter = await authenticatedClient(url, 'Winter', '11111111111141118111111111111111');
  const alex = await authenticatedClient(url, 'Alex', '22222222222242228222222222222222');
  context.after(() => {
    winter.close();
    alex.close();
  });

  const joined = waitForFrame(alex, (frame) => frame.type === 'room.joined' && frame.room === 'builders');
  alex.send(JSON.stringify({ type: 'room.join', room: 'builders' }));
  await joined;

  const messageId = 'c0a80123-4567-489a-8abc-0123456789ae';
  const leakedMessage = new Promise((resolve) => {
    const onMessage = (data) => {
      const frame = JSON.parse(data.toString());
      if (frame.type === 'chat' && frame.messageId === messageId) {
        clearTimeout(timer);
        alex.off('message', onMessage);
        resolve(true);
      }
    };
    const timer = setTimeout(() => {
      alex.off('message', onMessage);
      resolve(false);
    }, 100);
    alex.on('message', onMessage);
  });
  const ack = waitForFrame(winter, (frame) => frame.type === 'chat.ack' && frame.messageId === messageId);
  winter.send(JSON.stringify({ type: 'chat', messageId, text: 'Global only' }));
  await ack;
  assert.equal(await leakedMessage, false);

  const onlineList = waitForFrame(alex, (frame) =>
    frame.type === 'players.list' && frame.players.includes('Winter'));
  alex.send(JSON.stringify({ type: 'players.list' }));
  assert.deepEqual((await onlineList).players, ['Alex', 'Winter']);
});

test('private messages do not reach other room members', async (context) => {
  const server = createServer();
  const handler = attachWebSocketServer(server, {
    verifySession: async (username) => ({
      uuid: {
        Winter: '11111111111141118111111111111111',
        Alex: '22222222222242228222222222222222',
        Sam: '33333333333343338333333333333333',
      }[username],
      username,
    }),
    settings: {
      websocketPath: '/ws',
      authMode: 'mojang',
      authTimeoutMs: 5000,
      connectionRateCapacity: 30,
      connectionRateRefillMs: 1000,
      authRateCapacity: 10,
      authRateRefillMs: 1000,
      messageRateCapacity: 10,
      messageRateRefillMs: 1000,
      allowedOrigins: new Set(),
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await handler.close();
    await new Promise((resolve) => server.close(resolve));
  });

  const url = `ws://127.0.0.1:${server.address().port}/ws`;
  const winter = await authenticatedClient(url, 'Winter', '11111111111141118111111111111111');
  const alex = await authenticatedClient(url, 'Alex', '22222222222242228222222222222222');
  const sam = await authenticatedClient(url, 'Sam', '33333333333343338333333333333333');
  context.after(() => {
    winter.close();
    alex.close();
    sam.close();
  });

  const privateMessageId = 'c0a80123-4567-489a-8abc-0123456789ac';
  const received = waitForFrame(alex, (frame) => frame.type === 'private' && frame.messageId === privateMessageId);
  const ack = waitForFrame(winter, (frame) => frame.type === 'private.ack' && frame.messageId === privateMessageId);
  let leaked = false;
  const onSamFrame = (data) => {
    const frame = JSON.parse(data.toString());
    if (frame.type === 'private' && frame.messageId === privateMessageId) leaked = true;
  };
  sam.on('message', onSamFrame);
  winter.send(JSON.stringify({
    type: 'private',
    messageId: privateMessageId,
    username: 'Alex',
    text: 'Only you should see this',
  }));
  assert.equal((await received).username, 'Winter');
  assert.equal((await ack).username, 'Alex');
  await new Promise((resolve) => setTimeout(resolve, 50));
  sam.off('message', onSamFrame);
  assert.equal(leaked, false);
});
