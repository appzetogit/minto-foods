import test from 'node:test';
import assert from 'node:assert/strict';

import {
    normalizeCategoryFoodTypeScope,
    toDbFoodTypeScope,
    categoryAllowsFoodType,
} from './categoryWorkflow.js';

// The database enum names Non-Veg `NonVeg`; the apps say 'Non-Veg'.
test('either spelling of Non-Veg reads as Non-Veg', () => {
    for (const v of ['Non-Veg', 'NonVeg', 'non veg', 'nonveg', 'NON_VEG']) {
        assert.equal(normalizeCategoryFoodTypeScope(v), 'Non-Veg', v);
    }
    assert.equal(normalizeCategoryFoodTypeScope('Veg'), 'Veg');
    assert.equal(normalizeCategoryFoodTypeScope('rubbish', ''), '');
});

test('Non-Veg is written under the database name, the others as they are', () => {
    assert.equal(toDbFoodTypeScope('Non-Veg'), 'NonVeg');
    assert.equal(toDbFoodTypeScope('Veg'), 'Veg');
    assert.equal(toDbFoodTypeScope('Both'), 'Both');
});

test('a Non-Veg category read from the database refuses Veg dishes', () => {
    // It used to read as "Both" and accept anything.
    assert.equal(categoryAllowsFoodType('NonVeg', 'Veg'), false);
    assert.equal(categoryAllowsFoodType('NonVeg', 'Non-Veg'), true);
});
