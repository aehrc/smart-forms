// Installs @aehrc/questionnaire-test-toolkit into a copy of this directory outside the repository,
// where nothing can resolve through workspace links, then type-checks and runs its tests.
//
//   node packages/questionnaire-test-toolkit/consumer-test/run.mjs --toolkit <source> --deps <source>
//
//   --toolkit workspace  pack packages/questionnaire-test-toolkit (build it first)
//   --toolkit 0.2.0      install that exact version from npm
//   --deps workspace     pack the renderer, sdc-populate and sdc-template-extract (build them first)
//                        and use those copies everywhere in the tree
//   --deps registry      install them from npm, as resolved from the toolkit's declared ranges
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const TOOLKIT = '@aehrc/questionnaire-test-toolkit';
const RENDERER = '@aehrc/smart-forms-renderer';
const REGISTRY = 'https://registry.npmjs.org/';

const { values: args } = parseArgs({
  options: { toolkit: { type: 'string' }, deps: { type: 'string' } }
});
const toolkitFromWorkspace = args.toolkit === 'workspace';
const depsFromWorkspace = args.deps === 'workspace';
if (
  !(toolkitFromWorkspace || /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(args.toolkit ?? '')) ||
  !(depsFromWorkspace || args.deps === 'registry')
) {
  console.error('Usage: run.mjs --toolkit <workspace|exact version> --deps <workspace|registry>');
  process.exit(2);
}

const fixtureDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(fixtureDir, '../../..');
const workDir = mkdtempSync(join(tmpdir(), 'toolkit-consumer-'));
const projectDir = join(workDir, 'project');
cpSync(fixtureDir, projectDir, { recursive: true });
console.log(`Consumer project: ${projectDir} (kept if a step fails)`);

function run(command, commandArgs, options) {
  console.log(`\n$ ${command} ${commandArgs.join(' ')}`);
  const result = spawnSync(command, commandArgs, { stdio: 'inherit', ...options });
  if (result.status !== 0) {
    console.error(`\nFailed (exit ${result.status}): ${command} ${commandArgs.join(' ')}`);
    process.exit(1);
  }
  return result;
}

// Package name -> install spec.
const specs = {};
const toPack = [
  ...(toolkitFromWorkspace ? ['questionnaire-test-toolkit'] : []),
  ...(depsFromWorkspace ? ['sdc-populate', 'sdc-template-extract', 'smart-forms-renderer'] : [])
];
if (toPack.length > 0) {
  const packed = run(
    'npm',
    [
      'pack',
      '--json',
      '--pack-destination',
      workDir,
      ...toPack.flatMap((p) => ['-w', `packages/${p}`])
    ],
    { cwd: repoRoot, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' }
  );
  for (const { name, filename } of JSON.parse(packed.stdout)) {
    specs[name] = `file:${join(workDir, filename)}`;
  }
}
if (!toolkitFromWorkspace) {
  specs[TOOLKIT] = args.toolkit;
}
if (!depsFromWorkspace) {
  // The renderer is a peer: install it within the range the toolkit declares.
  const peers = toolkitFromWorkspace
    ? JSON.parse(readFileSync(join(repoRoot, 'packages/questionnaire-test-toolkit/package.json')))
        .peerDependencies
    : JSON.parse(
        run('npm', ['view', `${TOOLKIT}@${args.toolkit}`, 'peerDependencies', '--json'], {
          stdio: ['ignore', 'pipe', 'inherit'],
          encoding: 'utf8'
        }).stdout
      );
  specs[RENDERER] = peers[RENDERER];
}

const packageJsonPath = join(projectDir, 'package.json');
const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
packageJson.devDependencies[TOOLKIT] = specs[TOOLKIT];
packageJson.devDependencies[RENDERER] = specs[RENDERER];
if (depsFromWorkspace) {
  // Use the packed copies wherever they appear in the tree, not only as direct dependencies.
  packageJson.overrides = Object.fromEntries(
    Object.entries(specs).filter(([name]) => name !== TOOLKIT)
  );
}
writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, 2) + '\n');

run('npm', ['install', '--no-audit', '--no-fund'], { cwd: projectDir });

// Every installed @aehrc package must come from the source asked for: a packed tarball for
// "workspace", the npm registry otherwise. A link, tarball, git or other URL in registry mode
// would hide #1586.
console.log('\nInstalled @aehrc packages:');
const lock = JSON.parse(readFileSync(join(projectDir, 'package-lock.json'), 'utf8'));
let wrongSource = false;
for (const [path, entry] of Object.entries(lock.packages)) {
  const name = path.split('node_modules/').at(-1);
  if (!path.includes('node_modules/') || !name.startsWith('@aehrc/')) continue;
  const fromWorkspace = name === TOOLKIT ? toolkitFromWorkspace : depsFromWorkspace;
  const resolved = entry.resolved ?? '';
  const source = entry.link
    ? 'link'
    : resolved.startsWith('file:')
      ? 'tarball'
      : resolved.startsWith(REGISTRY)
        ? 'registry'
        : `other: ${resolved || 'no resolved URL'}`;
  const ok = source === (fromWorkspace ? 'tarball' : 'registry');
  console.log(`  ${path} ${entry.version} (${source})${ok ? '' : ' <- unexpected source'}`);
  wrongSource ||= !ok;
}
if (wrongSource) {
  console.error('\nAn @aehrc package was installed from an unexpected source.');
  process.exit(1);
}

run('npm', ['run', 'typecheck'], { cwd: projectDir });
run('npm', ['test'], { cwd: projectDir });

// Every failure above exits early and keeps the project for inspection.
rmSync(workDir, { recursive: true, force: true });
