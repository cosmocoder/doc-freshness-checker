import path from 'path';

const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const TYPESCRIPT_SOURCES: Partial<Record<string, string[]>> = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
};

/** Candidate files for a module path, in the order to try them. */
export function moduleCandidates(modulePath: string): string[] {
  const extension = path.extname(modulePath);
  const sources = TYPESCRIPT_SOURCES[extension] ?? [];
  return [
    modulePath,
    ...EXTENSIONS.flatMap((ext) => [modulePath + ext, `${modulePath}/index${ext}`]),
    ...sources.map((source) => modulePath.slice(0, -extension.length) + source),
  ];
}

/** Removes the inline `type` modifier of an import or export list item, but keeps a binding named `type`. */
export function stripTypeModifier(item: string): string {
  return item.replace(/^type\s+(?!\s|as\s)/, '');
}
