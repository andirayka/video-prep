import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Trim, VideoInfo } from '../modules/video-prep/src/types.ts';
import { averageFps, COPY_MARGIN, displaySize, GOOD_BPP, MIN_BPP, planExport } from '../src/plan.ts';
import type { Plan } from '../src/plan.ts';

const MB = 1_000_000;

const SOURCE_VIDEO_BITRATE = 16_000_000 - 128_000;

/** One minute of 1080p at 16 Mbit/s: 120 MB. */
function clip(changes: Partial<VideoInfo> = {}): VideoInfo {
  return {
    uri: 'content://test', name: 'clip.mp4', sizeBytes: 120 * MB, durationMs: 60_000,
    storedWidth: 1920, storedHeight: 1080, pixelRatio: 1, rotation: 0, frameCount: 1800,
    videoMime: 'video/avc', hdr: false,
    audio: { mime: 'audio/mp4a-latm', bitrate: 128_000 }, ...changes,
  };
}
const whole = (video: VideoInfo): Trim => ({ startMs: 0, endMs: video.durationMs });

function encoded(plan: Plan) {
  assert.equal(plan.kind, 'encode');
  return plan as Extract<Plan, { kind: 'encode' }>;
}
const shortSide = (plan: Plan) => Math.min(encoded(plan).settings.width, encoded(plan).settings.height);

test('lowers the bitrate first, and the resolution only when the bitrate no longer carries it', () => {
  const video = clip();
  assert.equal(shortSide(planExport(video, whole(video), 60 * MB, 0)), 1080);
  assert.equal(shortSide(planExport(video, whole(video), 25 * MB, 0)), 720);
  assert.equal(shortSide(planExport(video, whole(video), 8 * MB, 0)), 360);
});

test('every encode plan is estimated under its target', () => {
  const video = clip();
  for (let mb = 3; mb < 120; mb++) {
    const plan = planExport(video, whole(video), mb * MB, 0);
    if (plan.kind !== 'refused') assert.ok(encoded(plan).estimatedBytes <= mb * MB, `${mb} MB`);
  }
});

test('a larger target never gives a smaller picture', () => {
  const video = clip();
  let last = 0;
  for (let mb = 3; mb < 120; mb++) {
    const plan = planExport(video, whole(video), mb * MB, 0);
    if (plan.kind === 'refused') continue;
    assert.ok(shortSide(plan) >= last, `${mb} MB`);
    last = shortSide(plan);
  }
});

test('an untrimmed video at or under the target is left alone', () => {
  const video = clip();
  assert.equal(planExport(video, whole(video), 500 * MB, 0).kind, 'unchanged');
  assert.equal(planExport(video, whole(video), video.sizeBytes, 0).kind, 'unchanged');
  assert.notEqual(planExport(video, whole(video), video.sizeBytes - 1, 0).kind, 'unchanged');
});

test('a target larger than the source never raises bitrate or resolution', () => {
  const video = clip();
  const plan = encoded(planExport(video, { startMs: 1234, endMs: 11_234 }, 500 * MB, 1000));
  assert.equal(plan.settings.videoBitrate, SOURCE_VIDEO_BITRATE);
  assert.equal(shortSide(plan), 1080);
  assert.equal(plan.settings.audioBitrate, null, 'the audio is copied');
});

test('a cut on a key frame is copied when it fits', () => {
  const video = clip();
  const plan = planExport(video, { startMs: 2000, endMs: 12_000 }, 25 * MB, 2000);
  assert.equal(plan.kind, 'copy');
  assert.ok(plan.kind === 'copy' && plan.fallback, 'a copy that comes out too large can still be encoded');
  // Key frame times have fractions of a millisecond.
  assert.equal(planExport(video, { startMs: 1966.633, endMs: 12_000 }, 25 * MB, 1966.633).kind, 'copy');
});

test('a cut away from a key frame is encoded, and names the start that would allow a copy', () => {
  const plan = encoded(planExport(clip(), { startMs: 2500, endMs: 12_000 }, 25 * MB, 2000));
  assert.equal(plan.copyFromMs, 2000);
});

test('an unknown key frame is never treated as a safe place to cut', () => {
  const plan = encoded(planExport(clip(), { startMs: 2000, endMs: 12_000 }, 25 * MB, null));
  assert.equal(plan.copyFromMs, null);
});

test('no copy is offered when copying would miss the target', () => {
  const video = clip();
  const trim = { startMs: 0, endMs: 10_000 };
  const copied = 20 * MB + 8000;
  assert.equal(planExport(video, trim, Math.ceil(copied * COPY_MARGIN), 0).kind, 'copy');
  assert.equal(planExport(video, trim, Math.floor(copied * COPY_MARGIN) - 1, 0).kind, 'encode');
  assert.equal(encoded(planExport(video, { startMs: 2500, endMs: 12_500 }, 20 * MB, 2000)).copyFromMs, null);
});

test('streams that not every phone can play are encoded, not copied', () => {
  const trim = { startMs: 0, endMs: 5000 };
  assert.equal(planExport(clip({ videoMime: 'video/x-vnd.on2.vp9' }), trim, 100 * MB, 0).kind, 'encode');
  const opus = clip({ audio: { mime: 'audio/opus', bitrate: 96_000 } });
  assert.equal(encoded(planExport(opus, trim, 100 * MB, 0)).settings.audioBitrate, 96_000);
});

test('a target that is too small is refused with a size and a length that do work', () => {
  const video = clip();
  const plan = planExport(video, whole(video), 1 * MB, 0);
  assert.equal(plan.kind, 'refused');
  if (plan.kind !== 'refused') return;
  assert.equal(planExport(video, whole(video), plan.minBytes, 0).kind, 'encode');
  assert.equal(planExport(video, whole(video), plan.minBytes - 5000, 0).kind, 'refused');
  assert.equal(planExport(video, { startMs: 0, endMs: plan.maxDurationMs }, 1 * MB, 0).kind, 'encode');
  assert.equal(planExport(video, { startMs: 0, endMs: plan.maxDurationMs + 200 }, 1 * MB, 0).kind, 'refused');
});

test('a target below the container overhead is refused without a possible length', () => {
  const video = clip();
  const plan = planExport(video, whole(video), 5000, 0);
  assert.ok(plan.kind === 'refused' && plan.maxDurationMs === 0);
});

test('the refusal is consistent for odd shapes, rates and lengths', () => {
  for (const changes of [
    { storedWidth: 3840, storedHeight: 2160, frameCount: 3600 },
    { storedWidth: 4000, storedHeight: 360 },
    { storedWidth: 176, storedHeight: 144, sizeBytes: 1 * MB },
    { audio: null },
    { audio: { mime: 'audio/opus', bitrate: null } },
    { durationMs: 3_600_000, frameCount: 108_000, sizeBytes: 7200 * MB },
  ]) {
    const video = clip(changes);
    const plan = planExport(video, whole(video), 20_000, 0);
    assert.ok(plan.kind === 'refused', JSON.stringify(changes));
    assert.equal(planExport(video, whole(video), plan.minBytes, 0).kind, 'encode', JSON.stringify(changes));
  }
});

test('a very short clip keeps the source quality instead of filling the budget', () => {
  const plan = encoded(planExport(clip(), { startMs: 1100, endMs: 1600 }, 8 * MB, 1000));
  assert.equal(plan.settings.videoBitrate, SOURCE_VIDEO_BITRATE);
  assert.ok(plan.estimatedBytes < 1.2 * MB);
});

test('a rotated portrait video is planned the way it is seen', () => {
  const upright = clip({ rotation: 90 });
  assert.deepEqual(displaySize(upright), { width: 1080, height: 1920 });
  assert.deepEqual(displaySize(clip({ rotation: 270 })), { width: 1080, height: 1920 });
  assert.deepEqual(displaySize(clip({ rotation: 180 })), { width: 1920, height: 1080 });
  const { settings } = encoded(planExport(upright, whole(upright), 25 * MB, 0));
  assert.deepEqual([settings.width, settings.height], [720, 1280]);
});

test('pixels that are not square are planned the way they are seen, and never copied', () => {
  const wide = clip({ storedWidth: 1440, pixelRatio: Math.fround(4 / 3) });
  assert.deepEqual(displaySize(wide), { width: 1920, height: 1080 });
  assert.deepEqual(displaySize({ ...wide, rotation: 90 }), { width: 1080, height: 1920 });
  assert.deepEqual(displaySize(clip({ storedHeight: 540, pixelRatio: 0.5 })), { width: 1920, height: 1080 });
  const plan = encoded(planExport(wide, { startMs: 0, endMs: 10_000 }, 100 * MB, 0));
  assert.deepEqual([plan.settings.width, plan.settings.height, plan.copyFromMs], [1920, 1080, null]);
  assert.equal(encoded(planExport(wide, { startMs: 2500, endMs: 12_000 }, 100 * MB, 2000)).copyFromMs, null);
});

test('sides are even, because H.264 encoders need that', () => {
  const odd = clip({ storedWidth: 1919, storedHeight: 1081 });
  for (const mb of [8, 15, 25, 60]) {
    const { settings } = encoded(planExport(odd, whole(odd), mb * MB, 0));
    assert.equal(settings.width % 2 + settings.height % 2, 0);
  }
});

test('a variable frame rate is measured by counting frames', () => {
  assert.equal(averageFps({ frameCount: 900, durationMs: 60_000 }), 15);
  assert.equal(averageFps({ frameCount: null, durationMs: 60_000 }), 30);
  assert.equal(averageFps({ frameCount: 1, durationMs: 60_000 }), 1);
  // Fewer real frames need fewer bits, so the same target allows a larger picture.
  const sparse = clip({ frameCount: 900 });
  assert.ok(
    shortSide(planExport(sparse, whole(sparse), 15 * MB, 0)) > shortSide(planExport(clip(), whole(clip()), 15 * MB, 0)),
  );
});

test('a silent video spends everything on the picture', () => {
  const silent = clip({ audio: null });
  const quiet = encoded(planExport(silent, whole(silent), 25 * MB, 0));
  const loud = encoded(planExport(clip(), whole(clip()), 25 * MB, 0));
  assert.equal(quiet.settings.audioBitrate, null);
  assert.ok(quiet.settings.videoBitrate >= loud.settings.videoBitrate + 128_000);
});

test('expensive audio is lowered, and lowered more when bits are scarce', () => {
  const rich = clip({ audio: { mime: 'audio/mp4a-latm', bitrate: 320_000 } });
  assert.equal(encoded(planExport(rich, whole(rich), 25 * MB, 0)).settings.audioBitrate, 128_000);
  assert.equal(encoded(planExport(rich, whole(rich), 6 * MB, 0)).settings.audioBitrate, 64_000);
});

test('a simple video that already needs few bits is not scaled down', () => {
  const slides = clip({ sizeBytes: 4 * MB });
  const plan = encoded(planExport(slides, whole(slides), 3.99 * MB, 0));
  assert.equal(shortSide(plan), 1080);
});

test('a trim outside the video or a zero target is a programming error', () => {
  for (const [trim, target] of [
    [{ startMs: 5, endMs: 5 }, MB], [{ startMs: -1, endMs: 5 }, MB],
    [{ startMs: 0, endMs: 60_001 }, MB], [{ startMs: 0, endMs: 5 }, 0], [{ startMs: NaN, endMs: 5 }, MB],
  ] as const) assert.throws(() => planExport(clip(), trim, target, 0), RangeError);
});

test('the quality limits are ordered', () => assert.ok(MIN_BPP < GOOD_BPP));
