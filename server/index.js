// File: server/index.js
const appTimezone = require('./utils/appTimezone');

// The host's own zone, read before anything (dotenv included) can set TZ:
// once TZ is set, Node reports that instead and never goes back.
const HOST_TIMEZONE = appTimezone.detectHostTimezone();

require('dotenv').config();

// TZ as the environment gave it, kept for the Admin Panel to show and to fall
// back to. The zone actually in force can change at runtime (issue #193):
// startup applies one saved from the UI, and PUT /api/timezone switches it.
const ENV_TIMEZONE = process.env.TZ;
let APP_TIMEZONE_STATE = appTimezone.resolveAppTimezone({ env: ENV_TIMEZONE, host: HOST_TIMEZONE });
let APP_TIMEZONE = APP_TIMEZONE_STATE.timezone;

// Demo mode: a single opt-in flag for running a public, throwaway demo
// instance. It uses an in-memory database (wiped on container stop), disables
// the admin PIN, seeds sample data (re-seeded every DEMO_RESET_HOURS), and
// blocks routes that a public visitor could abuse (uploads, outbound fetch
// proxies, OAuth credential storage). Never enabled unless DEMO_MODE=true.
const DEMO_MODE = process.env.DEMO_MODE === 'true';
const DEMO_RESET_HOURS = 6;

// Guard for routes disabled in demo mode. Sends a 403 and returns true when
// the request should stop (send-reply-then-return convention).
const demoBlocked = (reply) => {
  if (!DEMO_MODE) return false;
  reply.status(403).send({ error: 'This feature is disabled in demo mode.' });
  return true;
};
process.env.TZ = APP_TIMEZONE;

const { resolveLogLevel, isSqlTraceEnabled } = require('./utils/logLevel');
const { resolveLogFormat, transportFor } = require('./utils/logFormat');
const { installConsoleShim } = require('./utils/consoleShim');

// Both resolved before the logger exists, so a rejected value can be reported
// through the logger once it is up rather than vanishing.
const LOG_LEVEL_RESULT = resolveLogLevel(process.env.LOG_LEVEL);
const LOG_LEVEL = LOG_LEVEL_RESULT.level;
const LOG_FORMAT_RESULT = resolveLogFormat(process.env.LOG_FORMAT);
const LOG_FORMAT = LOG_FORMAT_RESULT.format;

const fastify = require('fastify')({
  logger: {
    level: LOG_LEVEL,
    transport: transportFor(LOG_FORMAT),
    // Fastify's request lines without the query string, which can carry a
    // credential: an OAuth callback's ?code=, or a proxy target's token.
    serializers: {
      req: (req) => ({
        method: req.method,
        url: String(req.url || '').split('?')[0],
        host: req.host,
        remoteAddress: req.ip,
        remotePort: req.socket ? req.socket.remotePort : undefined,
      }),
    },
  },
});

// From here on, every console.* call in this process -- this file, the
// services, and dependencies -- goes through fastify.log at the level matching
// the method that was called, and therefore obeys LOG_LEVEL. See the note in
// utils/consoleShim.js for what that means when reading console.error below.
installConsoleShim(fastify.log);

// Deliberately at warn: it survives the default level. An operator who
// mistyped one of these is precisely the person who will not see an info line.
if (LOG_LEVEL_RESULT.source === 'invalid') {
  fastify.log.warn(
    `LOG_LEVEL="${LOG_LEVEL_RESULT.rejected}" is not a log level; using "${LOG_LEVEL}". ` +
    'Valid: trace, debug, info, warn, error, fatal, silent.'
  );
}
if (LOG_FORMAT_RESULT.source === 'invalid') {
  fastify.log.warn(
    `LOG_FORMAT="${LOG_FORMAT_RESULT.rejected}" is not a log format; using "${LOG_FORMAT}". ` +
    'Valid: pretty, json.'
  );
}
const Database = require('better-sqlite3');
const ical = require('ical-generator');
const node_ical = require('node-ical');
const path = require('path');
const fs = require('fs').promises;
const fsSync = require('fs');
const serverPackageJson = require('./package.json');
const multipart = require('@fastify/multipart');
const crypto = require('crypto');

// NEW: Import axios for HTTP requests and ical.js for parsing
const axios = require('axios');
const ICAL = require('ical.js');
const { CronExpressionParser } = require('cron-parser');
const { scheduleFiresOnDate } = require('./utils/cronDay');
const weekRhythm = require('./utils/weekRhythm');
const points = require('./utils/points');
const anyDayChores = require('./services/anyDayChores');
const choreExpiry = require('./utils/choreExpiry');
const choreClaimers = require('./utils/choreClaimers');
const cron = require('node-cron');
// For widget upload and registry
const widgetRegistryPath = path.join(__dirname, 'widgets_registry.json');

// Chore notification sounds: bundled defaults (in the image) seeded into the
// persisted uploads volume, plus user uploads. Served via the /Uploads/ static root.
const DEFAULT_SOUNDS_DIR = path.join(__dirname, 'assets', 'sounds');
const SOUNDS_UPLOAD_DIR = path.join(__dirname, 'uploads', 'sounds');
const ALLOWED_SOUND_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.aac']);

function getDefaultSoundFilenames() {
  try {
    return new Set(fsSync.readdirSync(DEFAULT_SOUNDS_DIR));
  } catch {
    return new Set();
  }
}

async function seedDefaultSounds() {
  await fs.mkdir(SOUNDS_UPLOAD_DIR, { recursive: true });
  let defaults = [];
  try {
    defaults = await fs.readdir(DEFAULT_SOUNDS_DIR);
  } catch {
    return; // No bundled defaults present; nothing to seed.
  }

  for (const filename of defaults) {
    const target = path.join(SOUNDS_UPLOAD_DIR, filename);
    try {
      await fs.access(target);
    } catch {
      await fs.copyFile(path.join(DEFAULT_SOUNDS_DIR, filename), target);
      console.log(`Seeded default sound: ${filename}`);
    }
  }
}

// Default profile avatars (issue #132): bundled flat SVG art seeded into the
// persisted uploads volume under users/defaults/, so a selected default is
// served by the exact same /Uploads/users/<profile_picture> path the client
// already uses for uploaded pictures.
const DEFAULT_AVATARS_DIR = path.join(__dirname, 'assets', 'avatars');
const AVATARS_UPLOAD_DIR = path.join(__dirname, 'uploads', 'users', 'defaults');

async function seedDefaultAvatars() {
  await fs.mkdir(AVATARS_UPLOAD_DIR, { recursive: true });
  let defaults = [];
  try {
    defaults = await fs.readdir(DEFAULT_AVATARS_DIR);
  } catch {
    return; // No bundled defaults present; nothing to seed.
  }

  for (const filename of defaults) {
    const target = path.join(AVATARS_UPLOAD_DIR, filename);
    try {
      await fs.access(target);
    } catch {
      await fs.copyFile(path.join(DEFAULT_AVATARS_DIR, filename), target);
    }
  }
}

// Calendar sync service
const CalendarSyncService = require('./services/calendarSync');
const googleConnection = require('./services/googleConnection');
const googleCalendar = require('./services/googleCalendar');
const appleCalDAV = require('./services/appleCalDAV');
const googlePhotos = require('./services/googlePhotos');
const appearanceAssets = require('./services/appearanceAssets');
const { sniffImage, IMAGE_MIMES } = require('./utils/imageType');
const { inlineCssImports } = require('./utils/inlineCssImports');
const themeStore = require('./services/themeStore');
const googlePhotosPicker = require('./services/googlePhotosPicker');
const photoExif = require('./services/photoExif');
const { placeName } = require('./services/placeLookup');
const homeAssistant = require('./services/homeAssistant');
const weatherService = require('./services/weather');
const { computeSunTimes } = require('./services/weather/sun');
const {
  isEncryptionConfigured,
  getEncryptionStatus,
  encrypt,
  decrypt,
  isLegacyCiphertext,
  decryptLegacy,
} = require('./utils/encryption');
const { httpsAgentFor, isCertificateVerificationSkipped } = require('./utils/outboundTls');
const { createUpdateChecker } = require('./services/updateCheck');
const immichPhotos = require('./services/immichPhotos');
const { immichPhotoDetails, takenOnFromInstant } = require('./utils/photoDetails');
const { PLUGIN_AUTHOR_MAX_LENGTH, resolvePluginAuthor } = require('./utils/pluginAuthor');
const { listPluginsFromTree } = require('./utils/pluginStoreListing');
const { PLUGIN_FRAME_TOUCH_SCRIPT } = require('./utils/pluginFrameTouch');
const { pluginFrameShimScript } = require('./utils/pluginFrameShims');
const pluginRequestPolicy = require('./utils/pluginRequestPolicy');
const { isCrossSiteWrite } = require('./utils/crossSiteWrites');
const adminPin = require('./utils/adminPin');
const pluginPermissions = require('./utils/pluginPermissions');
const { resolveDbPath } = require('./utils/dbPath');
const { sqliteUtcToIso, sqliteUtcToMs } = require('./utils/sqliteTime');
const { trimmed } = require('./utils/trimmed');
const {
  DEVICE_NAME_RULE_MESSAGE,
  isValidDeviceName,
  normalizeDeviceName,
} = require('./utils/deviceName');

// Certificate policy for every outbound axios request, decided per URL from the
// target's address class (issue #139). Registered on the default axios instance,
// which is shared by every module that requires axios — the calendar sync
// service and the Apple CalDAV client included — so no call site has to remember
// this, and a new one cannot forget it.
//
// Public hosts are always verified. Private ones (RFC1918, loopback, .local and
// friends) accept a self-signed certificate, because that is the normal case for
// a NAS or a photo server on the household's own network and there is no public
// CA that would ever issue for 192.168.1.50.
axios.interceptors.request.use((config) => {
  try {
    const resolved = config.baseURL && !/^https?:\/\//i.test(config.url || '')
      ? new URL(config.url || '', config.baseURL)
      : new URL(config.url);
    const agent = httpsAgentFor(resolved);
    if (agent) config.httpsAgent = agent;
  } catch (_) {
    // Not a URL we can classify; axios will fail on it anyway, and leaving the
    // config untouched means Node's default (verify) applies.
  }
  return config;
});
let calendarSyncService = null;

const pluginEvents = require('./services/pluginEvents');
const { DOMAINS: HOUSEHOLD_DOMAINS, createHouseholdChanges, domainsForRequest } = require('./utils/householdChanges');
// A revision counter for each kind of household data, so every display can
// tell what changed and reload it (issue #325, utils/householdChanges.js).
// Each burst of changes also goes out on the event stream, the fast path
// where it reaches the browser.
const householdChanges = createHouseholdChanges({
  onBump: (domains, revisions) => pluginEvents.emit('household.changed', { domains, revisions }),
  // A plugin's storage write goes out under its own event (issue #347): the
  // frame learns only that its own plugin's storage changed, never a key.
  onPluginStorage: (pluginId, revision) => pluginEvents.emit('plugin.storage.changed', { pluginId, revision }),
});
const haPanelRules = require('./services/haPanels');
const { HaLive } = require('./services/haLive');
const { registerHaPanelRoutes, lazyDb } = require('./routes/haPanels');
const { registerDisplayModesHaRoutes } = require('./routes/displayModesHa');
const displayModesHa = require('./services/displayModesHa');
const { registerWidgetStacksHaRoutes } = require('./routes/widgetStacksHa');
const widgetStacksHa = require('./services/widgetStacksHa');
const { registerRoutineRoutes } = require('./routes/routines');
const { registerNotificationRoutes } = require('./routes/notifications');
const { registerNtfyRoutes } = require('./routes/ntfy');
const { registerHaNotifyRoutes } = require('./routes/haNotify');
const { registerLocalBackupRoutes } = require('./routes/localBackup');
const notifications = require('./services/notifications');
const ntfyService = require('./services/ntfy');
const haNotifyService = require('./services/haNotify');
const webPush = require('web-push');
const initializeDatabase = require('./migrations/initializeDatabase');
const migrateChoresDatabase = require('./migrations/migrateChoresDatabase');
const migrateClamsToHistory = require('./migrations/migrateClamsToHistory');
const migrateChoreHistoryTitle = require('./migrations/migrateChoreHistoryTitle');
const migrateToDurationField = require('./migrations/migrateToDurationField');

const SYSTEM_SCHEMA_ID_KEY = 'SYSTEM_SCHEMA_ID';

const schemaMigrations = require('./migrations/registry');

// 'any-day': once in a period, any day of it (services/anyDayChores.js).
const ALLOWED_SCHEDULE_DURATIONS = new Set(['day-of', 'until-completed', 'once-completed', 'any-day']);
const SCHEDULE_INTERVAL_REGEX = /^([1-9]\d*)([dwmy])$/;

// Fisher-Yates in-place shuffle. Mutates and returns the array.
const shuffleInPlace = (array) => {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
};

// GitHub API configuration
const GITHUB_REPO_OWNER = 'jherforth';
const GITHUB_REPO_NAME = 'HomeGlowPlugins';
const GITHUB_API_BASE = 'https://api.github.com';
// Where the plugin listing's download addresses point, and the only place a
// GitHub install fetches from.
const PLUGIN_REPOSITORY_RAW_ORIGIN = 'https://raw.githubusercontent.com';
const PLUGIN_REPOSITORY_RAW_PATH = `/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/`;

// A download address in the plugin repository, as the address that will be
// fetched, or null. Checked after parsing: fetching normalizes the URL, so
// ".../HomeGlowPlugins/%2e%2e/%2e%2e/someone/else/..." would otherwise pass
// a check on the raw string and load another repository's file. Encoded dots,
// slashes and backslashes are refused outright, so nothing on GitHub's side
// can decode them into a different path either.
function pluginRepositoryFileUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.origin !== PLUGIN_REPOSITORY_RAW_ORIGIN || url.username || url.password) return null;
  if (!url.pathname.startsWith(PLUGIN_REPOSITORY_RAW_PATH) || /%2e|%2f|%5c|\\/i.test(url.pathname)) return null;
  return url.href;
}

const DEFAULT_HOMEGLOW_REPOSITORY = 'jherforth/HomeGlow';
const BACKEND_VERSION = (process.env.BACKEND_VERSION || process.env.APP_VERSION || serverPackageJson.version || 'dev').trim();
const BACKEND_GIT_COMMIT = (process.env.BACKEND_GIT_COMMIT || process.env.GIT_COMMIT || process.env.GITHUB_SHA || '').trim() || null;
const BACKEND_GITHUB_REPOSITORY = (process.env.BACKEND_GITHUB_REPOSITORY || process.env.GITHUB_REPOSITORY || DEFAULT_HOMEGLOW_REPOSITORY).trim();

function isValidRepositorySlug(repository) {
  return typeof repository === 'string' && /^[^/\s]+\/[^/\s]+$/.test(repository);
}

function buildGitHubCommitUrl(repository, commitSha) {
  if (!commitSha || !isValidRepositorySlug(repository)) {
    return null;
  }
  return `https://github.com/${repository}/commit/${commitSha}`;
}

function getTodayLocalDateString() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizeScheduleDuration(duration) {
  if (duration === undefined || duration === null || duration === '') {
    return 'day-of';
  }
  return String(duration);
}

function normalizeScheduleInterval(intervalValue) {
  if (intervalValue === undefined || intervalValue === null) {
    return null;
  }
  const normalized = String(intervalValue).trim().toLowerCase();
  return normalized || null;
}

function isValidScheduleInterval(intervalValue) {
  return typeof intervalValue === 'string' && SCHEDULE_INTERVAL_REGEX.test(intervalValue);
}

const DUE_TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

// Returns { valid, value } where value is a normalized 'HH:MM' string or null.
function normalizeDueTime(dueTime) {
  if (dueTime === undefined || dueTime === null || dueTime === '') {
    return { valid: true, value: null };
  }
  const normalized = String(dueTime).trim();
  if (!DUE_TIME_REGEX.test(normalized)) {
    return { valid: false, value: null };
  }
  return { valid: true, value: normalized };
}

// Returns { valid, value } where value is a positive integer of minutes or null.
function normalizeReminderInterval(minutes) {
  if (minutes === undefined || minutes === null || minutes === '' || Number(minutes) === 0) {
    return { valid: true, value: null };
  }
  const parsed = Number.parseInt(minutes, 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return { valid: false, value: null };
  }
  return { valid: true, value: parsed > 0 ? parsed : null };
}

function parseDateOnlyToLocalDate(dateString) {
  if (typeof dateString !== 'string') {
    return null;
  }

  const parts = dateString.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    return null;
  }

  const [year, month, day] = parts;
  if (!year || !month || !day) {
    return null;
  }

  return new Date(year, month - 1, day, 0, 0, 0, 0);
}

const DUE_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function formatDateOnlyLocal(dateObj) {
  return `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}-${String(dateObj.getDate()).padStart(2, '0')}`;
}

function extractDateOnlyString(value) {
  if (typeof value === 'string') {
    const normalized = value.trim();
    if (DUE_DATE_REGEX.test(normalized)) {
      return normalized;
    }
    const match = normalized.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) {
      return match[1];
    }
    return null;
  }

  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return formatDateOnlyLocal(value);
  }

  return null;
}

function calculateDateOffsetDays(startDateValue, endDateValue) {
  const startDateOnly = extractDateOnlyString(startDateValue);
  const endDateOnly = extractDateOnlyString(endDateValue);
  if (!startDateOnly || !endDateOnly) {
    return null;
  }

  const startDate = parseDateOnlyToLocalDate(startDateOnly);
  const endDate = parseDateOnlyToLocalDate(endDateOnly);
  if (!startDate || !endDate) {
    return null;
  }

  return Math.round((endDate.getTime() - startDate.getTime()) / (24 * 60 * 60 * 1000));
}

function addDaysToDateOnly(baseDateValue, dayOffset) {
  if (!Number.isInteger(dayOffset)) {
    return null;
  }

  const baseDateOnly = extractDateOnlyString(baseDateValue);
  if (!baseDateOnly) {
    return null;
  }

  const baseDate = parseDateOnlyToLocalDate(baseDateOnly);
  if (!baseDate) {
    return null;
  }

  const resultDate = new Date(baseDate);
  resultDate.setDate(resultDate.getDate() + dayOffset);
  return formatDateOnlyLocal(resultDate);
}

// Returns { valid, value } where value is a normalized 'YYYY-MM-DD' string or null.
// Rejects malformed strings and impossible calendar dates (e.g. 2026-02-30).
function normalizeDueDate(dueDate) {
  if (dueDate === undefined || dueDate === null || dueDate === '') {
    return { valid: true, value: null };
  }
  const normalized = String(dueDate).trim();
  if (!DUE_DATE_REGEX.test(normalized)) {
    return { valid: false, value: null };
  }
  const parsed = parseDateOnlyToLocalDate(normalized);
  if (!parsed || Number.isNaN(parsed.getTime())) {
    return { valid: false, value: null };
  }
  // Guard against roll-over (e.g. '2026-02-30' -> Mar 2): re-serialize and compare.
  const roundTrip = `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
  if (roundTrip !== normalized) {
    return { valid: false, value: null };
  }
  return { valid: true, value: normalized };
}

// Snoozed-until is stored as an ISO UTC datetime so server and client compare
// it against "now" without timezone drift. Empty/null clears the snooze.
function normalizeSnoozedUntil(snoozedUntil) {
  if (snoozedUntil === undefined || snoozedUntil === null || snoozedUntil === '') {
    return { valid: true, value: null };
  }
  const parsed = new Date(snoozedUntil);
  if (Number.isNaN(parsed.getTime())) {
    return { valid: false, value: null };
  }
  return { valid: true, value: parsed.toISOString() };
}

// Validates the shared schedule due_time / due_date / reminder / expiry
// fields. On the first failure it sends a 400 and returns null; otherwise it
// returns the normalized results. Used by the create + bulk-create schedule
// handlers. The PATCH handler keeps its own guards because it only validates
// provided fields.
const validateScheduleDateFields = ({ due_time, due_date, reminder_interval_minutes, expire_minutes }, reply) => {
  const dueTimeResult = normalizeDueTime(due_time);
  if (!dueTimeResult.valid) {
    reply.status(400).send({ error: 'due_time must be in HH:MM 24-hour format' });
    return null;
  }
  const dueDateResult = normalizeDueDate(due_date);
  if (!dueDateResult.valid) {
    reply.status(400).send({ error: 'due_date must be a valid YYYY-MM-DD date' });
    return null;
  }
  const reminderResult = normalizeReminderInterval(reminder_interval_minutes);
  if (!reminderResult.valid) {
    reply.status(400).send({ error: 'reminder_interval_minutes must be a non-negative integer' });
    return null;
  }
  const expireResult = validateExpireMinutes(expire_minutes, dueTimeResult.value, reply);
  if (!expireResult) return null;
  return { dueTimeResult, dueDateResult, reminderResult, expireResult };
};

// A chore can expire only after a due time (issue #279): it can't be too late
// for something that was never due at a time.
const validateExpireMinutes = (expireMinutes, dueTime, reply) => {
  const result = choreExpiry.normalizeExpireMinutes(expireMinutes);
  if (!result.valid) {
    reply.status(400).send({ error: `expire_minutes must be one of: ${choreExpiry.EXPIRE_OPTIONS.join(', ')}` });
    return null;
  }
  if (result.value !== null && !dueTime) {
    reply.status(400).send({ error: 'Set a due time first: a chore expires after its due time.' });
    return null;
  }
  return result;
};

function addMonthsCalendarAware(baseDate, monthCount) {
  const result = new Date(baseDate);
  const originalDay = result.getDate();
  result.setDate(1);
  result.setMonth(result.getMonth() + monthCount);
  const lastDayOfTargetMonth = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
  result.setDate(Math.min(originalDay, lastDayOfTargetMonth));
  return result;
}

function addYearsCalendarAware(baseDate, yearCount) {
  return addMonthsCalendarAware(baseDate, yearCount * 12);
}

function addIntervalToDate(baseDate, intervalValue) {
  const normalizedInterval = normalizeScheduleInterval(intervalValue);
  if (!normalizedInterval || !isValidScheduleInterval(normalizedInterval)) {
    return null;
  }

  const [, countRaw, unit] = normalizedInterval.match(SCHEDULE_INTERVAL_REGEX);
  const count = parseInt(countRaw, 10);
  if (count <= 0) {
    return null;
  }

  switch (unit) {
    case 'd': {
      const result = new Date(baseDate);
      result.setDate(result.getDate() + count);
      return result;
    }
    case 'w': {
      const result = new Date(baseDate);
      result.setDate(result.getDate() + (count * 7));
      return result;
    }
    case 'm':
      return addMonthsCalendarAware(baseDate, count);
    case 'y':
      return addYearsCalendarAware(baseDate, count);
    default:
      return null;
  }
}

function buildDateCrontab(dateObj) {
  if (!(dateObj instanceof Date) || Number.isNaN(dateObj.getTime())) {
    return null;
  }
  const dayOfMonth = dateObj.getDate();
  const month = dateObj.getMonth() + 1;
  return `0 0 ${dayOfMonth} ${month} *`;
}

// Credential encryption for calendar and photo sources.
//
// These used to have their own AES-256-CBC scheme keyed on
// `ENCRYPTION_KEY || <a string hardcoded in this repository>`, which meant that
// on any install that did not set the variable — including every install using
// the stock docker-compose, which never forwarded it — Apple app passwords,
// Immich API keys and photo refresh tokens were encrypted with a published key.
//
// They now use the same auto-keyed AES-256-GCM store as the Google and Home
// Assistant credentials (utils/encryption.js), which generates and persists its
// own key and needs no configuration. Values written before that change are
// still read through the legacy path; migration 25 re-encrypts them in place.
function encryptPassword(password) {
  if (!password) return null;
  return encrypt(password);
}

function decryptPassword(encryptedPassword) {
  if (!encryptedPassword) return null;
  try {
    return isLegacyCiphertext(encryptedPassword)
      ? decryptLegacy(encryptedPassword)
      : decrypt(encryptedPassword);
  } catch (error) {
    console.error('Error decrypting password:', error);
    return null;
  }
}

// CORS (mrramam/HomeGlow#50, #62). The dashboard is served from the API's own
// origin in production and needs none. Who else may read a response:
//   - a plugin (its sandboxed frame sends Origin: null), only for what
//     utils/pluginRequestPolicy.js lets it reach;
//   - the CORS_ORIGINS list, and in development the Vite dev server.
// Any other site gets no CORS headers, so it can't read the API.
const isAllowedApiOrigin = pluginRequestPolicy.createOriginAllowList();
// The secret plugin tokens are signed with, made on first use. Read through
// a function: the database opens after the routes are registered.
let pluginTokenSecret = null;
function getPluginTokenSecret() {
  if (pluginTokenSecret) return pluginTokenSecret;
  const key = pluginRequestPolicy.TOKEN_SECRET_SETTING;
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(key, crypto.randomBytes(32).toString('base64url'));
  pluginTokenSecret = db.prepare('SELECT value FROM settings WHERE key = ?').get(key).value;
  return pluginTokenSecret;
}
const CORS_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
// If-None-Match: a display's change checks (GET /api/changes) from the Vite
// dev server or a CORS_ORIGINS frontend, which are cross-origin.
const CORS_HEADERS = ['Content-Type', 'Authorization', 'If-None-Match'];
fastify.register(require('@fastify/cors'), {
  delegator: (request, callback) => {
    const origin = request.headers.origin;
    if (origin === 'null') {
      const decision = pluginRequestPolicy.decide(request, getPluginTokenSecret);
      return callback(null, decision.allow
        ? { origin: true, credentials: true, methods: CORS_METHODS, allowedHeaders: [...CORS_HEADERS, 'X-HomeGlow-Plugin-Token'] }
        : { origin: false });
    }
    if (isAllowedApiOrigin(origin)) return callback(null, { origin: true, methods: CORS_METHODS, allowedHeaders: CORS_HEADERS });
    return callback(null, { origin: false });
  },
});

// A plugin's request (Origin: null) goes no further than the policy allows,
// and the route it reaches knows which plugin is asking.
fastify.decorateRequest('pluginCaller', null);
fastify.addHook('onRequest', async (request, reply) => {
  if (request.headers.origin !== 'null' || request.method === 'OPTIONS') return undefined;
  const decision = pluginRequestPolicy.decide(request, getPluginTokenSecret);
  if (!decision.applies) return undefined;
  if (!decision.allow) {
    // A GET or HEAD the policy refuses still goes through, unreadable: the
    // CORS plugin adds no headers for it, so the frame can't see the answer,
    // and no GET route changes anything. Refusing it outright broke a plugin
    // page's own script, style and image loads (/plugin-sdk/v1.js) in
    // browsers that send Origin: null with them. A fetch the policy refuses
    // (Sec-Fetch-Mode: cors) gets the readable 403, so its author sees why.
    const read = request.method === 'GET' || request.method === 'HEAD';
    if (read && request.headers['sec-fetch-mode'] !== 'cors') return undefined;
    // Readable by the plugin, so its author sees why.
    reply.header('Access-Control-Allow-Origin', 'null');
    return reply.status(403).send({ error: decision.reason });
  }
  request.pluginCaller = decision.subject;
  return undefined;
});

// A form or multipart POST from another website reaches the API without
// asking, CORS or not (utils/crossSiteWrites.js).
fastify.addHook('onRequest', async (request, reply) => {
  if (!isCrossSiteWrite(request, isAllowedApiOrigin)) return undefined;
  return reply.status(403).send({ error: 'HomeGlow accepts changes only from its own pages.' });
});

// Every successful write to household data moves its counters, here rather
// than in each route, so a new route can't forget to.
fastify.addHook('onResponse', async (request, reply) => {
  const domains = domainsForRequest(request.method, request.routeOptions?.url, reply.statusCode);
  if (domains.length) householdChanges.bump(domains);
  // Plugin storage counters move in-route only (issue #347): the three
  // storage handlers bump so the response can carry the revision the event
  // will carry. There is no hook backstop here — the old one could never
  // fire, since it only matched those same three routes.
});

fastify.register(multipart, {
  limits: {
    fileSize: 25 * 1024 * 1024, // 25MB per file
    files: 50,
  },
});

// Request logging is Fastify's own, not a hook of ours. Its logger already
// emits an "incoming request" and a "request completed" line per request, with
// the request id, status and duration attached -- and, unlike a console.log in
// a preHandler, it obeys LOG_LEVEL. The hook that used to live here printed a
// second, poorer copy that no level could switch off, which on a wall display
// polling continuously is a steady leak into the journal for no added
// information. Set LOG_LEVEL=info to see requests.

// Serve static files for uploads.
//
// maxAge alone emits `Cache-Control: public, max-age=86400`, so there is no
// setHeaders callback here on purpose: the one that used to live here only
// re-set that identical header. Keeping it bought nothing and cost an outage
// in #136, where v10 changed the callback's first argument from the Node
// response to a Fastify Reply and `res.setHeader` became an uncaught
// TypeError that killed the process on the first file request. Headers are
// deliberately kept minimal to avoid "Request Header Fields Too Large".
// Uploaded files are served with nosniff and a sandbox CSP, so a file that
// isn't the image or sound it claims to be (an .html or .svg stored before
// uploads were typed by content) can't run script in the app's origin.
// Neither header affects an <img> or <audio> that loads it.
const UPLOAD_SERVE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': 'sandbox',
};
fastify.addHook('onRequest', async (request, reply) => {
  if (request.url.startsWith('/Uploads/')) reply.headers(UPLOAD_SERVE_HEADERS);
});

fastify.register(require('@fastify/static'), {
  root: path.join(__dirname, 'uploads'),
  prefix: '/Uploads/',
  decorateReply: false,
  maxAge: 86400000, // 1 day cache
});

// Additional static route specifically for user uploads
fastify.register(require('@fastify/static'), {
  root: path.join(__dirname, 'uploads', 'users'),
  prefix: '/Uploads/users/',
  decorateReply: false,
  maxAge: 86400000, // 1 day cache
});

// Widget filenames are restricted to this charset at upload/install time; the
// serve route enforces the same rule.
const WIDGET_FILENAME_REGEX = /^[a-zA-Z0-9-._]+$/;

// Serve widget HTML from the DB-backed plugin store (issue #105 Phase 0), and
// nothing else: every page gets its token and frame scripts injected here.
// Files that predate the plugins table were imported by migration 18, so
// server/widgets/ is never served (mrramam/HomeGlow#60).
fastify.get('/widgets/:filename', async (request, reply) => {
  const { filename } = request.params;

  if (!WIDGET_FILENAME_REGEX.test(filename) || filename.includes('..')) {
    return reply.status(404).send(`Widget file not found: ${filename}`);
  }

  try {
    const row = db.prepare('SELECT id, content, plugin_id, source, manifest_json, permission_grants FROM plugins WHERE filename = ?').get(filename);
    if (!row) {
      return reply.status(404).send(`Widget file not found: ${filename}`);
    }
    // A Home Assistant panel is drawn by the built-in template from its
    // recipe (issue #252), so every panel gets the current template.
    let content = row.source === 'builder' ? haPanels.renderPanel(row.id, row.plugin_id) : row.content;
    const pluginId = row.plugin_id;

    content = content.replace(/window\.location\.origin\.replace\(['"`]:\d+['"`],\s*['"`]:\d+['"`]\)/g, 'window.location.origin');
    content = content.replace(/\$\{window\.location\.protocol\}\/\/\$\{window\.location\.hostname\}:\d+/g, '${window.location.origin}');
    content = content.replace(/window\.location\.protocol\s*\+\s*'\/\/'\s*\+\s*window\.location\.hostname\s*\+\s*':\d+'/g, 'window.location.origin');

    // The dashboard's frame draws a plugin's background, rounded and at the
    // household's card opacity, or nothing when the widget is set transparent.
    // A page painting its own on top made plugins more opaque than the widgets
    // beside them, in a square-cornered box inside the rounded frame.
    let injection = `<style>html,body{max-width:100%!important;overflow-x:hidden!important;box-sizing:border-box;background-color:transparent!important;}*{box-sizing:border-box;}</style>`;
    // Manifest plugins get their identity injected so /plugin-sdk/v1.js knows
    // which storage/settings namespace to talk to. plugin_id is validated to
    // [a-z0-9-] at install time, so it is safe to embed verbatim.
    if (pluginId) {
      // Fixed: a plugin can't rename itself (mrramam/HomeGlow#49).
      // What an admin granted it (issue #402), so it can say "ask a parent to
      // allow the microphone" rather than fail. Names come from the fixed
      // list in utils/pluginPermissions.js, so they embed safely too.
      const granted = pluginPermissions.grantedPermissions(parseJsonObject(row.manifest_json || 'null', null), row.permission_grants);
      injection += `<script>Object.defineProperty(window,"__HOMEGLOW_PLUGIN__",{value:Object.freeze({id:"${pluginId}",apiVersion:"v1",permissions:Object.freeze(${JSON.stringify(granted)})}),writable:false,configurable:false,enumerable:true});</script>`;
    }
    // The page's token and its storage, before any plugin script runs
    // (utils/pluginFrameShims.js). A plain widget's token reaches no
    // plugin's platform API, only the read-only core data.
    const tokenSubject = pluginId ? `plugin:${pluginId}` : `widget:${filename}`;
    injection += `<script>${pluginFrameShimScript(pluginRequestPolicy.issueToken(getPluginTokenSecret(), tokenSubject))}</script>`;
    // Every plugin, manifest or not, so a two-finger swipe between tabs works
    // over it and a blocked pinch stays blocked on it. Inert until the
    // dashboard turns it on for this display.
    injection += `<script>${PLUGIN_FRAME_TOUCH_SCRIPT}</script>`;
    // Inject at the START of <head> so the identity script runs before any
    // plugin script — including an SDK <script src> placed early in head.
    const headOpen = content.match(/<head\b[^>]*>/i);
    if (headOpen) {
      content = content.replace(headOpen[0], `${headOpen[0]}${injection}`);
    } else if (content.includes('<body')) {
      content = content.replace('<body', `${injection}<body`);
    } else {
      content = injection + content;
    }

    reply.header('Content-Type', 'text/html; charset=utf-8');
    return content;
  } catch (error) {
    console.error(`Error serving widget ${filename}:`, error);
    reply.status(404).send(`Widget file not found: ${filename}`);
  }
});

// Serve the plugin SDK (issue #105). Cached after first read; versioned by
// path so a future v2 can coexist with v1. The path stays the same across
// HomeGlow upgrades while the file changes, so browsers must revalidate it:
// with a max-age, a display kept the previous release's SDK for an hour after
// an upgrade, and a hard reload of the dashboard does not refetch what plugin
// frames load. no-cache plus an ETag costs a 304 when nothing changed.
let pluginSdkV1Cache = null;
let pluginSdkV1Etag = null;
fastify.get('/plugin-sdk/v1.js', async (request, reply) => {
  try {
    if (!pluginSdkV1Cache) {
      pluginSdkV1Cache = await fs.readFile(path.join(__dirname, 'plugin-sdk', 'v1.js'), 'utf-8');
      pluginSdkV1Etag = `"${crypto.createHash('sha1').update(pluginSdkV1Cache).digest('hex')}"`;
    }
    reply.header('Content-Type', 'application/javascript');
    reply.header('Cache-Control', 'no-cache');
    reply.header('ETag', pluginSdkV1Etag);
    const ifNoneMatch = request.headers['if-none-match'];
    if (ifNoneMatch && ifNoneMatch.split(',').some((tag) => tag.trim().replace(/^W\//, '') === pluginSdkV1Etag)) {
      return reply.code(304).send();
    }
    return pluginSdkV1Cache;
  } catch (error) {
    console.error('Error serving plugin SDK:', error);
    reply.status(500).send('// plugin SDK unavailable');
  }
});

// Add a simple test endpoint
// What changed (issue #325): a display checks this every 15 seconds and
// reloads the kinds of data whose counters moved. A handful of bytes, and
// 304 when nothing changed since the display last asked.
fastify.get('/api/changes', async (request, reply) => {
  const tag = householdChanges.etag();
  reply.header('ETag', tag).header('Cache-Control', 'no-cache')
    // A cross-origin frontend (dev, CORS_ORIGINS) reads the tag only when told it may.
    .header('Access-Control-Expose-Headers', 'ETag');
  const ifNoneMatch = request.headers['if-none-match'];
  if (ifNoneMatch && ifNoneMatch.split(',').some((value) => value.trim().replace(/^W\//, '') === tag)) {
    return reply.code(304).send();
  }
  return householdChanges.snapshot();
});

fastify.get('/api/test', async (request, reply) => {
  return {
    message: 'Server is working!',
    timestamp: new Date().toISOString(),
    widgetsDir: path.join(__dirname, 'widgets')
  };
});

fastify.get('/api/stats', async (request, reply) => {
  const repository = isValidRepositorySlug(BACKEND_GITHUB_REPOSITORY)
    ? BACKEND_GITHUB_REPOSITORY
    : DEFAULT_HOMEGLOW_REPOSITORY;

  return {
    backend: {
      version: BACKEND_VERSION,
      commit: BACKEND_GIT_COMMIT,
      repository,
      commitUrl: buildGitHubCommitUrl(repository, BACKEND_GIT_COMMIT),
    },
  };
});

// Issue #220: is a newer release out? Checked here and cached, so every
// display can poll it without each one calling GitHub.
const updateChecker = createUpdateChecker({
  repository: DEFAULT_HOMEGLOW_REPOSITORY,
  currentVersion: BACKEND_VERSION,
  disabled: process.env.HOMEGLOW_DISABLE_UPDATE_CHECK === '1',
});

fastify.get('/api/update-status', async () => updateChecker.getStatus());

// Serve the main CSS file for widgets
fastify.get('/index.css', async (request, reply) => {
  try {
    // Try multiple possible paths
    const possiblePaths = [
      path.join(__dirname, '..', 'client', 'src', 'index.css'),
      path.join(__dirname, 'client', 'src', 'index.css'),
      '/app/client/src/index.css',
      path.join(process.cwd(), 'client', 'src', 'index.css')
    ];

    console.log('Looking for CSS file in paths:', possiblePaths);
    console.log('Current working directory:', process.cwd());
    console.log('__dirname:', __dirname);

    let cssContent = null;
    let successPath = null;

    for (const cssPath of possiblePaths) {
      try {
        cssContent = await fs.readFile(cssPath, 'utf-8');
        successPath = cssPath;
        console.log('Successfully found CSS at:', cssPath);
        break;
      } catch (pathError) {
        console.log('Failed to read CSS from:', cssPath, pathError.message);
      }
    }

    if (cssContent) {
      // Classic's tokens come in by @import, a path a plugin frame can't fetch.
      cssContent = await inlineCssImports(cssContent, successPath);
      reply.header('Content-Type', 'text/css');
      reply.header('Access-Control-Allow-Origin', '*');
      return cssContent;
    }

    throw new Error('CSS file not found in any expected location');
  } catch (error) {
    console.error('Error serving index.css:', error);

    // No substitute stylesheet. This used to answer with a hardcoded palette
    // that defined *different* variable names than src/index.css and inverted
    // the theme model — light :root with a dark override, where the real sheet
    // is dark :root with a light override. Because the containers could never
    // find the real file, that substitute was what every plugin actually
    // received, and plugin authors wrote against its vocabulary. A stylesheet
    // that silently supplies different values under different names is worse
    // than none: plugins already carry their own `var(--x, default)` fallbacks,
    // and those only work if this path stays quiet.
    return reply.status(404).send({ error: 'index.css not found' });
  }
});

// --- Widget Upload Endpoints and Plugin Store ---
// Plugins live in the `plugins` table (issue #105 Phase 0) so they survive image
// upgrades; the old widgets_registry.json is only read once by migration 18.

// A plugin may embed a manifest in its HTML to opt into platform capabilities
// (issue #105 Phase 1). Plain widgets simply omit the block and work as before.
//   <script type="application/json" id="homeglow-manifest">{ ... }</script>
const PLUGIN_MANIFEST_REGEX = /<script[^>]*id=["']homeglow-manifest["'][^>]*>([\s\S]*?)<\/script>/i;
const PLUGIN_ID_REGEX = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PLUGIN_SETTING_KEY_REGEX = /^[a-zA-Z][a-zA-Z0-9]{0,63}$/;
const PLUGIN_DESCRIPTION_MAX_LENGTH = 300;
const PLUGIN_CATEGORY_MAX_LENGTH = 40;
const PLUGIN_VERSION_MAX_LENGTH = 32;

// A plugin's content as git names it: the blob sha GitHub's listing gives
// each file. An installed copy with the same sha as the store's is that very
// file, so "Up to date" needs no version to have been raised (issue #273).
function pluginContentSha(content) {
  const body = Buffer.from(String(content), 'utf8');
  return crypto.createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex');
}
const PLUGIN_SETTING_TYPES = new Set(['number', 'string', 'boolean', 'select']);
const PLUGIN_SETTING_SCOPES = new Set(['household', 'device']);

// Segments an increment's path may never walk through: on a plain object each
// reaches Object.prototype (or a function), so a crafted path would write into
// every object in the server process (mrramam/HomeGlow#54).
const UNSAFE_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
// What is wrong with a split increment path, or null.
function storagePathProblem(segments) {
  if (segments.some((segment) => segment.length === 0)) return 'path segments must be non-empty.';
  if (segments.some((segment) => UNSAFE_PATH_SEGMENTS.has(segment))) {
    return 'path segments may not be __proto__, constructor or prototype.';
  }
  return null;
}

// Returns { manifest: object|null, errors: string[] }. A missing block is not
// an error (legacy widget); a present-but-invalid block is, so a typo'd
// manifest fails the upload loudly instead of silently installing as legacy.
function extractPluginManifest(htmlContent) {
  const match = htmlContent.match(PLUGIN_MANIFEST_REGEX);
  if (!match) {
    return { manifest: null, errors: [] };
  }

  let manifest;
  try {
    manifest = JSON.parse(match[1]);
  } catch (parseError) {
    return { manifest: null, errors: [`Manifest is not valid JSON: ${parseError.message}`] };
  }

  const errors = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { manifest: null, errors: ['Manifest must be a JSON object.'] };
  }
  if (manifest.manifestVersion !== 1) {
    errors.push('manifestVersion must be 1.');
  }
  if (typeof manifest.id !== 'string' || !PLUGIN_ID_REGEX.test(manifest.id)) {
    errors.push('id is required and must be a lowercase slug (a-z, 0-9, hyphens, max 64 chars).');
  }
  if (manifest.name !== undefined && typeof manifest.name !== 'string') {
    errors.push('name must be a string.');
  }
  // A short human sentence for the plugin list and the browse view (issue
  // #147). Optional: requiring it would invalidate every plugin already
  // installed. Capped because it renders as a card subtitle, not a README.
  if (manifest.description !== undefined) {
    if (typeof manifest.description !== 'string') {
      errors.push('description must be a string.');
    } else if (manifest.description.trim().length > PLUGIN_DESCRIPTION_MAX_LENGTH) {
      errors.push(`description must be ${PLUGIN_DESCRIPTION_MAX_LENGTH} characters or fewer.`);
    }
  }
  // Who wrote it, shown beside the name (issue #210). Optional for the same
  // reason as description; see utils/pluginAuthor.js for plugins without one.
  if (manifest.author !== undefined) {
    if (typeof manifest.author !== 'string') {
      errors.push('author must be a string.');
    } else if (manifest.author.trim().length > PLUGIN_AUTHOR_MAX_LENGTH) {
      errors.push(`author must be ${PLUGIN_AUTHOR_MAX_LENGTH} characters or fewer.`);
    }
  }
  // Its version, shown beside its name (issue #273): any short string, as a
  // theme's, so "1.0.0" and "2024.3" alike install.
  if (manifest.version !== undefined
    && (typeof manifest.version !== 'string' || !manifest.version.trim() || manifest.version.length > PLUGIN_VERSION_MAX_LENGTH)) {
    errors.push(`version must be a short string (at most ${PLUGIN_VERSION_MAX_LENGTH} characters), e.g. "1.0.0".`);
  }
  // Which heading the store lists it under. Only the type is checked: the
  // client owns the category list and shows a slug it doesn't know under
  // "Other", so a plugin written for a newer list still installs here.
  if (manifest.category !== undefined) {
    if (typeof manifest.category !== 'string') {
      errors.push('category must be a string.');
    } else if (manifest.category.trim().length > PLUGIN_CATEGORY_MAX_LENGTH) {
      errors.push(`category must be ${PLUGIN_CATEGORY_MAX_LENGTH} characters or fewer.`);
    }
  }
  if (manifest.apiVersion !== undefined && manifest.apiVersion !== 'v1') {
    errors.push("apiVersion must be 'v1'.");
  }
  if (manifest.storage !== undefined && typeof manifest.storage !== 'boolean') {
    errors.push('storage must be a boolean.');
  }
  // true lets the plugin send short messages to the phones that ticked it
  // (/api/plugin/v1/notify, services/notifications.js).
  if (manifest.notify !== undefined && typeof manifest.notify !== 'boolean') {
    errors.push('notify must be a boolean.');
  }
  // What it asks an admin to switch on, such as the microphone (issue #402).
  // Asking grants nothing: see utils/pluginPermissions.js.
  errors.push(...pluginPermissions.validateManifestPermissions(manifest.permissions));
  // false keeps the plugin from being expanded to half or the whole page on
  // a display that expands widgets (client/src/utils/widgetExpand.js), for a
  // plugin whose own double-tap or drag would fight with it.
  if (manifest.expand !== undefined && typeof manifest.expand !== 'boolean') {
    errors.push('expand must be a boolean.');
  }
  // Declares a bigger view worth opening when tapped: the plugin may open
  // a quiet popover itself (HomeGlow.attention('normal')) on displays
  // it's assigned to: anchored grows in place from its grid spot (the
  // default; {} means anchored), bottom/top is a half-screen sheet.
  // Loud/full still needs a takeover rule. Unknown keys inside the
  // object reject the upload, so a typo like { "position": "top" }
  // fails loudly instead of silently opening somewhere else.
  if (manifest.popover !== undefined) {
    const popover = manifest.popover;
    if (!popover || typeof popover !== 'object' || Array.isArray(popover)
      || Object.keys(popover).some((key) => key !== 'place')
      || (popover.place !== undefined && !['anchored', 'bottom', 'top'].includes(popover.place))) {
      errors.push('popover must be an object like { "place": "anchored" } (place is "anchored", "bottom" or "top"; {} means "anchored").');
    }
  }
  // Its size on the dashboard, in grid squares (12 columns across): the
  // smallest it may be resized to (otherwise 2 by 2) and the size it starts
  // at (otherwise 6 by 4).
  if (manifest.size !== undefined) {
    const size = manifest.size;
    const square = (value, max) => value === undefined || (Number.isInteger(value) && value >= 1 && value <= max);
    if (!size || typeof size !== 'object' || Array.isArray(size)
      || !square(size.minWidth, 12) || !square(size.minHeight, 24) || !square(size.width, 12) || !square(size.height, 24)) {
      errors.push('size must be an object of whole grid squares: minWidth and width 1 to 12, minHeight and height 1 to 24.');
    } else if ((size.width !== undefined && size.minWidth !== undefined && size.width < size.minWidth)
      || (size.height !== undefined && size.minHeight !== undefined && size.height < size.minHeight)) {
      errors.push('size: width and height must not be smaller than minWidth and minHeight.');
    }
  }
  // Home Assistant entities the plugin may read and operate through
  // /api/plugin/v1/ha (issue #252), under the same rules as a built panel.
  if (manifest.homeAssistant !== undefined) {
    errors.push(...haPanelRules.validateManifestAccess(manifest.homeAssistant, manifest));
  }
  if (manifest.events !== undefined) {
    if (!Array.isArray(manifest.events) || manifest.events.some((event) => typeof event !== 'string')) {
      errors.push('events must be an array of strings.');
    } else {
      for (const event of manifest.events) {
        if (!pluginEvents.isKnownEvent(event)) {
          errors.push(`events: "${event}" is not a known event (catalog: ${pluginEvents.PLUGIN_EVENT_CATALOG.join(', ')}).`);
        }
      }
    }
    // Declaring the storage event without storage would install but never
    // fire, so fail the install loudly — the same rule as reactions, which
    // also need storage to run.
    if (Array.isArray(manifest.events) && manifest.events.includes('plugin.storage.changed') && manifest.storage !== true) {
      errors.push('events: "plugin.storage.changed" requires "storage": true (the event only fires for plugins that store data).');
    }
  }
  if (manifest.reactions !== undefined) {
    if (!Array.isArray(manifest.reactions)) {
      errors.push('reactions must be an array.');
    } else {
      if (manifest.reactions.length > 0 && manifest.storage !== true) {
        errors.push('reactions require "storage": true (they write to plugin storage).');
      }
      manifest.reactions.forEach((reaction, index) => {
        if (!reaction || typeof reaction !== 'object') {
          errors.push(`reactions[${index}] must be an object.`);
          return;
        }
        if (typeof reaction.on !== 'string' || !pluginEvents.isKnownEvent(reaction.on)) {
          errors.push(`reactions[${index}].on must be a known event (catalog: ${pluginEvents.PLUGIN_EVENT_CATALOG.join(', ')}).`);
        }
        // A reaction on a storage change would silently never run (the
        // loop guard drops it), so fail the install loudly instead.
        if (reaction.on === 'plugin.storage.changed') {
          errors.push(`reactions[${index}].on must not be 'plugin.storage.changed' (reactions never run on a storage change).`);
        }
        if (reaction.action !== 'increment') {
          errors.push(`reactions[${index}].action must be 'increment' (the only supported action).`);
        }
        if (typeof reaction.key !== 'string' || !PLUGIN_STORAGE_KEY_REGEX.test(reaction.key)) {
          errors.push(`reactions[${index}].key must be a valid storage key.`);
        }
        if (typeof reaction.path !== 'string' || reaction.path.length === 0 ||
            storagePathProblem(reaction.path.split('.'))) {
          errors.push(`reactions[${index}].path must be a dot-separated path of non-empty segments, none of them __proto__, constructor or prototype.`);
        }
        // Optional multiplier applied to the resolved delta — factor: -1 lets a
        // mirror reaction (e.g. on chore.uncompleted) compensate a setting- or
        // payload-driven increment that cannot be negated in the manifest.
        if (reaction.factor !== undefined && (typeof reaction.factor !== 'number' || !Number.isFinite(reaction.factor))) {
          errors.push(`reactions[${index}].factor must be a finite number.`);
        }
        const delta = reaction.delta;
        const deltaValid = (typeof delta === 'number' && Number.isFinite(delta)) ||
          (delta && typeof delta === 'object' && !Array.isArray(delta) &&
            (typeof delta.setting === 'string' || typeof delta.payload === 'string'));
        if (!deltaValid) {
          errors.push(`reactions[${index}].delta must be a number, { "setting": "<key>" }, or { "payload": "<field>" }.`);
        } else if (delta && typeof delta === 'object' && typeof delta.setting === 'string') {
          const declared = Array.isArray(manifest.settings)
            ? manifest.settings.find((setting) => setting && setting.key === delta.setting)
            : null;
          // Device-scoped settings are excluded: a server-side reaction has no
          // device context to resolve them against.
          if (!declared || declared.type !== 'number' || declared.scope === 'device') {
            errors.push(`reactions[${index}].delta.setting must reference a declared household number setting.`);
          }
        }
      });
    }
  }
  if (manifest.settings !== undefined) {
    if (!Array.isArray(manifest.settings)) {
      errors.push('settings must be an array.');
    } else {
      manifest.settings.forEach((setting, index) => {
        if (!setting || typeof setting !== 'object') {
          errors.push(`settings[${index}] must be an object.`);
          return;
        }
        if (typeof setting.key !== 'string' || !PLUGIN_SETTING_KEY_REGEX.test(setting.key)) {
          errors.push(`settings[${index}].key must be an alphanumeric identifier.`);
        }
        if (!PLUGIN_SETTING_TYPES.has(setting.type)) {
          errors.push(`settings[${index}].type must be one of: ${[...PLUGIN_SETTING_TYPES].join(', ')}.`);
        }
        if (setting.scope !== undefined && !PLUGIN_SETTING_SCOPES.has(setting.scope)) {
          errors.push(`settings[${index}].scope must be 'household' or 'device'.`);
        }
        if (setting.type === 'select' && (
          !Array.isArray(setting.options) || setting.options.length === 0 ||
          setting.options.some((option) => typeof option !== 'string')
        )) {
          errors.push(`settings[${index}].options must be a non-empty array of strings for select settings.`);
        }
        if (setting.min !== undefined && typeof setting.min !== 'number') {
          errors.push(`settings[${index}].min must be a number.`);
        }
        if (setting.max !== undefined && typeof setting.max !== 'number') {
          errors.push(`settings[${index}].max must be a number.`);
        }
      });
    }
  }

  return { manifest: errors.length === 0 ? manifest : null, errors };
}

// Shared by upload and GitHub install: validate any embedded manifest and
// upsert the plugin row. Returns an { error, status } object on rejection.
function installPluginRow({ filename, fallbackName, content, source, originalUrl = null }) {
  const { manifest, errors } = extractPluginManifest(content);
  if (errors.length > 0) {
    return { error: `Invalid plugin manifest: ${errors.join(' ')}`, status: 400 };
  }

  // A Home Assistant panel's file is the builder's: an upload or install of
  // the same name would silently replace the panel (issue #252).
  const existingRow = db.prepare('SELECT source, plugin_id, permission_grants FROM plugins WHERE filename = ?').get(filename);
  const existingSource = existingRow?.source;
  if (existingSource === 'builder' && source !== 'builder') {
    return { error: `${filename} is a Home Assistant panel. Edit it in Admin → Dashboard → Home Assistant, or upload under another name.`, status: 409 };
  }

  const pluginId = manifest ? manifest.id : null;
  if (pluginId) {
    const conflict = db.prepare('SELECT filename FROM plugins WHERE plugin_id = ? AND filename != ?')
      .get(pluginId, filename);
    if (conflict) {
      return {
        error: `Plugin id "${pluginId}" is already used by ${conflict.filename}.`,
        status: 409,
      };
    }
  }

  // An update keeps only the grants its new manifest still asks for (issue
  // #402), so a permission it drops and later asks for again starts off, as
  // a new one does. A different plugin under the same file name keeps none.
  const keptGrants = existingRow && existingRow.plugin_id && existingRow.plugin_id === pluginId
    ? pluginPermissions.grantedPermissions(manifest, existingRow.permission_grants)
    : [];

  db.prepare(`
    INSERT INTO plugins (filename, name, content, source, original_url, plugin_id, manifest_json, permission_grants)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(filename) DO UPDATE SET
      content = excluded.content,
      name = excluded.name,
      source = excluded.source,
      original_url = excluded.original_url,
      plugin_id = excluded.plugin_id,
      manifest_json = excluded.manifest_json,
      permission_grants = excluded.permission_grants,
      updated_at = CURRENT_TIMESTAMP
  `).run(
    filename,
    (manifest && manifest.name) || fallbackName,
    content,
    source,
    originalUrl,
    pluginId,
    manifest ? JSON.stringify(manifest) : null,
    keptGrants.length ? JSON.stringify(keptGrants) : null
  );

  return { pluginId };
}

// Home Assistant panels (issue #252): one live link to Home Assistant for
// every panel, and the builder's and panels' routes (routes/haPanels.js).
// Changes are announced to plugins as `ha.state`, a nudge to read again; the
// state itself only ever comes from the checked state route.
const haDb = lazyDb(() => db);
const haLive = new HaLive({
  db: haDb,
  onChange: (entityIds) => pluginEvents.emit('ha.state', { entityIds }),
});
const haPanels = registerHaPanelRoutes(fastify, {
  db: haDb,
  live: haLive,
  ha: homeAssistant,
  demoMode: DEMO_MODE,
  installPluginRow,
  // A panel resized where it is placed: every display reloads its layouts.
  householdChanged: () => householdChanges.bump('settings'),
  // Displays' modes and Stacks read Home Assistant entities too: keep those live.
  extraWatched: () => {
    const ids = new Set();
    for (const row of db.prepare('SELECT device_settings_json FROM devices').all()) {
      const settings = parseJsonObject(row.device_settings_json, {});
      displayModesHa.entityRefs(settings.displayModes).forEach((id) => ids.add(id));
      widgetStacksHa.entityRefs(settings.widgetStacks).forEach((id) => ids.add(id));
    }
    return [...ids];
  },
  // A plugin's household setting: play_url checks addresses against the
  // media server one of them names (manifest homeAssistant.playUrlsFrom).
  readPluginSetting: (pluginId, key) => {
    const value = readHouseholdPluginSettings(pluginId)[key];
    return typeof value === 'string' ? value : null;
  },
});
// Display modes and Home Assistant (routes/displayModesHa.js): a display's
// mode helper, its current-mode sensor, and the entities its modes read.
registerDisplayModesHaRoutes(fastify, {
  db: haDb,
  live: haLive,
  ha: homeAssistant,
  demoMode: DEMO_MODE,
  readDevice: (deviceName) => {
    const row = db.prepare('SELECT device_settings_json FROM devices WHERE name = ?').get(deviceName);
    return row ? parseJsonObject(row.device_settings_json, {}) : null;
  },
  writeDevice: (deviceName, patch) => {
    ensureDeviceExists(deviceName);
    const row = db.prepare('SELECT device_settings_json FROM devices WHERE name = ?').get(deviceName);
    const merged = { ...parseJsonObject(row?.device_settings_json, {}), ...patch };
    db.prepare('UPDATE devices SET device_settings_json = ?, updateTime = CURRENT_TIMESTAMP WHERE name = ?').run(JSON.stringify(merged), deviceName);
    return merged;
  },
  refreshWatched: () => haPanels.refreshWatched(),
});
// Stacks and Home Assistant (routes/widgetStacksHa.js): what a display's
// Stacks read for "Bring to front when…".
registerWidgetStacksHaRoutes(fastify, {
  db: haDb,
  live: haLive,
  ha: homeAssistant,
  demoMode: DEMO_MODE,
  readDevice: (deviceName) => {
    const row = db.prepare('SELECT device_settings_json FROM devices WHERE name = ?').get(deviceName);
    return row ? parseJsonObject(row.device_settings_json, {}) : null;
  },
});


// Routines: steps a child ticks off, each routine one ordinary chore
// (routes/routines.js). Chore completion is shared with the chore routes.
const routines = registerRoutineRoutes(fastify, {
  db: haDb,
  pluginEvents,
  completeChoreSchedule: (input) => completeChoreSchedule(input),
  uncompleteChoreSchedule: (input) => uncompleteChoreSchedule(input),
  timezone: () => APP_TIMEZONE,
  today: () => getTodayLocalDateString(),
  // The cached events, read even where calendar sync jobs are turned off (a
  // reader without jobs: the constructor starts nothing).
  calendarEvents: (from, to) => (calendarSyncService || new CalendarSyncService(db, decryptPassword)).getCachedEvents(from, to),
  isVacation: isVacationActiveOn,
  awardDailyBonusesAfterRemoval: (userIds) => awardDailyBonusesAfterRemoval(userIds),
  // A calendar routine's days, changed by the calendar rather than a request.
  householdChanged: () => householdChanges.bump('chores', 'users'),
});

// Notifications, from the chore events and plugins (services/notifications.js
// composes them), set up in Admin → System → Notifications: browser push to
// a device, and two more ways to deliver the same messages, ntfy topics and
// the Home Assistant Companion app's phones.
const ntfy = ntfyService.createNtfy({
  db: haDb,
  post: (url, body, options) => axios.post(url, body, options),
  agentFor: (url) => httpsAgentFor(new URL(url)),
  encrypt,
  decrypt,
});
const haNotify = haNotifyService.createHaNotify({ db: haDb, ha: homeAssistant, live: haLive });
const notifier = notifications.createNotifier({
  db: haDb,
  send: (subscription, payload, options) => webPush.sendNotification(subscription, payload, options),
  generateKeys: () => webPush.generateVAPIDKeys(),
  encrypt,
  decrypt,
  channels: [ntfy, haNotify],
});
registerNtfyRoutes(fastify, { ntfy, demoBlocked });
registerHaNotifyRoutes(fastify, { haNotify, demoBlocked });
registerNotificationRoutes(fastify, {
  notifier,
  db: haDb,
  demoBlocked,
  ensureDevice: (name) => ensureDeviceExists(name),
  pluginManifest: (pluginId) => {
    const row = db.prepare('SELECT manifest_json FROM plugins WHERE plugin_id = ?').get(pluginId);
    return row ? parseJsonObject(row.manifest_json, {}) : null;
  },
});
pluginEvents.subscribe((message) => { void notifier.handle(message); });

// Helper: Load legacy on-disk widget registry (kept for the debug endpoint)
async function loadWidgetRegistry() {
  try {
    const data = await fs.readFile(widgetRegistryPath, 'utf-8');
    return JSON.parse(data);
  } catch (err) {
    return [];
  }
}

// Helper: List installed plugins in the legacy registry response shape
function listInstalledPlugins() {
  return db.prepare(
    'SELECT filename, name, content, source, original_url, plugin_id, manifest_json, permission_grants, installed_at FROM plugins ORDER BY installed_at, filename'
  ).all().map((row) => {
    const manifest = row.manifest_json ? parseJsonObject(row.manifest_json, null) : null;
    return {
      name: row.name,
      filename: row.filename,
      // What the store compares against (issue #273).
      version: typeof manifest?.version === 'string' ? manifest.version.trim() : null,
      contentSha: pluginContentSha(row.content),
      uploadedAt: row.installed_at,
      source: row.source,
      author: resolvePluginAuthor({ manifest, filename: row.filename }),
      ...(row.original_url ? { originalUrl: row.original_url } : {}),
      ...(row.plugin_id ? { pluginId: row.plugin_id } : {}),
      ...(manifest ? { manifest } : {}),
      // What it asks for and what an admin switched on (issue #402). The
      // dashboard's frame gets the granted ones in its `allow`.
      permissions: {
        requested: pluginPermissions.requestedPermissions(manifest),
        granted: pluginPermissions.grantedPermissions(manifest, row.permission_grants),
      },
    };
  });
}

// Endpoint: Upload a widget (HTML file)
// Deliberately NOT demo-blocked: plugins are a showcase feature, and since the
// plugin store moved into the database (issue #105 Phase 0) demo installs live
// in the in-memory DB and vanish on the demo reset cycle — nothing persists.
fastify.post('/api/widgets/upload', async (request, reply) => {
  try {
    const data = await request.file();
    if (!data || !data.filename.endsWith('.html')) {
      return reply.status(400).send({ error: 'Only HTML widget files are allowed.' });
    }

    const widgetName = data.filename.replace(/[^a-zA-Z0-9-._]/g, '_');
    const content = (await data.toBuffer()).toString('utf-8');

    // Re-uploading the same filename replaces the content (matches the old
    // overwrite-the-file behavior); an embedded manifest is validated first.
    const result = installPluginRow({
      filename: widgetName,
      fallbackName: widgetName.replace('.html', ''),
      content,
      source: 'upload',
    });
    if (result.error) {
      return reply.status(result.status).send({ error: result.error });
    }

    // A plugin that declares Home Assistant entities: watch them live.
    haPanels.refreshWatched();

    return { success: true, message: 'Widget uploaded!', widget: widgetName, pluginId: result.pluginId || null };
  } catch (err) {
    console.error('Widget upload error:', err);
    reply.status(500).send({ error: 'Failed to upload widget.' });
  }
});

// Endpoint: List widgets
fastify.get('/api/widgets', async (request, reply) => {
  try {
    return listInstalledPlugins();
  } catch (err) {
    console.error('Error listing plugins:', err);
    reply.status(500).send({ error: 'Failed to load widget registry.' });
  }
});

// Endpoint: switch a plugin's permissions on or off (issue #402).
// body: { granted: ["microphone"], pin }. Only what its manifest asks for
// can be granted, and the admin PIN is needed when one is set, even on a
// display that remembers it: a grant like the microphone is about privacy,
// and `adminPinRemembered` is a device setting any client can write (as
// with the mode helper, #384). Plugins can't reach this route
// (utils/pluginRequestPolicy.js), nor can other websites (crossSiteWrites).
fastify.put('/api/widgets/:filename/permissions', async (request, reply) => {
  const { filename } = request.params;
  const body = request.body || {};
  try {
    const row = db.prepare('SELECT manifest_json FROM plugins WHERE filename = ?').get(filename);
    if (!row) return reply.status(404).send({ error: 'Plugin not found' });
    const manifest = parseJsonObject(row.manifest_json || 'null', null);
    const normalized = pluginPermissions.normalizeGrantRequest(body.granted, manifest);
    if (normalized.error) return reply.status(400).send({ error: normalized.error });
    const pinCheck = await adminPin.checkAdminPin(db, typeof body.pin === 'string' ? body.pin : undefined);
    if (!pinCheck.ok) return adminPin.refusePin(reply, pinCheck, 'The admin PIN is needed to change what a plugin may use.');
    db.prepare('UPDATE plugins SET permission_grants = ? WHERE filename = ?').run(normalized.value, filename);
    return { success: true, permissions: {
      requested: pluginPermissions.requestedPermissions(manifest),
      granted: pluginPermissions.grantedPermissions(manifest, normalized.value),
    } };
  } catch (error) {
    console.error('Error saving plugin permissions:', error);
    reply.status(500).send({ error: 'Failed to save plugin permissions' });
  }
});

// Endpoint: Delete a widget.
// By default the plugin's platform state (storage, settings) is KEPT so a
// reinstall under the same id picks up where it left off. Pass
// ?purgeData=true to also wipe it — recommended before installing a
// *different* plugin that declares the same id, which would otherwise
// silently inherit the predecessor's data.
// Not demo-blocked — see the widget upload endpoint.
fastify.delete('/api/widgets/:filename', async (request, reply) => {
  const { filename } = request.params;
  const purgeData = request.query.purgeData === 'true';
  try {
    const pluginRow = db.prepare('SELECT plugin_id FROM plugins WHERE filename = ?').get(filename);
    const result = db.prepare('DELETE FROM plugins WHERE filename = ?').run(filename);
    // Its recent music searches go with it (#264).
    if (pluginRow?.plugin_id) db.prepare('DELETE FROM settings WHERE key = ?').run(`HA_MEDIA_RECENT:${pluginRow.plugin_id}`);
    // A Home Assistant panel's recipe went with it (ON DELETE CASCADE); stop
    // watching what nothing shows any more.
    haPanels.refreshWatched();

    if (purgeData && pluginRow?.plugin_id) {
      const pluginId = pluginRow.plugin_id;
      db.prepare('DELETE FROM plugin_storage WHERE plugin_id = ?').run(pluginId);
      db.prepare('DELETE FROM settings WHERE key = ?').run(pluginHouseholdSettingsKey(pluginId));
      // Sweep device-scoped values out of every device blob.
      const devices = db.prepare('SELECT name, device_settings_json FROM devices').all();
      for (const device of devices) {
        const deviceSettings = parseJsonObject(device.device_settings_json, {});
        const platformSettings = deviceSettings.pluginPlatformSettings;
        if (platformSettings && typeof platformSettings === 'object' && platformSettings[pluginId] !== undefined) {
          delete platformSettings[pluginId];
          db.prepare('UPDATE devices SET device_settings_json = ?, updateTime = CURRENT_TIMESTAMP WHERE name = ?').run(
            JSON.stringify(deviceSettings),
            device.name
          );
        }
      }
      // The data is gone, so its counter goes with it (issue #347): the
      // set shrinks, and a reinstall starts from a fresh counter.
      householdChanges.removePlugin(pluginId);
    }

    if (result.changes === 0) {
      return reply.status(404).send({ error: 'Widget not found.' });
    }

    return { success: true, message: 'Widget deleted.' };
  } catch (err) {
    console.error('Widget delete error:', err);
    reply.status(500).send({ error: 'Failed to delete widget.' });
  }
});

// --- Plugin Platform v1 API: storage (issue #105 Phase 1, capability c) ---
// Namespaced key/value documents for manifest plugins. Everything under
// /api/plugin/v1 is the versioned contract plugins may rely on; see
// docs/architecture/plugin-platform.md.

const PLUGIN_STORAGE_MAX_VALUE_BYTES = 64 * 1024;
const PLUGIN_STORAGE_MAX_KEYS = 500;
const PLUGIN_STORAGE_KEY_REGEX = /^[A-Za-z0-9:_.-]{1,128}$/;

// Guard: the pluginId must belong to an installed manifest plugin that declared
// `"storage": true`. Sends the error reply and returns null on failure.
function requireStoragePlugin(pluginId, reply) {
  const row = db.prepare('SELECT manifest_json FROM plugins WHERE plugin_id = ?').get(pluginId);
  if (!row) {
    reply.status(403).send({ error: `Unknown plugin id "${pluginId}".` });
    return null;
  }
  const manifest = parseJsonObject(row.manifest_json, {});
  if (manifest.storage !== true) {
    reply.status(403).send({ error: `Plugin "${pluginId}" does not declare storage in its manifest.` });
    return null;
  }
  return manifest;
}

function validStorageKey(key, reply) {
  if (!PLUGIN_STORAGE_KEY_REGEX.test(key)) {
    reply.status(400).send({ error: 'Storage keys must be 1-128 chars of A-Za-z0-9 : _ . -' });
    return false;
  }
  return true;
}

fastify.get('/api/plugin/v1/storage/:pluginId', async (request, reply) => {
  const { pluginId } = request.params;
  if (!requireStoragePlugin(pluginId, reply)) return;

  const rows = db.prepare('SELECT key, value_json FROM plugin_storage WHERE plugin_id = ? ORDER BY key').all(pluginId);
  const values = {};
  for (const row of rows) {
    try {
      values[row.key] = JSON.parse(row.value_json);
    } catch {
      values[row.key] = null;
    }
  }
  return values;
});

fastify.get('/api/plugin/v1/storage/:pluginId/:key', async (request, reply) => {
  const { pluginId, key } = request.params;
  if (!requireStoragePlugin(pluginId, reply)) return;
  if (!validStorageKey(key, reply)) return;

  const row = db.prepare('SELECT value_json FROM plugin_storage WHERE plugin_id = ? AND key = ?').get(pluginId, key);
  if (!row) {
    return reply.status(404).send({ error: 'Key not found.' });
  }
  reply.header('Content-Type', 'application/json');
  return row.value_json;
});

// Plugin platform mutations are not demo-blocked: they only write to the
// plugin's own namespace in the (in-memory, self-resetting) demo DB, and demo
// visitors should be able to try plugins end-to-end.
fastify.put('/api/plugin/v1/storage/:pluginId/:key', async (request, reply) => {
  const { pluginId, key } = request.params;
  if (!requireStoragePlugin(pluginId, reply)) return;
  if (!validStorageKey(key, reply)) return;

  const valueJson = JSON.stringify(request.body === undefined ? null : request.body);
  if (Buffer.byteLength(valueJson, 'utf-8') > PLUGIN_STORAGE_MAX_VALUE_BYTES) {
    return reply.status(413).send({ error: `Value exceeds ${PLUGIN_STORAGE_MAX_VALUE_BYTES / 1024} KB limit.` });
  }

  const exists = db.prepare('SELECT 1 FROM plugin_storage WHERE plugin_id = ? AND key = ?').get(pluginId, key);
  if (!exists) {
    const { count } = db.prepare('SELECT COUNT(*) AS count FROM plugin_storage WHERE plugin_id = ?').get(pluginId);
    if (count >= PLUGIN_STORAGE_MAX_KEYS) {
      return reply.status(413).send({ error: `Plugin storage is limited to ${PLUGIN_STORAGE_MAX_KEYS} keys.` });
    }
  }

  db.prepare(`
    INSERT INTO plugin_storage (plugin_id, key, value_json)
    VALUES (?, ?, ?)
    ON CONFLICT(plugin_id, key) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at = CURRENT_TIMESTAMP
  `).run(pluginId, key, valueJson);

  // Bump in-route so the response carries the exact revision the event
  // will carry (issue #347).
  const revision = householdChanges.bumpPlugin(pluginId);
  return { success: true, revision };
});

fastify.delete('/api/plugin/v1/storage/:pluginId/:key', async (request, reply) => {
  const { pluginId, key } = request.params;
  if (!requireStoragePlugin(pluginId, reply)) return;
  if (!validStorageKey(key, reply)) return;

  const result = db.prepare('DELETE FROM plugin_storage WHERE plugin_id = ? AND key = ?').run(pluginId, key);
  if (result.changes === 0) {
    return reply.status(404).send({ error: 'Key not found.' });
  }
  // Same in-route bump as PUT, for the same reason.
  const revision = householdChanges.bumpPlugin(pluginId);
  return { success: true, revision };
});

// Atomic numeric delta on a JSON path inside a stored document — the primitive
// the clam-bucket siphon needs ("add N to the give pool") without a general
// transaction API. Creates the key/path if missing. Body: { path, delta }.
const incrementPluginStorage = (pluginId, key, pathSegments, delta) => {
  const problem = storagePathProblem(pathSegments);
  if (problem) throw Object.assign(new Error(problem), { statusCode: 400 });
  const row = db.prepare('SELECT value_json FROM plugin_storage WHERE plugin_id = ? AND key = ?').get(pluginId, key);
  let doc = {};
  if (!row) {
    // A new key counts against the cap, as a PUT does.
    const { count } = db.prepare('SELECT COUNT(*) AS count FROM plugin_storage WHERE plugin_id = ?').get(pluginId);
    if (count >= PLUGIN_STORAGE_MAX_KEYS) {
      throw Object.assign(new Error(`Plugin storage is limited to ${PLUGIN_STORAGE_MAX_KEYS} keys.`), { statusCode: 413 });
    }
  }
  if (row) {
    try {
      doc = JSON.parse(row.value_json);
    } catch {
      doc = {};
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      throw Object.assign(new Error('Stored value is not a JSON object.'), { statusCode: 409 });
    }
  }

  // Own properties only: an inherited one is never stepped onto or written.
  const own = (object, name) => (Object.hasOwn(object, name) ? object[name] : undefined);
  let target = doc;
  for (const segment of pathSegments.slice(0, -1)) {
    if (own(target, segment) === undefined) {
      target[segment] = {};
    }
    if (!target[segment] || typeof target[segment] !== 'object' || Array.isArray(target[segment])) {
      throw Object.assign(new Error(`Path segment "${segment}" is not an object.`), { statusCode: 409 });
    }
    target = target[segment];
  }

  const leaf = pathSegments[pathSegments.length - 1];
  const current = own(target, leaf) === undefined ? 0 : target[leaf];
  if (typeof current !== 'number' || !Number.isFinite(current)) {
    throw Object.assign(new Error(`Value at path is not a number.`), { statusCode: 409 });
  }
  target[leaf] = current + delta;

  const valueJson = JSON.stringify(doc);
  if (Buffer.byteLength(valueJson, 'utf-8') > PLUGIN_STORAGE_MAX_VALUE_BYTES) {
    throw Object.assign(new Error('Value exceeds size limit.'), { statusCode: 413 });
  }

  db.prepare(`
    INSERT INTO plugin_storage (plugin_id, key, value_json)
    VALUES (?, ?, ?)
    ON CONFLICT(plugin_id, key) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at = CURRENT_TIMESTAMP
  `).run(pluginId, key, valueJson);

  return { result: target[leaf], value: doc };
};

fastify.post('/api/plugin/v1/storage/:pluginId/:key/increment', async (request, reply) => {
  const { pluginId, key } = request.params;
  if (!requireStoragePlugin(pluginId, reply)) return;
  if (!validStorageKey(key, reply)) return;

  const { path: incrementPath, delta } = request.body || {};
  if (typeof incrementPath !== 'string' || incrementPath.length === 0) {
    return reply.status(400).send({ error: 'path is required (dot-separated, e.g. "buckets.give").' });
  }
  if (typeof delta !== 'number' || !Number.isFinite(delta)) {
    return reply.status(400).send({ error: 'delta must be a finite number.' });
  }
  const pathSegments = incrementPath.split('.');
  const pathProblem = storagePathProblem(pathSegments);
  if (pathProblem) {
    return reply.status(400).send({ error: pathProblem });
  }

  try {
    // better-sqlite3 is synchronous and this transaction runs in one tick, so
    // concurrent HTTP requests cannot interleave a read-modify-write here.
    const applyIncrement = db.transaction(() => incrementPluginStorage(pluginId, key, pathSegments, delta));
    const { result, value } = applyIncrement();
    // Same in-route bump as PUT, for the same reason.
    const revision = householdChanges.bumpPlugin(pluginId);
    return { success: true, result, value, revision };
  } catch (error) {
    if (error.statusCode) {
      return reply.status(error.statusCode).send({ error: error.message });
    }
    console.error('Plugin storage increment error:', error);
    return reply.status(500).send({ error: 'Failed to apply increment.' });
  }
});

// --- Plugin Platform v1 API: settings (issue #105 Phase 2, capability d) ---
// Values for the settings a plugin declared in its manifest. Each key lives at
// exactly one scope: 'household' (default; global `settings` table under
// plugin:<id>:settings) or 'device' (per-device blob under
// device_settings_json.pluginPlatformSettings[<id>]). GET returns the merged
// effective values: manifest default <- stored value for the key's scope.

function requireManifestPlugin(pluginId, reply) {
  const row = db.prepare('SELECT manifest_json FROM plugins WHERE plugin_id = ?').get(pluginId);
  if (!row) {
    reply.status(403).send({ error: `Unknown plugin id "${pluginId}".` });
    return null;
  }
  return parseJsonObject(row.manifest_json, {});
}

function pluginHouseholdSettingsKey(pluginId) {
  return `plugin:${pluginId}:settings`;
}

function readHouseholdPluginSettings(pluginId) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(pluginHouseholdSettingsKey(pluginId));
  return parseJsonObject(row?.value, {});
}

function readDevicePluginSettings(pluginId, deviceName) {
  const row = db.prepare('SELECT device_settings_json FROM devices WHERE name = ?').get(deviceName);
  const deviceSettings = parseJsonObject(row?.device_settings_json, {});
  const platformSettings = deviceSettings.pluginPlatformSettings;
  const values = platformSettings && typeof platformSettings === 'object' && !Array.isArray(platformSettings)
    ? platformSettings[pluginId]
    : undefined;
  return values && typeof values === 'object' && !Array.isArray(values) ? values : {};
}

// Returns a problem string or null.
function validatePluginSettingValue(setting, value) {
  switch (setting.type) {
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'must be a finite number';
      if (typeof setting.min === 'number' && value < setting.min) return `must be >= ${setting.min}`;
      if (typeof setting.max === 'number' && value > setting.max) return `must be <= ${setting.max}`;
      return null;
    case 'string':
      if (typeof value !== 'string') return 'must be a string';
      if (value.length > 1024) return 'must be at most 1024 characters';
      return null;
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be a boolean';
    case 'select':
      if (typeof value !== 'string') return 'must be a string';
      if (Array.isArray(setting.options) && !setting.options.includes(value)) {
        return `must be one of: ${setting.options.join(', ')}`;
      }
      return null;
    default:
      return 'has an unsupported type';
  }
}

// The single source of truth for effective setting values (manifest default <-
// stored value at the key's scope). Used by the GET route AND the declarative
// reaction executor so the two can never drift.
function resolveEffectiveSettings(pluginId, manifest, deviceName = null) {
  const declared = Array.isArray(manifest.settings) ? manifest.settings : [];
  const household = readHouseholdPluginSettings(pluginId);
  const deviceValues = deviceName ? readDevicePluginSettings(pluginId, deviceName) : {};

  const merged = {};
  for (const setting of declared) {
    const stored = setting.scope === 'device' ? deviceValues[setting.key] : household[setting.key];
    const value = stored !== undefined ? stored : setting.default;
    merged[setting.key] = value === undefined ? null : value;
  }
  return merged;
}

fastify.get('/api/plugin/v1/settings/:pluginId', async (request, reply) => {
  const { pluginId } = request.params;
  const manifest = requireManifestPlugin(pluginId, reply);
  if (!manifest) return;

  const deviceName = typeof request.query.device === 'string' && request.query.device ? request.query.device : null;
  return resolveEffectiveSettings(pluginId, manifest, deviceName);
});

fastify.put('/api/plugin/v1/settings/:pluginId', async (request, reply) => {
  const { pluginId } = request.params;
  const manifest = requireManifestPlugin(pluginId, reply);
  if (!manifest) return;

  const body = request.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return reply.status(400).send({ error: 'Body must be an object of { settingKey: value }.' });
  }

  const declared = Array.isArray(manifest.settings) ? manifest.settings : [];
  const declaredByKey = new Map(declared.map((setting) => [setting.key, setting]));
  const deviceName = typeof request.query.device === 'string' && request.query.device ? request.query.device : null;

  const householdUpdates = {};
  const deviceUpdates = {};
  for (const [key, value] of Object.entries(body)) {
    const setting = declaredByKey.get(key);
    if (!setting) {
      return reply.status(400).send({ error: `"${key}" is not declared in the plugin manifest.` });
    }
    const problem = validatePluginSettingValue(setting, value);
    if (problem) {
      return reply.status(400).send({ error: `"${key}" ${problem}.` });
    }
    if (setting.scope === 'device') {
      deviceUpdates[key] = value;
    } else {
      householdUpdates[key] = value;
    }
  }

  if (Object.keys(deviceUpdates).length > 0 && !deviceName) {
    return reply.status(400).send({ error: 'A ?device= query parameter is required to write device-scoped settings.' });
  }

  if (Object.keys(householdUpdates).length > 0) {
    const current = readHouseholdPluginSettings(pluginId);
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
      pluginHouseholdSettingsKey(pluginId),
      JSON.stringify({ ...current, ...householdUpdates })
    );
  }

  if (Object.keys(deviceUpdates).length > 0) {
    db.prepare('INSERT OR IGNORE INTO devices (name, device_settings_json) VALUES (?, ?)').run(deviceName, '{}');
    const row = db.prepare('SELECT device_settings_json FROM devices WHERE name = ?').get(deviceName);
    const deviceSettings = parseJsonObject(row?.device_settings_json, {});
    const platformSettings = (deviceSettings.pluginPlatformSettings && typeof deviceSettings.pluginPlatformSettings === 'object')
      ? deviceSettings.pluginPlatformSettings
      : {};
    platformSettings[pluginId] = { ...(platformSettings[pluginId] || {}), ...deviceUpdates };
    deviceSettings.pluginPlatformSettings = platformSettings;
    db.prepare('UPDATE devices SET device_settings_json = ?, updateTime = CURRENT_TIMESTAMP WHERE name = ?').run(
      JSON.stringify(deviceSettings),
      deviceName
    );
  }

  return { success: true };
});

// --- Plugin Platform v1 API: event stream (issue #105 Phase 3, capability b) ---
// One SSE connection per dashboard; every catalog event is sent as a `data:`
// message ({ event, payload, emittedAt }) and the client bridge filters per
// plugin against its declared events. Delivery is ephemeral by design (no
// replay) — durable state belongs in plugin storage.
// Each stream holds a subscriber and a heartbeat timer until it closes, so
// the number open at once is capped well above a household's dashboards.
const EVENT_STREAM_MAX = 100;
let openEventStreams = 0;
fastify.get('/api/plugin/v1/events/stream', (request, reply) => {
  if (openEventStreams >= EVENT_STREAM_MAX) {
    return reply.status(503).send({ error: 'Too many open event streams.' });
  }
  openEventStreams += 1;
  reply.hijack();
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    // Tell the Nginx reverse proxy not to buffer the stream.
    'X-Accel-Buffering': 'no',
    // reply.hijack() bypasses @fastify/cors, so mirror its policy (see the
    // cors registration above) or cross-origin EventSources (dev mode) are
    // blocked by the browser. Plugins never reach here: the request policy
    // refuses them the stream.
    ...(isAllowedApiOrigin(request.headers.origin) ? { 'Access-Control-Allow-Origin': request.headers.origin } : {}),
  });
  reply.raw.write(': connected\n\n');

  const unsubscribe = pluginEvents.subscribe((message) => {
    reply.raw.write(`data: ${JSON.stringify(message)}\n\n`);
  });
  // Comment-only heartbeat keeps idle connections alive through proxies.
  const heartbeat = setInterval(() => {
    reply.raw.write(': ping\n\n');
  }, 25000);

  request.raw.once('close', () => {
    openEventStreams -= 1;
    clearInterval(heartbeat);
    unsubscribe();
  });
});

// --- Plugin Platform: declarative reactions (issue #105 Phase 4, Model C) ---
// A manifest may declare reactions — bounded, validated storage increments the
// server executes when a core event fires, e.g. the clam-bucket siphon:
//   { "on": "clam.withdrawn", "action": "increment",
//     "key": "give-pool", "path": "total", "delta": { "setting": "siphonAmount" } }
// This runs at emission, exactly once per event, regardless of how many (or
// zero) dashboards have the plugin mounted — no arbitrary plugin code ever runs
// on the server, only the declared increment. Reaction failures are logged and
// never break the core mutation or other plugins' reactions.

function resolveReactionDelta(deltaSpec, manifest, pluginId, payload) {
  if (typeof deltaSpec === 'number' && Number.isFinite(deltaSpec)) {
    return deltaSpec;
  }
  if (deltaSpec && typeof deltaSpec === 'object') {
    if (typeof deltaSpec.setting === 'string') {
      // Same resolution the settings GET route serves — via the shared helper,
      // so Admin-Panel-visible values and reaction deltas can never disagree.
      const value = resolveEffectiveSettings(pluginId, manifest)[deltaSpec.setting];
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    }
    if (typeof deltaSpec.payload === 'string') {
      const value = payload ? payload[deltaSpec.payload] : undefined;
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    }
  }
  return null;
}

function runDeclarativeReactions(message) {
  // A reaction never fires on a storage change itself: the reaction writes
  // plugin storage, which would emit plugin.storage.changed, which would
  // fire the reaction again — a self-triggering loop (issue #347).
  if (message.event === 'plugin.storage.changed') return;
  try {
    const rows = db.prepare(
      'SELECT plugin_id, manifest_json FROM plugins WHERE plugin_id IS NOT NULL AND manifest_json IS NOT NULL'
    ).all();
    for (const row of rows) {
      const manifest = parseJsonObject(row.manifest_json, {});
      const reactions = Array.isArray(manifest.reactions) ? manifest.reactions : [];
      for (const reaction of reactions) {
        if (reaction.on !== message.event) continue;
        const resolved = resolveReactionDelta(reaction.delta, manifest, row.plugin_id, message.payload);
        if (resolved === null) continue;
        const factor = typeof reaction.factor === 'number' && Number.isFinite(reaction.factor) ? reaction.factor : 1;
        const delta = resolved * factor;
        if (delta === 0) continue;
        try {
          const pathSegments = String(reaction.path).split('.');
          const applyReaction = db.transaction(
            () => incrementPluginStorage(row.plugin_id, reaction.key, pathSegments, delta)
          );
          applyReaction();
          // A server-side storage write moves the plugin's counter exactly
          // like a request write does (issue #347).
          householdChanges.bumpPlugin(row.plugin_id);
        } catch (error) {
          console.error(`Plugin reaction failed (${row.plugin_id} on ${message.event}):`, error.message);
        }
      }
    }
  } catch (error) {
    console.error('Declarative reaction executor failed:', error);
  }
}

// Subscribed at module load, before any SSE connection can attach, so
// reactions run (and storage is up to date) before clients are notified.
pluginEvents.subscribe(runDeclarativeReactions);

// --- Chore notification sound bank ---

// Endpoint: List available sounds (bundled defaults + user uploads)
fastify.get('/api/sounds', async (request, reply) => {
  try {
    await fs.mkdir(SOUNDS_UPLOAD_DIR, { recursive: true });
    const defaults = getDefaultSoundFilenames();
    const files = await fs.readdir(SOUNDS_UPLOAD_DIR);

    return files
      .filter((filename) => ALLOWED_SOUND_EXTENSIONS.has(path.extname(filename).toLowerCase()))
      .sort((a, b) => a.localeCompare(b))
      .map((filename) => ({
        filename,
        name: filename.replace(/\.[^.]+$/, ''),
        url: `/Uploads/sounds/${filename}`,
        isDefault: defaults.has(filename),
      }));
  } catch (error) {
    console.error('Error listing sounds:', error);
    reply.status(500).send({ error: 'Failed to list sounds' });
  }
});

// Endpoint: Upload a custom sound
fastify.post('/api/sounds/upload', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    const data = await request.file();
    if (!data) {
      return reply.status(400).send({ error: 'No file uploaded.' });
    }

    const ext = path.extname(data.filename).toLowerCase();
    if (!ALLOWED_SOUND_EXTENSIONS.has(ext)) {
      return reply.status(400).send({
        error: `Unsupported file type. Allowed: ${Array.from(ALLOWED_SOUND_EXTENSIONS).join(', ')}`,
      });
    }

    await fs.mkdir(SOUNDS_UPLOAD_DIR, { recursive: true });
    const safeName = data.filename.replace(/[^a-zA-Z0-9-._]/g, '_');
    await fs.writeFile(path.join(SOUNDS_UPLOAD_DIR, safeName), await data.toBuffer());

    return {
      success: true,
      message: 'Sound uploaded!',
      sound: { filename: safeName, name: safeName.replace(/\.[^.]+$/, ''), url: `/Uploads/sounds/${safeName}`, isDefault: false },
    };
  } catch (error) {
    console.error('Error uploading sound:', error);
    reply.status(500).send({ error: 'Failed to upload sound.' });
  }
});

// Endpoint: Delete an uploaded sound (bundled defaults are protected)
fastify.delete('/api/sounds/:filename', async (request, reply) => {
  if (demoBlocked(reply)) return;
  const { filename } = request.params;
  try {
    if (getDefaultSoundFilenames().has(filename)) {
      return reply.status(400).send({ error: 'Default sounds cannot be deleted.' });
    }

    await fs.unlink(path.join(SOUNDS_UPLOAD_DIR, filename));
    return { success: true, message: 'Sound deleted.' };
  } catch (error) {
    if (error.code === 'ENOENT') {
      return reply.status(404).send({ error: 'Sound not found.' });
    }
    console.error('Error deleting sound:', error);
    reply.status(500).send({ error: 'Failed to delete sound.' });
  }
});

// Debug endpoint to list installed plugins (DB) and any legacy on-disk files
fastify.get('/api/widgets/debug', async (request, reply) => {
  try {
    const widgetsDir = path.join(__dirname, 'widgets');

    let fileDetails = [];
    try {
      const files = await fs.readdir(widgetsDir);
      for (const file of files) {
        const filePath = path.join(widgetsDir, file);
        try {
          const stats = await fs.stat(filePath);
          fileDetails.push({
            name: file,
            size: stats.size,
            isFile: stats.isFile(),
            modified: stats.mtime
          });
        } catch (err) {
          fileDetails.push({
            name: file,
            error: err.message
          });
        }
      }
    } catch (dirError) {
      fileDetails = [{ error: dirError.message }];
    }

    const plugins = db.prepare(`
      SELECT filename, name, source, original_url, LENGTH(content) AS content_length,
             manifest_json IS NOT NULL AS has_manifest, installed_at, updated_at
      FROM plugins ORDER BY installed_at, filename
    `).all();

    return {
      plugins,
      legacyDirectory: widgetsDir,
      legacyFiles: fileDetails,
      legacyRegistry: await loadWidgetRegistry()
    };
  } catch (error) {
    console.error('Error reading plugin store:', error);
    return { error: error.message };
  }
});

// Browse-time plugin metadata (issue #147).
//
// The repository listing gives a name and a download URL but nothing about what
// a plugin actually does, so the browse view used to synthesise a placeholder
// ("Widget: Bills") that reads like a description and is not one. The real text
// lives in each plugin's own manifest, so fetch the file and parse it.
//
// Two things make that cheap enough to do on every browse:
//
//   * The fetch goes to raw.githubusercontent, which is not the REST API and
//     does not spend the unauthenticated 60-per-hour budget the listing itself
//     costs. Plugins are ~20 KB.
//   * The listing carries a git sha per file, so a parsed manifest can be
//     cached against it and is only ever fetched once per version. An updated
//     plugin gets a new sha and re-fetches on its own.
const pluginMetadataCache = new Map();
const PLUGIN_METADATA_CACHE_MAX = 200;

function cachePluginMetadata(sha, value) {
  if (pluginMetadataCache.size >= PLUGIN_METADATA_CACHE_MAX) {
    // Map keeps insertion order, so the first key is the oldest.
    const oldest = pluginMetadataCache.keys().next().value;
    if (oldest !== undefined) pluginMetadataCache.delete(oldest);
  }
  pluginMetadataCache.set(sha, value);
}

// Returns { description, pluginId } for a remote plugin, or nulls when it has
// no manifest (a legacy widget) or could not be read. Never throws: a plugin
// that fails here should still be listed and installable, just without a
// description.
async function fetchRemotePluginMetadata(downloadUrl, sha, filename) {
  if (sha && pluginMetadataCache.has(sha)) {
    return pluginMetadataCache.get(sha);
  }

  let result = {
    description: null,
    pluginId: null,
    title: null,
    category: null,
    version: null,
    storeNotice: false,
    permissions: [],
    author: resolvePluginAuthor({ manifest: null, filename }),
  };
  try {
    const response = await axios.get(downloadUrl, {
      headers: { 'User-Agent': 'HomeGlow-Server/1.0' },
      timeout: 10000,
      responseType: 'text',
      transformResponse: [(data) => data],
    });
    const { manifest } = extractPluginManifest(String(response.data || ''));
    if (manifest) {
      const description = typeof manifest.description === 'string' ? manifest.description.trim() : '';
      const title = typeof manifest.name === 'string' ? manifest.name.trim() : '';
      const category = typeof manifest.category === 'string' ? manifest.category.trim().toLowerCase() : '';
      result = {
        description: description || null,
        pluginId: typeof manifest.id === 'string' ? manifest.id : null,
        // The manifest's own name ("Family Countdown"); the list shows the
        // file's ("Countdown"), so search matches either.
        title: title || null,
        category: category || null,
        version: typeof manifest.version === 'string' && manifest.version.trim() ? manifest.version.trim() : null,
        // A file only an older HomeGlow should list: "update HomeGlow to see
        // the plugins", left where those versions still look.
        storeNotice: manifest.storeNotice === true,
        // Shown before install (issue #402): what it will ask to have switched on.
        permissions: pluginPermissions.requestedPermissions(manifest),
        author: resolvePluginAuthor({ manifest, filename }),
      };
    }
  } catch (error) {
    console.warn(`Could not read plugin metadata from ${downloadUrl}: ${error.message}`);
  }

  if (sha) cachePluginMetadata(sha, result);
  return result;
}

// The list is read for anyone opening Admin → Plugins (issue #273), and
// GitHub allows an unsigned server 60 calls an hour, two per listing: kept
// ten minutes. Refresh (?refresh=1) reads it afresh. What counts as a plugin,
// and its preview image, is utils/pluginStoreListing.js.
const PLUGIN_STORE_TTL_MS = 10 * 60 * 1000;
let pluginStoreListing = null; // { at, widgets }

// Endpoint: List available widgets from GitHub repository
fastify.get('/api/widgets/github', async (request, reply) => {
  const fresh = request.query?.refresh === '1' || request.query?.refresh === 'true';
  if (!fresh && pluginStoreListing && Date.now() - pluginStoreListing.at < PLUGIN_STORE_TTL_MS) {
    return pluginStoreListing.widgets;
  }
  try {
    console.log('Fetching widgets from GitHub repository...');

    // Every file is read at one commit, never at HEAD, as themes are:
    // raw.githubusercontent.com caches HEAD for five minutes, so right after a
    // merge it serves the old file under the new sha, and the old file would
    // be listed (its version cached under the new sha) and installed as the
    // new one, never "Up to date" (issue #273).
    const { data: head } = await axios.get(`${GITHUB_API_BASE}/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/commits/HEAD`, {
      headers: { 'Accept': 'application/vnd.github.v3+json', 'User-Agent': 'HomeGlow-Server/1.0' },
      timeout: 10000
    });
    const ref = head?.sha;
    if (typeof ref !== 'string' || !/^[0-9a-f]{40}$/.test(ref)) throw new Error('GitHub gave no commit for HEAD');
    const pinned = (filePath) => `https://raw.githubusercontent.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/${ref}/${filePath.split('/').map(encodeURIComponent).join('/')}`;

    // The whole repository in one call, so plugins can sit in folders
    // (household/Vacuum/Vacuum.html) without a call per folder.
    const { data: tree } = await axios.get(`${GITHUB_API_BASE}/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/git/trees/${ref}?recursive=1`, {
      headers: { 'Accept': 'application/vnd.github.v3+json', 'User-Agent': 'HomeGlow-Server/1.0' },
      timeout: 10000
    });
    if (tree?.truncated) console.warn('The plugin repository tree was truncated by GitHub; listing what came back.');
    const listed = listPluginsFromTree(tree?.tree, pinned);

    // Read each plugin's manifest for its real description. allSettled so one
    // unreadable file cannot fail the whole listing — it just lists without a
    // description. Cached by sha, so this is a one-time cost per plugin version.
    await Promise.allSettled(listed.map(async (widget) => {
      const meta = await fetchRemotePluginMetadata(widget.download_url, widget.sha, widget.filename);
      widget.description = meta.description;
      widget.author = meta.author;
      widget.title = meta.title;
      widget.category = meta.category;
      widget.version = meta.version;
      widget.storeNotice = meta.storeNotice;
      widget.permissions = Array.isArray(meta.permissions) ? meta.permissions : [];
      if (meta.pluginId) widget.pluginId = meta.pluginId;
    }));
    // A notice kept at the root for older HomeGlow ("update to see the
    // plugins") is not a plugin to offer here.
    const widgets = listed.filter((widget) => !widget.storeNotice);
    widgets.forEach((widget) => { delete widget.storeNotice; });

    console.log(`Found ${widgets.length} widgets in GitHub repository`);
    pluginStoreListing = { at: Date.now(), widgets };
    return widgets;

  } catch (error) {
    console.error('Error fetching GitHub widgets:', error);
    // GitHub unreachable or out of calls: the last list is better than none.
    if (pluginStoreListing) return pluginStoreListing.widgets;
    if (error.response) {
      return reply.status(error.response.status).send({
        error: `GitHub API error: ${error.response.status} ${error.response.statusText}`,
        details: error.response.data
      });
    }
    return reply.status(500).send({
      error: 'Failed to fetch widgets from GitHub repository',
      details: error.message
    });
  }
});

// Endpoint: Install a widget from GitHub repository
// Not demo-blocked — see the widget upload endpoint.
fastify.post('/api/widgets/github/install', async (request, reply) => {
  try {
    const { download_url, filename, name } = request.body;

    if (!download_url || !filename) {
      return reply.status(400).send({ error: 'download_url and filename are required' });
    }
    // Only a file in the plugin repository, as the listing gives it: the
    // server fetches this address, so it must not be one a caller chooses.
    const downloadUrl = pluginRepositoryFileUrl(download_url);
    if (!downloadUrl) {
      return reply.status(400).send({ error: `download_url must be a file in ${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME} on raw.githubusercontent.com` });
    }

    console.log(`Installing widget ${filename} from GitHub...`);

    // Download the widget file
    const response = await axios.get(downloadUrl, {
      headers: {
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'User-Agent': 'HomeGlow-Server/1.0'
      },
      timeout: 15000,
      maxRedirects: 0,
    });

    // Sanitize filename
    const sanitizedFilename = filename.replace(/[^a-zA-Z0-9-._]/g, '_');
    const content = typeof response.data === 'string' ? response.data : String(response.data);

    // Reinstalling refreshes the content in place; provenance is kept so a
    // future "update available" check knows where the plugin came from.
    const result = installPluginRow({
      filename: sanitizedFilename,
      fallbackName: name || sanitizedFilename.replace('.html', ''),
      content,
      source: 'github',
      originalUrl: downloadUrl,
    });
    if (result.error) {
      return reply.status(result.status).send({ error: result.error });
    }

    haPanels.refreshWatched();

    console.log(`Successfully installed widget: ${sanitizedFilename}`);
    return {
      success: true,
      message: 'Widget installed successfully!',
      widget: sanitizedFilename
    };

  } catch (error) {
    console.error('Error installing GitHub widget:', error);
    if (error.response) {
      return reply.status(502).send({
        error: `Failed to download widget: GitHub answered ${error.response.status} ${error.response.statusText}`,
      });
    }
    return reply.status(500).send({ error: 'Failed to install widget from GitHub' });
  }
});

// Initialize database. Demo mode uses an in-memory database so all data is
// discarded when the container stops.
const dbPath = DEMO_MODE ? ':memory:' : resolveDbPath();
console.log('Database path:', dbPath);
let db; // Declare db variable outside to hold the single instance

async function ConnectOrCreateDb() {
  try {
    if (dbPath !== ':memory:') {
      await fs.mkdir(path.dirname(dbPath), { recursive: true });
      await fs.chmod(path.dirname(dbPath), 0o777);
    }

    // Statement tracing is attached only when the level would emit it. Passing
    // `verbose` at all makes better-sqlite3 expand every statement's bound
    // parameters into a string, so leaving it on and filtering downstream would
    // still pay the cost -- and still put calendar titles, locations and the
    // whole raw upstream payload into the log on the way past.
    const newDb = isSqlTraceEnabled(LOG_LEVEL)
      ? new Database(dbPath, { verbose: (sql) => fastify.log.debug({ sql }, 'sqlite statement') })
      : new Database(dbPath);
    newDb.pragma('foreign_keys = ON');
    // WAL lets readers proceed while a writer is active (better-sqlite3 is still
    // single-threaded, but this avoids POSIX lock stalls across connections).
    if (dbPath !== ':memory:') {
      newDb.pragma('journal_mode = WAL');
    }
    return newDb;
  } catch (error) {
    console.error('Failed to connect or create database:', error);
    throw error;
  }
}

function doesTableExist(tableName) {
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return !!table;
}

async function runLegacyMigrations() {
  await initializeDatabase(db);
  await migrateChoresDatabase(db, getTodayLocalDateString);
  await migrateClamsToHistory(db, getTodayLocalDateString);
  await migrateChoreHistoryTitle(db);
  await migrateToDurationField(db);
}

function getCurrentSchemaVersion() {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SYSTEM_SCHEMA_ID_KEY);
  return row ? parseInt(row.value, 10) || 0 : 0;
}

let isFreshInstall = false;

function runSchemaMigrationModule(migration) {
  globalThis.__HOMEGLOW_SCHEMA_MIGRATION_CONTEXT = {
    db,
    schemaIdKey: SYSTEM_SCHEMA_ID_KEY,
    targetSchemaId: migration.schemaId,
    // Set when this boot created the database, so a migration can tell a
    // brand-new install from an upgrade.
    freshInstall: isFreshInstall,
    envTimezone: ENV_TIMEZONE,
  };

  try {
    delete require.cache[require.resolve(migration.migrationPath)];
    require(migration.migrationPath);
  } finally {
    delete globalThis.__HOMEGLOW_SCHEMA_MIGRATION_CONTEXT;
  }
}

async function applySchemaMigrations(currentSchemaId) {
  const pendingMigrations = schemaMigrations
    .filter(migration => migration.schemaId > currentSchemaId)
    .sort((a, b) => a.schemaId - b.schemaId);

  if (pendingMigrations.length === 0) {
    console.log(`No pending schema migrations. Current schema ID: ${currentSchemaId}`);
    return;
  }

  for (const migration of pendingMigrations) {
    console.log(`Running schema migration path ${migration.migrationPath} (target schema ID: ${migration.schemaId})`);
    runSchemaMigrationModule(migration);
  }
}

// Sticky schedules (until-completed, once-completed, any-day) are never shown
// on the dashboard themselves: on a day one fires it gets a visible one-time
// child, and that is what appears and is completed. This creates today's
// child for each sticky parent that fires on `today` and has no open child
// yet, and returns the children it created.
//
// An any-day parent "fires" on any day of a period that isn't done yet, so
// one set up mid-week shows at once, and a weekly one done on Wednesday
// doesn't come back until Sunday. Its child is due by the period's last day
// (services/anyDayChores.js).
//
// The nightly job runs it for every schedule. Creating or editing a schedule
// runs it for that one (`scheduleIds`), so a chore set up during the day
// appears at once rather than at midnight, or, for one that fires only on
// some days, not until the next of them (issue #256). The "no open child"
// test is what keeps the two from making the same chore twice: a child stays
// visible until the nightly cleanup, completed or not.
function spawnStickyChildren(today, scheduleIds = null) {
  if (Array.isArray(scheduleIds) && scheduleIds.length === 0) return [];
  const onlyThese = Array.isArray(scheduleIds) ? `AND cs.id IN (${scheduleIds.map(() => '?').join(',')})` : '';
  const stickyParentSchedules = db.prepare(`
    SELECT cs.id, cs.chore_id, cs.user_id, cs.crontab, cs.duration, cs.interval,
           cs.created_at, cs.due_date, cs.due_time, cs.sound_enabled, cs.sound, cs.reminder_interval_minutes,
           cs.expire_minutes, cs.week_interval, cs.week_anchor
    FROM chore_schedules cs
    WHERE cs.crontab IS NOT NULL
      AND cs.duration IN ('until-completed', 'once-completed', 'any-day')
      AND cs.visible = 1
      ${onlyThese}
      AND NOT EXISTS (
        SELECT 1 FROM chore_schedules child
        WHERE child.crontab IS NULL
          AND child.visible = 1
          AND (
            child.parent_schedule_id = cs.id
            OR (
              child.parent_schedule_id IS NULL
              AND child.chore_id = cs.chore_id
              AND (
                (child.user_id = cs.user_id)
                OR (child.user_id IS NULL AND cs.user_id IS NULL)
              )
            )
          )
      )
  `).all(...(Array.isArray(scheduleIds) ? scheduleIds : []));

  // Done this period: a completion on this any-day parent or one of its
  // cards. A cleared card's rows are moved to the parent (nightly cleanup).
  const doneThisPeriod = db.prepare(`
    SELECT 1 FROM chore_history ch
    JOIN chore_schedules s ON s.id = ch.chore_schedule_id
    WHERE (s.id = ? OR s.parent_schedule_id = ?)
      AND ch.kind = 'completion'
      AND ch.date BETWEEN ? AND ?
    LIMIT 1
  `);

  const created = [];
  for (const schedule of stickyParentSchedules) {
    const period = schedule.duration === anyDayChores.ANY_DAY
      ? anyDayChores.periodOfSchedule(today, schedule)
      : null;
    let firesToday;
    try {
      firesToday = period
        ? !doneThisPeriod.get(schedule.id, schedule.id, period.start, today)
        : scheduleFiresOnDate(schedule, today);
    } catch (parseError) {
      console.warn(`Skipping sticky schedule ${schedule.id} due to invalid crontab: ${schedule.crontab}`);
      continue;
    }
    if (!firesToday) continue;

    const dueDateOffset = calculateDateOffsetDays(schedule.created_at, schedule.due_date);
    const childDueDate = period
      ? period.end
      : dueDateOffset === null
        ? (schedule.due_date || null)
        : addDaysToDateOnly(today, dueDateOffset);

    created.push(db.prepare(`
      INSERT INTO chore_schedules (
        chore_id, user_id, crontab, duration, visible, parent_schedule_id,
        due_date, due_time, sound_enabled, sound, reminder_interval_minutes, expire_minutes
      )
      VALUES (?, ?, NULL, 'day-of', 1, ?, ?, ?, ?, ?, ?, ?)
      RETURNING *
    `).get(
      schedule.chore_id,
      schedule.user_id,
      schedule.id,
      childDueDate,
      schedule.due_time || null,
      schedule.sound_enabled ? 1 : 0,
      schedule.sound || null,
      schedule.reminder_interval_minutes || null,
      schedule.due_time ? schedule.expire_minutes ?? null : null
    ));
  }
  return created;
}

// An any-day chore's open card is due by its period's last day, which means
// nothing once the schedule is something else or gone: left alone it would
// count as due every day, holding back the daily bonus and logging misses.
// This takes away the not-yet-done cards of `parentId`; their history stays
// with the parent. A done one goes at the nightly cleanup as usual.
function dropOpenAnyDayCards(parentId) {
  const cards = db.prepare(`
    SELECT id FROM chore_schedules c
    WHERE c.parent_schedule_id = ? AND c.crontab IS NULL
      AND NOT EXISTS (SELECT 1 FROM chore_history h WHERE h.chore_schedule_id = c.id AND h.kind = 'completion')
  `).all(parentId);
  const keepHistory = db.prepare('UPDATE OR IGNORE chore_history SET chore_schedule_id = ? WHERE chore_schedule_id = ?');
  const remove = db.prepare('DELETE FROM chore_schedules WHERE id = ?');
  for (const card of cards) {
    keepHistory.run(parentId, card.id);
    remove.run(card.id);
  }
  return cards.length;
}

async function dailyBackgroundProcessing() {
  try {
    console.log('=== Starting daily background processing ===');
    let results = {};
    const today = getTodayLocalDateString();

    // Missed-chore logging (issue #72): record yesterday's due-but-uncompleted
    // regular chores BEFORE any pruning below deletes their schedules. Runs
    // first, in its own try/catch — metrics capture must never block the rest
    // of the nightly housekeeping. Idempotent via the partial unique index on
    // (user_id, chore_schedule_id, date) WHERE kind='missed', so the midnight
    // cron and the manual /api/system/backgroundTasks trigger can both run.
    // Vacation mode (issue #121) pauses this entirely: days off must not count
    // against completion rates or streaks.
    try {
      const missedDate = addDaysToDateOnly(today, -1);
      if (isVacationActiveOn(missedDate)) {
        console.log(`Vacation mode active for ${missedDate} — skipping missed-chore logging`);
        results = { ...results, missedLoggedCount: 0, missedSkippedForVacation: true };
      } else {
        const endOfMissedDay = parseDateOnlyToLocalDate(missedDate);
        endOfMissedDay.setHours(23, 59, 59, 999);

        const insertMissed = db.prepare(
          "INSERT OR IGNORE INTO chore_history (user_id, chore_schedule_id, date, clam_value, title, kind) VALUES (?, ?, ?, 0, ?, 'missed')"
        );

        let missedLoggedCount = 0;
        const missedRows = [];
        const allUsers = db.prepare('SELECT id FROM users WHERE id != 0').all();
        for (const user of allUsers) {
          const dueChores = getTodaysRegularChoresForUser(user.id, missedDate, endOfMissedDay);
          for (const schedule of dueChores) {
            if (schedule.completed_today) continue;
            const info = insertMissed.run(user.id, schedule.id, missedDate, schedule.title);
            if (info.changes > 0) {
              missedLoggedCount++;
              missedRows.push({ userId: user.id, scheduleId: schedule.id, title: schedule.title, date: missedDate });
            }
          }
        }
        console.log(`Logged ${missedLoggedCount} missed chore(s) for ${missedDate}`);
        results = { ...results, missedLoggedCount, missedChores: missedRows };
      }
    } catch (missedError) {
      console.error('Missed-chore logging failed (continuing with housekeeping):', missedError);
      results = { ...results, missedLoggedCount: 0, missedLoggingError: missedError.message };
    }

    // We want to delete schedules that are completed and will never run again to avoid clutter.
    // kind = 'completion' is load-bearing (issue #72): a 'missed' row must not
    // make an UNcompleted one-time chore look completed and get it pruned.
    // A schedule that repeated before it was made one-time counts only the
    // completions logged since (one_time_after_history_id): it still holds
    // its own, and its cards', from before, and those don't mean the one-time
    // chore is done.
    //
    // An any-day chore's card goes once its period is over, done or not: the
    // next period starts fresh, and an undone one was logged as one miss on
    // its last day, above (services/anyDayChores.js).
    const schedulesToPrune = db.prepare(`
      SELECT cs.id, cs.chore_id, cs.user_id, cs.parent_schedule_id, cs.split_user_ids, cs.one_time_after_history_id, c.title,
        (ps.duration = 'any-day' AND cs.due_date IS NOT NULL AND cs.due_date < ?) AS any_day_expired
      FROM chore_schedules cs
      JOIN chores c ON cs.chore_id = c.id
      LEFT JOIN chore_schedules ps ON ps.id = cs.parent_schedule_id
      WHERE cs.crontab IS NULL
        AND cs.visible = 1
        AND (
          EXISTS (
            SELECT 1 FROM chore_history ch
            WHERE ch.chore_schedule_id = cs.id
              AND ch.kind = 'completion'
              AND (cs.one_time_after_history_id IS NULL OR ch.id > cs.one_time_after_history_id)
          )
          OR (ps.duration = 'any-day' AND cs.due_date IS NOT NULL AND cs.due_date < ?)
        )
    `).all(today, today).filter((schedule) => {
      // An expired any-day card goes at the end of its period whether or
      // not its split is finished (issue #407 follow-up): the period is
      // over, so the open shares end with it — a ticked share stays
      // earned in history, and the next period starts fresh. A split
      // that is only done, not expired, still waits for every share, as
      // below.
      if (schedule.any_day_expired) return true;
      // A split schedule is done only when every person in the split has
      // ticked their share: one person's completion must not prune the
      // schedule out from under the others (issue #407). A partially done
      // split is left for the split return below, which keeps it split
      // while a share is still open; a fully done one is pruned here
      // like any completed one-time chore.
      const ids = parseSplitUserIds(schedule.split_user_ids);
      if (ids === null) return true;
      const completed = new Set(db.prepare(`
        SELECT user_id FROM chore_history
        WHERE chore_schedule_id = ? AND kind = 'completion'
          AND (? IS NULL OR id > ?)
      `).all(schedule.id, schedule.one_time_after_history_id, schedule.one_time_after_history_id).map((row) => row.user_id));
      return ids.every((id) => completed.has(id));
    });
    console.log(`Found ${schedulesToPrune.length} completed one-time chores to prune`);

    // A sticky chore's card keeps its history with the chore: the rows move
    // to the schedule it came from before it goes, rather than losing their
    // schedule (and so their chore) to ON DELETE SET NULL. The board's week
    // calendar and the card's last-7-days row read them by chore.
    const keepHistory = db.prepare('UPDATE OR IGNORE chore_history SET chore_schedule_id = ? WHERE chore_schedule_id = ?');

    let prunedScheduleCount = 0;
    for (const schedule of schedulesToPrune) {
      if (schedule.parent_schedule_id) keepHistory.run(schedule.parent_schedule_id, schedule.id);
      db.prepare('DELETE FROM chore_schedules WHERE id = ?').run(schedule.id);
      console.log(`Pruned schedule ID ${schedule.id}: "${schedule.title}" (user_id: ${schedule.user_id})`);
      prunedScheduleCount++;
    }
    results = {
      ...results,
      prunedSchedulesCount: prunedScheduleCount,
      prunedSchedules: schedulesToPrune,
    }

    // A finished one-time chore takes its definition with it, so the chore
    // list doesn't fill with chores that were done once (#41). Only those:
    // a chore whose last schedule was pruned just now, above. A chore with no
    // schedules is otherwise ordinary (made and not scheduled yet, or its
    // schedule deleted), and some are used without one: a follow-up
    // target, handed out by its rule, and a routine's chore, whose schedules
    // come and go with calendar events. Deleting a routine's chore deletes
    // the routine (ON DELETE CASCADE), and a follow-up target its rule, so
    // neither is pruned even after its one-time card was.
    const prunedChoreIds = [...new Set(schedulesToPrune.map((schedule) => schedule.chore_id))];
    const choresToPrune = prunedChoreIds.length === 0 ? [] : db.prepare(`
      SELECT c.id, c.title
      FROM chores c
      WHERE c.id IN (${prunedChoreIds.map(() => '?').join(',')})
        AND NOT EXISTS (SELECT 1 FROM chore_schedules cs WHERE cs.chore_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM chore_followups f WHERE f.followup_chore_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM routines r WHERE r.chore_id = c.id);
    `).all(...prunedChoreIds);
    console.log(`Found ${choresToPrune.length} finished one-time chores to prune`);

    let prunedChoreCount = 0;
    for (const chore of choresToPrune) {
      db.prepare('DELETE FROM chores WHERE id = ?').run(chore.id);
      console.log(`Pruned chore ID ${chore.id}: "${chore.title}"`);
      prunedChoreCount++;
    }
    results = {
      ...results,
      prunedChoresCount: prunedChoreCount,
      prunedChores: choresToPrune,
    }

    // bonus chores that persist from day to day should reset to unassigned.
    // A card from someone's own schedule stays theirs, clams or not: an
    // any-day one is open all period, and its person is part of it.
    // Clearing pool_claimed_on matters too: a claimed card that is reset
    // here and later assigned to someone as a daily chore must not be
    // mistaken for a claim by the recurring return below (issue #386).
    const choresToReset = db.prepare(`
      SELECT cs.id,
        cs.user_id,
        c.title
      FROM chore_schedules cs
      JOIN chores c ON cs.chore_id = c.id
      LEFT JOIN chore_schedules ps ON ps.id = cs.parent_schedule_id
      WHERE cs.crontab IS NULL
        AND cs.visible = 1
        AND cs.user_id IS NOT NULL
        AND c.clam_value > 0
        AND ps.user_id IS NULL;
    `).all();
    console.log(`Found ${choresToReset.length} bonus chores to reset`);
    let resetScheduleCount = 0;
    for (const schedule of choresToReset) {
      db.prepare('UPDATE chore_schedules set user_id = NULL, pool_claimed_on = NULL WHERE id = ?').run(schedule.id);
      console.log(`Reset schedule ID ${schedule.id}: "${schedule.title}" (user_id: ${schedule.user_id})`);
      resetScheduleCount++;
    }
    results = {
      ...results,
      resetSchedulesCount: resetScheduleCount,
      resetSchedules: choresToReset,
    }

    // A recurring bonus chore claimed from the pool returns to it every
    // night, done or not — the same as the one-time reset above, and the
    // docs say bonus chores "reset to unassigned each night". Only a
    // claim carries the marker (pool_claimed_on, set by the claim route),
    // so a recurring chore a parent assigned stays theirs overnight, clams
    // or not. The marker is cleared on return, so a night the job misses
    // (the server was off) cannot strand the claim: it is still marked,
    // and the next run returns it.
    const claimedBonusSchedules = db.prepare(`
      SELECT cs.id,
        cs.user_id,
        c.title
      FROM chore_schedules cs
      JOIN chores c ON cs.chore_id = c.id
      WHERE cs.crontab IS NOT NULL
        AND cs.visible = 1
        AND cs.user_id IS NOT NULL
        AND c.clam_value > 0
        AND cs.pool_claimed_on IS NOT NULL;
    `).all();
    console.log(`Found ${claimedBonusSchedules.length} claimed recurring bonus chores to return to the pool`);
    let returnedBonusCount = 0;
    for (const schedule of claimedBonusSchedules) {
      db.prepare('UPDATE chore_schedules set user_id = NULL, pool_claimed_on = NULL WHERE id = ?').run(schedule.id);
      console.log(`Returned schedule ID ${schedule.id}: "${schedule.title}" to the bonus pool (user_id: ${schedule.user_id})`);
      returnedBonusCount++;
    }
    results = {
      ...results,
      returnedBonusSchedulesCount: returnedBonusCount,
      returnedBonusSchedules: claimedBonusSchedules,
    }

    // A split bonus chore returns to one chore in the pool every night.
    // It is unassigned (user_id NULL), so neither of the returns above
    // catches it: the split is what marks it, so the split is cleared
    // here along with the claim marker. A share already ticked today
    // stays earned — only the open split is cleared, never the history.
    // A half-done ONE-TIME split does not return (issue #407): while any
    // share is ticked and another is still open, clearing the split
    // would put the whole chore back in the pool, and the next night the
    // prune would take it as "done" on the one ticked share. It stays
    // split until every share is ticked, when the prune takes it as it
    // already does; untouched, it returns like any other split. An
    // expired any-day card never reaches here: the prune above takes it
    // first, split or not, so its period can end. A
    // recurring split still returns every night — tomorrow is a new day
    // of the chore, worth its full Stars again.
    const splitBonusSchedules = db.prepare(`
      SELECT cs.id,
        cs.crontab,
        cs.split_user_ids,
        cs.pool_claimed_on,
        c.title
      FROM chore_schedules cs
      JOIN chores c ON cs.chore_id = c.id
      WHERE cs.visible = 1
        AND c.clam_value > 0
        AND cs.pool_claimed_on IS NOT NULL
        AND cs.split_user_ids IS NOT NULL;
    `).all();
    console.log(`Found ${splitBonusSchedules.length} split bonus chores to return to the pool`);
    let returnedSplitCount = 0;
    const returnedSplitSchedules = [];
    for (const schedule of splitBonusSchedules) {
      if (!schedule.crontab && splitHasTickedShare(schedule)) {
        console.log(`Keeping split schedule ID ${schedule.id}: "${schedule.title}" with the split — a share is ticked and another is still open`);
        continue;
      }
      db.prepare('UPDATE chore_schedules SET split_user_ids = NULL, split_shares = NULL, pool_claimed_on = NULL WHERE id = ?').run(schedule.id);
      console.log(`Returned schedule ID ${schedule.id}: "${schedule.title}" to the bonus pool (split cleared)`);
      returnedSplitCount++;
      returnedSplitSchedules.push(schedule);
    }
    results = {
      ...results,
      returnedSplitSchedulesCount: returnedSplitCount,
      returnedSplitSchedules,
    }

    // Sticky schedules: today's one-time child for each until-completed and
    // once-completed parent that fires today and has none open yet.
    const triggeredSchedules = spawnStickyChildren(today);
    console.log(`Created ${triggeredSchedules.length} sticky chore(s) for today`);
    const stickySchedulesCreated = triggeredSchedules.length;
    results = {
      ...results,
      triggeredSchedulesCount: stickySchedulesCreated,
      triggeredSchedules: triggeredSchedules,
    }


    console.log(`=== Daily background processing completed ===`);
    console.log(`  - Day-of schedules pruned: ${prunedScheduleCount}`);
    console.log(`  - Orphaned chores deleted: ${prunedChoreCount}`);
    console.log(`  - Bonus chores reset: ${resetScheduleCount}`);
    console.log(`  - Claimed recurring bonus chores returned to pool: ${returnedBonusCount}`);
    console.log(`  - Sticky chores triggered: ${stickySchedulesCreated}`);
    try {
      routines.nightly();
    } catch (error) {
      console.error('Routines nightly tidy failed:', error);
    }
    console.log(`Total: ${prunedScheduleCount + prunedChoreCount + resetScheduleCount + returnedBonusCount} operations performed`);
    // Written without a request, so the displays are told here.
    householdChanges.bump('chores', 'users');
    return results;
  } catch (error) {
    console.error('Error during daily background processing:', error);
    throw error;
  }
}

let nightlyCronTask = null;

function startNightlyCronJob() {
  // Rescheduled when the time zone changes, so drop any earlier schedule
  // rather than end up running at two different midnights.
  if (nightlyCronTask) nightlyCronTask.stop();
  nightlyCronTask = cron.schedule('0 0 * * *', async () => {
    console.log('Running daily background processing at midnight');
    await dailyBackgroundProcessing();
  }, {
    timezone: APP_TIMEZONE
  });
  console.log(`Daily background processing cron job scheduled for midnight (${APP_TIMEZONE})`);
}

// Put the server on the zone a saved setting and TZ resolve to. Node rereads
// process.env.TZ on assignment, so Date's local time follows immediately; the
// midnight job is rescheduled explicitly because node-cron captured the old
// zone when it was created.
function applyAppTimezone(saved) {
  const previous = APP_TIMEZONE;
  APP_TIMEZONE_STATE = appTimezone.resolveAppTimezone({ saved, env: ENV_TIMEZONE, host: HOST_TIMEZONE });
  APP_TIMEZONE = APP_TIMEZONE_STATE.timezone;
  process.env.TZ = APP_TIMEZONE;
  if (APP_TIMEZONE !== previous) {
    console.log(`Time zone set to ${APP_TIMEZONE} (from ${APP_TIMEZONE_STATE.source}; was ${previous})`);
    if (nightlyCronTask) startNightlyCronJob();
    // All-day events are cached as the old zone's midnights; a sync rewrites
    // them for the new one, so their dates don't drift until the next cycle.
    if (calendarSyncService) calendarSyncService.syncAllSources().catch(() => { });
  }
}

function readSavedTimezone() {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(appTimezone.SETTING_KEY);
  return row ? row.value : null;
}

function parseJsonObject(value, fallback = {}) {
  if (!value) return fallback;
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Ignore malformed JSON and fall back.
  }
  return fallback;
}

function parseTabConfigJson(configJson) {
  return parseJsonObject(configJson, {});
}

function getDeviceUpdateTimeMs(deviceName) {
  const row = db.prepare('SELECT updateTime FROM devices WHERE name = ?').get(deviceName);
  return sqliteUtcToMs(row?.updateTime);
}

function sendJsonWithConditionalCache(request, reply, payload, lastModifiedMs = null) {
  const serialized = JSON.stringify(payload);
  const etag = `W/"${crypto.createHash('sha1').update(serialized).digest('hex')}"`;
  reply.header('ETag', etag);
  // Without this, browsers cache heuristically off Last-Modified (Chrome: 10% of
  // its age), so a device idle for a week reads a stale copy for hours after an
  // edit. no-cache forces a revalidation, which the ETag keeps to a 304.
  reply.header('Cache-Control', 'no-cache');

  if (lastModifiedMs) {
    reply.header('Last-Modified', new Date(lastModifiedMs).toUTCString());
  }

  const ifNoneMatch = request.headers['if-none-match'];
  if (ifNoneMatch && ifNoneMatch === etag) {
    return reply.code(304).send();
  }

  // Use ETag validators only. Last-Modified has second-level precision and can
  // incorrectly produce 304 responses when multiple writes happen within a second.

  return reply.send(payload);
}

const stackEntries = require('./utils/stackEntries');
// A Stack's widgets as this display saved them (utils/stackEntries.js).
function savedStackMembers(deviceName, stackId) {
  const row = db.prepare('SELECT device_settings_json FROM devices WHERE name = ?').get(deviceName);
  return stackEntries.savedMembers(parseJsonObject(row?.device_settings_json, {}), stackId);
}

function normalizeLayoutFields(layout) {
  if (!layout || typeof layout !== 'object') {
    return {
      layout_x: null,
      layout_y: null,
      layout_w: null,
      layout_h: null,
    };
  }

  const normalize = (value) => {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : null;
  };

  return {
    layout_x: normalize(layout.layout_x),
    layout_y: normalize(layout.layout_y),
    layout_w: normalize(layout.layout_w),
    layout_h: normalize(layout.layout_h),
  };
}

function buildAssignmentId(tabNumber, widgetName) {
  return `${tabNumber}::${widgetName}`;
}

function parseAssignmentId(assignmentId) {
  if (typeof assignmentId !== 'string') return null;
  const delimiterIndex = assignmentId.indexOf('::');
  if (delimiterIndex <= 0) return null;

  const tabNumberRaw = assignmentId.slice(0, delimiterIndex);
  const widgetName = assignmentId.slice(delimiterIndex + 2);
  const tabNumber = Number.parseInt(tabNumberRaw, 10);
  if (!Number.isFinite(tabNumber) || !widgetName) {
    return null;
  }

  return { tabNumber, widgetName };
}

function getTabsForDevice(deviceName) {
  return db
    .prepare('SELECT id, device_name, number, label, icon, show_label, created_at, config_json FROM tabs WHERE device_name = ? ORDER BY number ASC')
    .all(deviceName);
}

function getTabByNumber(deviceName, tabNumber) {
  return db
    .prepare('SELECT id, device_name, number, label, icon, show_label, created_at, config_json FROM tabs WHERE device_name = ? AND number = ?')
    .get(deviceName, tabNumber);
}

function saveTabConfigById(tabId, layoutMap) {
  db.prepare('UPDATE tabs SET config_json = ? WHERE id = ?').run(JSON.stringify(layoutMap), tabId);
}

function listWidgetAssignmentsFromTabLayouts(deviceName) {
  const tabs = getTabsForDevice(deviceName);
  const rows = [];

  tabs.forEach((tab) => {
    const layoutMap = parseTabConfigJson(tab.config_json);
    Object.entries(layoutMap).forEach(([widgetName, layout]) => {
      const normalized = normalizeLayoutFields(layout);
      rows.push({
        id: buildAssignmentId(tab.number, widgetName),
        device_name: deviceName,
        tab_number: tab.number,
        widget_name: widgetName,
        layout_x: normalized.layout_x,
        layout_y: normalized.layout_y,
        layout_w: normalized.layout_w,
        layout_h: normalized.layout_h,
        // Shown inside that Stack on this tab (client/src/utils/widgetStacks.js);
        // its entry, settings and all, stays here.
        ...(typeof layout?.in_stack === 'string' && layout.in_stack ? { in_stack: layout.in_stack } : {}),
      });
    });
  });

  return rows;
}

function ensureHomeTabExists(deviceName) {
  // Insert default home tab if it doesn't exist
  try {
    const homeTab = db.prepare('SELECT id FROM tabs WHERE number = 1 AND device_name = ?').get(deviceName);
    if (!homeTab) {
      db.prepare('INSERT INTO tabs (label, icon, show_label, number, device_name, config_json) VALUES (?, ?, ?, ?, ?, ?)').run('Home', 'home', 1, 1, deviceName, '{}');
      console.log('Default home tab created');
    }
  } catch (error) {
    console.error('Error creating default home tab:', error);
  }
}

function doesDeviceExist(deviceName) {
  const device = db.prepare('SELECT name FROM devices WHERE name = ?').get(deviceName);
  return !!device;
}

function buildDefaultHomeTab(deviceName) {
  // region #98 - expected to get removed in the future (legacy empty-tabs API fallback)
  return {
    id: 1,
    device_name: deviceName,
    number: 1,
    label: 'Home',
    icon: 'home',
    show_label: 1,
    created_at: null,
    config_json: '{}',
  };
  // endRegion #98
}

function ensureDeviceExists(deviceName) {
  db.prepare('INSERT OR IGNORE INTO devices (name, updateTime) VALUES (?, CURRENT_TIMESTAMP)').run(deviceName);
  ensureHomeTabExists(deviceName);
}

function touchDeviceUpdateTime(deviceName) {
  db.prepare('UPDATE devices SET updateTime = CURRENT_TIMESTAMP WHERE name = ?').run(deviceName);
}

// Devices API Endpoints
fastify.get('/api/devices', async (request, reply) => {
  try {
    const devices = db.prepare('SELECT id, name, updateTime FROM devices ORDER BY updateTime DESC').all();
    const notifying = notifier.enabledDeviceIds();
    return devices.map(({ id, ...device }) => {
      const tabs = getTabsForDevice(device.name);
      const widgetCount = tabs.reduce((count, tab) => {
        const layoutMap = parseTabConfigJson(tab.config_json);
        return count + Object.keys(layoutMap).length;
      }, 0);

      return {
        ...device,
        updateTime: sqliteUtcToIso(device.updateTime),
        widgets: widgetCount,
        notifications: notifying.has(id),
      };
    });
  } catch (error) {
    console.error('Error fetching devices:', error);
    reply.status(500).send({ error: 'Failed to fetch devices' });
  }
});

fastify.get('/api/devices/:deviceName/settings', async (request, reply) => {
  const { deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }

  try {
    const row = db.prepare('SELECT device_settings_json FROM devices WHERE name = ?').get(deviceName);
    const lastModifiedMs = getDeviceUpdateTimeMs(deviceName);
    if (!row) {
      return sendJsonWithConditionalCache(request, reply, {}, null);
    }

    return sendJsonWithConditionalCache(request, reply, parseJsonObject(row.device_settings_json, {}), lastModifiedMs);
  } catch (error) {
    console.error('Error fetching device settings:', error);
    reply.status(500).send({ error: 'Failed to fetch device settings' });
  }
});

const upsertDeviceSettings = async (request, reply) => {
  const { deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }

  const incoming = request.body;
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
    return reply.status(400).send({ error: 'Request body must be a JSON object' });
  }

  try {
    ensureDeviceExists(deviceName);
    const row = db.prepare('SELECT device_settings_json FROM devices WHERE name = ?').get(deviceName);
    const existingSettings = parseJsonObject(row?.device_settings_json, {});
    // The modes' Home Assistant helper is chosen only with the PIN
    // (routes/displayModesHa.js), so a save keeps the one this display has.
    const merged = displayModesHa.keepHelperLink({ ...existingSettings, ...incoming }, existingSettings);

    db.prepare('UPDATE devices SET device_settings_json = ?, updateTime = CURRENT_TIMESTAMP WHERE name = ?').run(
      JSON.stringify(merged),
      deviceName
    );
    // A display's modes or Stacks may read other Home Assistant entities now.
    if (Object.prototype.hasOwnProperty.call(incoming, 'displayModes')
      || Object.prototype.hasOwnProperty.call(incoming, 'widgetStacks')) haPanels.refreshWatched();

    return merged;
  } catch (error) {
    console.error('Error saving device settings:', error);
    reply.status(500).send({ error: 'Failed to save device settings' });
  }
};

fastify.put('/api/devices/:deviceName/settings', upsertDeviceSettings);
fastify.patch('/api/devices/:deviceName/settings', upsertDeviceSettings);

// Reported viewport size, for mirror mode (remote control): the dashboard
// posts its own innerWidth/innerHeight/devicePixelRatio so a mirror can
// render at the target's true size. Telemetry, not a setting — it lives in
// its own column (see schema41) so a settings PUT can never wipe it, and
// its route is excluded from the household-changes bump (see ROUTE_DOMAINS)
// so a resize can never set off a refetch loop.
// No reported viewport may be trusted at face value: a client can send any
// numbers it likes, and the mirror renders at the reported size. Clamp into
// sane bounds instead of rejecting — a real display outside them is still
// renderable, just not at an absurd size.
const clampViewportValue = (value, min, max) => Math.min(Math.max(value, min), max);

const parseViewportReport = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const { width, height } = body;
  const devicePixelRatio = body.devicePixelRatio === undefined ? 1 : body.devicePixelRatio;
  if (!Number.isInteger(width) || width <= 0) return null;
  if (!Number.isInteger(height) || height <= 0) return null;
  if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 0) return null;
  return {
    width: clampViewportValue(width, 200, 10000),
    height: clampViewportValue(height, 200, 10000),
    devicePixelRatio: clampViewportValue(devicePixelRatio, 0.5, 8),
  };
};

fastify.post('/api/devices/:deviceName/viewport', async (request, reply) => {
  const { deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }

  const viewport = parseViewportReport(request.body);
  if (!viewport) {
    return reply.status(400).send({ error: 'viewport must be { width, height, devicePixelRatio? } with positive numbers' });
  }

  try {
    // Update-only, like the reload-request routes: a viewport report is
    // telemetry from a display that already exists, not a registration.
    // Creating the row here meant every browser that merely opened HomeGlow
    // showed up in Admin → Devices. A genuinely new display still gets its
    // row the first time it saves settings (PUT/PATCH settings, tab and
    // widget-assignment writes all create it), so first-run is unaffected.
    const row = db.prepare('SELECT id FROM devices WHERE name = ?').get(deviceName);
    if (!row) {
      return reply.status(404).send({ error: 'device not found' });
    }
    // Deliberately NOT touching updateTime: a viewport report is not an
    // edit, and it must not reorder the Admin Devices list on every resize.
    db.prepare('UPDATE devices SET viewport_json = ? WHERE name = ?').run(
      JSON.stringify(viewport),
      deviceName
    );

    return { ok: true, viewport };
  } catch (error) {
    console.error('Error saving device viewport:', error);
    reply.status(500).send({ error: 'Failed to save device viewport' });
  }
});

fastify.get('/api/devices/:deviceName/viewport', async (request, reply) => {
  const { deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }

  try {
    const row = db.prepare('SELECT viewport_json FROM devices WHERE name = ?').get(deviceName);
    if (!row || !row.viewport_json) {
      return { viewport: null };
    }

    try {
      return { viewport: JSON.parse(row.viewport_json) };
    } catch {
      return { viewport: null };
    }
  } catch (error) {
    console.error('Error fetching device viewport:', error);
    reply.status(500).send({ error: 'Failed to fetch device viewport' });
  }
});

// One-time reload command for mirror exit (remote refresh): when a mirror
// session exits, the exiting client POSTs here for the TARGET device. The
// command is a timestamp inside the target's device settings — no new
// column, no new domain. The POST matches the blanket /api/devices/**
// entry, so it bumps `settings` and the target learns of it within ~1s
// (SSE) / ≤15s (poll) like any other device write. The target's dashboard,
// on seeing a pending command for its OWN device row, clears it (DELETE)
// and reloads — clearing before reloading is what makes the command
// one-time: a reloaded page finds nothing pending, and only a new exit
// writes a new command. updateTime is untouched: a reload command is not
// an edit and must not reorder the Admin Devices list. The command never
// creates a device: POST/GET/DELETE to an unknown name 404.
const MIRROR_RELOAD_FIELD = 'mirrorReloadRequestedAt';

const readMirrorReloadRequest = (deviceName) => {
  const row = db.prepare('SELECT device_settings_json FROM devices WHERE name = ?').get(deviceName);
  if (!row) return { exists: false, value: null };
  const settings = parseJsonObject(row.device_settings_json, {});
  const value = settings[MIRROR_RELOAD_FIELD];
  return { exists: true, value: typeof value === 'number' && Number.isFinite(value) ? value : null };
};

fastify.post('/api/devices/:deviceName/reload-request', async (request, reply) => {
  const { deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }

  try {
    const row = db.prepare('SELECT device_settings_json FROM devices WHERE name = ?').get(deviceName);
    if (!row) {
      return reply.status(404).send({ error: 'device not found' });
    }
    const settings = parseJsonObject(row.device_settings_json, {});
    const requestedAt = Date.now();
    settings[MIRROR_RELOAD_FIELD] = requestedAt;
    db.prepare('UPDATE devices SET device_settings_json = ? WHERE name = ?').run(
      JSON.stringify(settings),
      deviceName
    );

    return { ok: true, mirrorReloadRequestedAt: requestedAt };
  } catch (error) {
    console.error('Error saving mirror reload request:', error);
    reply.status(500).send({ error: 'Failed to save mirror reload request' });
  }
});

fastify.get('/api/devices/:deviceName/reload-request', async (request, reply) => {
  const { deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }

  try {
    const { exists, value } = readMirrorReloadRequest(deviceName);
    if (!exists) {
      return reply.status(404).send({ error: 'device not found' });
    }
    return { mirrorReloadRequestedAt: value };
  } catch (error) {
    console.error('Error fetching mirror reload request:', error);
    reply.status(500).send({ error: 'Failed to fetch mirror reload request' });
  }
});

fastify.delete('/api/devices/:deviceName/reload-request', async (request, reply) => {
  const { deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }

  try {
    const row = db.prepare('SELECT device_settings_json FROM devices WHERE name = ?').get(deviceName);
    if (!row) {
      return reply.status(404).send({ error: 'device not found' });
    }
    const settings = parseJsonObject(row.device_settings_json, {});
    delete settings[MIRROR_RELOAD_FIELD];
    db.prepare('UPDATE devices SET device_settings_json = ? WHERE name = ?').run(
      JSON.stringify(settings),
      deviceName
    );

    return { ok: true };
  } catch (error) {
    console.error('Error clearing mirror reload request:', error);
    reply.status(500).send({ error: 'Failed to clear mirror reload request' });
  }
});


fastify.patch('/api/devices/:deviceName', async (request, reply) => {
  const { deviceName } = request.params;
  const { name: newName } = request.body || {};

  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }

  if (!newName || typeof newName !== 'string' || !newName.trim()) {
    return reply.status(400).send({ error: 'name is required' });
  }

  // NFC-normalise so two visually identical accented names collapse to the
  // same string on write and on the duplicate check below.
  const normalizedNewName = normalizeDeviceName(newName);

  if (!isValidDeviceName(normalizedNewName)) {
    return reply.status(400).send({ error: DEVICE_NAME_RULE_MESSAGE });
  }

  if (normalizedNewName === deviceName) {
    return { success: true, name: normalizedNewName, message: 'Device name unchanged' };
  }

  try {
    const existingDevice = db.prepare('SELECT name FROM devices WHERE name = ?').get(deviceName);
    if (!existingDevice) {
      return reply.status(404).send({ error: 'Device not found' });
    }

    const alreadyUsed = db.prepare('SELECT name FROM devices WHERE name = ?').get(normalizedNewName);
    if (alreadyUsed) {
      return reply.status(409).send({ error: 'A device with that name already exists' });
    }

    db.prepare('UPDATE devices SET name = ?, updateTime = CURRENT_TIMESTAMP WHERE name = ?').run(normalizedNewName, deviceName);
    return { success: true, name: normalizedNewName, message: 'Device name updated successfully' };
  } catch (error) {
    console.error('Error updating device name:', error);
    reply.status(500).send({ error: 'Failed to update device name' });
  }
});

fastify.post('/api/devices/:deviceName/copy-from/:sourceDeviceName', async (request, reply) => {
  const { deviceName, sourceDeviceName } = request.params;

  if (!deviceName || !sourceDeviceName) {
    return reply.status(400).send({ error: 'deviceName and sourceDeviceName are required' });
  }

  if (deviceName === sourceDeviceName) {
    return reply.status(400).send({ error: 'Source and destination devices must be different' });
  }

  try {
    const sourceExists = db.prepare('SELECT name FROM devices WHERE name = ?').get(sourceDeviceName);
    if (!sourceExists) {
      return reply.status(404).send({ error: 'Source device not found' });
    }

    ensureDeviceExists(deviceName);
    const sourceDeviceSettings = db.prepare('SELECT device_settings_json FROM devices WHERE name = ?').get(sourceDeviceName);
    // Everything but the modes' Home Assistant helper, which stays this
    // display's own (chosen only with the PIN, routes/displayModesHa.js).
    const targetSettings = parseJsonObject(db.prepare('SELECT device_settings_json FROM devices WHERE name = ?').get(deviceName)?.device_settings_json, {});
    const copiedSettings = displayModesHa.keepHelperLink(parseJsonObject(sourceDeviceSettings?.device_settings_json, {}), targetSettings);

    const copyTransaction = db.transaction(() => {
      db.prepare('DELETE FROM tabs WHERE device_name = ?').run(deviceName);

      db.prepare(`
        INSERT INTO tabs (device_name, label, icon, show_label, number, created_at, config_json)
        SELECT ?, label, icon, show_label, number, created_at, COALESCE(config_json, '{}')
        FROM tabs
        WHERE device_name = ?
        ORDER BY number ASC
      `).run(deviceName, sourceDeviceName);

      db.prepare('UPDATE devices SET device_settings_json = ?, updateTime = CURRENT_TIMESTAMP WHERE name = ?').run(
        JSON.stringify(copiedSettings),
        deviceName
      );

      ensureHomeTabExists(deviceName);
      touchDeviceUpdateTime(deviceName);
    });

    copyTransaction();
    return { success: true, message: 'Device tabs and widget settings copied successfully' };
  } catch (error) {
    console.error('Error copying device data:', error);
    reply.status(500).send({ error: 'Failed to copy device data' });
  }
});

fastify.delete('/api/devices/:deviceName', async (request, reply) => {
  const { deviceName } = request.params;

  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }

  try {
    const stmt = db.prepare('DELETE FROM devices WHERE name = ?');
    const result = stmt.run(deviceName);

    if (result.changes === 0) {
      return reply.status(404).send({ error: 'Device not found' });
    }

    return { success: true, message: 'Device deleted successfully' };
  } catch (error) {
    console.error('Error deleting device:', error);
    reply.status(500).send({ error: 'Failed to delete device' });
  }
});

// Chore icons (issue #141) are stored as the literal emoji rather than a name,
// so the client can grow its bank without a migration and an unrecognized value
// still renders. The only rules are "empty means none" and a length cap — a
// single emoji can legitimately be several code points (skin tones, ZWJ
// sequences), so the cap is generous rather than 1.
const CHORE_ICON_MAX_LENGTH = 16;

function normalizeChoreIcon(icon) {
  if (icon === undefined || icon === null) return null;
  const trimmed = String(icon).trim();
  if (!trimmed) return null;
  return trimmed.slice(0, CHORE_ICON_MAX_LENGTH);
}

// Chore routes (updated for new schema)
fastify.get('/api/chores', async (request, reply) => {
  try {
    // routine_id: a chore a routine owns, managed with its routine on Family → Chores.
    const rows = db.prepare('SELECT c.*, r.id AS routine_id FROM chores c LEFT JOIN routines r ON r.chore_id = c.id').all();
    // Each chore's follow-ups by title, for the chips in the Admin Panel (#241).
    const followups = db.prepare(`
      SELECT f.id, f.chore_id, f.followup_chore_id, c.title
      FROM chore_followups f JOIN chores c ON c.id = f.followup_chore_id
      ORDER BY f.sort_order, f.id
    `).all();
    return rows.map((row) => ({
      ...row,
      // Who it is offered to: null is everyone, [] nobody (issue #403).
      claim_user_ids: choreClaimers.parseClaimUserIds(row.claim_user_ids),
      followups: followups
        .filter((f) => f.chore_id === row.id)
        .map((f) => ({ id: f.id, followup_chore_id: f.followup_chore_id, title: f.title })),
    }));
  } catch (error) {
    console.error('Error fetching chores:', error);
    reply.status(500).send({ error: 'Failed to fetch chores' });
  }
});

// A chore's follow-ups (issue #241): what to give to whom when it is done.
fastify.get('/api/chores/:id/followups', async (request, reply) => {
  const choreId = Number(request.params.id);
  try {
    if (!db.prepare('SELECT 1 FROM chores WHERE id = ?').get(choreId)) {
      return reply.status(404).send({ error: 'Chore not found' });
    }
    return listChoreFollowups(choreId);
  } catch (error) {
    console.error('Error fetching chore follow-ups:', error);
    reply.status(500).send({ error: 'Failed to fetch follow-ups' });
  }
});

// Replaces the chore's follow-ups with the list sent: { followups: [{
// followup_chore_id, user_ids: [..], delay_minutes }] }. An empty list removes
// them all. Follow-ups already handed out are untouched.
fastify.put('/api/chores/:id/followups', async (request, reply) => {
  const choreId = Number(request.params.id);
  try {
    if (!db.prepare('SELECT 1 FROM chores WHERE id = ?').get(choreId)) {
      return reply.status(404).send({ error: 'Chore not found' });
    }
    const checked = validateChoreFollowups(choreId, request.body?.followups);
    if (checked.error) return reply.status(400).send({ error: checked.error });

    const insert = db.prepare('INSERT INTO chore_followups (chore_id, followup_chore_id, user_ids, delay_minutes, sort_order) VALUES (?, ?, ?, ?, ?)');
    db.transaction(() => {
      db.prepare('DELETE FROM chore_followups WHERE chore_id = ?').run(choreId);
      checked.rules.forEach((rule, index) => {
        insert.run(choreId, rule.followupChoreId, JSON.stringify(rule.userIds), rule.delay, index);
      });
    })();
    return listChoreFollowups(choreId);
  } catch (error) {
    console.error('Error saving chore follow-ups:', error);
    reply.status(500).send({ error: 'Failed to save follow-ups' });
  }
});

// Who a bonus chore is offered to (issue #403, utils/choreClaimers.js).
const claimUserExists = (id) => !!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id);
const normalizeClaimUserIdsField = (raw) => choreClaimers.normalizeClaimUserIds(raw, claimUserExists);

// A bonus chore is worth something extra, so the pool (a schedule with no
// user_id) only takes chores worth at least 1 clam: nobody could claim one
// worth none. Schedules that were there before this rule can still be edited.
const choreHasClams = (choreId) => (db.prepare('SELECT clam_value FROM chores WHERE id = ?').get(choreId)?.clam_value || 0) > 0;
const refuseBonusWithoutClams = (reply) => reply.status(400).send({
  error: 'A bonus chore must be worth at least 1 point. Give the chore a value first.',
  code: 'BONUS_NEEDS_POINTS',
});

fastify.post('/api/chores', async (request, reply) => {
  const { clam_value, icon } = request.body;
  const title = trimmed(request.body.title);
  const description = trimmed(request.body.description);
  try {
    // Who it is offered to; left out or null is everyone.
    const claimers = normalizeClaimUserIdsField(request.body.claim_user_ids);
    if (claimers.error) {
      return reply.status(400).send({ error: claimers.error });
    }
    const stmt = db.prepare('INSERT INTO chores (title, description, clam_value, icon, claim_user_ids) VALUES (?, ?, ?, ?, ?)');
    // Empty string and undefined both mean "no icon"; store NULL so the widget
    // has a single falsy case to check (issue #141).
    const info = stmt.run(title, description, clam_value || 0, normalizeChoreIcon(icon), claimers.value);
    return { id: info.lastInsertRowid, success: true };
  } catch (error) {
    console.error('Error adding chore:', error);
    reply.status(500).send({ error: 'Failed to add chore' });
  }
});

// A routine's chore and its schedule follow the routine: routes/routines.js
// keeps the name, icon, days, time and person in step, and a change made
// around it would leave them disagreeing. Snoozing, hiding and deleting still
// go through; Admin → Chores opens the routine editor for the rest.
const ROUTINE_SCHEDULE_FIELDS = ['chore_id', 'user_id', 'crontab', 'duration', 'interval', 'due_time', 'due_date', 'expire_minutes'];
const routineOwning = (choreId) => db.prepare('SELECT id, name FROM routines WHERE chore_id = ?').get(choreId);
const refuseRoutineEdit = (reply, routine) => reply.status(409).send({
  error: `"${routine.name}" is a routine. Change it in the routine editor.`,
  routine_id: routine.id,
});

fastify.patch('/api/chores/:id', async (request, reply) => {
  const { id } = request.params;
  const { clam_value, icon } = request.body;
  const title = trimmed(request.body.title);
  const description = trimmed(request.body.description);
  const owner = routineOwning(id);
  if (owner) return refuseRoutineEdit(reply, owner);
  try {
    // Who it is offered to: left out, the list stays as it is; null is
    // everyone (issue #403).
    let claimers;
    if (request.body.claim_user_ids !== undefined) {
      claimers = normalizeClaimUserIdsField(request.body.claim_user_ids);
      if (claimers.error) {
        return reply.status(400).send({ error: claimers.error });
      }
    }
    // Taking away the value of a chore that is in the pool would strand it
    // there, unclaimable.
    if (!(Number(clam_value) > 0) && choreHasClams(id)
      && db.prepare('SELECT 1 FROM chore_schedules WHERE chore_id = ? AND COALESCE(user_id, 0) = 0').get(id)) {
      return reply.status(409).send({
        error: 'This chore is in the bonus pool, so it must be worth at least 1 point. Assign or remove its unassigned schedule first.',
        code: 'BONUS_IN_POOL',
      });
    }
    const stmt = db.prepare(`UPDATE chores SET title = ?, description = ?, clam_value = ?, icon = ?${claimers ? ', claim_user_ids = ?' : ''} WHERE id = ?`);
    const info = stmt.run(title, description, clam_value, normalizeChoreIcon(icon), ...(claimers ? [claimers.value] : []), id);
    if (info.changes === 0) {
      return reply.status(404).send({ error: 'Chore not found' });
    }
    // With clams it's a bonus chore, no longer one the day needs.
    awardDailyBonusesAfterRemoval(assigneesOfChore(id));
    return { success: true };
  } catch (error) {
    console.error('Error updating chore:', error);
    reply.status(500).send({ error: 'Failed to update chore' });
  }
});

// Delete several chores at once, as DELETE /api/chores/:id deletes one: its
// schedules first, then the chore. Follow-up rules naming it go with it
// (ON DELETE CASCADE), and history keeps its rows (the schedule reference is
// set to null; the title snapshot stays). All or nothing; ids that name no
// chore are skipped, and `deleted` says how many went.
const MAX_BULK_CHORE_IDS = 500;
fastify.delete('/api/chores/bulk', async (request, reply) => {
  const { ids } = request.body || {};
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_BULK_CHORE_IDS) {
    return reply.status(400).send({ error: `ids must list 1 to ${MAX_BULK_CHORE_IDS} chore ids` });
  }
  // Whole numbers only: parseInt would read "12abc" as 12.
  const uniqueIds = [...new Set(ids.map((raw) => (typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw)))];
  if (!uniqueIds.every((id) => Number.isInteger(id) && id > 0)) {
    return reply.status(400).send({ error: 'Every id must be a positive whole number' });
  }
  try {
    const deleteSchedules = db.prepare('DELETE FROM chore_schedules WHERE chore_id = ?');
    const deleteChore = db.prepare('DELETE FROM chores WHERE id = ?');
    const assignees = uniqueIds.flatMap(assigneesOfChore);
    const deleted = db.transaction(() => uniqueIds.reduce((count, id) => {
      deleteSchedules.run(id);
      return count + deleteChore.run(id).changes;
    }, 0))();
    awardDailyBonusesAfterRemoval(assignees);
    return { deleted };
  } catch (error) {
    console.error('Error bulk deleting chores:', error);
    reply.status(500).send({ error: 'Failed to delete chores' });
  }
});

fastify.delete('/api/chores/:id', async (request, reply) => {
  const { id } = request.params;
  try {
    const assignees = assigneesOfChore(id);
    db.prepare('DELETE FROM chore_schedules WHERE chore_id = ?').run(id);
    const stmt = db.prepare('DELETE FROM chores WHERE id = ?');
    const info = stmt.run(id);
    if (info.changes === 0) {
      return reply.status(404).send({ error: 'Chore not found' });
    }
    awardDailyBonusesAfterRemoval(assignees);
    return { success: true, message: 'Chore deleted successfully' };
  } catch (error) {
    console.error('Error deleting chore:', error);
    reply.status(500).send({ error: 'Failed to delete chore' });
  }
});

// Chore Schedules routes
// A schedule row as the API sends it: `claim_user_ids` is its chore's list of
// who it is offered to, or null for everyone (issue #403,
// utils/choreClaimers.js); `split_user_ids` / `split_shares` are the split
// (issue #407), parallel lists or null when the chore is not split, and
// `split_done_user_ids` the split members whose share is done (a completion
// on or after the split's claim date), so the dashboard shows a share
// ticked yesterday as done today and hides Transfer for a locked split.
const withScheduleLists = (row) => ({
  ...row,
  claim_user_ids: choreClaimers.parseClaimUserIds(row.claim_user_ids),
  split_user_ids: parseSplitUserIds(row.split_user_ids),
  split_shares: parseSplitShares(row.split_shares),
  split_done_user_ids: splitDoneUserIds(row),
});

fastify.get('/api/chore-schedules', async (request, reply) => {
  try {
    const { user_id, visible, usage, chore_id } = request.query;
    // followup_of: the chore whose completion handed this one on, for the
    // "after Run the dishwasher" caption in the widget (issue #241).
    // routine_id: a schedule of a routine's chore (see /api/routines/today).
    // parent_duration: a sticky chore's card says what its schedule is, so
    // the widget can tell an any-day chore's card (due its period's last
    // day) apart.
    let query = 'SELECT cs.*, c.title, c.description, c.clam_value, c.icon, c.claim_user_ids, tc.title AS followup_of, rt.id AS routine_id, ' +
      'ps.duration AS parent_duration ' +
      'FROM chore_schedules cs JOIN chores c ON cs.chore_id = c.id ' +
      'LEFT JOIN chore_followups fr ON fr.id = cs.followup_rule_id LEFT JOIN chores tc ON tc.id = fr.chore_id ' +
      'LEFT JOIN routines rt ON rt.chore_id = cs.chore_id ' +
      'LEFT JOIN chore_schedules ps ON ps.id = cs.parent_schedule_id';
    const conditions = [];
    const params = [];

    if (user_id !== undefined) {
      conditions.push('cs.user_id = ?');
      params.push(user_id);
    }
    if (visible !== undefined) {
      conditions.push('cs.visible = ?');
      params.push(visible === 'true' || visible === '1' ? 1 : 0);
    }
    if (usage !== undefined && usage === 'chart') {
      conditions.push('cs.visible = ?');
      params.push(1);
      conditions.push('(cs.duration IS NULL OR cs.duration NOT IN (?, ?, ?))');
      params.push(...anyDayChores.STICKY_DURATIONS);
    }
    if (chore_id !== undefined) {
      conditions.push('cs.chore_id = ?');
      params.push(chore_id);
    }

    if (conditions.length > 0) {
      query += ' WHERE ' + conditions.join(' AND ');
    }

    const rows = db.prepare(query).all(...params);
    return rows.map(withScheduleLists);
  } catch (error) {
    console.error('Error fetching chore schedules:', error);
    reply.status(500).send({ error: 'Failed to fetch chore schedules' });
  }
});

fastify.get('/api/chore-schedules/:id', async (request, reply) => {
  const { id } = request.params;
  try {
    const row = db.prepare('SELECT cs.*, c.title, c.description, c.clam_value, c.claim_user_ids FROM chore_schedules cs JOIN chores c ON cs.chore_id = c.id WHERE cs.id = ?').get(id);
    if (!row) {
      return reply.status(404).send({ error: 'Schedule not found' });
    }
    return withScheduleLists(row);
  } catch (error) {
    console.error('Error fetching schedule:', error);
    reply.status(500).send({ error: 'Failed to fetch schedule' });
  }
});

// Who a new schedule is for. `user_id` (one person, or none for an unassigned
// bonus chore) works as it always has; `user_ids` creates the same schedule
// for several people at once, one row each, so it behaves exactly as if each
// had been added separately. Returns { userIds, batch } or { error }.
function resolveScheduleUsers(body) {
  if (body.user_ids === undefined) {
    return { userIds: [body.user_id || null], batch: false };
  }
  if (body.user_id !== undefined && body.user_id !== null && body.user_id !== '') {
    return { error: 'Send user_id or user_ids, not both.' };
  }
  if (!Array.isArray(body.user_ids) || body.user_ids.length === 0) {
    return { error: 'user_ids must be a non-empty list of user ids.' };
  }
  const userIds = [];
  for (const raw of body.user_ids) {
    const id = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
    if (!Number.isInteger(id) || id <= 0) {
      return { error: `Invalid user id: ${JSON.stringify(raw)}` };
    }
    if (!userIds.includes(id)) userIds.push(id);
  }
  const userExists = db.prepare('SELECT 1 FROM users WHERE id = ?');
  const unknown = userIds.find((id) => !userExists.get(id));
  if (unknown !== undefined) {
    return { error: `Unknown user id: ${unknown}` };
  }
  return { userIds, batch: true };
}

fastify.post('/api/chore-schedules', async (request, reply) => {
  const { chore_id, visible, parent_schedule_id, due_time, sound, sound_enabled, reminder_interval_minutes, due_date, transferable, can_snooze, snoozed_until } = request.body;
  // 'weekly', and an any-day chore with no period, are any-day every week;
  // an any-day chore's days mean nothing (services/anyDayChores.js).
  const { duration, interval } = anyDayChores.normalizeAnyDay(request.body.duration, request.body.interval);
  const crontab = duration === anyDayChores.ANY_DAY ? anyDayChores.ANY_DAY_CRONTAB : request.body.crontab;
  try {
    if (!chore_id) {
      return reply.status(400).send({ error: 'chore_id is required' });
    }
    const owner = routineOwning(chore_id);
    if (owner) return refuseRoutineEdit(reply, owner);

    const dateFields = validateScheduleDateFields(request.body, reply);
    if (!dateFields) return;
    const { dueTimeResult, dueDateResult, reminderResult, expireResult } = dateFields;

    const snoozedUntilResult = normalizeSnoozedUntil(snoozed_until);
    if (snoozed_until !== undefined && !snoozedUntilResult.valid) {
      return reply.status(400).send({ error: 'snoozed_until must be a valid date/time' });
    }

    const normalizedDuration = normalizeScheduleDuration(duration);
    if (!ALLOWED_SCHEDULE_DURATIONS.has(normalizedDuration)) {
      return reply.status(400).send({ error: `Invalid duration. Expected one of: ${Array.from(ALLOWED_SCHEDULE_DURATIONS).join(', ')}` });
    }

    const normalizedInterval = normalizeScheduleInterval(interval);
    if (normalizedDuration === 'once-completed') {
      if (!crontab) {
        return reply.status(400).send({ error: 'once-completed schedules require a crontab expression' });
      }
      if (!isValidScheduleInterval(normalizedInterval)) {
        return reply.status(400).send({ error: 'once-completed schedules require a valid interval like 30d, 3w, 2m, or 1y' });
      }
    } else if (normalizedDuration === anyDayChores.ANY_DAY) {
      if (!anyDayChores.isPeriod(normalizedInterval)) {
        return reply.status(400).send({ error: `any-day schedules need a period: ${anyDayChores.PERIODS.join(', ')}` });
      }
    } else if (normalizedInterval !== null) {
      return reply.status(400).send({ error: 'interval is only allowed for once-completed and any-day schedules' });
    }

    if (crontab) {
      try {
        CronExpressionParser.parse(crontab);
      } catch (e) {
        return reply.status(400).send({ error: 'Invalid crontab expression: ' + e.message });
      }
    }

    // Every few weeks (issue #401): only on days of the week, and only for
    // a day-of or until-completed schedule (utils/weekRhythm.js).
    const rhythm = weekRhythm.normalizeWeekRhythm({
      interval: request.body.week_interval,
      anchor: request.body.week_anchor,
      crontab,
      duration: normalizedDuration,
      today: getTodayLocalDateString(),
    });
    if (rhythm.error) {
      return reply.status(400).send({ error: rhythm.error });
    }

    let normalizedParentScheduleId = null;
    if (parent_schedule_id !== undefined && parent_schedule_id !== null && parent_schedule_id !== '') {
      const parsedParentScheduleId = parseInt(parent_schedule_id, 10);
      if (Number.isNaN(parsedParentScheduleId)) {
        return reply.status(400).send({ error: 'parent_schedule_id must be a number' });
      }
      const parentExists = db.prepare('SELECT id FROM chore_schedules WHERE id = ?').get(parsedParentScheduleId);
      if (!parentExists) {
        return reply.status(400).send({ error: 'parent_schedule_id must reference an existing schedule' });
      }
      normalizedParentScheduleId = parsedParentScheduleId;
    }

    const targets = resolveScheduleUsers(request.body);
    if (targets.error) {
      return reply.status(400).send({ error: targets.error });
    }
    if (targets.userIds.includes(null) && !choreHasClams(chore_id)) return refuseBonusWithoutClams(reply);

    const stmt = db.prepare('INSERT INTO chore_schedules (chore_id, user_id, crontab, duration, visible, interval, parent_schedule_id, due_time, sound, sound_enabled, reminder_interval_minutes, due_date, transferable, can_snooze, snoozed_until, expire_minutes, week_interval, week_anchor) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    // One row per person, all or none: a batch never leaves half the
    // family scheduled.
    const insertAll = db.transaction((userIds) => userIds.map((userId) => stmt.run(
      chore_id,
      userId,
      crontab || null,
      normalizedDuration,
      visible !== undefined ? visible : 1,
      ['once-completed', anyDayChores.ANY_DAY].includes(normalizedDuration) ? normalizedInterval : null,
      normalizedParentScheduleId,
      dueTimeResult.value,
      sound || null,
      sound_enabled ? 1 : 0,
      reminderResult.value,
      dueDateResult.value,
      transferable !== undefined ? (transferable ? 1 : 0) : 1,
      can_snooze !== undefined ? (can_snooze ? 1 : 0) : 1,
      snoozedUntilResult.value,
      expireResult.value,
      rhythm.value.week_interval,
      rhythm.value.week_anchor
    ).lastInsertRowid));
    const ids = insertAll(targets.userIds);
    // A sticky schedule that fires today shows today, not from midnight.
    spawnStickyChildren(getTodayLocalDateString(), ids.map(Number));
    return targets.batch ? { id: ids[0], ids, success: true } : { id: ids[0], success: true };
  } catch (error) {
    console.error('Error adding schedule:', error);
    reply.status(500).send({ error: 'Failed to add schedule' });
  }
});

fastify.post('/api/chore-schedules/bulk', async (request, reply) => {
  const { chore_id, user_ids, crontab, visible, due_time, sound, sound_enabled, reminder_interval_minutes, due_date, transferable, can_snooze } = request.body;
  try {
    if (!chore_id || !user_ids || !Array.isArray(user_ids)) {
      return reply.status(400).send({ error: 'chore_id and user_ids array are required' });
    }
    const owner = routineOwning(chore_id);
    if (owner) return refuseRoutineEdit(reply, owner);
    if (user_ids.some((userId) => !userId) && !choreHasClams(chore_id)) return refuseBonusWithoutClams(reply);

    const dateFields = validateScheduleDateFields(request.body, reply);
    if (!dateFields) return;
    const { dueTimeResult, dueDateResult, reminderResult, expireResult } = dateFields;

    if (crontab) {
      try {
        CronExpressionParser.parse(crontab);
      } catch (e) {
        return reply.status(400).send({ error: 'Invalid crontab expression: ' + e.message });
      }
    }

    const stmt = db.prepare('INSERT INTO chore_schedules (chore_id, user_id, crontab, visible, due_time, sound, sound_enabled, reminder_interval_minutes, due_date, transferable, can_snooze, expire_minutes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const ids = [];

    for (const user_id of user_ids) {
      const info = stmt.run(chore_id, user_id, crontab || null, visible !== undefined ? visible : 1, dueTimeResult.value, sound || null, sound_enabled ? 1 : 0, reminderResult.value, dueDateResult.value, transferable !== undefined ? (transferable ? 1 : 0) : 1, can_snooze !== undefined ? (can_snooze ? 1 : 0) : 1, expireResult.value);
      ids.push(info.lastInsertRowid);
    }

    return { ids, success: true, count: ids.length };
  } catch (error) {
    console.error('Error bulk adding schedules:', error);
    reply.status(500).send({ error: 'Failed to bulk add schedules' });
  }
});

fastify.patch('/api/chore-schedules/:id', async (request, reply) => {
  const { id } = request.params;
  const scheduleChore = db.prepare('SELECT chore_id FROM chore_schedules WHERE id = ?').get(id);
  const owner = scheduleChore && routineOwning(scheduleChore.chore_id);
  if (owner && ROUTINE_SCHEDULE_FIELDS.some((field) => request.body?.[field] !== undefined)) return refuseRoutineEdit(reply, owner);
  const { chore_id, user_id, visible, parent_schedule_id, due_time, sound, sound_enabled, reminder_interval_minutes, due_date, transferable, can_snooze, snoozed_until, revoke_daily_bonus, transfer_bonus_clams, expire_minutes } = request.body;
  let { crontab, duration, interval } = request.body;
  // 'weekly' is an any-day chore every week (services/anyDayChores.js).
  if (duration === 'weekly') {
    duration = anyDayChores.ANY_DAY;
    if (interval === undefined) interval = anyDayChores.DEFAULT_PERIOD;
  }
  try {
    const dueTimeResult = normalizeDueTime(due_time);
    if (due_time !== undefined && !dueTimeResult.valid) {
      return reply.status(400).send({ error: 'due_time must be in HH:MM 24-hour format' });
    }
    const dueDateResult = normalizeDueDate(due_date);
    if (due_date !== undefined && !dueDateResult.valid) {
      return reply.status(400).send({ error: 'due_date must be a valid YYYY-MM-DD date' });
    }
    const snoozedUntilResult = normalizeSnoozedUntil(snoozed_until);
    if (snoozed_until !== undefined && !snoozedUntilResult.valid) {
      return reply.status(400).send({ error: 'snoozed_until must be a valid date/time' });
    }
    let normalizedTransferBonus = null;
    if (transfer_bonus_clams !== undefined) {
      normalizedTransferBonus = parseInt(transfer_bonus_clams, 10);
      if (Number.isNaN(normalizedTransferBonus) || normalizedTransferBonus < 0) {
        return reply.status(400).send({ error: 'transfer_bonus_clams must be a non-negative integer' });
      }
    }
    const reminderResult = normalizeReminderInterval(reminder_interval_minutes);
    if (reminder_interval_minutes !== undefined && !reminderResult.valid) {
      return reply.status(400).send({ error: 'reminder_interval_minutes must be a non-negative integer' });
    }

    if (crontab !== undefined && crontab !== null) {
      try {
        CronExpressionParser.parse(crontab);
      } catch (e) {
        return reply.status(400).send({ error: 'Invalid crontab expression: ' + e.message });
      }
    }

    const existingSchedule = db.prepare('SELECT id, chore_id, user_id, crontab, duration, interval, snoozed_until, due_time, expire_minutes, created_at, week_interval, week_anchor, split_user_ids, split_shares, pool_claimed_on FROM chore_schedules WHERE id = ?').get(id);
    if (!existingSchedule) {
      return reply.status(404).send({ error: 'Schedule not found' });
    }

    // `user_id` counts as a move only when it differs from the schedule's
    // current one (issue #407): the schedule dialog sends `user_id` with
    // every save, so an untouched split would otherwise read as a move —
    // quietly ending the split, or answering 409 once a share is ticked,
    // though nobody moved it. `null` is "no assignee" as the dialog sends
    // it; `0` is the Transfer dialog's explicit "back to the pool", which
    // IS a move even for a split schedule that already has no assignee.
    const nextUserId = user_id === undefined ? existingSchedule.user_id : (Number(user_id) || null);
    const isMove = user_id !== undefined && (user_id === 0 || user_id === '0' || nextUserId !== existingSchedule.user_id);
    if (isMove && splitHasTickedShare(existingSchedule)) {
      return reply.status(409).send({ error: 'This split chore cannot be moved once a share has been completed' });
    }

    // Into the pool, or another chore swapped onto a schedule already there.
    const nextChoreId = chore_id !== undefined ? chore_id : existingSchedule.chore_id;
    if (!nextUserId
      && (existingSchedule.user_id || Number(nextChoreId) !== existingSchedule.chore_id)
      && !choreHasClams(nextChoreId)) {
      return refuseBonusWithoutClams(reply);
    }

    // A transfer from the dashboard (`transfer: true`, the widget's Transfer
    // dialog) is held to the chore's "who can take this" list, as a claim
    // is: otherwise a kid could claim a bonus chore and hand it to someone
    // it is not offered to. Back to the pool is always allowed, and an
    // admin assigning by hand sends no marker and is not held to the list
    // (issue #403).
    if (request.body.transfer === true && user_id) {
      const chore = db.prepare('SELECT clam_value, claim_user_ids FROM chores WHERE id = ?').get(existingSchedule.chore_id);
      if (chore && chore.clam_value > 0 && !choreClaimers.mayClaim(chore.claim_user_ids, user_id)) {
        return reply.status(403).send({ error: 'This chore is not offered to this person', code: 'CHORE_NOT_OFFERED' });
      }
    }

    // The expiry needs a due time; clearing the due time clears the expiry.
    const nextDueTime = due_time !== undefined ? dueTimeResult.value : existingSchedule.due_time;
    let nextExpire;
    if (expire_minutes !== undefined) {
      const expireResult = validateExpireMinutes(expire_minutes, nextDueTime, reply);
      if (!expireResult) return;
      nextExpire = expireResult.value;
    } else if (!nextDueTime && existingSchedule.expire_minutes !== null) {
      nextExpire = null;
    }

    const nextDuration = normalizeScheduleDuration(duration !== undefined ? duration : existingSchedule.duration);
    if (!ALLOWED_SCHEDULE_DURATIONS.has(nextDuration)) {
      return reply.status(400).send({ error: `Invalid duration. Expected one of: ${Array.from(ALLOWED_SCHEDULE_DURATIONS).join(', ')}` });
    }

    // An any-day chore's days mean nothing; made one without a period (or
    // from "again after done", whose interval may not be one), it's weekly.
    if (nextDuration === anyDayChores.ANY_DAY) {
      crontab = anyDayChores.ANY_DAY_CRONTAB;
      if (interval === undefined && !anyDayChores.isPeriod(normalizeScheduleInterval(existingSchedule.interval))) {
        interval = anyDayChores.DEFAULT_PERIOD;
      }
    }
    const nextCrontab = crontab !== undefined ? (crontab || null) : existingSchedule.crontab;
    const nextInterval = normalizeScheduleInterval(interval !== undefined ? interval : existingSchedule.interval);
    if (nextDuration === 'once-completed') {
      if (!nextCrontab) {
        return reply.status(400).send({ error: 'once-completed schedules require a crontab expression' });
      }
      if (!isValidScheduleInterval(nextInterval)) {
        return reply.status(400).send({ error: 'once-completed schedules require a valid interval like 30d, 3w, 2m, or 1y' });
      }
    } else if (nextDuration === anyDayChores.ANY_DAY) {
      if (!anyDayChores.isPeriod(nextInterval)) {
        return reply.status(400).send({ error: `any-day schedules need a period: ${anyDayChores.PERIODS.join(', ')}` });
      }
    } else if (interval !== undefined && nextInterval !== null) {
      return reply.status(400).send({ error: 'interval is only allowed for once-completed and any-day schedules' });
    }

    // Every few weeks (issue #401). Sent: checked against the crontab and
    // duration the schedule will have. Not sent: kept, unless the new
    // crontab or duration can't have one (moved to monthly, say), when it
    // goes, so an editor that doesn't know about it can't leave a stray
    // rhythm behind. Changing only the days keeps it.
    let nextRhythm = null;
    if (request.body.week_interval !== undefined || request.body.week_anchor !== undefined) {
      const rhythm = weekRhythm.normalizeWeekRhythm({
        interval: request.body.week_interval !== undefined ? request.body.week_interval : existingSchedule.week_interval,
        anchor: request.body.week_anchor !== undefined ? request.body.week_anchor : existingSchedule.week_anchor,
        crontab: nextCrontab,
        duration: nextDuration,
        today: getTodayLocalDateString(),
      });
      if (rhythm.error) {
        return reply.status(400).send({ error: rhythm.error });
      }
      nextRhythm = rhythm.value;
    } else if (existingSchedule.week_interval && !weekRhythm.canHaveRhythm(nextCrontab, nextDuration)) {
      nextRhythm = { week_interval: null, week_anchor: null };
    }

    const updates = [];
    const params = [];
    if (nextRhythm) {
      updates.push('week_interval = ?', 'week_anchor = ?');
      params.push(nextRhythm.week_interval, nextRhythm.week_anchor);
    }

    if (chore_id !== undefined) { updates.push('chore_id = ?'); params.push(chore_id); }
    // Only a real move reassigns: resending the current `user_id` (the
    // schedule dialog does, on every save) leaves the assignment — and a
    // split — exactly as it was (issue #407).
    if (isMove) {
      updates.push('user_id = ?'); params.push(nextUserId);
      // Back to the pool: the claim is over, so the marker goes with it.
      // Any other move keeps the marker — a claimed chore transferred to
      // another kid still returns at the nightly cleanup.
      if (!nextUserId) updates.push('pool_claimed_on = NULL');
      // A split ends when the chore moves: back to the pool releases the
      // whole split, and handing it to one person gives them the whole
      // chore at its full Stars.
      if (existingSchedule.split_user_ids) updates.push('split_user_ids = NULL', 'split_shares = NULL');
    }
    if (crontab !== undefined) { updates.push('crontab = ?'); params.push(crontab || null); }
    // Made one-time: what it was done before doesn't make it done now (the
    // nightly cleanup prunes a one-time chore once it's done).
    if (existingSchedule.crontab && !nextCrontab) {
      updates.push('one_time_after_history_id = (SELECT COALESCE(MAX(id), 0) FROM chore_history)');
    }
    if (duration !== undefined) { updates.push('duration = ?'); params.push(nextDuration); }
    if (interval !== undefined || duration !== undefined) {
      updates.push('interval = ?');
      params.push(['once-completed', anyDayChores.ANY_DAY].includes(nextDuration) ? nextInterval : null);
    }
    if (parent_schedule_id !== undefined) {
      if (parent_schedule_id === null || parent_schedule_id === '') {
        updates.push('parent_schedule_id = NULL');
      } else {
        const parsedParentScheduleId = parseInt(parent_schedule_id, 10);
        if (Number.isNaN(parsedParentScheduleId)) {
          return reply.status(400).send({ error: 'parent_schedule_id must be a number' });
        }
        if (parsedParentScheduleId === parseInt(id, 10)) {
          return reply.status(400).send({ error: 'A schedule cannot reference itself as parent_schedule_id' });
        }
        const parentExists = db.prepare('SELECT id FROM chore_schedules WHERE id = ?').get(parsedParentScheduleId);
        if (!parentExists) {
          return reply.status(400).send({ error: 'parent_schedule_id must reference an existing schedule' });
        }
        updates.push('parent_schedule_id = ?');
        params.push(parsedParentScheduleId);
      }
    }
    if (visible !== undefined) { updates.push('visible = ?'); params.push(visible ? 1 : 0); }
    if (due_time !== undefined) { updates.push('due_time = ?'); params.push(dueTimeResult.value); }
    if (sound !== undefined) { updates.push('sound = ?'); params.push(sound || null); }
    if (sound_enabled !== undefined) { updates.push('sound_enabled = ?'); params.push(sound_enabled ? 1 : 0); }
    if (reminder_interval_minutes !== undefined) { updates.push('reminder_interval_minutes = ?'); params.push(reminderResult.value); }
    if (due_date !== undefined) { updates.push('due_date = ?'); params.push(dueDateResult.value); }
    if (transferable !== undefined) { updates.push('transferable = ?'); params.push(transferable ? 1 : 0); }
    if (can_snooze !== undefined) { updates.push('can_snooze = ?'); params.push(can_snooze ? 1 : 0); }
    if (snoozed_until !== undefined) { updates.push('snoozed_until = ?'); params.push(snoozedUntilResult.value); }
    if (transfer_bonus_clams !== undefined) { updates.push('transfer_bonus_clams = ?'); params.push(normalizedTransferBonus); }
    if (nextExpire !== undefined) { updates.push('expire_minutes = ?'); params.push(nextExpire); }

    if (updates.length === 0) {
      return reply.status(400).send({ error: 'No fields to update' });
    }

    params.push(id);
    const stmt = db.prepare(`UPDATE chore_schedules SET ${updates.join(', ')} WHERE id = ?`);
    const info = stmt.run(...params);

    if (info.changes === 0) {
      return reply.status(404).send({ error: 'Schedule not found' });
    }

    // When a chore is reassigned to a different person, re-check the daily "all
    // regular chores done" bonus for both the previous and new owner. Losing a
    // chore can make someone newly all-done, so this awards the bonus they've
    // earned. By default no one loses points on a move; the transfer dialog can
    // explicitly send `revoke_daily_bonus` (the parent's "revoke current reward
    // and assign" choice, issue #122) to take back the receiver's already-earned
    // daily bonus. The alternative "keep reward" choice persists
    // `transfer_bonus_clams` (threaded above), paid out when the moved chore is
    // completed.
    if (isMove) {
      const previousUserId = existingSchedule.user_id;
      const today = getTodayLocalDateString();
      if (previousUserId) {
        awardDailyRegularBonusIfDue(previousUserId, today);
      }
      if (nextUserId) {
        if (revoke_daily_bonus === true) {
          revokeDailyRegularBonus(nextUserId, today);
        }
        // Revoke-then-award is idempotent: if the receiver's due set is
        // somehow still complete, the bonus is immediately re-awarded.
        awardDailyRegularBonusIfDue(nextUserId, today);
      }
    }

    // No longer any-day: its open card goes, rather than staying on as a
    // one-time chore due every day (dropOpenAnyDayCards). Below, the new
    // timing makes its own card if it needs one.
    const leftAnyDay = existingSchedule.duration === anyDayChores.ANY_DAY && nextDuration !== anyDayChores.ANY_DAY;
    if (leftAnyDay) dropOpenAnyDayCards(Number(id));

    // Snoozing defers a chore out of today's required set — if that was the
    // assignee's last open chore, their day is now complete. Hiding it, or
    // moving it to other days, does the same (issue #298). Award-only:
    // un-snoozing or showing it again never takes points back.
    if (snoozed_until !== undefined || visible !== undefined || crontab !== undefined || leftAnyDay) {
      const assigneeId = user_id !== undefined ? (user_id || null) : existingSchedule.user_id;
      awardDailyBonusesAfterRemoval([assigneeId]);
    }

    // Made any-day, or given another period: a card it already has open is
    // this period's, due on its last day.
    const periodChanged = nextDuration === anyDayChores.ANY_DAY
      && (existingSchedule.duration !== anyDayChores.ANY_DAY || nextInterval !== normalizeScheduleInterval(existingSchedule.interval));
    if ((duration !== undefined || interval !== undefined) && periodChanged) {
      const { end } = anyDayChores.periodOfSchedule(getTodayLocalDateString(), { ...existingSchedule, interval: nextInterval });
      db.prepare(`
        UPDATE chore_schedules SET due_date = ?
        WHERE parent_schedule_id = ? AND crontab IS NULL
          AND NOT EXISTS (SELECT 1 FROM chore_history h WHERE h.chore_schedule_id = chore_schedules.id AND h.kind = 'completion')
      `).run(end, id);
    }

    // Made sticky, given a new timing, or shown again: if it now fires
    // today, today's chore appears at once (issue #256). An open child
    // already there is left as it is.
    if (crontab !== undefined || duration !== undefined || interval !== undefined || visible !== undefined) {
      spawnStickyChildren(getTodayLocalDateString(), [Number(id)]);
    }

    return { success: true };
  } catch (error) {
    console.error('Error updating schedule:', error);
    reply.status(500).send({ error: 'Failed to update schedule' });
  }
});

// A split bonus chore (issue #407) rides on the one pool schedule as two
// parallel JSON lists, modelled on prize_offers.split_user_ids:
// `split_user_ids` who shares it and `split_shares` how many Stars each
// gets, in the same order. NULL is not split. Both parse leniently: a
// stored value that is not a list of ids / shares is treated as no split,
// so a half-written row can never hand out a share to the wrong person.
function parseSplitUserIds(stored) {
  if (stored === null || stored === undefined || stored === '') return null;
  let list = stored;
  if (typeof stored === 'string') {
    try { list = JSON.parse(stored); } catch { return null; }
  }
  if (!Array.isArray(list)) return null;
  const ids = [...new Set(list.filter((id) => Number.isInteger(id) && id > 0))];
  return ids.length > 0 ? ids : null;
}

function parseSplitShares(stored) {
  if (stored === null || stored === undefined || stored === '') return null;
  let list = stored;
  if (typeof stored === 'string') {
    try { list = JSON.parse(stored); } catch { return null; }
  }
  if (!Array.isArray(list)) return null;
  const shares = list.filter((share) => Number.isInteger(share) && share >= 0);
  return shares.length === list.length ? shares : null;
}

// One open bonus chore per kid, shared by the claim route and the split
// route: an assigned bonus chore due today that is not completed today
// blocks another claim — and a split share open today counts the same, so
// a second display cannot race past it. The widget runs the same test
// first (choreHelpers.hasOutstandingBonusChore); only the server sees
// every display. The routine check lives beside this, not in it: a
// routine's schedules are refused by the caller, never counted here.
function hasOutstandingBonusChore(userId, today) {
  const now = new Date();
  const assigned = db.prepare(`
    SELECT cs.*, c.clam_value
    FROM chore_schedules cs JOIN chores c ON cs.chore_id = c.id
    WHERE cs.user_id = ? AND cs.visible = 1 AND c.clam_value > 0
  `).all(userId);
  // A split schedule is unassigned (user_id NULL) but claimed for several
  // people; each person in it holds an open bonus chore until they tick
  // their own share.
  const split = db.prepare(`
    SELECT cs.*, c.clam_value
    FROM chore_schedules cs JOIN chores c ON cs.chore_id = c.id
    WHERE cs.visible = 1 AND c.clam_value > 0 AND cs.split_user_ids IS NOT NULL
  `).all().filter((row) => {
    const ids = parseSplitUserIds(row.split_user_ids);
    return ids !== null && ids.includes(Number(userId));
  });
  const completions = db.prepare(`
    SELECT chore_schedule_id, date FROM chore_history
    WHERE user_id = ? AND kind = 'completion'
  `).all(userId);
  const completedToday = new Set(completions.filter((row) => row.date === today).map((row) => row.chore_schedule_id));
  const outstanding = (row, isSplit) => {
    if (isSplit) {
      // A split share is done once the member ticks it — on or after the
      // split's claim date, not just today (issue #407): a half-done
      // one-time split stays split past midnight, so a today-only check
      // would count a finished share as open and block the next claim.
      const since = row.pool_claimed_on || today;
      if (completions.some((completion) => completion.chore_schedule_id === row.id && completion.date >= since)) return false;
    } else if (completedToday.has(row.id)) return false;
    if (row.snoozed_until && new Date(row.snoozed_until) > now) return false;
    if (!row.crontab) return true;
    try {
      return scheduleFiresOnDate(row, today);
    } catch {
      return false;
    }
  };
  return assigned.some((row) => outstanding(row, false)) || split.some((row) => outstanding(row, true));
}

// The Stars a person earns for ticking a schedule: their share of a split,
// or the chore's full Stars when it is not split. Someone not in a split
// never reaches here — completing refuses them first (below).
function splitShareForUser(schedule, userId) {
  const ids = parseSplitUserIds(schedule.split_user_ids);
  if (ids === null) return null;
  const index = ids.indexOf(Number(userId));
  if (index === -1) return null;
  const shares = parseSplitShares(schedule.split_shares);
  if (shares === null || shares.length !== ids.length) return null;
  return shares[index];
}

// The split members whose share is done (issue #407): a completion by
// them on this schedule on or after the split's claim date. One rule for
// "this member's share is done", used by completing, the one-open-bonus
// check, the dashboard's done state and the Transfer lock. The date is
// the split's, not today's: a half-done one-time split stays split past
// midnight, so a member who ticked yesterday must still read as done
// tomorrow — otherwise they could tick the same share again and the
// dashboard would show their card as not done.
function splitDoneUserIds(schedule) {
  const ids = parseSplitUserIds(schedule.split_user_ids);
  if (ids === null) return [];
  const since = schedule.pool_claimed_on || getTodayLocalDateString();
  const completed = db.prepare(`
    SELECT user_id FROM chore_history
    WHERE chore_schedule_id = ? AND kind = 'completion' AND date >= ?
  `).all(schedule.id, since).map((row) => row.user_id);
  return ids.filter((id) => completed.includes(Number(id)));
}

// Whether any share of a split has been ticked since the split was made
// (issue #407): a completion by a split member on or after the split's
// claim date locks the split — it can no longer be handed to one person
// or released to the pool, or the ticked share plus the whole chore
// would pay out more than the chore is worth. The date is the split's,
// not today's: a half-done one-time split stays split past midnight
// (the nightly return below), so a today-only check would leave the
// same hole open the next day.
function splitHasTickedShare(schedule) {
  return splitDoneUserIds(schedule).length > 0;
}

// Claiming a bonus chore from the pool is its own route, not a plain
// assignment: the widget used to claim with PATCH /api/chore-schedules/:id
// {user_id, visible: 1}, the same request an admin uses to assign a chore
// on purpose, so the server could not tell the two apart — and the nightly
// cleanup then pulled parent-assigned paid chores into the pool (issue
// #386). Claiming records the claim date on the schedule (pool_claimed_on,
// migration schema42); the nightly job returns only schedules carrying
// that marker. The route is also where "one open bonus chore per kid" is
// enforced: the widget checks it too, but only the server sees every
// display.
fastify.post('/api/chore-schedules/:id/claim', async (request, reply) => {
  const { id } = request.params;
  const userId = request.body?.user_id;
  if (userId === undefined || userId === null || userId === 0) {
    return reply.status(400).send({ error: 'user_id is required to claim a chore' });
  }
  const parsedUserId = parseInt(userId, 10);
  if (Number.isNaN(parsedUserId)) {
    return reply.status(400).send({ error: 'user_id must be a number' });
  }
  try {
    const user = db.prepare('SELECT id FROM users WHERE id = ?').get(parsedUserId);
    if (!user) {
      return reply.status(404).send({ error: 'User not found' });
    }
    const schedule = db.prepare(`
      SELECT cs.*, c.clam_value, c.claim_user_ids
      FROM chore_schedules cs JOIN chores c ON cs.chore_id = c.id
      WHERE cs.id = ?
    `).get(id);
    if (!schedule) {
      return reply.status(404).send({ error: 'Schedule not found' });
    }
    // A routine's schedules belong to the routine: assigning one by hand
    // is refused on PATCH the same way.
    const owner = routineOwning(schedule.chore_id);
    if (owner) return refuseRoutineEdit(reply, owner);
    if (schedule.user_id !== null) {
      return reply.status(409).send({ error: 'This chore is already assigned' });
    }
    // A split chore is already claimed, one share per person (issue #407):
    // a stale display still showing it in the pool must not claim it on
    // top of the split, or the claimer would hold a chore they cannot tick
    // and the nightly return would never take it back.
    if (parseSplitUserIds(schedule.split_user_ids) !== null) {
      return reply.status(409).send({ error: 'This chore is already split among several people' });
    }
    if (!schedule.visible) {
      return reply.status(409).send({ error: 'This chore is not available to claim' });
    }
    if (!(schedule.clam_value > 0)) {
      return reply.status(409).send({ error: 'Only bonus chores can be claimed from the pool' });
    }
    // Offered to some people only (issue #403): the list is the chore's, so
    // a sticky chore's card follows it too. Checked here as well as in the
    // widget, so another display or a direct request can't get past it; an
    // admin assigning the chore with PATCH is not a claim and is not held
    // to the list.
    if (!choreClaimers.mayClaim(schedule.claim_user_ids, parsedUserId)) {
      return reply.status(403).send({ error: 'This chore is not offered to this person', code: 'CHORE_NOT_OFFERED' });
    }

    // One open bonus chore per kid: an assigned bonus chore due today
    // that is not completed today blocks another claim — the same test
    // the widget runs first (hasOutstandingBonusChore), here so a second
    // display cannot race past it.
    const today = getTodayLocalDateString();
    if (hasOutstandingBonusChore(parsedUserId, today)) {
      return reply.status(409).send({ error: 'This person already has an outstanding bonus chore' });
    }

    db.prepare('UPDATE chore_schedules SET user_id = ?, visible = 1, pool_claimed_on = ? WHERE id = ?')
      .run(parsedUserId, today, id);
    // Claiming moves someone's set the same way an assignment does: the
    // daily "all regular chores done" bonus is re-checked for the new
    // owner, as PATCH does.
    awardDailyRegularBonusIfDue(parsedUserId, today);
    return withScheduleLists(db.prepare(`
      SELECT cs.*, c.title, c.description, c.clam_value, c.icon, c.claim_user_ids
      FROM chore_schedules cs JOIN chores c ON cs.chore_id = c.id
      WHERE cs.id = ?
    `).get(id));
  } catch (error) {
    console.error('Error claiming schedule:', error);
    reply.status(500).send({ error: 'Failed to claim chore' });
  }
});

// Splitting a bonus chore's Stars: the base share is the floor of the
// total over the people, and the leftover Stars go one each to the first
// people in the order given — 10 over 2 is 5 and 5, 7 over 2 is 4 and 3,
// 10 over 3 is 4, 3 and 3. The same rule runs in the widget
// (utils/choreHelpers.js splitStars) so the picker shows exactly what the
// server will assign.
function splitStars(total, count) {
  const base = Math.floor(total / count);
  const remainder = total % count;
  return Array.from({ length: count }, (_, i) => base + (i < remainder ? 1 : 0));
}

// Splitting a bonus chore from the pool among several people. The one pool
// schedule stays put: the split rides on it as `split_user_ids` /
// `split_shares` (two parallel JSON lists, modelled on
// prize_offers.split_user_ids), with the claim marker carrying today's
// date, so the nightly cleanup returns it to one chore again. Each
// person's share is theirs to tick — completing writes their share to
// their history row (chore_history.clam_value is already per row), so the
// chore keeps its definition, icon, follow-ups, list and history. At
// least two people are required — one person claiming is the claim route,
// not a split — and a split is refused when any share would be 0 Stars
// (more people than Stars).
fastify.post('/api/chore-schedules/:id/split-assign', async (request, reply) => {
  const { id } = request.params;
  const userIds = request.body?.userIds;
  if (!Array.isArray(userIds) || userIds.length < 2) {
    return reply.status(400).send({ error: 'userIds must list at least two people to split a bonus chore' });
  }
  const parsedUserIds = [];
  for (const raw of userIds) {
    const parsed = parseInt(raw, 10);
    if (Number.isNaN(parsed) || parsed <= 0) {
      return reply.status(400).send({ error: 'userIds must be household user ids' });
    }
    if (!parsedUserIds.includes(parsed)) parsedUserIds.push(parsed);
  }
  if (parsedUserIds.length < 2) {
    return reply.status(400).send({ error: 'userIds must list at least two different people to split a bonus chore' });
  }
  try {
    for (const userId of parsedUserIds) {
      const user = db.prepare('SELECT id FROM users WHERE id = ?').get(userId);
      if (!user) {
        return reply.status(404).send({ error: `User not found: ${userId}` });
      }
    }
    const schedule = db.prepare(`
      SELECT cs.*, c.title, c.description, c.clam_value, c.icon, c.claim_user_ids
      FROM chore_schedules cs JOIN chores c ON cs.chore_id = c.id
      WHERE cs.id = ?
    `).get(id);
    if (!schedule) {
      return reply.status(404).send({ error: 'Schedule not found' });
    }
    // A routine's schedules belong to the routine: assigning one by hand
    // is refused on PATCH the same way.
    const owner = routineOwning(schedule.chore_id);
    if (owner) return refuseRoutineEdit(reply, owner);
    if (schedule.user_id !== null) {
      return reply.status(409).send({ error: 'This chore is already assigned' });
    }
    // Already split: a stale display still showing it in the pool must not
    // split it again on top of the first split (issue #407) — the new split
    // would reset the claim date, so the first split's ticked shares would
    // read as open again.
    if (parseSplitUserIds(schedule.split_user_ids) !== null) {
      return reply.status(409).send({ error: 'This chore is already split among several people' });
    }
    if (!schedule.visible) {
      return reply.status(409).send({ error: 'This chore is not available to split' });
    }
    if (!(schedule.clam_value > 0)) {
      return reply.status(409).send({ error: 'Only bonus chores can be split from the pool' });
    }
    // A share of 0 Stars is not a bonus chore: splitting fewer Stars
    // than people would hand someone a 0-Star copy that counts toward
    // their daily bonus and never returns to the pool.
    if (parsedUserIds.length > schedule.clam_value) {
      return reply.status(400).send({ error: `Splitting ${schedule.clam_value} Stars among ${parsedUserIds.length} people would leave someone with 0 Stars` });
    }
    // Offered to some people only (issue #403): every person in the split
    // must be on the chore's list, as a claim is. Checked here as well as
    // in the widget, so another display or a direct request can't get
    // past it.
    for (const userId of parsedUserIds) {
      if (!choreClaimers.mayClaim(schedule.claim_user_ids, userId)) {
        return reply.status(403).send({ error: 'This chore is not offered to this person', code: 'CHORE_NOT_OFFERED' });
      }
    }

    // One open bonus chore per kid, the same test the claim route runs:
    // an assigned bonus chore due today that is not completed today blocks
    // the split for that person, so a second display cannot race past it.
    const today = getTodayLocalDateString();
    for (const userId of parsedUserIds) {
      if (hasOutstandingBonusChore(userId, today)) {
        const name = db.prepare('SELECT username FROM users WHERE id = ?').get(userId)?.username || userId;
        return reply.status(409).send({ error: `${name} already has an outstanding bonus chore` });
      }
    }

    const amounts = splitStars(schedule.clam_value, parsedUserIds.length);
    // One schedule, one update: the split never leaves half the family
    // assigned, and there is nothing else to collect on undo.
    db.prepare('UPDATE chore_schedules SET pool_claimed_on = ?, split_user_ids = ?, split_shares = ? WHERE id = ?')
      .run(today, JSON.stringify(parsedUserIds), JSON.stringify(amounts), id);
    // Splitting assigns someone's set the same way claiming does: the
    // daily "all regular chores done" bonus is re-checked for each new
    // holder, as the claim route does.
    for (const userId of parsedUserIds) {
      awardDailyRegularBonusIfDue(userId, today);
    }
    return { success: true, schedule: withScheduleLists(db.prepare(`
      SELECT cs.*, c.title, c.description, c.clam_value, c.icon, c.claim_user_ids
      FROM chore_schedules cs JOIN chores c ON cs.chore_id = c.id
      WHERE cs.id = ?
    `).get(id)) };
  } catch (error) {
    console.error('Error splitting schedule:', error);
    reply.status(500).send({ error: 'Failed to split bonus chore' });
  }
});

fastify.delete('/api/chore-schedules/:id', async (request, reply) => {
  const { id } = request.params;
  try {
    const existing = db.prepare('SELECT user_id, duration FROM chore_schedules WHERE id = ?').get(id);
    const assignee = existing?.user_id;
    // An any-day chore's open card goes with it (dropOpenAnyDayCards).
    if (existing?.duration === anyDayChores.ANY_DAY) dropOpenAnyDayCards(Number(id));
    const stmt = db.prepare('DELETE FROM chore_schedules WHERE id = ?');
    const info = stmt.run(id);
    if (info.changes === 0) {
      return reply.status(404).send({ error: 'Schedule not found' });
    }
    awardDailyBonusesAfterRemoval([assignee]);
    return { success: true, message: 'Schedule deleted successfully' };
  } catch (error) {
    console.error('Error deleting schedule:', error);
    reply.status(500).send({ error: 'Failed to delete schedule' });
  }
});

// Chore History routes
// chore_history.created_at is written by CURRENT_TIMESTAMP, so it is UTC with no
// zone marker and every consumer would read it as local time. Rows leave the API
// carrying an instant instead.
function withIsoCreatedAt(row) {
  if (!row || row.created_at === undefined) return row;
  return { ...row, created_at: sqliteUtcToIso(row.created_at) };
}

fastify.get('/api/chore-history', async (request, reply) => {
  try {
    const { user_id, date, date_from, date_to } = request.query;
    // The person's name and the chore a row belongs to come along, so a history
    // view can show and group them without a lookup per row. chore_id is null
    // when the schedule is gone; the row's title snapshot remains.
    let query = `
      SELECT ch.*, u.username, cs.chore_id
      FROM chore_history ch
      LEFT JOIN users u ON u.id = ch.user_id
      LEFT JOIN chore_schedules cs ON cs.id = ch.chore_schedule_id`;
    const conditions = [];
    const params = [];

    if (user_id !== undefined) {
      conditions.push('ch.user_id = ?');
      params.push(user_id);
    }
    if (date) {
      conditions.push('ch.date = ?');
      params.push(date);
    }
    if (date_from) {
      conditions.push('ch.date >= ?');
      params.push(date_from);
    }
    if (date_to) {
      conditions.push('ch.date <= ?');
      params.push(date_to);
    }

    if (conditions.length > 0) {
      query += ' WHERE ' + conditions.join(' AND ');
    }

    query += ' ORDER BY ch.date DESC, ch.created_at DESC, ch.id DESC';

    const rows = db.prepare(query).all(...params);
    return rows.map(withIsoCreatedAt);
  } catch (error) {
    console.error('Error fetching chore history:', error);
    reply.status(500).send({ error: 'Failed to fetch chore history' });
  }
});

fastify.get('/api/chore-history/user/:userId', async (request, reply) => {
  const { userId } = request.params;
  try {
    const rows = db.prepare('SELECT * FROM chore_history WHERE user_id = ? ORDER BY date DESC, created_at DESC').all(userId);
    return rows.map(withIsoCreatedAt);
  } catch (error) {
    console.error('Error fetching user history:', error);
    reply.status(500).send({ error: 'Failed to fetch user history' });
  }
});

fastify.get('/api/chore-history/summary/:userId', async (request, reply) => {
  const { userId } = request.params;
  try {
    const result = db.prepare('SELECT COALESCE(SUM(clam_value), 0) as total FROM chore_history WHERE user_id = ?').get(userId);
    return { user_id: parseInt(userId), clam_total: result.total };
  } catch (error) {
    console.error('Error getting clam summary:', error);
    reply.status(500).send({ error: 'Failed to get clam summary' });
  }
});

const CHORE_HISTORY_KINDS = new Set(['completion', 'daily_bonus', 'transfer_bonus', 'adjustment', 'missed', 'spent']);

fastify.post('/api/chore-history', async (request, reply) => {
  const { user_id, chore_schedule_id, date, clam_value, kind } = request.body;
  try {
    if (!user_id || !date) {
      return reply.status(400).send({ error: 'user_id and date are required' });
    }
    if (!normalizeDueDate(date).valid) {
      return reply.status(400).send({ error: 'date must be a real YYYY-MM-DD date' });
    }
    if (kind !== undefined && !CHORE_HISTORY_KINDS.has(kind)) {
      return reply.status(400).send({ error: `kind must be one of: ${[...CHORE_HISTORY_KINDS].join(', ')}` });
    }
    // The daily bonus is the server's to award, once per person and day
    // (awardDailyRegularBonusIfDue); a posted one would stack on top.
    if (kind === 'daily_bonus') {
      return reply.status(400).send({ error: 'daily_bonus is awarded by the server, not posted' });
    }
    const rowKind = kind || (chore_schedule_id ? 'completion' : 'adjustment');

    const stmt = db.prepare('INSERT INTO chore_history (user_id, chore_schedule_id, date, clam_value, kind) VALUES (?, ?, ?, ?, ?)');
    const info = stmt.run(user_id, chore_schedule_id || null, date, clam_value || 0, rowKind);
    return { id: info.lastInsertRowid, success: true };
  } catch (error) {
    console.error('Error adding history entry:', error);
    reply.status(500).send({ error: 'Failed to add history entry' });
  }
});

fastify.get('/api/chore-history/recent', async (request, reply) => {
  try {
    const days = parseInt(request.query.days || '7', 10);
    const since = new Date();
    since.setDate(since.getDate() - days);
    const sinceStr = `${since.getFullYear()}-${String(since.getMonth() + 1).padStart(2, '0')}-${String(since.getDate()).padStart(2, '0')}`;
    const rows = db.prepare(`
      SELECT ch.id, ch.date, ch.clam_value, ch.title, ch.kind, ch.created_at,
             u.username
      FROM chore_history ch
      LEFT JOIN users u ON ch.user_id = u.id
      WHERE ch.date >= ? AND ch.clam_value != 0
      ORDER BY ch.date DESC, ch.created_at DESC
    `).all(sinceStr);
    return rows.map(withIsoCreatedAt);
  } catch (error) {
    console.error('Error fetching recent chore history:', error);
    reply.status(500).send({ error: 'Failed to fetch recent chore history' });
  }
});

fastify.delete('/api/chore-history/:id', async (request, reply) => {
  const { id } = request.params;
  try {
    const stmt = db.prepare('DELETE FROM chore_history WHERE id = ?');
    const info = stmt.run(id);
    if (info.changes === 0) {
      return reply.status(404).send({ error: 'History entry not found' });
    }
    return { success: true, message: 'History entry deleted successfully' };
  } catch (error) {
    console.error('Error deleting history entry:', error);
    reply.status(500).send({ error: 'Failed to delete history entry' });
  }
});

// Household vacation state (issues #121/#72): written by the Admin Panel's
// vacation-mode save as the `vacation_mode` settings key —
// { enabled, startDate, endDate } ('YYYY-MM-DD', empty = unbounded). While
// active, the nightly job skips missed-chore logging so days off never count
// against completion rates, and the metrics plugin bridges streaks across
// those days.
function isVacationActiveOn(dateStr) {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('vacation_mode');
    if (!row || !row.value) return false;
    const vacation = JSON.parse(row.value);
    if (!vacation || vacation.enabled !== true) return false;
    if (vacation.startDate && dateStr < vacation.startDate) return false;
    if (vacation.endDate && dateStr > vacation.endDate) return false;
    return true;
  } catch {
    return false;
  }
}

// Returns the list of a user's regular (non-bonus) chore schedules that were
// due on `dateStr` ('YYYY-MM-DD' local). `referenceNow` anchors the snooze
// check: the award path uses real now (default); the nightly missed logger
// passes end-of-that-day so "snoozed through the day" excludes the chore
// (issue #72).
function getTodaysRegularChoresForUser(userId, dateStr, referenceNow = new Date()) {
  const allUserSchedules = db.prepare(`
    SELECT cs.*,
     c.clam_value,
     c.title,
     ps.duration AS parent_duration,
     EXISTS (
         SELECT 1
         FROM chore_history ch
         WHERE ch.chore_schedule_id = cs.id
           AND ch.user_id = cs.user_id
           AND ch.date = ?
           AND ch.kind = 'completion'
     ) AS completed_today
    FROM chore_schedules cs
    JOIN chores c
      ON cs.chore_id = c.id
    LEFT JOIN chore_schedules ps
      ON ps.id = cs.parent_schedule_id
    WHERE cs.user_id = ?
      AND cs.visible = 1
      AND NOT (
        cs.crontab IS NOT NULL
        AND cs.duration IN ('until-completed', 'once-completed', 'any-day')
      )
  `).all(dateStr, userId);

  const regularChores = allUserSchedules
    .filter(s => s.clam_value === 0)
    // Snoozed chores are deferred: hidden from the dashboard and neither
    // required for nor counted toward the daily completion bonus.
    .filter(s => !s.snoozed_until || new Date(s.snoozed_until) <= referenceNow);

  // The cron replay is anchored to the target date, not the wall clock, so
  // this works for past dates too.
  const todaysChores = [];
  for (const schedule of regularChores) {
    // A follow-up doesn't count on the day it appeared: it can arrive at 9 pm,
    // too late to be fair (issue #241). From the next day it counts like any
    // one-time chore. This drives both the daily bonus and missed logging.
    if (schedule.triggered_on && schedule.triggered_on === dateStr) {
      continue;
    }

    // An any-day chore's card is due on its period's last day only: until
    // then it holds back no bonus and logs no miss (services/anyDayChores.js).
    if (schedule.parent_duration === anyDayChores.ANY_DAY && !anyDayChores.anyDayChildDueOn(schedule, dateStr)) {
      continue;
    }

    // schedules without crontab are one-time and always part of today's chores
    if (!schedule.crontab) {
      todaysChores.push(schedule);
      continue;
    }

    // ensure only chores that are due today are part of today's chores
    if (scheduleFiresOnDate(schedule, dateStr)) {
      todaysChores.push(schedule);
    }
  }

  return todaysChores;
}

// --- Follow-up chores (issue #241) ---
// "When Run the dishwasher is done, give Unload the dishwasher to Liam, after
// 2 hours." A rule belongs to a chore. Completing that chore today gives each
// named person an ordinary one-time schedule of the follow-up chore, so the
// widget, clams, transfer, snooze, history and nightly cleanup all apply
// unchanged. A delay is a snooze: hidden, and out of the bonus, until it ends.
// No due date: a follow-up has none (issue #241), so it never reads as overdue.

const FOLLOWUP_MAX_PER_CHORE = 3;
const FOLLOWUP_MAX_DELAY_MINUTES = 7 * 24 * 60;

function parseFollowupUserIds(raw) {
  try {
    const ids = JSON.parse(raw || '[]');
    return Array.isArray(ids) ? ids.filter(Number.isInteger) : [];
  } catch {
    return [];
  }
}

function listChoreFollowups(choreId) {
  return db.prepare(`
    SELECT f.id, f.followup_chore_id, f.user_ids, f.delay_minutes, c.title
    FROM chore_followups f
    JOIN chores c ON c.id = f.followup_chore_id
    WHERE f.chore_id = ?
    ORDER BY f.sort_order, f.id
  `).all(choreId).map((row) => ({
    id: row.id,
    followup_chore_id: row.followup_chore_id,
    title: row.title,
    user_ids: parseFollowupUserIds(row.user_ids),
    delay_minutes: row.delay_minutes,
  }));
}

// Checks a replacement list of follow-ups for a chore. Returns { rules } ready
// to store, or { error } saying which one is wrong and why.
function validateChoreFollowups(choreId, input) {
  if (!Array.isArray(input)) return { error: 'followups must be a list.' };
  if (input.length > FOLLOWUP_MAX_PER_CHORE) {
    return { error: `A chore can have at most ${FOLLOWUP_MAX_PER_CHORE} follow-ups.` };
  }
  const choreExists = db.prepare('SELECT 1 FROM chores WHERE id = ?');
  const userExists = db.prepare('SELECT 1 FROM users WHERE id = ?');
  const rules = [];
  for (const [index, raw] of input.entries()) {
    const n = index + 1;
    const followupChoreId = Number(raw?.followup_chore_id);
    if (!Number.isInteger(followupChoreId) || !choreExists.get(followupChoreId)) {
      return { error: `Follow-up ${n}: choose a chore.` };
    }
    if (followupChoreId === choreId) {
      return { error: `Follow-up ${n}: a chore can't follow itself.` };
    }
    if (rules.some((rule) => rule.followupChoreId === followupChoreId)) {
      return { error: `Follow-up ${n}: that chore is already a follow-up.` };
    }
    const userIds = [];
    for (const rawId of Array.isArray(raw.user_ids) ? raw.user_ids : []) {
      const id = Number(rawId);
      if (!Number.isInteger(id) || id <= 0 || !userExists.get(id)) {
        return { error: `Follow-up ${n}: unknown person ${JSON.stringify(rawId)}.` };
      }
      if (!userIds.includes(id)) userIds.push(id);
    }
    if (!userIds.length) return { error: `Follow-up ${n}: choose at least one person.` };
    const delay = raw.delay_minutes === undefined || raw.delay_minutes === null || raw.delay_minutes === ''
      ? 0
      : Number(raw.delay_minutes);
    if (!Number.isInteger(delay) || delay < 0 || delay > FOLLOWUP_MAX_DELAY_MINUTES) {
      return { error: `Follow-up ${n}: the delay must be between 0 minutes and 7 days.` };
    }
    rules.push({ followupChoreId, userIds, delay });
  }

  // No loops: with these rules in place of the chore's current ones, no chain
  // of follow-ups may lead back to it. Chains (A, then B, then C) are fine.
  const next = new Map();
  for (const row of db.prepare('SELECT chore_id, followup_chore_id FROM chore_followups WHERE chore_id <> ?').all(choreId)) {
    if (!next.has(row.chore_id)) next.set(row.chore_id, []);
    next.get(row.chore_id).push(row.followup_chore_id);
  }
  const seen = new Set();
  const stack = rules.map((rule) => rule.followupChoreId);
  while (stack.length) {
    const current = stack.pop();
    if (current === choreId) return { error: 'These follow-ups would lead back to this chore.' };
    if (seen.has(current)) continue;
    seen.add(current);
    (next.get(current) || []).forEach((id) => stack.push(id));
  }
  return { rules };
}

// Give each follow-up of a just-completed chore to its people. Only a
// completion dated today hands work on: back-dated catch-ups in the Admin
// Panel don't. A person who still has an open follow-up from the same rule
// gets no second one. Runs inside the completion's transaction.
function createFollowupsForCompletion(schedule, date) {
  if (date !== getTodayLocalDateString()) return [];
  const rules = db.prepare('SELECT id, followup_chore_id, user_ids, delay_minutes FROM chore_followups WHERE chore_id = ? ORDER BY sort_order, id').all(schedule.chore_id);
  if (!rules.length) return [];

  const userExists = db.prepare('SELECT 1 FROM users WHERE id = ?');
  const openFollowup = db.prepare(`
    SELECT 1 FROM chore_schedules cs
    WHERE cs.followup_rule_id = ? AND cs.user_id = ? AND cs.visible = 1
      AND NOT EXISTS (SELECT 1 FROM chore_history h WHERE h.chore_schedule_id = cs.id AND h.kind = 'completion')
  `);
  const insert = db.prepare(`
    INSERT INTO chore_schedules
      (chore_id, user_id, crontab, duration, visible, snoozed_until, followup_rule_id, triggered_by_schedule_id, triggered_on)
    VALUES (?, ?, NULL, 'day-of', 1, ?, ?, ?, ?)
  `);

  const created = [];
  for (const rule of rules) {
    const snoozedUntil = rule.delay_minutes > 0
      ? new Date(Date.now() + rule.delay_minutes * 60 * 1000).toISOString()
      : null;
    for (const userId of parseFollowupUserIds(rule.user_ids)) {
      // A person removed since the rule was saved is skipped, not an error.
      if (!userExists.get(userId) || openFollowup.get(rule.id, userId)) continue;
      const info = insert.run(rule.followup_chore_id, userId, snoozedUntil, rule.id, schedule.id, date);
      created.push({ schedule_id: info.lastInsertRowid, user_id: userId, chore_id: rule.followup_chore_id });
    }
  }
  return created;
}

// Undoing a completion takes back the follow-ups it handed on that nobody has
// done yet. Ones already done are kept: that work really happened.
function removeOpenFollowupsFrom(scheduleId, date) {
  return db.prepare(`
    DELETE FROM chore_schedules
    WHERE triggered_by_schedule_id = ? AND triggered_on = ?
      AND NOT EXISTS (
        SELECT 1 FROM chore_history h
        WHERE h.chore_schedule_id = chore_schedules.id AND h.kind = 'completion'
      )
  `).run(scheduleId, date).changes;
}

// Awards the daily "all regular chores completed" bonus to a user if every regular
// chore due today is completed and the bonus hasn't already been recorded.
// Never removes points; safe to call any time a user's chore set changes (e.g. reassignment).
function awardDailyRegularBonusIfDue(userId, date) {
  // The day being completed decides, not today: a chore done for an earlier
  // day pays that day's bonus only when that day's chores are all done.
  const todaysChores = getTodaysRegularChoresForUser(userId, date);
  const uncompletedRegularChores = todaysChores.filter(cs => cs.completed_today == 0);

  if (!todaysChores.length || uncompletedRegularChores.length) {
    return;
  }

  const dailyRewardSetting = db.prepare('SELECT value FROM settings WHERE key = ?').get('daily_completion_clam_reward');
  const dailyReward = dailyRewardSetting ? parseInt(dailyRewardSetting.value, 10) : 2;

  // kind-based lookup (issue #72): unlike the old (clam_value = current
  // setting) tuple, this still matches bonuses awarded under an older reward.
  const bonusAlreadyAwarded = db.prepare(`
      SELECT id FROM chore_history
      WHERE user_id = ?
      AND date = ?
      AND kind = 'daily_bonus'
    `).get(userId, date);

  if (!bonusAlreadyAwarded) {
    db.prepare("INSERT INTO chore_history (user_id, chore_schedule_id, date, clam_value, title, kind) VALUES (?, NULL, ?, ?, ?, 'daily_bonus')").run(userId, date, dailyReward, 'Regular chores');

    // This is the one moment "everything on today's list is done" becomes true
    // for a user, and every route that can finish someone's day funnels through
    // here — completing a chore, receiving a transfer, or snoozing the last one
    // out of today. Emitting from inside the not-already-awarded branch gives
    // the celebration the same once-per-day semantics as the bonus itself
    // (issue #140).
    //
    // The event is emitted regardless of whether any display is configured to
    // celebrate: it is a factual domain signal that plugins may want, and the
    // CHORE_CELEBRATION_ENABLED setting is a presentation preference applied
    // client-side, exactly as CHORE_SOUND_ENABLED gates playback rather than data.
    const user = db.prepare('SELECT username FROM users WHERE id = ?').get(userId);
    pluginEvents.emit('chore.allCompleted', {
      userId,
      username: user ? user.username : null,
      date,
      reward: dailyReward,
    });
  }
}

// Deletes the user's daily-completion bonus row for the given date, if present.
// Used when uncompleting a regular chore, and by the transfer dialog's explicit
// "revoke current reward and assign" option (issue #122).
// A chore taken off people's day (its schedule or chore deleted, hidden, moved
// to other days, made a bonus chore, or a routine deleted) can leave the rest
// of their day done, as a snooze or a reassignment can (issue #298). Award-only
// like those: putting a chore back never takes the bonus away. `userIds` may
// repeat or hold null (an unassigned bonus chore); each person is checked once.
function awardDailyBonusesAfterRemoval(userIds) {
  const today = getTodayLocalDateString();
  for (const userId of new Set(userIds)) {
    if (userId) awardDailyRegularBonusIfDue(userId, today);
  }
}

// The people a chore's schedules are assigned to.
const assigneesOfChore = (choreId) => db.prepare('SELECT DISTINCT user_id FROM chore_schedules WHERE chore_id = ?')
  .all(choreId).map((row) => row.user_id);

function revokeDailyRegularBonus(userId, date) {
  const bonusEntry = db.prepare(`
      SELECT id FROM chore_history
      WHERE user_id = ?
      AND date = ?
      AND kind = 'daily_bonus'
    `).get(userId, date);

  if (bonusEntry) {
    db.prepare('DELETE FROM chore_history WHERE id = ?').run(bonusEntry.id);
  }
}

// Chore completion endpoints
// A chore done (or undone) for a day, shared by the chore routes and by
// Routines, which completes a routine's chore when its last step is ticked.
// { status, error } when it can't be, otherwise the result.
function completeChoreSchedule(input) {
  const { chore_schedule_id, user_id, date } = input || {};
  if (!chore_schedule_id || !user_id || !date) {
    return { status: 400, error: 'chore_schedule_id, user_id, and date are required' };
  }
  if (!normalizeDueDate(date).valid) {
    return { status: 400, error: 'date must be a real YYYY-MM-DD date' };
  }

  const schedule = db.prepare('SELECT cs.*, c.clam_value, c.title FROM chore_schedules cs JOIN chores c ON cs.chore_id = c.id WHERE cs.id = ?').get(chore_schedule_id);
  if (!schedule) {
    return { status: 404, error: 'Schedule not found' };
  }

  if (!schedule.visible) {
    return { status: 400, error: 'Schedule is not visible' };
  }

  // Only people in the split can tick it (issue #407): anyone else would
  // earn the chore's full Stars on top of the shares already paid out.
  // The card is no longer in the pool, so the dashboard cannot reach
  // this — but the API can, and a 409 closes it.
  const splitIds = parseSplitUserIds(schedule.split_user_ids);
  if (splitIds !== null && !splitIds.includes(Number(user_id))) {
    return { status: 409, error: 'Only people in the split can complete this chore' };
  }

  // A split member's share is done once they tick it — on or after the
  // split's claim date, not just today (issue #407): a half-done one-time
  // split stays split past midnight, so a today-only duplicate check
  // would let them tick the same share again tomorrow and pay the chore
  // twice over. The per-date check below still catches a same-day tick.
  if (splitIds !== null && splitDoneUserIds(schedule).includes(Number(user_id))) {
    return { status: 409, error: 'This person has already completed their share of the split' };
  }

  // A 'missed' row must not block completion (retroactive catch-up is
  // legitimate); it is replaced by the completion below (issue #72).
  const existing = db.prepare("SELECT id FROM chore_history WHERE chore_schedule_id = ? AND user_id = ? AND date = ? AND kind <> 'missed'").get(chore_schedule_id, user_id, date);
  if (existing) {
    return { status: 409, error: 'Chore already completed for this date' };
  }

  // Past its expiry, a chore is done only with a parent's approval (issue
  // #279). The widget asks for one (and the PIN); any other caller must say so.
  const late = choreExpiry.isExpired(schedule, date);
  if (late && input.parent_approved !== true) {
    return { status: 403, code: 'CHORE_EXPIRED', error: 'This chore has expired. A parent must approve completing it.' };
  }

  // One transaction: the completion and the follow-ups it hands on are
  // written together or not at all (issue #241).
  // A split share earns only that person's share: the history row carries
  // their Stars, not the chore's full Stars (issue #407). The chore's
  // follow-ups are still handed on per their rule, guarded per person
  // against duplicates (createFollowupsForCompletion).
  const earnedClams = splitShareForUser(schedule, user_id) ?? schedule.clam_value;
  const recordCompletion = db.transaction(() => {
    db.prepare("DELETE FROM chore_history WHERE chore_schedule_id = ? AND user_id = ? AND date = ? AND kind = 'missed'").run(chore_schedule_id, user_id, date);
    db.prepare("INSERT INTO chore_history (user_id, chore_schedule_id, date, clam_value, title, kind, approved_late) VALUES (?, ?, ?, ?, ?, 'completion', ?)")
      .run(user_id, chore_schedule_id, date, earnedClams, schedule.title, late ? 1 : 0);

    // Pay out a pending transfer bonus (attached by the parent when moving
    // this chore to a kid whose day was already complete) and clear it so it
    // pays only once.
    if (schedule.transfer_bonus_clams > 0) {
      db.prepare("INSERT INTO chore_history (user_id, chore_schedule_id, date, clam_value, title, kind) VALUES (?, ?, ?, ?, ?, 'transfer_bonus')").run(user_id, chore_schedule_id, date, schedule.transfer_bonus_clams, 'Transfer bonus');
      db.prepare('UPDATE chore_schedules SET transfer_bonus_clams = 0 WHERE id = ?').run(chore_schedule_id);
    }

    if (schedule.parent_schedule_id) {
      const parentSchedule = db.prepare('SELECT id, duration, interval FROM chore_schedules WHERE id = ?').get(schedule.parent_schedule_id);
      if (parentSchedule && parentSchedule.duration === 'once-completed') {
        const completionDate = parseDateOnlyToLocalDate(date);
        const nextDueDate = completionDate ? addIntervalToDate(completionDate, parentSchedule.interval) : null;
        const nextCrontab = buildDateCrontab(nextDueDate);

        if (nextCrontab) {
          db.prepare('UPDATE chore_schedules SET crontab = ?, visible = 1 WHERE id = ?').run(nextCrontab, parentSchedule.id);
        } else {
          console.warn(`Could not reschedule once-completed parent schedule ${parentSchedule.id}; invalid interval: ${parentSchedule.interval}`);
        }
      }
    }

    return createFollowupsForCompletion(schedule, date);
  });
  const followupsCreated = recordCompletion();

  // Announce this completion before awarding the daily bonus, because the
  // award emits chore.allCompleted. Emitting in the other order would tell a
  // subscriber the day was finished while the chore that finished it had not
  // been announced yet — a plugin counting completions would be one short.
  pluginEvents.emit('chore.completed', {
    userId: user_id,
    choreId: schedule.chore_id,
    scheduleId: chore_schedule_id,
    clamValue: earnedClams,
    date,
  });

  awardDailyRegularBonusIfDue(user_id, date);

  // Read the total after the award so the response includes the bonus.
  const totalResult = db.prepare('SELECT COALESCE(SUM(clam_value), 0) as total FROM chore_history WHERE user_id = ?').get(user_id);

  return { success: true, clam_total: totalResult.total, followups_created: followupsCreated };
}

fastify.post('/api/chores/complete', async (request, reply) => {
  try {
    const result = completeChoreSchedule(request.body);
    if (result.error) return reply.status(result.status).send({ error: result.error, ...(result.code ? { code: result.code } : {}) });
    return result;
  } catch (error) {
    console.error('Error completing chore:', error);
    reply.status(500).send({ error: 'Failed to complete chore' });
  }
});

function uncompleteChoreSchedule(input) {
  const { chore_schedule_id, user_id, date } = input || {};
  if (!chore_schedule_id || !user_id || !date) {
    return { status: 400, error: 'chore_schedule_id, user_id, and date are required' };
  }
  if (!normalizeDueDate(date).valid) {
    return { status: 400, error: 'date must be a real YYYY-MM-DD date' };
  }

  // kind-based lookup finds the actual completion record, never a transfer
  // payout or a stale missed row (issue #72).
  const history = db.prepare("SELECT id, clam_value FROM chore_history WHERE chore_schedule_id = ? AND user_id = ? AND date = ? AND kind = 'completion'").get(chore_schedule_id, user_id, date);
  if (!history) {
    return { status: 404, error: 'Completion record not found' };
  }

  db.prepare('DELETE FROM chore_history WHERE id = ?').run(history.id);

  // If completing this chore paid out a transfer bonus, take the payout back
  // and re-arm it on the schedule so re-completing pays again.
  const transferBonusRow = db.prepare("SELECT id, clam_value FROM chore_history WHERE chore_schedule_id = ? AND user_id = ? AND date = ? AND kind = 'transfer_bonus'").get(chore_schedule_id, user_id, date);
  if (transferBonusRow) {
    db.prepare('DELETE FROM chore_history WHERE id = ?').run(transferBonusRow.id);
    db.prepare('UPDATE chore_schedules SET transfer_bonus_clams = ? WHERE id = ?').run(transferBonusRow.clam_value, chore_schedule_id);
  }

  // if the uncompleted chore was a bonus chore (has clam value), don't remove the daily bonus when uncompleting
  if (!history.clam_value) {
    revokeDailyRegularBonus(user_id, date);
  }

  // Take back the follow-ups this completion handed on that nobody has done
  // yet: ticked by mistake, unticked, and Liam's "Unload" goes away (#241).
  const followupsRemoved = removeOpenFollowupsFrom(chore_schedule_id, date);

  const totalResult = db.prepare('SELECT COALESCE(SUM(clam_value), 0) as total FROM chore_history WHERE user_id = ?').get(user_id);

  // Mirror of chore.completed so plugins (and declarative reactions with a
  // negative factor) can compensate — without this, complete → uncomplete →
  // re-complete double-counts durable reaction effects.
  const uncompletedSchedule = db.prepare('SELECT chore_id FROM chore_schedules WHERE id = ?').get(chore_schedule_id);
  pluginEvents.emit('chore.uncompleted', {
    userId: user_id,
    choreId: uncompletedSchedule?.chore_id ?? null,
    scheduleId: chore_schedule_id,
    clamValue: history.clam_value,
    date,
  });

  return { success: true, clam_total: totalResult.total, followups_removed: followupsRemoved };
}

fastify.post('/api/chores/uncomplete', async (request, reply) => {
  try {
    const result = uncompleteChoreSchedule(request.body);
    if (result.error) return reply.status(result.status).send({ error: result.error });
    return result;
  } catch (error) {
    console.error('Error uncompleting chore:', error);
    reply.status(500).send({ error: 'Failed to uncomplete chore' });
  }
});

// User clam management endpoints
fastify.get('/api/users/:id/clams', async (request, reply) => {
  const { id } = request.params;
  try {
    const result = db.prepare('SELECT COALESCE(SUM(clam_value), 0) as total FROM chore_history WHERE user_id = ?').get(id);
    return { user_id: parseInt(id), clam_total: result.total };
  } catch (error) {
    console.error('Error getting user clams:', error);
    reply.status(500).send({ error: 'Failed to get user clams' });
  }
});

fastify.post('/api/users/:id/clams/add', async (request, reply) => {
  const { id } = request.params;
  const { amount, date } = request.body;
  try {
    if (!amount || amount <= 0) {
      return reply.status(400).send({ error: 'Valid positive amount is required' });
    }
    if (!normalizeDueDate(date).valid) {
      return reply.status(400).send({ error: 'date must be a real YYYY-MM-DD date' });
    }

    const useDate = date || getTodayLocalDateString();
    db.prepare("INSERT INTO chore_history (user_id, chore_schedule_id, date, clam_value, title, kind) VALUES (?, NULL, ?, ?, ?, 'adjustment')").run(id, useDate, amount, 'Adjustment');

    const result = db.prepare('SELECT COALESCE(SUM(clam_value), 0) as total FROM chore_history WHERE user_id = ?').get(id);
    pluginEvents.emit('clam.deposited', { userId: parseInt(id), amount, newTotal: result.total });
    return { success: true, clam_total: result.total };
  } catch (error) {
    console.error('Error adding clams:', error);
    reply.status(500).send({ error: 'Failed to add clams' });
  }
});

fastify.post('/api/users/:id/clams/reduce', async (request, reply) => {
  const { id } = request.params;
  const { amount, kind, title } = request.body;
  try {
    if (!amount || amount <= 0) {
      return reply.status(400).send({ error: 'Valid positive amount is required' });
    }
    // 'spent' = prize redemption / spending (default); 'adjustment' lets the
    // admin clam editor mark corrections distinctly.
    const rowKind = kind === undefined ? 'spent' : kind;
    if (rowKind !== 'spent' && rowKind !== 'adjustment') {
      return reply.status(400).send({ error: "kind must be 'spent' or 'adjustment'" });
    }
    // Optional note recording WHAT was spent on (e.g. "Toy store" from the
    // avatar quick-spend) — lands in the ledger and metrics.
    const trimmedTitle = typeof title === 'string' ? title.trim().slice(0, 120) : '';

    const currentResult = db.prepare('SELECT COALESCE(SUM(clam_value), 0) as total FROM chore_history WHERE user_id = ?').get(id);
    if (currentResult.total < amount) {
      return reply.status(400).send({ error: `Not enough ${points.readPoints(db).name}` });
    }

    // Non-destructive spend (issue #72): record a negative ledger row instead
    // of the old FIFO delete/mutate of earned rows. Balances are
    // SUM(clam_value) everywhere, so totals are unchanged — but history no
    // longer shrinks retroactively when clams are spent.
    const useDate = getTodayLocalDateString();
    db.prepare('INSERT INTO chore_history (user_id, chore_schedule_id, date, clam_value, title, kind) VALUES (?, NULL, ?, ?, ?, ?)').run(
      id,
      useDate,
      -amount,
      trimmedTitle || (rowKind === 'spent' ? 'Spent' : 'Adjustment'),
      rowKind
    );

    const result = db.prepare('SELECT COALESCE(SUM(clam_value), 0) as total FROM chore_history WHERE user_id = ?').get(id);
    pluginEvents.emit('clam.withdrawn', { userId: parseInt(id), amount, newTotal: result.total });
    return { success: true, clam_total: result.total };
  } catch (error) {
    console.error('Error reducing clams:', error);
    reply.status(500).send({ error: 'Failed to reduce clams' });
  }
});


// User routes (updated to calculate clam_total from history)
fastify.get('/api/users', async (request, reply) => {
  try {
    // Admin-chosen display order (issue #134). Every consumer — the chore
    // widget columns, assignment dropdowns, transfer and split pickers —
    // renders in the order returned here, so this one clause orders them all.
    const users = db.prepare('SELECT id, username, email, profile_picture, sort_order FROM users ORDER BY sort_order, id').all();

    const usersWithClams = users.map(user => {
      const clamResult = db.prepare('SELECT COALESCE(SUM(clam_value), 0) as total FROM chore_history WHERE user_id = ?').get(user.id);
      return {
        ...user,
        clam_total: clamResult.total
      };
    });

    return usersWithClams;
  } catch (error) {
    console.error('Error fetching users:', error);
    reply.status(500).send({ error: 'Failed to fetch users' });
  }
});

fastify.post('/api/users', async (request, reply) => {
  const { email, profile_picture } = request.body;
  const username = trimmed(request.body.username);
  try {
    // New users land at the end of the display order.
    const maxOrder = db.prepare('SELECT MAX(sort_order) as max FROM users').get();
    const stmt = db.prepare('INSERT INTO users (username, email, profile_picture, sort_order) VALUES (?, ?, ?, ?)');
    const info = stmt.run(username, email, profile_picture, (maxOrder?.max ?? 0) + 1);
    return { id: info.lastInsertRowid };
  } catch (error) {
    console.error('Error adding user:', error);
    reply.status(500).send({ error: 'Failed to add user' });
  }
});

// Set the display order (issue #134). The client sends the full desired order
// and the server just persists it — same contract as the tab reorder endpoint.
// Registered before /api/users/:id; find-my-way matches the static path first.
fastify.patch('/api/users/reorder', async (request, reply) => {
  const { orderedUserIds } = request.body || {};
  try {
    if (!Array.isArray(orderedUserIds) || orderedUserIds.some((id) => !Number.isInteger(id))) {
      return reply.status(400).send({ error: 'orderedUserIds must be an array of user ids' });
    }

    // The bonus pseudo-user (id 0) never renders on the dashboard and keeps
    // sort_order 0, so it stays pinned first and is not reorderable.
    const reorderable = db.prepare('SELECT id FROM users WHERE id != 0').all().map((row) => row.id);
    const unique = new Set(orderedUserIds);
    const coversEveryUser = unique.size === orderedUserIds.length
      && orderedUserIds.length === reorderable.length
      && reorderable.every((id) => unique.has(id));
    if (!coversEveryUser) {
      return reply.status(400).send({ error: 'orderedUserIds must list every reorderable user exactly once' });
    }

    // Dense 1..n keeps bonus (0) first; no UNIQUE constraint here, so unlike
    // the tab reorder this needs no temporary-value pass.
    const applyOrder = db.transaction((ids) => {
      const stmt = db.prepare('UPDATE users SET sort_order = ? WHERE id = ?');
      ids.forEach((id, index) => stmt.run(index + 1, id));
    });
    applyOrder(orderedUserIds);

    return { success: true, orderedUserIds };
  } catch (error) {
    console.error('Error reordering users:', error);
    reply.status(500).send({ error: 'Failed to reorder users' });
  }
});

// NEW: Endpoint to update user profile
fastify.patch('/api/users/:id', async (request, reply) => {
  const { id } = request.params;
  const { email, profile_picture } = request.body;
  const username = trimmed(request.body.username);
  try {
    const stmt = db.prepare('UPDATE users SET username = ?, email = ?, profile_picture = ? WHERE id = ?');
    const info = stmt.run(username, email, profile_picture, id);
    if (info.changes === 0) {
      return reply.status(404).send({ error: 'User not found' });
    }
    return { success: true, message: 'User updated successfully' };
  } catch (error) {
    console.error('Error updating user:', error);
    reply.status(500).send({ error: 'Failed to update user' });
  }
});

// Default avatar bank (issue #132): bundled art users can pick instead of
// uploading a photo. Listed in a stable, curated order — people first
// (each in five skin tones), then the fun ones.
const DEFAULT_AVATAR_ORDER = ['mom', 'dad', 'girl', 'boy', 'cat', 'dog', 'fish', 'alpaca', 'chicken', 'dino', 'robot', 'unicorn', 'frog'];

fastify.get('/api/avatars/defaults', async (request, reply) => {
  try {
    let files = [];
    try {
      files = fsSync.readdirSync(AVATARS_UPLOAD_DIR).filter((f) => f.endsWith('.svg'));
    } catch {
      files = [];
    }
    const rank = (f) => {
      const base = f.replace(/\.svg$/, '');
      const prefix = base.replace(/-\d+$/, '');
      const idx = DEFAULT_AVATAR_ORDER.indexOf(prefix);
      return [idx === -1 ? DEFAULT_AVATAR_ORDER.length : idx, base];
    };
    files.sort((a, b) => {
      const [ra, na] = rank(a);
      const [rb, nb] = rank(b);
      return ra - rb || na.localeCompare(nb);
    });
    // profile_picture values are relative to /Uploads/users/, so the stored
    // filename for a default is "defaults/<file>".
    return files.map((f) => ({
      filename: `defaults/${f}`,
      name: f.replace(/\.svg$/, '').replace(/-\d+$/, '').replace(/^./, (c) => c.toUpperCase()),
    }));
  } catch (error) {
    console.error('Error listing default avatars:', error);
    reply.status(500).send({ error: 'Failed to list default avatars' });
  }
});

// Select a default avatar as a user's profile picture. Unlike photo uploads
// this is safe to allow in demo mode.
fastify.post('/api/users/:id/avatar', async (request, reply) => {
  const { id } = request.params;
  const { filename } = request.body || {};
  try {
    if (typeof filename !== 'string' || !/^defaults\/[a-z0-9-]+\.svg$/.test(filename)) {
      return reply.status(400).send({ error: 'filename must be a default avatar (defaults/<name>.svg)' });
    }
    const base = filename.slice('defaults/'.length);
    if (!fsSync.existsSync(path.join(AVATARS_UPLOAD_DIR, base))) {
      return reply.status(404).send({ error: 'Unknown default avatar' });
    }
    const info = db.prepare('UPDATE users SET profile_picture = ? WHERE id = ?').run(filename, id);
    if (info.changes === 0) {
      return reply.status(404).send({ error: 'User not found' });
    }
    return { success: true, filename };
  } catch (error) {
    console.error('Error setting default avatar:', error);
    reply.status(500).send({ error: 'Failed to set avatar' });
  }
});

// NEW: Endpoint to upload user profile picture
fastify.post('/api/users/:id/upload-picture', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    const { id } = request.params;
    console.log(`Upload picture request for user ${id}`);

    const data = await request.file();

    if (!data) {
      console.log('No file uploaded');
      return reply.status(400).send({ error: 'No file uploaded' });
    }

    console.log('File received:', data.filename, 'Type:', data.mimetype);

    // The type, and the stored extension, come from the file's bytes.
    const buffer = await data.toBuffer();
    const sniffed = sniffImage(buffer);
    if (!sniffed || !['jpg', 'png', 'gif'].includes(sniffed.ext)) {
      console.log('Invalid file type:', data.mimetype);
      return reply.status(400).send({ error: 'Only image files (JPEG, PNG, GIF) are allowed' });
    }

    // Create users directory if it doesn't exist
    const usersDir = path.join(__dirname, 'uploads', 'users');
    await fs.mkdir(usersDir, { recursive: true });

    // Generate unique filename
    const filename = `user_${id}_${Date.now()}.${sniffed.ext}`;
    const filepath = path.join(usersDir, filename);

    console.log('Saving file to:', filepath);

    // Save file
    await fs.writeFile(filepath, buffer);
    console.log('File saved successfully');

    // Update user record
    const stmt = db.prepare('UPDATE users SET profile_picture = ? WHERE id = ?');
    const info = stmt.run(filename, id);

    console.log('Database update:', info);

    if (info.changes === 0) {
      // Clean up uploaded file if user doesn't exist
      await fs.unlink(filepath);
      console.log('User not found, file deleted');
      return reply.status(404).send({ error: 'User not found' });
    }

    console.log('Profile picture uploaded successfully:', filename);

    return {
      success: true,
      message: 'Profile picture uploaded successfully',
      filename: filename
    };
  } catch (error) {
    console.error('Error uploading profile picture:', error);
    reply.status(500).send({ error: 'Failed to upload profile picture' });
  }
});

// Endpoint to delete a user
fastify.delete('/api/users/:id', async (request, reply) => {
  const { id } = request.params;
  try {
    // Optional: Delete associated chores first if desired, or set user_id to NULL
    // db.prepare('DELETE FROM chores WHERE user_id = ?').run(id);\
    const stmt = db.prepare('DELETE FROM users WHERE id = ?');
    const info = stmt.run(id);
    if (info.changes === 0) {
      return reply.status(404).send({ error: 'User not found' });
    }
    // They come off every chore's "who can take this" list. A list left
    // empty is offered to nobody until an admin picks again: opening a
    // kids' chore to everyone would be the bigger surprise (issue #403).
    const setClaimers = db.prepare('UPDATE chores SET claim_user_ids = ? WHERE id = ?');
    for (const row of db.prepare('SELECT id, claim_user_ids FROM chores WHERE claim_user_ids IS NOT NULL').all()) {
      const left = choreClaimers.withoutUser(row.claim_user_ids, id);
      if (left !== row.claim_user_ids) setClaimers.run(left, row.id);
    }
    return { success: true, message: 'User deleted successfully' };
  } catch (error) {
    console.error('Error deleting user:', error);
    reply.status(500).send({ error: 'Failed to delete user' });
  }
});


// Calendar routes (existing)
fastify.get('/api/calendar', async (request, reply) => {
  try {
    const rows = db.prepare('SELECT * FROM events').all();
    return rows;
  } catch (error) {
    console.error('Error fetching events:', error);
    reply.status(500).send({ error: 'Failed to fetch events' });
  }
});

fastify.post('/api/calendar', async (request, reply) => {
  const { user_id, summary, start, end, description } = request.body;
  try {
    const stmt = db.prepare('INSERT INTO events (user_id, summary, start, end, description) VALUES (?, ?, ?, ?, ?)');
    const info = stmt.run(user_id, summary, start, end, description);
    return { id: info.lastInsertRowid };
  } catch (error) {
    console.error('Error adding event:', error);
    reply.status(500).send({ error: 'Failed to add event' });
  }
});

fastify.get('/api/calendar/ics', async (request, reply) => {
  try {
    const rows = db.prepare('SELECT * FROM events').all();
    const calendar = ical({ name: 'HomeGlow Calendar' });
    rows.forEach((event) => {
      calendar.createEvent({
        start: new Date(event.start),
        end: new Date(event.end),
        summary: event.summary,
        description: event.description,
      });
    });
    reply.header('Content-Type', 'text/calendar');
    return calendar.toString();
  } catch (error) {
    console.error('Error generating iCalendar:', error);
    reply.status(500).send('Failed to generate iCalendar');
  }
});

// `source` is 'setting' (chosen in the Admin Panel), 'env' (TZ), 'host' (the
// machine's own zone) or 'default'. `fallbackTimezone`/`fallbackSource` are
// what clearing the setting would go back to.
const timezonePayload = () => ({
  timezone: APP_TIMEZONE,
  source: APP_TIMEZONE_STATE.source,
  envTimezone: APP_TIMEZONE_STATE.envTimezone,
  fallbackTimezone: APP_TIMEZONE_STATE.fallbackTimezone,
  fallbackSource: APP_TIMEZONE_STATE.fallbackSource,
});

fastify.get('/api/timezone', async (request, reply) => {
  return reply.send(timezonePayload());
});

// Set the household time zone (issue #193), or clear it with null to go back
// to TZ from the environment. Validated here because Node would accept any
// string and quietly run on UTC.
fastify.put('/api/timezone', async (request, reply) => {
  if (demoBlocked(reply)) return;
  const requested = request.body?.timezone;
  try {
    if (requested === null || requested === '') {
      db.prepare('DELETE FROM settings WHERE key = ?').run(appTimezone.SETTING_KEY);
      applyAppTimezone(null);
    } else {
      const canonical = appTimezone.canonicalTimeZone(requested);
      if (!canonical) {
        return reply.status(400).send({ error: `Unknown time zone: ${String(requested).slice(0, 64)}` });
      }
      db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(appTimezone.SETTING_KEY, canonical);
      applyAppTimezone(canonical);
    }
    return timezonePayload();
  } catch (error) {
    console.error('Error saving time zone:', error);
    return reply.status(500).send({ error: 'Failed to save time zone' });
  }
});

// Demo-mode status for the client (banner, first-run seeding, PIN skip).
fastify.get('/api/demo', async () => {
  return { demo: DEMO_MODE, resetHours: DEMO_MODE ? DEMO_RESET_HOURS : null };
});

// Weather (issue #57). The provider — OpenWeatherMap, Home Assistant, or the
// demo snapshot — is chosen server-side, so credentials never reach a browser
// and one upstream call serves every display in the house.
fastify.get('/api/weather', async (request, reply) => {
  try {
    const { location, lat, lon, units, lang, refresh } = request.query || {};
    const payload = await weatherService.getWeather(db, {
      locationQuery: location,
      lat: lat === undefined ? undefined : Number(lat),
      lon: lon === undefined ? undefined : Number(lon),
      units: units === 'metric' ? 'metric' : 'imperial',
      lang: String(lang || 'en').split('-')[0],
      demoMode: DEMO_MODE,
      forceRefresh: refresh === '1' || refresh === 'true',
    });
    return payload;
  } catch (error) {
    // Provider errors already carry a status (401 bad credentials, 404 unknown
    // location, 503 unreachable); anything else is ours.
    const status = Number.isInteger(error.status) ? error.status : 500;
    console.error('Error fetching weather:', error.message);
    return reply.status(status).send({ error: error.message || 'Failed to fetch weather.' });
  }
});

// The current condition only, for a theme's weather scenes (#247). Answered
// from any fresh reading of the place, so a display polling it every few
// minutes costs no upstream calls a weather widget has already made.
fastify.get('/api/weather/condition', async (request, reply) => {
  try {
    const { lat, lon } = request.query || {};
    const toNumber = (value) => (value === undefined || value === '' ? undefined : Number(value));
    return await weatherService.getCondition(db, {
      lat: toNumber(lat),
      lon: toNumber(lon),
      demoMode: DEMO_MODE,
    });
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 500;
    console.error('Error fetching weather condition:', error.message);
    return reply.status(status).send({ error: error.message || 'Failed to fetch the weather condition.' });
  }
});

// Resolve a free-text location to coordinates. Used by the weather widget's
// settings dialog and by auto dark mode, both of which used to call
// OpenWeatherMap's geocoder from the browser with the raw API key.
fastify.get('/api/weather/geocode', async (request, reply) => {
  try {
    const query = String(request.query?.q || '').trim();

    // The demo's weather is always New York, whatever a visitor asks for, so
    // every lookup resolves there too. That also keeps visitors' text from
    // being sent on to a geocoder.
    if (DEMO_MODE) {
      const { DEMO_PLACE } = require('./services/weather/demo');
      return { lat: DEMO_PLACE.lat, lon: DEMO_PLACE.lon, resolvedName: DEMO_PLACE.name };
    }

    // With no query, report the provider's own location where it has one. A
    // Home Assistant household already told HA where it lives, so auto dark
    // mode should not need a second answer — or an OpenWeatherMap key.
    if (!query) {
      if (weatherService.getConfiguredProvider(db) === weatherService.PROVIDERS.HOMEASSISTANT
        && homeAssistant.isConfigured(db)) {
        const config = await homeAssistant.homeAssistantFetch(db, 'GET', '/api/config');
        if (Number.isFinite(config?.latitude) && Number.isFinite(config?.longitude)) {
          return {
            lat: config.latitude,
            lon: config.longitude,
            resolvedName: config.location_name || '',
          };
        }
      }
      return reply.status(400).send({ error: 'A location query is required.' });
    }

    // Open-Meteo is keyless: its own geocoder resolves the query, so a
    // household with no OpenWeatherMap key can still set a location — in
    // the weather widget's settings dialog and in Admin → Look →
    // Appearance, both of which save through this route.
    if (weatherService.getConfiguredProvider(db) === weatherService.PROVIDERS.OPENMETEO) {
      const openMeteo = require('./services/weather/openmeteo');
      const resolved = await openMeteo.resolveCoordinates(query);
      return { lat: resolved.lat, lon: resolved.lon, resolvedName: resolved.name || '' };
    }

    const apiKey = db.prepare('SELECT value FROM settings WHERE key = ?').get('WEATHER_API_KEY')?.value;
    if (!apiKey) {
      return reply.status(400).send({
        error: 'Geocoding needs an OpenWeatherMap API key. Save one in the Connections tab, or let Home Assistant supply the location.',
      });
    }

    const openWeatherMap = require('./services/weather/openweathermap');
    const resolved = await openWeatherMap.resolveCoordinates(query, apiKey);
    return { lat: resolved.lat, lon: resolved.lon, resolvedName: resolved.name || '' };
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 500;
    console.error('Error geocoding location:', error.message);
    return reply.status(status).send({ error: error.message || 'Failed to resolve location.' });
  }
});

// Sunrise/sunset for auto dark mode. Computed from coordinates rather than
// fetched, so the theme switches on schedule with no weather provider
// configured and no API key held.
fastify.get('/api/sun', async (request, reply) => {
  const lat = Number(request.query?.lat);
  const lon = Number(request.query?.lon);

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return reply.status(400).send({ error: 'lat and lon are required.' });
  }

  const times = computeSunTimes(lat, lon);
  return {
    sunrise: times.sunrise,
    sunset: times.sunset,
    alwaysUp: times.alwaysUp,
    alwaysDown: times.alwaysDown,
  };
});

function deserializeSettingValue(value) {
  if (typeof value !== 'string') {
    return value;
  }

  const trimmed = value.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) {
    return value;
  }

  try {
    const parsed = JSON.parse(trimmed);
    return parsed !== null && typeof parsed === 'object' ? parsed : value;
  } catch {
    return value;
  }
}

// Settings that must never be serialized to a client. GET /api/settings is
// unauthenticated and returns the whole table, so anything secret has to be
// filtered here rather than merely encrypted at rest — the ciphertext is still
// not something to hand out. Connection state for these lives behind the
// /api/connections/* status routes, which report booleans and previews instead.
const REDACTED_SETTING_KEYS = new Set([
  'GOOGLE_CLIENT_SECRET_ENC',
  homeAssistant.TOKEN_KEY,
  // The OpenWeatherMap key used to be handed to every browser so the widget
  // could call the API itself. Now that weather is fetched server-side, nothing
  // on the client needs it — the Admin Panel shows whether one is stored via
  // GET /api/connections/weather/status and writes a replacement blind.
  'WEATHER_API_KEY',
  // The push key's private half (services/notifications.js); only the server signs.
  notifications.PRIVATE_KEY_SETTING,
  // The ntfy access token (services/ntfy.js); GET /api/notifications/ntfy says whether one is set.
  ntfyService.TOKEN_SETTING,
  // Signs plugin tokens (utils/pluginRequestPolicy.js).
  pluginRequestPolicy.TOKEN_SECRET_SETTING,
]);

// Convert an array of {key, value} settings rows into a single {key: value}
// object, deserializing any JSON-encoded values and dropping secrets.
const rowsToSettingsObject = (rows) => rows.reduce((acc, row) => {
  if (REDACTED_SETTING_KEYS.has(row.key)) return acc;
  acc[row.key] = deserializeSettingValue(row.value);
  return acc;
}, {});

// Settings lookup shared by both read routes. `keys` entries may carry `*`
// wildcards; an empty list means the whole table. Secrets are dropped by
// rowsToSettingsObject, so neither route can return them.
function selectSettings(keys) {
  let query = 'SELECT key, value FROM settings';
  if (keys.length) {
    query += ' WHERE ' + keys.map(() => 'key LIKE ?').join(' OR ');
  }
  return db.prepare(query).all(...keys.map((key) => key.replaceAll('*', '%')));
}

// A comma-separated `keys` query param, e.g. ?keys=default_language,PHOTO_WIDGET_*
// Absent or empty means "no filter" and the whole table comes back, which is
// what this route has always done.
function parseSettingsKeysParam(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return [];
  return raw.split(',').map((key) => key.trim()).filter((key) => key !== '');
}

// NEW: API Endpoints for Settings (including API keys)
fastify.get('/api/settings', async (request, reply) => {
  try {
    console.log('=== FETCHING SETTINGS ===');
    const rows = selectSettings(parseSettingsKeysParam(request.query?.keys));
    // Never log the rows: they hold secrets (WEATHER_API_KEY and the rest of
    // REDACTED_SETTING_KEYS) that the response itself leaves out.
    const settings = rowsToSettingsObject(rows);
    return settings;
  } catch (error) {
    console.error('Error fetching settings:', error);
    reply.status(500).send({ error: 'Failed to fetch settings' });
  }
});

fastify.post('/api/settings/search', async (request, reply) => {
  try {
    console.log('=== SEARCHING SETTINGS ===');
    // coerce the request body to array of strings to search the settings database by key:
    const keys = Array.isArray(request.body) ? request.body : [request.body];
    // selectSettings calls replaceAll on each key, so anything but a string
    // (a number, an object, no body) threw and answered 500.
    if (!keys.every((key) => typeof key === 'string')) {
      return reply.status(400).send({ error: 'Body must be a setting key or an array of setting keys' });
    }

    // Kept as-is: this is a documented plugin endpoint (plugin-development.md),
    // so third-party plugins call it and it stays supported. GET /api/settings
    // with ?keys= is the preferred read for new callers.
    const rows = selectSettings(keys);
    // Never log the rows: they hold secrets (WEATHER_API_KEY and the rest of
    // REDACTED_SETTING_KEYS) that the response itself leaves out.
    const settings = rowsToSettingsObject(rows);
    return settings;
  } catch (error) {
    console.error('Error fetching settings:', error);
    reply.status(500).send({ error: 'Failed to fetch settings' });
  }
});

fastify.post('/api/settings', async (request, reply) => {
  const { key, value } = request.body;
  // The key only, never the value: it may be a secret (REDACTED_SETTING_KEYS).
  console.log(`=== SAVING SETTING === Key: ${key}`);

  if (!key || value === undefined) {
    console.log('ERROR: Missing key or value');
    return reply.status(400).send({ error: 'Key and value are required.' });
  }
  // Saving the zone has to validate it and switch the running server over;
  // a raw write here would do neither.
  if (key === appTimezone.SETTING_KEY) {
    return reply.status(400).send({ error: 'Use PUT /api/timezone to change the time zone.' });
  }
  try {
    // Redacted settings are never sent to the client, so the Admin Panel edits
    // them blind and submits an empty string when the user did not retype one.
    // Treat that as "leave it alone" rather than as "delete it" — otherwise
    // saving any other field on the same form would silently wipe the secret.
    if (REDACTED_SETTING_KEYS.has(key) && String(value).trim() === '') {
      console.log(`Skipping blank write to redacted setting '${key}' (left unchanged).`);
      return { success: true, message: `Setting '${key}' left unchanged.` };
    }

    // The points name and emoji are shown on every display, so they are kept
    // short and tidy here too; '' means the default (utils/points.js).
    const pointsValue = points.normalizePointsSetting(key, value);
    const stored = pointsValue === undefined ? value : pointsValue;

    // Use INSERT OR REPLACE to either insert a new setting or update an existing one
    const stmt = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    const result = stmt.run(key, stored);
    console.log('Database insert result:', result);

    // Verify the setting was saved
    const verification = db.prepare('SELECT key, value FROM settings WHERE key = ?').get(key);
    console.log('Verification query result: saved', !!verification);

    // Changing the provider or its credentials invalidates anything cached
    // under the old configuration.
    if (key === 'WEATHER_API_KEY' || key === weatherService.PROVIDER_SETTING_KEY) {
      weatherService.clearCache();
    }

    return { success: true, message: `Setting '${key}' saved successfully.` };
  } catch (error) {
    console.error(`Error saving setting '${key}':`, error);
    reply.status(500).send({ error: `Failed to save setting '${key}'` });
  }
});

// Tabs API Endpoints
fastify.get('/api/devices/:deviceName/tabs', async (request, reply) => {
  const { deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }

  try {
    const tabs = db.prepare('SELECT * FROM tabs WHERE device_name = ? ORDER BY number ASC').all(deviceName);
    const lastModifiedMs = getDeviceUpdateTimeMs(deviceName);
    // region #98 - expected to get removed in the future (legacy empty-tabs API fallback)
    if (tabs.length === 0) {
      return sendJsonWithConditionalCache(request, reply, [buildDefaultHomeTab(deviceName)], null);
    }
    // endRegion #98
    return sendJsonWithConditionalCache(request, reply, tabs, lastModifiedMs);
  } catch (error) {
    console.error('Error fetching tabs:', error);
    reply.status(500).send({ error: 'Failed to fetch tabs' });
  }
});

fastify.post('/api/devices/:deviceName/tabs', async (request, reply) => {
  const { deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }
  ensureDeviceExists(deviceName);
  const { label, icon, show_label } = request.body;

  if (!label || !icon) {
    return reply.status(400).send({ error: 'Label and icon are required' });
  }

  try {
    const maxOrder = db.prepare('SELECT MAX(number) as max FROM tabs WHERE device_name = ?').get(deviceName);
    const nextTabNumber = (maxOrder.max || 0) + 1;

    const stmt = db.prepare('INSERT INTO tabs (device_name, label, icon, show_label, number, config_json) VALUES (?, ?, ?, ?, ?, ?) RETURNING *');
    const row = stmt.get(deviceName, label, icon, show_label ? 1 : 0, nextTabNumber, '{}');
    touchDeviceUpdateTime(deviceName);

    return row;
  } catch (error) {
    console.error('Error creating tab:', error);
    reply.status(500).send({ error: 'Failed to create tab' });
  }
});

fastify.patch('/api/devices/:deviceName/tabs/:tabNumber', async (request, reply) => {
  const { deviceName, tabNumber } = request.params;
  const { label, icon, show_label } = request.body;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }
  ensureDeviceExists(deviceName);
  if (parseInt(tabNumber) === 1) {
    return reply.status(400).send({ error: 'Cannot modify home tab' });
  }

  try {
    const updates = [];
    const values = [];

    if (label !== undefined) {
      updates.push('label = ?');
      values.push(label);
    }
    if (icon !== undefined) {
      updates.push('icon = ?');
      values.push(icon);
    }
    if (show_label !== undefined) {
      updates.push('show_label = ?');
      values.push(show_label ? 1 : 0);
    }

    if (updates.length === 0) {
      return reply.status(400).send({ error: 'No fields to update' });
    }

    values.push(tabNumber);
    values.push(deviceName);
    const stmt = db.prepare(`UPDATE tabs SET ${updates.join(', ')} WHERE number = ? AND device_name = ? RETURNING *`);
    const row = stmt.get(...values);
    touchDeviceUpdateTime(deviceName);

    return row;
  } catch (error) {
    console.error('Error updating tab:', error);
    reply.status(500).send({ error: 'Failed to update tab' });
  }
});

fastify.patch('/api/devices/:deviceName/tabs/reorder', async (request, reply) => {
  const { deviceName } = request.params;
  const { orderedTabNumbers } = request.body;

  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }
  ensureDeviceExists(deviceName);

  if (!Array.isArray(orderedTabNumbers)) {
    return reply.status(400).send({ error: 'orderedTabNumbers array is required' });
  }

  try {
    const nonHomeTabs = db
      .prepare('SELECT id, number FROM tabs WHERE device_name = ? AND number != 1 ORDER BY number ASC')
      .all(deviceName);

    if (orderedTabNumbers.length !== nonHomeTabs.length) {
      return reply.status(400).send({ error: 'orderedTabNumbers length does not match current tab count' });
    }

    const existingNumbers = new Set(nonHomeTabs.map(tab => tab.number));
    const requestedNumbers = new Set(orderedTabNumbers);
    if (existingNumbers.size !== requestedNumbers.size) {
      return reply.status(400).send({ error: 'orderedTabNumbers contains duplicates' });
    }
    for (const number of requestedNumbers) {
      if (!existingNumbers.has(number)) {
        return reply.status(400).send({ error: 'orderedTabNumbers contains unknown tab numbers' });
      }
    }

    const tabsByNumber = new Map(nonHomeTabs.map(tab => [tab.number, tab]));
    const orderedTabIds = orderedTabNumbers.map(number => tabsByNumber.get(number).id);

    const reorderTransaction = db.transaction((ids) => {
      const tempStmt = db.prepare('UPDATE tabs SET number = ? WHERE id = ? AND device_name = ?');
      const finalStmt = db.prepare('UPDATE tabs SET number = ? WHERE id = ? AND device_name = ?');

      ids.forEach((id, index) => {
        // Move to temporary values to avoid UNIQUE(device_name, number) collisions.
        tempStmt.run(-1000 - index, id, deviceName);
      });

      ids.forEach((id, index) => {
        finalStmt.run(index + 2, id, deviceName);
      });
    });

    reorderTransaction(orderedTabIds);
    touchDeviceUpdateTime(deviceName);

    const updatedTabs = db.prepare('SELECT * FROM tabs WHERE device_name = ? ORDER BY number ASC').all(deviceName);
    return updatedTabs;
  } catch (error) {
    console.error('Error reordering tabs:', error);
    reply.status(500).send({ error: 'Failed to reorder tabs' });
  }
});

fastify.delete('/api/devices/:deviceName/tabs/:tabNumber', async (request, reply) => {
  const { deviceName, tabNumber } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }
  ensureDeviceExists(deviceName);

  if (parseInt(tabNumber) === 1) {
    return reply.status(400).send({ error: 'Cannot delete home tab' });
  }

  try {
    const parsedTabNumber = parseInt(tabNumber, 10);

    const sourceTab = getTabByNumber(deviceName, parsedTabNumber);
    if (!sourceTab) {
      return reply.status(404).send({ error: 'Tab not found' });
    }

    const homeTab = getTabByNumber(deviceName, 1);
    const sourceLayoutMap = parseTabConfigJson(sourceTab.config_json);
    const homeLayoutMap = parseTabConfigJson(homeTab?.config_json);
    let homeChanged = false;

    // A widget shown in a Stack stays in it when the Stack goes to Home too
    // (utils/stackEntries.js), rather than also showing on its own.
    const toHome = stackEntries.entriesForHome(sourceLayoutMap, homeLayoutMap, normalizeLayoutFields);
    if (Object.keys(toHome).length > 0) {
      Object.assign(homeLayoutMap, toHome);
      homeChanged = true;
    }

    if (homeTab && homeChanged) {
      saveTabConfigById(homeTab.id, homeLayoutMap);
    }

    const deleteStmt = db.prepare('DELETE FROM tabs WHERE number = ? AND device_name = ?');
    deleteStmt.run(parsedTabNumber, deviceName);

    const remainingTabs = db
      .prepare('SELECT id FROM tabs WHERE device_name = ? AND number != 1 ORDER BY number ASC')
      .all(deviceName);

    const renumberTransaction = db.transaction((tabRows) => {
      const tempStmt = db.prepare('UPDATE tabs SET number = ? WHERE id = ? AND device_name = ?');
      const finalStmt = db.prepare('UPDATE tabs SET number = ? WHERE id = ? AND device_name = ?');

      tabRows.forEach((row, index) => {
        tempStmt.run(-2000 - index, row.id, deviceName);
      });

      tabRows.forEach((row, index) => {
        finalStmt.run(index + 2, row.id, deviceName);
      });
    });

    renumberTransaction(remainingTabs);
    touchDeviceUpdateTime(deviceName);

    return { success: true, message: 'Tab deleted successfully' };
  } catch (error) {
    console.error('Error deleting tab:', error);
    reply.status(500).send({ error: 'Failed to delete tab' });
  }
});

// Widget Tab Assignments API Endpoints
fastify.get('/api/devices/:deviceName/widget-assignments', async (request, reply) => {
  const { deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }
  try {
    const lastModifiedMs = getDeviceUpdateTimeMs(deviceName);
    return sendJsonWithConditionalCache(request, reply, listWidgetAssignmentsFromTabLayouts(deviceName), lastModifiedMs);
  } catch (error) {
    console.error('Error fetching widget assignments:', error);
    reply.status(500).send({ error: 'Failed to fetch widget assignments' });
  }
});

fastify.post('/api/devices/:deviceName/widget-assignments', async (request, reply) => {
  const { deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }
  const { widget_name, tabNumber } = request.body;
  if (!widget_name || !tabNumber) {
    return reply.status(400).send({ error: 'widget_name and tabNumber are required' });
  }

  try {
    ensureDeviceExists(deviceName);
    const parsedTabNumber = parseInt(tabNumber, 10);
    const tab = getTabByNumber(deviceName, parsedTabNumber);
    if (!tab) {
      return reply.status(404).send({ error: 'Tab not found' });
    }

    const layoutMap = parseTabConfigJson(tab.config_json);
    const existing = layoutMap[widget_name];

    if (existing) {
      return reply.status(400).send({ error: 'Assignment already exists' });
    }

    layoutMap[widget_name] = {
      layout_x: null,
      layout_y: null,
      layout_w: null,
      layout_h: null,
    };

    saveTabConfigById(tab.id, layoutMap);
    touchDeviceUpdateTime(deviceName);

    return {
      id: buildAssignmentId(parsedTabNumber, widget_name),
      device_name: deviceName,
      tab_number: parsedTabNumber,
      widget_name,
      layout_x: null,
      layout_y: null,
      layout_w: null,
      layout_h: null,
    };
  } catch (error) {
    console.error('Error creating widget assignment:', error);
    reply.status(500).send({ error: 'Failed to create widget assignment' });
  }
});

fastify.delete('/api/devices/:deviceName/widget-assignments/:id', async (request, reply) => {
  const { id, deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }

  try {
    const parsedId = parseAssignmentId(id);
    if (!parsedId) {
      return reply.status(400).send({ error: 'Invalid assignment id' });
    }

    const tab = getTabByNumber(deviceName, parsedId.tabNumber);
    if (!tab) {
      return reply.status(404).send({ error: 'Assignment not found' });
    }

    const layoutMap = parseTabConfigJson(tab.config_json);
    if (!(parsedId.widgetName in layoutMap)) {
      return reply.status(404).send({ error: 'Assignment not found' });
    }

    // A Stack with ?members=1: the widgets shown in it on this tab go with it,
    // in the same write, and come back in `removed` for Undo.
    const stackId = parsedId.widgetName.startsWith('stack:') ? parsedId.widgetName.slice('stack:'.length) : null;
    if (stackId && String(request.query?.members || '') === '1') {
      const removed = stackEntries.takeStack(layoutMap, stackId, savedStackMembers(deviceName, stackId));
      saveTabConfigById(tab.id, layoutMap);
      touchDeviceUpdateTime(deviceName);
      return { success: true, message: 'Assignment deleted successfully', removed };
    }

    const removed = { [parsedId.widgetName]: layoutMap[parsedId.widgetName] };
    delete layoutMap[parsedId.widgetName];
    saveTabConfigById(tab.id, layoutMap);
    touchDeviceUpdateTime(deviceName);
    return { success: true, message: 'Assignment deleted successfully', removed };
  } catch (error) {
    console.error('Error deleting widget assignment:', error);
    reply.status(500).send({ error: 'Failed to delete widget assignment' });
  }
});

fastify.delete('/api/devices/:deviceName/widget-assignments/widget/:widgetName', async (request, reply) => {
  const { widgetName, deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }

  try {
    const tabs = getTabsForDevice(deviceName);
    let changed = false;

    tabs.forEach((tab) => {
      const layoutMap = parseTabConfigJson(tab.config_json);
      if (widgetName in layoutMap) {
        delete layoutMap[widgetName];
        saveTabConfigById(tab.id, layoutMap);
        changed = true;
      }
    });

    if (changed) {
      touchDeviceUpdateTime(deviceName);
    }
    return { success: true, message: 'Widget assignments deleted successfully' };
  } catch (error) {
    console.error('Error deleting widget assignments:', error);
    reply.status(500).send({ error: 'Failed to delete widget assignments' });
  }
});

// Moves a widget to another tab, or puts it on another tab as well (copy), in
// one write, so a widget is never left on no tab halfway through. A tab's
// entry carries more than a position (the calendar's view and the weather's
// place live there too), so the whole entry goes along. Its position is the
// one given, or cleared for the dashboard to place.
fastify.post('/api/devices/:deviceName/widget-assignments/transfer', async (request, reply) => {
  const { deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }
  const { widget_name: widgetName, fromTab, toTab, copy = false, layout = null } = request.body || {};
  const from = Number.parseInt(fromTab, 10);
  const to = Number.parseInt(toTab, 10);
  if (!widgetName || !Number.isFinite(from) || !Number.isFinite(to)) {
    return reply.status(400).send({ error: 'widget_name, fromTab and toTab are required' });
  }
  if (from === to) {
    return reply.status(400).send({ error: 'fromTab and toTab must differ' });
  }

  try {
    const sourceTab = getTabByNumber(deviceName, from);
    const targetTab = getTabByNumber(deviceName, to);
    if (!sourceTab || !targetTab) {
      return reply.status(404).send({ error: 'Tab not found' });
    }
    const sourceMap = parseTabConfigJson(sourceTab.config_json);
    const targetMap = parseTabConfigJson(targetTab.config_json);

    // A Stack, given its widgets (`members`): they go along in the same write
    // (utils/stackEntries.js), so no display ever sees one without the other.
    // `merge`: a Stack already on that tab stays, and only this side goes.
    const { members, merge = false } = request.body || {};
    if (widgetName.startsWith('stack:') && Array.isArray(members)) {
      const stackId = widgetName.slice('stack:'.length);
      if (!stackEntries.isStackId(stackId)) {
        return reply.status(400).send({ error: 'Not a stack' });
      }
      // The saved Stack decides what's in it; the list sent is only a fallback
      // for a Stack this display has no record of.
      const outcome = stackEntries.carryStack(sourceMap, targetMap, {
        stackId, members: savedStackMembers(deviceName, stackId) ?? members, copy: copy === true, layout, merge: merge === true,
      }, normalizeLayoutFields);
      if (!outcome.ok) {
        return reply.status(outcome.status).send({ error: outcome.error });
      }
      db.transaction(() => {
        saveTabConfigById(targetTab.id, targetMap);
        if (copy !== true) saveTabConfigById(sourceTab.id, sourceMap);
      })();
      touchDeviceUpdateTime(deviceName);
      return {
        id: buildAssignmentId(to, widgetName),
        device_name: deviceName,
        tab_number: to,
        widget_name: widgetName,
        copied: copy === true,
        ...targetMap[widgetName],
      };
    }

    const entry = sourceMap[widgetName];
    if (!entry || typeof entry !== 'object') {
      return reply.status(404).send({ error: 'Assignment not found' });
    }
    if (widgetName in targetMap) {
      return reply.status(409).send({ error: 'Widget is already on that tab' });
    }

    // Where it lands ({ layout_x, layout_y, layout_w, layout_h }), else
    // unplaced: the dashboard puts it in the first open spot.
    targetMap[widgetName] = { ...entry, ...normalizeLayoutFields(layout && typeof layout === 'object' ? layout : null) };
    db.transaction(() => {
      saveTabConfigById(targetTab.id, targetMap);
      if (copy !== true) {
        delete sourceMap[widgetName];
        saveTabConfigById(sourceTab.id, sourceMap);
      }
    })();
    touchDeviceUpdateTime(deviceName);

    return {
      id: buildAssignmentId(to, widgetName),
      device_name: deviceName,
      tab_number: to,
      widget_name: widgetName,
      copied: copy === true,
      ...targetMap[widgetName],
    };
  } catch (error) {
    console.error('Error transferring widget assignment:', error);
    reply.status(500).send({ error: 'Failed to move widget' });
  }
});

// Puts widgets in a Stack on a tab, or takes them out ({ stack: null }), by
// marking their tab entries: the entry (a widget's place and its per-tab
// settings, like Weather's location) stays where it is, so nothing is lost
// and a build without Stacks still shows the widgets. With create, a widget
// that isn't on the tab yet gets an entry there.
fastify.patch('/api/devices/:deviceName/widget-assignments/in-stack', async (request, reply) => {
  const { deviceName } = request.params;
  const { tabNumber, stack = null, widgets, create = false, release = null, place = null } = request.body || {};
  const parsedTabNumber = Number.parseInt(tabNumber, 10);
  const names = Array.isArray(widgets) ? widgets.filter((name) => typeof name === 'string' && name && !name.startsWith('stack:')) : [];
  if (!deviceName || !Number.isFinite(parsedTabNumber) || names.length === 0) {
    return reply.status(400).send({ error: 'tabNumber and widgets are required' });
  }
  if (stack !== null && (typeof stack !== 'string' || !/^[a-z0-9]{4,24}$/.test(stack))) {
    return reply.status(400).send({ error: 'stack must be a stack id or null' });
  }
  try {
    const tab = getTabByNumber(deviceName, parsedTabNumber);
    if (!tab) {
      return reply.status(404).send({ error: 'Tab not found' });
    }
    const layoutMap = parseTabConfigJson(tab.config_json);
    // `release` (a Stack's id): widgets taken out of that Stack here come back
    // on their own when their entry holds a spot or settings, and go when it
    // was only made for the Stack (utils/stackEntries.js). Nothing is lost.
    if (release !== null) {
      if (!stackEntries.isStackId(release)) {
        return reply.status(400).send({ error: 'release must be a stack id' });
      }
      const released = stackEntries.release(layoutMap, release, names);
      if (released.length > 0) {
        saveTabConfigById(tab.id, layoutMap);
        touchDeviceUpdateTime(deviceName);
      }
      return { tab_number: parsedTabNumber, stack: null, widgets: released };
    }
    // `place` ({ layout_x, ... }): put the Stack itself on the tab there too,
    // in the same write, so a new Stack never shows next to its widgets.
    if (place && typeof place === 'object' && stack) {
      const key = stackEntries.stackKey(stack);
      layoutMap[key] = { ...(layoutMap[key] || {}), ...normalizeLayoutFields(place) };
    }
    const changed = [];
    names.forEach((name) => {
      let entry = layoutMap[name];
      if (!entry || typeof entry !== 'object') {
        if (create !== true) return;
        entry = { ...normalizeLayoutFields(null) };
      }
      const next = { ...entry };
      if (stack) next.in_stack = stack;
      else delete next.in_stack;
      layoutMap[name] = next;
      changed.push(name);
    });
    if (changed.length > 0 || (place && stack)) {
      saveTabConfigById(tab.id, layoutMap);
      touchDeviceUpdateTime(deviceName);
    }
    return { tab_number: parsedTabNumber, stack, widgets: changed };
  } catch (error) {
    console.error('Error marking widgets in a stack:', error);
    reply.status(500).send({ error: 'Failed to update the stack' });
  }
});

// Splits a Stack on a tab back into its widgets in one write: the Stack's
// entry goes, its widgets' entries are unmarked (their settings kept), and
// `layouts` place them (utils/stackEntries.js).
fastify.post('/api/devices/:deviceName/widget-assignments/unstack', async (request, reply) => {
  const { deviceName } = request.params;
  const { tabNumber, stack, members = [], layouts = [], dropBlank = false } = request.body || {};
  const parsedTabNumber = Number.parseInt(tabNumber, 10);
  if (!deviceName || !Number.isFinite(parsedTabNumber) || !stackEntries.isStackId(stack)) {
    return reply.status(400).send({ error: 'tabNumber and stack are required' });
  }
  try {
    const tab = getTabByNumber(deviceName, parsedTabNumber);
    if (!tab) {
      return reply.status(404).send({ error: 'Tab not found' });
    }
    const layoutMap = parseTabConfigJson(tab.config_json);
    if (!(stackEntries.stackKey(stack) in layoutMap)) {
      return reply.status(404).send({ error: 'Assignment not found' });
    }
    stackEntries.unstack(layoutMap, {
      stackId: stack, members: savedStackMembers(deviceName, stack) ?? members, layouts, dropBlank: dropBlank === true,
    }, normalizeLayoutFields);
    saveTabConfigById(tab.id, layoutMap);
    touchDeviceUpdateTime(deviceName);
    return { tab_number: parsedTabNumber, stack };
  } catch (error) {
    console.error('Error unstacking:', error);
    return reply.status(500).send({ error: 'Failed to unstack' });
  }
});

// Puts a tab's entry for a widget back exactly as it was: what Undo sends
// after a widget is removed from a tab, so its place and per-tab settings
// return with it.
fastify.put('/api/devices/:deviceName/widget-assignments/entry', async (request, reply) => {
  const { deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }
  const { widget_name: widgetName, tabNumber, entry, entries, onlyMissing = false } = request.body || {};
  const parsedTabNumber = Number.parseInt(tabNumber, 10);
  const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  // `entries` ({ name: entry }): several put back in one write (a Stack and
  // the widgets that were in it), so Undo never half-restores.
  if (entries !== undefined) {
    if (!Number.isFinite(parsedTabNumber) || !isObject(entries) || Object.keys(entries).length === 0
      || !Object.entries(entries).every(([name, value]) => name && isObject(value))) {
      return reply.status(400).send({ error: 'tabNumber and entries (name -> object) are required' });
    }
    try {
      const tab = getTabByNumber(deviceName, parsedTabNumber);
      if (!tab) {
        return reply.status(404).send({ error: 'Tab not found' });
      }
      const layoutMap = parseTabConfigJson(tab.config_json);
      // onlyMissing (Undo): what's on the tab again since, with a spot or
      // settings of its own, is newer and left alone; a blank entry isn't.
      const restored = Object.entries(entries).filter(([name]) => onlyMissing !== true
        || !stackEntries.holdsSomething(layoutMap[name]));
      restored.forEach(([name, value]) => {
        const now = layoutMap[name];
        const next = { ...value, ...normalizeLayoutFields(value) };
        // Put in a Stack here since it was removed: it stays in that Stack.
        if (onlyMissing === true && now && typeof now === 'object' && typeof now.in_stack === 'string' && now.in_stack) {
          next.in_stack = now.in_stack;
        }
        layoutMap[name] = next;
      });
      if (restored.length > 0) {
        saveTabConfigById(tab.id, layoutMap);
        touchDeviceUpdateTime(deviceName);
      }
      return { tab_number: parsedTabNumber, widgets: restored.map(([name]) => name) };
    } catch (error) {
      console.error('Error restoring widget assignments:', error);
      return reply.status(500).send({ error: 'Failed to restore widgets' });
    }
  }
  if (!widgetName || !Number.isFinite(parsedTabNumber)) {
    return reply.status(400).send({ error: 'widget_name and tabNumber are required' });
  }
  if (!isObject(entry)) {
    return reply.status(400).send({ error: 'entry must be a JSON object' });
  }

  try {
    const tab = getTabByNumber(deviceName, parsedTabNumber);
    if (!tab) {
      return reply.status(404).send({ error: 'Tab not found' });
    }
    const layoutMap = parseTabConfigJson(tab.config_json);
    layoutMap[widgetName] = { ...entry, ...normalizeLayoutFields(entry) };
    saveTabConfigById(tab.id, layoutMap);
    touchDeviceUpdateTime(deviceName);
    return {
      id: buildAssignmentId(parsedTabNumber, widgetName),
      device_name: deviceName,
      tab_number: parsedTabNumber,
      widget_name: widgetName,
      ...layoutMap[widgetName],
    };
  } catch (error) {
    console.error('Error restoring widget assignment:', error);
    reply.status(500).send({ error: 'Failed to restore widget' });
  }
});

fastify.patch('/api/devices/:deviceName/widget-assignments/layout', async (request, reply) => {
  const { deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }
  const { widget_name, tabNumber, layout_x, layout_y, layout_w, layout_h, settings } = request.body;
  const hasLayoutUpdates = [layout_x, layout_y, layout_w, layout_h].some((value) => value !== undefined);
  const hasSettingsField = settings !== undefined;

  if (!widget_name || !tabNumber) {
    return reply.status(400).send({ error: 'widget_name and tabNumber are required' });
  }

  if (!hasLayoutUpdates && !hasSettingsField) {
    return reply.status(400).send({ error: 'Request must include layout fields or settings object' });
  }

  if (hasSettingsField && (!settings || typeof settings !== 'object' || Array.isArray(settings))) {
    return reply.status(400).send({ error: 'settings must be a JSON object when provided' });
  }

  try {
    ensureDeviceExists(deviceName);
    const parsedTabNumber = parseInt(tabNumber, 10);
    const tab = getTabByNumber(deviceName, parsedTabNumber);
    if (!tab) {
      return reply.status(404).send({ error: 'Assignment not found' });
    }

    const layoutMap = parseTabConfigJson(tab.config_json);
    const existing = layoutMap[widget_name];

    if (!existing) {
      return reply.status(404).send({ error: 'Assignment not found' });
    }

    const normalizedLayout = normalizeLayoutFields({
      layout_x: layout_x ?? existing.layout_x,
      layout_y: layout_y ?? existing.layout_y,
      layout_w: layout_w ?? existing.layout_w,
      layout_h: layout_h ?? existing.layout_h,
    });

    const mergedSettings = settings && typeof settings === 'object' && !Array.isArray(settings)
      ? settings
      : {};

    layoutMap[widget_name] = {
      ...existing,
      ...normalizedLayout,
      ...mergedSettings,
    };
    saveTabConfigById(tab.id, layoutMap);

    touchDeviceUpdateTime(deviceName);
    return {
      id: buildAssignmentId(parsedTabNumber, widget_name),
      device_name: deviceName,
      tab_number: parsedTabNumber,
      widget_name,
      ...layoutMap[widget_name],
    };
  } catch (error) {
    console.error('Error updating widget layout:', error);
    reply.status(500).send({ error: 'Failed to update widget layout' });
  }
});

fastify.patch('/api/devices/:deviceName/widget-assignments/layout/bulk', async (request, reply) => {
  const { deviceName } = request.params;
  if (!deviceName) {
    return reply.status(400).send({ error: 'deviceName is required' });
  }
  const { layouts } = request.body;
  if (!Array.isArray(layouts) || layouts.length === 0) {
    return reply.status(400).send({ error: 'layouts array is required' });
  }

  try {
    ensureDeviceExists(deviceName);
    const tabsByNumber = new Map(
      getTabsForDevice(deviceName).map(tab => [tab.number, {
        tab,
        layoutMap: parseTabConfigJson(tab.config_json),
        changed: false,
      }])
    );

    let anyChanged = false;
    for (const item of layouts) {
      const parsedTabNumber = parseInt(item.tabNumber, 10);
      const widgetName = item.widget_name;
      if (!Number.isFinite(parsedTabNumber) || !widgetName) {
        continue;
      }

      const tabEntry = tabsByNumber.get(parsedTabNumber);
      if (!tabEntry) {
        continue;
      }

      if (!(widgetName in tabEntry.layoutMap)) {
        continue;
      }

      const existingLayout = tabEntry.layoutMap[widgetName];
      tabEntry.layoutMap[widgetName] = {
        ...existingLayout,
        ...normalizeLayoutFields({
          layout_x: item.layout_x ?? existingLayout.layout_x,
          layout_y: item.layout_y ?? existingLayout.layout_y,
          layout_w: item.layout_w ?? existingLayout.layout_w,
          layout_h: item.layout_h ?? existingLayout.layout_h,
        }),
      };
      tabEntry.changed = true;
      anyChanged = true;
    }

    tabsByNumber.forEach((tabEntry) => {
      if (tabEntry.changed) {
        saveTabConfigById(tabEntry.tab.id, tabEntry.layoutMap);
      }
    });

    if (anyChanged) {
      touchDeviceUpdateTime(deviceName);
    }

    return { success: true, message: 'Layouts updated successfully' };
  } catch (error) {
    console.error('Error updating widget layouts:', error);
    reply.status(500).send({ error: 'Failed to update widget layouts' });
  }
});

// DEBUG: Specific endpoint to test API key saving
fastify.post('/api/test-api-key', async (request, reply) => {
  const { apiKey } = request.body;
  console.log('=== TESTING API KEY SAVE ===');
  console.log('API key length:', apiKey ? apiKey.length : 'null/undefined');

  try {
    // Test direct database insertion
    const stmt = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    const result = stmt.run('WEATHER_API_KEY', apiKey);
    console.log('Direct insert result:', result);

    // Verify it was saved
    const verification = db.prepare('SELECT key, value FROM settings WHERE key = ?').get('WEATHER_API_KEY');
    console.log('Verification result: saved', !!verification);

    return {
      success: true,
      message: 'API key test completed',
      saved: verification
    };
  } catch (error) {
    console.error('Test API key save error:', error);
    return reply.status(500).send({ error: error.message });
  }
});

// NEW: Generic CORS Proxy Endpoint
fastify.get('/api/proxy', async (request, reply) => {
  if (demoBlocked(reply)) return;
  // Method, host and status only: request headers carry credentials, and a
  // target's query string or response can carry tokens.
  console.log('=== PROXY REQUEST RECEIVED ===');

  const { targetUrl } = request.query;

  if (!targetUrl) {
    console.log('ERROR: No targetUrl provided');
    return reply.status(400).send({ error: 'targetUrl query parameter is required.' });
  }

  let whitelist = [];
  try {
    // Fetch whitelist from DB. It should be a comma-separated string of hostnames.
    const whitelistSetting = db.prepare('SELECT value FROM settings WHERE key = ?').get('PROXY_WHITELIST');
    if (whitelistSetting && whitelistSetting.value) {
      whitelist = whitelistSetting.value.split(',').map(domain => domain.trim());
    }
    console.log('Current whitelist:', whitelist);
  } catch (dbError) {
    console.error('Error fetching proxy whitelist from settings:', dbError);
    whitelist = []; // Default to empty for security
  }

  // Set when a redirect leads off the whitelist, to answer 403 for it.
  let blockedRedirect = null;
  try {
    const target = new URL(targetUrl);
    const targetHostname = target.hostname;
    console.log('Target hostname:', targetHostname);

    if (!['http:', 'https:'].includes(target.protocol)) {
      return reply.status(400).send({ error: 'The proxy only fetches http:// and https:// addresses.' });
    }

    if (!whitelist.includes(targetHostname)) {
      console.warn(`Proxy request blocked for non-whitelisted domain: ${targetHostname}`);
      return reply.status(403).send({ error: 'Access to this domain is not allowed through the proxy.' });
    }

    console.log(`Proxying GET to whitelisted host: ${targetHostname}`);

    const proxyHttpsAgent = httpsAgentFor(targetUrl);

    // Configure axios for both HTTP and HTTPS
    const axiosConfig = {
      timeout: 15000, // 15 second timeout
      headers: {
        'User-Agent': 'HomeGlow-Proxy/1.0',
        'Accept': 'application/json, text/plain, */*',
        'Accept-Encoding': 'gzip, deflate'
      },
      maxRedirects: 5,
      // A whitelisted host may redirect, but only to another whitelisted one:
      // otherwise any of them could send the proxy to an address on the
      // household's own network.
      beforeRedirect: (options) => {
        const hop = String(options.hostname || '').replace(/^\[|\]$/g, '');
        if (!['http:', 'https:'].includes(options.protocol) || !whitelist.includes(hop)) {
          blockedRedirect = hop || String(options.protocol);
          throw new Error(`Redirect to ${blockedRedirect} is not on the proxy whitelist.`);
        }
      },
      validateStatus: function (status) {
        return status < 500; // Resolve only if the status code is less than 500
      },
      // Certificate policy is decided per request from the target's address
      // class (issue #139). This used to set NODE_TLS_REJECT_UNAUTHORIZED='0',
      // which disabled verification for the whole process — every later Google
      // token exchange included — and never restored it.
      ...(proxyHttpsAgent ? { httpsAgent: proxyHttpsAgent } : {}),
    };

    if (isCertificateVerificationSkipped(targetUrl)) {
      console.log(`Proxy: ${targetHostname} is a private address; accepting a self-signed certificate.`);
    }

    const response = await axios.get(targetUrl, axiosConfig);
    console.log(`Proxy: ${targetHostname} answered ${response.status}`);

    // Forward the content type and the data from the external API
    if (response.headers['content-type']) {
      reply.header('Content-Type', response.headers['content-type']);
    }

    console.log('Sending successful response');
    return reply.status(response.status).send(response.data);

  } catch (error) {
    if (blockedRedirect) {
      console.warn(`Proxy redirect blocked: ${blockedRedirect} is not whitelisted`);
      return reply.status(403).send({ error: 'The target redirected to a domain that is not allowed through the proxy.' });
    }
    console.error('Error in proxy request:', error.message);
    console.error('Full error details:', {
      message: error.message,
      code: error.code,
      errno: error.errno,
      syscall: error.syscall,
      address: error.address,
      port: error.port,
      config: error.config ? {
        method: error.config.method,
        timeout: error.config.timeout
      } : 'No config',
      response: error.response ? {
        status: error.response.status,
        statusText: error.response.statusText,
        data: error.response.data
      } : 'No response'
    });

    if (error.response) {
      // Forward the error from the target server
      console.log(`Target server responded with ${error.response.status}: ${error.response.statusText}`);
      return reply.status(error.response.status).send({
        error: `Target server error: ${error.response.status} ${error.response.statusText}`,
        details: error.response.data
      });
    } else if (error.code === 'ECONNREFUSED') {
      console.log(`Connection refused to ${error.address}:${error.port}`);
      return reply.status(503).send({
        error: 'Unable to connect to the target server. The server may be down or unreachable.',
        details: `Connection refused to ${error.address}:${error.port}`
      });
    } else if (error.code === 'ENOTFOUND') {
      return reply.status(404).send({ error: 'Target URL not found or unreachable.' });
    } else if (error.code === 'ETIMEDOUT') {
      return reply.status(408).send({ error: 'Request to target URL timed out.' });
    } else if (error.code === 'ECONNRESET') {
      return reply.status(503).send({ error: 'Connection was reset by the target server.' });
    }

    // Handle other errors (e.g., network, invalid URL)
    return reply.status(500).send({
      error: 'Failed to proxy request.',
      details: error.message
    });
  }
});

// Prize routes

const PRIZE_DESCRIPTION_MAX = 500;

// Shared validation for the prize create/update body. Returns { error } on
// failure, or the parsed { name, clam_cost, description } on success.
// description is optional: undefined leaves it as it is (PATCH), and an
// empty string or null clears it.
const validatePrizeBody = (body) => {
  const { clam_cost, description } = body || {};
  const name = trimmed(body?.name);
  if (!name || !clam_cost || clam_cost <= 0) {
    return { error: 'Prize name and a positive cost are required.' };
  }
  if (description !== undefined && description !== null && typeof description !== 'string') {
    return { error: 'Prize description must be text.' };
  }
  if (typeof description === 'string' && description.trim().length > PRIZE_DESCRIPTION_MAX) {
    return { error: `Prize description must be ${PRIZE_DESCRIPTION_MAX} characters or fewer.` };
  }
  const parsedDescription = description === undefined ? undefined : ((description || '').trim() || null);
  return { name, clam_cost, description: parsedDescription };
};

fastify.get('/api/prizes', async (request, reply) => {
  try {
    const rows = db.prepare('SELECT * FROM prizes').all();
    return rows;
  } catch (error) {
    console.error('Error fetching prizes:', error);
    reply.status(500).send({ error: 'Failed to fetch prizes' });
  }
});

fastify.post('/api/prizes', async (request, reply) => {
  const { name, clam_cost, description, error: validationError } = validatePrizeBody(request.body);
  if (validationError) {
    return reply.status(400).send({ error: validationError });
  }
  try {
    const repeatable = request.body.repeatable === true ? 1 : 0;
    const stmt = db.prepare('INSERT INTO prizes (name, clam_cost, repeatable, description) VALUES (?, ?, ?, ?)');
    const info = stmt.run(name, clam_cost, repeatable, description ?? null);
    return { id: info.lastInsertRowid };
  } catch (error) {
    console.error('Error adding prize:', error);
    reply.status(500).send({ error: 'Failed to add prize' });
  }
});

fastify.patch('/api/prizes/:id', async (request, reply) => {
  const { id } = request.params;
  // Pausing alone sends only `paused`, so it can't undo an edit made elsewhere.
  if (typeof request.body?.paused === 'boolean' && Object.keys(request.body).length === 1) {
    const paused = db.prepare('UPDATE prizes SET paused = ? WHERE id = ?').run(request.body.paused ? 1 : 0, id);
    if (paused.changes === 0) return reply.status(404).send({ error: 'Prize not found' });
    return { success: true };
  }
  const { name, clam_cost, description, error: validationError } = validatePrizeBody(request.body);
  if (validationError) {
    return reply.status(400).send({ error: validationError });
  }
  try {
    // repeatable and description change only when the body names them.
    const repeatable = request.body.repeatable === true ? 1 : (request.body.repeatable === false ? 0 : null);
    const sets = ['name = ?', 'clam_cost = ?'];
    const values = [name, clam_cost];
    if (repeatable !== null) { sets.push('repeatable = ?'); values.push(repeatable); }
    if (description !== undefined) { sets.push('description = ?'); values.push(description); }
    if (request.body.paused === true || request.body.paused === false) { sets.push('paused = ?'); values.push(request.body.paused ? 1 : 0); }
    const info = db.prepare(`UPDATE prizes SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    if (info.changes === 0) {
      return reply.status(404).send({ error: 'Prize not found' });
    }
    return { success: true, message: 'Prize updated successfully' };
  } catch (error) {
    console.error('Error updating prize:', error);
    reply.status(500).send({ error: 'Failed to update prize' });
  }
});

fastify.delete('/api/prizes/:id', async (request, reply) => {
  const { id } = request.params;
  try {
    const stmt = db.prepare('DELETE FROM prizes WHERE id = ?');
    const info = stmt.run(id);
    if (info.changes === 0) {
      return reply.status(404).send({ error: 'Prize not found' });
    }
    return { success: true, message: 'Prize deleted successfully' };
  } catch (error) {
    console.error('Error deleting prize:', error);
    reply.status(500).send({ error: 'Failed to delete prize' });
  }
});

// --- Prize store (prize spending mechanism) ---
// `prizes` is the definitions ledger; a prize_offers row is one redeemable
// instance a parent placed in the store — mirroring chores/chore_schedules.
// Request-queue lifecycle: available → requested (kid asks on the kiosk) →
// redeemed (parent approves: clams deducted via a kind='spent' ledger row,
// offer leaves the store — one-time). Decline/cancel returns to available.

// List store offers (everything not yet redeemed), joined with the live prize
// definition and the requesting kid.
fastify.get('/api/prize-offers', async (request, reply) => {
  try {
    return db.prepare(`
      SELECT po.id, po.prize_id, po.status, po.requested_by, po.requested_at, po.created_at,
             po.split_user_ids,
             p.name, p.clam_cost, p.repeatable, p.description, p.paused,
             u.username AS requested_by_name
      FROM prize_offers po
      JOIN prizes p ON po.prize_id = p.id
      LEFT JOIN users u ON po.requested_by = u.id
      WHERE po.status != 'redeemed'
      ORDER BY po.created_at ASC, po.id ASC
    `).all().map((offer) => ({
      ...offer,
      repeatable: offer.repeatable === 1,
      paused: offer.paused === 1,
      split_user_ids: offer.split_user_ids ? JSON.parse(offer.split_user_ids) : [],
    }));
  } catch (error) {
    console.error('Error listing prize offers:', error);
    reply.status(500).send({ error: 'Failed to list prize offers' });
  }
});

// Parent: place a prize from the ledger into the store.
fastify.post('/api/prize-offers', async (request, reply) => {
  const { prize_id } = request.body;
  try {
    const prize = db.prepare('SELECT id FROM prizes WHERE id = ?').get(prize_id);
    if (!prize) {
      return reply.status(404).send({ error: 'Prize not found' });
    }
    const info = db.prepare("INSERT INTO prize_offers (prize_id, status) VALUES (?, 'available')").run(prize_id);
    return { id: info.lastInsertRowid, success: true };
  } catch (error) {
    console.error('Error creating prize offer:', error);
    reply.status(500).send({ error: 'Failed to add prize to the store' });
  }
});

// Parent: take an unredeemed offer back out of the store.
fastify.delete('/api/prize-offers/:id', async (request, reply) => {
  const { id } = request.params;
  try {
    const info = db.prepare("DELETE FROM prize_offers WHERE id = ? AND status != 'redeemed'").run(id);
    if (info.changes === 0) {
      return reply.status(404).send({ error: 'Offer not found (or already redeemed)' });
    }
    return { success: true };
  } catch (error) {
    console.error('Error removing prize offer:', error);
    reply.status(500).send({ error: 'Failed to remove prize offer' });
  }
});

// Kid: request an available offer (goes to the parent approval queue).
// Optional split_user_ids: co-spenders sharing the cost evenly with the
// requester (each pays floor(cost / participants); the remainder of an uneven
// split is silently discounted).
fastify.post('/api/prize-offers/:id/request', async (request, reply) => {
  const { id } = request.params;
  const { user_id, split_user_ids } = request.body;
  try {
    if (!user_id) {
      return reply.status(400).send({ error: 'user_id is required' });
    }
    const user = db.prepare('SELECT id FROM users WHERE id = ?').get(user_id);
    if (!user) {
      return reply.status(404).send({ error: 'User not found' });
    }

    const paused = db.prepare('SELECT p.paused FROM prize_offers po JOIN prizes p ON po.prize_id = p.id WHERE po.id = ?').get(id);
    if (paused?.paused === 1) {
      return reply.status(409).send({ code: 'PRIZE_PAUSED', error: 'This prize is paused' });
    }

    let splitJson = null;
    if (split_user_ids !== undefined) {
      if (!Array.isArray(split_user_ids) || split_user_ids.some((sid) => !Number.isInteger(sid))) {
        return reply.status(400).send({ error: 'split_user_ids must be an array of user ids' });
      }
      const distinct = [...new Set(split_user_ids)].filter((sid) => sid !== user_id && sid !== 0);
      for (const sid of distinct) {
        if (!db.prepare('SELECT id FROM users WHERE id = ?').get(sid)) {
          return reply.status(404).send({ error: `Split user ${sid} not found` });
        }
      }
      if (distinct.length > 0) splitJson = JSON.stringify(distinct);
    }

    const info = db.prepare(`
      UPDATE prize_offers SET status = 'requested', requested_by = ?, requested_at = CURRENT_TIMESTAMP, split_user_ids = ?
      WHERE id = ? AND status = 'available'
    `).run(user_id, splitJson, id);
    if (info.changes === 0) {
      return reply.status(409).send({ error: 'Offer is not available (already requested or redeemed)' });
    }
    return { success: true };
  } catch (error) {
    console.error('Error requesting prize offer:', error);
    reply.status(500).send({ error: 'Failed to request prize' });
  }
});

// Cancel (kid withdraws) and decline (parent refuses) are the same
// transition: requested → back on the store shelf.
const returnOfferToStore = (offerId, reply) => {
  const info = db.prepare(`
    UPDATE prize_offers SET status = 'available', requested_by = NULL, requested_at = NULL, split_user_ids = NULL
    WHERE id = ? AND status = 'requested'
  `).run(offerId);
  if (info.changes === 0) {
    reply.status(409).send({ error: 'Offer has no pending request' });
    return null;
  }
  return { success: true };
};

fastify.post('/api/prize-offers/:id/cancel-request', async (request, reply) => {
  try {
    return returnOfferToStore(request.params.id, reply);
  } catch (error) {
    console.error('Error cancelling prize request:', error);
    reply.status(500).send({ error: 'Failed to cancel request' });
  }
});

fastify.post('/api/prize-offers/:id/decline', async (request, reply) => {
  try {
    return returnOfferToStore(request.params.id, reply);
  } catch (error) {
    console.error('Error declining prize request:', error);
    reply.status(500).send({ error: 'Failed to decline request' });
  }
});

// Parent: approve a pending request. Deducts the prize's CURRENT cost as a
// negative kind='spent' ledger row (title = prize name), consumes the offer,
// and emits clam.withdrawn + prize.redeemed (drives the kiosk celebration).
// Insufficient balance leaves the request pending so the parent sees why.
fastify.post('/api/prize-offers/:id/approve', async (request, reply) => {
  const { id } = request.params;
  try {
    const offer = db.prepare(`
      SELECT po.id, po.prize_id, po.requested_by, po.split_user_ids, p.name, p.clam_cost, p.repeatable,
             u.username AS requested_by_name
      FROM prize_offers po
      JOIN prizes p ON po.prize_id = p.id
      LEFT JOIN users u ON po.requested_by = u.id
      WHERE po.id = ? AND po.status = 'requested'
    `).get(id);
    if (!offer) {
      return reply.status(409).send({ error: 'Offer has no pending request' });
    }

    // Split spending: everyone (requester + co-spenders) pays an equal
    // floor(cost / N) share; an uneven remainder is silently discounted.
    const splitIds = offer.split_user_ids ? JSON.parse(offer.split_user_ids) : [];
    const participantIds = [offer.requested_by, ...splitIds];
    const share = Math.floor(offer.clam_cost / participantIds.length);

    const balanceStmt = db.prepare('SELECT COALESCE(SUM(clam_value), 0) as total FROM chore_history WHERE user_id = ?');
    const nameStmt = db.prepare('SELECT username FROM users WHERE id = ?');
    const short = participantIds.filter((pid) => balanceStmt.get(pid).total < share);
    if (short.length > 0) {
      const names = short.map((pid) => nameStmt.get(pid)?.username || `user ${pid}`).join(', ');
      const { name: pointsName, icon } = points.readPoints(db);
      return reply.status(400).send({
        error: `Not enough ${pointsName}: ${names} ${short.length === 1 ? 'has' : 'have'} less than the share of ${share} ${icon}`,
      });
    }

    const today = getTodayLocalDateString();
    const redeem = db.transaction(() => {
      for (const pid of participantIds) {
        db.prepare(
          "INSERT INTO chore_history (user_id, chore_schedule_id, date, clam_value, title, kind) VALUES (?, NULL, ?, ?, ?, 'spent')"
        ).run(pid, today, -share, offer.name);
      }
      if (offer.repeatable === 1) {
        // Repeatable prize: back on the shelf for the next redemption.
        db.prepare("UPDATE prize_offers SET status = 'available', requested_by = NULL, requested_at = NULL, split_user_ids = NULL WHERE id = ?").run(offer.id);
      } else {
        db.prepare("UPDATE prize_offers SET status = 'redeemed', redeemed_at = CURRENT_TIMESTAMP WHERE id = ?").run(offer.id);
      }
    });
    redeem();

    const participants = participantIds.map((pid) => ({
      userId: pid,
      username: nameStmt.get(pid)?.username || null,
      share,
      newTotal: balanceStmt.get(pid).total,
    }));
    for (const participant of participants) {
      pluginEvents.emit('clam.withdrawn', { userId: participant.userId, amount: share, newTotal: participant.newTotal });
    }
    pluginEvents.emit('prize.redeemed', {
      userId: offer.requested_by,
      prizeId: offer.prize_id,
      offerId: offer.id,
      prizeName: offer.name,
      cost: share * participantIds.length,
      newTotal: participants[0].newTotal,
      participants,
    });

    return { success: true, clam_total: participants[0].newTotal, prize: offer.name, share, participants };
  } catch (error) {
    console.error('Error approving prize request:', error);
    reply.status(500).send({ error: 'Failed to approve prize request' });
  }
});

// Google Connections routes
fastify.get('/api/connections/google/status', async (request, reply) => {
  try {
    const oauth = googleConnection.getOAuthStatus(db);
    const account = googleConnection.getConnectedAccount(db);
    let redirectUri = '';
    try { redirectUri = googleConnection.deriveRedirectUri(db, request); } catch (_) { }
    return {
      encryption: { configured: oauth.encryption_configured, status: getEncryptionStatus() },
      oauth: {
        has_client_id: oauth.has_client_id,
        has_client_secret: oauth.has_client_secret,
        client_id_preview: oauth.client_id_preview,
        redirect_uri_override: oauth.redirect_uri_override,
        redirect_uri: redirectUri,
      },
      account: account ? {
        id: account.id,
        email: account.email,
        name: account.name,
        picture: account.picture,
        scopes: account.scopes,
        connected_at: sqliteUtcToIso(account.created_at),
        updated_at: sqliteUtcToIso(account.updated_at),
      } : null,
    };
  } catch (error) {
    console.error('Error fetching Google connection status:', error);
    reply.status(500).send({ error: 'Failed to fetch Google connection status' });
  }
});

fastify.post('/api/connections/google/config', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    if (!isEncryptionConfigured()) {
      return reply.status(400).send({ error: 'ENCRYPTION_KEY is not configured on the server.' });
    }
    const { client_id, client_secret, redirect_uri_override } = request.body || {};
    googleConnection.saveOAuthConfig(db, {
      clientId: client_id,
      clientSecret: client_secret,
      redirectUriOverride: redirect_uri_override,
    });
    return { success: true };
  } catch (error) {
    console.error('Error saving Google OAuth config:', error);
    reply.status(500).send({ error: error.message || 'Failed to save Google OAuth config' });
  }
});

fastify.get('/api/connections/google/authorize', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    if (!isEncryptionConfigured()) {
      return reply.status(400).send({ error: 'ENCRYPTION_KEY is not configured on the server.' });
    }
    const status = googleConnection.getOAuthStatus(db);
    if (!status.has_client_id || !status.has_client_secret) {
      return reply.status(400).send({ error: 'Google OAuth credentials are not configured.' });
    }
    const redirectUri = googleConnection.deriveRedirectUri(db, request);
    const returnUrl = request.query && request.query.return_url;
    const state = googleConnection.createAuthState(db, redirectUri, returnUrl);
    const url = googleConnection.buildAuthUrl(db, { redirectUri, state });
    return { url, redirect_uri: redirectUri };
  } catch (error) {
    console.error('Error building authorize URL:', error);
    reply.status(500).send({ error: error.message || 'Failed to build authorize URL' });
  }
});

fastify.get('/api/connections/google/callback', async (request, reply) => {
  if (demoBlocked(reply)) return;
  const { code, state, error: oauthError } = request.query || {};
  // title and message carry Google's ?error=, error messages and the
  // account's name, so both are escaped here for every caller.
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  // The result goes to the opener with target '*': this page cannot know the
  // app's origin when the API is served from another one, and the message
  // carries only ok. The client accepts it only from its own popup.
  const renderPage = (rawTitle, rawMessage, ok) => {
    const title = escapeHtml(rawTitle);
    const message = escapeHtml(rawMessage);
    reply.header('Content-Type', 'text/html; charset=utf-8');
    return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px}
.card{background:#1e293b;border:1px solid #334155;border-radius:12px;padding:32px;max-width:480px;text-align:center;box-shadow:0 10px 30px rgba(0,0,0,.3)}
h1{margin:0 0 12px;font-size:22px;color:${ok ? '#4ade80' : '#f87171'}}p{margin:0;color:#cbd5e1;line-height:1.5}
button{margin-top:20px;background:#2563eb;color:#fff;border:0;padding:10px 18px;border-radius:8px;font-size:14px;cursor:pointer}
button:hover{background:#1d4ed8}</style></head>
<body><div class="card"><h1>${title}</h1><p>${message}</p>
<button onclick="window.close()">Close window</button>
<script>try{window.opener&&window.opener.postMessage({type:'homeglow:google-oauth',ok:${ok ? 'true' : 'false'}},'*');}catch(e){}</script>
</div></body></html>`;
  };
  try {
    if (oauthError) {
      return renderPage('Authorization failed', `Google reported: ${oauthError}`, false);
    }
    if (!code || !state) {
      return renderPage('Authorization failed', 'Missing authorization code or state.', false);
    }
    const stateRow = googleConnection.consumeAuthState(db, state);
    if (!stateRow) {
      return renderPage('Authorization failed', 'Invalid or expired OAuth state.', false);
    }
    const tokens = await googleConnection.exchangeCodeForTokens(db, { code, redirectUri: stateRow.redirect_uri });
    const userInfo = await googleConnection.fetchUserInfo(tokens.access_token);
    googleConnection.upsertGoogleAccount(db, {
      sub: userInfo.sub,
      email: userInfo.email,
      name: userInfo.name,
      picture: userInfo.picture,
      tokens,
    });
    return renderPage('Connected to Google', `Signed in as ${userInfo.email || userInfo.name || 'your Google account'}. You can close this window.`, true);
  } catch (error) {
    console.error('Google OAuth callback error:', error);
    return renderPage('Authorization failed', error.message || 'An unexpected error occurred.', false);
  }
});

fastify.get('/api/connections/google/albums', async (request, reply) => {
  try {
    const account = googleConnection.getConnectedAccount(db);
    if (!account) return reply.status(404).send({ error: 'No Google account connected.' });
    const albums = await googlePhotos.listAlbums(db, account.id);
    return { albums };
  } catch (error) {
    console.error('Error listing Google Photos albums:', error);
    reply.status(error.status || 500).send({ error: error.message || 'Failed to list Google Photos albums' });
  }
});

fastify.get('/api/connections/google/calendars', async (request, reply) => {
  try {
    const account = googleConnection.getConnectedAccount(db);
    if (!account) return reply.status(404).send({ error: 'No Google account connected.' });
    const calendars = await googleCalendar.listCalendars(db, account.id);
    return { calendars };
  } catch (error) {
    console.error('Error listing Google calendars:', error);
    reply.status(500).send({ error: error.message || 'Failed to list Google calendars' });
  }
});

// Loads a calendar source by id, asserting it's a writable Google source.
// Sends a 404 (missing) or 400 (read-only, non-Google) and returns null on failure.
const loadGoogleCalendarSource = (id, reply) => {
  const source = db.prepare('SELECT * FROM calendar_sources WHERE id = ?').get(id);
  if (!source) {
    reply.status(404).send({ error: 'Calendar source not found' });
    return null;
  }
  if (source.type !== 'Google') {
    reply.status(400).send({ error: 'This calendar type is read-only.' });
    return null;
  }
  return source;
};

fastify.post('/api/calendar-sources/:id/events', async (request, reply) => {
  try {
    const { id } = request.params;
    const source = loadGoogleCalendarSource(id, reply);
    if (!source) return;
    const account = loadConnectedGoogleAccountOr400(reply);
    if (!account) return;

    const created = await googleCalendar.createEvent(db, account.id, source.url, request.body || {});
    if (calendarSyncService) calendarSyncService.syncSource(source.id).catch(() => { });
    return { success: true, event: created };
  } catch (error) {
    console.error('Error creating Google calendar event:', error);
    reply.status(error.status || 500).send({ error: error.message || 'Failed to create event' });
  }
});

fastify.patch('/api/calendar-sources/:id/events/:eventId', async (request, reply) => {
  try {
    const { id, eventId } = request.params;
    const source = loadGoogleCalendarSource(id, reply);
    if (!source) return;
    const account = loadConnectedGoogleAccountOr400(reply);
    if (!account) return;

    const updated = await googleCalendar.updateEvent(db, account.id, source.url, eventId, request.body || {});
    if (calendarSyncService) calendarSyncService.syncSource(source.id).catch(() => { });
    return { success: true, event: updated };
  } catch (error) {
    console.error('Error updating Google calendar event:', error);
    reply.status(error.status || 500).send({ error: error.message || 'Failed to update event' });
  }
});

fastify.delete('/api/calendar-sources/:id/events/:eventId', async (request, reply) => {
  try {
    const { id, eventId } = request.params;
    const source = loadGoogleCalendarSource(id, reply);
    if (!source) return;
    const account = loadConnectedGoogleAccountOr400(reply);
    if (!account) return;

    await googleCalendar.deleteEvent(db, account.id, source.url, eventId);
    if (calendarSyncService) calendarSyncService.syncSource(source.id).catch(() => { });
    return { success: true };
  } catch (error) {
    console.error('Error deleting Google calendar event:', error);
    reply.status(error.status || 500).send({ error: error.message || 'Failed to delete event' });
  }
});

fastify.delete('/api/connections/google/account', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    const account = googleConnection.getConnectedAccount(db);
    if (!account) {
      return { success: true, message: 'No Google account connected.' };
    }
    await googleConnection.revokeAndDisconnect(db, account.id);
    return { success: true };
  } catch (error) {
    console.error('Error disconnecting Google account:', error);
    reply.status(500).send({ error: error.message || 'Failed to disconnect Google account' });
  }
});

// Home Assistant connection routes (issue #57).
//
// The status route reports whether a token is stored, never the token itself —
// a Home Assistant long-lived token controls the whole house, so it is stored
// encrypted, redacted from GET /api/settings, and written blind.
fastify.get('/api/connections/homeassistant/status', async (request, reply) => {
  try {
    const status = homeAssistant.getHomeAssistantStatus(db);
    return {
      ...status,
      encryption: { configured: status.encryption_configured, status: getEncryptionStatus() },
    };
  } catch (error) {
    console.error('Error fetching Home Assistant status:', error);
    reply.status(500).send({ error: 'Failed to fetch Home Assistant status' });
  }
});

fastify.put('/api/connections/homeassistant', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    const { url, token, weather_entity } = request.body || {};

    // Only the token needs encryption, so only the token needs the key.
    if (token !== undefined && token !== null && String(token).trim() !== '' && !isEncryptionConfigured()) {
      return reply.status(400).send({ error: 'ENCRYPTION_KEY is not configured on the server.' });
    }

    homeAssistant.saveConfig(db, { url, token, weatherEntity: weather_entity });
    // Provider config changed, so anything cached under the old settings is stale.
    weatherService.clearCache();
    // Panels' live link starts again with the new address or token.
    haLive.reset();
    haPanels.refreshWatched();
    return { success: true, status: homeAssistant.getHomeAssistantStatus(db) };
  } catch (error) {
    console.error('Error saving Home Assistant config:', error);
    reply.status(400).send({ error: error.message || 'Failed to save Home Assistant config' });
  }
});

fastify.post('/api/connections/homeassistant/test', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    return await homeAssistant.testConnection(db);
  } catch (error) {
    console.error('Error testing Home Assistant connection:', error);
    reply.status(500).send({ error: error.message || 'Failed to test Home Assistant connection' });
  }
});

fastify.get('/api/connections/homeassistant/weather-entities', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    if (!homeAssistant.isConfigured(db)) {
      return reply.status(400).send({ error: 'Home Assistant is not configured.' });
    }
    return { entities: await homeAssistant.listWeatherEntities(db) };
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 500;
    console.error('Error listing Home Assistant weather entities:', error.message);
    reply.status(status).send({ error: error.message || 'Failed to list weather entities' });
  }
});

fastify.delete('/api/connections/homeassistant', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    homeAssistant.clearConfig(db);
    weatherService.clearCache();
    haLive.reset();
    haPanels.refreshWatched();
    return { success: true };
  } catch (error) {
    console.error('Error clearing Home Assistant config:', error);
    reply.status(500).send({ error: error.message || 'Failed to clear Home Assistant config' });
  }
});

// Which weather provider is active and whether it is usable. Lets the Admin
// Panel show "no API key saved" without the key ever being sent to it.
fastify.get('/api/connections/weather/status', async (request, reply) => {
  try {
    const status = weatherService.getProviderStatus(db, { demoMode: DEMO_MODE });
    const hasApiKey = !!db.prepare('SELECT value FROM settings WHERE key = ?').get('WEATHER_API_KEY')?.value;
    return { ...status, has_api_key: hasApiKey };
  } catch (error) {
    console.error('Error fetching weather provider status:', error);
    reply.status(500).send({ error: 'Failed to fetch weather provider status' });
  }
});

// Apple Calendar (iCloud CalDAV) connection routes
fastify.post('/api/connections/apple/calendars', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    const { appleId, appPassword } = request.body || {};
    if (!appleId || !appPassword) {
      return reply.status(400).send({ error: 'Apple ID and app-specific password are required.' });
    }
    const { calendars } = await appleCalDAV.discoverAndListCalendars(appleId.trim(), appPassword.trim());
    return { calendars };
  } catch (error) {
    console.error('Apple CalDAV discovery error:', error.message);
    reply.status(400).send({ error: error.message || 'Failed to connect to iCloud. Check your Apple ID and app-specific password.' });
  }
});

// Calendar sources routes
fastify.get('/api/calendar-sources', async (request, reply) => {
  try {
    const rows = db.prepare('SELECT id, name, type, url, username, color, enabled, sort_order, created_at FROM calendar_sources ORDER BY sort_order, id').all();
    // A private ICS link reads the whole calendar to whoever holds it, so a
    // plugin gets everything but the address and the account.
    if (request.pluginCaller) return rows.map(({ url, username, ...rest }) => rest);
    return rows;
  } catch (error) {
    console.error('Error fetching calendar sources:', error);
    reply.status(500).send({ error: 'Failed to fetch calendar sources' });
  }
});

fastify.post('/api/calendar-sources', async (request, reply) => {
  // Demo-blocked: with the sync service running in demo mode, a visitor-added
  // source would be fetched server-side (SSRF). Only the seeded feeds sync.
  if (demoBlocked(reply)) return;
  const { name, type, url, username, password, color } = request.body;
  if (!name || !type || !url) {
    return reply.status(400).send({ error: 'Name, type, and URL are required.' });
  }
  if (!['ICS', 'CalDAV', 'Google', 'Apple'].includes(type)) {
    return reply.status(400).send({ error: 'Type must be ICS, CalDAV, Google, or Apple.' });
  }
  if (type === 'Google' && !googleConnection.getConnectedAccount(db)) {
    return reply.status(400).send({ error: 'Connect your Google account before adding a Google calendar.' });
  }
  if (type === 'Apple' && (!request.body.username || !password)) {
    return reply.status(400).send({ error: 'Apple ID and app-specific password are required.' });
  }
  try {
    const encryptedPassword = password ? encryptPassword(password) : null;
    const maxOrder = db.prepare('SELECT MAX(sort_order) as max FROM calendar_sources').get();
    const nextOrder = (maxOrder.max || 0) + 1;

    const stmt = db.prepare(`
      INSERT INTO calendar_sources (name, type, url, username, password, color, enabled, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const info = stmt.run(name, type, url, username || null, encryptedPassword, color || '#6e44ff', 1, nextOrder);

    if (calendarSyncService) {
      calendarSyncService.onSourceCreated(info.lastInsertRowid);
    }

    return { id: info.lastInsertRowid, success: true };
  } catch (error) {
    console.error('Error adding calendar source:', error);
    reply.status(500).send({ error: 'Failed to add calendar source' });
  }
});

fastify.patch('/api/calendar-sources/:id', async (request, reply) => {
  // Demo-blocked: editing a source's URL would make the sync service fetch a
  // visitor-supplied address (SSRF).
  if (demoBlocked(reply)) return;
  const { id } = request.params;
  const { name, type, url, username, password, color, enabled } = request.body;

  try {
    const existing = db.prepare('SELECT * FROM calendar_sources WHERE id = ?').get(id);
    if (!existing) {
      return reply.status(404).send({ error: 'Calendar source not found' });
    }

    const updateFields = [];
    const updateValues = [];

    if (name !== undefined) { updateFields.push('name = ?'); updateValues.push(name); }
    if (type !== undefined) {
      if (!['ICS', 'CalDAV', 'Apple'].includes(type)) {
        return reply.status(400).send({ error: 'Type must be ICS, CalDAV, or Apple.' });
      }
      updateFields.push('type = ?');
      updateValues.push(type);
    }
    if (url !== undefined) { updateFields.push('url = ?'); updateValues.push(url); }
    if (username !== undefined) { updateFields.push('username = ?'); updateValues.push(username || null); }
    if (password !== undefined && password !== '') {
      const encryptedPassword = encryptPassword(password);
      updateFields.push('password = ?');
      updateValues.push(encryptedPassword);
    }
    if (color !== undefined) { updateFields.push('color = ?'); updateValues.push(color); }
    if (enabled !== undefined) { updateFields.push('enabled = ?'); updateValues.push(enabled ? 1 : 0); }

    if (updateFields.length === 0) {
      return reply.status(400).send({ error: 'No fields to update' });
    }

    updateValues.push(id);
    const stmt = db.prepare(`UPDATE calendar_sources SET ${updateFields.join(', ')} WHERE id = ?`);
    const info = stmt.run(...updateValues);

    if (info.changes === 0) {
      return reply.status(404).send({ error: 'Calendar source not found' });
    }

    if (calendarSyncService) {
      if (enabled !== undefined) {
        calendarSyncService.onSourceToggled(parseInt(id), enabled);
      } else {
        calendarSyncService.onSourceUpdated(parseInt(id));
      }
    }

    return { success: true, message: 'Calendar source updated successfully' };
  } catch (error) {
    console.error('Error updating calendar source:', error);
    reply.status(500).send({ error: 'Failed to update calendar source' });
  }
});

fastify.delete('/api/calendar-sources/:id', async (request, reply) => {
  // Demo-blocked so one visitor can't remove the curated demo feeds for the next.
  if (demoBlocked(reply)) return;
  const { id } = request.params;
  try {
    if (calendarSyncService) {
      calendarSyncService.onSourceDeleted(parseInt(id));
    }

    const stmt = db.prepare('DELETE FROM calendar_sources WHERE id = ?');
    const info = stmt.run(id);
    if (info.changes === 0) {
      return reply.status(404).send({ error: 'Calendar source not found' });
    }
    return { success: true, message: 'Calendar source deleted successfully' };
  } catch (error) {
    console.error('Error deleting calendar source:', error);
    reply.status(500).send({ error: 'Failed to delete calendar source' });
  }
});

fastify.post('/api/calendar-sources/:id/test', async (request, reply) => {
  if (demoBlocked(reply)) return;
  const { id } = request.params;
  try {
    const source = db.prepare('SELECT * FROM calendar_sources WHERE id = ?').get(id);
    if (!source) {
      return reply.status(404).send({ error: 'Calendar source not found' });
    }

    if (source.type === 'ICS') {
      const response = await axios.get(source.url, { timeout: 10000 });
      const jcalData = ICAL.parse(response.data);
      const comp = new ICAL.Component(jcalData);
      const vevents = comp.getAllSubcomponents('vevent');
      return { success: true, eventCount: vevents.length, message: 'ICS calendar connection successful' };
    } else if (source.type === 'CalDAV') {
      const decryptedPassword = decryptPassword(source.password);
      const authHeader = 'Basic ' + Buffer.from(`${source.username}:${decryptedPassword}`).toString('base64');
      const response = await axios.get(source.url, {
        headers: { 'Authorization': authHeader },
        timeout: 10000
      });
      return { success: true, message: 'CalDAV connection successful' };
    } else if (source.type === 'Apple') {
      const decryptedPassword = decryptPassword(source.password);
      const events = await appleCalDAV.fetchCalendarEvents(source.url, source.username, decryptedPassword);
      return { success: true, eventCount: events.length, message: 'iCloud calendar connection successful' };
    }
  } catch (error) {
    console.error('Error testing calendar source:', error);
    return reply.status(400).send({
      success: false,
      error: 'Failed to connect to calendar source',
      details: error.message
    });
  }
});


// Get calendar events from cache (fast)
fastify.get('/api/calendar-events', async (request, reply) => {
  try {
    const { start, end } = request.query;

    if (!calendarSyncService) {
      return reply.status(503).send({ error: 'Calendar sync service not initialized' });
    }

    const events = calendarSyncService.getCachedEvents(start, end);
    return events;
  } catch (error) {
    console.error('Error fetching calendar events:', error);
    reply.status(500).send({ error: 'Failed to fetch calendar events.' });
  }
});

// Get calendar sync status for all sources
fastify.get('/api/calendar-sync/status', async (request, reply) => {
  try {
    if (!calendarSyncService) {
      return reply.status(503).send({ error: 'Calendar sync service not initialized' });
    }
    const status = calendarSyncService.getSyncStatus();
    return status;
  } catch (error) {
    console.error('Error fetching sync status:', error);
    reply.status(500).send({ error: 'Failed to fetch sync status' });
  }
});

// Get sync status for a specific source
fastify.get('/api/calendar-sync/status/:sourceId', async (request, reply) => {
  try {
    const { sourceId } = request.params;
    if (!calendarSyncService) {
      return reply.status(503).send({ error: 'Calendar sync service not initialized' });
    }
    const status = calendarSyncService.getSyncStatus(parseInt(sourceId));
    return status || { source_id: sourceId, last_sync_at: null, last_sync_status: 'never' };
  } catch (error) {
    console.error('Error fetching sync status:', error);
    reply.status(500).send({ error: 'Failed to fetch sync status' });
  }
});

// Trigger manual sync for a specific source
fastify.post('/api/calendar-sync/:sourceId', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    const { sourceId } = request.params;
    if (!calendarSyncService) {
      return reply.status(503).send({ error: 'Calendar sync service not initialized' });
    }
    const result = await calendarSyncService.syncSource(parseInt(sourceId));
    return result;
  } catch (error) {
    console.error('Error syncing calendar source:', error);
    reply.status(500).send({ error: 'Failed to sync calendar source' });
  }
});

// Trigger manual sync for all sources
fastify.post('/api/calendar-sync/all', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    if (!calendarSyncService) {
      return reply.status(503).send({ error: 'Calendar sync service not initialized' });
    }
    const results = await calendarSyncService.syncAllSources();
    routines.syncCalendarRoutines();
    return results;
  } catch (error) {
    console.error('Error syncing all calendar sources:', error);
    reply.status(500).send({ error: 'Failed to sync calendar sources' });
  }
});

// Set sync interval for a specific source
fastify.patch('/api/calendar-sync/:sourceId/interval', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    const { sourceId } = request.params;
    const { interval_minutes } = request.body;

    if (interval_minutes === undefined || interval_minutes < 0) {
      return reply.status(400).send({ error: 'interval_minutes must be a non-negative number' });
    }

    if (!calendarSyncService) {
      return reply.status(503).send({ error: 'Calendar sync service not initialized' });
    }

    calendarSyncService.setSyncInterval(parseInt(sourceId), interval_minutes);
    return { success: true, message: `Sync interval set to ${interval_minutes} minutes` };
  } catch (error) {
    console.error('Error setting sync interval:', error);
    reply.status(500).send({ error: 'Failed to set sync interval' });
  }
});

// Get sync interval for a specific source
fastify.get('/api/calendar-sync/:sourceId/interval', async (request, reply) => {
  try {
    const { sourceId } = request.params;
    if (!calendarSyncService) {
      return reply.status(503).send({ error: 'Calendar sync service not initialized' });
    }
    const interval = calendarSyncService.getSyncInterval(parseInt(sourceId));
    return { source_id: parseInt(sourceId), interval_minutes: interval };
  } catch (error) {
    console.error('Error getting sync interval:', error);
    reply.status(500).send({ error: 'Failed to get sync interval' });
  }
});


// Photo sources routes
fastify.get('/api/photo-sources', async (request, reply) => {
  try {
    const rows = db.prepare('SELECT id, name, type, url, album_id, enabled, sort_order, created_at FROM photo_sources ORDER BY sort_order, id').all();
    return rows;
  } catch (error) {
    console.error('Error fetching photo sources:', error);
    reply.status(500).send({ error: 'Failed to fetch photo sources' });
  }
});

fastify.post('/api/photo-sources', async (request, reply) => {
  const { name, type, url, api_key, username, password, album_id, refresh_token } = request.body;
  if (!name || !type) {
    return reply.status(400).send({ error: 'Name and type are required.' });
  }
  if (!['Immich', 'GooglePhotos', 'HomeGlowPhotos'].includes(type)) {
    return reply.status(400).send({ error: 'Type must be Immich, GooglePhotos, or HomeGlowPhotos.' });
  }
  try {
    const encryptedApiKey = api_key ? encryptPassword(api_key) : null;
    const encryptedPassword = password ? encryptPassword(password) : null;
    const encryptedRefreshToken = refresh_token ? encryptPassword(refresh_token) : null;
    const maxOrder = db.prepare('SELECT MAX(sort_order) as max FROM photo_sources').get();
    const nextOrder = (maxOrder.max || 0) + 1;

    const stmt = db.prepare(`
      INSERT INTO photo_sources (name, type, url, api_key, username, password, album_id, refresh_token, enabled, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const info = stmt.run(name, type, url || null, encryptedApiKey, username || null, encryptedPassword, album_id || null, encryptedRefreshToken, 1, nextOrder);
    return { id: info.lastInsertRowid, success: true };
  } catch (error) {
    console.error('Error adding photo source:', error);
    reply.status(500).send({ error: 'Failed to add photo source' });
  }
});

fastify.patch('/api/photo-sources/:id', async (request, reply) => {
  const { id } = request.params;
  const { name, type, url, api_key, username, password, album_id, refresh_token, enabled } = request.body;

  try {
    const existing = db.prepare('SELECT * FROM photo_sources WHERE id = ?').get(id);
    if (!existing) {
      return reply.status(404).send({ error: 'Photo source not found' });
    }

    const updateFields = [];
    const updateValues = [];

    if (name !== undefined) { updateFields.push('name = ?'); updateValues.push(name); }
    if (type !== undefined) {
      if (!['Immich', 'GooglePhotos', 'HomeGlowPhotos'].includes(type)) {
        return reply.status(400).send({ error: 'Type must be Immich, GooglePhotos, or HomeGlowPhotos.' });
      }
      updateFields.push('type = ?');
      updateValues.push(type);
    }
    if (url !== undefined) { updateFields.push('url = ?'); updateValues.push(url || null); }
    if (api_key !== undefined && api_key !== '') {
      const encryptedApiKey = encryptPassword(api_key);
      updateFields.push('api_key = ?');
      updateValues.push(encryptedApiKey);
    }
    if (username !== undefined) { updateFields.push('username = ?'); updateValues.push(username || null); }
    if (password !== undefined && password !== '') {
      const encryptedPassword = encryptPassword(password);
      updateFields.push('password = ?');
      updateValues.push(encryptedPassword);
    }
    if (album_id !== undefined) { updateFields.push('album_id = ?'); updateValues.push(album_id || null); }
    if (refresh_token !== undefined && refresh_token !== '') {
      const encryptedRefreshToken = encryptPassword(refresh_token);
      updateFields.push('refresh_token = ?');
      updateValues.push(encryptedRefreshToken);
    }
    if (enabled !== undefined) { updateFields.push('enabled = ?'); updateValues.push(enabled ? 1 : 0); }

    if (updateFields.length === 0) {
      return reply.status(400).send({ error: 'No fields to update' });
    }

    updateValues.push(id);
    const stmt = db.prepare(`UPDATE photo_sources SET ${updateFields.join(', ')} WHERE id = ?`);
    const info = stmt.run(...updateValues);

    if (info.changes === 0) {
      return reply.status(404).send({ error: 'Photo source not found' });
    }
    return { success: true, message: 'Photo source updated successfully' };
  } catch (error) {
    console.error('Error updating photo source:', error);
    reply.status(500).send({ error: 'Failed to update photo source' });
  }
});

fastify.delete('/api/photo-sources/:id', async (request, reply) => {
  const { id } = request.params;
  try {
    const picked = db.prepare('SELECT local_path FROM google_picked_media WHERE source_id = ?').all(id);
    for (const p of picked) googlePhotosPicker.removeLocalFile(p.local_path);
    db.prepare('DELETE FROM google_picked_media WHERE source_id = ?').run(id);

    const homeglowDir = path.join(__dirname, 'uploads', 'homeglow-photos', String(id));
    try { fsSync.rmSync(homeglowDir, { recursive: true, force: true }); } catch (_) { }
    db.prepare('DELETE FROM homeglow_photos WHERE source_id = ?').run(id);

    const stmt = db.prepare('DELETE FROM photo_sources WHERE id = ?');
    const info = stmt.run(id);
    if (info.changes === 0) {
      return reply.status(404).send({ error: 'Photo source not found' });
    }
    return { success: true, message: 'Photo source deleted successfully' };
  } catch (error) {
    console.error('Error deleting photo source:', error);
    reply.status(500).send({ error: 'Failed to delete photo source' });
  }
});

fastify.post('/api/photo-sources/:id/test', async (request, reply) => {
  const { id } = request.params;
  try {
    const source = db.prepare('SELECT * FROM photo_sources WHERE id = ?').get(id);
    if (!source) {
      return reply.status(404).send({ error: 'Photo source not found' });
    }

    if (source.type === 'Immich') {
      // Checked before the request rather than left to the catch-all below: a
      // missing URL threw `Cannot read properties of null (reading 'replace')`
      // and surfaced as a generic connection failure, which sends people
      // checking their network for a field they never filled in.
      if (!source.url) {
        return reply.status(400).send({
          success: false,
          error: 'No Immich address saved for this source. Enter the server address, save, then test.',
        });
      }

      const decryptedApiKey = decryptPassword(source.api_key);
      if (!decryptedApiKey) {
        // decryptPassword returns null both when nothing is stored and when a
        // stored value cannot be read. Telling those apart matters: the second
        // is not fixed by re-checking the key in Immich.
        return reply.status(400).send({
          success: false,
          error: source.api_key
            ? 'The saved API key could not be read. Paste the key again and save.'
            : 'No API key saved for this source. Paste an Immich API key and save, then test.',
        });
      }

      const baseUrl = source.url.replace(/\/+$/, '');
      const apiBase = baseUrl.includes('/api') ? baseUrl : `${baseUrl}/api`;
      const immichHeaders = {
        'x-api-key': decryptedApiKey,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      };
      console.log(`Testing Immich connection to: ${apiBase}/search/random`);
      const response = await axios.post(`${apiBase}/search/random`,
        { size: 1 },
        { headers: immichHeaders, timeout: 10000 }
      );
      const assetCount = response.data.length || 0;

      // The widget does not call /search/random when an album is set — it
      // queries that album. Testing only the random endpoint reported success
      // for a source whose album id was wrong, and the photos still never
      // appeared. Exercise the same call the widget will make.
      if (source.album_id) {
        let albumTotal;
        try {
          const albumResponse = await axios.post(`${apiBase}/search/metadata`,
            { albumIds: [source.album_id], page: 1, size: 1 },
            { headers: immichHeaders, timeout: 10000 }
          );
          const bucket = albumResponse.data?.assets || {};
          albumTotal = typeof bucket.total === 'number' ? bucket.total : (bucket.items || []).length;
        } catch (albumError) {
          return reply.status(400).send({
            success: false,
            error: 'Connected to Immich, but looking up that album failed. Check the album id.',
            details: albumError.response?.data?.message || albumError.message,
          });
        }

        if (!albumTotal) {
          return reply.status(400).send({
            success: false,
            error: 'Connected to Immich, but that album id matched no photos. Check the album id, or clear it to use the whole library.',
          });
        }

        return {
          success: true,
          assetCount: albumTotal,
          message: `Immich connection successful (album has ${albumTotal} photo${albumTotal === 1 ? '' : 's'})`,
        };
      }

      return { success: true, assetCount, message: `Immich connection successful (${assetCount} assets found)` };
    } else if (source.type === 'GooglePhotos') {
      const account = googleConnection.getConnectedAccount(db);
      if (!account) {
        return reply.status(400).send({ success: false, error: 'No Google account connected. Connect one in Admin > Connections.' });
      }
      const count = db.prepare('SELECT COUNT(*) AS c FROM google_picked_media WHERE source_id = ?').get(source.id).c;
      return { success: true, message: `${count} picked photo${count === 1 ? '' : 's'} available for this source.` };
    } else if (source.type === 'HomeGlowPhotos') {
      const count = db.prepare('SELECT COUNT(*) AS c FROM homeglow_photos WHERE source_id = ?').get(source.id).c;
      return { success: true, message: `${count} uploaded photo${count === 1 ? '' : 's'} available for this source.` };
    }
    return reply.status(400).send({ success: false, error: `Unsupported photo source type: ${source.type}` });
  } catch (error) {
    console.error('Error testing photo source:', error.message);
    if (error.code === 'ECONNREFUSED') {
      return reply.status(400).send({ success: false, error: 'Connection refused. Check that the Immich server URL is correct and the server is running.', details: error.message });
    }
    if (error.code === 'ENOTFOUND') {
      return reply.status(400).send({ success: false, error: 'Host not found. Check the Immich server URL.', details: error.message });
    }
    if (error.code === 'ETIMEDOUT' || error.code === 'ECONNABORTED') {
      return reply.status(400).send({ success: false, error: 'Connection timed out. The server may be unreachable from this network.', details: error.message });
    }
    if (error.response) {
      console.error(`Response status: ${error.response.status}`);
      console.error(`Response data:`, error.response.data);
      if (error.response.status === 401) {
        return reply.status(400).send({ success: false, error: 'Authentication failed. Check your API key.', details: `HTTP ${error.response.status}` });
      }
      if (error.response.status === 404) {
        return reply.status(400).send({ success: false, error: 'API endpoint not found. Check your Immich server URL - it should be the base URL (e.g., https://immich.example.com).', details: `HTTP ${error.response.status}` });
      }
    }
    return reply.status(400).send({
      success: false,
      error: 'Failed to connect to photo source',
      details: error.message,
      responseStatus: error.response?.status,
      responseData: error.response?.data
    });
  }
});

fastify.get('/api/photo-proxy/:sourceId/:assetId', async (request, reply) => {
  const { sourceId, assetId } = request.params;
  const { size = 'preview' } = request.query;

  try {
    const source = db.prepare('SELECT * FROM photo_sources WHERE id = ?').get(sourceId);
    if (!source) {
      return reply.status(404).send({ error: 'Photo source not found' });
    }

    const decryptedApiKey = decryptPassword(source.api_key);
    const baseUrl = source.url.replace(/\/+$/, '');
    const apiBase = baseUrl.includes('/api') ? baseUrl : `${baseUrl}/api`;
    const response = await axios.get(`${apiBase}/assets/${assetId}/thumbnail`, {
      headers: {
        'x-api-key': decryptedApiKey
      },
      params: { size },
      responseType: 'arraybuffer',
      timeout: 15000
    });

    reply.header('Content-Type', response.headers['content-type'] || 'image/jpeg');
    reply.header('Cache-Control', 'public, max-age=86400');
    return reply.send(Buffer.from(response.data));
  } catch (error) {
    console.error('Error proxying photo:', error.message);
    if (error.response) {
      console.error(`Immich response status: ${error.response.status}`);
      console.error(`Immich response data:`, error.response.data);
    }
    return reply.status(500).send({ error: 'Failed to load photo' });
  }
});

// Loads a HomeGlow Photos source by id, asserting its type. On miss, sends a
// 404 and returns null so the caller can `if (!source) return;`.
const loadHomeGlowPhotoSourceOr404 = (sourceId, reply) => {
  const source = db.prepare('SELECT id, type FROM photo_sources WHERE id = ?').get(sourceId);
  if (!source || source.type !== 'HomeGlowPhotos') {
    reply.status(404).send({ error: 'HomeGlow Photos source not found' });
    return null;
  }
  return source;
};

// HomeGlow Photos - list uploaded photos for a source
fastify.get('/api/photo-sources/:sourceId/uploaded', async (request, reply) => {
  const { sourceId } = request.params;
  try {
    const source = loadHomeGlowPhotoSourceOr404(sourceId, reply);
    if (!source) return;
    const rows = db.prepare(
      'SELECT id, filename, original_name, mime_type, size, uploaded_at FROM homeglow_photos WHERE source_id = ? ORDER BY uploaded_at DESC'
    ).all(sourceId);
    return rows.map((r) => ({
      ...r,
      url: `/api/photo-sources/${sourceId}/uploaded/${r.id}/file`,
      thumbnail_url: `/api/photo-sources/${sourceId}/uploaded/${r.id}/file`,
    }));
  } catch (error) {
    console.error('Error listing uploaded photos:', error);
    reply.status(500).send({ error: 'Failed to list uploaded photos' });
  }
});

// HomeGlow Photos - how many of a source's photos carry a date and a place,
// for the line on the Photos page. `reading` while the startup read of photos
// uploaded before this version is still under way.
fastify.get('/api/photo-sources/:sourceId/uploaded/details', async (request, reply) => {
  const { sourceId } = request.params;
  try {
    const source = loadHomeGlowPhotoSourceOr404(sourceId, reply);
    if (!source) return;
    const rows = db.prepare(
      'SELECT taken_on, latitude, longitude, details_read_at FROM homeglow_photos WHERE source_id = ?'
    ).all(sourceId);
    return {
      total: rows.length,
      withDate: rows.filter((r) => r.taken_on).length,
      withPlace: rows.filter((r) => r.latitude != null && placeName(r.latitude, r.longitude)).length,
      reading: photoExif.isReadingPhotoDetails() || rows.some((r) => !r.details_read_at),
    };
  } catch (error) {
    console.error('Error counting photo details:', error);
    reply.status(500).send({ error: 'Failed to count photo details' });
  }
});

// HomeGlow Photos - serve a single uploaded file
fastify.get('/api/photo-sources/:sourceId/uploaded/:photoId/file', async (request, reply) => {
  const { sourceId, photoId } = request.params;
  try {
    const row = db.prepare(
      'SELECT filename, mime_type FROM homeglow_photos WHERE id = ? AND source_id = ?'
    ).get(photoId, sourceId);
    if (!row) return reply.status(404).send({ error: 'Photo not found' });
    const filePath = path.join(__dirname, 'uploads', 'homeglow-photos', String(sourceId), row.filename);
    if (!fsSync.existsSync(filePath)) return reply.status(404).send({ error: 'File missing' });
    // A row stored before uploads were typed by content can name any type,
    // SVG included; anything but a known image is only a download.
    if (IMAGE_MIMES.has(row.mime_type)) {
      reply.header('Content-Type', row.mime_type);
    } else {
      reply.header('Content-Type', 'application/octet-stream');
      reply.header('Content-Disposition', 'attachment');
    }
    reply.headers(UPLOAD_SERVE_HEADERS);
    reply.header('Cache-Control', 'private, max-age=86400');
    return reply.send(fsSync.createReadStream(filePath));
  } catch (error) {
    console.error('Error serving uploaded photo:', error);
    reply.status(500).send({ error: 'Failed to load photo' });
  }
});

// HomeGlow Photos - upload one or more photos (multipart)
fastify.post('/api/photo-sources/:sourceId/uploaded', async (request, reply) => {
  if (demoBlocked(reply)) return;
  const { sourceId } = request.params;
  const added = [];
  const failed = [];
  try {
    const source = loadHomeGlowPhotoSourceOr404(sourceId, reply);
    if (!source) return;
    const uploadDir = path.join(__dirname, 'uploads', 'homeglow-photos', String(sourceId));
    await fs.mkdir(uploadDir, { recursive: true });

    // A photo over the 25 MB limit arrives cut short (`truncated`) and is
    // reported as failed, and the rest are read on. Left to throw, the reader
    // raises the limit as soon as it parses that far, which can be while an
    // earlier photo is still being saved: the error then comes out of the loop
    // before the large photo is reached, and the whole upload failed (#253).
    const parts = request.parts({ throwFileSizeLimit: false });
    for await (const part of parts) {
      if (part.type !== 'file') continue;
      if (!part.mimetype || !part.mimetype.startsWith('image/')) {
        failed.push({ name: part.filename, reason: 'Not an image' });
        await part.toBuffer().catch(() => null);
        continue;
      }
      try {
        const buffer = await part.toBuffer();
        if (part.file.truncated) {
          failed.push({ name: part.filename, reason: 'Larger than 25 MB' });
          continue;
        }
        // The extension and the stored type come from the file's bytes.
        const sniffed = sniffImage(buffer);
        if (!sniffed) {
          failed.push({ name: part.filename, reason: 'Not a supported image' });
          continue;
        }
        const filename = `${crypto.randomBytes(12).toString('hex')}.${sniffed.ext}`;
        const filePath = path.join(uploadDir, filename);
        await fs.writeFile(filePath, buffer);
        // The day it was taken and where, for the screensaver's photo details.
        const details = await photoExif.readPhotoDetails(buffer);
        const info = db.prepare(
          `INSERT INTO homeglow_photos (source_id, filename, original_name, mime_type, size, taken_on, latitude, longitude, details_read_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
        ).run(sourceId, filename, part.filename || null, sniffed.mime, buffer.length, details.takenOn, details.latitude, details.longitude);
        added.push({ id: info.lastInsertRowid, filename, original_name: part.filename });
      } catch (err) {
        console.error('Upload failure for part:', err);
        failed.push({ name: part.filename, reason: err.message });
      }
    }
    return { success: true, added: added.length, failed: failed.length, items: added, errors: failed };
  } catch (error) {
    console.error('Error uploading photos:', error);
    reply.status(500).send({ error: 'Failed to upload photos' });
  }
});

// Appearance backgrounds (household, display and tab). See
// services/appearanceAssets.js: type checked by content, size capped.
const UPLOADS_ROOT = path.join(__dirname, 'uploads');

fastify.get('/api/appearance/backgrounds', async (request, reply) => {
  try {
    return await appearanceAssets.listBackgrounds(UPLOADS_ROOT);
  } catch (error) {
    console.error('Error listing appearance backgrounds:', error);
    return reply.status(500).send({ error: 'Failed to list backgrounds' });
  }
});

fastify.post('/api/appearance/backgrounds', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    const part = await request.file({ limits: { fileSize: appearanceAssets.BACKGROUND_MAX_BYTES + 1 } });
    if (!part) return reply.status(400).send({ error: 'No image received.' });
    const buffer = await part.toBuffer();
    if (part.file.truncated) {
      return reply.status(413).send({ error: 'Background images must be 10 MB or smaller.' });
    }
    const saved = await appearanceAssets.saveBackground(UPLOADS_ROOT, buffer);
    if (saved.error) return reply.status(saved.status).send({ error: saved.error });
    return saved;
  } catch (error) {
    if (error.code === 'FST_REQ_FILE_TOO_LARGE') {
      return reply.status(413).send({ error: 'Background images must be 10 MB or smaller.' });
    }
    console.error('Error saving appearance background:', error);
    return reply.status(500).send({ error: 'Failed to save background' });
  }
});

fastify.get('/api/appearance/backgrounds/:file', async (request, reply) => {
  const resolved = appearanceAssets.resolveBackground(UPLOADS_ROOT, request.params.file);
  if (!resolved) return reply.status(404).send({ error: 'Background not found' });
  try {
    const buffer = await fs.readFile(resolved.path);
    // The name is random and never reused, so the bytes behind it never change.
    reply.header('Content-Type', resolved.type);
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    reply.header('X-Content-Type-Options', 'nosniff');
    return reply.send(buffer);
  } catch (error) {
    if (error.code === 'ENOENT') return reply.status(404).send({ error: 'Background not found' });
    console.error('Error serving appearance background:', error);
    return reply.status(500).send({ error: 'Failed to load background' });
  }
});

fastify.delete('/api/appearance/backgrounds/:file', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    const removed = await appearanceAssets.deleteBackground(UPLOADS_ROOT, request.params.file);
    if (!removed) return reply.status(404).send({ error: 'Background not found' });
    return { success: true };
  } catch (error) {
    console.error('Error deleting appearance background:', error);
    return reply.status(500).send({ error: 'Failed to delete background' });
  }
});

// Themes: installed from the themes repository or uploaded as a folder, kept
// under uploads/themes. See services/themeStore.js for what is checked here
// and what every display checks before it uses one.
const DEFAULT_THEMES_REPOSITORY = 'jherforth/HomeGlowThemes';
const THEMES_REPOSITORY = isValidRepositorySlug((process.env.HOMEGLOW_THEMES_REPOSITORY || '').trim())
  ? process.env.HOMEGLOW_THEMES_REPOSITORY.trim()
  : DEFAULT_THEMES_REPOSITORY;

const sendThemeError = (reply, result) => reply.status(result.status || 400).send({
  error: result.error,
  ...(result.problems ? { problems: result.problems } : {}),
  // The page shows its own translated sentence for this one.
  ...(result.needsNewer ? { needsNewer: true, name: result.name } : {}),
});

fastify.get('/api/themes', async (request, reply) => {
  try {
    reply.header('Cache-Control', 'no-cache');
    return { themes: await themeStore.listThemes(UPLOADS_ROOT) };
  } catch (error) {
    console.error('Error listing themes:', error);
    return reply.status(500).send({ error: 'Failed to list themes' });
  }
});

// Upload: one multipart field per file, named by its path in the theme folder
// (theme.json, assets/x.svg, fonts/y.woff2).
fastify.post('/api/themes/upload', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    const files = [];
    for await (const part of request.parts({ limits: { fileSize: themeStore.MAX_FILE_BYTES + 1, files: themeStore.MAX_FILES + 1 } })) {
      if (part.type !== 'file') continue;
      const buffer = await part.toBuffer();
      if (part.file.truncated) {
        return reply.status(413).send({ error: `${part.fieldname} is larger than ${themeStore.MAX_FILE_BYTES / (1024 * 1024)} MB` });
      }
      files.push({ path: part.fieldname, buffer });
    }
    const installed = await themeStore.installTheme(UPLOADS_ROOT, files, { source: 'upload' });
    if (installed.error) return sendThemeError(reply, installed);
    return installed;
  } catch (error) {
    if (error.code === 'FST_REQ_FILE_TOO_LARGE' || error.code === 'FST_FILES_LIMIT') {
      return reply.status(413).send({ error: 'That theme is too large.' });
    }
    console.error('Error uploading theme:', error);
    return reply.status(500).send({ error: 'Failed to install theme' });
  }
});

fastify.get('/api/themes/store', async (request, reply) => {
  try {
    const { themes, unsupported } = await themeStore.listRepositoryThemes(axios, THEMES_REPOSITORY);
    return { repository: THEMES_REPOSITORY, themes, unsupported };
  } catch (error) {
    console.error(`Error listing themes from ${THEMES_REPOSITORY}:`, error.message);
    const status = error.response?.status === 404 ? 404 : 502;
    return reply.status(status).send({ error: `Could not read ${THEMES_REPOSITORY}` });
  }
});

fastify.post('/api/themes/store/install', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    const fetched = await themeStore.fetchRepositoryTheme(axios, THEMES_REPOSITORY, request.body?.id);
    if (fetched.error) return sendThemeError(reply, fetched);
    const installed = await themeStore.installTheme(UPLOADS_ROOT, fetched.files, { source: 'store', ref: fetched.ref });
    if (installed.error) return sendThemeError(reply, installed);
    return installed;
  } catch (error) {
    console.error('Error installing theme from the store:', error.message);
    return reply.status(502).send({ error: `Could not download the theme from ${THEMES_REPOSITORY}` });
  }
});

fastify.get('/api/themes/:id/:dir/:file', async (request, reply) => {
  const { id, dir, file } = request.params;
  const resolved = themeStore.resolveThemeFile(UPLOADS_ROOT, id, `${dir}/${file}`);
  if (!resolved) return reply.status(404).send({ error: 'Theme file not found' });
  try {
    const buffer = await fs.readFile(resolved.path);
    // URLs carry the install time (?v=), so a reinstall gets new ones.
    reply.header('Content-Type', resolved.type);
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Content-Security-Policy', resolved.csp);
    return reply.send(buffer);
  } catch (error) {
    if (error.code === 'ENOENT') return reply.status(404).send({ error: 'Theme file not found' });
    console.error('Error serving theme file:', error);
    return reply.status(500).send({ error: 'Failed to load theme file' });
  }
});

fastify.delete('/api/themes/:id', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    const removed = await themeStore.removeTheme(UPLOADS_ROOT, request.params.id);
    if (!removed) return reply.status(404).send({ error: 'Theme not found' });
    return { success: true };
  } catch (error) {
    console.error('Error removing theme:', error);
    return reply.status(500).send({ error: 'Failed to remove theme' });
  }
});

// HomeGlow Photos - delete an uploaded photo
fastify.delete('/api/photo-sources/:sourceId/uploaded/:photoId', async (request, reply) => {
  const { sourceId, photoId } = request.params;
  try {
    const row = db.prepare(
      'SELECT filename FROM homeglow_photos WHERE id = ? AND source_id = ?'
    ).get(photoId, sourceId);
    if (!row) return reply.status(404).send({ error: 'Photo not found' });
    const filePath = path.join(__dirname, 'uploads', 'homeglow-photos', String(sourceId), row.filename);
    try { await fs.unlink(filePath); } catch (_) { }
    db.prepare('DELETE FROM homeglow_photos WHERE id = ?').run(photoId);
    return { success: true };
  } catch (error) {
    console.error('Error deleting uploaded photo:', error);
    reply.status(500).send({ error: 'Failed to delete photo' });
  }
});

fastify.get('/api/photo-sources/:sourceId/picked/:mediaRowId', async (request, reply) => {
  const { sourceId, mediaRowId } = request.params;
  try {
    const row = db.prepare(
      'SELECT local_path, mime_type FROM google_picked_media WHERE id = ? AND source_id = ?'
    ).get(mediaRowId, sourceId);
    if (!row || !fsSync.existsSync(row.local_path)) {
      return reply.status(404).send({ error: 'Picked media not found' });
    }
    reply.header('Content-Type', row.mime_type || 'image/jpeg');
    reply.header('Cache-Control', 'private, max-age=86400');
    return reply.send(fsSync.readFileSync(row.local_path));
  } catch (error) {
    console.error('Error serving picked media:', error.message);
    return reply.status(500).send({ error: 'Failed to load picked media' });
  }
});

fastify.get('/api/photo-sources/:sourceId/picked', async (request, reply) => {
  const { sourceId } = request.params;
  try {
    const rows = db.prepare(
      'SELECT id, google_media_id, filename, mime_type, width, height, created_time, downloaded_at FROM google_picked_media WHERE source_id = ? ORDER BY downloaded_at DESC'
    ).all(sourceId);
    return rows.map((r) => ({
      ...r,
      thumbnail_url: `/api/photo-sources/${sourceId}/picked/${r.id}`,
    }));
  } catch (error) {
    console.error('Error listing picked media:', error);
    reply.status(500).send({ error: 'Failed to list picked media' });
  }
});

fastify.delete('/api/photo-sources/:sourceId/picked/:mediaRowId', async (request, reply) => {
  const { sourceId, mediaRowId } = request.params;
  try {
    const row = db.prepare(
      'SELECT local_path FROM google_picked_media WHERE id = ? AND source_id = ?'
    ).get(mediaRowId, sourceId);
    if (!row) return reply.status(404).send({ error: 'Picked media not found' });
    googlePhotosPicker.removeLocalFile(row.local_path);
    db.prepare('DELETE FROM google_picked_media WHERE id = ?').run(mediaRowId);
    return { success: true };
  } catch (error) {
    console.error('Error deleting picked media:', error);
    reply.status(500).send({ error: 'Failed to delete picked media' });
  }
});

// Loads a Google Photos photo source by id. On miss (absent or wrong type),
// sends a 404 and returns null so the caller can `if (!source) return;`.
const loadGooglePhotoSourceOr404 = (sourceId, reply) => {
  const source = db.prepare('SELECT * FROM photo_sources WHERE id = ?').get(sourceId);
  if (!source || source.type !== 'GooglePhotos') {
    reply.status(404).send({ error: 'Google Photos source not found' });
    return null;
  }
  return source;
};

// Returns the connected Google account, or sends a 400 and returns null.
const loadConnectedGoogleAccountOr400 = (reply) => {
  const account = googleConnection.getConnectedAccount(db);
  if (!account) {
    reply.status(400).send({ error: 'No Google account connected.' });
    return null;
  }
  return account;
};

fastify.post('/api/photo-sources/:sourceId/picker-session', async (request, reply) => {
  const { sourceId } = request.params;
  try {
    const source = loadGooglePhotoSourceOr404(sourceId, reply);
    if (!source) return;
    const account = loadConnectedGoogleAccountOr400(reply);
    if (!account) return;

    const session = await googlePhotosPicker.createSession(db, account.id);
    db.prepare(
      'UPDATE photo_sources SET picker_session_id = ?, picker_session_expire = ? WHERE id = ?'
    ).run(session.id || null, session.expireTime || null, sourceId);

    return {
      sessionId: session.id,
      pickerUri: session.pickerUri,
      expireTime: session.expireTime,
      mediaItemsSet: !!session.mediaItemsSet,
      pollingConfig: session.pollingConfig || null,
    };
  } catch (error) {
    console.error('Error creating picker session:', error);
    reply.status(error.status || 500).send({ error: error.message || 'Failed to create picker session' });
  }
});

fastify.get('/api/photo-sources/:sourceId/picker-session', async (request, reply) => {
  const { sourceId } = request.params;
  try {
    const source = loadGooglePhotoSourceOr404(sourceId, reply);
    if (!source) return;
    if (!source.picker_session_id) {
      return { sessionId: null, mediaItemsSet: false };
    }
    const account = loadConnectedGoogleAccountOr400(reply);
    if (!account) return;

    const session = await googlePhotosPicker.getSession(db, account.id, source.picker_session_id);
    return {
      sessionId: session.id,
      pickerUri: session.pickerUri,
      expireTime: session.expireTime,
      mediaItemsSet: !!session.mediaItemsSet,
      pollingConfig: session.pollingConfig || null,
    };
  } catch (error) {
    console.error('Error polling picker session:', error);
    if (error.status === 404 || error.status === 400) {
      db.prepare('UPDATE photo_sources SET picker_session_id = NULL, picker_session_expire = NULL WHERE id = ?').run(sourceId);
    }
    reply.status(error.status || 500).send({ error: error.message || 'Failed to poll picker session' });
  }
});

fastify.post('/api/photo-sources/:sourceId/picker-session/ingest', async (request, reply) => {
  const { sourceId } = request.params;
  try {
    const source = loadGooglePhotoSourceOr404(sourceId, reply);
    if (!source) return;
    if (!source.picker_session_id) {
      return reply.status(400).send({ error: 'No active picker session' });
    }
    const account = loadConnectedGoogleAccountOr400(reply);
    if (!account) return;

    const session = await googlePhotosPicker.getSession(db, account.id, source.picker_session_id);
    if (!session.mediaItemsSet) {
      return reply.status(400).send({ error: 'Picker session not yet completed by user' });
    }

    const items = await googlePhotosPicker.listPickedMediaItems(db, account.id, source.picker_session_id);
    const insert = db.prepare(`
      INSERT OR IGNORE INTO google_picked_media
        (source_id, google_media_id, filename, mime_type, local_path, width, height, created_time)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let added = 0;
    let skipped = 0;
    let failed = 0;
    for (const item of items) {
      const mediaFile = item.mediaFile || {};
      const mime = mediaFile.mimeType;
      if (!googlePhotosPicker.isImageMime(mime)) { skipped++; continue; }
      const existing = db.prepare('SELECT id FROM google_picked_media WHERE source_id = ? AND google_media_id = ?').get(sourceId, item.id);
      if (existing) { skipped++; continue; }
      try {
        const saved = await googlePhotosPicker.downloadMedia(db, account.id, sourceId, item);
        insert.run(
          sourceId,
          item.id,
          saved.filename,
          saved.mimeType,
          saved.localPath,
          saved.width,
          saved.height,
          item.createTime || null,
        );
        added++;
      } catch (err) {
        console.error('Failed to ingest picked item', item.id, err.message);
        failed++;
      }
    }

    try {
      await googlePhotosPicker.deleteSession(db, account.id, source.picker_session_id);
    } catch (e) {
      console.warn('Failed to delete picker session (non-fatal):', e.message);
    }
    db.prepare('UPDATE photo_sources SET picker_session_id = NULL, picker_session_expire = NULL WHERE id = ?').run(sourceId);

    return { added, skipped, failed, total: items.length };
  } catch (error) {
    console.error('Error ingesting picked media:', error);
    reply.status(error.status || 500).send({ error: error.message || 'Failed to ingest picker session' });
  }
});

fastify.delete('/api/photo-sources/:sourceId/picker-session', async (request, reply) => {
  const { sourceId } = request.params;
  try {
    const source = db.prepare('SELECT * FROM photo_sources WHERE id = ?').get(sourceId);
    if (!source) return reply.status(404).send({ error: 'Source not found' });
    if (source.picker_session_id) {
      const account = googleConnection.getConnectedAccount(db);
      if (account) {
        try { await googlePhotosPicker.deleteSession(db, account.id, source.picker_session_id); } catch (_) { }
      }
    }
    db.prepare('UPDATE photo_sources SET picker_session_id = NULL, picker_session_expire = NULL WHERE id = ?').run(sourceId);
    return { success: true };
  } catch (error) {
    console.error('Error clearing picker session:', error);
    reply.status(500).send({ error: 'Failed to clear picker session' });
  }
});

fastify.get('/api/photo-items', async (request, reply) => {
  try {
    const sources = db.prepare('SELECT * FROM photo_sources WHERE enabled = 1 ORDER BY sort_order, id').all();

    if (sources.length === 0) {
      return [];
    }

    const fetchPromises = sources.map(async (source) => {
      try {
        if (source.type === 'Immich') {
          const decryptedApiKey = decryptPassword(source.api_key);
          const baseUrl = source.url.replace(/\/+$/, '');
          const apiBase = baseUrl.includes('/api') ? baseUrl : `${baseUrl}/api`;
          const immichHeaders = {
            'x-api-key': decryptedApiKey,
            'Content-Type': 'application/json',
            'Accept': 'application/json'
          };

          let assets = [];

          if (source.album_id) {
            // 100 at random from the whole album (services/immichPhotos.js).
            assets = await immichPhotos.fetchAlbumAssets({
              post: axios.post, apiBase, headers: immichHeaders, albumId: source.album_id,
            });
            shuffleInPlace(assets);
            assets = assets.slice(0, 100);
          } else {
            const response = await immichPhotos.postWithDetails(axios.post, `${apiBase}/search/random`,
              { size: 100 },
              {
                headers: immichHeaders,
                timeout: 15000
              }
            );
            assets = response.data || [];
          }

          return assets.map(asset => ({
            id: asset.id,
            url: `/api/photo-proxy/${source.id}/${asset.id}?size=preview`,
            thumbnail: `/api/photo-proxy/${source.id}/${asset.id}?size=thumbnail`,
            type: asset.type,
            source_id: source.id,
            source_name: source.name,
            source_type: 'Immich',
            // When it was taken, who is in it, where (utils/photoDetails.js).
            ...immichPhotoDetails(asset),
          }));
        } else if (source.type === 'GooglePhotos') {
          const rows = db.prepare(
            'SELECT id, google_media_id, created_time FROM google_picked_media WHERE source_id = ?'
          ).all(source.id);
          const photos = rows.map((r) => ({
            // Google shares only the date: no people, no place.
            ...(takenOnFromInstant(r.created_time) ? { takenOn: takenOnFromInstant(r.created_time) } : {}),
            id: r.google_media_id,
            url: `/api/photo-sources/${source.id}/picked/${r.id}`,
            thumbnail: `/api/photo-sources/${source.id}/picked/${r.id}`,
            type: 'IMAGE',
            source_id: source.id,
            source_name: source.name,
            source_type: 'GooglePhotos',
          }));
          shuffleInPlace(photos);
          return photos;
        } else if (source.type === 'HomeGlowPhotos') {
          const rows = db.prepare(
            'SELECT id, filename, taken_on, latitude, longitude FROM homeglow_photos WHERE source_id = ? ORDER BY uploaded_at DESC'
          ).all(source.id);
          const photos = rows.map((r) => {
            // What the camera recorded: no people (services/photoExif.js).
            const place = r.latitude != null ? placeName(r.latitude, r.longitude) : null;
            return {
              ...(r.taken_on ? { takenOn: r.taken_on } : {}),
              ...(place ? { place } : {}),
              id: `homeglow-${r.id}`,
              url: `/api/photo-sources/${source.id}/uploaded/${r.id}/file`,
              thumbnail: `/api/photo-sources/${source.id}/uploaded/${r.id}/file`,
              type: 'IMAGE',
              source_id: source.id,
              source_name: source.name,
              source_type: 'HomeGlowPhotos',
            };
          });
          shuffleInPlace(photos);
          return photos;
        }
      } catch (error) {
        console.error(`Error fetching photos from source ${source.name}:`, error.message);
        if (error.response) {
          console.error(`Response status: ${error.response.status}`);
          console.error(`Response data:`, error.response.data);
        }
        return [];
      }
    });

    const results = await Promise.all(fetchPromises);
    const allPhotos = results.flat();

    shuffleInPlace(allPhotos);

    return allPhotos;
  } catch (error) {
    console.error('Error fetching photos:', error);
    reply.status(500).send({ error: 'Failed to fetch photos.' });
  }
});

// Admin PIN routes
fastify.get('/api/admin-pin/exists', async (request, reply) => {
  try {
    // Demo mode: report no PIN so the Admin Panel opens without prompting;
    // the set/verify/delete routes below are blocked so a visitor can't
    // lock others out by creating one.
    if (DEMO_MODE) {
      return { exists: false, demo: true };
    }
    const pin = db.prepare('SELECT id FROM admin_pin WHERE id = 1').get();
    return { exists: !!pin };
  } catch (error) {
    console.error('Error checking PIN existence:', error);
    reply.status(500).send({ error: 'Failed to check PIN existence' });
  }
});

fastify.post('/api/admin-pin/set', async (request, reply) => {
  if (demoBlocked(reply)) return;
  const { pin } = request.body;

  if (!pin || typeof pin !== 'string') {
    return reply.status(400).send({ error: 'PIN is required and must be a string' });
  }

  if (pin.length < 4 || pin.length > 8) {
    return reply.status(400).send({ error: 'PIN must be between 4 and 8 characters' });
  }

  if (!/^\d+$/.test(pin)) {
    return reply.status(400).send({ error: 'PIN must contain only numbers' });
  }

  try {
    // Changing the PIN takes the current one; setting the first doesn't. A
    // forgotten PIN is reset on the server itself (reset-admin-pin.js).
    const current = await adminPin.checkAdminPin(db, request.body.currentPin);
    if (!current.ok) return adminPin.refusePin(reply, current, 'Enter the current PIN to change it.');
    await adminPin.setAdminPin(db, pin);
    // A lockout left from before a server-side reset would refuse the new PIN.
    adminPin.resetPinAttempts();
    return { success: true, message: 'PIN set successfully' };
  } catch (error) {
    console.error('Error setting PIN:', error);
    reply.status(500).send({ error: 'Failed to set PIN' });
  }
});

fastify.delete('/api/admin-pin', async (request, reply) => {
  if (demoBlocked(reply)) return;
  try {
    // Takes the current PIN, like changing it does.
    const current = await adminPin.checkAdminPin(db, request.body?.pin);
    if (!current.ok) return adminPin.refusePin(reply, current, 'Enter the current PIN to remove it.');
    adminPin.clearAdminPin(db);
    return { success: true, message: 'PIN cleared successfully' };
  } catch (error) {
    console.error('Error clearing PIN:', error);
    reply.status(500).send({ error: 'Failed to clear PIN' });
  }
});

fastify.post('/api/admin-pin/verify', async (request, reply) => {
  if (demoBlocked(reply)) return;
  const { pin } = request.body;

  if (!pin || typeof pin !== 'string') {
    return reply.status(400).send({ error: 'PIN is required' });
  }

  try {
    const result = await adminPin.checkAdminPin(db, pin);
    if (result.noPin) {
      return reply.status(404).send({ error: 'No PIN configured' });
    }
    // Wrong guesses count toward one limit (utils/adminPin.js).
    if (result.reason === 'locked') return adminPin.refusePin(reply, result);
    return { valid: result.ok };
  } catch (error) {
    console.error('Error verifying PIN:', error);
    reply.status(500).send({ error: 'Failed to verify PIN' });
  }
});

fastify.get('/api/system/backgroundTasks', async (request, reply) => {
  try {
    const result = await dailyBackgroundProcessing();
    return {
      success: true,
      ...result
    };
  } catch (error) {
    console.error('Error running daily background processing:', error);
    reply.status(500).send({ error: 'Failed to run daily background processing' });
  }
});
// Start server
const start = async () => {
  try {
    // Apply a staged Google Drive restore, if one is pending, before the
    // database is opened: the file swap is only safe while no connection
    // holds the database. See services/driveRestore.js.
    if (!DEMO_MODE && dbPath !== ':memory:') {
      try {
        const { applyPendingRestore } = require('./services/driveRestore');
        applyPendingRestore(dbPath, UPLOADS_ROOT);
      } catch (restoreErr) {
        console.error('[DriveRestore] Could not apply staged restore:', restoreErr.message);
        throw restoreErr;
      }
    }
    db = await ConnectOrCreateDb();
    isFreshInstall = !doesTableExist('settings');
    if (isFreshInstall) {
      console.log('settings table not found; running initial bootstrap migrations');
      await runLegacyMigrations();
    }
    const currentSchemaId = getCurrentSchemaVersion();
    await applySchemaMigrations(currentSchemaId);

    // Before anything that reads the date: a zone saved from the Admin Panel
    // overrides TZ from the environment.
    applyAppTimezone(readSavedTimezone());

    if (DEMO_MODE) {
      const { resetDemoData } = require('./utils/demoSeed');
      console.log(`DEMO MODE enabled: in-memory database, PIN disabled, sample data resets every ${DEMO_RESET_HOURS}h`);
      resetDemoData(db);
      setInterval(() => {
        try {
          resetDemoData(db);
          householdChanges.bump(HOUSEHOLD_DOMAINS);
          // Reseeding assigns new source ids, so the running sync jobs point
          // at rows that no longer exist. Restart them (this also kicks off an
          // immediate syncAllSources to refill the wiped event cache).
          if (calendarSyncService && process.env.HOMEGLOW_DISABLE_CALENDAR_SYNC !== '1') {
            calendarSyncService.stopAllSyncJobs();
            calendarSyncService.startAllSyncJobs();
          }
        } catch (err) {
          console.error('Demo reset failed:', err);
        }
      }, DEMO_RESET_HOURS * 60 * 60 * 1000).unref();
    }

    if (process.env.HOMEGLOW_DISABLE_BACKGROUND_JOBS !== '1') {
      startNightlyCronJob(); // Start the nightly chore pruning job
      routines.start(); // Calendar routines follow the calendar
    } else {
      console.log('Nightly background processing disabled by HOMEGLOW_DISABLE_BACKGROUND_JOBS=1');
    }

    // Create uploads directories
    const uploadsDir = path.join(__dirname, 'uploads');
    const usersDir = path.join(uploadsDir, 'users');
    await fs.mkdir(usersDir, { recursive: true });
    console.log('Uploads directories created');

    // Seed bundled default chore notification sounds into the persisted uploads volume
    await seedDefaultSounds();

    // Seed bundled default profile avatars (issue #132)
    await seedDefaultAvatars();

    // Initialize calendar sync service. Demo mode runs sync too, but ONLY for
    // the curated feeds in demoSeed.js: every route that could add or edit a
    // source URL is demo-blocked, so visitor-entered addresses are never
    // fetched (SSRF guard). The seeded "Family Calendar" placeholder
    // (.invalid host) is skipped by the service itself.
    if (DEMO_MODE) {
      calendarSyncService = new CalendarSyncService(db, decryptPassword, fastify.log, {
        onEventsChanged: () => householdChanges.bump('calendar'),
      });
      if (process.env.HOMEGLOW_DISABLE_CALENDAR_SYNC !== '1') {
        calendarSyncService.initialize();
        console.log('Calendar sync enabled in demo mode (seeded demo feeds only; source management is demo-blocked)');
      } else {
        console.log('Calendar sync jobs disabled in demo mode by HOMEGLOW_DISABLE_CALENDAR_SYNC=1 (cached events only)');
      }
    } else if (process.env.HOMEGLOW_DISABLE_CALENDAR_SYNC !== '1') {
      calendarSyncService = new CalendarSyncService(db, decryptPassword, fastify.log, {
        onEventsChanged: () => householdChanges.bump('calendar'),
      });
      calendarSyncService.initialize();
      console.log('Calendar sync service started');
    } else {
      console.log('Calendar sync service disabled by HOMEGLOW_DISABLE_CALENDAR_SYNC=1');
    }

    if (!isEncryptionConfigured()) {
      console.warn('================================================================');
      console.warn(' WARNING: Encryption key is unavailable or invalid.');
      console.warn(' Third-party connections (Google, etc.) will be disabled.');
      console.warn(' Provide a 32-byte key via ENCRYPTION_KEY or delete');
      console.warn(' server/data/.encryption-key to regenerate on restart.');
      console.warn('================================================================');
    }

    // Google Drive backup & restore endpoints (Admin → Google Account).
    fastify.register(require("./routes/driveBackup"), { db, uploadsDir: UPLOADS_ROOT, demoMode: DEMO_MODE });
    // Backup to a file and restore from one, without Google (issue #305).
    registerLocalBackupRoutes(fastify, { db: haDb, dbPath, uploadsDir: UPLOADS_ROOT, demoMode: DEMO_MODE });

    // Seed a counter for every plugin that already has stored data (issue
    // #347): after a restart, household counters all differ from what
    // displays last saw, but a plugin counter would simply be gone — and
    // the client prunes vanished keys silently, so a display that missed a
    // write just before the restart would keep showing stale data until
    // that plugin's next write. Seeding makes those frames read as moved,
    // matching the "reloads everything once" promise. Best effort: a
    // missing table must never fail boot.
    try {
      if (doesTableExist('plugin_storage')) {
        const rows = db.prepare('SELECT DISTINCT plugin_id FROM plugin_storage').all();
        householdChanges.seedPlugins(rows.map((row) => row.plugin_id));
      }
    } catch (error) {
      console.warn('Plugin storage seeding failed, continuing without it:', error.message);
    }

    await fastify.listen({ port: process.env.PORT || 5000, host: '0.0.0.0' });
    console.log(`Server running on port ${process.env.PORT || 5000}`);
    // Dates and places for photos uploaded before the server read them, once.
    photoExif.readPendingPhotoDetails(db, path.join(UPLOADS_ROOT, 'homeglow-photos'))
      .then((read) => { if (read) console.log(`Photo details: read ${read} uploaded photo(s)`); })
      .catch((error) => console.warn('Photo details: could not read uploaded photos:', error.message));
    // Panels on the dashboard: open the live link to Home Assistant.
    try {
      haPanels.refreshWatched();
    } catch (error) {
      console.warn('Home Assistant panels: could not start the live link:', error.message);
    }
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
};
start();
