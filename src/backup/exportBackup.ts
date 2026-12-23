// Reads the database and the upload directory and writes the Backup ZIP. Changes neither of them.
import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';
import { Transaction } from 'sequelize';
import { ZipFile } from 'yazl';

import Category from '../models/database/category';
import Ingredient from '../models/database/ingredient';
import Picture from '../models/database/picture';
import Recipe from '../models/database/recipe';
import RecipeRecipe from '../models/database/recipeRecipe';
import RecipeSection from '../models/database/recipeSection';
import RecipeTag from '../models/database/recipeTag';
import Tag from '../models/database/tag';
import Unit from '../models/database/unit';
import UnitCategory from '../models/database/unitCategory';
import User from '../models/database/user';
import sequelize from '../util/database';
import { BuildResult, SourceData, buildBackup } from './buildBackup';

/** The largest picture the import takes, in bytes. */
const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
/** The largest cookbook.json the import takes, in bytes. */
const MAX_JSON_BYTES = 50 * 1024 * 1024;

export interface ExportResult extends Pick<BuildResult, 'problems' | 'changes'> {
    /** Pictures left out because their file is missing. */
    warnings: string[];
    recipes: number;
    pictures: number;
    /** The emails of all authors and editors. */
    emails: string[];
    /** Size of the written ZIP, or null when there are problems and none was written. */
    bytes: number | null;
    /** Size of everything in the ZIP once unpacked. */
    unpackedBytes: number;
}

/** Every table as it is at one moment. */
const readDatabase = (): Promise<SourceData> =>
    sequelize.transaction({ isolationLevel: Transaction.ISOLATION_LEVELS.REPEATABLE_READ }, async (transaction) => {
        const read = <T>(rows: Promise<unknown[]>) => rows as Promise<T>;
        const options = { raw: true, transaction };
        return {
            users: await read<SourceData['users']>(User.findAll({ ...options, attributes: ['id', 'email'] })),
            categories: await read<SourceData['categories']>(Category.findAll(options)),
            tags: await read<SourceData['tags']>(Tag.findAll(options)),
            unitCategories: await read<SourceData['unitCategories']>(UnitCategory.findAll(options)),
            units: await read<SourceData['units']>(Unit.findAll(options)),
            recipes: await read<SourceData['recipes']>(Recipe.findAll(options)),
            recipeSections: await read<SourceData['recipeSections']>(RecipeSection.findAll(options)),
            ingredients: await read<SourceData['ingredients']>(Ingredient.findAll(options)),
            recipeTags: await read<SourceData['recipeTags']>(RecipeTag.findAll(options)),
            recipeRecipes: await read<SourceData['recipeRecipes']>(RecipeRecipe.findAll(options)),
            // Pictures of no recipe are uploads that were never saved.
            pictures: (
                await read<(Omit<SourceData['pictures'][number], 'recipeId'> & { recipeId: number | null })[]>(Picture.findAll(options))
            ).filter((picture): picture is SourceData['pictures'][number] => picture.recipeId !== null)
        };
    });

/** The size of a file, or null when there is none. */
const fileSize = async (file: string) => {
    try {
        return (await fs.promises.stat(file)).size;
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            return null;
        }
        throw err;
    }
};

export const exportBackup = async (uploadDir: string, output: string): Promise<ExportResult> => {
    const data = await readDatabase();

    const warnings: string[] = [];
    const tooLarge: string[] = [];
    const pictures: SourceData['pictures'] = [];
    let pictureBytes = 0;
    for (const picture of data.pictures) {
        const size = await fileSize(path.join(uploadDir, picture.fileName));
        if (size === null) {
            warnings.push(`Picture ${picture.id} of recipe ${picture.recipeId} is left out: file ${picture.fileName} is missing`);
            continue;
        }
        if (size === 0 || size > MAX_PICTURE_BYTES) {
            tooLarge.push(`Picture ${picture.id} of recipe ${picture.recipeId}: file ${picture.fileName} is empty or over 10 MB`);
        }
        pictureBytes += size;
        pictures.push(picture);
    }

    const { backup, pictureFiles, problems, changes } = buildBackup({ ...data, pictures });
    const json = Buffer.from(JSON.stringify(backup));
    problems.push(...tooLarge);
    if (json.length > MAX_JSON_BYTES) {
        problems.push('cookbook.json is larger than 50 MB');
    }

    const result: ExportResult = {
        problems,
        changes,
        warnings,
        recipes: backup.recipes.length,
        pictures: pictureFiles.length,
        emails: [...new Set(backup.recipes.flatMap((recipe) => [recipe.author, recipe.editor]))].sort(),
        bytes: null,
        unpackedBytes: pictureBytes + json.length
    };
    if (problems.length > 0) {
        return result;
    }

    // Written under another name first, so a failed export leaves no file that looks complete.
    const partial = `${output}.partial`;
    const zip = new ZipFile();
    const failed = new Promise<never>((_, reject) => zip.on('error', reject));
    for (const picture of pictureFiles) {
        zip.addFile(path.join(uploadDir, picture.fileName), picture.path, { compress: false });
    }
    zip.addBuffer(json, 'cookbook.json');
    zip.end();
    try {
        await Promise.race([pipeline(zip.outputStream, fs.createWriteStream(partial)), failed]);
        await fs.promises.rename(partial, output);
    } catch (err) {
        await fs.promises.rm(partial, { force: true });
        throw err;
    }
    result.bytes = (await fs.promises.stat(output)).size;
    return result;
};
