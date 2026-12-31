import { execFileSync } from 'child_process';
import type { ChangeSummaryItem, CommitInfo, DocFreshnessConfig } from '../types.js';
import type { CodeDocGraph } from '../graph/codeDocGraph.js';

/**
 * Tracks git changes for incremental documentation checking
 */
export class GitChangeTracker {
  private rootDir: string;
  private _isGitRepo: boolean | null;

  constructor(config: DocFreshnessConfig) {
    this.rootDir = config.rootDir || process.cwd();
    this._isGitRepo = null;
  }

  private git(args: string[]): string {
    return execFileSync('git', args, {
      cwd: this.rootDir,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  }

  /**
   * Check if the project is a git repository
   */
  isGitRepo(): boolean {
    if (this._isGitRepo !== null) {
      return this._isGitRepo;
    }

    try {
      this.git(['rev-parse', '--git-dir']);
      this._isGitRepo = true;
    }
    catch {
      this._isGitRepo = false;
    }

    return this._isGitRepo;
  }

  /**
   * Get the current git commit hash
   */
  getCurrentCommit(): string | null {
    if (!this.isGitRepo()) {
      return null;
    }

    try {
      return this.git(['rev-parse', 'HEAD']);
    }
    catch {
      return null;
    }
  }

  /**
   * Get files changed between two commits
   */
  getChangedFiles(fromCommit: string, toCommit: string = 'HEAD'): string[] {
    if (!this.isGitRepo()) {
      return [];
    }

    try {
      const output = this.git(['-c', 'core.quotePath=false', 'diff', '--name-only', '--relative', `${fromCommit}..${toCommit}`]);
      return output.split('\n').filter(Boolean);
    }
    catch {
      return [];
    }
  }

  /**
   * Get files changed since a timestamp
   */
  getChangedFilesSince(timestamp: number): string[] {
    if (!this.isGitRepo()) {
      return [];
    }

    try {
      const isoDate = new Date(timestamp).toISOString();
      const output = this.git(['-c', 'core.quotePath=false', 'log', `--since=${isoDate}`, '--name-only', '--relative', '--pretty=format:']);
      const files = [...new Set(output.split('\n').filter(Boolean))];
      return files;
    }
    catch {
      return [];
    }
  }

  /**
   * Count the number of commits touching a file since a given point in time.
   * @param filePath  Relative path to the file
   * @param sinceMs   Epoch milliseconds – only commits strictly after this point are counted
   * Returns 0 when the file has no commits in that window or git is unavailable.
   */
  getFileCommitCount(filePath: string, sinceMs: number): number {
    if (!this.isGitRepo()) {
      return 0;
    }

    try {
      const sinceDate = new Date(sinceMs).toISOString();
      const output = this.git(['log', '--format=%ct', `--since=${sinceDate}`, '--', filePath]);
      // `--since` includes commits at the given second. A later cutoff would stop the walk too early when timestamps go backward.
      return output.split('\n').filter((timestamp) => timestamp && Number(timestamp) * 1000 > sinceMs).length;
    }
    catch {
      return 0;
    }
  }

  /**
   * Get the last modification time of a file from git
   */
  getFileLastModified(filePath: string): number | null {
    if (!this.isGitRepo()) {
      return null;
    }

    try {
      const output = this.git(['log', '-1', '--format=%ct', '--', filePath]);
      const timestamp = parseInt(output, 10);
      return timestamp ? timestamp * 1000 : null;
    }
    catch {
      return null;
    }
  }

  /**
   * Get commit info for a file.
   * Uses NUL byte as separator to safely handle commit messages containing |
   */
  getFileCommitInfo(filePath: string): CommitInfo | null {
    if (!this.isGitRepo()) {
      return null;
    }

    try {
      const output = this.git(['log', '-1', '--format=%H%x00%ct%x00%s', '--', filePath]);

      if (!output) {
        return null;
      }

      const parts = output.split('\0');
      if (parts.length < 3) {
        return null;
      }

      return {
        hash: parts[0],
        timestamp: parseInt(parts[1], 10) * 1000,
        message: parts.slice(2).join('\0'),
      };
    }
    catch {
      return null;
    }
  }

  private findReferencingDocs(graph: CodeDocGraph, changedFile: string): Set<string> {
    const docs = graph.getDocsReferencingCode(changedFile);
    if (docs.size > 0 || !/\P{ASCII}/u.test(changedFile)) {
      return docs;
    }

    // On macOS, Git and the file system can use different Unicode forms of the same name.
    const normalizedName = changedFile.normalize();
    const sameFile = graph.getAllCodeFiles().find((file) => file.normalize() === normalizedName);
    return sameFile ? graph.getDocsReferencingCode(sameFile) : docs;
  }

  /**
   * Determine which docs need re-checking based on code changes
   */
  getAffectedDocs(graph: CodeDocGraph, changedFiles: string[]): string[] {
    const affectedDocs = new Set<string>();

    for (const changedFile of changedFiles) {
      const docs = this.findReferencingDocs(graph, changedFile);
      for (const doc of docs) {
        affectedDocs.add(doc);
      }
    }

    return [...affectedDocs];
  }

  /**
   * Get change summary for reporting
   */
  getChangeSummary(graph: CodeDocGraph, changedFiles: string[]): ChangeSummaryItem[] {
    const summary: ChangeSummaryItem[] = [];

    for (const changedFile of changedFiles) {
      const docs = this.findReferencingDocs(graph, changedFile);
      if (docs.size > 0) {
        const commitInfo = this.getFileCommitInfo(changedFile);
        summary.push({
          codeFile: changedFile,
          affectedDocs: [...docs],
          lastCommit: commitInfo,
        });
      }
    }

    return summary;
  }
}
