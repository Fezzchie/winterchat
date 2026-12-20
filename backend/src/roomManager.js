export const GLOBAL_ROOM = 'global';
const ROOM_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function normalizeRoom(value) {
  if (typeof value !== 'string') return null;
  const room = value.toLowerCase();
  return ROOM_PATTERN.test(room) ? room : null;
}

export class RoomManager {
  constructor() {
    this.members = new Map();
  }

  join(socket, room) {
    this.leave(socket);
    let members = this.members.get(room);
    if (!members) {
      members = new Set();
      this.members.set(room, members);
    }
    members.add(socket);
    socket.room = room;
  }

  leave(socket) {
    const oldRoom = socket.room;
    if (!oldRoom) return null;
    const members = this.members.get(oldRoom);
    members?.delete(socket);
    if (members?.size === 0) this.members.delete(oldRoom);
    socket.room = null;
    return oldRoom;
  }

  inRoom(room) {
    return [...(this.members.get(room) ?? [])];
  }
}
