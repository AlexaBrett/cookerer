import { describe, expect, it } from 'vitest';
import {
  extractFirstHttpUrl,
  isSocialVideoUrl,
  parseShareTargetParams,
} from '../src/utils/importUrlHelpers';

describe('importUrlHelpers', () => {
  it('extractFirstHttpUrl finds clean HTTP(S) URLs, preserves balanced parens, and rejects credentials', () => {
    expect(extractFirstHttpUrl('Check out this pasta recipe: https://www.instagram.com/reel/ABC123/!')).toBe(
      'https://www.instagram.com/reel/ABC123/'
    );
    expect(extractFirstHttpUrl('Look at (https://seriouseats.com/test).')).toBe('https://seriouseats.com/test');
    expect(extractFirstHttpUrl('See https://en.wikipedia.org/wiki/Carbonara_(dish) for history.')).toBe(
      'https://en.wikipedia.org/wiki/Carbonara_(dish)'
    );
    expect(extractFirstHttpUrl('Look at (https://en.wikipedia.org/wiki/Carbonara_(dish)).')).toBe(
      'https://en.wikipedia.org/wiki/Carbonara_(dish)'
    );
    expect(extractFirstHttpUrl('https://user:pass@example.com/recipe')).toBeNull();
    expect(extractFirstHttpUrl('javascript:alert(1)')).toBeNull();
    expect(extractFirstHttpUrl('no links here')).toBeNull();
  });

  it('isSocialVideoUrl matches Instagram, TikTok, and YouTube Shorts with backend safety parity', () => {
    expect(isSocialVideoUrl('https://www.instagram.com/reel/Cx123/')).toBe(true);
    expect(isSocialVideoUrl('https://instagram.com/chef.alex/reel/Cx123/')).toBe(true);
    expect(isSocialVideoUrl('https://instagram.com/p/Abc999/')).toBe(true);
    expect(isSocialVideoUrl('https://vm.tiktok.com/ZM8abc/')).toBe(true);
    expect(isSocialVideoUrl('https://www.tiktok.com/@chef.alex/video/7123456789')).toBe(true);
    expect(isSocialVideoUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ')).toBe(true);

    expect(isSocialVideoUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(false);
    expect(isSocialVideoUrl('https://www.seriouseats.com/best-bolognese')).toBe(false);
    expect(isSocialVideoUrl('ftp://www.instagram.com/reel/Cx123/')).toBe(false);
    expect(isSocialVideoUrl('https://user:pass@www.instagram.com/reel/Cx123/')).toBe(false);
    expect(isSocialVideoUrl('https://user@www.instagram.com/reel/Cx123/')).toBe(false);
    expect(isSocialVideoUrl('https://www.instagram.com:8443/reel/Cx123/')).toBe(false);
    expect(isSocialVideoUrl('https://www.instagram.com/reel/Cx123/;rm')).toBe(false);
    expect(isSocialVideoUrl('https://www.instagram.com/reel/Cx123\\foo')).toBe(false);
    expect(isSocialVideoUrl('https://www.instagram.com/reel/Cx123\tfoo')).toBe(false);
    expect(isSocialVideoUrl('not-a-url')).toBe(false);
  });

  it('parseShareTargetParams extracts shared URLs, safe text fallbacks, and ignores unsafe schemes', () => {
    expect(parseShareTargetParams(new URLSearchParams({ text: 'Try https://vm.tiktok.com/abc123/' }))).toEqual({
      kind: 'url',
      url: 'https://vm.tiktok.com/abc123/',
    });

    expect(
      parseShareTargetParams(new URLSearchParams({ title: 'Grandma Chili', text: '1 lb beef, 2 cans beans' }))
    ).toEqual({ kind: 'text', text: 'Grandma Chili\n\n1 lb beef, 2 cans beans' });

    expect(parseShareTargetParams(new URLSearchParams({ url: 'javascript:alert(1)' }))).toEqual({ kind: 'ignored' });
    expect(parseShareTargetParams(new URLSearchParams())).toEqual({ kind: 'none' });
  });
});
