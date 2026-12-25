// The rules of the two trim handles. Pure, so that dragging and accessibility actions share them.
import type { Trim } from '../modules/video-prep/src/types.ts';

/** Handles move in steps a person can read on screen. */
export const STEP_MS = 100;
export const MIN_CLIP_MS = 500;

export type Handle = 'start' | 'end';

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Moves one handle. The other one stays; the handles never cross or leave the video. */
export function moveHandle(trim: Trim, handle: Handle, toMs: number, durationMs: number): Trim {
  const gap = Math.min(MIN_CLIP_MS, durationMs);
  const snapped = Math.round(toMs / STEP_MS) * STEP_MS;
  if (handle === 'start') {
    return { ...trim, startMs: clamp(snapped, 0, Math.max(0, trim.endMs - gap)) };
  }
  // The end of a video is rarely on a step, so the last position is the real end.
  const end = toMs >= durationMs - STEP_MS / 2 ? durationMs : snapped;
  return { ...trim, endMs: clamp(end, Math.min(durationMs, trim.startMs + gap), durationMs) };
}
