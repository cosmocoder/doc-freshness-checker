/**
 * Always uses a second-level heading, because the GitHub release page already has the release title.
 */
function headerPartial({ version, date, linkCompare, host, owner, repository, previousTag, currentTag }) {
  const title = linkCompare ? `[${version}](${host}/${owner}/${repository}/compare/${previousTag}...${currentTag})` : version;
  return `## ${title}${date ? ` (${date})` : ''}`;
}

/**
 * Removes the parts of a Dependabot body that are noise in release notes: the "Bumps ... from X to Y."
 * line, which repeats the subject, and the trailing `updated-dependencies` metadata.
 */
function stripDependabotNoise(body) {
  return (body ?? '').replace(/^Bumps\b.*\n*/, '').replace(/^---\nupdated-dependencies:[\s\S]*/m, '');
}

/**
 * Extends the default Angular entry with the commit body. The writer adds the bullet, indents the body and trims the entry.
 */
function commitPartial({ host, owner, repository }, commit) {
  const scope = commit.scope ? `**${commit.scope}:** ` : '';
  const hash = `([${commit.shortHash}](${host}/${owner}/${repository}/commit/${commit.hash}))`;
  // References without an action are plain mentions, such as "added in #75"
  const closed = commit.references
    .filter((ref) => ref.action)
    .map((ref) => `${ref.owner ? `${ref.owner}/` : ''}${ref.repository ?? ''}#${ref.issue}`);
  const closes = closed.length ? `, closes ${closed.join(' ')}` : '';
  const body = stripDependabotNoise(commit.body);
  return `${scope}${commit.subject || commit.header} ${hash}${closes}\n\n${body}`;
}

/**
 * @type {import('semantic-release').GlobalConfig}
 */
export default {
  branches: ['main', { name: 'beta', prerelease: true }],
  repositoryUrl: 'git+https://github.com/cosmocoder/doc-freshness-checker.git',
  tagFormat: 'v${version}',

  plugins: [
    '@semantic-release/commit-analyzer',
    [
      '@semantic-release/release-notes-generator',
      {
        writerOpts: {
          headerPartial,
          commitPartial,
        },
      },
    ],
    [
      '@semantic-release/npm',
      {
        provenance: true,
      },
    ],
    '@semantic-release/github',
  ],
};
