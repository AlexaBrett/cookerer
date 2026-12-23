import { parseUrl } from './recipeHelpers.ts';

function stripTrailingUrlPunct(candidate: string): string {
  let out = candidate;
  while (out.length > 0) {
    const last = out[out.length - 1];
    if ('.,!?;:\'"'.includes(last)) {
      out = out.slice(0, -1);
      continue;
    }
    if (last === ')' && (out.match(/\)/g)?.length ?? 0) > (out.match(/\(/g)?.length ?? 0)) {
      out = out.slice(0, -1);
      continue;
    }
    break;
  }
  return out;
}

export function extractFirstHttpUrl(raw: string): string | null {
  const match = raw.match(/https?:\/\/[^\s<>"{}|\\^`[\]']+/i);
  if (!match) return null;
  const parsed = parseUrl(stripTrailingUrlPunct(match[0]));
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return null;
  if (parsed.username || parsed.password) return null;
  return parsed.toString();
}

const INSTAGRAM_HOSTS = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com']);
const TIKTOK_HOSTS = new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com']);
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com']);

const UNSAFE_SOCIAL_URL_RE = /[\\;\s\x00-\x1f]|^https?:\/\/[^/?#]*@/i;

function matchesSocialHostPath(host: string, path: string): boolean {
  if (INSTAGRAM_HOSTS.has(host)) {
    return ['/reel/', '/reels/', '/p/', '/tv/', '/share/'].some((p) => path.startsWith(p))
      || /^\/[a-z0-9._]{1,64}\/(?:reel|reels|p|tv)\//i.test(path);
  }
  return TIKTOK_HOSTS.has(host) || (YOUTUBE_HOSTS.has(host) && path.startsWith('/shorts/'));
}

export function isSocialVideoUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || UNSAFE_SOCIAL_URL_RE.test(trimmed)) return false;
  const parsed = parseUrl(trimmed);
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') return false;
  return matchesSocialHostPath(parsed.hostname.toLowerCase().replace(/\.+$/, ''), parsed.pathname.toLowerCase());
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
