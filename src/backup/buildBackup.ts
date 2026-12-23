// Turns the data of this application into the content of a "cookbook" Backup, format version 1:
// https://github.com/tfilo/cookbook/blob/main/docs/backup-format.md
// The import there takes everything or nothing, so whatever it would refuse is collected here as a problem.
import { randomUUID } from 'crypto';
import { DateTime } from 'luxon';

/** Time zone of the wall-clock times in the Backup. */
const TIME_ZONE = 'Europe/Bratislava';

export interface SourceData {
    users: { id: number; email: string }[];
    categories: { id: number; name: string }[];
    tags: { id: number; name: string }[];
    unitCategories: { id: number; name: string }[];
    units: { id: number; name: string; abbreviation: string; required: boolean; unitCategoryId: number }[];
    recipes: {
        id: number;
        name: string;
        description: string | null;
        serves: number | null;
        method: string | null;
        sources: string[];
        categoryId: number;
        creatorId: number;
        modifierId: number;
        createdAt: Date;
        updatedAt: Date;
    }[];
    recipeSections: { id: number; recipeId: number; name: string | null; sortNumber: number; method: string | null }[];
    ingredients: { id: number; recipeSectionId: number; name: string; sortNumber: number; value: number | null; unitId: number }[];
    recipeTags: { recipeId: number; tagId: number }[];
    recipeRecipes: { recipeId: number; associatedRecipeId: number }[];
    /** Only pictures whose file exists. */
    pictures: { id: number; recipeId: number; sortNumber: number; fileName: string }[];
}

export interface BackupSection {
    name: string | null;
    ingredients: { name: string; unit: string; quantity: string | null }[];
    method: string | null;
}

export interface Backup {
    format: 'cookbook-backup';
    version: 1;
    categories: string[];
    tags: string[];
    unitGroups: { name: string; units: { name: string; abbreviation: string; requiresQuantity: boolean }[] }[];
    recipes: {
        id: string;
        name: string;
        description: string | null;
        servings: number | null;
        category: string;
        tags: string[];
        sources: string[];
        sections: BackupSection[];
        pictures: string[];
        relatedRecipes: string[];
        author: string;
        createdAt: string;
        editor: string;
        updatedAt: string;
    }[];
}

export interface BuildResult {
    backup: Backup;
    /** The picture files the Backup names: their path in the ZIP and their name in the upload directory. */
    pictureFiles: { path: string; fileName: string }[];
    /** What the import would refuse. The Backup must not be written unless this is empty. */
    problems: string[];
    /** Quantities that differ from the stored ones. */
    changes: string[];
}

// The same rule as the import's (zod's z.email).
const EMAIL = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;

/** Lengths count Unicode code points. */
const length = (text: string) => [...text].length;

const compare = (a: string, b: string) => a.localeCompare(b, 'sk');

const byName = <T extends { name: string }>(items: T[]) => [...items].sort((a, b) => compare(a.name, b.name));

const bySortNumber = <T extends { id: number; sortNumber: number }>(items: T[]) =>
    [...items].sort((a, b) => a.sortNumber - b.sortNumber || a.id - b.id);

const groupBy = <T>(items: T[], key: (item: T) => number) => {
    const groups = new Map<number, T[]>();
    for (const item of items) {
        const group = groups.get(key(item));
        if (group) {
            group.push(item);
        } else {
            groups.set(key(item), [item]);
        }
    }
    return (id: number) => groups.get(id) ?? [];
};

const wallClock = (date: Date) => DateTime.fromJSDate(date, { zone: TIME_ZONE }).toFormat("yyyy-MM-dd'T'HH:mm:ss");

export const buildBackup = (data: SourceData): BuildResult => {
    const problems: string[] = [];
    const changes: string[] = [];
    const pictureFiles: BuildResult['pictureFiles'] = [];

    /** `value` without surrounding spaces, reported when it is then empty or longer than `max`. */
    const text = (value: string, max: number, place: string) => {
        const trimmed = value.trim();
        if (trimmed === '') {
            problems.push(`${place}: is empty`);
        } else if (length(trimmed) > max) {
            problems.push(`${place}: has ${length(trimmed)} characters, at most ${max} are allowed ("${trimmed}")`);
        }
        return trimmed;
    };

    const optionalText = (value: string | null, max: number, place: string) => (value?.trim() ? text(value, max, place) : null);

    const method = (value: string | null, place: string) => {
        if (!value?.trim()) {
            return null;
        }
        if (length(value) > 10_000) {
            problems.push(`${place}: has ${length(value)} characters, at most 10000 are allowed`);
        }
        return value;
    };

    const atMost = (count: number, max: number, what: string, place: string) => {
        if (count > max) {
            problems.push(`${place}: has ${count} ${what}, at most ${max} are allowed`);
        }
    };

    /** The names of a list by id, reporting those that differ only in letter case or surrounding spaces. */
    const names = (items: { id: number; name: string }[], what: string) => {
        const byId = new Map<number, string>();
        const seen = new Map<string, string>();
        for (const item of items) {
            const name = text(item.name, 50, `${what} "${item.name}"`);
            const other = seen.get(name.toLowerCase());
            if (other !== undefined) {
                problems.push(`${what} "${item.name}": has the same name as "${other}", letter case and spaces do not count`);
            }
            seen.set(name.toLowerCase(), item.name);
            byId.set(item.id, name);
        }
        return byId;
    };

    const categoryNames = names(data.categories, 'Category');
    const tagNames = names(data.tags, 'Tag');
    const unitGroupNames = names(data.unitCategories, 'Unit category');
    const unitNames = names(data.units, 'Unit');
    const emails = new Map(data.users.map((user) => [user.id, user.email.trim()]));

    const unitGroups = byName(data.unitCategories).map((unitCategory) => ({
        name: unitGroupNames.get(unitCategory.id)!,
        units: byName(data.units.filter((unit) => unit.unitCategoryId === unitCategory.id)).map((unit) => ({
            name: unitNames.get(unit.id)!,
            abbreviation: text(unit.abbreviation, 20, `Abbreviation of unit "${unit.name}"`),
            requiresQuantity: unit.required
        }))
    }));

    const quantity = (value: number | null, place: string) => {
        if (value === null) {
            return null;
        }
        if (value === 0) {
            changes.push(`${place}: quantity 0 is left empty`);
            return null;
        }
        // Shifting the decimal point in text rounds 1.005 up, which multiplying by 100 does not.
        const rounded = value >= 0.005 && value < 1e6 ? Math.round(Number(`${value}e2`)) / 100 : value;
        if (!(rounded >= 0.01 && rounded <= 99_999.99)) {
            problems.push(`${place}: quantity ${value} is not between 0.01 and 99999.99`);
        } else if (rounded !== value) {
            changes.push(`${place}: quantity ${value} is rounded to ${rounded}`);
        }
        return String(rounded);
    };

    const sectionsOf = groupBy(data.recipeSections, (section) => section.recipeId);
    const ingredientsOf = groupBy(data.ingredients, (ingredient) => ingredient.recipeSectionId);
    const tagsOf = groupBy(data.recipeTags, (recipeTag) => recipeTag.recipeId);
    const relatedOf = groupBy(data.recipeRecipes, (relation) => relation.recipeId);
    const picturesOf = groupBy(data.pictures, (picture) => picture.recipeId);

    const recipeIds = new Map(data.recipes.map((recipe) => [recipe.id, randomUUID()]));
    const recipeNames = new Map(data.recipes.map((recipe) => [recipe.id, recipe.name]));

    const recipes = [...data.recipes]
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id)
        .map((recipe) => {
            const place = `Recipe ${recipe.id} "${recipe.name}"`;

            const email = (userId: number, role: string) => {
                const value = emails.get(userId) ?? '';
                if (value.length > 254 || !EMAIL.test(value)) {
                    problems.push(`${place}: the ${role}'s email "${value}" is not valid`);
                }
                return value;
            };

            if (recipe.serves !== null && (recipe.serves < 1 || recipe.serves > 100)) {
                problems.push(`${place}: serves ${recipe.serves} is not between 1 and 100`);
            }

            const sections: BackupSection[] = [];
            bySortNumber(sectionsOf(recipe.id)).forEach((section, index) => {
                const sectionPlace = `${place}, section ${index + 1}${section.name?.trim() ? ` "${section.name.trim()}"` : ''}`;
                const ingredients = bySortNumber(ingredientsOf(section.id)).map((ingredient) => {
                    const ingredientPlace = `${sectionPlace}, ingredient "${ingredient.name}"`;
                    return {
                        name: text(ingredient.name, 100, ingredientPlace),
                        unit: unitNames.get(ingredient.unitId)!,
                        quantity: quantity(ingredient.value, ingredientPlace)
                    };
                });
                const result = {
                    name: optionalText(section.name, 100, `${sectionPlace}, name`),
                    ingredients,
                    method: method(section.method, `${sectionPlace}, method`)
                };
                atMost(ingredients.length, 50, 'ingredients', sectionPlace);
                if (ingredients.length === 0 && result.method === null) {
                    if (result.name === null) {
                        return;
                    }
                    problems.push(`${sectionPlace}: has a name but neither ingredients nor a method`);
                }
                sections.push(result);
            });
            // The method of the whole recipe becomes its last section.
            const recipeMethod = method(recipe.method, `${place}, method`);
            if (recipeMethod !== null) {
                sections.push({ name: null, ingredients: [], method: recipeMethod });
            }
            atMost(sections.length, 20, 'sections (the recipe method counts as one)', place);

            const sources = recipe.sources
                .filter((source) => source.trim() !== '')
                .map((source, index) => text(source, 500, `${place}, source ${index + 1}`));
            atMost(sources.length, 20, 'sources', place);

            const related = relatedOf(recipe.id)
                .map((relation) => relation.associatedRecipeId)
                .sort((a, b) => compare(recipeNames.get(a)!, recipeNames.get(b)!) || a - b);
            if (related.includes(recipe.id)) {
                problems.push(`${place}: is associated with itself`);
            }
            atMost(related.length, 10, 'associated recipes', place);

            const pictures = bySortNumber(picturesOf(recipe.id)).map((picture) => {
                const path = `pictures/${picture.id}.jpg`;
                pictureFiles.push({ path, fileName: picture.fileName });
                return path;
            });
            atMost(pictures.length, 20, 'pictures', place);

            return {
                id: recipeIds.get(recipe.id)!,
                name: text(recipe.name, 100, `${place}, name`),
                description: optionalText(recipe.description, 160, `${place}, description`),
                servings: recipe.serves,
                category: categoryNames.get(recipe.categoryId)!,
                tags: tagsOf(recipe.id)
                    .map((recipeTag) => tagNames.get(recipeTag.tagId)!)
                    .sort(compare),
                sources,
                sections,
                pictures,
                relatedRecipes: related.map((id) => recipeIds.get(id)!),
                author: email(recipe.creatorId, 'author'),
                createdAt: wallClock(recipe.createdAt),
                editor: email(recipe.modifierId, 'editor'),
                updatedAt: wallClock(recipe.updatedAt)
            };
        });

    return {
        backup: {
            format: 'cookbook-backup',
            version: 1,
            categories: [...categoryNames.values()].sort(compare),
            tags: [...tagNames.values()].sort(compare),
            unitGroups,
            recipes
        },
        pictureFiles,
        problems,
        changes
    };
};
