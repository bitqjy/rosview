import type { Time } from '@/core/types/ros';

export interface RawImageMessage {
  encoding: string;
  width: number;
  height: number;
  step?: number;
  is_bigendian?: boolean;
  data: Uint8Array;
}

export interface CompressedImageMessage {
  format: string;
  data: Uint8Array;
}

export interface FfmpegPacketImageMessage {
  encoding: string;
  width: number;
  height: number;
  pts?: number | bigint;
  flags?: number;
  is_bigendian?: boolean;
  data: Uint8Array;
}

export interface ImageSurfaceStatus {
  phase: 'idle' | 'decoding' | 'ready' | 'error';
  width?: number;
  height?: number;
  encoding?: string;
  receiveTime?: Time;
  message?: string;
}

function isSharedArrayBufferBacked(data: Uint8Array): boolean {
  return typeof globalThis.SharedArrayBuffer !== 'undefined' && data.buffer instanceof globalThis.SharedArrayBuffer;
}

export function snapshotBytes(data: unknown): Uint8Array<ArrayBuffer> | null {
  if (!(data instanceof Uint8Array)) {
    return null;
  }
  if (
    !isSharedArrayBufferBacked(data) &&
    data.byteOffset === 0 &&
    data.byteLength === data.buffer.byteLength
  ) {
    return data as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(new ArrayBuffer(data.byteLength));
  copy.set(data);
  return copy;
}

export function prepareImageWorkerBytes(data: unknown): { data: Uint8Array; transfer: Transferable[] } | null {
  if (!(data instanceof Uint8Array)) {
    return null;
  }
  // Always hand the render worker an owned ArrayBuffer. SAB-backed views may
  // point into the playback ring, whose slot can be reused before the worker's
  // postMessage is processed.
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return { data: copy, transfer: [copy.buffer] };
}

export function isCompressedImageMessage(message: unknown): message is CompressedImageMessage {
  return Boolean(
    message &&
      typeof message === 'object' &&
      'format' in message &&
      'data' in message &&
      (message as { data?: unknown }).data instanceof Uint8Array,
  );
}

export function isFfmpegPacketImageMessage(message: unknown): message is FfmpegPacketImageMessage {
  if (!message || typeof message !== 'object') {
    return false;
  }
  const candidate = message as {
    encoding?: unknown;
    width?: unknown;
    height?: unknown;
    pts?: unknown;
    flags?: unknown;
    data?: unknown;
  };
  return Boolean(
    typeof candidate.encoding === 'string' &&
      typeof candidate.width === 'number' &&
      typeof candidate.height === 'number' &&
      (typeof candidate.pts === 'number' || typeof candidate.pts === 'bigint') &&
      typeof candidate.flags === 'number' &&
      candidate.data instanceof Uint8Array &&
      isVideoCompressedKind(getCompressedKind(candidate.encoding)),
  );
}

export function isRawImageMessage(message: unknown): message is RawImageMessage {
  if (isFfmpegPacketImageMessage(message)) {
    return false;
  }
  return Boolean(
    message &&
      typeof message === 'object' &&
      'encoding' in message &&
      'width' in message &&
      'height' in message &&
      'data' in message &&
      (message as { data?: unknown }).data instanceof Uint8Array,
  );
}

/** ROS image_transport / CompressedImage.format tokens we can feed to Blob + createImageBitmap */
export type CompressedImageKind =
  | 'jpeg'
  | 'png'
  | 'webp'
  | 'gif'
  | 'avif'
  | 'bmp'
  | 'h264'
  | 'hevc'
  | null;

export type VideoCompressedImageKind = Extract<CompressedImageKind, 'h264' | 'hevc'>;

const COMPRESSED_KIND_RE = /\b(jpeg|jpg|png|webp|gif|avif|bmp|h264|x264|avc1|hevc|h265|x265|hvc1|hev1|hevc_vaapi)\b/i;

/**
 * Classify image_transport compressed formats for decode routing.
 * Handles `rgb8; jpeg compressed bgr8`, `image/png`, `h264`, `hevc;nv12;bgr8;rgb8`, etc.
 */
export function getCompressedKind(format: string): CompressedImageKind {
  const lower = format.trim().toLowerCase();
  if (/\b(h264|x264|avc1)\b/i.test(lower)) {
    return 'h264';
  }
  if (/\b(hevc|h265|x265|hvc1|hev1|hevc_vaapi)\b/i.test(lower)) {
    return 'hevc';
  }
  const m = format.match(COMPRESSED_KIND_RE);
  if (!m || !m[1]) {
    return null;
  }
  const token = m[1].toLowerCase();
  if (token === 'jpg' || token === 'jpeg') {
    return 'jpeg';
  }
  if (token === 'png' || token === 'webp' || token === 'gif' || token === 'avif' || token === 'bmp') {
    return token;
  }
  if (token === 'h264' || token === 'x264' || token === 'avc1') {
    return 'h264';
  }
  if (token === 'hevc' || token === 'h265' || token === 'x265' || token === 'hvc1' || token === 'hev1' || token === 'hevc_vaapi') {
    return 'hevc';
  }
  return null;
}

export function isVideoCompressedKind(kind: CompressedImageKind): kind is VideoCompressedImageKind {
  return kind === 'h264' || kind === 'hevc';
}

export function normalizeCompressedMime(format: string): string {
  const kind = getCompressedKind(format);
  if (kind === 'jpeg') {
    return 'image/jpeg';
  }
  if (kind === 'png' || kind === 'webp' || kind === 'gif' || kind === 'avif' || kind === 'bmp') {
    return `image/${kind}`;
  }
  if (kind === 'h264') {
    return 'video/h264';
  }
  if (kind === 'hevc') {
    return 'video/hevc';
  }

  const firstToken = format
    .split(';')[0]
    ?.trim()
    .split(/\s+/)[0]
    ?.toLowerCase();

  if (!firstToken) {
    return 'image/jpeg';
  }
  if (firstToken.startsWith('image/')) {
    return firstToken;
  }
  if (firstToken === 'jpg') {
    return 'image/jpeg';
  }
  // Unknown tokens (e.g. `bgr8` mislabeled on CompressedImage): many bags still carry JPEG bytes.
  return 'image/jpeg';
}

/**
 * Whether a topic schema is ROS `sensor_msgs/Image` (raw), not `CompressedImage`.
 * Used by settings UI so raw/depth controls appear from topic metadata, not only after a frame arrives.
 */
export function isRawImageTopicSchema(schemaName: string): boolean {
  const trimmed = schemaName.trim();
  if (!trimmed) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (lower.includes('compressedimage')) {
    return false;
  }
  return /(^|\/)sensor_msgs\/(msg\/)?image$/i.test(trimmed);
}
