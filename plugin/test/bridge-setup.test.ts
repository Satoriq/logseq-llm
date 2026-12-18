import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bridgeSetupCommands, bridgeSetupPlatform, pluginResourceResolver } from '../src/app/bridge-setup.ts';

test('bridge setup commands use the installed plugin resource path on macOS', () => {
  const commands = bridgeSetupCommands((resource) => `file:///Users/Alice/Logseq%20AI/plugin/${resource}`, 'MacIntel');
  assert.equal(commands.platform, 'macos');
  assert.equal(commands.terminal, 'Terminal');
  assert.equal(commands.install, "bash '/Users/Alice/Logseq AI/plugin/scripts/install-macos.sh'");
  assert.equal(commands.uninstall, "bash '/Users/Alice/Logseq AI/plugin/scripts/uninstall-macos.sh'");
  assert.equal(
    commands.microphoneLauncher,
    "bash '/Users/Alice/Logseq AI/plugin/bridge/scripts/make-logseq-launcher-macos.sh'",
  );
  assert.deepEqual(commands.serviceFiles, {
    pairingFile: '/Users/Alice/Logseq AI/plugin/bridge/pairing-request.json',
    apps: {
      start: '/Users/Alice/Logseq AI/plugin/scripts/logseq-ai-start.app',
      setup: '/Users/Alice/Logseq AI/plugin/scripts/logseq-ai-setup.app',
      uninstall: '/Users/Alice/Logseq AI/plugin/scripts/logseq-ai-uninstall.app',
      resultFile: '/Users/Alice/Logseq AI/plugin/bridge/setup-result.txt',
    },
  });
});

test('Windows and Linux open their own setup programs, and neither gets the microphone launcher', () => {
  const windows = bridgeSetupCommands((resource) => `file:///C:/plugin/${resource}`, 'Win32');
  assert.deepEqual(windows.serviceFiles, {
    pairingFile: 'C:\\plugin\\bridge\\pairing-request.json',
    apps: {
      start: 'C:\\plugin\\scripts\\logseq-ai-start.cmd',
      setup: 'C:\\plugin\\scripts\\logseq-ai-setup.cmd',
      uninstall: 'C:\\plugin\\scripts\\logseq-ai-uninstall.cmd',
      resultFile: 'C:\\plugin\\bridge\\setup-result.txt',
    },
  });
  const linux = bridgeSetupCommands((resource) => `file:///plugin/${resource}`, 'Linux x86_64');
  assert.deepEqual(linux.serviceFiles, {
    pairingFile: '/plugin/bridge/pairing-request.json',
    apps: {
      start: '/plugin/scripts/logseq-ai-start.sh',
      setup: '/plugin/scripts/logseq-ai-setup.sh',
      uninstall: '/plugin/scripts/logseq-ai-uninstall.sh',
      resultFile: '/plugin/bridge/setup-result.txt',
    },
  });
  for (const { microphoneLauncher } of [windows, linux]) assert.equal(microphoneLauncher, undefined);
});

test('a Windows plugin folder is read with either slash, and every PowerShell quote in it is doubled', () => {
  const marketplace = (resource: string): string => `lsp://logseq.com/plugins/logseq-ai/${resource}`;
  for (const folder of ['C:\\Users\\Alice’s PC\\.logseq\\plugins\\ai', 'C:/Users/Alice’s PC/.logseq/plugins/ai']) {
    const { install } = bridgeSetupCommands(pluginResourceResolver(folder, marketplace), 'Win32');
    assert.equal(
      install,
      "powershell -NoProfile -ExecutionPolicy Bypass -File 'C:\\Users\\Alice’’s PC\\.logseq\\plugins\\ai\\scripts\\install-windows.ps1'",
    );
  }

  assert.equal(pluginResourceResolver('C:\\Users\\..\\x', marketplace), marketplace);
});

test('bridge setup commands quote Windows paths for PowerShell', () => {
  const commands = bridgeSetupCommands(
    (resource) => `file:///C:/Users/Alice%20O%27Brien/Logseq%20AI/plugin/${resource}`,
    'Win32',
  );
  assert.equal(commands.platform, 'windows');
  assert.equal(
    commands.install,
    "powershell -NoProfile -ExecutionPolicy Bypass -File 'C:\\Users\\Alice O''Brien\\Logseq AI\\plugin\\scripts\\install-windows.ps1'",
  );
  assert.equal(
    commands.uninstall,
    "powershell -NoProfile -ExecutionPolicy Bypass -File 'C:\\Users\\Alice O''Brien\\Logseq AI\\plugin\\scripts\\uninstall-windows.ps1'",
  );
});

test('bridge setup labels common host platforms', () => {
  assert.equal(bridgeSetupPlatform('Linux x86_64'), 'linux');
  assert.equal(bridgeSetupPlatform('', 'Mozilla/5.0 (X11; Linux x86_64)'), 'linux');
  assert.equal(bridgeSetupPlatform('UnknownOS'), 'unknown');
});

test('bridge setup commands read the plugin folder from the lsp:// URLs of Logseq 2.0', () => {
  const folder = encodeURIComponent('/Users/Alice/Logseq AI/plugin');
  const commands = bridgeSetupCommands((resource) => `lsp://logseq.com/external/${folder}/${resource}`, 'MacIntel');
  assert.equal(commands.install, "bash '/Users/Alice/Logseq AI/plugin/scripts/install-macos.sh'");
  assert.equal(commands.uninstall, "bash '/Users/Alice/Logseq AI/plugin/scripts/uninstall-macos.sh'");
  assert.equal(commands.reason, undefined);
});

test('bridge setup commands refuse a folder that is not a plain local path', () => {
  const unsafeResolvers = [
    (resource: string) => `lsp://example.com/external/${encodeURIComponent('/Users/Alice/plugin')}/${resource}`,
    (resource: string) => `lsp://logseq.com/external/${encodeURIComponent('/Users/Alice/../plugin')}/${resource}`,
    (resource: string) => `lsp://logseq.com/external/${encodeURIComponent('relative/plugin')}/${resource}`,
    (resource: string) => `lsp://logseq.com/external/${encodeURIComponent('/Users/Alice\nplugin')}/${resource}`,
    (resource: string) => `https://logseq.com/external/${encodeURIComponent('/Users/Alice/plugin')}/${resource}`,
  ];
  for (const resolveResource of unsafeResolvers) {
    const commands = bridgeSetupCommands(resolveResource, 'MacIntel');
    assert.equal(commands.install, null);
    assert.equal(commands.serviceFiles, undefined);
    assert.match(commands.reason ?? '', /local folder/);
  }
});

test('a Marketplace install takes its folder from the plugin’s base URL, not from its lsp:// files', () => {
  const marketplace = (resource: string): string => `lsp://logseq.com/plugins/logseq-ai/${resource}`;
  const folder = '/Users/Alice/.logseq/plugins/logseq ai#1%20';
  const commands = bridgeSetupCommands(pluginResourceResolver(`${folder}/`, marketplace), 'MacIntel');
  assert.equal(commands.install, `bash '${folder}/scripts/install-macos.sh'`);
  assert.equal(commands.serviceFiles?.apps?.setup, `${folder}/scripts/logseq-ai-setup.app`);

  for (const baseUrl of [
    undefined,
    '',
    '/Users/Alice/../x',
    'lsp://logseq.com/plugins/logseq-ai',
    'http://localhost:8080',
  ]) {
    assert.equal(pluginResourceResolver(baseUrl, marketplace), marketplace);
  }
});
