// Runs the real release build on an emulator and judges the files it makes with ffprobe.
// Needs: a booted emulator, ffmpeg and ffprobe (with libx264 and libx265) on this computer, and the
// APK from `npm run build:apk`. Writes docs/evidence and docs/screenshots.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { CLIP_SECONDS, decodes, firstFrameInSource, FPS, GOP, makeClips, packets, probe, topAndBottom } from './clips.ts';
import {
  adb, APP, byId, centre, find, nodes, openApp, pid, screenshot, shell, tap, textOf, title, waitFor, waitForTitle,
} from './device.ts';

const APK = process.env.APK ?? 'android/app/build/outputs/apk/release/app-release.apk';
const ON_DEVICE = '/sdcard/Movies/video-prep-check';
const EXPORTS = `/sdcard/Android/data/${APP}/files/exports`;
const PULLED = '.verify/results';
const LOG = 'docs/evidence/verify-emulator.log';
const MB = 1_000_000;
/** One frame at each end of the cut. */
const TOLERANCE_SECONDS = 2 / FPS + 0.002;
const SLOW = 6 * 60_000; // emulators encode in software

for (const folder of [PULLED, 'docs/evidence', 'docs/screenshots']) mkdirSync(folder, { recursive: true });
writeFileSync(LOG, '');
const log = (line: string) => {
  console.log(line);
  appendFileSync(LOG, line + '\n');
};
const results: Record<string, unknown> = {};

// ---- files on the device ----

const listing = () => shell(`ls ${EXPORTS} 2>/dev/null || true`).split('\n').map((l) => l.trim()).filter(Boolean);
const partials = () => listing().filter((name) => name.endsWith('.part'));
const partialSize = () => {
  const [name] = partials();
  return name ? Number(shell(`stat -c %s "${EXPORTS}/${name}"`)) : 0;
};

async function push(local: string) {
  const remote = `${ON_DEVICE}/${basename(local)}`;
  adb('push', local, remote);
  // The newest file comes first in the picker.
  shell(`touch ${remote}`);
  shell(`am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file://${remote}`);
  await waitFor(`Android to index ${basename(local)}`, () => shell(
    `content query --uri content://media/external/file --projection is_pending --where "_data like '%/${basename(ON_DEVICE)}/${basename(local)}'"`,
  ).includes('is_pending=0'));
  return remote;
}

function pull(name: string) {
  const local = `${PULLED}/${name}`;
  adb('pull', `${EXPORTS}/${name}`, local);
  return local;
}

// ---- driving the app ----
// Swipes use pixels of the 720 x 1600 screen this was written for.

async function pick(local: string, button = 'pick') {
  const remote = await push(local);
  // Right after a file arrives, the picker may show its old list and never refresh it. Opening it again does.
  let file: ReturnType<typeof nodes>[number] | undefined;
  for (let attempt = 1; !file; attempt++) {
    await tap(button);
    let tries = 0;
    file = await waitFor(`${basename(local)} in the system picker`, () => {
      const node = nodes().find((n) => n.text === basename(local));
      if (!node && ++tries % 5 === 0) shell('input swipe 350 1100 350 600 300');
      return node;
    }, 20_000).catch((error) => {
      if (attempt === 3) throw error;
      shell('input keyevent KEYCODE_BACK');
      return undefined;
    });
  }
  const { x, y } = centre(file);
  shell(`input tap ${x} ${y}`);
  return remote;
}

async function setTarget(megabytes: string) {
  const { x, y } = centre(await find('target-input'));
  shell(`input tap ${x} ${y}`);
  shell('input keyevent KEYCODE_MOVE_END');
  for (let i = 0; i < 6; i++) shell('input keyevent KEYCODE_DEL');
  shell(`input text ${megabytes}`);
  if (/mInputShown=true/.test(shell('dumpsys input_method'))) shell('input keyevent KEYCODE_BACK');
  await waitFor('the typed target', () => textOf('target-input') === megabytes);
}

const seconds = (shown: string) => {
  const [minutes, rest] = shown.match(/[\d.]+/g)!.map(Number);
  return minutes * 60 + rest;
};

/** Drags a handle like a finger does and returns the time the app then shows. */
async function drag(handle: 'start' | 'end', toSeconds: number, clipSeconds: number) {
  shell('input swipe 350 300 350 900 200'); // back to the top, starting on the picture and not on a handle
  const start = await find('trim-start');
  const end = byId('trim-end')!;
  const at = { start: seconds((await find('start-time')).text), end: seconds((await find('end-time')).text) };
  const pixelsPerSecond = (end.left - start.right) / (at.end - at.start);
  assert.ok(clipSeconds >= at.end);
  const { x, y } = centre(handle === 'start' ? start : end);
  const toX = Math.round(x + (toSeconds - at[handle]) * pixelsPerSecond);
  shell(`input swipe ${x} ${y} ${toX} ${y} 900`);
  // On a slow emulator the app is still working through the swipe, so wait until the time rests.
  let last = at[handle];
  const now = await waitFor('the handle to have moved', () => {
    const shown = seconds(textOf(`${handle}-time`)!);
    const rests = shown === last;
    last = shown;
    return rests && shown !== at[handle] && { shown };
  });
  assert.ok(Math.abs(now.shown - toSeconds) < 0.4, `dragged ${handle} to ${toSeconds}, got ${now.shown}`);
  return now.shown;
}

/** The progress screen never rests, so it cannot be searched. Its one button is where this one is. */
async function startExport() {
  const cancelAt = centre(await find('export'));
  await tap('export');
  return cancelAt;
}

/** The first export asks for permission to show notifications; `pm grant` has answered already. */
async function finishedFile(ms = SLOW) {
  // While it runs, the screen cannot be searched and has no title for us. Any other end is a failure.
  const end = await waitFor('the export to end', () => [title()].find((t) => t && t !== 'Trim and shrink'), ms);
  assert.equal(end, 'Ready to send', shell('logcat -d -s VideoPrep').split('\n').slice(-5).join('\n'));
  const name = textOf('result-name')!;
  assert.deepEqual(partials(), [], 'no partial file is left');
  const local = pull(name);
  decodes(local);
  const made = probe(local);
  // The screen must say what the file says.
  assert.equal((await find('result-size')).text, `${(made.sizeBytes / MB).toFixed(1)} MB`);
  assert.equal((await find('result-resolution')).text, `${made.width} × ${made.height}`);
  assert.ok(Math.abs(seconds((await find('result-length')).text) - made.seconds) <= 0.11);
  return { name, local, made };
}

function assertClip(made: ReturnType<typeof probe>, wantedSeconds: number, maxMb: number) {
  assert.ok(made.sizeBytes <= maxMb * MB, `${made.sizeBytes} bytes is over ${maxMb} MB`);
  assert.ok(
    Math.abs(made.videoSeconds - wantedSeconds) <= TOLERANCE_SECONDS,
    `the video lasts ${made.videoSeconds} s, wanted ${wantedSeconds} s`,
  );
}

const newVideo = async () => {
  await tap('new');
  await waitForTitle('Make a video small enough to send');
};
const pass = (key: string, line: string, value?: unknown) => {
  log(`  PASS ${line}`);
  results[key] = value ?? true;
};

/** The progress in our notification, as Android holds it. */
const notifiedProgress = () => {
  const own = shell('dumpsys notification --noredact').split('NotificationRecord(').filter((r) => r.includes(`pkg=${APP}`));
  const value = own.map((r) => r.match(/android\.progress=Integer \((\d+)\)/)?.[1]).find(Boolean);
  return value === undefined ? undefined : Number(value);
};

/** Waits until an export is really writing, so that stopping it means something. */
const writing = () => waitFor('a growing partial file', () => partialSize() > 200_000, 60_000);

async function run() {
  const prop = (name: string) => shell(`getprop ${name}`);
  const version = (name: string) => JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8')).version;
  const api = Number(prop('ro.build.version.sdk'));
  results.environment = {
    date: new Date().toISOString(),
    device: `${prop('ro.product.model')} (emulator: ${prop('ro.kernel.qemu') === '1' || prop('ro.boot.qemu') === '1'})`,
    apiLevel: api,
    build: 'release APK, arm64-v8a',
    versions: {
      ...Object.fromEntries(['expo', 'react-native', 'react'].map((n) => [n, version(n)])),
      media3: readFileSync('modules/video-prep/android/build.gradle', 'utf8').match(/media3 = '([\d.]+)'/)![1],
    },
    ffmpeg: execFileSync('ffmpeg', ['-version'], { encoding: 'utf8' }).split('\n')[0],
  };
  log(JSON.stringify(results.environment));

  log('making the test videos');
  const clips = makeClips('.verify/clips');
  adb('install', '-r', APK);
  shell(`pm clear ${APP}`);
  shell(`rm -rf ${EXPORTS} ${ON_DEVICE}; mkdir -p ${ON_DEVICE}`);
  if (api >= 33) shell(`pm grant ${APP} android.permission.POST_NOTIFICATIONS`);
  openApp();
  await waitForTitle('Make a video small enough to send', 60_000);
  screenshot('docs/screenshots/1-start.png');

  log('\n0. control: a video that already fits is left alone');
  await pick(clips.landscape);
  await waitForTitle('Trim and shrink');
  await setTarget('500');
  assert.match((await find('estimate')).text, /^Already 12\.\d MB$/);
  assert.equal(byId('export')!.enabled, false);
  assert.deepEqual(listing(), []);
  pass('unchanged', 'the app offers no export and makes no file');

  log('\n1. a cut at a key frame is copied, not converted');
  const original = packets(clips.landscape);
  const end = await drag('end', 7, CLIP_SECONDS);
  await setTarget('25');
  await waitFor('the copy plan', () => /Full quality/.test(textOf('plan') ?? ''));
  screenshot('docs/screenshots/2-trim.png');
  await startExport();
  const copy = await finishedFile();
  assertClip(copy.made, end, 25);
  const copied = packets(copy.local);
  assert.deepEqual(copied.map((p) => p.hash), original.slice(0, copied.length).map((p) => p.hash));
  screenshot('docs/screenshots/3-result.png');
  pass('copy', `0 to ${end} s: all ${copied.length} compressed frames are identical to the original's`, copy.made);
  await newVideo();

  log('\n2. a cut between key frames: convert, or start at the key frame before it');
  await pick(clips.landscape);
  await waitForTitle('Trim and shrink');
  const from = await drag('start', 5.1, CLIP_SECONDS);
  assert.ok(from % GOP > 0.2, 'the start must not be on a key frame');
  await setTarget('25');
  const wantedKey = Math.floor(from / GOP) * GOP;
  await find('copy-from');
  assert.ok(nodes().some((n) => n.text === `Start at 0:0${wantedKey}.0 to keep full quality`));
  await startExport();
  const exact = await finishedFile();
  assertClip(exact.made, CLIP_SECONDS - from, 25);
  assert.equal(firstFrameInSource(exact.local, clips.landscape), Math.round(from * FPS), 'the first picture is the one at the cut');
  pass('exactCut', `${from} s to the end: converted, starts exactly there`, exact.made);
  await newVideo();
  await pick(clips.landscape);
  await waitForTitle('Trim and shrink');
  await drag('start', 5.1, CLIP_SECONDS);
  await setTarget('25');
  await find('copy-from');
  await tap('copy-from');
  await waitFor('the copy plan', () => /Full quality/.test(textOf('plan') ?? ''));
  await startExport();
  const moved = await finishedFile();
  assertClip(moved.made, CLIP_SECONDS - wantedKey, 25);
  const expected = original.filter((p) => p.seconds >= wantedKey - 0.001).map((p) => p.hash);
  const got = packets(moved.local).map((p) => p.hash);
  assert.deepEqual(got, expected.slice(0, got.length));
  pass('copyFromKeyFrame', `moved to the key frame at ${wantedKey} s: ${got.length} identical frames`, moved.made);
  await newVideo();

  log('\n3. small targets');
  await pick(clips.landscape);
  await waitForTitle('Trim and shrink');
  await setTarget('0.1');
  assert.equal((await find('estimate')).text, 'Too small to watch');
  assert.match((await find('plan')).text, /^Use at least [\d.]+ MB, or keep at most \d+:[\d.]+\.$/);
  assert.equal(byId('export')!.enabled, false);
  screenshot('docs/screenshots/4-too-small.png');
  pass('refused', textOf('plan')!);
  await setTarget('2');
  await startExport();
  const small = await finishedFile();
  assertClip(small.made, CLIP_SECONDS, 2);
  assert.equal(small.made.codec, 'h264');
  assert.ok(small.made.height < 1080);
  assert.equal(small.made.audio, 'aac');
  const passes = shell('logcat -d -s VideoPrep').match(/pass \d: \d+ bytes/g)?.slice(-2).join(', then ');
  pass('landscape', `12.4 MB to ${small.made.sizeBytes} bytes, limit 2 MB, ${small.made.width}x${small.made.height} (last passes: ${passes})`, small.made);
  await newVideo();

  log('\n4. a rotated portrait video stays upright');
  assert.deepEqual(topAndBottom(clips.portrait), ['red', 'blue'], 'control: the source is upright');
  await pick(clips.portrait);
  await waitForTitle('Trim and shrink');
  await setTarget('2');
  await startExport();
  const portrait = await finishedFile();
  assertClip(portrait.made, CLIP_SECONDS, 2);
  assert.ok(portrait.made.height > portrait.made.width, 'portrait after rotation');
  assert.ok(Math.abs(portrait.made.width / portrait.made.height - 9 / 16) < 0.01, 'the shape is kept');
  assert.deepEqual(topAndBottom(portrait.local), ['red', 'blue']);
  pass('portrait', `${portrait.made.width}x${portrait.made.height}, red still on top`, portrait.made);
  await newVideo();

  log('\n5. a silent video');
  await pick(clips.silent);
  await waitForTitle('Trim and shrink');
  await setTarget('2');
  await startExport();
  const silent = await finishedFile();
  assertClip(silent.made, CLIP_SECONDS, 2);
  assert.equal(silent.made.audio, null);
  pass('silent', 'exported, and no audio track was invented', silent.made);
  await newVideo();

  log('\n6. damaged files');
  const before = listing();
  await pick(clips.corrupt);
  await waitForTitle('This video is damaged');
  pass('corrupt', 'half a download is refused when it is opened');
  await pick(clips.cutoff);
  const opened = await waitFor('an answer', () => ['Trim and shrink', 'This video is damaged'].find((t) => t === title()));
  if (opened === 'Trim and shrink') {
    await setTarget('2');
    await startExport();
    await waitForTitle('This video is damaged', SLOW);
    screenshot('docs/screenshots/5-damaged.png');
  }
  assert.deepEqual(listing(), before, 'a failed export leaves no file');
  pass('cutoff', `a video whose data stops half way: refused ${opened === 'Trim and shrink' ? 'during the export' : 'when opened'}, no file left`);

  log('\n7. cancel');
  await restart();
  await pick(clips.long);
  await waitForTitle('Trim and shrink');
  await setTarget('10');
  let cancelAt = await startExport();
  await writing();
  screenshot('docs/screenshots/6-progress.png');
  assert.equal(partials().length, 1);
  shell(`input tap ${cancelAt.x} ${cancelAt.y}`);
  await waitForTitle('Cancelled');
  await sleep(1000);
  assert.deepEqual(listing(), before, 'neither a partial nor a finished file');
  await waitFor('the service to stop', () => !serviceForeground());
  pass('cancel', 'the partial file existed, and is gone');

  log('\n8. the process dies in the middle');
  await tap('back');
  await waitForTitle('Trim and shrink');
  await startExport();
  await writing();
  const oldPid = pid();
  shell(`am force-stop ${APP}`);
  assert.equal(pid(), '');
  assert.equal(partials().length, 1, 'control: the kill leaves a partial file behind');
  openApp();
  await waitForTitle('The export was interrupted');
  assert.deepEqual(listing(), before);
  assert.notEqual(pid(), oldPid);
  screenshot('docs/screenshots/7-interrupted.png');
  pass('killed', 'the partial file was left by the kill, removed by the next start, and the app says so');
  await tap('back');
  await waitForTitle('Make a video small enough to send');

  log('\n9. in the background');
  await pick(clips.long);
  await waitForTitle('Trim and shrink');
  await setTarget('10');
  await startExport();
  await writing();
  shell('input keyevent KEYCODE_HOME');
  await sleep(1000);
  const service = serviceForeground();
  assert.ok(service, 'the service is in the foreground');
  // 8192 is mediaProcessing (Android 15 and later), 1 is dataSync.
  assert.equal(service.type, api >= 35 ? 8192 : 1);
  const seen: number[] = [];
  const running = pid();
  await waitFor('the finished notification', () => {
    const progress = notifiedProgress();
    if (progress !== undefined && progress !== seen.at(-1)) seen.push(progress);
    return shell('dumpsys notification --noredact').includes('Your video is ready');
  }, SLOW);
  assert.ok(seen.filter((p) => p > 0 && p < 100).length >= 3, `progress seen: ${seen}`);
  assert.match(shell('dumpsys notification --noredact'), /android\.text=String \([^)\n]*-small(-\d+)?\.mp4\)/, 'the notification names the finished file');
  assert.equal(pid(), running, 'the same process finished the export');
  openApp();
  const background = await finishedFile();
  assertClip(background.made, 60, 10);
  pass('background', `service type ${service.type}, progress ${seen.join(' ')}, then the notification`, background.made);
  await newVideo();

  log('\n10. the original disappears');
  let remote = await pick(clips.landscape);
  await waitForTitle('Trim and shrink');
  await setTarget('2');
  shell(`rm ${remote}`);
  const kept = listing();
  await tap('export');
  await waitForTitle('The original video is gone');
  assert.deepEqual(listing(), kept);
  pass('missingBefore', 'deleted before the export: refused, no file');
  await restart();
  remote = await pick(clips.long);
  await waitForTitle('Trim and shrink');
  await setTarget('10');
  await startExport();
  await writing();
  shell(`rm ${remote}`);
  const outcome = await waitFor('a defined end', () =>
    ['Ready to send', 'The original video is gone'].find((t) => t === title()), SLOW);
  if (outcome === 'Ready to send') {
    // Linux keeps a deleted file readable for a process that has it open.
    assertClip((await finishedFile()).made, 60, 10);
    await newVideo();
  } else {
    assert.deepEqual(listing(), kept);
    await restart();
  }
  pass('missingDuring', `deleted during the export: "${outcome}"`, outcome);

  log('\n11. HDR');
  await pick(clips.hdr);
  await waitForTitle('Trim and shrink');
  assert.match((await find('plan')).text, /./);
  await setTarget('2');
  assert.match((await find('plan')).text, /HDR becomes standard colour/);
  await startExport();
  const hdr = await waitFor('a defined end', () =>
    ['Ready to send', 'This phone cannot convert HDR video'].find((t) => t === title()), SLOW);
  if (hdr === 'Ready to send') {
    const { made } = await finishedFile();
    assertClip(made, 6, 2);
    assert.ok(!['smpte2084', 'arib-std-b67'].includes(made.transfer), `still HDR: ${made.transfer}`);
    pass('hdr', `converted to standard colour (${made.transfer})`, made);
  } else {
    assert.deepEqual(partials(), []);
    pass('hdr', 'this emulator cannot convert HDR; the app says so and leaves no file', hdr);
  }
}

/** Our service, if Android has it in the foreground, with its type as a number. Android 14 prints the type without 0x. */
function serviceForeground() {
  const dump = shell(`dumpsys activity services ${APP}`);
  if (!/isForeground=true/.test(dump)) return undefined;
  return { type: Number(`0x${dump.match(/isForeground=true.*?types=(?:0x)?([0-9a-f]+)/is)?.[1]}`) };
}

async function restart() {
  shell(`am force-stop ${APP}`);
  openApp();
  await waitFor('the app', () => title());
  if (byId('back')) await tap('back');
  if (byId('new')) await tap('new');
  await waitForTitle('Make a video small enough to send');
}

try {
  await run();
  writeFileSync('docs/evidence/verify-results.json', JSON.stringify(results, null, 2) + '\n');
  log('\nALL CHECKS PASSED');
} catch (error) {
  log(`\nFAILED: ${(error as Error).stack}`);
  try {
    screenshot('.verify/failure.png');
    writeFileSync('.verify/logcat.txt', adb('logcat', '-d', '-t', '3000'));
    log('see .verify/failure.png and .verify/logcat.txt');
  } catch {
    // The device itself may be the problem.
  }
  process.exitCode = 1;
} finally {
  try {
    shell(`rm -rf ${ON_DEVICE}`);
    adb('uninstall', APP);
  } catch (error) {
    log(`cleanup: ${(error as Error).message}`);
  }
  rmSync(PULLED, { recursive: true, force: true });
}
