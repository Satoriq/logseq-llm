import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { BRIDGE_VERSION } from '../../core/src/contracts/bridge-version.ts';
import { isPairingSecret, parsePairingRequest } from '../../core/src/contracts/bridge-pairing.ts';
import { BRIDGE_SERVICE_LIMIT, BRIDGE_SERVICE_TEXT } from '../src/app/bridge-service/bridge-service-constants.ts';
import { anyFileExists, fileExists, findDesktopApi, loginServiceFiles } from '../src/app/bridge-service/desktop-api.ts';
import { BridgeService } from '../src/app/bridge-service/index.ts';
import { createPairingSecret } from '../src/app/bridge-service/pairing-secret.ts';
import type { BridgeServiceOptions } from '../src/app/bridge-service/types.ts';

const APPS = {
  setup: '/plugin/scripts/logseq-ai-setup.app',
  uninstall: '/plugin/scripts/logseq-ai-uninstall.app',
  resultFile: '/plugin/bridge/setup-result.txt',
};
const FILES = { pairingFile: '/plugin/bridge/pairing-request.json', apps: APPS };
const SETUP_COMMAND = { platform: 'macos', terminal: 'Terminal', text: "bash '/plugin/install'" } as const;
const TOKEN = 'fixture-token';

/** A pretend computer: opening an app installs or removes the Bridge, and it needs three polls for that. */
class FakeComputer {
  isInstalled = false;
  isOn = false;
  hasToken = false;
  readonly events: string[] = [];
  readonly files = new Map<string, string>();
  readonly secrets = new Set<string>();
  #pendingPolls = 0;
  #finish: () => void = () => undefined;

  get options(): BridgeServiceOptions {
    return {
      files: FILES,
      setupCommand: SETUP_COMMAND,
      copyCommand: async () => void this.events.push('copied'),
      openApp: async (path) => this.#openApp(path),
      writeFile: (path, text) => void this.files.set(path, text),
      readResult: async () => {
        this.#pendingPolls -= 1;
        if (this.#pendingPolls === 0) this.#finish();
        return this.files.get(APPS.resultFile) ?? '';
      },
      isInstalled: async () => this.isInstalled,
      probe: async () => ({ state: this.isOn ? 'online' : 'offline', url: null }),
      report: async () =>
        this.hasToken ? { version: '1.0', agent: { ...AGENT, installed: this.isInstalled } } : 'refused',
      control: async (action) => {
        this.events.push(action);
        if (action === 'uninstall') Object.assign(this, { isInstalled: false, isOn: false });
        if (action === 'install') this.isInstalled = true;
      },
      requestToken: async (secret) => {
        this.secrets.add(secret);
        const request = parsePairingRequest(JSON.parse(this.files.get(FILES.pairingFile) ?? '{}'));
        const isKnown = request?.secretSha256 === createHash('sha256').update(secret).digest('hex');
        return this.isOn && isKnown ? TOKEN : null;
      },
      saveToken: (token) => {
        this.events.push(`saved ${token}`);
        this.hasToken = true;
      },
      notify: (message) => void this.events.push(message),
      onChanged: () => void this.events.push('changed'),
      wait: async () => undefined,
    };
  }

  #openApp(path: string): void {
    this.events.push(`open ${path}`);
    this.files.set(APPS.resultFile, 'started');
    this.#pendingPolls = 3;
    this.#finish = () => {
      this.isInstalled = path === APPS.setup;
      this.isOn = this.isInstalled;
      this.files.set(APPS.resultFile, 'ok');
    };
  }
}

const AGENT = {
  supported: true,
  installed: true,
  loaded: true,
  state: 'running',
  pid: 1,
  lastExit: null,
  bridgeHealthy: true,
};

test('the state decides the buttons: Install, then Turn on when it is off, then Reinstall when it is on', async () => {
  const mac = new FakeComputer();
  const service = new BridgeService(mac.options);
  const buttonsNow = async (): Promise<unknown> => {
    await service.refresh();
    return service.snapshot.actions;
  };
  assert.deepEqual(await buttonsNow(), ['install']);
  mac.isInstalled = true;
  assert.deepEqual(await buttonsNow(), ['turnOn', 'uninstall']);
  mac.isOn = true;
  assert.deepEqual(await buttonsNow(), ['connect', 'reinstall', 'uninstall']);
  mac.hasToken = true;
  assert.deepEqual(await buttonsNow(), ['reinstall', 'restart', 'uninstall']);
  mac.isInstalled = false;
  assert.deepEqual(await buttonsNow(), ['install'], 'a Bridge in a Terminal window is not installed');
});

test('Install opens the setup app once, then gets and saves the token', async () => {
  const mac = new FakeComputer();
  const service = new BridgeService(mac.options);
  await service.run('install');
  assert.deepEqual(mac.events, [
    `open ${APPS.setup}`,
    `saved ${TOKEN}`,
    BRIDGE_SERVICE_TEXT.finished.install,
    'changed',
  ]);
  assert.deepEqual(service.snapshot, {
    state: 'running',
    version: '1.0',
    isOutdated: false,
    actions: ['reinstall', 'restart', 'uninstall'],
    running: null,
    error: null,
  });
});

test('Reinstall does not spend its secret on the old Bridge, which stops during the installation', async () => {
  const mac = new FakeComputer();
  Object.assign(mac, { isInstalled: true, isOn: true, hasToken: true });
  const { requestToken, ...options } = mac.options;
  let asked = 0;
  const service = new BridgeService({
    ...options,
    requestToken: async (secret) => {
      asked += 1;
      assert.equal(mac.files.get(APPS.resultFile), 'ok', 'asked only after the app finished');
      return requestToken(secret);
    },
  });
  await service.run('reinstall');
  assert.equal(asked, 1);
  assert.equal(service.snapshot.state, 'running');
});

test('a running Bridge older than the plugin’s own is outdated until it is reinstalled', async () => {
  const mac = new FakeComputer();
  Object.assign(mac, { isInstalled: true, isOn: true, hasToken: true });
  let version = '0.1.0';
  const service = new BridgeService({ ...mac.options, report: async () => ({ version, agent: AGENT }) });
  await service.refresh();
  assert.equal(service.snapshot.isOutdated, true);
  version = BRIDGE_VERSION;
  await service.run('reinstall');
  assert.equal(service.snapshot.isOutdated, false);
});

test('Connect needs no app when the Bridge can pair, and sets an older Bridge up again', async () => {
  const mac = new FakeComputer();
  Object.assign(mac, { isInstalled: true, isOn: true });
  await new BridgeService(mac.options).run('connect');
  assert.equal(
    mac.events.some((event) => event.startsWith('open')),
    false,
  );

  const { requestToken, ...options } = mac.options;
  let asked = 0;
  const old = new BridgeService({
    ...options,
    requestToken: async (secret) => ((asked += 1) === 1 ? null : requestToken(secret)),
  });
  await old.run('connect');
  assert.equal(mac.events.filter((event) => event === `open ${APPS.setup}`).length, 1);
  assert.equal(old.snapshot.error, null);
});

test('Uninstall opens only the uninstall app and leaves the token alone', async () => {
  const mac = new FakeComputer();
  Object.assign(mac, { isInstalled: true, isOn: true, hasToken: true });
  const service = new BridgeService(mac.options);
  await service.run('uninstall');
  assert.deepEqual(mac.events, [`open ${APPS.uninstall}`, BRIDGE_SERVICE_TEXT.finished.uninstall, 'changed']);
  assert.equal(service.snapshot.state, 'missing');
  assert.equal(mac.files.has(FILES.pairingFile), false);
});

test('Restart asks the Bridge itself and reports one that does not come back', async () => {
  const mac = new FakeComputer();
  Object.assign(mac, { isInstalled: true, isOn: true, hasToken: true });
  const service = new BridgeService(mac.options);
  await service.run('restart');
  assert.deepEqual(mac.events, ['restart', BRIDGE_SERVICE_TEXT.finished.restart, 'changed']);

  mac.isOn = false;
  await service.run('restart');
  assert.match(service.snapshot.error ?? '', /did not answer/);
  assert.equal(service.snapshot.state, 'stopped');
});

test('a second click during an action is ignored', async () => {
  const mac = new FakeComputer();
  const service = new BridgeService(mac.options);
  await Promise.all([service.run('install'), service.run('install'), service.run('uninstall')]);
  assert.equal(mac.events.filter((event) => event.startsWith('open')).length, 1);
});

test('an app that cannot open, never starts, fails or hangs is reported, and no token is saved', async () => {
  const cases: [Partial<BridgeServiceOptions>, RegExp][] = [
    [{ openApp: async () => Promise.reject(new Error('no such app')) }, /no such app/],
    [{ openApp: async () => undefined }, /did not start/],
    [{ readResult: async () => 'failed' }, /setup\.log/],
    [{ readResult: async () => 'started' }, /in time/],
    [
      {
        writeFile: () => {
          throw new Error('EACCES');
        },
      },
      /EACCES/,
    ],
  ];
  for (const [overrides, expected] of cases) {
    const mac = new FakeComputer();
    const service = new BridgeService({ ...mac.options, ...overrides });
    await service.run('install');
    assert.match(service.snapshot.error ?? '', expected);
    assert.equal(service.snapshot.running, null);
    assert.equal(mac.hasToken, false);
    assert.deepEqual(service.snapshot.actions, ['install', 'command'], 'the copied command is always left');
  }
});

test('only the hash of a new secret reaches the disk', async () => {
  const mac = new FakeComputer();
  const service = new BridgeService(mac.options);
  await service.run('install');
  await service.run('reinstall');
  assert.equal(mac.secrets.size, 2);
  const onDisk = [...mac.files.values()].join('\n');
  for (const secret of mac.secrets) assert.equal(onDisk.includes(secret), false);

  const secrets = Array.from({ length: 200 }, createPairingSecret);
  assert.equal(new Set(secrets).size, secrets.length);
  assert.equal(secrets.every(isPairingSecret), true);
  assert.equal(
    secrets.every((secret) => secret.length > BRIDGE_SERVICE_LIMIT.secretBytes),
    true,
  );
});

test('the buttons need all of Logseq’s desktop functions', () => {
  const apis = {
    openPath: async () => undefined,
    writeFileBytes: () => undefined,
    doAction: async () => null,
  };
  assert.ok(findDesktopApi({ apis }));
  for (const name of Object.keys(apis))
    assert.equal(findDesktopApi({ apis: { ...apis, [name]: undefined } }), undefined);
  for (const logseqWindow of [undefined, null, {}, { apis: null }]) {
    assert.equal(findDesktopApi(logseqWindow), undefined);
  }
});

test('the login files are looked up in the home folder Logseq reports', async () => {
  const windowWith = (dotConfigRoot: unknown): unknown => ({ LSPluginCore: { options: { dotConfigRoot } } });
  const file = '/Users/Alice/Library/LaunchAgents/local.logseq-ai.bridge.plist';
  assert.deepEqual(loginServiceFiles(windowWith('/Users/Alice/.logseq'), 'macos'), [file]);
  assert.deepEqual(loginServiceFiles(windowWith('/home/alice/.logseq'), 'linux'), [
    '/home/alice/.config/systemd/user/logseq-ai-bridge.service',
    '/home/alice/.config/autostart/logseq-ai-bridge.desktop',
  ]);
  const startup = 'C:/Users/Alice/AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup/logseq-ai-bridge.cmd';
  for (const root of ['C:/Users/Alice/.logseq', 'C:\\Users\\Alice\\.logseq']) {
    assert.deepEqual(loginServiceFiles(windowWith(root), 'windows'), [startup]);
  }

  for (const root of [undefined, '', '/.logseq', '/Users/Alice/other']) {
    assert.deepEqual(loginServiceFiles(windowWith(root), 'macos'), []);
  }

  const apiAnswering = (doAction: () => Promise<unknown>) => ({
    openPath: async () => undefined,
    writeFileBytes: () => undefined,
    doAction,
  });
  assert.equal(
    await fileExists(
      apiAnswering(async () => '{"size":1}'),
      file,
    ),
    true,
  );
  assert.equal(
    await fileExists(
      apiAnswering(async () => null),
      file,
    ),
    false,
  );
  assert.equal(
    await fileExists(
      apiAnswering(async () => Promise.reject(new Error('ENOENT'))),
      file,
    ),
    false,
  );
  const onlyAutostart = { ...apiAnswering(async () => null) };
  onlyAutostart.doAction = async (...[action]: unknown[]) => (String(action).endsWith('.desktop') ? '{}' : null);
  assert.equal(await anyFileExists(onlyAutostart, ['/a.service', '/b.desktop']), true);
  assert.equal(await anyFileExists(onlyAutostart, []), false);
});

/** On Linux every opened program is a question for the user, so it must stay rare. */
function linuxService(linux: FakeComputer, overrides: Partial<BridgeServiceOptions> = {}): BridgeService {
  return new BridgeService({
    ...linux.options,
    setupCommand: { ...SETUP_COMMAND, platform: 'linux' },
    ...overrides,
  });
}

test('Linux: Install, Turn on and Uninstall work without a running Bridge', async () => {
  const linux = new FakeComputer();
  const service = linuxService(linux);
  await service.refresh();
  assert.deepEqual(service.snapshot.actions, ['install']);
  await service.run('install');
  assert.equal(service.snapshot.state, 'running');

  linux.isOn = false;
  await service.refresh();
  assert.deepEqual(service.snapshot.actions, ['turnOn', 'uninstall']);
  await service.run('uninstall');
  assert.equal(service.snapshot.state, 'missing');
  assert.deepEqual(
    linux.events.filter((event) => event.startsWith('open')),
    [`open ${APPS.setup}`, `open ${APPS.uninstall}`],
  );
});

test('Linux: a setup that never starts offers the command, and can no longer start late', async () => {
  const linux = new FakeComputer();
  const service = linuxService(linux, { openApp: async () => undefined });
  await service.refresh();
  await service.run('install');
  assert.match(service.snapshot.error ?? '', /did not start/);
  assert.deepEqual(service.snapshot.actions, ['install', 'command']);
  assert.equal(linux.files.get(APPS.resultFile), 'failed');
});

test('Copy setup command connects by itself once the user has run it', async () => {
  const linux = new FakeComputer();
  let polls = 0;
  const { requestToken } = linux.options;
  const service = linuxService(linux, {
    requestToken: async (secret) => {
      polls += 1;
      if (polls === 5) Object.assign(linux, { isInstalled: true, isOn: true });
      return requestToken(secret);
    },
  });
  await service.run('command');
  assert.deepEqual(linux.events, ['copied', `saved ${TOKEN}`, BRIDGE_SERVICE_TEXT.finished.command, 'changed']);
  assert.equal(service.snapshot.state, 'running');
  assert.equal(linux.secrets.size, 1);
});

test('the command waits for the new Bridge while an old one still answers', async () => {
  const linux = new FakeComputer();
  Object.assign(linux, { isInstalled: true, isOn: true });
  let version = '0.1.0';
  let waits = 0;
  const service = linuxService(linux, {
    report: async () => (linux.hasToken ? { version, agent: AGENT } : 'refused'),
    wait: async () => {
      waits += 1;
      if (waits === 4) version = BRIDGE_VERSION;
    },
  });
  await service.run('command');
  assert.equal(waits, 4);
  assert.equal(service.snapshot.isOutdated, false);
  assert.equal(service.snapshot.error, null);
});

test('waiting for the command can be stopped, and ends by itself without a Bridge', async () => {
  const linux = new FakeComputer();
  let waits = 0;
  const service: BridgeService = linuxService(linux, {
    wait: async () => {
      waits += 1;
      if (waits === 3) service.cancel();
    },
  });
  await service.run('command');
  assert.equal(service.snapshot.error, null);
  assert.deepEqual(linux.events, ['copied', 'changed'], 'no success is reported');

  const impatient = linuxService(linux);
  await impatient.run('command');
  assert.match(impatient.snapshot.error ?? '', /no Bridge answered/);
  assert.equal(impatient.snapshot.running, null);
});

test('Linux: a running Bridge reinstalls, restarts and uninstalls itself', async () => {
  const linux = new FakeComputer();
  Object.assign(linux, { isInstalled: true, isOn: true, hasToken: true });
  const service = linuxService(linux);
  await service.refresh();
  for (const action of ['reinstall', 'restart', 'uninstall'] as const) await service.run(action);
  assert.deepEqual(
    linux.events.filter((event) => ['install', 'restart', 'uninstall'].includes(event)),
    ['install', 'restart', 'uninstall'],
  );
  assert.equal(service.snapshot.state, 'missing');
  assert.equal(
    linux.events.some((event) => event.startsWith('open')),
    false,
  );
});

test('Linux: a Bridge too old to reinstall itself leaves the command', async () => {
  const linux = new FakeComputer();
  Object.assign(linux, { isInstalled: true, isOn: true, hasToken: true });
  const service = linuxService(linux, { control: async () => Promise.reject(new Error('macOS only')) });
  await service.refresh();
  await service.run('reinstall');
  assert.match(service.snapshot.error ?? '', /macOS only/);
  assert.deepEqual(service.snapshot.actions, ['reinstall', 'restart', 'uninstall', 'command']);
});

function autoComputer(platform: 'linux' | 'macos' | 'windows' = 'macos') {
  const computer = new FakeComputer();
  const options: BridgeServiceOptions = {
    ...computer.options,
    setupCommand: { ...SETUP_COMMAND, platform },
    files: { ...FILES, apps: { ...APPS, start: '/plugin/start' } },
    probe: async () => ({ state: computer.isOn ? 'online' : 'offline', url: 'http://127.0.0.1:47615' }),
    openApp: async (path) => {
      assert.equal(path, '/plugin/start');
      if (platform === 'linux') assert.equal(computer.files.get(APPS.resultFile), 'start-requested');
      computer.events.push('start');
      computer.isOn = true;
    },
  };
  return { computer, options };
}
for (const platform of ['linux', 'macos', 'windows'] as const) {
  test(platform + ' starts once and pairs without installing a login service', async () => {
    const { computer, options } = autoComputer(platform);
    const service = new BridgeService(options);
    const signal = new AbortController().signal;
    await Promise.all([service.startAutomatically(signal), service.startAutomatically(signal)]);
    await service.startAutomatically(signal);
    assert.deepEqual(computer.events, ['start', 'saved ' + TOKEN, 'changed']);
    assert.equal(computer.isInstalled, false);
    assert.equal(service.snapshot.state, 'manual');
    if (platform === 'linux') assert.equal(computer.files.get(APPS.resultFile), 'start-ended');
  });
}
test('startup leaves existing servers, stopped services and custom endpoints alone', async () => {
  for (const scenario of ['online', 'installed', 'custom', 'unloaded']) {
    const { computer, options } = autoComputer();
    const controller = new AbortController();
    if (scenario === 'online') computer.isOn = true;
    if (scenario === 'installed') computer.isInstalled = true;
    if (scenario === 'custom') options.probe = async () => ({ state: 'offline', url: 'http://127.0.0.1:12345' });
    if (scenario === 'unloaded') controller.abort();
    await new BridgeService(options).startAutomatically(controller.signal);
    assert.deepEqual(computer.events, []);
    assert.equal(computer.files.size, 0);
  }
});
test('startup keeps valid tokens and offers manual fallback when launching is blocked', async () => {
  const { computer, options } = autoComputer();
  computer.hasToken = true;
  const service = new BridgeService(options);
  await service.startAutomatically(new AbortController().signal);
  assert.equal(computer.secrets.size, 0);
  computer.isOn = false;
  options.openApp = async () => {
    throw new Error('blocked');
  };
  await service.startAutomatically(new AbortController().signal);
  assert.match(service.snapshot.error ?? '', /Automatic startup failed/);
  assert.deepEqual(service.snapshot.actions, ['install', 'command']);
});
