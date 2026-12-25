import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ERROR_CODES } from '../modules/video-prep/src/types.ts';
import { ERROR_TEXT, errorCode, formatSize, formatTime, parseMegabytes, roundUpToTenthMb } from '../src/messages.ts';
import { MIN_CLIP_MS, moveHandle } from '../src/trim.ts';

const D = 10_033;
const all = { startMs: 0, endMs: D };

test('handles move in readable steps', () => {
  assert.deepEqual(moveHandle(all, 'start', 1234, D), { startMs: 1200, endMs: D });
  assert.deepEqual(moveHandle(all, 'end', 5678, D), { startMs: 0, endMs: 5700 });
});

test('handles never cross and never leave the video', () => {
  const trim = { startMs: 4000, endMs: 5000 };
  assert.equal(moveHandle(trim, 'start', 9000, D).startMs, 5000 - MIN_CLIP_MS);
  assert.equal(moveHandle(trim, 'end', 0, D).endMs, 4000 + MIN_CLIP_MS);
  assert.equal(moveHandle(trim, 'start', -500, D).startMs, 0);
  assert.equal(moveHandle(trim, 'end', 99_999, D).endMs, D);
});

test('the end handle reaches the real end, which is not on a step', () => {
  assert.equal(moveHandle(all, 'end', D - 10, D).endMs, D);
  assert.equal(moveHandle(all, 'end', D - 100, D).endMs, 9900);
});

test('a video shorter than the minimum keeps its whole length', () => {
  const tiny = { startMs: 0, endMs: 300 };
  assert.deepEqual(moveHandle(tiny, 'start', 200, 300), tiny);
  assert.deepEqual(moveHandle(tiny, 'end', 100, 300), tiny);
});

test('every error code has a sentence, and unknown errors become "failed"', () => {
  assert.deepEqual(Object.keys(ERROR_TEXT).sort(), [...ERROR_CODES].sort());
  assert.equal(errorCode({ code: 'no_space' }), 'no_space');
  for (const unknown of [{ code: 'E_OTHER' }, new Error('x'), null, 'text']) assert.equal(errorCode(unknown), 'failed');
});

test('Kotlin knows exactly the same error codes', () => {
  const kotlin = readFileSync(
    new URL('../modules/video-prep/android/src/main/java/com/andirayka/videoprep/module/Errors.kt', import.meta.url), 'utf8',
  );
  const codes = kotlin.match(/enum class ErrorCode \{([^}]*)\}/)![1].split(',').map((c) => c.trim().toLowerCase()).filter(Boolean);
  assert.deepEqual(codes.sort(), [...ERROR_CODES].sort());
});

test('times and sizes are readable', () => {
  assert.equal(formatTime(0), '0:00.0');
  assert.equal(formatTime(59_960), '1:00.0');
  assert.equal(formatTime(61_234), '1:01.2');
  assert.equal(formatSize(12_345_678), '12.3 MB');
  assert.equal(formatSize(4000), '4 KB');
  assert.equal(roundUpToTenthMb(2_010_000), 2.1);
});

test('target sizes accept a comma and refuse nonsense', () => {
  assert.equal(parseMegabytes('8'), 8);
  assert.equal(parseMegabytes(' 2,5 '), 2.5);
  for (const bad of ['', '0', '-3', 'abc', '1.2.3', '1e9', '99999']) assert.equal(parseMegabytes(bad), null, bad);
});
