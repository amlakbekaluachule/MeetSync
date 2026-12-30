#!/usr/bin/env node
/**
 * MeetSync end-to-end smoke test — no external services required.
 *
 * Boots the built backend, signaling, AI service, and frontend (on
 * offset ports 4400/3301/5500/3300 by default, overridable via SMOKE_*_PORT)
 * with:
 *   - in-memory store (no PostgreSQL), unreachable Redis (cache is optional)
 *   - unreachable Janus (peer-to-peer signaling fallback)
 *   - no OpenAI / Google credentials (deterministic scheduling fallback)
 * then exercises auth, meetings (REST + GraphQL), AI scheduling, two-client
 * Socket.io signaling (join/offer/answer/ICE/chat/toggle/leave), and the
 * frontend pages. Run `npm run build` first, then `npm run smoke`.
 */
import { spawn } from 'node:child_process';
import { io } from 'socket.io-client';

const API = `http://localhost:${process.env.SMOKE_API_PORT || 4400}`;
const SIGNALING = `http://localhost:${process.env.SMOKE_SIGNALING_PORT || 3301}`;
const AI = `http://localhost:${process.env.SMOKE_AI_PORT || 5500}`;
const FRONTEND = `http://localhost:${process.env.SMOKE_FRONTEND_PORT || 3300}`;

const env = {
  ...process.env,
  NODE_ENV: 'development',
  MEETSYNC_STORE: 'memory',
  DATABASE_URL: '',
  REDIS_URL: 'redis://127.0.0.1:6399',
  JWT_SECRET: 'smoke-test-secret',
  FRONTEND_URL: FRONTEND,
  JANUS_URL: 'http://127.0.0.1:9/janus',
  OPENAI_API_KEY: '',
};

const children = [];
function start(name, command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    env: { ...env, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => process.stdout.write(`[${name}] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[${name}] ${d}`));
  children.push(child);
  return child;
}

const passed = [];
function check(name, condition, detail = '') {
  if (!condition) throw new Error(`FAILED: ${name} ${detail}`);
  passed.push(name);
  console.log(`  ✔ ${name}`);
}

async function waitFor(url, label, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`${label} did not become healthy at ${url}`);
}

async function json(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

function waitEvent(socket, event, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for '${event}'`)), timeoutMs);
    socket.once(event, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

async function main() {
  start('backend', 'node', ['packages/backend/dist/index.js'], { PORT: new URL(API).port });
  start('signaling', 'node', ['packages/signaling/dist/index.js'], { PORT: new URL(SIGNALING).port });
  start('ai', 'node', ['packages/ai-service/dist/index.js'], { PORT: new URL(AI).port });
  start('frontend', 'node', ['packages/frontend/.next/standalone/packages/frontend/server.js'], {
    PORT: new URL(FRONTEND).port,
    HOSTNAME: '127.0.0.1',
  });

  await waitFor(`${API}/health`, 'backend');
  await waitFor(`${SIGNALING}/health`, 'signaling');
  await waitFor(`${AI}/health`, 'ai-service');
  check('all services healthy (no Postgres/Redis/Janus/OpenAI)', true);

  // --- Auth: register two users, login, duplicate + bad-login rejection ---
  const alice = await json(`${API}/api/auth/register`, {
    method: 'POST',
    body: JSON.stringify({ email: 'alice@smoke.local', password: 'smoke-pass-1', firstName: 'Alice', lastName: 'Smoke' }),
  });
  check('register alice', alice.status === 201 && alice.body.token, JSON.stringify(alice.body));
  const bob = await json(`${API}/api/auth/register`, {
    method: 'POST',
    body: JSON.stringify({ email: 'bob@smoke.local', password: 'smoke-pass-2', firstName: 'Bob', lastName: 'Smoke' }),
  });
  check('register bob', bob.status === 201 && bob.body.token);
  const dup = await json(`${API}/api/auth/register`, {
    method: 'POST',
    body: JSON.stringify({ email: 'alice@smoke.local', password: 'smoke-pass-1', firstName: 'Alice', lastName: 'Smoke' }),
  });
  check('duplicate register rejected', dup.status === 400);
  const badLogin = await json(`${API}/api/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email: 'alice@smoke.local', password: 'wrong-password' }),
  });
  check('bad login rejected', badLogin.status === 401);
  const login = await json(`${API}/api/auth/login`, {
    method: 'POST',
    body: JSON.stringify({ email: 'alice@smoke.local', password: 'smoke-pass-1' }),
  });
  check('login alice', login.status === 200 && login.body.token);

  const authA = { Authorization: `Bearer ${alice.body.token}` };
  const authB = { Authorization: `Bearer ${bob.body.token}` };

  const me = await json(`${API}/api/users/me`, { headers: authA });
  check('GET /api/users/me', me.status === 200 && me.body.email === 'alice@smoke.local');
  const unauth = await json(`${API}/api/meetings`);
  check('unauthenticated meetings rejected', unauth.status === 401);

  // --- Meetings REST: create (with bob), list, room lookup, access control ---
  const startTime = new Date(Date.now() + 3600_000).toISOString();
  const endTime = new Date(Date.now() + 7200_000).toISOString();
  const created = await json(`${API}/api/meetings`, {
    method: 'POST',
    headers: authA,
    body: JSON.stringify({ title: 'Smoke Meeting', description: 'e2e', startTime, endTime, participantIds: [bob.body.user.id] }),
  });
  check('create meeting', created.status === 201 && created.body.roomId, JSON.stringify(created.body));
  check('meeting has host + 2 participants', created.body.participants?.length === 2);
  const roomId = created.body.roomId;

  const list = await json(`${API}/api/meetings`, { headers: authB });
  check('bob sees meeting in list', list.status === 200 && list.body.some((m) => m.roomId === roomId));
  const room = await json(`${API}/api/meetings/room/${roomId}`, { headers: authB });
  check('room lookup by roomId', room.status === 200 && room.body.title === 'Smoke Meeting');

  // --- Meeting lifecycle: validation, reschedule, RSVP, cancel ---
  const inverted = await json(`${API}/api/meetings`, {
    method: 'POST',
    headers: authA,
    body: JSON.stringify({ title: 'Backwards', startTime: endTime, endTime: startTime }),
  });
  check('create with end before start rejected', inverted.status === 400, JSON.stringify(inverted.body));
  const meetingId = created.body.id;
  const bobPatch = await json(`${API}/api/meetings/${meetingId}`, {
    method: 'PATCH',
    headers: authB,
    body: JSON.stringify({ title: 'Hijacked' }),
  });
  check('non-host reschedule rejected (404)', bobPatch.status === 404);
  const newStart = new Date(Date.now() + 5400_000).toISOString();
  const newEnd = new Date(Date.now() + 9000_000).toISOString();
  const patched = await json(`${API}/api/meetings/${meetingId}`, {
    method: 'PATCH',
    headers: authA,
    body: JSON.stringify({ title: 'Smoke Meeting (moved)', startTime: newStart, endTime: newEnd }),
  });
  check(
    'host reschedules meeting',
    patched.status === 200 && patched.body.title === 'Smoke Meeting (moved)' && patched.body.startTime === newStart,
    JSON.stringify(patched.body)
  );
  const badPatch = await json(`${API}/api/meetings/${meetingId}`, {
    method: 'PATCH',
    headers: authA,
    body: JSON.stringify({ startTime: new Date(Date.now() + 9900_000).toISOString() }),
  });
  check('reschedule moving start past end rejected', badPatch.status === 400);
  const hostRsvp = await json(`${API}/api/meetings/${meetingId}/rsvp`, {
    method: 'POST',
    headers: authA,
    body: JSON.stringify({ status: 'ACCEPTED' }),
  });
  check('host RSVP rejected', hostRsvp.status === 400);
  const rsvp = await json(`${API}/api/meetings/${meetingId}/rsvp`, {
    method: 'POST',
    headers: authB,
    body: JSON.stringify({ status: 'DECLINED' }),
  });
  check('participant RSVP recorded', rsvp.status === 200 && rsvp.body.status === 'DECLINED', JSON.stringify(rsvp.body));
  const afterRsvp = await json(`${API}/api/meetings/${meetingId}`, { headers: authA });
  check(
    'RSVP visible on the meeting',
    afterRsvp.body.participants?.find((p) => p.userId === bob.body.user.id)?.status === 'DECLINED'
  );
  const cancelled = await json(`${API}/api/meetings/${meetingId}`, { method: 'DELETE', headers: authA });
  check(
    'host cancels meeting (status, not hard delete)',
    cancelled.status === 200 && cancelled.body.status === 'CANCELLED',
    JSON.stringify(cancelled.body)
  );

  // --- GraphQL ---
  const gql = await json(`${API}/graphql`, {
    method: 'POST',
    headers: authA,
    body: JSON.stringify({ query: '{ me { email } meetings { title roomId host { email } participants { user { email } } } }' }),
  });
  check(
    'GraphQL me + meetings with relations',
    gql.status === 200 && gql.body.data?.me?.email === 'alice@smoke.local' && gql.body.data?.meetings?.[0]?.participants?.length === 2,
    JSON.stringify(gql.body)
  );

  // --- AI service: deterministic scheduling without OpenAI/calendar ---
  const suggest = await json(`${AI}/api/suggest-times`, {
    method: 'POST',
    headers: authA,
    body: JSON.stringify({ participantIds: [bob.body.user.id], duration: 30 }),
  });
  check('AI suggest-times returns slots', suggest.status === 200 && suggest.body.suggestions?.length > 0, JSON.stringify(suggest.body));
  const availability = await json(`${AI}/api/calendar/availability?startDate=${startTime}&endDate=${endTime}`, { headers: authA });
  check('AI availability responds', availability.status === 200 && Array.isArray(availability.body.availability?.free));

  // --- Signaling: two clients, P2P path with Janus unreachable ---
  const socketA = io(SIGNALING, { auth: { token: alice.body.token }, transports: ['websocket'] });
  const socketB = io(SIGNALING, { auth: { token: bob.body.token }, transports: ['websocket'] });
  await Promise.all([waitEvent(socketA, 'connect'), waitEvent(socketB, 'connect')]);
  check('both sockets authenticated + connected', true);

  socketA.emit('join-room', { roomId });
  const participantsA = await waitEvent(socketA, 'room-participants');
  check('alice joins room (Janus down, P2P fallback)', participantsA.length === 1);

  const joinedPromise = waitEvent(socketA, 'user-joined');
  socketB.emit('join-room', { roomId });
  const joined = await joinedPromise;
  check('alice notified bob joined', joined.userId === bob.body.user.id);
  const participantsB = await waitEvent(socketB, 'room-participants');
  check('bob sees 2 participants', participantsB.length === 2);

  const offerPromise = waitEvent(socketB, 'offer');
  socketA.emit('offer', { roomId, offer: { type: 'offer', sdp: 'fake-sdp-offer' }, targetSocketId: joined.socketId });
  const offer = await offerPromise;
  check('offer relayed A -> B', offer.offer.sdp === 'fake-sdp-offer' && offer.fromUserId === alice.body.user.id);

  const answerPromise = waitEvent(socketA, 'answer');
  socketB.emit('answer', { roomId, answer: { type: 'answer', sdp: 'fake-sdp-answer' }, targetSocketId: offer.fromSocketId });
  const answer = await answerPromise;
  check('answer relayed B -> A', answer.answer.sdp === 'fake-sdp-answer');

  const icePromise = waitEvent(socketB, 'ice-candidate');
  socketA.emit('ice-candidate', { roomId, candidate: { candidate: 'candidate:1' }, targetSocketId: joined.socketId });
  const ice = await icePromise;
  check('ICE candidate relayed', ice.candidate.candidate === 'candidate:1');

  const chatPromise = waitEvent(socketB, 'chat-message');
  socketA.emit('chat-message', { roomId, message: 'hello from smoke test' });
  const chat = await chatPromise;
  check('chat relayed', chat.message === 'hello from smoke test');

  const togglePromise = waitEvent(socketB, 'user-audio-toggled');
  socketA.emit('toggle-audio', { roomId, isMuted: true });
  const toggle = await togglePromise;
  check('toggle-audio relayed', toggle.isMuted === true);

  const leftPromise = waitEvent(socketA, 'user-left');
  socketB.emit('leave-room', { roomId });
  const left = await leftPromise;
  check('leave-room notified', left.userId === bob.body.user.id);
  socketA.disconnect();
  socketB.disconnect();

  // --- Frontend pages + wiring ---
  const loginPage = await waitFor(`${FRONTEND}/login`, 'frontend');
  const loginHtml = await loginPage.text();
  check('frontend /login renders MeetSync', loginHtml.includes('MeetSync'));
  const home = await fetch(`${FRONTEND}/`, { redirect: 'manual' });
  check('frontend / redirects (to /login when signed out)', [200, 307, 308].includes(home.status), `status=${home.status}`);
  const dashboard = await fetch(`${FRONTEND}/dashboard`);
  check('frontend /dashboard serves', dashboard.status === 200);

  console.log(`\nSMOKE PASS: ${passed.length} checks`);
}

main()
  .catch((error) => {
    console.error(`\nSMOKE FAIL after ${passed.length} checks:`, error.message);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const child of children) child.kill('SIGTERM');
    setTimeout(() => process.exit(process.exitCode || 0), 500);
  });
