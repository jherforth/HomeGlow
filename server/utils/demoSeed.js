// Demo-mode sample data. Populates the (in-memory) database with a believable
// household — users, chores, schedules, clam history, prizes, and a week of
// calendar events — so a public demo visitor lands on a living dashboard
// instead of an empty first-run screen.
//
// resetDemoData() wipes the domain tables (never the settings/migration
// bookkeeping) and re-seeds; the server calls it at boot and on a recurring
// timer so one visitor's changes don't linger for the next.

const fs = require('fs');
const path = require('path');

const DAY_MS = 24 * 60 * 60 * 1000;

function formatDateOnly(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function atHour(date, hours, minutes = 0) {
  const d = new Date(date);
  d.setHours(hours, minutes, 0, 0);
  return d;
}

// Tables holding visitor-modifiable domain data. Order matters for foreign
// keys (children first). settings is intentionally excluded: it stores the
// schema version + migration bookkeeping.
const DOMAIN_TABLES = [
  'chore_history',
  'chore_schedules',
  'chores',
  'prize_offers',
  'prizes',
  'calendar_events_cache',
  'calendar_sync_status',
  'calendar_sources',
  'google_picked_media',
  'homeglow_photos',
  'photo_sources',
  'google_oauth_states',
  'google_accounts',
  'tabs',
  'devices',
  'admin_pin',
];

function wipeDomainTables(db) {
  for (const table of DOMAIN_TABLES) {
    try {
      if (table === 'users') continue; // handled separately (bonus user id 0 stays)
      db.prepare(`DELETE FROM ${table}`).run();
    } catch (err) {
      // Table may not exist on older schemas; demo DB is always current, but stay tolerant.
      console.warn(`Demo reset: skipping table ${table}: ${err.message}`);
    }
  }
  // Keep the system "bonus" user (id 0) created by migrations.
  db.prepare('DELETE FROM users WHERE id != 0').run();
}

function seedUsersAndChores(db) {
  // Demo users wear default avatars (issue #132) so the bank is showcased.
  const insertUser = db.prepare('INSERT INTO users (username, email, profile_picture) VALUES (?, ?, ?)');
  const emmaId = insertUser.run('Emma', 'emma@demo.homeglow', 'defaults/girl-2.svg').lastInsertRowid;
  const liamId = insertUser.run('Liam', 'liam@demo.homeglow', 'defaults/boy-4.svg').lastInsertRowid;
  const noahId = insertUser.run('Noah', 'noah@demo.homeglow', 'defaults/dino.svg').lastInsertRowid;

  // A believable household mixes two kinds of chores, and the demo shows both:
  //  - Reward chores worth "clams" (clam_value > 0) that build toward prizes.
  //  - Everyday routines with NO clam value (clam_value 0) — brush teeth, make
  //    your bed — tracked as responsibilities without paying out. This is the
  //    key thing the sample set demonstrates: clams are optional per chore.
  const insertChore = db.prepare('INSERT INTO chores (title, description, clam_value) VALUES (?, ?, ?)');
  // Reward chores (earn clams)
  const dishes = insertChore.run('Dishes', 'Load and run the dishwasher after dinner', 5).lastInsertRowid;
  const vacuum = insertChore.run('Vacuum living room', 'Including under the couch cushions', 10).lastInsertRowid;
  const trash = insertChore.run('Take out trash', 'Bins to the curb on pickup nights', 3).lastInsertRowid;
  const laundry = insertChore.run('Fold laundry', 'Fold and put away your basket', 5).lastInsertRowid;
  const dog = insertChore.run('Walk the dog', 'Around the block, morning and evening', 4).lastInsertRowid;
  const plants = insertChore.run('Water the plants', 'Kitchen and porch pots', 2).lastInsertRowid;
  const car = insertChore.run('Wash the car', 'Weekend bonus — first one to grab it!', 15).lastInsertRowid;
  // Routine chores (no clam value — responsibilities, not rewards)
  const bed = insertChore.run('Make your bed', 'Every morning before school', 0).lastInsertRowid;
  const teeth = insertChore.run('Brush teeth', 'Morning and night', 0).lastInsertRowid;
  const tidyRoom = insertChore.run('Tidy your room', 'Clothes in the hamper, toys away', 0).lastInsertRowid;
  const homework = insertChore.run('Homework', 'Finish before screen time', 0).lastInsertRowid;

  const insertSchedule = db.prepare(
    'INSERT INTO chore_schedules (chore_id, user_id, crontab, visible, duration) VALUES (?, ?, ?, 1, ?)'
  );
  const EVERY_DAY = '0 0 * * *';
  const WEEKDAYS = '0 0 * * 1-5';
  const WEEKENDS = '0 0 * * 0,6';
  // Emma
  insertSchedule.run(dishes, emmaId, EVERY_DAY, 'day-of');
  insertSchedule.run(laundry, emmaId, '0 0 * * 1,4', 'until-completed');
  insertSchedule.run(bed, emmaId, EVERY_DAY, 'day-of');
  insertSchedule.run(teeth, emmaId, EVERY_DAY, 'day-of');
  // Liam
  insertSchedule.run(vacuum, liamId, WEEKDAYS, 'day-of');
  insertSchedule.run(trash, liamId, EVERY_DAY, 'day-of');
  insertSchedule.run(dog, liamId, EVERY_DAY, 'day-of');
  insertSchedule.run(homework, liamId, WEEKDAYS, 'until-completed');
  // Noah (younger — mostly routines, one small reward)
  insertSchedule.run(bed, noahId, EVERY_DAY, 'day-of');
  insertSchedule.run(teeth, noahId, EVERY_DAY, 'day-of');
  insertSchedule.run(tidyRoom, noahId, EVERY_DAY, 'day-of');
  insertSchedule.run(plants, noahId, '0 0 * * 2,5', 'day-of');
  // Unassigned bonus chores anyone can grab
  insertSchedule.run(vacuum, null, WEEKENDS, 'day-of');
  insertSchedule.run(car, null, WEEKENDS, 'day-of');

  // A few days of completions so clam totals look lived-in. Only the reward
  // chores post clams; routines are completed too but pay out nothing.
  const insertHistory = db.prepare(
    "INSERT INTO chore_history (user_id, chore_schedule_id, date, clam_value, title, kind) VALUES (?, NULL, ?, ?, ?, ?)"
  );
  const today = new Date();
  for (let daysAgo = 1; daysAgo <= 4; daysAgo++) {
    const date = formatDateOnly(new Date(today.getTime() - daysAgo * DAY_MS));
    insertHistory.run(emmaId, date, 5, 'Dishes', 'completion');
    insertHistory.run(emmaId, date, 0, 'Make your bed', 'completion');
    if (daysAgo % 2 === 0) insertHistory.run(liamId, date, 10, 'Vacuum living room', 'completion');
    insertHistory.run(liamId, date, 4, 'Walk the dog', 'completion');
    insertHistory.run(noahId, date, 0, 'Brush teeth', 'completion');
  }

  // Metrics showcase rows (issue #72): a streak for Emma (consecutive
  // daily-bonus days), a prize redemption (negative 'spent' row), and a couple
  // of missed chores for Liam — so the Chore Metrics plugin demos every tile
  // out of the box. Emma's total is rigged to 9 (20 earned - 17 spent + 6
  // bonus): one checked-off chore away from the 10-star movie prize below,
  // so a visitor's first tap pays off immediately.
  for (let daysAgo = 1; daysAgo <= 3; daysAgo++) {
    const date = formatDateOnly(new Date(today.getTime() - daysAgo * DAY_MS));
    insertHistory.run(emmaId, date, 2, 'Regular chores', 'daily_bonus');
  }
  insertHistory.run(emmaId, formatDateOnly(new Date(today.getTime() - 2 * DAY_MS)), -17, 'Spent', 'spent');
  insertHistory.run(liamId, formatDateOnly(new Date(today.getTime() - 1 * DAY_MS)), 0, 'Take out trash', 'missed');
  insertHistory.run(liamId, formatDateOnly(new Date(today.getTime() - 3 * DAY_MS)), 0, 'Vacuum living room', 'missed');

  const insertPrize = db.prepare('INSERT INTO prizes (name, clam_cost) VALUES (?, ?)');
  insertPrize.run("Pick Friday's movie", 10);
  insertPrize.run('Movie night pick', 50);
  const iceCream = insertPrize.run('Ice cream trip', 30).lastInsertRowid;
  const screenTime = insertPrize.run('30 min extra screen time', 15).lastInsertRowid;

  // Prize store showcase: one offer on the shelf, one pending parent approval.
  const insertOffer = db.prepare(
    "INSERT INTO prize_offers (prize_id, status, requested_by, requested_at) VALUES (?, ?, ?, ?)"
  );
  insertOffer.run(iceCream, 'available', null, null);
  insertOffer.run(screenTime, 'requested', liamId, new Date().toISOString());
}

// The one live feed kept: US holidays are stable, recognizable, and never
// look like clutter. The municipal/sports feeds this used to sync truncated
// awkwardly ("Town..."), went empty off-season, and meant nothing to a
// visitor deciding whether HomeGlow fits their family — the rolling seeded
// family calendar below carries the showcase instead.
const DEMO_CALENDAR_FEEDS = [
  { name: 'US Federal Holidays', url: 'https://www.opm.gov/policy-data-oversight/pay-leave/federal-holidays/holidays.ics', color: '#2a9d8f' },
];

// One source per person, color-coded the way a real household sets it up, so
// week view reads as a family at a glance. The .invalid URLs are placeholders
// that are never fetched (the sync service skips reserved-TLD hosts); the
// events are baked cache entries, anchored to today so the demo never goes
// stale and needs no maintenance.
const DEMO_FAMILY_SOURCES = [
  { key: 'emma', name: 'Emma', color: '#8338ec' },
  { key: 'liam', name: 'Liam', color: '#4361ee' },
  { key: 'noah', name: 'Noah', color: '#06a77d' },
  { key: 'family', name: 'Family', color: '#f4845f' },
];

// [sourceKey, title, weekday (0=Sun), startHour, startMin, endHour, endMin, location]
const DEMO_WEEKLY_EVENTS = [
  ['emma', 'Soccer practice', 2, 17, 0, 18, 30, 'City fields'],
  ['emma', 'Soccer practice', 4, 17, 0, 18, 30, 'City fields'],
  ['emma', 'Piano lesson', 3, 16, 0, 16, 45, 'Ms. Rivera'],
  ['liam', 'Swim team', 1, 16, 30, 17, 30, 'Community pool'],
  ['liam', 'Swim team', 5, 16, 30, 17, 30, 'Community pool'],
  ['liam', 'Coding club', 3, 15, 30, 16, 30, 'School library'],
  ['noah', 'Preschool', 1, 9, 0, 12, 0, ''],
  ['noah', 'Preschool', 3, 9, 0, 12, 0, ''],
  ['noah', 'Preschool', 5, 9, 0, 12, 0, ''],
  ['noah', 'Playdate at the park', 6, 10, 0, 11, 30, 'Riverside Park'],
  ['family', 'Pizza & movie night', 5, 18, 0, 20, 0, 'Home'],
  ['family', 'Farmers market', 6, 9, 0, 10, 30, 'Downtown'],
  ['family', 'Family dinner', 0, 17, 30, 19, 0, 'Home'],
];

// [sourceKey, title, dayOffset, startHour, startMin, endHour, endMin, location]
const DEMO_SPECIAL_EVENTS = [
  ['liam', 'Dentist', 2, 9, 30, 10, 15, 'Main St Dental'],
  ['emma', "Maya's birthday party", 5, 14, 0, 16, 0, 'Maya\'s house'],
  ['family', 'Library books due', 6, 0, 0, 0, 0, ''],
  ['noah', 'Pediatrician checkup', 9, 10, 0, 10, 45, ''],
  ['emma', 'Science fair', 12, 18, 0, 20, 0, 'School gym'],
];

function seedCalendar(db) {
  const insertSource = db.prepare(
    'INSERT INTO calendar_sources (name, type, url, color, enabled, sort_order) VALUES (?, ?, ?, ?, 1, ?)'
  );
  const sourceIds = {};
  DEMO_FAMILY_SOURCES.forEach((source, index) => {
    sourceIds[source.key] = insertSource.run(
      source.name, 'ICS', `https://demo.invalid/${source.key}.ics`, source.color, index
    ).lastInsertRowid;
  });
  DEMO_CALENDAR_FEEDS.forEach((feed, index) => {
    insertSource.run(feed.name, 'ICS', feed.url, feed.color, DEMO_FAMILY_SOURCES.length + index);
  });

  const insertEvent = db.prepare(
    'INSERT INTO calendar_events_cache (source_id, event_uid, title, start_time, end_time, description, location, all_day) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );

  const now = new Date();
  const day = (offset) => new Date(now.getTime() + offset * DAY_MS);

  // Rolling window: a few days back (so week view isn't empty on Monday)
  // through the next two-plus weeks.
  for (let offset = -3; offset <= 18; offset++) {
    const date = day(offset);
    for (const [key, title, weekday, sh, sm, eh, em, location] of DEMO_WEEKLY_EVENTS) {
      if (date.getDay() !== weekday) continue;
      insertEvent.run(
        sourceIds[key], `demo-${key}-${title}-${offset}`, title,
        atHour(date, sh, sm).toISOString(), atHour(date, eh, em).toISOString(),
        '', location, 0
      );
    }
  }
  for (const [key, title, offset, sh, sm, eh, em, location] of DEMO_SPECIAL_EVENTS) {
    const date = day(offset);
    const allDay = sh === 0 && eh === 0 ? 1 : 0;
    insertEvent.run(
      sourceIds[key], `demo-special-${title}`, title,
      atHour(date, sh, sm).toISOString(),
      atHour(allDay ? day(offset + 1) : date, eh, em).toISOString(),
      '', location, allDay
    );
  }
  // All-day rows hold the household's midnights, start and inclusive end,
  // as a sync writes them.
  insertEvent.run(
    sourceIds.family, 'demo-grandma', 'Visit Grandma',
    atHour(day(7), 0).toISOString(), atHour(day(8), 0).toISOString(),
    'Overnight trip', '', 1
  );
}

// Sample photos so the Photos widget — a paid feature on the displays
// visitors are switching from — is alive in the demo instead of disabled.
// Images are bundled with the server (AI-generated, no real family) and
// copied into the uploads tree the photo routes serve from; the wipe above
// deletes the rows each reset, and the copy is idempotent.
const DEMO_PHOTOS = ['dog.jpg', 'pancakes.jpg', 'hike.jpg', 'beach.jpg'];

function seedPhotos(db) {
  const sourceId = db.prepare(
    "INSERT INTO photo_sources (name, type, enabled, sort_order) VALUES ('Family Photos', 'HomeGlowPhotos', 1, 0)"
  ).run().lastInsertRowid;

  const assetDir = path.join(__dirname, '..', 'assets', 'demo-photos');
  const uploadDir = path.join(__dirname, '..', 'uploads', 'homeglow-photos', String(sourceId));
  try {
    fs.mkdirSync(uploadDir, { recursive: true });
    const insertPhoto = db.prepare(
      'INSERT INTO homeglow_photos (source_id, filename, original_name, mime_type, size) VALUES (?, ?, ?, ?, ?)'
    );
    for (const filename of DEMO_PHOTOS) {
      const from = path.join(assetDir, filename);
      if (!fs.existsSync(from)) continue;
      fs.copyFileSync(from, path.join(uploadDir, filename));
      insertPhoto.run(sourceId, filename, filename, 'image/jpeg', fs.statSync(from).size);
    }
  } catch (err) {
    // A demo without photos still works; never let asset copying break boot.
    console.warn(`Demo photo seed skipped: ${err.message}`);
  }
}

function resetDemoData(db) {
  const wipeAndSeed = db.transaction(() => {
    wipeDomainTables(db);
    seedUsersAndChores(db);
    seedCalendar(db);
    seedPhotos(db);
  });
  wipeAndSeed();
  console.log('Demo data seeded');
}

module.exports = { resetDemoData };
