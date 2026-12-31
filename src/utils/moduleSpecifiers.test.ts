import { moduleCandidates, stripTypeModifier } from './moduleSpecifiers.js';

describe('moduleCandidates', () => {
  it('lists TypeScript sources after the JavaScript candidates', () => {
    const candidates = moduleCandidates('src/a.js');

    expect(candidates.slice(0, 3)).toEqual(['src/a.js', 'src/a.js.ts', 'src/a.js/index.ts']);
    expect(candidates.slice(-2)).toEqual(['src/a.ts', 'src/a.tsx']);
  });

  it.each([
    ['a.jsx', 'a.tsx'],
    ['a.mjs', 'a.mts'],
    ['a.cjs', 'a.cts'],
  ])('maps %s to %s', (modulePath, source) => {
    expect(moduleCandidates(modulePath).at(-1)).toBe(source);
  });

  it('adds no TypeScript source for a path without a JavaScript extension', () => {
    expect(moduleCandidates('src/a')).toHaveLength(13);
  });
});

describe('stripTypeModifier', () => {
  it.each([
    ['type Qux', 'Qux'],
    ['type A as B', 'A as B'],
    ['type ascending', 'ascending'],
    ['type', 'type'],
    ['type as foo', 'type as foo'],
    ['type  as foo', 'type  as foo'],
    ['foo as type', 'foo as type'],
    ['typeGuard', 'typeGuard'],
  ])('turns "%s" into "%s"', (item, expected) => {
    expect(stripTypeModifier(item)).toBe(expected);
  });
});
