const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,16}$/;
const SERVER_ID_PATTERN = /^[0-9a-f]{40}$/;
const UUID_PATTERN = /^[0-9a-f]{32}$/i;

export function isValidUsername(value) {
  return typeof value === 'string' && USERNAME_PATTERN.test(value);
}

export function isValidServerId(value) {
  return typeof value === 'string' && SERVER_ID_PATTERN.test(value);
}

export async function verifyMinecraftSession(username, serverId) {
  if (!isValidUsername(username) || !isValidServerId(serverId)) return null;
  const url = new URL('https://sessionserver.mojang.com/session/minecraft/hasJoined');
  url.searchParams.set('username', username);
  url.searchParams.set('serverId', serverId);

  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  } catch {
    return null;
  }
  if (response.status !== 200) return null;

  let profile;
  try {
    profile = await response.json();
  } catch {
    return null;
  }
  if (!profile || !UUID_PATTERN.test(profile.id ?? '') || !isValidUsername(profile.name)) return null;
  return Object.freeze({
    uuid: profile.id.toLowerCase(),
    username: profile.name,
  });
}
