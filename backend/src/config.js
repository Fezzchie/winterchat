const integer = (name, fallback, min, max) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  return value;
};

const origins = (process.env.ALLOWED_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const authMode = (process.env.AUTH_MODE ?? 'mojang').trim().toLowerCase();
if (!['mojang', 'offline'].includes(authMode)) {
  throw new Error('AUTH_MODE must be either "mojang" or "offline"');
}

export const config = Object.freeze({
  host: process.env.HOST ?? '0.0.0.0',
  port: integer('PORT', 3000, 1, 65535),
  websocketPath: '/ws',
  authMode,
  authTimeoutMs: integer('AUTH_TIMEOUT_MS', 15000, 1000, 60000),
  connectionRateCapacity: integer('CONNECTION_RATE_CAPACITY', 30, 1, 1000),
  connectionRateRefillMs: integer('CONNECTION_RATE_REFILL_MS', 1000, 100, 60000),
  messageRateCapacity: integer('MESSAGE_RATE_CAPACITY', 8, 1, 100),
  messageRateRefillMs: integer('MESSAGE_RATE_REFILL_MS', 1500, 100, 60000),
  authRateCapacity: integer('AUTH_RATE_CAPACITY', 5, 1, 50),
  authRateRefillMs: integer('AUTH_RATE_REFILL_MS', 10000, 100, 60000),
  allowedOrigins: new Set(origins),
});
