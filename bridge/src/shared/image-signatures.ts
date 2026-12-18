import type { ImageMediaType } from '../../../core/src/contracts/chat-records.ts';

const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const JPEG_SIGNATURE = Buffer.from('ffd8ff', 'hex');
const GIF_SIGNATURES = [Buffer.from('GIF87a'), Buffer.from('GIF89a')];
const RIFF_SIGNATURE = Buffer.from('RIFF');
const WEBP_SIGNATURE = Buffer.from('WEBP');
/** A WebP file is a RIFF container: its own signature follows the RIFF one and a 4-byte size. */
const WEBP_SIGNATURE_OFFSET = 8;

function hasSignature(bytes: Buffer, signature: Buffer, offset = 0): boolean {
  return bytes.subarray(offset, offset + signature.length).equals(signature);
}

/** The image type the bytes themselves show, whatever a file name or caller claims. */
export function imageTypeFromBytes(bytes: Buffer): ImageMediaType | null {
  if (hasSignature(bytes, PNG_SIGNATURE)) return 'image/png';
  if (hasSignature(bytes, JPEG_SIGNATURE)) return 'image/jpeg';
  if (GIF_SIGNATURES.some((signature) => hasSignature(bytes, signature))) return 'image/gif';

  if (hasSignature(bytes, RIFF_SIGNATURE) && hasSignature(bytes, WEBP_SIGNATURE, WEBP_SIGNATURE_OFFSET)) {
    return 'image/webp';
  }

  return null;
}
