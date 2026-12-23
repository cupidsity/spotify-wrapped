import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frames, fromOurCode } from '../src/report.js';

const site = 'https://spotifywrappedextended.dev';

test('keeps frames from the site and drops frames from other websites', () => {
  const stack = [
    'Error: nope',
    `    at draw (${site}/assets/app-248b1768d5.js:1:2345)`,
    '    at inject (https://connect.facebook.net/en_US/sdk.js:12:34)',
    '    at chrome-extension://abc/content.js:5:6',
    `    at ${site}/assets/app-248b1768d5.js:9:10`,
  ].join('\n');
  assert.deepEqual(frames(stack, site), ['assets/app-248b1768d5.js:1:2345', 'assets/app-248b1768d5.js:9:10']);
});

test('also drops other websites in safari-style stacks', () => {
  const stack = `draw@${site}/assets/app-1.js:1:2\ninject@https://connect.facebook.net/sdk.js:3:4`;
  assert.deepEqual(frames(stack, site), ['assets/app-1.js:1:2']);
});

test('keeps the short file:line form the page builds itself', () => {
  assert.deepEqual(frames('/app-1.js:5:6', site), ['app-1.js:5:6']);
});

test('keeps every frame when there is no site to compare against', () => {
  assert.deepEqual(frames('at https://example.com/a.js:1:2', ''), ['a.js:1:2']);
});

test('a hidden error from another website is not ours', () => {
  // what chrome gives for an error thrown by a script from another origin
  assert.equal(fromOurCode({ error: null, filename: '', lineno: 0, colno: 0 }, site), false);
});

test('an error from a script on another website is not ours', () => {
  assert.equal(fromOurCode({ error: new Error('x'), filename: 'https://static.cloudflareinsights.com/beacon.min.js' }, site), false);
});

test('an error from our own script is ours', () => {
  const error = new Error('x');
  error.stack = `Error: x\n    at ${site}/assets/app-248b1768d5.js:1:2`;
  assert.equal(fromOurCode({ error, filename: `${site}/assets/app-248b1768d5.js` }, site), true);
  assert.equal(fromOurCode({ error, filename: '' }, site), true);
});
