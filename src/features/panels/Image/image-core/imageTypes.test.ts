import { describe, expect, it } from 'vitest';
import {
  getCompressedKind,
  isFfmpegPacketImageMessage,
  isRawImageTopicSchema,
  isVideoCompressedKind,
  normalizeCompressedMime,
  prepareImageWorkerBytes,
  snapshotBytes,
} from './imageTypes';

describe('snapshotBytes', () => {
  it('reuses a stable full-span Uint8Array', () => {
    const input = new Uint8Array([1, 2, 3]);
    expect(snapshotBytes(input)).toBe(input);
  });

  it('copies SharedArrayBuffer-backed views', () => {
    const shared = new SharedArrayBuffer(4);
    const input = new Uint8Array(shared);
    input.set([4, 5, 6, 7]);

    const snapshot = snapshotBytes(input);

    expect(snapshot).not.toBeNull();
    expect(snapshot).not.toBe(input);
    expect(Array.from(snapshot!)).toEqual([4, 5, 6, 7]);

    input[0] = 9;
    expect(Array.from(snapshot!)).toEqual([4, 5, 6, 7]);
  });

  it('copies sliced views to avoid retaining oversized buffers', () => {
    const input = new Uint8Array(new ArrayBuffer(8), 2, 3);
    input.set([7, 8, 9]);

    const snapshot = snapshotBytes(input);

    expect(snapshot).not.toBeNull();
    expect(snapshot).not.toBe(input);
    expect(Array.from(snapshot!)).toEqual([7, 8, 9]);
  });
});

describe('isRawImageTopicSchema', () => {
  it('accepts ROS 1/2 raw Image schemas', () => {
    expect(isRawImageTopicSchema('sensor_msgs/msg/Image')).toBe(true);
    expect(isRawImageTopicSchema('sensor_msgs/Image')).toBe(true);
  });

  it('rejects CompressedImage', () => {
    expect(isRawImageTopicSchema('sensor_msgs/msg/CompressedImage')).toBe(false);
    expect(isRawImageTopicSchema('sensor_msgs/CompressedImage')).toBe(false);
  });

  it('rejects unrelated types', () => {
    expect(isRawImageTopicSchema('')).toBe(false);
    expect(isRawImageTopicSchema('sensor_msgs/msg/CameraInfo')).toBe(false);
  });
});

describe('normalizeCompressedMime', () => {
  it('falls back to JPEG for raw-style format tokens on CompressedImage', () => {
    expect(getCompressedKind('bgr8')).toBeNull();
    expect(normalizeCompressedMime('bgr8')).toBe('image/jpeg');
    expect(normalizeCompressedMime('rgb8')).toBe('image/jpeg');
  });

  it('still recognizes explicit codec hints in compound format strings', () => {
    expect(normalizeCompressedMime('rgb8; jpeg compressed bgr8')).toBe('image/jpeg');
    expect(normalizeCompressedMime('image/png')).toBe('image/png');
  });

  it('recognizes video codec hints used by ffmpeg_image_transport packets', () => {
    expect(getCompressedKind('h265')).toBe('hevc');
    expect(getCompressedKind('hevc;nv12;bgr8;rgb8')).toBe('hevc');
    expect(getCompressedKind('hvc1.1.6.L120.B0')).toBe('hevc');
    expect(getCompressedKind('avc1.4D4020')).toBe('h264');
    expect(isVideoCompressedKind(getCompressedKind('hevc;nv12'))).toBe(true);
    expect(normalizeCompressedMime('hevc;nv12')).toBe('video/hevc');
  });
});

describe('isFfmpegPacketImageMessage', () => {
  it('accepts FFMPEGPacket HEVC image payloads', () => {
    expect(
      isFfmpegPacketImageMessage({
        encoding: 'hevc;nv12;bgr8;rgb8',
        width: 848,
        height: 480,
        pts: 0n,
        flags: 1,
        is_bigendian: false,
        data: new Uint8Array([0, 0, 0, 1]),
      }),
    ).toBe(true);
  });

  it('rejects raw image messages with non-video encodings', () => {
    expect(
      isFfmpegPacketImageMessage({
        encoding: 'rgb8',
        width: 2,
        height: 2,
        step: 6,
        data: new Uint8Array(12),
      }),
    ).toBe(false);
  });
});

describe('prepareImageWorkerBytes', () => {
  it('copies SharedArrayBuffer-backed views before crossing into the render worker', () => {
    const shared = new SharedArrayBuffer(4);
    const input = new Uint8Array(shared);
    input.set([1, 2, 3, 4]);

    const prepared = prepareImageWorkerBytes(input);

    expect(prepared).not.toBeNull();
    expect(prepared!.data).not.toBe(input);
    expect(prepared!.data.buffer).not.toBe(shared);
    expect(prepared!.transfer).toEqual([prepared!.data.buffer]);
    expect(Array.from(prepared!.data)).toEqual([1, 2, 3, 4]);

    input[0] = 9;
    expect(prepared!.data[0]).toBe(1);
  });

  it('copies full ArrayBuffer-backed views so worker transfer cannot detach source messages', () => {
    const input = new Uint8Array([1, 2, 3]);

    const prepared = prepareImageWorkerBytes(input);

    expect(prepared).not.toBeNull();
    expect(prepared!.data).not.toBe(input);
    expect(prepared!.data.buffer).not.toBe(input.buffer);
    expect(prepared!.transfer).toEqual([prepared!.data.buffer]);
    expect(Array.from(prepared!.data)).toEqual([1, 2, 3]);
  });

  it('copies sliced ArrayBuffer-backed views into a compact transfer buffer', () => {
    const input = new Uint8Array(new ArrayBuffer(8), 2, 3);
    input.set([7, 8, 9]);

    const prepared = prepareImageWorkerBytes(input);

    expect(prepared).not.toBeNull();
    expect(prepared!.data).not.toBe(input);
    expect(prepared!.data.byteOffset).toBe(0);
    expect(prepared!.data.byteLength).toBe(3);
    expect(prepared!.transfer).toEqual([prepared!.data.buffer]);
    expect(Array.from(prepared!.data)).toEqual([7, 8, 9]);
  });
});
