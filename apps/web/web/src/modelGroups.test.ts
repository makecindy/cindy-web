import { describe, expect, it } from 'vitest';
import { parseModelGroups } from './modelGroups';

describe('parseModelGroups', () => {
  it('keeps the groups that can be named and picked', () => {
    expect(
      parseModelGroups({
        routes: [{ id: 'daily', name: ' Daily ', candidates: [] }, { id: '', name: 'x' }, { id: 'y', name: ' ' }, null, { id: 3 }],
      }),
    ).toEqual([{ id: 'daily', name: 'Daily' }]);
  });

  it('reads anything else as no groups', () => {
    for (const raw of [null, undefined, 'x', {}, { routes: {} }]) expect(parseModelGroups(raw)).toEqual([]);
  });
});
