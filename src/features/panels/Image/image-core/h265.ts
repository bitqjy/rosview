const AV_PKT_FLAG_KEY = 1;

export function getH265ChunkType(data: Uint8Array, flags?: number): 'key' | 'delta' {
  if (flags != null && (flags & AV_PKT_FLAG_KEY) !== 0) {
    return 'key';
  }
  return containsH265KeyNal(data) ? 'key' : 'delta';
}

export function containsH265KeyNal(data: Uint8Array): boolean {
  for (const nalType of scanH265NalTypes(data)) {
    // HEVC random access pictures: IDR_W_RADL(19), IDR_N_LP(20), CRA_NUT(21).
    // Keep VPS/SPS/PPS too so decoder configuration packets are not trimmed.
    if (nalType === 19 || nalType === 20 || nalType === 21 || nalType === 32 || nalType === 33 || nalType === 34) {
      return true;
    }
  }
  return false;
}

export function scanH265NalTypes(data: Uint8Array): number[] {
  const types: number[] = [];
  let offset = 0;
  while (offset < data.byteLength - 3) {
    const start = findAnnexBStartCode(data, offset);
    if (start < 0) {
      break;
    }
    const prefixLength = data[start + 2] === 1 ? 3 : 4;
    const nalOffset = start + prefixLength;
    if (nalOffset + 1 < data.byteLength) {
      types.push((data[nalOffset] >> 1) & 0x3f);
    }
    offset = nalOffset + 2;
  }
  if (types.length > 0) {
    return types;
  }
  return data.byteLength > 1 ? [(data[0] >> 1) & 0x3f] : [];
}

function findAnnexBStartCode(data: Uint8Array, offset: number): number {
  for (let i = offset; i < data.byteLength - 3; i += 1) {
    if (data[i] !== 0 || data[i + 1] !== 0) {
      continue;
    }
    if (data[i + 2] === 1 || (data[i + 2] === 0 && data[i + 3] === 1)) {
      return i;
    }
  }
  return -1;
}
