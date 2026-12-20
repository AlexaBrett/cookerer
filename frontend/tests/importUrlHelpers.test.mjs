import test from 'node:test';
import assert from 'node:assert/strict';

import {
  extractFirstHttpUrl,
  isSocialVideoUrl,
  parseShareTargetParams,
} from '../src/utils/importUrlHelpers.ts';

test('extractFirstHttpUrl finds clean HTTP(S) URLs embedded in shared text', () => {
  assert.equal(
    extractFirstHttpUrl('Check out this pasta recipe: https://www.instagram.com/reel/ABC123/!'),
    'https://www.instagram.com/reel/ABC123/'
  );
  assert.equal(extractFirstHttpUrl('Look at (https://seriouseats.com/test).'), 'https://seriouseats.com/test');
  assert.equal(extractFirstHttpUrl('javascript:alert(1)'), null);
  assert.equal(extractFirstHttpUrl('no links here'), null);
});

test('isSocialVideoUrl matches Instagram, TikTok, and YouTube Shorts only', () => {
  assert.equal(isSocialVideoUrl('https://www.instagram.com/reel/Cx123/'), true);
  assert.equal(isSocialVideoUrl('https://instagram.com/chef.alex/reel/Cx123/'), true);
  assert.equal(isSocialVideoUrl('https://instagram.com/p/Abc999/'), true);
  assert.equal(isSocialVideoUrl('https://vm.tiktok.com/ZM8abc/'), true);
  assert.equal(isSocialVideoUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ'), true);

  assert.equal(isSocialVideoUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), false);
  assert.equal(isSocialVideoUrl('https://www.seriouseats.com/best-bolognese'), false);
  assert.equal(isSocialVideoUrl('not-a-url'), false);
});

test('parseShareTargetParams extracts shared URLs, safe text fallbacks, and ignores unsafe schemes', () => {
  const fromText = parseShareTargetParams(new URLSearchParams({ text: 'Try https://vm.tiktok.com/abc123/' }));
  assert.deepEqual(fromText, { kind: 'url', url: 'https://vm.tiktok.com/abc123/' });

  const fromPlainText = parseShareTargetParams(
    new URLSearchParams({ title: 'Grandma Chili', text: '1 lb beef, 2 cans beans' })
  );
  assert.deepEqual(fromPlainText, { kind: 'text', text: 'Grandma Chili\n\n1 lb beef, 2 cans beans' });

  const unsafeScheme = parseShareTargetParams(new URLSearchParams({ url: 'javascript:alert(1)' }));
  assert.deepEqual(unsafeScheme, { kind: 'ignored' });

  const empty = parseShareTargetParams(new URLSearchParams());
  assert.deepEqual(empty, { kind: 'none' });
});
