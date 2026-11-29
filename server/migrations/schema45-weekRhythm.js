const context = globalThis.__HOMEGLOW_SCHEMA_MIGRATION_CONTEXT;

if (!context || !context.db) {
    throw new Error('Schema migration context is missing for migration');
}

const { db, schemaIdKey, targetSchemaId } = context;

try {
    console.log(`=== Starting week rhythm schema migration to version ${targetSchemaId} ===`);

    db.exec('BEGIN');
    try {
        // Every N weeks on set weekdays (issue #401): how many weeks apart
        // (2, 3 or 4; NULL is every week, as every schedule was before) and
        // the Sunday of a week that counts (utils/weekRhythm.js).
        const columns = db.prepare('PRAGMA table_info(chore_schedules)').all().map((c) => c.name);
        if (!columns.includes('week_interval')) {
            db.exec('ALTER TABLE chore_schedules ADD COLUMN week_interval INTEGER');
        }
        if (!columns.includes('week_anchor')) {
            db.exec('ALTER TABLE chore_schedules ADD COLUMN week_anchor TEXT');
        }

        db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
            schemaIdKey,
            String(targetSchemaId)
        );

        db.exec('COMMIT');
        console.log(`=== Week rhythm schema migration completed (version ${targetSchemaId}) ===`);
    } catch (migrationError) {
        db.exec('ROLLBACK');
        throw migrationError;
    }
} catch (error) {
    console.error('=== Week rhythm schema migration failed ===');
    console.error('Error:', error);
    throw error;
}
