// Everything the app says about numbers and failures.
import { ERROR_CODES } from '../modules/video-prep/src/types.ts';
import type { ErrorCode } from '../modules/video-prep/src/types.ts';

/** One megabyte is 1,000,000 bytes here: the stricter reading of a "25 MB" limit. */
export const MB = 1_000_000;

export const ERROR_TEXT: Record<ErrorCode, { title: string; help: string }> = {
  busy: { title: 'Another video is being prepared', help: 'Wait for it to finish, or cancel it first.' },
  source_missing: { title: 'The original video is gone', help: 'It was moved or deleted. Pick it again.' },
  source_unreadable: { title: 'This video is damaged', help: 'It cannot be read to the end. Pick another one.' },
  no_video: { title: 'There is no picture in this file', help: 'Pick a file that contains a video.' },
  unsupported_codec: { title: 'This phone cannot convert this video', help: 'Its format is not supported here.' },
  hdr_unsupported: { title: 'This phone cannot convert HDR video', help: 'Record in standard colour, or pick another video.' },
  no_space: { title: 'Not enough free space', help: 'Delete something from this phone and try again.' },
  over_target: { title: 'It did not get small enough', help: 'Choose a larger size or a shorter part.' },
  time_limit: { title: 'Android stopped the export', help: 'It ran too long in the background. Keep the app open and try again.' },
  not_allowed: { title: 'Android did not allow the export to start', help: 'Keep the app open and try again.' },
  failed: { title: 'The export failed', help: 'Nothing was saved. Try again.' },
};

/** The code of an error thrown by the module. */
export function errorCode(error: unknown): ErrorCode {
  const code = (error as { code?: unknown } | null)?.code;
  return ERROR_CODES.find((known) => known === code) ?? 'failed';
}

export function formatTime(ms: number): string {
  const tenths = Math.round(ms / 100);
  const minutes = Math.floor(tenths / 600);
  const seconds = (tenths % 600) / 10;
  return `${minutes}:${seconds.toFixed(1).padStart(4, '0')}`;
}

export function formatSize(bytes: number): string {
  if (bytes < MB / 10) return `${Math.max(1, Math.round(bytes / 1000))} KB`;
  return `${(bytes / MB).toFixed(1)} MB`;
}

/** Rounds up, so that the size we suggest really works. */
export function roundUpToTenthMb(bytes: number): number {
  return Math.ceil(bytes / (MB / 10)) / 10;
}

/** Accepts what people type: "8", "2.5" and "2,5". */
export function parseMegabytes(text: string): number | null {
  if (!/^\d+([.,]\d+)?$/.test(text.trim())) return null;
  const value = Number(text.trim().replace(',', '.'));
  return value > 0 && value <= 10_000 ? value : null;
}
