import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { expect } from 'chai';
import dotenv from 'dotenv';
import yauzl from 'yauzl';

dotenv.config({ path: path.join('src', 'tests', '.env') });

import sequelize from '../../util/database';

const run = promisify(execFile);

/** Entries of a ZIP by name. */
const unzip = async (file: string) => {
    const entries = new Map<string, Buffer>();
    const zip = await yauzl.openPromise(file);
    for await (const entry of zip.eachEntry()) {
        const chunks: Buffer[] = [];
        for await (const chunk of await zip.openReadStreamPromise(entry)) {
            chunks.push(chunk);
        }
        entries.set(entry.fileName, Buffer.concat(chunks));
    }
    return entries;
};

const DATA = `
INSERT INTO "Users" (username, password, email, confirmed, notifications, "createdAt", "updatedAt") VALUES ('jana', 'x', 'jana@example.com', true, false, now(), now());
INSERT INTO "Categories" (name, "createdAt", "updatedAt") VALUES ('Polievky', now(), now());
INSERT INTO "Recipes" (name, serves, method, sources, "categoryId", "creatorId", "modifierId", "createdAt", "updatedAt")
VALUES ('Guláš', 4, 'Podávame.', ARRAY['https://example.com']::varchar[], 1, 1, 1, '2024-03-01T13:05:00Z', '2024-03-01T13:05:00Z');
INSERT INTO "Pictures" ("sortNumber", name, "fileName", "recipeId", "createdAt", "updatedAt") VALUES
    (1, 'a', 'a.jpg', 1, now(), now()),
    (2, 'gone', 'gone.jpg', 1, now(), now()),
    (1, 'orphan', 'orphan.jpg', NULL, now(), now());
`;

describe('Export', () => {
    let container: StartedPostgreSqlContainer;
    let directory: string;
    let env: NodeJS.ProcessEnv;

    const runExport = (output: string) => run('node', ['-r', 'ts-node/register', 'src/export.ts', output], { env });

    before(async () => {
        container = await new PostgreSqlContainer('postgres:17-alpine')
            .withDatabase('cookery2')
            .withUsername('cookery2')
            .withPassword('cookery2123')
            .withExposedPorts({ container: 5432, host: Number(process.env.DATABASE_PORT) })
            .start();
        await sequelize.sync();
        await sequelize.query(DATA);

        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'export-'));
        fs.writeFileSync(path.join(directory, 'a.jpg'), 'picture');
        env = { ...process.env, UPLOAD_DIR: directory };
    });

    after(async () => {
        fs.rmSync(directory, { recursive: true, force: true });
        await container.stop();
    });

    it('should write the backup with pictures and warn about a missing file', async () => {
        const output = path.join(directory, 'backup.zip');

        const { stdout } = await runExport(output);

        const entries = await unzip(output);
        expect([...entries.keys()]).to.deep.equal(['pictures/1.jpg', 'cookbook.json']);
        expect(entries.get('pictures/1.jpg')!.toString()).to.equal('picture');
        const backup = JSON.parse(entries.get('cookbook.json')!.toString());
        expect(backup.recipes[0]).to.include({ name: 'Guláš', servings: 4, createdAt: '2024-03-01T14:05:00' });
        expect(backup.recipes[0].pictures).to.deep.equal(['pictures/1.jpg']);
        expect(backup.recipes[0].sources).to.deep.equal(['https://example.com']);
        expect(stdout).to.contain('file gone.jpg is missing').and.contain('jana@example.com');
    });

    it('should write no file and fail when there are problems', async () => {
        await sequelize.query(`UPDATE "Recipes" SET serves = 500`);
        const output = path.join(directory, 'refused.zip');

        const error = await runExport(output).then(
            () => null,
            (err: { code: number; stdout: string }) => err
        );

        expect(error?.code).to.equal(1);
        expect(error?.stdout).to.contain('serves 500 is not between 1 and 100');
        expect(fs.existsSync(output)).to.equal(false);
    });
});
