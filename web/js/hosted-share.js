// Hosted snapshots store IV + AES-GCM ciphertext. Only the URL fragment carries the key.
import { FILE_MAX_DECODED, fromBase64Url, gzipBytes, gunzipBytesCapped, toBase64Url } from './share.js';

export const HOSTED_LIMIT = 15 * 1024 * 1024;
export const shareId = /^[a-f0-9]{32}$/;
export const shareKey = /^[A-Za-z0-9_-]{43}$/;
export function hostedParts(hash) {
  return /^#snapshot=([a-f0-9]{32})\.([A-Za-z0-9_-]{43})$/.exec(hash);
}

export async function sealSnapshot(file, existingKey = null) {
  const text = JSON.stringify(file);
  if (new Blob([text]).size > FILE_MAX_DECODED) throw new Error('Snapshot exceeds the import size limit.');
  const gz = await gzipBytes(text);
  const size = gz.length + 28; // 12 byte IV and 16 byte authentication tag
  if (size > HOSTED_LIMIT) throw new Error(`Encrypted snapshot exceeds the ${HOSTED_LIMIT / 1024 ** 2} MiB limit (${size.toLocaleString()} bytes).`);
  let keyBytes;
  if (existingKey) {
    if (!shareKey.test(existingKey)) throw new Error('Invalid snapshot key.');
    keyBytes = fromBase64Url(existingKey);
    if (keyBytes.length !== 32) throw new Error('Invalid snapshot key.');
  } else {
    keyBytes = crypto.getRandomValues(new Uint8Array(32));
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aes = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, gz);
  return { body: new Blob([iv, encrypted], { type: 'application/octet-stream' }), key: existingKey || toBase64Url(keyBytes) };
}

export async function openSnapshot(bytes, key) {
  if (bytes.length <= 28 || bytes.length > HOSTED_LIMIT) throw new Error('Invalid encrypted snapshot size.');
  const aes = await crypto.subtle.importKey('raw', fromBase64Url(key), 'AES-GCM', false, ['decrypt']);
  let gz;
  try { gz = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, aes, bytes.subarray(12)); }
  catch { throw new Error('The snapshot or its link key is damaged.'); }
  return JSON.parse(new TextDecoder().decode(await gunzipBytesCapped(gz, FILE_MAX_DECODED)));
}

export async function boundedBytes(stream, limit) {
  if (!stream) throw new Error('Empty snapshot.');
  const reader = stream.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new RangeError('Snapshot too large.');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}
