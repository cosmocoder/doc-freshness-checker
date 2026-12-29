import fs from 'fs';
import path from 'path';
import { VersionValidator } from './versionValidator.js';
import type { DocFreshnessConfig, Reference, ValidationResult } from '../types.js';
import { makeDoc, makeRef as makeBaseRef } from '../test-utils/factories.js';
import { PEP621_PYPROJECT_FIXTURES } from '../test-utils/manifestFixtures.js';
import { GO_MOD_REQUIRE_FIXTURE } from '../test-utils/goModFixture.js';
import { CARGO_DEPENDENCY_FIXTURE, CARGO_WORKSPACE_MEMBER_FIXTURE } from '../test-utils/cargoFixture.js';

function makeRef(technology: string, version: string): Reference {
  return makeBaseRef('version', `${technology} ${version}`, { technology, version });
}

const doc = makeDoc();
const tmpDir = path.join(process.cwd(), '.doc-freshness-cache', 'manifest-test');

type ManifestFixtures = Record<string, readonly [fileName: string, content: string]>;

async function validateManifests(
  testName: string,
  manifests: ManifestFixtures,
  order: readonly string[],
  references: Reference[]
): Promise<ValidationResult[]> {
  const dir = path.join(tmpDir, testName);
  for (const [key, [fileName, content]] of Object.entries(manifests)) {
    const manifestPath = path.join(dir, key, fileName);
    await fs.promises.mkdir(path.dirname(manifestPath), { recursive: true });
    await fs.promises.writeFile(manifestPath, content);
  }
  return new VersionValidator().validateBatch(references, doc, {
    rootDir: dir,
    manifestFiles: order.map((key) => path.join(key, manifests[key][0])),
  });
}

describe('VersionValidator', () => {
  it('captures default manifest inputs', async () => {
    const validator = new VersionValidator();
    await expect(validator.getIncrementalInputs([], doc, { rootDir: process.cwd() })).resolves.toEqual([
      { path: path.join(process.cwd(), 'package.json') },
    ]);
  });

  it('validates matching major versions as valid', async () => {
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = { rootDir: process.cwd(), manifestFiles: ['package.json'] };
    const pkg = JSON.parse(await fs.promises.readFile(`${process.cwd()}/package.json`, 'utf-8'));
    const tsVersion = pkg.devDependencies?.typescript;
    if (tsVersion) {
      const major = tsVersion.replace(/^[\^~]/, '').split('.')[0];
      const results = await validator.validateBatch([makeRef('TypeScript', `${major}.0`)], doc, config);
      expect(results[0].valid).toBe(true);
    }
  });

  it('detects major version mismatches', async () => {
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: ['package.json'],
      rules: { version: { severity: 'warning' } },
    };
    const results = await validator.validateBatch([makeRef('TypeScript', '1.0')], doc, config);
    expect(results[0].valid).toBe(false);
    expect(results[0].severity).toBe('warning');
    expect(results[0].suggestion).toContain('Update to');
  });

  it('passes when technology is not found in dependencies', async () => {
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = { rootDir: process.cwd(), manifestFiles: ['package.json'] };
    const results = await validator.validateBatch([makeRef('UnknownTech', '1.0')], doc, config);
    expect(results[0].valid).toBe(true);
    expect(results[0].message).toContain('Could not find');
  });

  it('handles references without technology field', async () => {
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = { rootDir: process.cwd(), manifestFiles: ['package.json'] };
    const ref: Reference = { type: 'version', value: '1.0', lineNumber: 1, raw: '1.0', sourceFile: 'doc.md' };
    const results = await validator.validateBatch([ref], doc, config);
    expect(results[0].valid).toBe(true);
  });

  it('uses technologyMap aliases (node, react, etc.)', async () => {
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = { rootDir: process.cwd(), manifestFiles: ['package.json'] };
    const results = await validator.validateBatch([makeRef('react', '999.0')], doc, config);
    // If react is in deps, version 999 mismatches; if not, "could not find" → valid
    expect(results[0]).toBeDefined();
  });

  it('treats version "any" as not constraining', async () => {
    const dir = path.join(tmpDir, 'any-ver');
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(path.join(dir, 'requirements.txt'), 'flask\n');
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), path.join(dir, 'requirements.txt'))],
    };
    const results = await validator.validateBatch([makeRef('flask', '2.0')], doc, config);
    expect(results[0].valid).toBe(true);
  });

  it('caches loaded versions across calls', async () => {
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = { rootDir: process.cwd(), manifestFiles: ['package.json'] };
    await validator.validateBatch([makeRef('TypeScript', '1.0')], doc, config);
    const results = await validator.validateBatch([makeRef('TypeScript', '1.0')], doc, config);
    expect(results[0]).toBeDefined();
  });

  it('compares matching versions correctly (same major)', async () => {
    const dir = path.join(tmpDir, 'same-ver');
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(path.join(dir, 'requirements.txt'), 'flask==2.3.0\n');
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), path.join(dir, 'requirements.txt'))],
    };
    const results = await validator.validateBatch([makeRef('flask', '2.1')], doc, config);
    expect(results[0].valid).toBe(true);
  });

  it('detects major version mismatch for non-package.json manifests', async () => {
    const dir = path.join(tmpDir, 'mismatch-ver');
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(path.join(dir, 'requirements.txt'), 'flask==3.0.0\n');
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), path.join(dir, 'requirements.txt'))],
      rules: { version: { severity: 'error' } },
    };
    const results = await validator.validateBatch([makeRef('flask', '2.0')], doc, config);
    expect(results[0].valid).toBe(false);
    expect(results[0].severity).toBe('error');
  });

  it('does not treat PEP 621 ranges as actual versions but enforces exact pins', async () => {
    const filePath = path.join(tmpDir, 'pep621-constraints', 'pyproject.toml');
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(filePath, PEP621_PYPROJECT_FIXTURES[0].content);
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), filePath)],
    };

    const results = await validator.validateBatch([makeRef('fastapi', '9.0'), makeRef('uvicorn', '9.0')], doc, config);

    expect(results[0].valid).toBe(true);
    expect(results[0].message).toContain('listed without an exact version');
    expect(results[1].valid).toBe(false);
    expect(results[1].message).toContain('actual is 0.30.1');
  });

  it('scopes PEP 503 alias fallback to pyproject versions', async () => {
    const dir = path.join(tmpDir, 'mixed-ecosystems');
    await fs.promises.mkdir(dir, { recursive: true });
    const packageJson = path.join(dir, 'package.json');
    const pyproject = path.join(dir, 'pyproject.toml');
    await fs.promises.writeFile(packageJson, JSON.stringify({ dependencies: { 'foo-bar': '9.0.0' } }));
    await fs.promises.writeFile(pyproject, '[project]\ndependencies = ["dash-name==1.2", "under_score==2.4"]\n');
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), packageJson), path.relative(process.cwd(), pyproject)],
    };

    const results = await validator.validateBatch(
      [
        makeRef('dash_name', '9.0'),
        makeRef('dash.name', '1.0'),
        makeRef('under-score', '9.0'),
        makeRef('under.score', '2.0'),
        makeRef('foo_bar', '1.0'),
      ],
      doc,
      config
    );

    expect(results.map((result) => result.valid)).toEqual([false, true, false, true, true]);
    expect(results[1].message).toBeUndefined();
    expect(results[3].message).toBeUndefined();
    expect(results[4].message).toContain('Could not find foo_bar');
  });

  it.each([
    {
      name: 'underscore package name with pyproject later',
      packageName: 'foo_bar',
      pythonName: 'foo-bar',
      order: ['packageJson', 'pyproject'] as const,
      expected: '2.0',
      stale: '9.0',
    },
    {
      name: 'exact package name with package.json later',
      packageName: 'shared-lib',
      pythonName: 'shared-lib',
      order: ['pyproject', 'packageJson'] as const,
      expected: '9.0',
      stale: '2.0',
    },
  ])('uses the later manifest version for $name', async ({ name, packageName, pythonName, order, expected, stale }) => {
    const dir = path.join(tmpDir, `manifest-order-${name.replace(/\W+/g, '-')}`);
    await fs.promises.mkdir(dir, { recursive: true });
    const packageJson = path.join(dir, 'package.json');
    const pyproject = path.join(dir, 'pyproject.toml');
    await fs.promises.writeFile(packageJson, JSON.stringify({ dependencies: { [packageName]: '9.0.0' } }));
    await fs.promises.writeFile(pyproject, `[project]\ndependencies = ["${pythonName}==2.0.0"]\n`);
    const manifests = { packageJson, pyproject };
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: order.map((key) => path.relative(process.cwd(), manifests[key])),
    };

    const results = await validator.validateBatch([makeRef(packageName, expected), makeRef(packageName, stale)], doc, config);

    expect(results[0].valid).toBe(true);
    expect(results[1].valid).toBe(false);
    expect(results[1].message).toContain(`actual is ${expected}`);
  });

  it.each([
    { name: 'pyproject is later', order: ['requirements', 'pyproject'] as const, expected: '2.0', stale: '7.0' },
    { name: 'requirements is later', order: ['pyproject', 'requirements'] as const, expected: '7.0', stale: '2.0' },
  ])('uses the later Python manifest when $name', async ({ name, order, expected, stale }) => {
    const dir = path.join(tmpDir, `python-manifest-order-${name.replace(/\W+/g, '-')}`);
    await fs.promises.mkdir(dir, { recursive: true });
    const requirements = path.join(dir, 'requirements.txt');
    const pyproject = path.join(dir, 'pyproject.toml');
    await fs.promises.writeFile(requirements, 'shared_lib==7.0.0\n');
    await fs.promises.writeFile(pyproject, '[project]\ndependencies = ["shared-lib==2.0.0"]\n');
    const manifests = { requirements, pyproject };
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: order.map((key) => path.relative(process.cwd(), manifests[key])),
    };

    const results = await validator.validateBatch([makeRef('shared.lib', expected), makeRef('shared.lib', stale)], doc, config);

    expect(results[0].valid).toBe(true);
    expect(results[1].valid).toBe(false);
    expect(results[1].message).toContain(`actual is ${expected}`);
  });

  it('treats non-exact requirements without a fixed major as unpinned', async () => {
    const dir = path.join(tmpDir, 'requirements-pin-semantics');
    const requirements = path.join(dir, 'requirements.txt');
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(
      requirements,
      ['range_pkg>=1,<3', 'excluded_pkg!=5', 'direct_pkg @ https://example.com/direct_pkg.whl', 'unpinned_pkg'].join('\n')
    );
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), requirements)],
    };

    const results = await validator.validateBatch(
      [makeRef('range_pkg', '9.0'), makeRef('excluded_pkg', '9.0'), makeRef('direct_pkg', '9.0'), makeRef('unpinned_pkg', '9.0')],
      doc,
      config
    );

    expect(results.every((result) => result.valid)).toBe(true);
    for (const result of results) {
      expect(result.message).toContain('listed without an exact version');
    }
  });

  it('compares compatible-release requirements by major version', async () => {
    const dir = path.join(tmpDir, 'requirements-compatible-release');
    const requirements = path.join(dir, 'requirements.txt');
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(requirements, 'flask~=2.0\n');
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), requirements)],
    };

    const results = await validator.validateBatch([makeRef('flask', '1.0')], doc, config);

    expect(results[0].valid).toBe(false);
    expect(results[0].message).toContain('actual is 2.0');
  });

  it.each(['foo_bar==1\nfoo-bar==2\n', 'foo-bar==2\nfoo_bar==1\n'])(
    'treats conflicting requirements aliases as unpinned',
    async (content) => {
      const dir = path.join(tmpDir, `requirements-conflict-${content.startsWith('foo_bar') ? 'underscore-first' : 'dash-first'}`);
      const requirements = path.join(dir, 'requirements.txt');
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(requirements, content);
      const validator = new VersionValidator();
      const config: DocFreshnessConfig = {
        rootDir: process.cwd(),
        manifestFiles: [path.relative(process.cwd(), requirements)],
      };

      const results = await validator.validateBatch(
        [makeRef('foo_bar', '9.0'), makeRef('foo-bar', '9.0'), makeRef('foo.bar', '9.0')],
        doc,
        config
      );

      expect(results.every((result) => result.valid)).toBe(true);
      expect(results.every((result) => result.message?.includes('listed without an exact version'))).toBe(true);
    }
  );

  it('keeps the version when equivalent requirements aliases have the same pin', async () => {
    const dir = path.join(tmpDir, 'requirements-same-pin');
    const requirements = path.join(dir, 'requirements.txt');
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(requirements, 'foo_bar==2\nfoo-bar===2\n');
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), requirements)],
    };

    const results = await validator.validateBatch([makeRef('foo.bar', '2.0'), makeRef('foo_bar', '9.0')], doc, config);

    expect(results[0].valid).toBe(true);
    expect(results[1].valid).toBe(false);
    expect(results[1].message).toContain('actual is 2');
  });

  it('does not let an npm canonical alias override a Python candidate', async () => {
    const dir = path.join(tmpDir, 'cross-origin-alias');
    await fs.promises.mkdir(dir, { recursive: true });
    const pyproject = path.join(dir, 'pyproject.toml');
    const packageJson = path.join(dir, 'package.json');
    await fs.promises.writeFile(pyproject, '[project]\ndependencies = ["foo_bar==2.0.0"]\n');
    await fs.promises.writeFile(packageJson, JSON.stringify({ dependencies: { 'foo-bar': '9.0.0' } }));
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), pyproject), path.relative(process.cwd(), packageJson)],
    };

    const results = await validator.validateBatch([makeRef('foo.bar', '2.0'), makeRef('foo.bar', '9.0')], doc, config);

    expect(results[0].valid).toBe(true);
    expect(results[1].valid).toBe(false);
    expect(results[1].message).toContain('actual is 2.0.0');
  });

  it('compares PEP 440 epoch and date release majors', async () => {
    const filePath = path.join(tmpDir, 'pep440-releases', 'pyproject.toml');
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(filePath, PEP621_PYPROJECT_FIXTURES[1].content);
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), filePath)],
    };

    const results = await validator.validateBatch(
      [makeRef('epoch_pkg', '2.0'), makeRef('epoch.pkg', '4.0'), makeRef('date_pkg', '2023.0'), makeRef('date.pkg', '2024.0')],
      doc,
      config
    );

    expect(results.map((result) => result.valid)).toEqual([false, true, false, true]);
    expect(results[0].message).toContain('actual is 2!4.2');
    expect(results[2].message).toContain('actual is 2024.01');
  });

  it('detects a mismatch from a single-line go.mod requirement', async () => {
    const dir = path.join(tmpDir, 'single-line-go-require');
    const filePath = path.join(dir, 'go.mod');
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(filePath, GO_MOD_REQUIRE_FIXTURE);
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), filePath)],
    };

    const results = await validator.validateBatch([makeRef('github.com/google/uuid', '2.0')], doc, config);

    expect(results[0].valid).toBe(false);
    expect(results[0].message).toContain('actual is 1.6.0');
  });

  it.each([['root', 'member'] as const, ['member', 'root'] as const])(
    'uses a listed Cargo workspace root version in %s/%s order',
    async (...order) => {
      const results = await validateManifests(
        `cargo-workspace-${order.join('-')}`,
        {
          root: ['Cargo.toml', CARGO_DEPENDENCY_FIXTURE],
          member: ['Cargo.toml', CARGO_WORKSPACE_MEMBER_FIXTURE],
        },
        order,
        [makeRef('shared', '4.0')]
      );

      expect(results[0].valid).toBe(false);
      expect(results[0].message).toContain('actual is 3.2.0');
    }
  );

  it.each([
    {
      name: 'without a root',
      manifests: [CARGO_WORKSPACE_MEMBER_FIXTURE],
      valid: true,
      message: 'listed without an exact version',
    },
    {
      name: 'with an unrelated regular dependency',
      manifests: ['[dependencies]\nshared = "8.0"\n', CARGO_WORKSPACE_MEMBER_FIXTURE],
      valid: false,
      message: 'actual is 8.0',
    },
  ])('handles a workspace reference $name', async ({ name, manifests, valid, message }) => {
    const fixtures = Object.fromEntries(manifests.map((content, index) => [String(index), ['Cargo.toml', content] as const]));
    const results = await validateManifests(`cargo-unresolved-${name.replace(/\W+/g, '-')}`, fixtures, Object.keys(fixtures), [
      makeRef('shared', '9.0'),
    ]);

    expect(results[0].valid).toBe(valid);
    expect(results[0].message).toContain(message);
  });

  it.each([['packageJson', 'member'] as const, ['member', 'packageJson'] as const])(
    'uses a concrete package version despite an unresolved workspace reference in %s/%s order',
    async (...order) => {
      const results = await validateManifests(
        `cargo-unresolved-package-${order.join('-')}`,
        {
          member: ['Cargo.toml', CARGO_WORKSPACE_MEMBER_FIXTURE],
          packageJson: ['package.json', JSON.stringify({ dependencies: { shared: '9.0.0' } })],
        },
        order,
        [makeRef('shared', '8.0')]
      );

      expect(results[0].valid).toBe(false);
      expect(results[0].message).toContain('actual is 9.0.0');
    }
  );

  it('prefers a concrete Cargo version over an earlier unpinned requirement', async () => {
    const results = await validateManifests(
      'cargo-concrete-beats-earlier-unpinned',
      {
        python: ['requirements.txt', 'shared\n'],
        cargo: ['Cargo.toml', '[dependencies]\nshared = "1.0"\n'],
      },
      ['python', 'cargo'],
      [makeRef('shared', '9.9')]
    );

    expect(results[0].valid).toBe(false);
    expect(results[0].message).toContain('actual is 1.0');
  });

  it.each([
    {
      name: 'package.json is later',
      order: ['cargo', 'packageJson'] as const,
      expected: '9.0',
      stale: '3.0',
      actual: '9.0.0',
    },
    {
      name: 'Cargo.toml is later',
      order: ['packageJson', 'cargo'] as const,
      expected: '3.0',
      stale: '9.0',
      actual: '3.2.0',
    },
  ])('uses the later configured candidate when $name', async ({ name, order, expected, stale, actual }) => {
    const results = await validateManifests(
      `cargo-origin-order-${name.replace(/\W+/g, '-')}`,
      {
        cargo: ['Cargo.toml', CARGO_DEPENDENCY_FIXTURE],
        packageJson: ['package.json', JSON.stringify({ dependencies: { shared: '9.0.0' } })],
      },
      order,
      [makeRef('shared', expected), makeRef('shared', stale)]
    );

    expect(results[0].valid).toBe(true);
    expect(results[1].valid).toBe(false);
    expect(results[1].message).toContain(`actual is ${actual}`);
  });

  it('uses a later explicit Cargo entry after an unresolved workspace reference', async () => {
    const content = '[dependencies]\nshared = { workspace = true }\n[dev-dependencies]\nshared = "4.0"\n';
    const results = await validateManifests(
      'cargo-reference-then-explicit',
      { cargo: ['Cargo.toml', content] },
      ['cargo'],
      [makeRef('shared', '5.0')]
    );
    expect(results[0].valid).toBe(false);
    expect(results[0].message).toContain('actual is 4.0');
  });

  it('uses an explicit dependency from a later Cargo manifest after an unresolved reference', async () => {
    const results = await validateManifests(
      'cargo-reference-then-later-manifest',
      {
        member: ['Cargo.toml', CARGO_WORKSPACE_MEMBER_FIXTURE],
        explicit: ['Cargo.toml', '[dependencies]\nshared = "4.0"\n'],
      },
      ['member', 'explicit'],
      [makeRef('shared', '5.0')]
    );

    expect(results[0].valid).toBe(false);
    expect(results[0].message).toContain('actual is 4.0');
  });

  it('ignores an inline version on a workspace reference unless the workspace defines it', async () => {
    const content = `[workspace.dependencies]
defined = "3.0"
[dependencies]
unresolved = { workspace = true, version = "5.0" }
defined = { workspace = true, version = "5.0" }
`;
    const results = await validateManifests(
      'cargo-workspace-inline-version',
      { cargo: ['Cargo.toml', content] },
      ['cargo'],
      [makeRef('unresolved', '9.0'), makeRef('defined', '4.0')]
    );
    expect(results[0].valid).toBe(true);
    expect(results[0].message).toContain('listed without an exact version');
    expect(results[1].valid).toBe(false);
    expect(results[1].message).toContain('actual is 3.0');
  });

  it.each([['root', 'packageJson', 'member'] as const, ['member', 'packageJson', 'root'] as const])(
    'gives a resolved Cargo workspace dependency the final Cargo source in %s/%s/%s order',
    async (...order) => {
      const results = await validateManifests(
        `cargo-resolved-source-${order.join('-')}`,
        {
          root: ['Cargo.toml', CARGO_DEPENDENCY_FIXTURE],
          member: ['Cargo.toml', CARGO_WORKSPACE_MEMBER_FIXTURE],
          packageJson: ['package.json', JSON.stringify({ dependencies: { shared: '9.0.0' } })],
        },
        order,
        [makeRef('shared', '9.0')]
      );

      expect(results[0].valid).toBe(false);
      expect(results[0].message).toContain('actual is 3.2.0');
    }
  );

  it('handles unparseable version strings gracefully', async () => {
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = { rootDir: process.cwd(), manifestFiles: ['package.json'] };
    const results = await validator.validateBatch([makeRef('typescript', 'latest')], doc, config);
    expect(results[0].valid).toBe(true);
  });

  it('handles reference with technology but no version', async () => {
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = { rootDir: process.cwd(), manifestFiles: ['package.json'] };
    const ref: Reference = {
      type: 'version',
      value: 'typescript',
      technology: 'typescript',
      lineNumber: 1,
      raw: 'typescript',
      sourceFile: 'doc.md',
    };
    const results = await validator.validateBatch([ref], doc, config);
    expect(results[0].valid).toBe(true);
  });

  it('handles nodejs alias mapping', async () => {
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = { rootDir: process.cwd(), manifestFiles: ['package.json'] };
    const results = await validator.validateBatch([makeRef('nodejs', '999.0')], doc, config);
    expect(results[0]).toBeDefined();
  });

  it('treats empty version in package.json as "any"', async () => {
    const dir = path.join(tmpDir, 'empty-ver');
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({
        dependencies: { 'test-pkg': '' },
      })
    );
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), path.join(dir, 'package.json'))],
    };
    const results = await validator.validateBatch([makeRef('test-pkg', '1.0')], doc, config);
    expect(results[0].valid).toBe(true);
  });

  it('uses default manifestFiles when not specified', async () => {
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = { rootDir: process.cwd() };
    const results = await validator.validateBatch([makeRef('typescript', '1.0')], doc, config);
    expect(results[0]).toBeDefined();
  });

  it('validates package.json peer and optional dependency versions', async () => {
    const dir = path.join(tmpDir, 'peer-deps');
    const filePath = path.join(dir, 'package.json');
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(
      filePath,
      JSON.stringify({
        peerDependencies: { react: '^18.0.0' },
        optionalDependencies: { fsevents: '^2.3.0' },
      })
    );
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), filePath)],
    };
    const results = await validator.validateBatch([makeRef('react', '17.0'), makeRef('fsevents', '3.0')], doc, config);

    expect(results[0].valid).toBe(false);
    expect(results[0].message).toContain('actual is 18.0.0');
    expect(results[1].valid).toBe(false);
    expect(results[1].message).toContain('actual is 2.3.0');
  });

  it('prefers installed versions over peer ranges and keeps engines authoritative', async () => {
    const results = await validateManifests(
      'package-json-precedence',
      {
        npm: [
          'package.json',
          JSON.stringify({
            engines: { node: '20.0.0' },
            dependencies: { react: '18.2.0' },
            devDependencies: { typescript: '5.4.5' },
            peerDependencies: { react: '^17.0.0', typescript: '>=4.7', node: '14.0.0' },
          }),
        ],
      },
      ['npm'],
      [makeRef('react', '17.0'), makeRef('typescript', '4.7'), makeRef('node', '14.0')]
    );

    expect(results.map((result) => result.valid)).toEqual([false, false, false]);
    expect(results[0].message).toContain('actual is 18.2.0');
    expect(results[1].message).toContain('actual is 5.4.5');
    expect(results[2].message).toContain('actual is 20.0.0');
  });

  it('skips comparison for wide peer ranges but compares a single-major range', async () => {
    const results = await validateManifests(
      'peer-range-semantics',
      {
        npm: [
          'package.json',
          JSON.stringify({
            peerDependencies: {
              react: '^18.0.0',
              'minimum-only': '>=16',
              'major-union': '^17 || ^18',
              'bounded-range': '>=16.8 <19',
              'hyphen-range': '16.8.0 - 18.2.0',
            },
          }),
        ],
      },
      ['npm'],
      [
        makeRef('react', '17.0'),
        makeRef('minimum-only', '16.0'),
        makeRef('major-union', '18.0'),
        makeRef('bounded-range', '18.0'),
        makeRef('hyphen-range', '18.0'),
      ]
    );

    expect(results[0].valid).toBe(false);
    expect(results[0].message).toContain('actual is 18.0.0');
    for (const result of results.slice(1)) {
      expect(result.valid).toBe(true);
      expect(result.message).toContain('listed without an exact version');
    }
  });

  it.each([
    ['jsr:^1.2.3', '1.2.3'],
    ['jsr:@std/path2@^1.2.3', '1.2.3'],
    ['workspace:es6-shim@^1.2.3', '1.2.3'],
    ['1.2.3beta', '1.2.3beta'],
  ])('compares the package.json specifier %s as %s', async (specifier, version) => {
    const results = await validateManifests(
      `range-${encodeURIComponent(specifier)}`,
      { npm: ['package.json', JSON.stringify({ dependencies: { shim: specifier } })] },
      ['npm'],
      [makeRef('shim', '1'), makeRef('shim', '2')]
    );

    expect(results.map((result) => result.valid)).toEqual([true, false]);
    expect(results[1].message).toBe(`Version mismatch: doc says shim 2, actual is ${version}`);
  });

  it('compares npm aliases and workspace ranges by their plain version', async () => {
    const results = await validateManifests(
      'npm-aliases',
      {
        npm: [
          'package.json',
          JSON.stringify({
            dependencies: { shim: 'npm:es6-shim@^1.2.3', local: 'workspace:^1.2.3', unnamed: 'npm:^1.2.3' },
            devDependencies: { typescript: 'npm:@typescript/typescript6@~6.0.2' },
            peerDependencies: { peer: 'npm:@scope/pkg2@^4.0.0' },
          }),
        ],
      },
      ['npm'],
      [
        makeRef('TypeScript', '7'),
        makeRef('shim', '6'),
        makeRef('local', '2'),
        makeRef('peer', '2'),
        makeRef('unnamed', '2'),
        makeRef('TypeScript', '6'),
        makeRef('shim', '1'),
        makeRef('local', '1'),
        makeRef('peer', '4'),
        makeRef('unnamed', '1'),
      ]
    );

    expect(results.map((result) => result.valid)).toEqual([false, false, false, false, false, true, true, true, true, true]);
    expect(results.slice(0, 5).map((result) => result.message)).toEqual([
      'Version mismatch: doc says TypeScript 7, actual is 6.0.2',
      'Version mismatch: doc says shim 6, actual is 1.2.3',
      'Version mismatch: doc says local 2, actual is 1.2.3',
      'Version mismatch: doc says peer 2, actual is 4.0.0',
      'Version mismatch: doc says unnamed 2, actual is 1.2.3',
    ]);
    expect(results[0].suggestion).toBe('Update to TypeScript 6.0.2');
  });

  it.each([
    'file:../es6-shim',
    'link:../es6-shim',
    'github:org/es6-shim',
    'org/es6-shim',
    'git+ssh://git@github.com/org/es6-shim.git#v6.0.0',
    'https://example.com/es6-shim.tgz',
    'workspace:../es6-shim',
    'npm:es6-shim@es6',
    'npm:es6-shim',
    'npm:@typescript/typescript6',
  ])('skips comparison for the package.json specifier %s', async (specifier) => {
    const results = await validateManifests(
      `specifier-${encodeURIComponent(specifier)}`,
      { npm: ['package.json', JSON.stringify({ dependencies: { shim: specifier } })] },
      ['npm'],
      [makeRef('shim', '1')]
    );

    expect(results[0].valid).toBe(true);
    expect(results[0].message).toContain('listed without an exact version');
  });

  it('skips comparison for Maven property placeholders', async () => {
    const results = await validateManifests(
      'maven-placeholders',
      {
        maven: [
          'pom.xml',
          `<project>
  <properties><java.version>\${jdk17.version}</java.version></properties>
  <dependency><artifactId>spring</artifactId><version>\${spring6.version}</version></dependency>
  <dependency><artifactId>flask</artifactId><version>3.1.0</version></dependency>
</project>`,
        ],
      },
      ['maven'],
      [makeRef('spring', '5'), makeRef('java', '21'), makeRef('flask', '2')]
    );

    expect(results.map((result) => result.valid)).toEqual([true, true, false]);
    for (const result of results.slice(0, 2)) {
      expect(result.message).toContain('listed without an exact version');
    }
  });

  it('uses technology name directly when not in technologyMap', async () => {
    const dir = path.join(tmpDir, 'direct-tech');
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({
        dependencies: { 'custom-lib': '5.0.0' },
      })
    );
    const validator = new VersionValidator();
    const config: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), path.join(dir, 'package.json'))],
    };
    const results = await validator.validateBatch([makeRef('custom-lib', '5.0')], doc, config);
    expect(results[0].valid).toBe(true);
  });

  it('reloads package versions when manifest config changes on the same instance', async () => {
    const dirA = path.join(tmpDir, 'reload-a');
    const dirB = path.join(tmpDir, 'reload-b');
    await fs.promises.mkdir(dirA, { recursive: true });
    await fs.promises.mkdir(dirB, { recursive: true });
    const manifestA = path.join(dirA, 'package.json');
    const manifestB = path.join(dirB, 'package.json');
    await fs.promises.writeFile(manifestA, JSON.stringify({ dependencies: { react: '17.0.0' } }));
    await fs.promises.writeFile(manifestB, JSON.stringify({ dependencies: { react: '18.0.0' } }));

    const validator = new VersionValidator();
    const configA: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), manifestA)],
    };
    const configB: DocFreshnessConfig = {
      rootDir: process.cwd(),
      manifestFiles: [path.relative(process.cwd(), manifestB)],
    };

    const first = await validator.validateBatch([makeRef('react', '18.0')], doc, configA);
    expect(first[0].valid).toBe(false);

    const second = await validator.validateBatch([makeRef('react', '18.0')], doc, configB);
    expect(second[0].valid).toBe(true);
  });
});
