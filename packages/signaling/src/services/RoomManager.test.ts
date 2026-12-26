import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager } from './RoomManager';

test('join/leave tracks room participants', async () => {
  const rooms = new RoomManager();
  await rooms.joinRoom('room-1', 'socket-1', 'user-1');
  await rooms.joinRoom('room-1', 'socket-2', 'user-2');
  assert.equal(rooms.getParticipantCount('room-1'), 2);
  assert.deepEqual(
    rooms.getRoomParticipants('room-1').map((p) => p.userId).sort(),
    ['user-1', 'user-2']
  );
  await rooms.leaveRoom('room-1', 'socket-1');
  assert.equal(rooms.getParticipantCount('room-1'), 1);
  await rooms.leaveRoom('room-1', 'socket-2');
  assert.equal(rooms.getParticipantCount('room-1'), 0);
  assert.deepEqual(rooms.getRoomIds(), []);
});
