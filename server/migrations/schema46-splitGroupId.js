const context = globalThis.__HOMEGLOW_SCHEMA_MIGRATION_CONTEXT;

if (!context || !context.db) {
    throw new Error('Schema migration context is missing for migration');
}

const { db, schemaIdKey, targetSchemaId } = context;

try {
    console.log(`=== Starting split group marker schema migration to version ${targetSchemaId} ===`);

    db.exec('BEGIN');
    try {
        // Splitting a bonus chore from the pool hands each selected person
        // their own copy, worth their share of the Stars. The copies share
        // one marker (split_group_id, a uuid minted by the split route) so
        // the whole split can be found again later: transferring any one
        // part back to the bonus pool returns every still-open part with
        // it, which is how a split is undone. Parts already completed stay
        // put — their Stars are already earned. NULL for every schedule
        // that did not come out of a split.
        const columns = db.prepare('PRAGMA table_info(chore_schedules)').all().map((c) => c.name);
        if (!columns.includes('split_group_id')) {
            db.exec('ALTER TABLE chore_schedules ADD COLUMN split_group_id TEXT');
        }

        db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
            schemaIdKey,
            String(targetSchemaId)
        );

        db.exec('COMMIT');
        console.log(`=== Split group marker schema migration completed (version ${targetSchemaId}) ===`);
    } catch (migrationError) {
        db.exec('ROLLBACK');
        throw migrationError;
    }
} catch (error) {
    console.error('=== Split group marker schema migration failed ===');
    console.error('Error:', error);
    throw error;
}
