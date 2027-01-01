// Splitting a bonus chore from the pool among several people, and undoing
// the split by returning the chore to the pool. A split keeps the ONE pool
// schedule: the split rides on it as `split_user_ids` / `split_shares`
// (migration schema46), so the chore keeps its definition, icon, follow-ups,
// list and history. The card shows in each selected person's column, each
// person ticks their own share, and completing writes their share to their
// history row. Back to the pool releases the whole split — but only while
// nobody has ticked: once a share is ticked the split is locked, or the
// ticked share plus the whole chore would pay out more than the chore is
// worth. The nightly return clears an untouched split, so tomorrow it is
// one chore again; a half-done one-time split stays split until every
// share is ticked, when the prune takes it. Only people in the split can
// tick it. A real HomeGlow server on a throwaway database, like
// bonusChoreReturnToPool.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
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
// This week's Saturday, and last week's: the period that just ended.
const dayOfWeek = new Date().getUTCDay();
const thisSaturday = shift(6 - dayOfWeek);
const daysSinceLastSaturday = ((dayOfWeek + 1) % 7) || 7;
const lastSaturday = shift(-daysSinceLastSaturday);
const lastFriday = shift(-daysSinceLastSaturday - 1);
const withDb = (work) => {
  const db = new Database(testDbPath);
  try { return work(db); } finally { db.close(); }
};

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
// In the pool means unassigned and not split: a split chore is already
// claimed, one share per person, and shows in each person's column instead.
const poolChores = async () => (await api('/api/chore-schedules')).body.filter((s) => s.user_id === null && s.visible === 1 && (s.clam_value || 0) > 0 && !s.split_user_ids);
const historyOf = async (userId, date = today) => (await api(`/api/chore-history?user_id=${userId}&date=${date}`)).body;

let people = 0;
async function makeKid(username) {
  people += 1;
  return (await post('/api/users', { username: username || `Kid ${people}`, email: `kid${people}@example.com` })).body.id;
}
// A bonus chore sitting in the pool: unassigned, visible, paying Stars.
// crontab omitted for a one-time chore. `choreFields` go on the chore
// (the claimers list lives there).
async function makePoolChore({ title, clamValue, crontab = null, description = null, choreFields = {} }) {
  const chore = (await post('/api/chores', { title, description, clam_value: clamValue, ...choreFields })).body.id;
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

test('splitting a 10-Star bonus chore between two people gives 5 each and keeps the one pool schedule', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Wash the car', clamValue: 10, description: 'Inside and out' });
  const emmett = await makeKid('Emmett');
  const brynn = await makeKid('Brynn');

  const split = await splitSchedule(scheduleId, [emmett, brynn]);
  assert.equal(split.status, 200, JSON.stringify(split.body));
  assert.equal(split.body.success, true);

  // The same schedule, not a copy: still unassigned, still worth its full
  // Stars, carrying the split as two parallel lists in selection order.
  const updated = split.body.schedule;
  assert.equal(updated.id, scheduleId);
  assert.equal(updated.user_id, null);
  assert.equal(updated.clam_value, 10);
  assert.equal(updated.title, 'Wash the car');
  assert.equal(updated.description, 'Inside and out');
  assert.equal(updated.pool_claimed_on, today);
  assert.deepEqual(updated.split_user_ids, [emmett, brynn]);
  assert.deepEqual(updated.split_shares, [5, 5]);

  // The schedule is still the one schedule, and it is no longer in the
  // pool: it is claimed, one share per person.
  const after = await scheduleById(scheduleId);
  assert.equal(after.id, scheduleId);
  assert.deepEqual(after.split_user_ids, [emmett, brynn]);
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
  assert.deepEqual(splitSeven.body.schedule.split_shares, [4, 3]);
  assert.deepEqual(splitSeven.body.schedule.split_user_ids, [first, second]);

  // 10 over 3 is 4, 3 and 3.
  const third = await makeKid('Third');
  const fourth = await makeKid('Fourth');
  const fifth = await makeKid('Fifth');
  const ten = await makePoolChore({ title: 'Clean the garage', clamValue: 10 });
  const splitTen = await splitSchedule(ten.scheduleId, [third, fourth, fifth]);
  assert.equal(splitTen.status, 200, JSON.stringify(splitTen.body));
  assert.deepEqual(splitTen.body.schedule.split_shares, [4, 3, 3]);
  assert.deepEqual(splitTen.body.schedule.split_user_ids, [third, fourth, fifth]);

  // The order given decides who gets the extra Star, not the user id:
  // the second person picked first gets 4 here.
  const sixth = await makeKid('Sixth');
  const seventh = await makeKid('Seventh');
  const sevenAgain = await makePoolChore({ title: 'Mop the floor', clamValue: 7 });
  const splitReversed = await splitSchedule(sevenAgain.scheduleId, [seventh, sixth]);
  assert.equal(splitReversed.status, 200, JSON.stringify(splitReversed.body));
  assert.deepEqual(splitReversed.body.schedule.split_shares, [4, 3]);
  assert.deepEqual(splitReversed.body.schedule.split_user_ids, [seventh, sixth]);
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
  assert.equal(after.split_user_ids, null);
  assert.equal(after.split_shares, null);
  assert.equal(after.pool_claimed_on, null);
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

  // A chore worth no Stars is not a bonus chore. The pool no longer takes
  // one, but a household may have one there from before.
  const free = await makePoolChore({ title: 'Make bed', clamValue: 1 });
  const db = new Database(testDbPath);
  db.prepare('UPDATE chores SET clam_value = 0 WHERE id = ?').run(free.chore);
  db.close();
  const notBonus = await splitSchedule(free.scheduleId, [kid, claimer]);
  assert.equal(notBonus.status, 409, JSON.stringify(notBonus.body));

  // An unknown schedule id is a 404.
  const missing = await splitSchedule(999999, [kid, claimer]);
  assert.equal(missing.status, 404, JSON.stringify(missing.body));

  // None of the rejected splits left a mark on the pool chore.
  const after = await scheduleById(scheduleId);
  assert.equal(after.split_user_ids, null);
  assert.equal(after.pool_claimed_on, null);
});

test('splitting refuses when any share would be 0 Stars', async () => {
  const kid = await makeKid('One');
  const other = await makeKid('Two');
  const third = await makeKid('Three');
  const fourth = await makeKid('Fourth');

  // 3 Stars among 4 people would leave someone with 0: not a bonus chore
  // for them, and a 0-Star copy would never return to the pool.
  const three = await makePoolChore({ title: 'Wipe the table', clamValue: 3 });
  const tooMany = await splitSchedule(three.scheduleId, [kid, other, third, fourth]);
  assert.equal(tooMany.status, 400, JSON.stringify(tooMany.body));
  assert.match(tooMany.body.error, /0 Stars/);
  assert.equal((await scheduleById(three.scheduleId)).split_user_ids, null);

  // 2 Stars among 3 is the same refusal.
  const two = await makePoolChore({ title: 'Feed the dog', clamValue: 2 });
  const tooManyAgain = await splitSchedule(two.scheduleId, [kid, other, third]);
  assert.equal(tooManyAgain.status, 400, JSON.stringify(tooManyAgain.body));
  assert.equal((await scheduleById(two.scheduleId)).split_user_ids, null);

  // Exactly as many people as Stars is fine: 1 Star each.
  const even = await makePoolChore({ title: 'Water the fern', clamValue: 3 });
  const split = await splitSchedule(even.scheduleId, [kid, other, third]);
  assert.equal(split.status, 200, JSON.stringify(split.body));
  assert.deepEqual(split.body.schedule.split_shares, [1, 1, 1]);
});

test('splitting refuses a person the chore is not offered to', async () => {
  const listed = await makeKid('Listed');
  const other = await makeKid('Other');
  const { scheduleId } = await makePoolChore({
    title: 'Wash the car', clamValue: 6, choreFields: { claim_user_ids: [listed] },
  });

  // The claimers list is the same rule a claim follows (issue #403):
  // someone not on it gets a 403 with the same code.
  const refused = await splitSchedule(scheduleId, [listed, other]);
  assert.equal(refused.status, 403, JSON.stringify(refused.body));
  assert.equal(refused.body.code, 'CHORE_NOT_OFFERED');
  assert.equal((await scheduleById(scheduleId)).split_user_ids, null);

  // The listed person alone cannot split either — two people are required —
  // but two listed people go through.
  const second = await makeKid('Second');
  const { scheduleId: secondId, chore } = await makePoolChore({
    title: 'Rake the leaves', clamValue: 6, choreFields: { claim_user_ids: [listed, second] },
  });
  assert.equal(chore > 0, true);
  const split = await splitSchedule(secondId, [listed, second]);
  assert.equal(split.status, 200, JSON.stringify(split.body));
  assert.deepEqual(split.body.schedule.split_user_ids, [listed, second]);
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
  // Nothing was split and the pool chore is still there.
  assert.equal((await scheduleById(second.scheduleId)).split_user_ids, null);
  assert.deepEqual((await poolChores()).filter((s) => s.title === 'Water the plants').map((s) => s.id), [second.scheduleId]);

  // Once Greedy's first chore is done today, the same split goes through.
  await completeSchedule(first.scheduleId, greedy);
  const split = await splitSchedule(second.scheduleId, [greedy, other]);
  assert.equal(split.status, 200, JSON.stringify(split.body));
  assert.deepEqual(split.body.schedule.split_shares, [3, 3]);
});

test('each person ticks their own share and earns only that share', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Polish the silver', clamValue: 7 });
  const emmett = await makeKid('Emmett');
  const brynn = await makeKid('Brynn');
  const split = await splitSchedule(scheduleId, [emmett, brynn]);
  assert.equal(split.status, 200, JSON.stringify(split.body));
  assert.deepEqual(split.body.schedule.split_shares, [4, 3]);

  // The same schedule id, ticked once per person: each history row carries
  // that person's share, not the chore's full Stars.
  await completeSchedule(scheduleId, emmett);
  const emmettHistory = await historyOf(emmett);
  assert.equal(emmettHistory.length, 1);
  assert.equal(emmettHistory[0].chore_schedule_id, scheduleId);
  assert.equal(emmettHistory[0].clam_value, 4);
  assert.equal(emmettHistory[0].kind, 'completion');

  await completeSchedule(scheduleId, brynn);
  const brynnHistory = await historyOf(brynn);
  assert.equal(brynnHistory.length, 1);
  assert.equal(brynnHistory[0].chore_schedule_id, scheduleId);
  assert.equal(brynnHistory[0].clam_value, 3);

  // The chore itself is unchanged: one schedule, still worth 7 Stars.
  const after = await scheduleById(scheduleId);
  assert.equal(after.clam_value, 7);
  assert.deepEqual(after.split_user_ids, [emmett, brynn]);
});

test('a split share counts as an outstanding bonus chore', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Wash the windows', clamValue: 6 });
  const emmett = await makeKid('Emmett');
  const brynn = await makeKid('Brynn');
  const split = await splitSchedule(scheduleId, [emmett, brynn]);
  assert.equal(split.status, 200, JSON.stringify(split.body));

  // Emmett is holding a share, so he cannot claim another bonus chore
  // and cannot be split into another one either.
  const other = await makePoolChore({ title: 'Mop the floor', clamValue: 4 });
  const claimBlocked = await post(`/api/chore-schedules/${other.scheduleId}/claim`, { user_id: emmett });
  assert.equal(claimBlocked.status, 409, JSON.stringify(claimBlocked.body));
  const third = await makePoolChore({ title: 'Dust the shelves', clamValue: 4 });
  const splitBlocked = await splitSchedule(third.scheduleId, [emmett, brynn]);
  assert.equal(splitBlocked.status, 409, JSON.stringify(splitBlocked.body));

  // Once Emmett ticks his share, he is free again — Brynn's open share
  // does not block him.
  await completeSchedule(scheduleId, emmett);
  const claim = await post(`/api/chore-schedules/${other.scheduleId}/claim`, { user_id: emmett });
  assert.equal(claim.status, 200, JSON.stringify(claim.body));
  assert.equal((await scheduleById(other.scheduleId)).user_id, emmett);
});

test('back to the pool releases the whole split', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Wash the windows', clamValue: 10 });
  const emmett = await makeKid('Emmett');
  const brynn = await makeKid('Brynn');
  const calla = await makeKid('Calla');
  const split = await splitSchedule(scheduleId, [emmett, brynn, calla]);
  assert.equal(split.status, 200, JSON.stringify(split.body));
  assert.deepEqual(split.body.schedule.split_shares, [4, 3, 3]);

  // Transferring the chore back to the pool (the Transfer dialog's pool
  // target: user_id 0) releases the whole split at once — one child
  // sending it back does not leave the others holding their parts.
  const returned = await patch(`/api/chore-schedules/${scheduleId}`, { user_id: 0, visible: 1 });
  assert.equal(returned.status, 200, JSON.stringify(returned.body));
  assert.deepEqual(returned.body, { success: true });

  // One pool chore again, worth its full Stars, with no split on it.
  const after = await scheduleById(scheduleId);
  assert.equal(after.user_id, null);
  assert.equal(after.pool_claimed_on, null);
  assert.equal(after.split_user_ids, null);
  assert.equal(after.split_shares, null);
  assert.equal(after.clam_value, 10);
  assert.deepEqual((await poolChores()).filter((s) => s.title === 'Wash the windows').map((s) => s.id), [scheduleId]);

  // ...and it can be claimed or re-split from the pool again.
  const reclaimed = await post(`/api/chore-schedules/${scheduleId}/claim`, { user_id: brynn });
  assert.equal(reclaimed.status, 200, JSON.stringify(reclaimed.body));
  assert.equal((await scheduleById(scheduleId)).user_id, brynn);
});

test('a split locks once a share is ticked: it cannot be released or handed to one person', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Polish the silver', clamValue: 7 });
  const emmett = await makeKid('Emmett');
  const brynn = await makeKid('Brynn');
  const calla = await makeKid('Calla');
  const split = await splitSchedule(scheduleId, [emmett, brynn]);
  assert.equal(split.status, 200, JSON.stringify(split.body));
  assert.deepEqual(split.body.schedule.split_shares, [4, 3]);

  // Emmett does his share today; its Stars are earned.
  await completeSchedule(scheduleId, emmett);
  assert.equal((await historyOf(emmett))[0].clam_value, 4);

  // Brynn sending the chore back to the pool would put the whole 7-Star
  // chore back up for grabs on top of Emmett's 4: refused.
  const returned = await patch(`/api/chore-schedules/${scheduleId}`, { user_id: 0, visible: 1 });
  assert.equal(returned.status, 409, JSON.stringify(returned.body));
  // Handing it to one person is the same overpay: refused too.
  const handed = await patch(`/api/chore-schedules/${scheduleId}`, { user_id: calla, visible: 1 });
  assert.equal(handed.status, 409, JSON.stringify(handed.body));

  // The split is untouched by the refused moves, and the ticked share
  // stays earned; Brynn's share is still open.
  const after = await scheduleById(scheduleId);
  assert.equal(after.user_id, null);
  assert.deepEqual(after.split_user_ids, [emmett, brynn]);
  assert.deepEqual(after.split_shares, [4, 3]);
  assert.equal((await historyOf(emmett)).length, 1);
  assert.equal((await historyOf(emmett))[0].clam_value, 4);
  assert.equal((await historyOf(brynn)).length, 0);
});

test('a split nobody has ticked can still be handed to one person', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Wash the windows', clamValue: 10 });
  const emmett = await makeKid('Emmett');
  const brynn = await makeKid('Brynn');
  const calla = await makeKid('Calla');
  const split = await splitSchedule(scheduleId, [emmett, brynn]);
  assert.equal(split.status, 200, JSON.stringify(split.body));

  // Before anyone has ticked, handing the whole chore to one person is
  // fine: nothing has been paid out yet.
  const handed = await patch(`/api/chore-schedules/${scheduleId}`, { user_id: calla, visible: 1 });
  assert.equal(handed.status, 200, JSON.stringify(handed.body));
  const after = await scheduleById(scheduleId);
  assert.equal(after.user_id, calla);
  assert.equal(after.split_user_ids, null);
  assert.equal(after.split_shares, null);
  assert.equal(after.clam_value, 10);
});

test('only people in the split can tick it', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Sweep the porch', clamValue: 10 });
  const ava = await makeKid('Ava');
  const ben = await makeKid('Ben');
  const cal = await makeKid('Cal');
  const split = await splitSchedule(scheduleId, [ava, ben]);
  assert.equal(split.status, 200, JSON.stringify(split.body));
  assert.deepEqual(split.body.schedule.split_shares, [5, 5]);

  // Cal is not in the split: ticking it would earn him the full 10 Stars
  // on top of Ava's and Ben's shares. Refused, with nothing recorded.
  const refused = await post('/api/chores/complete', { chore_schedule_id: scheduleId, user_id: cal, date: today });
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.match(refused.body.error, /Only people in the split/);
  assert.equal((await historyOf(cal)).length, 0);

  // The split members can still tick their own shares.
  await completeSchedule(scheduleId, ava);
  assert.equal((await historyOf(ava))[0].clam_value, 5);
  await completeSchedule(scheduleId, ben);
  assert.equal((await historyOf(ben))[0].clam_value, 5);
});

test('the nightly return clears the split, so tomorrow it is one chore again', async () => {
  // A one-time split...
  const { scheduleId } = await makePoolChore({ title: 'Wash the car', clamValue: 6 });
  const emmett = await makeKid('Emmett');
  const brynn = await makeKid('Brynn');
  const split = await splitSchedule(scheduleId, [emmett, brynn]);
  assert.equal(split.status, 200, JSON.stringify(split.body));

  // ...and a recurring split, which the one-time reset and the claimed
  // recurring return both miss: it is unassigned, so neither catches it.
  // Fresh kids here: the first split already has Emmett and Brynn holding
  // an open share, so they cannot take another one.
  const recurringEmmett = await makeKid('Recurring Emmett');
  const recurringBrynn = await makeKid('Recurring Brynn');
  const recurring = await makePoolChore({ title: 'Take out trash', clamValue: 4, crontab: '0 0 * * *' });
  const recurringSplit = await splitSchedule(recurring.scheduleId, [recurringEmmett, recurringBrynn]);
  assert.equal(recurringSplit.status, 200, JSON.stringify(recurringSplit.body));

  await nightly();

  for (const id of [scheduleId, recurring.scheduleId]) {
    const after = await scheduleById(id);
    assert.equal(after.user_id, null);
    assert.equal(after.pool_claimed_on, null);
    assert.equal(after.split_user_ids, null);
    assert.equal(after.split_shares, null);
  }
  assert.deepEqual((await poolChores()).filter((s) => s.id === scheduleId || s.id === recurring.scheduleId).map((s) => s.id).sort(), [scheduleId, recurring.scheduleId].sort());

  // A share ticked before the return stays earned — and for a one-time
  // split, the split itself stays too: with one share ticked and the
  // other still open, returning it to the pool would put the whole
  // chore back up for grabs and let the prune take it as "done" on the
  // one ticked share.
  const third = await makePoolChore({ title: 'Sweep the porch', clamValue: 6 });
  await splitSchedule(third.scheduleId, [emmett, brynn]);
  await completeSchedule(third.scheduleId, emmett);
  await nightly();
  assert.equal((await historyOf(emmett)).filter((h) => h.chore_schedule_id === third.scheduleId).length, 1);
  assert.equal((await historyOf(emmett)).filter((h) => h.chore_schedule_id === third.scheduleId)[0].clam_value, 3);
  const thirdAfter = await scheduleById(third.scheduleId);
  assert.deepEqual(thirdAfter.split_user_ids, [emmett, brynn]);
  assert.deepEqual(thirdAfter.split_shares, [3, 3]);
  assert.equal(thirdAfter.pool_claimed_on, today);
  assert.equal(thirdAfter.user_id, null);

  // A recurring split is different: tomorrow is a new day of the chore,
  // worth its full Stars again, so a ticked share does not hold it back
  // from returning.
  const recurringHalf = await makePoolChore({ title: 'Feed the cat', clamValue: 4, crontab: '0 0 * * *' });
  await splitSchedule(recurringHalf.scheduleId, [recurringEmmett, recurringBrynn]);
  await completeSchedule(recurringHalf.scheduleId, recurringEmmett);
  await nightly();
  const recurringHalfAfter = await scheduleById(recurringHalf.scheduleId);
  assert.equal(recurringHalfAfter.split_user_ids, null);
  assert.equal(recurringHalfAfter.pool_claimed_on, null);
  assert.equal((await historyOf(recurringEmmett)).filter((h) => h.chore_schedule_id === recurringHalf.scheduleId).length, 1);
});

test('the nightly prune only takes a split once every share is ticked', async () => {
  const emmett = await makeKid('Emmett');
  const brynn = await makeKid('Brynn');

  // Both shares ticked: the one-time chore is done, so the nightly prune
  // takes the schedule (and its chore) like any completed one-time chore.
  const done = await makePoolChore({ title: 'Wash the car', clamValue: 6 });
  await splitSchedule(done.scheduleId, [emmett, brynn]);
  await completeSchedule(done.scheduleId, emmett);
  await completeSchedule(done.scheduleId, brynn);
  await nightly();
  assert.equal(await scheduleById(done.scheduleId), undefined);

  // Only one share ticked: the schedule stays, and the split stays with
  // it — the other share is still open, so returning it to the pool
  // would let the next night prune it as "done" on the one ticked share.
  const halfDone = await makePoolChore({ title: 'Take out trash', clamValue: 6 });
  await splitSchedule(halfDone.scheduleId, [emmett, brynn]);
  await completeSchedule(halfDone.scheduleId, emmett);
  await nightly();
  const after = await scheduleById(halfDone.scheduleId);
  assert.equal(after.user_id, null);
  assert.deepEqual(after.split_user_ids, [emmett, brynn]);
  assert.deepEqual(after.split_shares, [3, 3]);
  assert.equal(after.clam_value, 6);
  assert.deepEqual((await poolChores()).filter((s) => s.id === halfDone.scheduleId).map((s) => s.id), []);
  // ...and the ticked share is still earned, by schedule if not by id:
  // the history row survives the night.
  assert.equal((await historyOf(emmett)).filter((h) => h.chore_schedule_id === halfDone.scheduleId).length, 1);

  // Night 2, still untouched by Brynn: the split survives again, with
  // Brynn's share still open — it is not pruned and not back in the pool.
  await nightly();
  const nightTwo = await scheduleById(halfDone.scheduleId);
  assert.deepEqual(nightTwo.split_user_ids, [emmett, brynn]);
  assert.deepEqual((await poolChores()).filter((s) => s.id === halfDone.scheduleId).map((s) => s.id), []);

  // Once Brynn ticks her share too, the next night prunes the schedule
  // (and its chore) like any completed one-time chore.
  await completeSchedule(halfDone.scheduleId, brynn);
  await nightly();
  assert.equal(await scheduleById(halfDone.scheduleId), undefined);
});

test('returning a non-split chore to the pool is unchanged', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Sort the laundry', clamValue: 2 });
  const kid = await makeKid('Mover');
  const claimed = await post(`/api/chore-schedules/${scheduleId}/claim`, { user_id: kid });
  assert.equal(claimed.status, 200, JSON.stringify(claimed.body));

  const returned = await patch(`/api/chore-schedules/${scheduleId}`, { user_id: 0, visible: 1 });
  assert.equal(returned.status, 200, JSON.stringify(returned.body));
  assert.deepEqual(returned.body, { success: true });
  const after = await scheduleById(scheduleId);
  assert.equal(after.user_id, null);
  assert.equal(after.pool_claimed_on, null);
  // ...and it can be claimed again afterwards.
  await post(`/api/chore-schedules/${scheduleId}/claim`, { user_id: kid });
  assert.equal((await scheduleById(scheduleId)).user_id, kid);
  await nightly();
  assert.equal((await scheduleById(scheduleId)).user_id, null);
});

test('a member cannot tick the same share twice, even on a later date', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Wash the car', clamValue: 10 });
  const ava = await makeKid('Ava');
  const ben = await makeKid('Ben');
  const split = await splitSchedule(scheduleId, [ava, ben]);
  assert.equal(split.status, 200, JSON.stringify(split.body));
  assert.deepEqual(split.body.schedule.split_shares, [5, 5]);

  // Ava ticks her share today.
  await completeSchedule(scheduleId, ava);
  assert.equal((await historyOf(ava)).filter((h) => h.chore_schedule_id === scheduleId).length, 1);

  // The row says so: Ava's share is done, Ben's is still open.
  const afterTick = await scheduleById(scheduleId);
  assert.deepEqual(afterTick.split_done_user_ids, [ava]);

  // Tomorrow she ticks again: refused — the share is done since the split
  // was made, not just for today. Nothing more is paid out.
  const tomorrow = shift(1);
  const again = await post('/api/chores/complete', { chore_schedule_id: scheduleId, user_id: ava, date: tomorrow });
  assert.equal(again.status, 409, JSON.stringify(again.body));
  assert.match(again.body.error, /already completed their share/);
  assert.equal((await historyOf(ava)).filter((h) => h.chore_schedule_id === scheduleId).length, 1);
  assert.equal((await historyOf(ava, tomorrow)).length, 0);

  // Ben's share is still open: he can tick tomorrow, for his 5 only.
  const benTomorrow = await post('/api/chores/complete', { chore_schedule_id: scheduleId, user_id: ben, date: tomorrow });
  assert.equal(benTomorrow.status, 200, JSON.stringify(benTomorrow.body));
  assert.equal((await historyOf(ben, tomorrow))[0].clam_value, 5);
  assert.deepEqual((await scheduleById(scheduleId)).split_done_user_ids, [ava, ben]);
});

test('claiming a split chore is refused', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Sweep the porch', clamValue: 10 });
  const ava = await makeKid('Ava');
  const ben = await makeKid('Ben');
  const cal = await makeKid('Cal');
  const split = await splitSchedule(scheduleId, [ava, ben]);
  assert.equal(split.status, 200, JSON.stringify(split.body));

  // A stale display still showing it in the pool cannot claim it on top
  // of the split: Cal would hold a chore he cannot tick.
  const claimed = await post(`/api/chore-schedules/${scheduleId}/claim`, { user_id: cal });
  assert.equal(claimed.status, 409, JSON.stringify(claimed.body));
  assert.match(claimed.body.error, /already split/);

  // The split is untouched, and Cal holds nothing.
  const after = await scheduleById(scheduleId);
  assert.equal(after.user_id, null);
  assert.deepEqual(after.split_user_ids, [ava, ben]);
  assert.deepEqual(after.split_shares, [5, 5]);
  assert.equal((await historyOf(cal)).length, 0);

  // The split members can still tick their own shares.
  await completeSchedule(scheduleId, ava);
  assert.equal((await historyOf(ava))[0].clam_value, 5);
});

test('an admin PATCH that resends the same user_id keeps the split', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Wash the windows', clamValue: 10 });
  const ava = await makeKid('Ava');
  const ben = await makeKid('Ben');
  const split = await splitSchedule(scheduleId, [ava, ben]);
  assert.equal(split.status, 200, JSON.stringify(split.body));

  // The schedule dialog sends user_id with every save: resending the
  // split's own (null, the pool) while changing the due time is not a
  // move, so the split survives the save.
  const saved = await patch(`/api/chore-schedules/${scheduleId}`, { user_id: null, visible: 1, due_time: '18:00' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const afterSave = await scheduleById(scheduleId);
  assert.deepEqual(afterSave.split_user_ids, [ava, ben]);
  assert.deepEqual(afterSave.split_shares, [5, 5]);
  assert.equal(afterSave.pool_claimed_on, today);
  assert.equal(afterSave.due_time, '18:00');

  // The same save once a share is ticked is not refused either — nobody
  // moved it — and the split still stands.
  await completeSchedule(scheduleId, ava);
  const savedAgain = await patch(`/api/chore-schedules/${scheduleId}`, { user_id: null, visible: 1, due_time: '19:00' });
  assert.equal(savedAgain.status, 200, JSON.stringify(savedAgain.body));
  const afterSecondSave = await scheduleById(scheduleId);
  assert.deepEqual(afterSecondSave.split_user_ids, [ava, ben]);
  assert.equal(afterSecondSave.due_time, '19:00');

  // A real move after a tick is still refused: the lock is about moving,
  // not about saving.
  const moved = await patch(`/api/chore-schedules/${scheduleId}`, { user_id: 0, visible: 1 });
  assert.equal(moved.status, 409, JSON.stringify(moved.body));
});

test('splitting an already-split chore is refused', async () => {
  const { scheduleId } = await makePoolChore({ title: 'Mop the floor', clamValue: 10 });
  const ava = await makeKid('Ava');
  const ben = await makeKid('Ben');
  const cal = await makeKid('Cal');
  const split = await splitSchedule(scheduleId, [ava, ben]);
  assert.equal(split.status, 200, JSON.stringify(split.body));

  // A stale display still showing it in the pool cannot split it again:
  // the new split would reset the claim date and reopen ticked shares.
  const again = await splitSchedule(scheduleId, [ava, cal]);
  assert.equal(again.status, 409, JSON.stringify(again.body));
  assert.match(again.body.error, /already split/);

  const after = await scheduleById(scheduleId);
  assert.deepEqual(after.split_user_ids, [ava, ben]);
  assert.deepEqual(after.split_shares, [5, 5]);
  assert.equal(after.pool_claimed_on, today);
});

// A half-done split on an any-day chore expires with its period (mrramam,
// Dec 1, on #407): a split Ava + Ben on a weekly any-day card, Ava ticked,
// Saturday passed — the card stayed visible for weeks, Ben could still tick
// it and be paid, and his open share blocked his bonus claims. The period
// ending prunes the card regardless of its ticks: Ava's Stars stay earned,
// Ben cannot tick the stale card, the next week's card rolls, and Ben is
// free to claim again.
test('a half-done split on an any-day chore expires with its period', async () => {
  const ava = await makeKid('Ava');
  const ben = await makeKid('Ben');

  // Weekly any-day 5-Star bonus chore in the pool: one card, due this
  // week's Saturday.
  const chore = (await post('/api/chores', { title: 'Practice piano', clam_value: 5 })).body.id;
  const parent = await post('/api/chore-schedules', { chore_id: chore, user_id: null, crontab: '0 0 * * *', duration: 'any-day', interval: '1w' });
  assert.equal(parent.status, 200, JSON.stringify(parent.body));
  const parentId = parent.body.id;
  const cards = (await api('/api/chore-schedules')).body.filter((s) => s.parent_schedule_id === parentId);
  assert.equal(cards.length, 1);
  const card = cards[0];
  assert.equal(card.due_date, thisSaturday);

  // Split it Ava + Ben: 5 Stars is 3 and 2.
  const split = await splitSchedule(card.id, [ava, ben]);
  assert.equal(split.status, 200, JSON.stringify(split.body));
  assert.deepEqual(split.body.schedule.split_shares, [3, 2]);

  // Last week, as it happened: the split was made on Friday, Ava ticked
  // her share on Saturday, the card's last day.
  withDb((db) => db.prepare('UPDATE chore_schedules SET pool_claimed_on = ?, due_date = ? WHERE id = ?')
    .run(lastFriday, lastSaturday, card.id));
  await completeSchedule(card.id, ava, lastSaturday);
  const avaTick = (await historyOf(ava, lastSaturday)).filter((h) => h.chore_schedule_id === card.id);
  assert.equal(avaTick.length, 1);
  assert.equal(avaTick[0].clam_value, 3);

  // Ben's open share blocks his bonus claims while the card is stale.
  const other = await makePoolChore({ title: 'Wash the windows', clamValue: 4 });
  const blocked = await post(`/api/chore-schedules/${other.scheduleId}/claim`, { user_id: ben });
  assert.equal(blocked.status, 409, JSON.stringify(blocked.body));

  // The period is over: the nightly job runs in the new week.
  await nightly();

  // (1) The stale card is gone, split and all.
  assert.equal(await scheduleById(card.id), undefined);
  // (2) Ava's Stars stay earned — the history row survives, moved to the
  // parent schedule.
  const avaHistory = (await historyOf(ava, lastSaturday)).filter((h) => h.kind === 'completion');
  assert.equal(avaHistory.length, 1);
  assert.equal(avaHistory[0].clam_value, 3);
  assert.equal(avaHistory[0].chore_schedule_id, parentId);
  // (3) Ben cannot tick the stale card after its due date.
  const late = await post('/api/chores/complete', { chore_schedule_id: card.id, user_id: ben, date: today });
  assert.equal(late.status, 404, JSON.stringify(late.body));
  // (4) The chore rolls to a fresh card for the new week, one unsplit
  // chore in the pool again.
  const fresh = (await api('/api/chore-schedules')).body.filter((s) => s.parent_schedule_id === parentId);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].due_date, thisSaturday);
  assert.equal(fresh[0].user_id, null);
  assert.equal(fresh[0].split_user_ids, null);
  assert.equal(fresh[0].visible, 1);
  // (5) Ben's outstanding-bonus block is gone: he can claim again.
  const claim = await post(`/api/chore-schedules/${other.scheduleId}/claim`, { user_id: ben });
  assert.equal(claim.status, 200, JSON.stringify(claim.body));

  // A second night changes nothing: the fresh card is this week's, and
  // no second card rolls while it is open.
  await nightly();
  const stillFresh = (await api('/api/chore-schedules')).body.filter((s) => s.parent_schedule_id === parentId);
  assert.equal(stillFresh.length, 1);
  assert.equal(stillFresh[0].id, fresh[0].id);
});
