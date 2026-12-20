import { mediaFetch } from './media-fetch.js';
import { YouTubePause } from './youtube-guard.js';

const PREFIX = '/api/youtube-thumbnail/';
const COVER = /^https:\/\/i\.ytimg\.com\/vi(?:_webp)?\/([\w-]{11})\/(?:[a-z]*default(?:_live)?|[0-3])\.(?:jpg|webp)(?=[?#]|$)/i;
const ID = /^[\w-]{11}$/;
const MAX_BYTES = 512 * 1024;
const registered = new Set();

// Use a single public JPEG per video. Never forward a user-supplied host,
// path, signed query or header to the media proxy.
function coverUrl(id) {
  return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}

export function browserThumbnail(value) {
  const id = typeof value === 'string' && value.match(COVER)?.[1];
  if (!id) return null;
  registered.add(id);
  return PREFIX + id;
}

export function sourceThumbnail(value) {
  if (typeof value !== 'string') return null;
  if (!value.startsWith(PREFIX)) return value;
  const id = value.slice(PREFIX.length);
  return ID.test(id) && registered.has(id) ? coverUrl(id) : null;
}

async function loadCover(id, youtube, fetchImage) {
  const image = await fetchImage(coverUrl(id), {
    redirect: 'manual', signal: AbortSignal.timeout(10_000)
  });
  if (image.status !== 200 || image.headers.get('content-type')?.split(';')[0].trim() !== 'image/jpeg'
      || Number(image.headers.get('content-length')) > MAX_BYTES) {
    await image.body?.cancel();
    if (image.status === 429) throw await youtube.pause('blocked');
    if (image.status === 403) throw await youtube.pause('denied');
    return null;
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of image.body) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) return null;
    chunks.push(chunk);
  }
  const jpeg = Buffer.concat(chunks, bytes);
  return jpeg[0] === 0xff && jpeg[1] === 0xd8 && jpeg[2] === 0xff ? jpeg : null;
}

export function installYouTubeThumbnails(app, youtube, fetchImage = mediaFetch, withRoute = run => run()) {
  const cache = new Map();
  const pending = new Map();
  app.get(PREFIX + ':id', async (request, response) => {
    const { id } = request.params;
    response.set('Cross-Origin-Resource-Policy', 'same-origin');
    if (request.method !== 'GET' || !ID.test(id) || request.originalUrl !== PREFIX + id
        || !registered.has(id) || request.get('Sec-Fetch-Site') === 'cross-site') {
      return response.sendStatus(404);
    }

    try {
      youtube.check();
      const cached = cache.get(id);
      let jpeg = cached?.expires > Date.now() ? cached.jpeg : null;
      if (!jpeg) {
        if (!pending.has(id)) {
          if (pending.size >= 6) return response.sendStatus(503);
          pending.set(id, withRoute(() => loadCover(id, youtube, fetchImage)).then((image) => {
            if (image) {
              cache.delete(id);
              if (cache.size >= 64) cache.delete(cache.keys().next().value);
              cache.set(id, { jpeg: image, expires: Date.now() + 3_600_000 });
            }
            return image;
          }).finally(() => pending.delete(id)));
        }
        jpeg = await pending.get(id);
      }
      if (!jpeg) return response.sendStatus(502);
      response.set('Cache-Control', 'private, max-age=3600').type('image/jpeg').send(jpeg);
    } catch (error) {
      response.sendStatus(error instanceof YouTubePause ? 429 : 503);
    }
  });
}
