/**
 * A deliberately small WebGPU gate. It never loads a model, calls browser AI
 * features, or changes a Logseq setting. The command-palette action makes this
 * safe to run in the AI Sandbox before the optional model runtime is installed.
 */

import { errorMessage } from '../../../../core/src/shared/errors.ts';
import { isRecord } from '../../../../core/src/shared/guards.ts';

const MAX_DETAIL_CHARS = 1_000;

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

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isDesiredFeature(value: string): value is DesiredWebGpuFeature {
  return (DESIRED_WEBGPU_FEATURES as readonly string[]).includes(value);
}

const PROBE_STATUSES: readonly unknown[] = ['available', 'unavailable', 'error'] satisfies GpuProbe['status'][];

function isDesiredFeatureList(value: unknown): boolean {
  return isStringList(value) && value.every(isDesiredFeature) && new Set(value).size === value.length;
}

function isLimits(value: unknown): boolean {
  return (
    isRecord(value) &&
    Object.values(value).every((limit) => typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 0)
  );
}

function isDetail(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_DETAIL_CHARS;
}

/** A worker reply is data too: validate it before the panel formats it. */
export function isGpuProbe(value: unknown): value is GpuProbe {
  return (
    isRecord(value) &&
    PROBE_STATUSES.includes(value.status) &&
    isStringList(value.features) &&
    isDesiredFeatureList(value.desiredFeatures) &&
    isDesiredFeatureList(value.missingFeatures) &&
    isLimits(value.limits) &&
    isDetail(value.detail)
  );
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

function unavailableProbe(detail: string): GpuProbe {
  return {
    status: 'unavailable',
    features: [],
    desiredFeatures: [...DESIRED_WEBGPU_FEATURES],
    missingFeatures: [...DESIRED_WEBGPU_FEATURES],
    limits: {},
    detail,
  };
}

function availableProbe(adapter: WebGpuAdapterLike): GpuProbe {
  const named = Array.from(adapter.features ?? []).filter((feature): feature is string => typeof feature === 'string');
  const features = [...new Set(named)].sort();
  const missingFeatures = DESIRED_WEBGPU_FEATURES.filter((feature) => !features.includes(feature));
  return {
    status: 'available',
    features,
    desiredFeatures: [...DESIRED_WEBGPU_FEATURES],
    missingFeatures,
    limits: numericLimits(adapter.limits),
    detail:
      missingFeatures.length === 0
        ? 'WebGPU adapter is ready for the optional local-model track.'
        : 'WebGPU adapter is available; some optional acceleration features are absent.',
  };
}

/**
 * Requests an adapter only. Requesting an adapter is the host-compatibility
 * check; device allocation and inference remain separate, user-approved work.
 */
export async function probeWebGpu(source: GpuNavigatorLike | undefined = runtimeNavigator()): Promise<GpuProbe> {
  const gpu = source?.gpu;

  if (!gpu || typeof gpu.requestAdapter !== 'function') {
    return unavailableProbe('WebGPU is not exposed in this plugin context.');
  }

  try {
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    return adapter ? availableProbe(adapter) : unavailableProbe('WebGPU did not provide an adapter.');
  } catch (error) {
    const message = errorMessage(error, '').trim();
    return {
      ...unavailableProbe(`WebGPU adapter probe failed: ${message === '' ? 'unknown adapter error' : message}`),
      status: 'error',
    };
  }
}

export function formatGpuProbe(probe: GpuProbe): string {
  if (probe.status === 'available') {
    const suffix =
      probe.missingFeatures.length === 0
        ? 'all preferred features found'
        : `missing: ${probe.missingFeatures.join(', ')}`;
    return `Logseq AI GPU readiness: available (${suffix}).`;
  }

  return `Logseq AI GPU readiness: ${probe.detail}`;
}
