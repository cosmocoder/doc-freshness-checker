import type { Document, DocumentFormat, Reference } from '../../types.js';

/**
 * Base class for reference extractors
 */
export class BaseExtractor {
  type: string;
  supportedFormats: DocumentFormat[];
  private lineCursor = { content: '', index: 0, line: 1 };

  constructor(type: string) {
    this.type = type;
    this.supportedFormats = ['markdown', 'restructuredtext', 'asciidoc', 'plaintext'];
  }

  supportsFormat(format: DocumentFormat): boolean {
    return this.supportedFormats.includes(format);
  }

  extract(_document: Document): Reference[] {
    throw new Error('extract() must be implemented');
  }

  /**
   * Helper to find line number for a match
   */
  findLineNumber(content: string, matchIndex: number): number {
    // Continue from the previous match, so that a long document is not read again for each one.
    const canContinue = this.lineCursor.content === content && this.lineCursor.index <= matchIndex;
    const { index, line } = canContinue ? this.lineCursor : { index: 0, line: 1 };
    const matchLine = line + content.substring(index, matchIndex).split('\n').length - 1;
    this.lineCursor = { content, index: matchIndex, line: matchLine };
    return matchLine;
  }

  /**
   * Helper to get the context around a match
   */
  getContext(lines: string[], lineNumber: number, contextLines: number = 2): string {
    const start = Math.max(0, lineNumber - contextLines - 1);
    const end = Math.min(lines.length, lineNumber + contextLines);
    return lines.slice(start, end).join('\n');
  }
}
