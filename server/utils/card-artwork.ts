import { Agent, fetch as fetchWithLoopback } from "undici";
import { fetchOfficialArtwork } from "./artwork-transport";

const OFFICIAL_ARTWORK = /^https:\/\/lycee-tcg\.com\/card\/image\/(LO-\d+[A-Za-z0-9-]*)\.png$/u;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
// A 60-card deck can need original artwork for both the selected and base printings.
const MAX_CACHE_ENTRIES = 128;
const CACHE_TTL = 60 * 60 * 1000;
const RETRYABLE_STATUS = new Set([502, 503, 504]);
type Artwork = { body: Buffer; contentType: string; expires: number };

type ArtworkFetcher = (source: string, options: { credentials: "omit"; redirect: "error"; signal: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  body: { cancel(): Promise<void> } | null;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}>;
export function createCardArtworkLoader(fetchImage: ArtworkFetcher = fetch) {
  const cache = new Map<string, Artwork>();
  const pending = new Map<string, Promise<Artwork>>();
  let bytes = 0;
  return async function load(source: string) {
    if (!OFFICIAL_ARTWORK.test(source))
      throw new Error("Unsupported card artwork source");
    const hit = cache.get(source);
    if (hit) {
      cache.delete(source);
      if (hit.expires > Date.now()) { cache.set(source, hit); return hit; }
      bytes -= hit.body.length;
    }
    if (pending.has(source)) return pending.get(source)!;
    const request = (async () => {
      const fetchOriginal = () => fetchImage(source, {
        credentials: "omit", redirect: "error", signal: AbortSignal.timeout(10000),
      });
      let response = await fetchOriginal().catch(() => null);
      if (!response || RETRYABLE_STATUS.has(response.status)) {
        await response?.body?.cancel().catch(() => {});
        response = await fetchOriginal();
      }
      const contentType = response.headers.get("content-type")?.split(";")[0]?.trim() || "";
      if (!response.ok || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(contentType))
        throw new Error("Card artwork unavailable");
      if (Number(response.headers.get("content-length")) > MAX_IMAGE_BYTES)
        throw new Error("Card artwork too large");
      const body = Buffer.from(await response.arrayBuffer());
      if (!body.length || body.length > MAX_IMAGE_BYTES) throw new Error("Invalid card artwork size");
      const artwork = { body, contentType, expires: Date.now() + CACHE_TTL };
      cache.set(source, artwork); bytes += body.length;
      while (cache.size > MAX_CACHE_ENTRIES || bytes > MAX_CACHE_BYTES) {
        const oldest = cache.keys().next().value!;
        bytes -= cache.get(oldest)!.body.length; cache.delete(oldest);
      }
      return artwork;
    })();
    pending.set(source, request);
    try { return await request; } finally { pending.delete(source); }
  };
}

export const loadCardArtwork = createCardArtworkLoader(fetchOfficialArtwork);

const localImageProxy = new Agent({ connect: { lookup: (_host, options, callback) => {
  if (options.all) callback(null, [{ address: '127.0.0.1', family: 4 }]);
  else callback(null, '127.0.0.1', 4);
} } });

const fetchOriginalProxy: ArtworkFetcher = (url, options) => fetchWithLoopback(url, {
  ...options, dispatcher: localImageProxy,
  signal: AbortSignal.any([options.signal, AbortSignal.timeout(3500)]),
});

export function createLocalizedArtworkLoader(origin: string, upstream = loadCardArtwork, fetchProxy = fetchOriginalProxy) {
  if (!origin) return upstream;
  const trusted = new URL(origin);
  if (trusted.protocol !== 'https:' || trusted.username || trusted.password || trusted.href !== `${trusted.origin}/`) {
    throw new Error('The local original image proxy must be an HTTPS origin');
  }
  // Preserve HTTPS hostname and certificate validation while connecting to the local Nginx.
  const fromProxy = createCardArtworkLoader((source, options) => {
    const code = OFFICIAL_ARTWORK.exec(source)![1];
    return fetchProxy(`${trusted.origin}/api/cards/${code}/image`, options);
  });
  return (source: string) => fromProxy(source).catch(() => upstream(source));
}
