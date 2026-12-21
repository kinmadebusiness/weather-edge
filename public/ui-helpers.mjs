export function canonicalAssetId(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,77}|0x[a-f0-9]{64})$/i.test(value))
    throw Error('invalid_asset');
  const parsed = BigInt(value);
  if (parsed > (1n << 256n) - 1n) throw Error('invalid_asset');
  return parsed.toString();
}
