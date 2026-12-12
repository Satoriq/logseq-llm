/** Commands that the plugin can show and copy, but never execute itself. */
export type BridgeSetupPlatform = 'macos' | 'windows' | 'linux' | 'unknown';

export type BridgeSetupCommands = {
  platform: BridgeSetupPlatform;
  terminal: string;
  install: string | null;
  uninstall: string | null;
  /** Shown when Logseq did not expose this plugin from a local file path. */
  reason?: string;
};

type ResourceResolver = (resource: string) => string;

const SCRIPT_BY_PLATFORM: Record<Exclude<BridgeSetupPlatform, 'unknown'>, { install: string; uninstall: string }> = {
  macos: { install: 'install-macos.sh', uninstall: 'uninstall-macos.sh' },
  windows: { install: 'install-windows.ps1', uninstall: 'uninstall-windows.ps1' },
  linux: { install: 'install-linux.sh', uninstall: 'uninstall-linux.sh' },
};

export function bridgeSetupPlatform(platform: string | undefined, userAgent = ''): BridgeSetupPlatform {
  const value = `${platform ?? ''} ${userAgent}`.toLowerCase();
  if (value.includes('win')) return 'windows';
  if (value.includes('mac') || value.includes('darwin')) return 'macos';
  if (value.includes('linux') || value.includes('x11')) return 'linux';
  return 'unknown';
}

function localPath(resourceUrl: string, platform: BridgeSetupPlatform): string | null {
  try {
    const url = new URL(resourceUrl);
    if (url.protocol !== 'file:') return null;
    let path = decodeURIComponent(url.pathname);
    if (platform === 'windows') {
      path = path.replace(/^\/([A-Za-z]:\/)/, '$1').replaceAll('/', '\\');
    }
    return path;
  } catch {
    return null;
  }
}

function posixQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\\"'\\\"'")}'`;
}

function powershellQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function commandFor(path: string, platform: Exclude<BridgeSetupPlatform, 'unknown'>): string {
  if (platform === 'windows') return `powershell -NoProfile -ExecutionPolicy Bypass -File ${powershellQuote(path)}`;
  return `bash ${posixQuote(path)}`;
}

/**
 * Builds a command from Logseq's own plugin-resource path. This is intentionally only text:
 * desktop plugins are not allowed to launch local processes themselves.
 */
export function bridgeSetupCommands(resolveResource: ResourceResolver, platformName?: string, userAgent?: string): BridgeSetupCommands {
  const platform = bridgeSetupPlatform(platformName, userAgent);
  if (platform === 'unknown') {
    return {
      platform,
      terminal: 'a terminal',
      install: null,
      uninstall: null,
      reason: 'This operating system is not supported by the bundled bridge installer yet.',
    };
  }
  const files = SCRIPT_BY_PLATFORM[platform];
  const installPath = localPath(resolveResource(`scripts/${files.install}`), platform);
  const uninstallPath = localPath(resolveResource(`scripts/${files.uninstall}`), platform);
  if (!installPath || !uninstallPath) {
    return {
      platform,
      terminal: platform === 'windows' ? 'PowerShell' : 'Terminal',
      install: null,
      uninstall: null,
      reason: 'Logseq did not expose this plugin as a local folder, so it cannot provide a safe absolute script path.',
    };
  }
  return {
    platform,
    terminal: platform === 'windows' ? 'PowerShell' : 'Terminal',
    install: commandFor(installPath, platform),
    uninstall: commandFor(uninstallPath, platform),
  };
}
