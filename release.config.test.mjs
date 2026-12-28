import { generateNotes } from '@semantic-release/release-notes-generator';
import { expect, it } from 'vitest';
import config from './release.config.mjs';

const [, notesOptions] = config.plugins.find(([name]) => name === '@semantic-release/release-notes-generator');

it('renders commit bodies without Dependabot noise and lists only closed issues', async () => {
  const commits = [
    {
      hash: 'a'.repeat(40),
      message: `fix(deps): bump semver from 7.8.5 to 7.8.6

Bumps [semver](https://github.com/npm/node-semver) from 7.8.5 to 7.8.6.
- [Commits](https://github.com/npm/node-semver/compare/v7.8.5...v7.8.6)

---
updated-dependencies:
- dependency-name: semver
  dependency-version: 7.8.6
...

Signed-off-by: dependabot[bot] <support@github.com>`,
    },
    {
      hash: 'b'.repeat(40),
      message: 'feat: add a reporter\n\nExtends the option added in #75.\n\nCloses #12, closes foo/bar#3',
    },
    { hash: 'c'.repeat(40), message: 'feat!: drop an option\n\nBREAKING CHANGE: The option is gone.' },
    { hash: 'd'.repeat(40), message: 'fix: correct a typo' },
  ];

  const notes = await generateNotes(notesOptions, {
    cwd: import.meta.dirname,
    commits,
    options: { repositoryUrl: config.repositoryUrl },
    lastRelease: { gitTag: 'v1.0.0' },
    nextRelease: { gitTag: 'v1.1.0', version: '1.1.0' },
  });

  const repoUrl = 'https://github.com/cosmocoder/doc-freshness-checker';
  expect(notes.replace(/\d{4}-\d{2}-\d{2}/, 'DATE')).toBe(`## [1.1.0](${repoUrl}/compare/v1.0.0...v1.1.0) (DATE)

* feat!: drop an option ([ccccccc](${repoUrl}/commit/${'c'.repeat(40)}))

### Bug Fixes

* correct a typo ([ddddddd](${repoUrl}/commit/${'d'.repeat(40)}))
* **deps:** bump semver from 7.8.5 to 7.8.6 ([aaaaaaa](${repoUrl}/commit/${'a'.repeat(40)}))

  - [Commits](https://github.com/npm/node-semver/compare/v7.8.5...v7.8.6)

### Features

* add a reporter ([bbbbbbb](${repoUrl}/commit/${'b'.repeat(40)})), closes #12 foo/bar#3

  Extends the option added in #75.

### BREAKING CHANGES

* The option is gone.
`);
});
