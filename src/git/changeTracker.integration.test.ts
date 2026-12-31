import assert from 'assert';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { GitChangeTracker } from './changeTracker.js';

describe('GitChangeTracker with a real repository', () => {
  let rootDir: string;

  function git(args: string[], date?: string): void {
    execFileSync('git', args, {
      cwd: rootDir,
      stdio: 'pipe',
      env: { ...process.env, ...(date && { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }) },
    });
  }

  function commit(files: string[], date: string): void {
    for (const file of files) {
      fs.writeFileSync(path.join(rootDir, file), date);
    }
    git(['add', '.']);
    git(['commit', '-m', 'change'], date);
  }

  function docTimestamp(tracker: GitChangeTracker): number {
    const info = tracker.getFileCommitInfo('doc.md');
    assert(info, 'doc.md has no commit');
    return info.timestamp;
  }

  beforeEach(() => {
    // Inherited variables such as GIT_DIR would point these commands at another repository.
    for (const name of execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf-8' }).trim().split('\n')) {
      vi.stubEnv(name, undefined);
    }
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'change-tracker-'));
    git(['init']);
    git(['config', 'user.name', 'Test']);
    git(['config', 'user.email', 'test@example.invalid']);
    git(['config', 'commit.gpgsign', 'false']);
    git(['config', 'core.hooksPath', path.join(rootDir, 'no-hooks')]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it('counts only the commits after the commit that changed the doc and the code together', () => {
    commit(['doc.md', 'code.ts'], '2026-01-01T10:00:00Z');
    const tracker = new GitChangeTracker({ rootDir });
    const since = docTimestamp(tracker);

    expect(tracker.getFileCommitCount('code.ts', since)).toBe(0);

    commit(['code.ts'], '2026-01-01T10:00:01Z');
    expect(tracker.getFileCommitCount('code.ts', since)).toBe(1);
  });

  it('counts a later code change when the newest commit has an older timestamp', () => {
    commit(['doc.md', 'code.ts'], '2026-01-01T10:00:00Z');
    commit(['code.ts'], '2026-01-01T10:00:01Z');
    commit(['other.txt'], '2026-01-01T10:00:00Z');
    const tracker = new GitChangeTracker({ rootDir });
    const since = docTimestamp(tracker);

    expect(tracker.getFileCommitCount('code.ts', since)).toBe(1);
  });
});
