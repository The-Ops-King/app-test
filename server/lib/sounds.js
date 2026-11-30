import { HttpError } from './http.js';

export const MAX_SOUND_BYTES = 20 * 1024 * 1024;

/** Google Drive share links -> a direct download URL. Other URLs pass through. */
export function directDownloadUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new HttpError(400, 'url is not a valid URL');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new HttpError(400, 'url must be http(s)');
  if (/(^|\.)drive\.google\.com$/.test(u.hostname) || u.hostname === 'docs.google.com') {
    const id = /\/file\/d\/([\w-]+)/.exec(u.pathname)?.[1] || u.searchParams.get('id');
    if (!id) throw new HttpError(400, 'could not find the file id in that Google Drive link');
    return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`;
  }
  return u.toString();
}

/** Identifies common audio formats by their first bytes. */
export function sniffAudio(bytes) {
  const s = (start, str) => bytes.subarray(start, start + str.length).toString('latin1') === str;
  if (s(0, 'ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return { type: 'audio/mpeg', ext: 'mp3' };
  if (s(0, 'OggS')) return { type: 'audio/ogg', ext: 'ogg' };
  if (s(0, 'RIFF') && s(8, 'WAVE')) return { type: 'audio/wav', ext: 'wav' };
  if (s(0, 'fLaC')) return { type: 'audio/flac', ext: 'flac' };
  if (s(4, 'ftyp')) return { type: 'audio/mp4', ext: 'm4a' };
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return { type: 'audio/webm', ext: 'webm' };
  return null;
}

export async function downloadAudio(url) {
  const res = await fetch(directDownloadUrl(url), { redirect: 'follow' });
  if (!res.ok) throw new HttpError(400, `downloading the sound failed with HTTP ${res.status}`);
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > MAX_SOUND_BYTES) throw new HttpError(413, 'sound is larger than 20 MB');
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > MAX_SOUND_BYTES) throw new HttpError(413, 'sound is larger than 20 MB');
  return bytes;
}

export function checkAudio(bytes) {
  if (!bytes.length) throw new HttpError(400, 'sound file is empty');
  const kind = sniffAudio(bytes);
  if (!kind) {
    const looksHtml = /^\s*</.test(bytes.subarray(0, 64).toString('latin1'));
    throw new HttpError(400, looksHtml
      ? 'that link returned a web page, not audio. For Google Drive, share the file as "Anyone with the link".'
      : 'not a supported audio file (mp3, m4a, ogg, wav, flac, webm)');
  }
  return kind;
}
