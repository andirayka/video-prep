// Makes the test videos on this computer and reads videos back with ffprobe.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const BIG = 256 * 1024 * 1024;
const ffmpeg = (...args: string[]) =>
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'pipe', maxBuffer: BIG });
const ffprobe = (...args: string[]) =>
  execFileSync('ffprobe', ['-v', 'error', '-of', 'json', ...args], { encoding: 'utf8', maxBuffer: BIG });

export const FPS = 30;
/** Seconds between key frames. */
export const GOP = 2;

const tone = (seconds: number) => ['-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${seconds}`];
const picture = (source: string) => ['-f', 'lavfi', '-i', source];
/** Like a phone's camera: regular key frames and no B-frames. */
const h264 = (bitrate: string) => [
  '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-bf', '0',
  '-g', String(FPS * GOP), '-keyint_min', String(FPS * GOP), '-sc_threshold', '0',
  '-b:v', bitrate, '-maxrate', bitrate, '-bufsize', bitrate,
];
const aac = ['-c:a', 'aac', '-b:a', '128k', '-shortest'];
// Noise makes the clip as heavy as real footage. A clean test pattern would compress to nothing.
const pattern = (seconds: number) => `testsrc2=size=1920x1080:rate=${FPS}:duration=${seconds},noise=alls=12:allf=t`;

export const CLIP_SECONDS = 12;
export const LONG_SECONDS = 60;

/** Returns the path of each clip by name. */
export function makeClips(folder: string) {
  mkdirSync(folder, { recursive: true });
  const at = (name: string) => `${folder}/vp-${name}.mp4`;

  ffmpeg(...picture(pattern(CLIP_SECONDS)), ...tone(CLIP_SECONDS), ...h264('8M'), ...aac, at('landscape'));
  ffmpeg('-i', at('landscape'), '-an', '-c', 'copy', at('silent'));
  ffmpeg(...picture(pattern(LONG_SECONDS)), ...tone(LONG_SECONDS), ...h264('8M'), ...aac, at('long'));

  // Upright: red above, blue below. Stored lying on its side with a rotation, as phones do.
  const upright = `color=red:size=1080x960:rate=${FPS}:duration=${CLIP_SECONDS}[a];` +
    `color=blue:size=1080x960:rate=${FPS}:duration=${CLIP_SECONDS}[b];[a][b]vstack,noise=alls=12:allf=t,transpose=cclock[v]`;
  ffmpeg('-filter_complex', upright, ...tone(CLIP_SECONDS), '-map', '[v]', '-map', '0:a', ...h264('8M'), ...aac, `${folder}/stored.mp4`);
  ffmpeg('-display_rotation', '-90', '-i', `${folder}/stored.mp4`, '-c', 'copy', at('portrait'));

  // HDR10: ten bits, BT.2020 colours, PQ brightness.
  ffmpeg(
    ...picture(`testsrc2=size=1280x720:rate=${FPS}:duration=6`), ...tone(6),
    '-c:v', 'libx265', '-preset', 'veryfast', '-pix_fmt', 'yuv420p10le', '-tag:v', 'hvc1', '-b:v', '6M',
    '-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc',
    '-x265-params', 'log-level=error:hdr10=1:repeat-headers=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc',
    ...aac, at('hdr'),
  );

  // Half of a download. The index is at the end, so nothing can be read.
  const whole = readFileSync(at('landscape'));
  writeFileSync(at('corrupt'), whole.subarray(0, whole.length / 2));
  // The index is at the start and promises twelve seconds. The data stops half way.
  ffmpeg('-i', at('landscape'), '-c', 'copy', '-movflags', '+faststart', `${folder}/fast.mp4`);
  const fast = readFileSync(`${folder}/fast.mp4`);
  writeFileSync(at('cutoff'), fast.subarray(0, fast.length / 2));

  const names = ['landscape', 'silent', 'long', 'portrait', 'hdr', 'corrupt', 'cutoff'] as const;
  return Object.fromEntries(names.map((name) => [name, at(name)])) as Record<(typeof names)[number], string>;
}

export function probe(path: string) {
  const { streams, format } = JSON.parse(ffprobe('-show_streams', '-show_format', path));
  const video = streams.find((s: any) => s.codec_type === 'video');
  const audio = streams.find((s: any) => s.codec_type === 'audio');
  const rotation = Number(video.side_data_list?.find((d: any) => d.rotation !== undefined)?.rotation ?? 0);
  const turned = Math.abs(rotation) % 180 === 90;
  return {
    sizeBytes: Number(format.size),
    seconds: Number(format.duration),
    videoSeconds: Number(video.duration),
    codec: video.codec_name as string,
    transfer: (video.color_transfer ?? 'unknown') as string,
    rotation,
    // What a viewer sees, after rotation.
    width: (turned ? video.height : video.width) as number,
    height: (turned ? video.width : video.height) as number,
    audio: (audio?.codec_name ?? null) as string | null,
  };
}

/** A fingerprint of every compressed frame. Equal lists mean the stream was copied, not converted. */
export function packets(path: string) {
  const { packets: all } = JSON.parse(ffprobe('-select_streams', 'v:0', '-show_packets', '-show_data_hash', 'md5', path));
  return all.map((p: any) => ({ seconds: Number(p.pts_time), key: p.flags.startsWith('K'), hash: p.data_hash as string })) as
    { seconds: number; key: boolean; hash: string }[];
}

/** Average colour of the top and the bottom of the upright picture, one second in. */
export function topAndBottom(path: string) {
  const colour = (y: string) => {
    const rgb = ffmpeg('-ss', '1', '-i', path, '-frames:v', '1', '-vf', `crop=iw:ih/4:0:${y},scale=1:1:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
    return rgb[0] > rgb[2] ? 'red' : 'blue';
  };
  return [colour('0'), colour('ih*3/4')];
}

/** The number of the source frame that looks most like the first frame of a clip made from it. */
export function firstFrameInSource(clip: string, source: string) {
  const size = 320 * 180;
  const grey = (path: string, ...only: string[]) =>
    ffmpeg('-i', path, '-map', '0:v', ...only, '-vf', 'scale=320:180:flags=area,format=gray', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-');
  const first = grey(clip, '-frames:v', '1');
  const all = grey(source);
  let best = { frame: -1, difference: Infinity };
  for (let frame = 0; frame < all.length / size; frame++) {
    let difference = 0;
    for (let i = 0; i < size; i++) difference += Math.abs(first[i] - all[frame * size + i]);
    if (difference < best.difference) best = { frame, difference };
  }
  return best.frame;
}

/** Decodes everything. Throws if any frame is broken. */
export function decodes(path: string) {
  execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', path, '-f', 'null', '-'], { stdio: 'pipe' });
}
