import fs from 'fs';
import path from 'path';
import { SourceIndex } from '../source/sourceIndex.js';
import type { SourceIndexSnapshot } from '../source/sourceIndex.js';
import { isIllustrativePath, isIllustrativeSymbol, compilePatterns } from '../utils/illustrativePatterns.js';
import { moduleCandidates } from '../utils/moduleSpecifiers.js';
import { findSimilar } from '../utils/similarity.js';
import { createIllustrativeSkippedResult, getRuleSeverity, severityForIllustrative } from '../utils/validation.js';
import type {
  CodeSnippetRuleConfig,
  DocFreshnessConfig,
  Document,
  FunctionSignature,
  Reference,
  SourceFileData,
  ValidationResult,
} from '../types.js';

/**
 * Validates code-snippet references extracted from documentation code blocks.
 *
 * Checks three categories:
 *  1. Imports — module path resolves and imported symbols are exported
 *  2. Function calls — arity matches source definition (accounting for optionals)
 *  3. Config keys — keys exist in the referenced type/interface
 */
export class CodeSnippetValidator {
  private sourceFiles: Map<string, SourceFileData> | null = null;
  private functionSignatures: Map<string, FunctionSignature[]> | null = null;
  private interfaceKeys: Map<string, Set<string>> | null = null;
  private exportsByFile: Map<string, Set<string>> | null = null;
  private incompleteExports: Set<string> | null = null;
  private customPatterns: RegExp[] = [];

  constructor();
  constructor(private readonly index = new SourceIndex()) {}

  async validateBatch(references: Reference[], _document: Document, config: DocFreshnessConfig): Promise<ValidationResult[]> {
    await this.buildIndex(config);

    const ruleConfig = config.rules?.['code-snippet'];
    this.initCustomPatterns(ruleConfig);
    return Promise.all(
      references.map(async (ref) => {
        switch (ref.kind) {
          case 'import':
            return ruleConfig?.validateImports === false
              ? { reference: ref, valid: true, skipped: true, message: 'Import validation disabled' }
              : this.validateImport(ref, config);

          case 'function-call':
            return ruleConfig?.validateFunctionCalls === false
              ? { reference: ref, valid: true, skipped: true, message: 'Function call validation disabled' }
              : this.validateFunctionCall(ref, config);

          case 'config-keys':
            return ruleConfig?.validateConfigKeys === false
              ? { reference: ref, valid: true, skipped: true, message: 'Config key validation disabled' }
              : this.validateConfigKeys(ref, config);

          default:
            return { reference: ref, valid: true, skipped: true, message: 'Unknown snippet kind' };
        }
      })
    );
  }

  private initCustomPatterns(ruleConfig?: CodeSnippetRuleConfig): void {
    const configPatterns = ruleConfig?.illustrativePatterns;
    this.customPatterns = configPatterns && configPatterns.length > 0 ? compilePatterns(configPatterns) : [];
  }

  // ---------------------------------------------------------------------------
  // Index building
  // ---------------------------------------------------------------------------

  private async buildIndex(config: DocFreshnessConfig): Promise<void> {
    if (this.sourceFiles) {
      return;
    }
    this.useSnapshot(await this.index.load(config, 'snippet'));
  }

  private useSnapshot(snapshot: SourceIndexSnapshot): void {
    this.sourceFiles = snapshot.snippetFiles;
    this.functionSignatures = snapshot.functionSignatures;
    this.interfaceKeys = snapshot.interfaceKeys;
    this.exportsByFile = snapshot.exportsByFile;
    this.incompleteExports = snapshot.incompleteExports;
  }

  // ---------------------------------------------------------------------------
  // Import validation
  // ---------------------------------------------------------------------------

  private async validateImport(ref: Reference, config: DocFreshnessConfig): Promise<ValidationResult> {
    const modulePath = ref.value;
    const ruleConfig = config.rules?.['code-snippet'];
    const skipIllustrative = ruleConfig?.skipIllustrative !== false;
    const illustrative = isIllustrativePath(modulePath, this.customPatterns);

    if (illustrative && skipIllustrative) {
      return createIllustrativeSkippedResult(ref, 'Skipped: illustrative/example snippet import path');
    }

    const importSpecifiers =
      ref.importSpecifiers && ref.importSpecifiers.length > 0 ? ref.importSpecifiers : this.legacyImportSpecifiers(ref.linkText);

    const resolvedPath = await this.resolveImportPath(modulePath, ref.language, config);

    if (!resolvedPath) {
      if ((ref.language === 'python' || ref.language === 'go') && !modulePath.startsWith('.')) {
        return {
          reference: ref,
          valid: true,
          skipped: true,
          message: `${ref.language} import could not be resolved locally (may be stdlib or external)`,
        };
      }

      return {
        reference: ref,
        valid: false,
        severity: severityForIllustrative(illustrative, getRuleSeverity(config, 'code-snippet', 'warning')),
        message: illustrative ? `Import path not found (illustrative): ${modulePath}` : `Import path not found: ${modulePath}`,
        suggestion: this.suggestImportPath(modulePath),
      };
    }

    const namedSymbols = this.extractSpecifiersByPrefix(importSpecifiers, 'named:');
    const defaultSymbols = this.extractSpecifiersByPrefix(importSpecifiers, 'default:');

    if (namedSymbols.length > 0 || defaultSymbols.length > 0) {
      if (!this.exportsByFile?.has(resolvedPath)) {
        return {
          reference: ref,
          valid: true,
          skipped: true,
          message: `Cannot verify ${[...namedSymbols, ...defaultSymbols].join(', ')}: ${resolvedPath} is not in the source index`,
          resolvedPath,
        };
      }

      const exports = this.getExportedSymbols(resolvedPath);
      const hasDefaultExport = exports.has('default');
      const absentNamed = namedSymbols.filter((s) => !exports.has(s));
      // An unresolved star re-export can supply any name except `default`.
      const unverified = this.incompleteExports?.has(resolvedPath) ? absentNamed.filter((s) => s !== 'default') : [];
      const missingNamed = absentNamed.filter((s) => !unverified.includes(s));
      const missingDefault = defaultSymbols.length > 0 && !hasDefaultExport ? defaultSymbols : [];
      const missing = [...missingNamed, ...missingDefault];

      if (missing.length > 0) {
        const exportNames = Array.from(exports);
        const suggestions = [
          ...missingNamed.map((symbol) => {
            const similar = findSimilar(symbol, exportNames);
            return similar ? `${symbol} → ${similar}` : symbol;
          }),
          ...missingDefault.flatMap((symbol) => (hasDefaultExport ? [`${symbol} → default export`] : [])),
        ];

        return {
          reference: ref,
          valid: false,
          severity: severityForIllustrative(illustrative, getRuleSeverity(config, 'code-snippet', 'warning')),
          message: illustrative
            ? `Symbol(s) not exported from ${resolvedPath} (illustrative): ${missing.join(', ')}`
            : `Symbol(s) not exported from ${resolvedPath}: ${missing.join(', ')}`,
          suggestion: suggestions.some((s) => s.includes('→')) ? `Did you mean: ${suggestions.join(', ')}?` : null,
          resolvedPath,
        };
      }

      if (unverified.length > 0) {
        return {
          reference: ref,
          valid: true,
          skipped: true,
          message: `Cannot verify ${unverified.join(', ')}: ${resolvedPath} re-exports a module that is not in the source index`,
          resolvedPath,
        };
      }
    }

    return { reference: ref, valid: true, resolvedPath };
  }

  private async resolveImportPath(modulePath: string, language: string | undefined, config: DocFreshnessConfig): Promise<string | null> {
    if (language === 'python') {
      return this.resolvePythonImportPath(modulePath, config);
    }

    const cleanPath = modulePath.replace(/^(?:\.\/|(?:\.\.\/)+)/, '');
    const baseDirs = ['', 'src/', 'lib/', 'app/'];
    const candidates = baseDirs.flatMap((base) => moduleCandidates(base + cleanPath));
    const rootDir = config.rootDir || process.cwd();

    // A real JavaScript file wins over an indexed TypeScript file of the same name.
    if (/\.[cm]?jsx?$/.test(cleanPath)) {
      for (const base of baseDirs) {
        if (await this.isFile(path.join(rootDir, base + cleanPath))) {
          return base + cleanPath;
        }
      }
    }

    // Check indexed source files first (fast)
    for (const candidate of candidates) {
      if (this.sourceFiles?.has(candidate)) {
        return candidate;
      }
    }

    // Filesystem fallback
    for (const candidate of candidates) {
      // A Go import path names a folder.
      if (await this.isFile(path.join(rootDir, candidate), language === 'go')) {
        return candidate;
      }
    }

    return null;
  }

  private async isFile(filePath: string, allowFolder = false): Promise<boolean> {
    try {
      const stats = await fs.promises.stat(filePath);
      return stats.isFile() || (allowFolder && stats.isDirectory());
    }
    catch {
      return false;
    }
  }

  private async resolvePythonImportPath(modulePath: string, config: DocFreshnessConfig): Promise<string | null> {
    const cleanPath = modulePath.replace(/^\.+/, '').replace(/\./g, '/');
    const candidates = [cleanPath + '.py', cleanPath + '/__init__.py'];
    const rootDir = config.rootDir || process.cwd();

    for (const candidate of candidates) {
      if (this.sourceFiles?.has(candidate)) {
        return candidate;
      }
    }

    for (const candidate of candidates) {
      try {
        await fs.promises.access(path.join(rootDir, candidate));
        return candidate;
      }
      catch {
        /* continue */
      }
    }

    return null;
  }

  private suggestImportPath(modulePath: string): string | null {
    const cleanPath = modulePath.replace(/^(?:\.\/|(?:\.\.\/)+)/, '');
    const searchBase = path.basename(cleanPath).toLowerCase();
    const similar: string[] = [];

    for (const filePath of this.sourceFiles?.keys() || []) {
      const fileBase = path.basename(filePath, path.extname(filePath)).toLowerCase();
      if (fileBase.includes(searchBase) || searchBase.includes(fileBase)) {
        similar.push(filePath);
      }

      if (similar.length > 5) {
        return null;
      }
    }

    if (similar.length > 0) {
      return `Did you mean: ${similar.slice(0, 3).join(', ')}?`;
    }
    return null;
  }

  private getExportedSymbols(filePath: string): Set<string> {
    return this.exportsByFile?.get(filePath) || new Set();
  }

  // ---------------------------------------------------------------------------
  // Function call validation
  // ---------------------------------------------------------------------------

  private validateFunctionCall(ref: Reference, config: DocFreshnessConfig): ValidationResult {
    const funcName = ref.value;
    const snippetArity = parseInt(ref.linkText || '0', 10);
    const keywordCount = this.keywordArgumentCount(ref, snippetArity);

    if (isIllustrativeSymbol(funcName)) {
      return {
        reference: ref,
        valid: true,
        skipped: true,
        message: `Function ${funcName} looks illustrative/generic (may be external or contextual)`,
      };
    }

    const signatures = this.functionSignatures?.get(funcName);

    if (!signatures || signatures.length === 0) {
      return {
        reference: ref,
        valid: true,
        skipped: true,
        message: `Function ${funcName} not found in project source (may be external)`,
      };
    }

    if (ref.unpacksArguments) {
      return {
        reference: ref,
        valid: true,
        skipped: true,
        message: `Function ${funcName} call spreads or unpacks arguments, so its argument count is not checked`,
      };
    }

    // A call is valid if any signature can accept this many arguments
    const compatible = signatures.find((sig) => this.acceptsArity(sig, snippetArity, keywordCount));

    if (compatible) {
      const parameterNamesResult = this.validateFunctionParameterNames(ref, keywordCount, compatible, signatures, config);
      if (parameterNamesResult) {
        return parameterNamesResult;
      }

      return {
        reference: ref,
        valid: true,
        foundIn: [compatible.filePath],
      };
    }

    const closest = signatures.reduce((prev, curr) =>
      this.arityDistance(curr, snippetArity, keywordCount) < this.arityDistance(prev, snippetArity, keywordCount) ? curr : prev
    );

    const maxPositional = this.maxPositional(closest);
    const arityDesc =
      closest.restIndex !== undefined
        ? `at least ${closest.requiredParams}`
        : closest.requiredParams === maxPositional
          ? String(maxPositional)
          : `${closest.requiredParams}–${maxPositional}`;
    const message =
      closest.keywordRestIndex !== undefined && closest.restIndex === undefined
        ? `Function ${funcName} called with ${snippetArity - keywordCount} positional arg(s) but expects ${arityDesc} positional`
        : `Function ${funcName} called with ${snippetArity} arg(s) but expects ${arityDesc}`;

    return {
      reference: ref,
      valid: false,
      severity: getRuleSeverity(config, 'code-snippet', 'warning'),
      message,
      suggestion: `Current signature: ${funcName}(${closest.params.join(', ')})`,
      foundIn: signatures.map((s) => s.filePath),
    };
  }

  // ---------------------------------------------------------------------------
  // Config key validation
  // ---------------------------------------------------------------------------

  private validateConfigKeys(ref: Reference, config: DocFreshnessConfig): ValidationResult {
    const snippetKeys = ref.value.split(',').filter(Boolean);
    const typeName = ref.linkText;

    if (!typeName) {
      return {
        reference: ref,
        valid: true,
        skipped: true,
        message: 'No type name associated with config keys',
      };
    }

    const knownKeys = this.interfaceKeys?.get(typeName);

    if (!knownKeys) {
      return {
        reference: ref,
        valid: true,
        skipped: true,
        message: `Type ${typeName} not found in project source`,
      };
    }

    const invalid = snippetKeys.filter((key) => !knownKeys.has(key));

    if (invalid.length === 0) {
      return { reference: ref, valid: true };
    }

    const knownKeyNames = Array.from(knownKeys);
    const suggestions = invalid.map((key) => {
      const similar = findSimilar(key, knownKeyNames);
      return similar ? `${key} → ${similar}` : key;
    });

    return {
      reference: ref,
      valid: false,
      severity: getRuleSeverity(config, 'code-snippet', 'warning'),
      message: `Config key(s) not found in ${typeName}: ${invalid.join(', ')}`,
      suggestion: suggestions.some((s) => s.includes('→')) ? `Did you mean: ${suggestions.join(', ')}?` : null,
    };
  }

  private legacyImportSpecifiers(linkText?: string): string[] {
    return linkText
      ? linkText
          .split(',')
          .map((symbol) => symbol.trim())
          .filter(Boolean)
          .map((symbol) => `named:${symbol}`)
      : [];
  }

  private extractSpecifiersByPrefix(importSpecifiers: string[], prefix: string): string[] {
    return importSpecifiers.flatMap((specifier) => {
      if (!specifier.startsWith(prefix)) {
        return [];
      }

      const value = specifier.slice(prefix.length);
      return value ? [value] : [];
    });
  }

  private validateFunctionParameterNames(
    ref: Reference,
    keywordCount: number,
    compatible: FunctionSignature,
    signatures: FunctionSignature[],
    config: DocFreshnessConfig
  ): ValidationResult | null {
    const argumentNames = ref.argumentNames;
    if (!argumentNames || argumentNames.length === 0) {
      return null;
    }

    const compatibleByNames = signatures.find(
      (signature) =>
        this.acceptsArity(signature, argumentNames.length, keywordCount) &&
        this.parameterNamesMatch(argumentNames.slice(0, Math.max(0, argumentNames.length - keywordCount)), signature)
    );

    if (compatibleByNames) {
      return null;
    }

    return {
      reference: ref,
      valid: false,
      severity: getRuleSeverity(config, 'code-snippet', 'warning'),
      message: `Function ${ref.value} example uses outdated parameter name(s): ${argumentNames.join(', ')}`,
      suggestion: `Current signature: ${ref.value}(${compatible.params.join(', ')})`,
      foundIn: signatures.map((signature) => signature.filePath),
    };
  }

  /** Custom extractors can set any value; an impossible count is treated as all-positional, the strictest reading. */
  private keywordArgumentCount(ref: Reference, arity: number): number {
    const count = ref.keywordArgumentCount;
    return count !== undefined && Number.isInteger(count) && count >= 0 && count <= arity ? count : 0;
  }

  private acceptsArity(signature: FunctionSignature, arity: number, keywordCount: number): boolean {
    return this.arityDistance(signature, arity, keywordCount) === 0;
  }

  /** How many arguments a call must add or remove to fit the signature; 0 means it fits. */
  private arityDistance(signature: FunctionSignature, arity: number, keywordCount: number): number {
    const maxArity = signature.restIndex === undefined && signature.keywordRestIndex === undefined ? signature.params.length : Infinity;
    return Math.max(signature.requiredParams - arity, arity - maxArity, arity - keywordCount - this.maxPositional(signature), 0);
  }

  private maxPositional(signature: FunctionSignature): number {
    return signature.restIndex === undefined ? (signature.keywordRestIndex ?? signature.params.length) : Infinity;
  }

  private parameterNamesMatch(argumentNames: string[], signature: FunctionSignature): boolean {
    const positionalCount = signature.restIndex ?? signature.keywordRestIndex ?? signature.params.length;
    return argumentNames.slice(0, positionalCount).every((name, index) => name === signature.params[index]);
  }

  // Exposed for testing / integration
  getFunctionSignatures(): Map<string, FunctionSignature[]> | null {
    return this.functionSignatures;
  }

  getInterfaceKeys(): Map<string, Set<string>> | null {
    return this.interfaceKeys;
  }
}
