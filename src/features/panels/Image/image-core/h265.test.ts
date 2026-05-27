import { describe, expect, it } from 'vitest';
import { getH265ChunkType, scanH265NalTypes } from './h265';

describe('h265 nal parsing', () => {
  it('detects VPS and IDR NAL units in Annex B packets', () => {
    const chunk = new Uint8Array([
      0, 0, 0, 1, 0x40, 0x01,
      0, 0, 1, 0x26, 0x01,
    ]);

    expect(scanH265NalTypes(chunk)).toEqual([32, 19]);
    expect(getH265ChunkType(chunk)).toBe('key');
  });

  it('detects delta slices', () => {
    const chunk = new Uint8Array([0, 0, 1, 0x02, 0x01]);

    expect(scanH265NalTypes(chunk)).toEqual([1]);
    expect(getH265ChunkType(chunk)).toBe('delta');
  });

  it('honors ffmpeg key packet flags', () => {
    expect(getH265ChunkType(new Uint8Array([0x02, 0x01]), 1)).toBe('key');
  });

  it('falls back to a single raw NAL header when no Annex B prefix is present', () => {
    expect(scanH265NalTypes(new Uint8Array([0x26, 0x01, 0xff]))).toEqual([19]);
  });
});
