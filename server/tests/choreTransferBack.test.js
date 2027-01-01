// Transferring an assigned chore back to the bonus pool, end to end: a real
// HomeGlow server on a throwaway database. The widget's Transfer dialog used
// to offer only real users, so an assigned chore could never go back to
// bonus from the wall display — while the API itself already accepted it
// (PATCH user_id 0 stores NULL, which is how the bonus pool is read).
// This test pins the API half of that round trip: person -> bonus -> person.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { freePort } = require('./freePort');

const serverDir = path.resolve(__dirname, '..');
const tmpDir = path.resolve(__dirname, '.tmp');
const testDbPath = path.join(tmpDir, `chore-transfer-back-${process.pid}-${Date.now()}.db`);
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

test('an assigned chore transfers back to bonus and stays claimable', async () => {
  const kid = (await post('/api/users', { username: 'Leo', email: 'leo@example.com' })).body.id;
  const chore = (await post('/api/chores', { title: 'Take out trash', clam_value: 2 })).body.id;
  const made = await post('/api/chore-schedules', { chore_id: chore, user_id: kid, crontab: '0 0 * * *' });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const id = made.body.id;
  assert.equal((await scheduleById(id)).user_id, kid);

  // Back to bonus: the API stores NULL for user_id 0, which is exactly how
  // the widget reads the bonus pool (user_id null or 0).
  assert.equal((await patch(`/api/chore-schedules/${id}`, { user_id: 0 })).status, 200);
  assert.equal((await scheduleById(id)).user_id, null);

  // ...and back out again: a bonus chore is still claimable by a person.
  assert.equal((await patch(`/api/chore-schedules/${id}`, { user_id: kid })).status, 200);
  assert.equal((await scheduleById(id)).user_id, kid);
});

test('transferring back to bonus clears a carried transfer bonus', async () => {
  const kid = (await post('/api/users', { username: 'Mia', email: 'mia@example.com' })).body.id;
  const chore = (await post('/api/chores', { title: 'Wipe table', clam_value: 2 })).body.id;
  const made = await post('/api/chore-schedules', { chore_id: chore, user_id: kid, crontab: '0 0 * * *' });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const id = made.body.id;

  // Simulate the "keep reward" transfer: the schedule now carries a pending
  // bonus for whoever completes it.
  assert.equal((await patch(`/api/chore-schedules/${id}`, { user_id: kid, transfer_bonus_clams: 3 })).status, 200);
  assert.equal((await scheduleById(id)).transfer_bonus_clams, 3);

  // The Transfer dialog's pool transfer sends exactly this PATCH; the bonus
  // must not ride back into the pool for the next claimant.
  assert.equal((await patch(`/api/chore-schedules/${id}`, { user_id: 0, visible: 1, transfer_bonus_clams: 0 })).status, 200);
  const back = await scheduleById(id);
  assert.equal(back.user_id, null);
  assert.equal(back.transfer_bonus_clams, 0);
});

test('the bonus pool only takes chores worth at least 1 clam', async () => {
  const kid = (await post('/api/users', { username: 'Ana', email: 'ana@example.com' })).body.id;
  const free = (await post('/api/chores', { title: 'Make bed', clam_value: 0 })).body.id;
  const paid = (await post('/api/chores', { title: 'Mow lawn', clam_value: 2 })).body.id;
  const refused = (res) => {
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.code, 'BONUS_NEEDS_POINTS');
  };

  refused(await post('/api/chore-schedules', { chore_id: free, user_id: null, crontab: '0 0 * * *' }));
  refused(await post('/api/chore-schedules/bulk', { chore_id: free, user_ids: [kid, null], crontab: '0 0 * * *' }));

  const mine = (await post('/api/chore-schedules', { chore_id: free, user_id: kid, crontab: '0 0 * * *' })).body.id;
  refused(await patch(`/api/chore-schedules/${mine}`, { user_id: 0 }));
  refused(await patch(`/api/chore-schedules/${mine}`, { user_id: null }));
  assert.equal((await scheduleById(mine)).user_id, kid);

  // Another chore swapped onto a schedule in the pool is held to it too.
  const pool = (await post('/api/chore-schedules', { chore_id: paid, user_id: null, crontab: '0 0 * * *' })).body.id;
  refused(await patch(`/api/chore-schedules/${pool}`, { chore_id: free }));
  // Moving to the pool while swapping to a chore worth points is fine.
  assert.equal((await patch(`/api/chore-schedules/${mine}`, { chore_id: paid, user_id: null })).status, 200);
});

test('a chore in the pool keeps a value; out of it, it can lose it', async () => {
  const kid = (await post('/api/users', { username: 'Ben', email: 'ben@example.com' })).body.id;
  const chore = (await post('/api/chores', { title: 'Wash car', clam_value: 2 })).body.id;
  const id = (await post('/api/chore-schedules', { chore_id: chore, user_id: null, crontab: '0 0 * * *' })).body.id;

  const res = await patch(`/api/chores/${chore}`, { title: 'Wash car', clam_value: 0 });
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body.code, 'BONUS_IN_POOL');
  assert.equal((await patch(`/api/chores/${chore}`, { title: 'Wash the car', clam_value: 1 })).status, 200);

  assert.equal((await patch(`/api/chore-schedules/${id}`, { user_id: kid })).status, 200);
  assert.equal((await patch(`/api/chores/${chore}`, { title: 'Wash the car', clam_value: 0 })).status, 200);
});

test('a worthless chore already in the pool from before the rule can still be edited', async () => {
  const chore = (await post('/api/chores', { title: 'Old bonus', clam_value: 2 })).body.id;
  const id = (await post('/api/chore-schedules', { chore_id: chore, user_id: null, crontab: '0 0 * * *' })).body.id;
  const db = new Database(testDbPath);
  db.prepare('UPDATE chores SET clam_value = 0 WHERE id = ?').run(chore);
  db.close();

  // The schedule dialog sends chore_id and user_id with every save.
  assert.equal((await patch(`/api/chore-schedules/${id}`, { chore_id: chore, user_id: null, crontab: '0 0 * * 1' })).status, 200);
  assert.equal((await patch(`/api/chore-schedules/${id}`, { visible: 0 })).status, 200);
  assert.equal((await patch(`/api/chores/${chore}`, { title: 'Old bonus chore', clam_value: 0 })).status, 200);
  assert.equal((await patch(`/api/chores/${chore}`, { title: 'Old bonus chore', clam_value: 1 })).status, 200);
});
