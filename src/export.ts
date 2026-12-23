// Command line export of everything into a Backup the "cookbook" application imports: node export.js [output.zip]
import 'dotenv/config';

import { exportBackup } from './backup/exportBackup';
import sequelize from './util/database';

/** The largest Backup the import takes unless its BACKUP_MAX_MB says otherwise. */
const DEFAULT_IMPORT_MAX_MB = 500;

const list = (title: string, lines: string[]) => {
    if (lines.length > 0) {
        console.info(`\n${title} (${lines.length}):\n${lines.map((line) => `  - ${line}`).join('\n')}`);
    }
};

(async () => {
    const output = process.argv[2] ?? `cookbook-backup-${new Date().toISOString().slice(0, 10)}.zip`;
    try {
        sequelize.options.logging = false;
        const result = await exportBackup(process.env.UPLOAD_DIR ?? '/app/uploads', output);

        list('Left out', result.warnings);
        list('Changed quantities', result.changes);
        list('Problems to fix in the application', result.problems);
        if (result.bytes === null) {
            console.info('\nNo file was written. Fix the problems and run the export again.');
            process.exitCode = 1;
            return;
        }
        list('Authors and editors, create them in cookbook with these emails before the import', result.emails);
        console.info(`\nWrote ${result.recipes} recipes and ${result.pictures} pictures to ${output}`);
        const megabytes = Math.ceil(Math.max(result.bytes, result.unpackedBytes) / 1024 / 1024);
        if (megabytes > DEFAULT_IMPORT_MAX_MB) {
            console.info(`The backup needs BACKUP_MAX_MB of at least ${megabytes} in cookbook, and the same limit in its proxy.`);
        }
    } catch (err) {
        console.error('The export failed', err);
        process.exitCode = 1;
    } finally {
        await sequelize.close();
    }
})();
