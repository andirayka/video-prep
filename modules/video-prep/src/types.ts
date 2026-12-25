// The whole contract between TypeScript and Kotlin. Contract.kt mirrors it.

/** Everything the planner needs to know about a video, read from the file itself. */
export type VideoInfo = {
  uri: string;
  name: string;
  sizeBytes: number;
  durationMs: number;
  /** As stored in the file. A phone held upright stores a landscape picture plus a rotation. */
  storedWidth: number;
  storedHeight: number;
  /** Width of one stored pixel divided by its height. 1 for almost every video. */
  pixelRatio: number;
  /** Clockwise degrees a player turns the stored picture: 0, 90, 180 or 270. */
  rotation: number;
  /** Real number of frames. Null when Android cannot tell. */
  frameCount: number | null;
  videoMime: string;
  hdr: boolean;
  /** `bitrate` is in bits per second, null when the file does not say. */
  audio: { mime: string; bitrate: number | null } | null;
};

/** May have fractions: key frames rarely fall on whole milliseconds. */
export type Trim = { startMs: number; endMs: number };

export type EncodeSettings = {
  /** As the viewer sees it, with square pixels and after rotation. */
  width: number;
  height: number;
  videoBitrate: number;
  /** Null keeps the audio track as it is (or there is none). */
  audioBitrate: number | null;
};

export type ExportRequest = {
  uri: string;
  trim: Trim;
  /** A hard limit: a larger file is never delivered. */
  maxBytes: number;
  /** Used to check free space before starting. */
  estimatedBytes: number;
  /** Copy the streams. Only valid when the trim starts on a key frame and the pixels are square. */
  copy: boolean;
  /** How to encode. With `copy`, the fallback if the copied file is over the limit. */
  encode: EncodeSettings | null;
};

/** The closed set of failures. Kotlin maps every exception to one of these. */
export const ERROR_CODES = [
  'busy',
  'source_missing',
  'source_unreadable',
  'no_video',
  'unsupported_codec',
  'hdr_unsupported',
  'no_space',
  'over_target',
  'time_limit',
  'not_allowed',
  'failed',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Pushed on every change and readable at any time, so a restarted screen can catch up. */
export type ExportState =
  | { status: 'idle' }
  /** `progress` is 0 to 1, or null while Media3 cannot tell yet. Every pass after the first follows a file that came out too large. */
  | { status: 'running'; sourceName: string; progress: number | null; pass: number }
  | {
      status: 'done';
      result: VideoInfo;
      /** Null if the original can no longer be read. */
      source: VideoInfo | null;
      /** Null when the result was found again after the process was restarted. */
      videoStream: 'copied' | 'encoded' | null;
    }
  /** `detail` is the exception chain, for logs. Show the sentence for `code` to people. */
  | { status: 'failed'; code: ErrorCode; detail: string }
  | { status: 'cancelled' }
  /** The process died during an export. The partial file is already deleted. */
  | { status: 'interrupted'; sourceName: string };

export type VideoPrep = {
  /** Rejects with an ErrorCode in `code`. */
  inspect(uri: string): Promise<VideoInfo>;
  /** The last key frame at or before `atMs`. */
  keyFrameBefore(uri: string, atMs: number): Promise<number>;
  /** File URIs of small pictures, evenly spread. Null where a picture could not be read. */
  thumbnails(uri: string, count: number, heightPx: number): Promise<(string | null)[]>;
  /** Resolves once the export has been accepted. Rejects with `busy`, `source_missing` or `not_allowed`. */
  startExport(request: ExportRequest): Promise<void>;
  /** Resolves after the partial file is deleted. */
  cancelExport(): Promise<void>;
  getState(): Promise<ExportState>;
  /** Forgets a finished, failed or interrupted export. Files that were delivered stay. */
  dismiss(): Promise<void>;
  addListener(event: 'onState', listener: (state: ExportState) => void): { remove(): void };
};
