// Decides how to reach a target size. Pure: no React, no native code.
import type { EncodeSettings, Trim, VideoInfo } from '../modules/video-prep/src/types.ts';

/** Bits per pixel per frame for H.264. Rules of thumb, not measurements. */
export const GOOD_BPP = 0.08;
export const MIN_BPP = 0.04;

/** Share of the budget we plan to use. An encoder treats the bitrate as a goal, not a limit. */
export const SAFETY = 0.95;
/** A copied range can be denser than the file's average. */
export const COPY_MARGIN = 1.1;

const SHORT_SIDES = [1080, 720, 540, 480, 360];
const AUDIO_HIGH = 128_000;
const AUDIO_LOW = 64_000;
/** Below this total, spend the bits on the picture. */
const AUDIO_HIGH_FROM = 1_000_000;

/** MP4 bookkeeping: a fixed part plus index entries for every frame and audio packet. */
const FIXED_BYTES = 8_000;
const BYTES_PER_SAMPLE = 16;
const AUDIO_SAMPLES_PER_SECOND = 47;

const COPYABLE_VIDEO = ['video/avc', 'video/hevc'];
const AAC = 'audio/mp4a-latm';

export type Plan =
  /** Already small enough and not trimmed: there is nothing to do. */
  | { kind: 'unchanged' }
  | { kind: 'copy'; estimatedBytes: number; fallback: EncodeSettings | null }
  | {
      kind: 'encode';
      estimatedBytes: number;
      settings: EncodeSettings;
      /** Starting here instead would allow a copy without any quality loss. */
      copyFromMs: number | null;
    }
  /** Cannot be watchable at this size. Says what would work. */
  | { kind: 'refused'; minBytes: number; maxDurationMs: number };

/**
 * The size a viewer sees. Pixels that are not square are stretched along their longer side, so no
 * detail is lost. A 90 or 270 degree rotation swaps the sides.
 */
export function displaySize(video: Pick<VideoInfo, 'storedWidth' | 'storedHeight' | 'pixelRatio' | 'rotation'>) {
  const width = Math.round(video.storedWidth * Math.max(1, video.pixelRatio));
  const height = Math.round(video.storedHeight / Math.min(1, video.pixelRatio));
  return video.rotation % 180 === 0 ? { width, height } : { width: height, height: width };
}

/**
 * Average frames per second. Phones record at a variable rate, so the rate written in the header
 * can be wrong; counting frames cannot.
 */
export function averageFps(video: Pick<VideoInfo, 'frameCount' | 'durationMs'>): number {
  if (!video.frameCount) return 30;
  return Math.min(240, Math.max(1, (video.frameCount * 1000) / video.durationMs));
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** The source size first, then smaller steps. Never larger than the source. */
function sizes(video: VideoInfo) {
  const { width, height } = displaySize(video);
  const short = Math.min(width, height);
  const smaller = SHORT_SIDES.filter((side) => side < short).map((side) => ({
    width: even((width * side) / short),
    height: even((height * side) / short),
  }));
  return [{ width: even(width), height: even(height) }, ...smaller];
}

/** From the file size: headers often leave the video bitrate out, and some state a wrong one. */
function sourceVideoBitrate(video: VideoInfo) {
  const total = (video.sizeBytes * 8000) / video.durationMs;
  return Math.max(1, total - (video.audio?.bitrate ?? 0));
}

/** What the audio track costs, and whether it must be encoded to cost that. */
function audioAt(video: VideoInfo, limit: number): { bitrate: number; encode: number | null } {
  const { audio } = video;
  if (!audio) return { bitrate: 0, encode: null };
  if (audio.mime === AAC && audio.bitrate && audio.bitrate <= limit) {
    return { bitrate: audio.bitrate, encode: null };
  }
  const bitrate = Math.min(limit, audio.bitrate ?? limit);
  return { bitrate, encode: bitrate };
}

/** `keyFrameMs` is the last key frame at or before the start, or null while it is unknown. */
export function planExport(video: VideoInfo, trim: Trim, maxBytes: number, keyFrameMs: number | null): Plan {
  const durationMs = trim.endMs - trim.startMs;
  if (!(durationMs > 0 && trim.startMs >= 0 && trim.endMs <= video.durationMs && maxBytes > 0)) {
    throw new RangeError('The trim must lie inside the video and the target must be positive');
  }
  if (durationMs === video.durationMs && video.sizeBytes <= maxBytes) return { kind: 'unchanged' };

  const encoded = planEncode(video, durationMs, maxBytes);

  const copyBytes = (ms: number) => Math.round((video.sizeBytes * ms) / video.durationMs) + FIXED_BYTES;
  const canCopyFrom = (startMs: number) =>
    COPYABLE_VIDEO.includes(video.videoMime) &&
    video.pixelRatio === 1 && // Media3 converts every other video, whatever we ask for
    (!video.audio || video.audio.mime === AAC) &&
    copyBytes(trim.endMs - startMs) * COPY_MARGIN <= maxBytes;

  // Frames after a key frame only store what changed since it. A copy that starts anywhere else
  // would have nothing to build its first frames on.
  const startsOnKeyFrame = keyFrameMs !== null && Math.abs(trim.startMs - keyFrameMs) < 0.5;
  if (startsOnKeyFrame && canCopyFrom(trim.startMs)) {
    return {
      kind: 'copy',
      estimatedBytes: copyBytes(durationMs),
      fallback: encoded.kind === 'encode' ? encoded.settings : null,
    };
  }
  if (encoded.kind === 'refused') return encoded;
  return { ...encoded, copyFromMs: keyFrameMs !== null && !startsOnKeyFrame && canCopyFrom(keyFrameMs) ? keyFrameMs : null };
}

function planEncode(video: VideoInfo, durationMs: number, maxBytes: number) {
  const seconds = durationMs / 1000;
  const fps = averageFps(video);
  const indexBitrate = (fps + (video.audio ? AUDIO_SAMPLES_PER_SECOND : 0)) * BYTES_PER_SAMPLE * 8;
  const mediaBitrate = ((maxBytes * SAFETY - FIXED_BYTES) * 8) / seconds - indexBitrate;
  const sourceBitrate = sourceVideoBitrate(video);
  const candidates = sizes(video);
  const smallest = candidates[candidates.length - 1];

  /** Never ask for more than the source has: it only adds bytes. */
  const needs = (size: { width: number; height: number }, bpp: number) =>
    Math.min(sourceBitrate, size.width * size.height * fps * bpp);

  const choose = (size: { width: number; height: number }, audio: ReturnType<typeof audioAt>) => {
    const videoBitrate = Math.floor(Math.min(sourceBitrate, mediaBitrate - audio.bitrate));
    const settings: EncodeSettings = { ...size, videoBitrate, audioBitrate: audio.encode };
    const bits = (videoBitrate + audio.bitrate + indexBitrate) * seconds;
    return { kind: 'encode' as const, settings, estimatedBytes: Math.round(bits / 8 + FIXED_BYTES) };
  };

  for (const limit of mediaBitrate >= AUDIO_HIGH_FROM ? [AUDIO_HIGH, AUDIO_LOW] : [AUDIO_LOW]) {
    const audio = audioAt(video, limit);
    const size = candidates.find((s) => mediaBitrate - audio.bitrate >= needs(s, GOOD_BPP));
    if (size) return choose(size, audio);
  }

  const audio = audioAt(video, AUDIO_LOW);
  const minimum = needs(smallest, MIN_BPP);
  if (mediaBitrate - audio.bitrate >= minimum) return choose(smallest, audio);

  const bytesPerSecond = (minimum + audio.bitrate + indexBitrate) / 8;
  return {
    kind: 'refused' as const,
    minBytes: Math.ceil((bytesPerSecond * seconds + FIXED_BYTES) / SAFETY) + 1,
    maxDurationMs: Math.max(0, Math.floor(((maxBytes * SAFETY - FIXED_BYTES) / bytesPerSecond) * 1000)),
  };
}
