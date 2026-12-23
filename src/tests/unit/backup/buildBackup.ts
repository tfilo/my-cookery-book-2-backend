import { expect } from 'chai';

import { SourceData, buildBackup } from '../../../backup/buildBackup';

const date = new Date('2024-01-15T12:00:00Z');

const recipe = (id: number, values: Partial<SourceData['recipes'][number]> = {}): SourceData['recipes'][number] => ({
    id,
    name: `Recipe ${id}`,
    description: null,
    serves: null,
    method: null,
    sources: [],
    categoryId: 1,
    creatorId: 1,
    modifierId: 1,
    createdAt: date,
    updatedAt: date,
    ...values
});

const data = (values: Partial<SourceData> = {}): SourceData => ({
    users: [{ id: 1, email: 'jana@example.com' }],
    categories: [{ id: 1, name: 'Polievky' }],
    tags: [],
    unitCategories: [{ id: 1, name: 'Hmotnosť' }],
    units: [{ id: 1, name: 'Gram', abbreviation: 'g', required: true, unitCategoryId: 1 }],
    recipes: [recipe(1)],
    recipeSections: [],
    ingredients: [],
    recipeTags: [],
    recipeRecipes: [],
    pictures: [],
    ...values
});

const section = (id: number, values: Partial<SourceData['recipeSections'][number]> = {}) => ({
    id,
    recipeId: 1,
    name: null,
    sortNumber: id,
    method: 'Cook.',
    ...values
});

const ingredient = (id: number, value: number | null) => ({
    id,
    recipeSectionId: 1,
    name: `Ingredient ${id}`,
    sortNumber: id,
    value,
    unitId: 1
});

describe('buildBackup', () => {
    it('should put the recipe method into a last section without name and ingredients', () => {
        const result = buildBackup(data({ recipes: [recipe(1, { method: 'Serve.' })], recipeSections: [section(1)] }));

        expect(result.problems).to.deep.equal([]);
        expect(result.backup.recipes[0].sections).to.deep.equal([
            { name: null, ingredients: [], method: 'Cook.' },
            { name: null, ingredients: [], method: 'Serve.' }
        ]);
    });

    it('should drop an empty section without name and report one with a name', () => {
        const result = buildBackup(data({ recipeSections: [section(1, { method: '  ' }), section(2, { method: null, name: 'Sauce' })] }));

        expect(result.backup.recipes[0].sections).to.have.length(1);
        expect(result.problems).to.deep.equal(['Recipe 1 "Recipe 1", section 2 "Sauce": has a name but neither ingredients nor a method']);
    });

    it('should round quantities to 2 decimals, leave 0 empty and list both', () => {
        const values = [null, 500, 0.5, 0.125, 1.005, 0];
        const result = buildBackup(data({ recipeSections: [section(1)], ingredients: values.map((value, i) => ingredient(i + 1, value)) }));

        expect(result.problems).to.deep.equal([]);
        expect(result.backup.recipes[0].sections[0].ingredients.map((i) => i.quantity)).to.deep.equal([
            null,
            '500',
            '0.5',
            '0.13',
            '1.01',
            null
        ]);
        expect(result.changes).to.have.length(3);
    });

    it('should report quantities out of range', () => {
        const result = buildBackup(
            data({ recipeSections: [section(1)], ingredients: [0.004, 100000, 1e21, 1e-7].map((v, i) => ingredient(i + 1, v)) })
        );

        expect(result.problems).to.have.length(4);
    });

    it('should report everything over the limits of the import at once', () => {
        const result = buildBackup(
            data({
                tags: [
                    { id: 1, name: 'x'.repeat(51) },
                    { id: 2, name: 'Exotika' },
                    { id: 3, name: 'exotika ' }
                ],
                recipes: [recipe(1, { sources: ['s'.repeat(501)], method: 'm'.repeat(10_001), serves: 101 })],
                users: [{ id: 1, email: 'jana@localhost' }]
            })
        );

        expect(result.problems.map((problem) => problem.split(':')[0])).to.deep.equal([
            `Tag "${'x'.repeat(51)}"`,
            'Tag "exotika "',
            'Recipe 1 "Recipe 1"',
            'Recipe 1 "Recipe 1", method',
            'Recipe 1 "Recipe 1", source 1',
            'Recipe 1 "Recipe 1"',
            'Recipe 1 "Recipe 1"'
        ]);
    });

    it('should count characters as code points', () => {
        const result = buildBackup(data({ categories: [{ id: 1, name: '🍲'.repeat(50) }] }));

        expect(result.problems).to.deep.equal([]);
    });

    it('should report more than 20 sections including the recipe method', () => {
        const result = buildBackup(
            data({
                recipes: [recipe(1, { method: 'Serve.' })],
                recipeSections: Array.from({ length: 20 }, (_, i) => section(i + 1))
            })
        );

        expect(result.problems).to.have.length(1);
    });

    it('should write times as Bratislava wall-clock time in winter and summer', () => {
        const result = buildBackup(
            data({
                recipes: [recipe(1, { createdAt: new Date('2024-01-15T23:30:00Z'), updatedAt: new Date('2024-07-15T12:00:00Z') })]
            })
        );

        expect(result.backup.recipes[0].createdAt).to.equal('2024-01-16T00:30:00');
        expect(result.backup.recipes[0].updatedAt).to.equal('2024-07-15T14:00:00');
    });

    it('should link associated recipes and keep the order of pictures', () => {
        const result = buildBackup(
            data({
                recipes: [recipe(1), recipe(2)],
                recipeRecipes: [{ recipeId: 1, associatedRecipeId: 2 }],
                pictures: [
                    { id: 7, recipeId: 1, sortNumber: 2, fileName: 'b.jpg' },
                    { id: 8, recipeId: 1, sortNumber: 1, fileName: 'a.jpg' }
                ]
            })
        );
        const [first, second] = result.backup.recipes;

        expect(first.relatedRecipes).to.deep.equal([second.id]);
        expect(first.pictures).to.deep.equal(['pictures/8.jpg', 'pictures/7.jpg']);
        expect(result.pictureFiles).to.deep.equal([
            { path: 'pictures/8.jpg', fileName: 'a.jpg' },
            { path: 'pictures/7.jpg', fileName: 'b.jpg' }
        ]);
    });
});
