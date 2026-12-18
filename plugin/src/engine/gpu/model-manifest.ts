const SAFE_MODEL_ID = /^[A-Za-z0-9._/-]{1,200}$/;
const SAFE_REVISION = /^[A-Za-z0-9._-]{7,128}$/;

/**
 * Every future local model artifact must have an immutable revision, exact
 * byte length, and SHA-256 before it can be offered. Keeping this schema
 * separate prevents a URL or a mutable model tag from becoming an implicit
 * download instruction.
 */
export type LocalModelKind = 'embedding' | 'reranker' | 'chat';

export type LocalModelArtifact = {
  /** Relative to the model directory; never a URL or a path outside it. */
  path: string;
  /** Expected byte length of this one immutable file. */
  byteLength: number;
  /** SHA-256 of this one immutable file, encoded as 64 hexadecimal digits. */
  sha256: string;
};

export type LocalModelManifest = {
  id: string;
  kind: LocalModelKind;
  revision: string;
  localPath: string;
  /** Every file that the runtime may fetch below localPath. */
  artifacts: readonly LocalModelArtifact[];
};

const SHA256 = /^[a-f0-9]{64}$/i;
const MODEL_KINDS = new Set<LocalModelKind>(['embedding', 'reranker', 'chat']);
const SAFE_PATH = /^[A-Za-z0-9._/@+-]{1,200}$/;

function safeRelativePath(value: string, label: string, directory: boolean): void {
  if (
    typeof value !== 'string' ||
    !SAFE_PATH.test(value) ||
    value.startsWith('/') ||
    (value.endsWith('/') && !directory) ||
    value.includes('//') ||
    value.split('/').some((part) => part === '.' || part === '..')
  ) {
    throw new Error(`${label} must stay below the plugin model root`);
  }
}

export function validateLocalModelArtifact(artifact: LocalModelArtifact): LocalModelArtifact {
  if (!artifact || typeof artifact !== 'object') throw new Error('local model artifact must be an object');

  safeRelativePath(artifact.path, 'local model artifact path', false);

  if (!Number.isSafeInteger(artifact.byteLength) || artifact.byteLength <= 0) {
    throw new Error('local model artifact byte length must be a positive safe integer');
  }

  if (typeof artifact.sha256 !== 'string' || !SHA256.test(artifact.sha256)) {
    throw new Error('local model artifact SHA-256 must be exactly 64 hexadecimal characters');
  }

  return artifact;
}

function validateModelIdentity(manifest: LocalModelManifest): void {
  if (typeof manifest.id !== 'string' || !SAFE_MODEL_ID.test(manifest.id)) throw new Error('invalid local model id');
  if (!MODEL_KINDS.has(manifest.kind)) throw new Error('invalid local model kind');

  if (typeof manifest.revision !== 'string' || !SAFE_REVISION.test(manifest.revision)) {
    throw new Error('local model revision must be immutable');
  }
}

function validateArtifacts(artifacts: readonly LocalModelArtifact[]): void {
  if (!Array.isArray(artifacts) || artifacts.length === 0) {
    throw new Error('local model manifest needs at least one pinned artifact');
  }

  const paths = new Set<string>();

  for (const artifact of artifacts as readonly LocalModelArtifact[]) {
    validateLocalModelArtifact(artifact);
    if (paths.has(artifact.path)) throw new Error('local model artifact paths must be unique');

    paths.add(artifact.path);
  }
}

export function validateLocalModelManifest(manifest: LocalModelManifest): LocalModelManifest {
  if (!manifest || typeof manifest !== 'object') throw new Error('local model manifest must be an object');

  validateModelIdentity(manifest);
  safeRelativePath(manifest.localPath, 'local model path', true);
  validateArtifacts(manifest.artifacts);
  return manifest;
}
