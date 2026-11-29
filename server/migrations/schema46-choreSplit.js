const context = globalThis.__HOMEGLOW_SCHEMA_MIGRATION_CONTEXT;

if (!context || !context.db) {
    throw new Error('Schema migration context is missing for migration');
}

const { db, schemaIdKey, targetSchemaId } = context;

try {
    console.log(`=== Starting chore split schema migration to version ${targetSchemaId} ===`);

    db.exec('BEGIN');
    try {
        // Splitting a bonus chore keeps the one pool schedule: the split
        // rides on it as two parallel JSON lists (issue #407), modelled on
        // prize_offers.split_user_ids — `split_user_ids` who shares it and
        // `split_shares` how many Stars each gets, in the same order.
        // NULL is not split. The nightly return clears both along with
        // the claim marker, so tomorrow it is one chore in the pool again.
        const columns = db.prepare('PRAGMA table_info(chore_schedules)').all().map((c) => c.name);
        if (!columns.includes('split_user_ids')) {
            db.exec('ALTER TABLE chore_schedules ADD COLUMN split_user_ids TEXT');
        }
        if (!columns.includes('split_shares')) {
            db.exec('ALTER TABLE chore_schedules ADD COLUMN split_shares TEXT');
        }

        db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
            schemaIdKey,
            String(targetSchemaId)
        );

        db.exec('COMMIT');
        console.log(`=== Chore split schema migration completed (version ${targetSchemaId}) ===`);
    } catch (migrationError) {
        db.exec('ROLLBACK');
        throw migrationError;
    }
} catch (error) {
    console.error('=== Chore split schema migration failed ===');
    console.error('Error:', error);
    throw error;
}
