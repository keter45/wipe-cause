import { expect, it } from 'vitest';
import { isCombatPotion } from './performance';

it('poção e frasco sim; berloque com "Flask" no nome não', () => {
  expect(['Potion of Recklessness', "Light's Potential", 'Flask of the Shattered Sun', 'Frasco do Sol Estilhaçado'].map(isCombatPotion)).toEqual([true, true, true, true]);
  expect(["Freightrunner's Flask", 'Concentrated Silvermoon Health Potion'].map(isCombatPotion)).toEqual([false, false]);
});
