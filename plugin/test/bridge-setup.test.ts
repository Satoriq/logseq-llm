import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bridgeSetupCommands, bridgeSetupPlatform } from '../src/app/bridge-setup.ts';

test('bridge setup commands use the installed plugin resource path on macOS', () => {
  const commands = bridgeSetupCommands(
    (resource) => `file:///Users/Alice/Logseq%20AI/plugin/${resource}`,
    'MacIntel',
  );
  assert.equal(commands.platform, 'macos');
  assert.equal(commands.terminal, 'Terminal');
  assert.equal(commands.install, "bash '/Users/Alice/Logseq AI/plugin/scripts/install-macos.sh'");
  assert.equal(commands.uninstall, "bash '/Users/Alice/Logseq AI/plugin/scripts/uninstall-macos.sh'");
});

test('bridge setup commands quote Windows paths for PowerShell', () => {
  const commands = bridgeSetupCommands(
    (resource) => `file:///C:/Users/Alice%20O%27Brien/Logseq%20AI/plugin/${resource}`,
    'Win32',
  );
  assert.equal(commands.platform, 'windows');
  assert.equal(commands.install, "powershell -NoProfile -ExecutionPolicy Bypass -File 'C:\\Users\\Alice O''Brien\\Logseq AI\\plugin\\scripts\\install-windows.ps1'");
  assert.equal(commands.uninstall, "powershell -NoProfile -ExecutionPolicy Bypass -File 'C:\\Users\\Alice O''Brien\\Logseq AI\\plugin\\scripts\\uninstall-windows.ps1'");
});

test('bridge setup labels common host platforms', () => {
  assert.equal(bridgeSetupPlatform('Linux x86_64'), 'linux');
  assert.equal(bridgeSetupPlatform('', 'Mozilla/5.0 (X11; Linux x86_64)'), 'linux');
  assert.equal(bridgeSetupPlatform('UnknownOS'), 'unknown');
});
