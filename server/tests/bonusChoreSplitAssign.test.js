// Splitting a bonus chore from the pool among several people, and undoing
// the split by returning one part to the pool. A split hands each selected
// person their own copy of the chore — same title and description, their
// share of the Stars — and consumes the original pool schedule. The copies
// share one marker (split_group_id, migration schema44), so returning any
// one part to the pool returns every still-open part with it; a part
// already completed stays put, its Stars already earned. A real HomeGlow
// server on a throwaway database, like bonusChoreReturnToPool.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { freePort } = require('./freePort');

const serverDir = path.resolve(__dirname, '..');
const tmpDir = path.resolve(__dirname, '.tmp');
const testDbPath = path.join(tmpDir, `bonus-chore-split-assign-${process.pid}-${Date.now()}.db`);
const keepTestArtifacts = process.env.HOMEGLOW_TEST_KEEP_ARTIFACTS === '1';
let baseUrl;
let serverProcess;
let serverLogs = '';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function api(pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined && typeof options.body === 'string') headers['Content-Type'] = 'application/json';
  const response = await fetch(`${baseUrl}${pathname}`, { ...options, headers });
  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, body };
}
const post = (p, body) => api(p, { method: 'POST', body: JSON.stringify(body) });
const patch = (p, body) => api(p, { method: 'PATCH', body: JSON.stringify(body) });
const nightly = () => api('/api/system/backgroundTasks');

// The server runs in UTC here, so "today" is the UTC date.
const shift = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const today = shift(0);

test.before(async () => {
  fs.mkdirSync(tmpDir, { recursive: true });
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  serverProcess = spawn(process.execPath, ['index.js'], {
    cwd: serverDir,
    env: {
      ...process.env, PORT: String(port), DB_PATH: testDbPath, TZ: 'UTC',
      ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'),
      HOMEGLOW_DISABLE_BACKGROUND_JOBS: '1', HOMEGLOW_DISABLE_CALENDAR_SYNC: '1', HOMEGLOW_DISABLE_UPDATE_CHECK: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProcess.stdout.on('data', (chunk) => { serverLogs += chunk; });
  serverProcess.stderr.on('data', (chunk) => { serverLogs += chunk; });
  const start = Date.now();
  while (Date.now() - start < 30000) {
    try { if ((await fetch(`${baseUrl}/api/test`)).ok) break; } catch { /* starting */ }
    await delay(250);
  }
});

const stopServer = () => new Promise((resolve) => {
  if (!serverProcess || serverProcess.exitCode !== null) return resolve();
  serverProcess.once('close', resolve);
  serverProcess.kill();
  setTimeout(resolve, 5000);
});

test.after(async () => {
  await stopServer();
  if (process.exitCode && serverLogs) console.error(serverLogs.slice(-4000));
  if (!keepTestArtifacts) {
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${testDbPath}${suffix}`, { force: true });
  }
});

const scheduleById = async (id) => (await api('/api/chore-schedules')).body.find((s) => s.id === id);
const poolChores = async () => (await api('/api/chore-schedules')).body.filter((s) => s.user_id === null && s.visible === 1 && (s.clam_value || 0) > 0);

let people = 0;
async function makeKid(username) {
  people += 1;
  return (await post('/api/users', { username: username || `Kid ${people}`, email: `kid${people}@example.com` })).body.id;
}
// A bonus chore sitting in the pool: unassigned, visible, paying Stars.
// crontab omitted for a one-time chore.
async function makePoolChore({ title, clamValue, crontab = null, description = null }) {
  const chore = (await post('/api/chores', { title, description, clam_value: clamValue })).body.id;
  const body = { chore_id: chore, user_id: null };
  if (crontab) body.crontab = crontab;
  const made = await post('/api/chore-schedules', body);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  return { chore, scheduleId: made.body.id };
}
async function splitSchedule(scheduleId, userIds) {
  return post(`/api/chore-schedules/${scheduleId}/split-assign`, { userIds });
}
async function completeSchedule(scheduleId, userId, date = today) {
  const completed = await post('/api/chores/complete', { chore_schedule_id: scheduleId, user_id: userId, date });
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  return completed.body;
}

test('splitting a 10-Star bonus chore between two people gives 5 each and consumes the pool chore', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Wash the car', clamValue: 10, description: 'Inside and out' });
  const emmett = await makeKid('Emmett');
  const brynn = await makeKid('Brynn');

  const split = await splitSchedule(scheduleId, [emmett, brynn]);
  assert.equal(split.status, 200, JSON.stringify(split.body));
  assert.equal(split.body.success, true);
  assert.equal(typeof split.body.splitGroupId, 'string');
  assert.equal(split.body.schedules.length, 2);

  // Each person has their own copy, worth their share, in selection order.
  const [first, second] = split.body.schedules;
  assert.equal(first.user_id, emmett);
  assert.equal(first.clam_value, 5);
  assert.equal(first.title, 'Wash the car');
  assert.equal(first.description, 'Inside and out');
  assert.equal(first.pool_claimed_on, today);
  assert.equal(second.user_id, brynn);
  assert.equal(second.clam_value, 5);
  assert.equal(second.pool_claimed_on, today);
  // One shared marker for the whole split.
  assert.equal(first.split_group_id, split.body.splitGroupId);
  assert.equal(second.split_group_id, split.body.splitGroupId);
  assert.equal(first.split_group_id, second.split_group_id);

  // The original pool schedule is gone: it is not in the pool any more,
  // and the list no longer carries it at all.
  assert.equal(await scheduleById(scheduleId), undefined);
  assert.deepEqual((await poolChores()).filter((s) => s.title === 'Wash the car'), []);
});

test('the remainder goes one Star each to the first people in selection order', async () => {
  // Fresh kids per split: a kid holding an open bonus chore cannot take
  // another one, so each case gets its own people.
  const first = await makeKid('First');
  const second = await makeKid('Second');

  // 7 over 2 is 4 and 3: the first person picked gets the extra Star.
  const seven = await makePoolChore({ title: 'Rake the leaves', clamValue: 7 });
  const splitSeven = await splitSchedule(seven.scheduleId, [first, second]);
  assert.equal(splitSeven.status, 200, JSON.stringify(splitSeven.body));
  assert.deepEqual(splitSeven.body.schedules.map((s) => s.clam_value), [4, 3]);

  // 10 over 3 is 4, 3 and 3.
  const third = await makeKid('Third');
  const fourth = await makeKid('Fourth');
  const fifth = await makeKid('Fifth');
  const ten = await makePoolChore({ title: 'Clean the garage', clamValue: 10 });
  const splitTen = await splitSchedule(ten.scheduleId, [third, fourth, fifth]);
  assert.equal(splitTen.status, 200, JSON.stringify(splitTen.body));
  assert.deepEqual(splitTen.body.schedules.map((s) => s.clam_value), [4, 3, 3]);
  assert.deepEqual(splitTen.body.schedules.map((s) => s.user_id), [third, fourth, fifth]);

  // The order given decides who gets the extra Star, not the user id:
  // the second person picked first gets 4 here.
  const sixth = await makeKid('Sixth');
  const seventh = await makeKid('Seventh');
  const sevenAgain = await makePoolChore({ title: 'Mop the floor', clamValue: 7 });
  const splitReversed = await splitSchedule(sevenAgain.scheduleId, [seventh, sixth]);
  assert.equal(splitReversed.status, 200, JSON.stringify(splitReversed.body));
  assert.deepEqual(splitReversed.body.schedules.map((s) => [s.user_id, s.clam_value]), [[seventh, 4], [sixth, 3]]);
});

test('splitting needs at least two different people', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Dust the shelves', clamValue: 6 });
  const kid = await makeKid('Solo');

  const one = await splitSchedule(scheduleId, [kid]);
  assert.equal(one.status, 400, JSON.stringify(one.body));
  const none = await splitSchedule(scheduleId, []);
  assert.equal(none.status, 400, JSON.stringify(none.body));
  const sameTwice = await splitSchedule(scheduleId, [kid, kid]);
  assert.equal(sameTwice.status, 400, JSON.stringify(sameTwice.body));
  const notArray = await post(`/api/chore-schedules/${scheduleId}/split-assign`, { userIds: kid });
  assert.equal(notArray.status, 400, JSON.stringify(notArray.body));

  // The pool chore is untouched by the rejected splits.
  const after = await scheduleById(scheduleId);
  assert.equal(after.user_id, null);
  assert.equal(after.clam_value, 6);
});

test('splitting rejects an unknown person, an assigned chore, and a non-bonus chore', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Vacuum the stairs', clamValue: 4 });
  const kid = await makeKid('Real');
  const ghost = await splitSchedule(scheduleId, [kid, 999999]);
  assert.equal(ghost.status, 404, JSON.stringify(ghost.body));

  // Already assigned (claimed) is not a pool chore any more.
  const claimed = await makePoolChore({ title: 'Take out trash', clamValue: 4 });
  const claimer = await makeKid('Claimer');
  const claimedRes = await post(`/api/chore-schedules/${claimed.scheduleId}/claim`, { user_id: claimer });
  assert.equal(claimedRes.status, 200, JSON.stringify(claimedRes.body));
  const assigned = await splitSchedule(claimed.scheduleId, [kid, claimer]);
  assert.equal(assigned.status, 409, JSON.stringify(assigned.body));

  // A chore worth no Stars is not a bonus chore.
  const free = await makePoolChore({ title: 'Make bed', clamValue: 0 });
  const notBonus = await splitSchedule(free.scheduleId, [kid, claimer]);
  assert.equal(notBonus.status, 409, JSON.stringify(notBonus.body));

  // An unknown schedule id is a 404.
  const missing = await splitSchedule(999999, [kid, claimer]);
  assert.equal(missing.status, 404, JSON.stringify(missing.body));
});

test('splitting rejects a person who already has an open bonus chore', async () => {
  const first = await makePoolChore({ title: 'Sweep the porch', clamValue: 2 });
  const second = await makePoolChore({ title: 'Water the plants', clamValue: 6 });
  const greedy = await makeKid('Greedy');
  const other = await makeKid('Other');
  const claimed = await post(`/api/chore-schedules/${first.scheduleId}/claim`, { user_id: greedy });
  assert.equal(claimed.status, 200, JSON.stringify(claimed.body));

  // Greedy's outstanding bonus chore blocks the split for everyone in it.
  const blocked = await splitSchedule(second.scheduleId, [greedy, other]);
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
  assert.match(blocked.body.error, /Greedy/);
  // Nothing was created and the pool chore is still there.
  assert.equal((await scheduleById(second.scheduleId)).user_id, null);
  assert.deepEqual((await poolChores()).filter((s) => s.title === 'Water the plants').map((s) => s.id), [second.scheduleId]);

  // Once Greedy's first chore is done today, the same split goes through.
  await completeSchedule(first.scheduleId, greedy);
  const split = await splitSchedule(second.scheduleId, [greedy, other]);
  assert.equal(split.status, 200, JSON.stringify(split.body));
  assert.deepEqual(split.body.schedules.map((s) => s.clam_value), [3, 3]);
});

test('returning one split part to the pool returns all still-open parts', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Wash the windows', clamValue: 10 });
  const emmett = await makeKid('Emmett');
  const brynn = await makeKid('Brynn');
  const calla = await makeKid('Calla');
  const split = await splitSchedule(scheduleId, [emmett, brynn, calla]);
  assert.equal(split.status, 200, JSON.stringify(split.body));
  const [emmettPart, brynnPart, callaPart] = split.body.schedules;
  assert.deepEqual(split.body.schedules.map((s) => s.clam_value), [4, 3, 3]);

  // Transferring Emmett's part back to the pool (the Transfer dialog's
  // pool target: user_id 0) returns Brynn's and Calla's open parts too.
  const returned = await patch(`/api/chore-schedules/${emmettPart.id}`, { user_id: 0, visible: 1 });
  assert.equal(returned.status, 200, JSON.stringify(returned.body));
  assert.deepEqual(returned.body.returnedSplitScheduleIds.sort(), [brynnPart.id, callaPart.id].sort());

  // Each part is its own pool chore now, worth its split Stars — the
  // split is undone without recombining anything.
  for (const part of [emmettPart, brynnPart, callaPart]) {
    const after = await scheduleById(part.id);
    assert.equal(after.user_id, null);
    assert.equal(after.pool_claimed_on, null);
  }
  const pool = (await poolChores()).filter((s) => s.title === 'Wash the windows');
  assert.deepEqual(pool.map((s) => s.clam_value).sort(), [3, 3, 4]);
  assert.deepEqual(pool.map((s) => s.split_group_id), [split.body.splitGroupId, split.body.splitGroupId, split.body.splitGroupId]);

  // ...and the parts can be claimed or re-split from the pool again.
  const reclaimed = await post(`/api/chore-schedules/${brynnPart.id}/claim`, { user_id: brynn });
  assert.equal(reclaimed.status, 200, JSON.stringify(reclaimed.body));
  assert.equal((await scheduleById(brynnPart.id)).user_id, brynn);
});

test('a completed split part is not returned to the pool', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Polish the silver', clamValue: 7 });
  const emmett = await makeKid('Emmett');
  const brynn = await makeKid('Brynn');
  const split = await splitSchedule(scheduleId, [emmett, brynn]);
  assert.equal(split.status, 200, JSON.stringify(split.body));
  const [emmettPart, brynnPart] = split.body.schedules;
  assert.deepEqual(split.body.schedules.map((s) => s.clam_value), [4, 3]);

  // Emmett does his part today; its Stars are earned.
  await completeSchedule(emmettPart.id, emmett);

  // Brynn decides not to help and sends her part back. Only hers moves:
  // Emmett's completed part stays assigned to him.
  const returned = await patch(`/api/chore-schedules/${brynnPart.id}`, { user_id: 0, visible: 1 });
  assert.equal(returned.status, 200, JSON.stringify(returned.body));
  assert.deepEqual(returned.body.returnedSplitScheduleIds || [], []);
  assert.equal((await scheduleById(brynnPart.id)).user_id, null);
  const emmettAfter = await scheduleById(emmettPart.id);
  assert.equal(emmettAfter.user_id, emmett);
  assert.equal(emmettAfter.clam_value, 4);
});

test('returning a non-split chore to the pool is unchanged', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Sort the laundry', clamValue: 2 });
  const kid = await makeKid('Mover');
  const claimed = await post(`/api/chore-schedules/${scheduleId}/claim`, { user_id: kid });
  assert.equal(claimed.status, 200, JSON.stringify(claimed.body));

  const returned = await patch(`/api/chore-schedules/${scheduleId}`, { user_id: 0, visible: 1 });
  assert.equal(returned.status, 200, JSON.stringify(returned.body));
  assert.equal(returned.body.returnedSplitScheduleIds, undefined);
  const after = await scheduleById(scheduleId);
  assert.equal(after.user_id, null);
  assert.equal(after.pool_claimed_on, null);
  // ...and it can be claimed again afterwards.
  await post(`/api/chore-schedules/${scheduleId}/claim`, { user_id: kid });
  assert.equal((await scheduleById(scheduleId)).user_id, kid);
  await nightly();
  assert.equal((await scheduleById(scheduleId)).user_id, null);
});
