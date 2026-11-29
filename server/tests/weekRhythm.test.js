// Every N weeks on set weekdays (issue #401): the rule, and a real server.
// Sundays used below: Nov 29, Dec 6, Dec 13, Dec 20 2026.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { freePort } = require('./freePort');
const weekRhythm = require('../utils/weekRhythm');
const { scheduleFiresOnDate } = require('../utils/cronDay');

const everyOtherSunday = { crontab: '0 0 * * 0', week_interval: 2, week_anchor: '2026-11-29' };

// ---- The rule.

test('weeks run Sunday to Saturday, counted between any two dates', () => {
  assert.equal(weekRhythm.weekStartOf('2026-12-02'), '2026-11-29');
  assert.equal(weekRhythm.weekStartOf('2026-11-29'), '2026-11-29');
  assert.equal(weekRhythm.weeksBetween('2026-11-29', '2026-12-13'), 2);
  assert.equal(weekRhythm.weeksBetween('2026-12-13', '2026-11-30'), -2);
  assert.equal(weekRhythm.weeksBetween('2026-12-27', '2027-01-10'), 2);
});

test('a schedule fires on its weekday in its weeks only, before and after the anchor', () => {
  for (const day of ['2026-11-15', '2026-11-29', '2026-12-13', '2027-01-10']) assert.equal(scheduleFiresOnDate(everyOtherSunday, day), true, day);
  for (const day of ['2026-11-22', '2026-12-06', '2026-12-20']) assert.equal(scheduleFiresOnDate(everyOtherSunday, day), false, day);
  assert.equal(scheduleFiresOnDate(everyOtherSunday, '2026-11-30'), false);
  // No rhythm: every week, as before.
  assert.equal(scheduleFiresOnDate({ crontab: '0 0 * * 0' }, '2026-12-06'), true);
});

test('a rhythm needs days of the week, on a day-of or until-completed schedule', () => {
  const today = '2026-12-02';
  const ok = (fields) => weekRhythm.normalizeWeekRhythm({ crontab: '0 0 * * 0', duration: 'day-of', today, ...fields });
  assert.deepEqual(ok({ interval: undefined }).value, { week_interval: null, week_anchor: null });
  assert.deepEqual(ok({ interval: 1 }).value, { week_interval: null, week_anchor: null });
  // No anchor: this week. An anchor mid-week: its Sunday.
  assert.deepEqual(ok({ interval: 2 }).value, { week_interval: 2, week_anchor: '2026-11-29' });
  assert.deepEqual(ok({ interval: '3', anchor: '2026-12-09' }).value, { week_interval: 3, week_anchor: '2026-12-06' });
  assert.deepEqual(ok({ interval: 2, duration: 'until-completed' }).value, { week_interval: 2, week_anchor: '2026-11-29' });
  assert.match(ok({ interval: 5 }).error, /one of 2, 3, 4/);
  assert.match(ok({ interval: 2, anchor: '2026-02-30' }).error, /real date/);
  assert.match(ok({ interval: 2, crontab: '0 0 15 * *' }).error, /days of the week/);
  assert.match(ok({ interval: 2, crontab: null }).error, /days of the week/);
  assert.match(ok({ interval: 2, duration: 'once-completed' }).error, /days of the week/);
  assert.match(ok({ interval: 2, duration: 'any-day' }).error, /days of the week/);
});

// ---- A real server.

const serverDir = path.resolve(__dirname, '..');
const tmpDir = path.resolve(__dirname, '.tmp');
const testDbPath = path.join(tmpDir, `week-rhythm-${process.pid}-${Date.now()}.db`);
const keepTestArtifacts = process.env.HOMEGLOW_TEST_KEEP_ARTIFACTS === '1';
let baseUrl;
let serverProcess;
let serverLogs = '';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(pathname, method = 'GET', body) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: response.status, body: parsed };
}
const ok = (res, what) => { assert.ok(res.status < 300, `${what}: ${res.status} ${JSON.stringify(res.body)}`); return res.body; };
const schedule = async (id) => (await api('/api/chore-schedules')).body.find((s) => s.id === id);
// The server's today (TZ is UTC here), and the Sunday of its week.
const today = () => new Date().toISOString().slice(0, 10);
const thisSunday = () => weekRhythm.weekStartOf(today());
const shift = (dateStr, days) => {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

let ava;
let chore;

test.before(async () => {
  fs.mkdirSync(tmpDir, { recursive: true });
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  serverProcess = spawn(process.execPath, ['index.js'], {
    cwd: serverDir,
    env: {
      ...process.env, PORT: String(port), DB_PATH: testDbPath, TZ: 'UTC', DEMO_MODE: 'false',
      ENCRYPTION_KEY: Buffer.alloc(32, 4).toString('base64'),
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
  ava = ok(await api('/api/users', 'POST', { username: 'Ava', email: 'ava@example.com' }), 'user').id;
  chore = ok(await api('/api/chores', 'POST', { title: 'Put out the cleaners\' check', clam_value: 0 }), 'chore').id;
});

test.after(async () => {
  if (serverProcess && serverProcess.exitCode === null) {
    await new Promise((resolve) => { serverProcess.once('close', resolve); serverProcess.kill(); setTimeout(resolve, 5000); });
  }
  if (process.exitCode && serverLogs) console.error(serverLogs.slice(-4000));
  if (!keepTestArtifacts) {
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${testDbPath}${suffix}`, { force: true });
  }
});

test('a schedule is stored with its rhythm; without an anchor, from this week', async () => {
  const id = ok(await api('/api/chore-schedules', 'POST', { chore_id: chore, user_id: ava, crontab: '0 0 * * 0', duration: 'day-of', week_interval: 2 }), 'create').id;
  const row = await schedule(id);
  assert.equal(row.week_interval, 2);
  assert.equal(row.week_anchor, thisSunday());
  // An ordinary schedule has none.
  const plain = ok(await api('/api/chore-schedules', 'POST', { chore_id: chore, user_id: ava, crontab: '0 0 * * 1', duration: 'day-of' }), 'create').id;
  assert.equal((await schedule(plain)).week_interval, null);
});

test('a rhythm is refused where it means nothing', async () => {
  const send = (fields) => api('/api/chore-schedules', 'POST', { chore_id: chore, user_id: ava, week_interval: 2, ...fields });
  assert.equal((await send({ crontab: '0 0 15 * *', duration: 'day-of' })).status, 400);
  assert.equal((await send({ crontab: '0 0 * * 0', duration: 'once-completed', interval: '2w' })).status, 400);
  assert.equal((await send({ crontab: '0 0 * * 0', duration: 'day-of', week_interval: 6 })).status, 400);
  assert.equal((await send({ crontab: null, duration: 'day-of' })).status, 400);
});

test('changing the days keeps the rhythm; moving to monthly drops it; it can be set and changed', async () => {
  const id = ok(await api('/api/chore-schedules', 'POST', { chore_id: chore, user_id: ava, crontab: '0 0 * * 0', duration: 'day-of', week_interval: 2, week_anchor: '2026-11-29' }), 'create').id;
  // An editor that knows nothing of the rhythm changes the days: kept.
  ok(await api(`/api/chore-schedules/${id}`, 'PATCH', { crontab: '0 0 * * 6' }), 'change days');
  assert.deepEqual([(await schedule(id)).week_interval, (await schedule(id)).week_anchor], [2, '2026-11-29']);
  // Every 3 weeks from a mid-week date: stored from that week's Sunday.
  ok(await api(`/api/chore-schedules/${id}`, 'PATCH', { week_interval: 3, week_anchor: '2026-12-09' }), 'change rhythm');
  assert.deepEqual([(await schedule(id)).week_interval, (await schedule(id)).week_anchor], [3, '2026-12-06']);
  // A rhythm that doesn't fit what the schedule will be is refused.
  assert.equal((await api(`/api/chore-schedules/${id}`, 'PATCH', { crontab: '0 0 15 * *', week_interval: 2 })).status, 400);
  // Moved to monthly without a word about it: the rhythm goes.
  ok(await api(`/api/chore-schedules/${id}`, 'PATCH', { crontab: '0 0 15 * *' }), 'to monthly');
  assert.deepEqual([(await schedule(id)).week_interval, (await schedule(id)).week_anchor], [null, null]);
  // Every week again, explicitly.
  ok(await api(`/api/chore-schedules/${id}`, 'PATCH', { crontab: '0 0 * * 0', week_interval: 2 }), 'back to fortnightly');
  ok(await api(`/api/chore-schedules/${id}`, 'PATCH', { week_interval: null }), 'every week');
  assert.deepEqual([(await schedule(id)).week_interval, (await schedule(id)).week_anchor], [null, null]);
});

test('"stays until done" makes its card only in the rhythm\'s weeks', async () => {
  const card = async (parentId) => (await api('/api/chore-schedules')).body.find((s) => s.parent_schedule_id === parentId);
  const sticky = (chorId, anchor) => api('/api/chore-schedules', 'POST', {
    chore_id: chorId, user_id: ava, crontab: '0 0 * * *', duration: 'until-completed', week_interval: 2, week_anchor: anchor,
  });
  const onChore = ok(await api('/api/chores', 'POST', { title: 'On week', clam_value: 0 }), 'chore').id;
  const offChore = ok(await api('/api/chores', 'POST', { title: 'Off week', clam_value: 0 }), 'chore').id;
  const on = ok(await sticky(onChore, thisSunday()), 'sticky on').id;
  const off = ok(await sticky(offChore, shift(thisSunday(), -7)), 'sticky off').id;
  assert.ok(await card(on), 'a card for this week');
  assert.equal(await card(off), undefined, 'no card in an off week');
});

test('a chore in an off week holds back no daily bonus; in its week it does', async () => {
  ok(await api('/api/settings', 'POST', { key: 'daily_completion_clam_reward', value: '2' }), 'reward');
  const bonusToday = async (userId) => (await api(`/api/chore-history?user_id=${userId}&date=${today()}`)).body
    .filter((row) => row.kind === 'daily_bonus').length;
  const everyDay = '0 0 * * *';
  const setUp = async (name, anchor) => {
    const user = ok(await api('/api/users', 'POST', { username: name, email: `${name}@example.com` }), 'user').id;
    const daily = ok(await api('/api/chores', 'POST', { title: `${name} daily`, clam_value: 0 }), 'chore').id;
    const fortnight = ok(await api('/api/chores', 'POST', { title: `${name} fortnightly`, clam_value: 0 }), 'chore').id;
    const dailyId = ok(await api('/api/chore-schedules', 'POST', { chore_id: daily, user_id: user, crontab: everyDay, duration: 'day-of' }), 'daily').id;
    ok(await api('/api/chore-schedules', 'POST', { chore_id: fortnight, user_id: user, crontab: everyDay, duration: 'day-of', week_interval: 2, week_anchor: anchor }), 'fortnightly');
    ok(await api('/api/chores/complete', 'POST', { chore_schedule_id: dailyId, user_id: user, date: today() }), 'complete daily');
    return user;
  };
  // Its week is next week: today's only due chore is done, so the bonus is paid.
  const offWeek = await setUp('noah', shift(thisSunday(), 7));
  assert.equal(await bonusToday(offWeek), 1, 'paid: the fortnightly chore is not due this week');
  // Its week is this week: still due, so no bonus yet.
  const onWeek = await setUp('mia', thisSunday());
  assert.equal(await bonusToday(onWeek), 0, 'held back: the fortnightly chore is due today');
});
