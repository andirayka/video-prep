import { useEffect, useState } from 'react';
import { Image, PermissionsAndroid, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import VideoPrep from '../../modules/video-prep';
import type { Trim, VideoInfo } from '../../modules/video-prep';
import { formatSize, formatTime, MB, parseMegabytes, roundUpToTenthMb } from '../messages.ts';
import { planExport } from '../plan.ts';
import type { Plan } from '../plan.ts';
import { MIN_CLIP_MS } from '../trim.ts';
import { Button, COLORS, Screen } from './theme';
import { Timeline } from './Timeline';

const TARGETS = ['5', '10', '25'];
const THUMBNAILS = 8;

export type Draft = { video: VideoInfo; trim: Trim; target: string };

export function EditScreen(props: {
  draft: Draft;
  onChange: (draft: Draft) => void;
  onPickAnother: () => void;
  onError: (error: unknown) => void;
}) {
  const { draft, onChange, onError } = props;
  const { video, trim, target } = draft;
  const [thumbnails, setThumbnails] = useState<(string | null)[]>([]);
  const [keyFrame, setKeyFrame] = useState<{ forStartMs: number; ms: number } | null>(null);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    let active = true;
    // Pictures are a help, not a condition: without them the handles still work.
    VideoPrep.thumbnails(video.uri, THUMBNAILS, 240).then((uris) => active && setThumbnails(uris), () => {});
    return () => {
      active = false;
    };
  }, [video.uri]);

  // Reading the file for every step of a drag is wasteful, so wait until the finger rests.
  useEffect(() => {
    if (trim.startMs === 0) return;
    let active = true;
    const timer = setTimeout(() => {
      VideoPrep.keyFrameBefore(video.uri, trim.startMs).then(
        (ms) => active && setKeyFrame({ forStartMs: trim.startMs, ms }),
        (error) => active && onError(error),
      );
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
    // onError is new on every render and must not restart the timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video.uri, trim.startMs]);

  const known = trim.startMs === 0 || keyFrame?.forStartMs === trim.startMs;
  const keyFrameMs = trim.startMs === 0 ? 0 : known ? keyFrame!.ms : null;
  const megabytes = parseMegabytes(target);
  const maxBytes = megabytes === null ? null : Math.round(megabytes * MB);
  const plan = maxBytes === null ? null : planExport(video, trim, maxBytes, keyFrameMs);
  const ready = known && !starting && (plan?.kind === 'copy' || plan?.kind === 'encode');
  const picture = thumbnails[Math.min(THUMBNAILS - 1, Math.floor((trim.startMs / video.durationMs) * THUMBNAILS))];

  async function start() {
    if (!plan || maxBytes === null || (plan.kind !== 'copy' && plan.kind !== 'encode')) return;
    setStarting(true);
    try {
      if (Number(Platform.Version) >= 33) {
        // Refusing only hides the progress notification. The export runs either way.
        await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS!);
      }
      await VideoPrep.startExport({
        uri: video.uri,
        trim,
        maxBytes,
        estimatedBytes: plan.estimatedBytes,
        copy: plan.kind === 'copy',
        encode: plan.kind === 'copy' ? plan.fallback : plan.settings,
      });
    } catch (error) {
      onError(error);
    } finally {
      setStarting(false);
    }
  }

  return (
    <Screen
      title="Trim and shrink"
      actions={
        <>
          <Button testID="export" title="Make the video" onPress={start} disabled={!ready} />
          <Button testID="pick-another" title="Pick another" outline onPress={props.onPickAnother} />
        </>
      }
    >
      {picture ? <Image source={{ uri: picture }} style={styles.picture} /> : <View style={styles.picture} />}
      <Timeline
        durationMs={video.durationMs}
        trim={trim}
        thumbnails={thumbnails}
        onChange={(next) => onChange({ ...draft, trim: next })}
      />
      <View style={styles.times}>
        <Text testID="start-time" style={styles.time}>{formatTime(trim.startMs)}</Text>
        <Text testID="clip-length" style={styles.length}>{formatTime(trim.endMs - trim.startMs)} long</Text>
        <Text testID="end-time" style={styles.time}>{formatTime(trim.endMs)}</Text>
      </View>

      <Text style={styles.label}>Small enough to send</Text>
      <View style={styles.targets}>
        {TARGETS.map((mb) => (
          <Pressable
            key={mb}
            testID={`target-${mb}`}
            accessibilityRole="radio"
            accessibilityState={{ checked: target === mb }}
            accessibilityLabel={`${mb} megabytes`}
            onPress={() => onChange({ ...draft, target: mb })}
            style={[styles.target, target === mb && styles.targetChosen]}
          >
            <Text style={[styles.targetText, target === mb && { color: COLORS.paper }]}>{mb}</Text>
          </Pressable>
        ))}
        <TextInput
          testID="target-input"
          accessibilityLabel="Maximum size in megabytes"
          value={target}
          onChangeText={(text) => onChange({ ...draft, target: text })}
          keyboardType="decimal-pad"
          selectTextOnFocus
          style={styles.input}
        />
        <Text style={styles.targetText}>MB</Text>
      </View>

      <PlanText plan={plan} video={video} />
      {plan?.kind === 'encode' && plan.copyFromMs !== null && (
        <Button
          testID="copy-from"
          title={`Start at ${formatTime(plan.copyFromMs)} to keep full quality`}
          outline
          onPress={() => onChange({ ...draft, trim: { ...trim, startMs: plan.copyFromMs! } })}
        />
      )}
    </Screen>
  );
}

function PlanText({ plan, video }: { plan: Plan | null; video: VideoInfo }) {
  const [big, small] = describe(plan, video);
  const bad = plan === null || plan.kind === 'refused';
  return (
    <View accessibilityLiveRegion="polite" style={styles.plan}>
      <Text testID="estimate" style={[styles.estimate, bad && { color: COLORS.bad }]}>{big}</Text>
      <Text testID="plan" style={styles.detail}>{small}</Text>
    </View>
  );
}

function describe(plan: Plan | null, video: VideoInfo): [string, string] {
  if (!plan) return ['Type a size', 'For example 8 or 2.5 megabytes.'];
  const now = formatSize(video.sizeBytes);
  switch (plan.kind) {
    case 'unchanged':
      return [`Already ${now}`, 'It fits as it is. Trim it, or send the original.'];
    case 'copy':
      return [`About ${formatSize(plan.estimatedBytes)}`, `Now ${now}. Full quality: the video is cut, not converted.`];
    case 'encode': {
      const { width, height } = plan.settings;
      const hdr = video.hdr ? ' HDR becomes standard colour.' : '';
      return [`About ${formatSize(plan.estimatedBytes)}`, `Now ${now}. Converted to ${width} × ${height}.${hdr}`];
    }
    case 'refused': {
      const size = `Use at least ${roundUpToTenthMb(plan.minBytes)} MB`;
      const shorter = plan.maxDurationMs >= MIN_CLIP_MS
        ? `, or keep at most ${formatTime(Math.floor(plan.maxDurationMs / 100) * 100)}`
        : '';
      return ['Too small to watch', `${size}${shorter}.`];
    }
  }
}

const styles = StyleSheet.create({
  picture: { height: 170, borderRadius: 14, backgroundColor: COLORS.ink, resizeMode: 'contain' },
  times: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  time: { fontSize: 20, fontWeight: '700', color: COLORS.ink, fontVariant: ['tabular-nums'] },
  length: { fontSize: 18, color: COLORS.muted, fontVariant: ['tabular-nums'] },
  label: { fontSize: 20, fontWeight: '800', color: COLORS.ink },
  targets: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  target: {
    minWidth: 52, height: 52, borderRadius: 12, borderWidth: 2, borderColor: COLORS.action,
    alignItems: 'center', justifyContent: 'center',
  },
  targetChosen: { backgroundColor: COLORS.action },
  targetText: { fontSize: 20, fontWeight: '800', color: COLORS.action },
  input: {
    flex: 1, height: 52, borderRadius: 12, borderWidth: 2, borderColor: COLORS.line,
    fontSize: 20, fontWeight: '700', color: COLORS.ink, paddingHorizontal: 12,
  },
  plan: { gap: 4 },
  estimate: { fontSize: 28, fontWeight: '800', color: COLORS.ink },
  detail: { fontSize: 18, lineHeight: 25, color: COLORS.muted },
});
