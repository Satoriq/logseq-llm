/**
 * Makes the exact ZIP that Logseq Marketplace downloads from a GitHub release.
 *
 * We package an explicit allow-list rather than the whole repository: the shipped plugin needs
 * its built bundle, its staged Bridge runtime, and its user-invoked setup scripts—never source
 * tests, node_modules, local logs, or a developer's data files.
 */
import { createHash } from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);
const scriptsDirectory = dirname(fileURLToPath(import.meta.url));
const pluginDirectory = resolve(scriptsDirectory, '..');
const repositoryDirectory = resolve(pluginDirectory, '..');
const releaseDirectory = resolve(pluginDirectory, 'release');
const packageDirectory = resolve(releaseDirectory, 'package');
/** The ZIP keeps file modes, and Logseq keeps them when it unpacks a Marketplace install. */
const EXECUTABLE_BITS = 0o111;
const APPS = [
  { folder: 'scripts/logseq-ai-start.app', executable: 'start-bridge' },
  { folder: 'scripts/logseq-ai-setup.app', executable: 'setup-bridge' },
  { folder: 'scripts/logseq-ai-uninstall.app', executable: 'uninstall-bridge' },
];
const APP_EXECUTABLES = APPS.map(({ folder, executable }) => `${folder}/Contents/MacOS/${executable}`);
/** Beside the two scripts a user runs: what those share, and what the panel's buttons open. */
const WINDOWS_SUPPORT = [
  'lib.ps1',
  'bridge.ps1',
  'run-in-background.ps1',
  'logseq-ai-start.cmd',
  'start-bridge.ps1',
  'logseq-ai-setup.cmd',
  'logseq-ai-uninstall.cmd',
];
/** What the panel's buttons open on Linux, through a link. */
const LINUX_SUPPORT = ['logseq-ai-start.sh', 'logseq-ai-setup.sh', 'logseq-ai-uninstall.sh'];
/** What the panel and the two apps leave beside a Bridge that was set up from this checkout. */
const SETUP_LEFTOVERS = ['bridge/pairing-request.json', 'bridge/setup-result.txt'];
const checkOnly = process.argv.includes('--check');
const previewPath = 'plugin/test/ui/visual.spec.ts-snapshots/dark-rail-empty-chromium-darwin.png';

const packageJson = JSON.parse(await readFile(resolve(pluginDirectory, 'package.json'), 'utf8'));
const manifest = JSON.parse(await readFile(resolve(repositoryDirectory, 'marketplace', 'manifest.json'), 'utf8'));

function fail(message) {
  throw new Error(`release package: ${message}`);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function expect(value, message) {
  if (!value) fail(message);
}

async function fileExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function requireFiles(root, paths) {
  for (const relativePath of paths) {
    if (!(await fileExists(resolve(root, relativePath)))) fail(`missing required file: ${relativePath}`);
  }
}

function validateMetadata() {
  expect(isRecord(packageJson), 'package.json must be an object');
  expect(
    typeof packageJson.name === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(packageJson.name),
    'package name must be lowercase with hyphens',
  );
  expect(
    typeof packageJson.version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(packageJson.version),
    'version must be valid SemVer',
  );
  expect(packageJson.main === 'index.html', 'main must point to index.html');
  expect(isRecord(packageJson.logseq), 'missing logseq metadata');
  expect(packageJson.logseq.id === packageJson.name, 'logseq.id must match package name');
  expect(packageJson.logseq.effect === true, 'effect must stay true: the panel intentionally uses Logseq host UI');
  expect(
    packageJson.logseq.supportsDB === true && packageJson.logseq.supportsDBOnly === true,
    'the package must declare DB-only support',
  );
  expect(
    packageJson.repository?.url === 'https://github.com/Satoriq/logseq-llm.git',
    'repository URL is not the public source repository',
  );

  expect(isRecord(manifest), 'marketplace/manifest.json must be an object');
  expect(manifest.repo === 'Satoriq/logseq-llm', 'marketplace manifest repo does not match package repository');
  expect(manifest.effect === true, 'marketplace manifest must disclose effect mode');
  expect(
    manifest.supportsDB === true && manifest.supportsDBOnly === true,
    'marketplace manifest must declare DB-only support',
  );
  expect(manifest.web === false, 'marketplace manifest must not advertise unsupported web usage');

  const tag = process.env.GITHUB_REF_NAME;
  if (tag?.startsWith('v'))
    expect(tag === `v${packageJson.version}`, `tag ${tag} does not match package version ${packageJson.version}`);
}

async function validateInputs() {
  validateMetadata();
  await requireFiles(repositoryDirectory, ['README.md', 'LICENSE', 'marketplace/manifest.json', previewPath]);
  await requireFiles(pluginDirectory, [
    'index.html',
    'package.json',
    'icon.svg',
    'build/index.js',
    'bridge/bin/logseq-ai-bridge.ts',
    'core/src/contracts/graph-port.ts',
    'scripts/install-macos.sh',
    'scripts/bridge.sh',
    'scripts/run-in-background.sh',
    ...APP_EXECUTABLES,
    ...APPS.map(({ folder }) => `${folder}/Contents/Info.plist`),
    'scripts/uninstall-macos.sh',
    'scripts/install-linux.sh',
    'scripts/uninstall-linux.sh',
    'scripts/install-windows.ps1',
    'scripts/uninstall-windows.ps1',
    ...[...WINDOWS_SUPPORT, ...LINUX_SUPPORT].map((file) => `scripts/${file}`),
    'bridge/scripts/make-logseq-launcher-macos.sh',
  ]);
  for (const executable of APP_EXECUTABLES) {
    const { mode } = await stat(resolve(pluginDirectory, executable));
    expect((mode & EXECUTABLE_BITS) === EXECUTABLE_BITS, `${executable} must be executable: macOS runs it`);
  }
}

function artifactName() {
  return `${packageJson.name}-${packageJson.version}.zip`;
}

async function createPackage() {
  await rm(releaseDirectory, { recursive: true, force: true });
  await mkdir(packageDirectory, { recursive: true });
  for (const file of ['index.html', 'package.json', 'icon.svg']) {
    await cp(resolve(pluginDirectory, file), resolve(packageDirectory, file));
  }
  const readme = await readFile(resolve(repositoryDirectory, 'README.md'), 'utf8');
  expect(readme.includes(previewPath), 'README must contain the Marketplace preview image');
  await writeFile(resolve(packageDirectory, 'README.md'), readme.replace(previewPath, 'preview.png'));
  await cp(resolve(repositoryDirectory, previewPath), resolve(packageDirectory, 'preview.png'));
  await cp(resolve(repositoryDirectory, 'LICENSE'), resolve(packageDirectory, 'LICENSE'));
  for (const directory of ['build', 'bridge', 'core']) {
    await cp(resolve(pluginDirectory, directory), resolve(packageDirectory, directory), { recursive: true });
  }
  await mkdir(resolve(packageDirectory, 'scripts'), { recursive: true });
  for (const script of [
    'README.md',
    'lib.sh',
    'install-macos.sh',
    'bridge.sh',
    'run-in-background.sh',
    'logseq-ai-start.app',
    'logseq-ai-setup.app',
    'logseq-ai-uninstall.app',
    'uninstall-macos.sh',
    'install-linux.sh',
    'uninstall-linux.sh',
    'install-windows.ps1',
    'uninstall-windows.ps1',
    ...WINDOWS_SUPPORT,
    ...LINUX_SUPPORT,
  ]) {
    await cp(resolve(scriptsDirectory, script), resolve(packageDirectory, 'scripts', script), { recursive: true });
  }

  const artifact = resolve(releaseDirectory, artifactName());
  await execFile('zip', ['-X', '-q', '-r', artifact, '.'], { cwd: packageDirectory });
  const entries = (await execFile('unzip', ['-Z1', artifact])).stdout.split('\n').filter(Boolean);
  for (const required of [
    'index.html',
    'package.json',
    'README.md',
    'LICENSE',
    'icon.svg',
    'preview.png',
    'build/index.js',
    'bridge/bin/logseq-ai-bridge.ts',
    'core/src/contracts/graph-port.ts',
    ...APP_EXECUTABLES,
  ]) {
    expect(entries.includes(required), `release ZIP is missing ${required}`);
  }
  expect(
    !entries.some(
      (entry) =>
        entry.includes('node_modules/') ||
        entry.includes('/test/') ||
        entry.startsWith('test/') ||
        entry.endsWith('.DS_Store') ||
        entry === 'scripts/package-release.mjs' ||
        entry === 'scripts/stage-bridge.mjs' ||
        SETUP_LEFTOVERS.includes(entry),
    ),
    'release ZIP contains development-only files',
  );

  const hash = createHash('sha256')
    .update(await readFile(artifact))
    .digest('hex');
  const checksum = resolve(releaseDirectory, `${artifactName()}.sha256`);
  await writeFile(checksum, `${hash}  ${artifactName()}\n`);
  process.stdout.write(`Created ${artifact}\nCreated ${checksum}\n`);
}

await validateInputs();
if (checkOnly) {
  process.stdout.write('Release metadata and staged runtime are valid.\n');
} else {
  await createPackage();
}
