export function extractFirstHttpUrl(raw: string): string | null {
  const match = raw.match(/https?:\/\/[^\s<>"{}|\\^`[\]']+/i);
  if (!match) return null;
  try {
    const parsed = new URL(match[0].replace(/[.,)!?;:'"]+$/, ''));
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

const INSTAGRAM_HOSTS = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com']);
const TIKTOK_HOSTS = new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com']);
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com']);

export function isSocialVideoUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    const path = parsed.pathname.toLowerCase();
    if (INSTAGRAM_HOSTS.has(host)) {
      return ['/reel/', '/reels/', '/p/', '/tv/', '/share/'].some((p) => path.startsWith(p))
        || /^\/[a-z0-9._]{1,64}\/(?:reel|reels|p|tv)\//i.test(path);
    }
    if (TIKTOK_HOSTS.has(host)) return true;
    return YOUTUBE_HOSTS.has(host) && path.startsWith('/shorts/');
  } catch {
    return false;
  }
}

export type ShareTargetResult =
  | { kind: 'none' }
  | { kind: 'ignored' }
  | { kind: 'url'; url: string }
  | { kind: 'text'; text: string };

export function parseShareTargetParams(params: URLSearchParams): ShareTargetResult {
  const urlParam = params.get('url')?.trim() || '';
  const textParam = params.get('text')?.trim() || '';
  const titleParam = params.get('title')?.trim() || '';
  if (!urlParam && !textParam && !titleParam) return { kind: 'none' };

  const sharedUrl = extractFirstHttpUrl(urlParam) || extractFirstHttpUrl(textParam) || extractFirstHttpUrl(titleParam);
  if (sharedUrl) return { kind: 'url', url: sharedUrl };

  const safeFallback = urlParam && !/^[a-z][a-z0-9+.-]*:/i.test(urlParam) ? urlParam : '';
  const combined = [titleParam, textParam, safeFallback].filter(Boolean).join('\n\n');
  return combined ? { kind: 'text', text: combined } : { kind: 'ignored' };
}
