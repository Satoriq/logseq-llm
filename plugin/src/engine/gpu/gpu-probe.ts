/**
 * A deliberately small WebGPU gate. It never loads a model, calls browser AI
 * features, or changes a Logseq setting. The command-palette action makes this
 * safe to run in the AI Sandbox before the optional model runtime is installed.
 */

export const DESIRED_WEBGPU_FEATURES = [
  'shader-f16',
  'subgroups',
  'timestamp-query',
  'packed_4x8_integer_dot_product',
] as const;

export type DesiredWebGpuFeature = (typeof DESIRED_WEBGPU_FEATURES)[number];

export type WebGpuAdapterLike = {
  features?: Iterable<string>;
  limits?: Record<string, unknown>;
};

export type WebGpuApiLike = {
  requestAdapter(options?: { powerPreference?: 'low-power' | 'high-performance' }): Promise<WebGpuAdapterLike | null>;
};

export type GpuNavigatorLike = {
  gpu?: WebGpuApiLike;
};

export type GpuProbe = {
  status: 'available' | 'unavailable' | 'error';
  features: string[];
  desiredFeatures: DesiredWebGpuFeature[];
  missingFeatures: DesiredWebGpuFeature[];
  limits: Record<string, number>;
  detail: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isDesiredFeature(value: string): value is DesiredWebGpuFeature {
  return (DESIRED_WEBGPU_FEATURES as readonly string[]).includes(value);
}

/** A worker reply is data too: validate it before the panel formats it. */
export function isGpuProbe(value: unknown): value is GpuProbe {
  if (!isRecord(value) || (value.status !== 'available' && value.status !== 'unavailable' && value.status !== 'error')) return false;
  if (!isStringList(value.features) || !isStringList(value.desiredFeatures) || !isStringList(value.missingFeatures)) return false;
  if (!value.desiredFeatures.every(isDesiredFeature) || !value.missingFeatures.every(isDesiredFeature)) return false;
  if (new Set(value.desiredFeatures).size !== value.desiredFeatures.length || new Set(value.missingFeatures).size !== value.missingFeatures.length) return false;
  if (!isRecord(value.limits) || !Object.values(value.limits).every((limit) => typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 0)) return false;
  return typeof value.detail === 'string' && value.detail.trim() !== '' && value.detail.length <= 1000;
}

function runtimeNavigator(): GpuNavigatorLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  return navigator as unknown as GpuNavigatorLike;
}

function numericLimits(limits: Record<string, unknown> | undefined): Record<string, number> {
  const chosen = ['maxBufferSize', 'maxComputeWorkgroupStorageSize', 'maxComputeInvocationsPerWorkgroup'];
  const result: Record<string, number> = {};
  for (const name of chosen) {
    const value = limits?.[name];
    if (typeof value === 'number' && Number.isFinite(value)) result[name] = value;
  }
  return result;
}

function unavailable(detail: string): GpuProbe {
  return {
    status: 'unavailable',
    features: [],
    desiredFeatures: [...DESIRED_WEBGPU_FEATURES],
    missingFeatures: [...DESIRED_WEBGPU_FEATURES],
    limits: {},
    detail,
  };
}

/**
 * Requests an adapter only. Requesting an adapter is the host-compatibility
 * check; device allocation and inference remain separate, user-approved work.
 */
export async function probeWebGpu(source: GpuNavigatorLike | undefined = runtimeNavigator()): Promise<GpuProbe> {
  const gpu = source?.gpu;
  if (!gpu || typeof gpu.requestAdapter !== 'function') return unavailable('WebGPU is not exposed in this plugin context.');

  try {
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return unavailable('WebGPU did not provide an adapter.');
    const features = [...new Set(Array.from(adapter.features ?? []).filter((feature): feature is string => typeof feature === 'string'))].sort();
    const missingFeatures = DESIRED_WEBGPU_FEATURES.filter((feature) => !features.includes(feature));
    return {
      status: 'available',
      features,
      desiredFeatures: [...DESIRED_WEBGPU_FEATURES],
      missingFeatures,
      limits: numericLimits(adapter.limits),
      detail: missingFeatures.length === 0 ? 'WebGPU adapter is ready for the optional local-model track.' : 'WebGPU adapter is available; some optional acceleration features are absent.',
    };
  } catch (error) {
    const message = error instanceof Error && error.message.trim() !== '' ? error.message.trim() : 'unknown adapter error';
    return {
      ...unavailable('WebGPU adapter probe failed: ' + message),
      status: 'error',
    };
  }
}

export function formatGpuProbe(probe: GpuProbe): string {
  if (probe.status === 'available') {
    const suffix = probe.missingFeatures.length === 0 ? 'all preferred features found' : 'missing: ' + probe.missingFeatures.join(', ');
    return 'Logseq AI GPU readiness: available (' + suffix + ').';
  }
  return 'Logseq AI GPU readiness: ' + probe.detail;
}
