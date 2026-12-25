import { useEffect, useMemo, useRef, useState } from 'react';
import { Image, PanResponder, StyleSheet, View } from 'react-native';
import type { Trim } from '../../modules/video-prep';
import { formatTime } from '../messages.ts';
import { moveHandle, STEP_MS } from '../trim.ts';
import type { Handle } from '../trim.ts';
import { COLORS } from './theme';

const HANDLE = 40;
const HEIGHT = 88;
/** A finger that moves less than this only touches the handle. A touch must not move a start that is off the steps. */
const TOUCH = 4;

type Props = {
  durationMs: number;
  trim: Trim;
  thumbnails: (string | null)[];
  onChange: (trim: Trim) => void;
};

/**
 * The handles sit outside the selected part. They can therefore be 40 points wide and still never
 * cover each other, however short the clip is.
 */
export function Timeline(props: Props) {
  const { durationMs, trim, thumbnails } = props;
  const [width, setWidth] = useState(0);
  const track = Math.max(1, width - 2 * HANDLE);
  const x = (ms: number) => (ms / durationMs) * track;

  return (
    <View style={styles.box} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <View style={styles.strip} importantForAccessibility="no-hide-descendants">
        {thumbnails.map((uri, i) =>
          uri ? <Image key={i} source={{ uri }} style={styles.thumbnail} /> : <View key={i} style={styles.thumbnail} />,
        )}
      </View>
      {width > 0 && (
        <>
          <View pointerEvents="none" style={[styles.outside, { left: HANDLE, width: x(trim.startMs) }]} />
          <View pointerEvents="none" style={[styles.outside, { left: HANDLE + x(trim.endMs), right: HANDLE }]} />
          <View
            pointerEvents="none"
            style={[styles.frame, { left: HANDLE + x(trim.startMs), width: x(trim.endMs - trim.startMs) }]}
          />
          <TrimHandle {...props} handle="start" left={x(trim.startMs)} msPerPoint={durationMs / track} />
          <TrimHandle {...props} handle="end" left={HANDLE + x(trim.endMs)} msPerPoint={durationMs / track} />
        </>
      )}
    </View>
  );
}

function TrimHandle(props: Props & { handle: Handle; left: number; msPerPoint: number }) {
  const { handle, trim, left } = props;
  const at = handle === 'start' ? trim.startMs : trim.endMs;

  // The responder is made once and must read the current values when a finger moves.
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });
  const responder = useMemo(() => {
    let from = 0;
    let dragging = false;
    const position = () => (handle === 'start' ? latest.current.trim.startMs : latest.current.trim.endMs);
    const moveBy = (points: number) => {
      dragging ||= Math.abs(points) >= TOUCH;
      if (!dragging) return;
      const { trim: now, durationMs, msPerPoint, onChange } = latest.current;
      const next = moveHandle(now, handle, from + points * msPerPoint, durationMs);
      if (next.startMs !== now.startMs || next.endMs !== now.endMs) onChange(next);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      // The screen scrolls. A drag that began on a handle stays with the handle.
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        from = position();
        dragging = false;
      },
      onPanResponderMove: (_, gesture) => moveBy(gesture.dx),
      // A busy phone can skip the last moves, and `dx` does not include where the finger was lifted.
      onPanResponderRelease: ({ nativeEvent }, gesture) => moveBy(nativeEvent.pageX - gesture.x0),
    });
  }, [handle]);

  const nudge = (steps: number) =>
    props.onChange(moveHandle(trim, handle, at + steps * STEP_MS, props.durationMs));

  return (
    <View
      {...responder.panHandlers}
      testID={`trim-${handle}`}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={handle === 'start' ? 'Start of the clip' : 'End of the clip'}
      accessibilityValue={{ text: formatTime(at) }}
      accessibilityActions={[
        { name: 'increment', label: 'Later' },
        { name: 'decrement', label: 'Earlier' },
        { name: 'later-second', label: 'One second later' },
        { name: 'earlier-second', label: 'One second earlier' },
      ]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === 'increment') nudge(1);
        if (nativeEvent.actionName === 'decrement') nudge(-1);
        if (nativeEvent.actionName === 'later-second') nudge(10);
        if (nativeEvent.actionName === 'earlier-second') nudge(-10);
      }}
      hitSlop={{ top: 12, bottom: 12, [handle === 'start' ? 'left' : 'right']: 8 }}
      style={[styles.handle, handle === 'start' ? styles.startHandle : styles.endHandle, { left }]}
    >
      <View style={styles.grip} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { height: HEIGHT, justifyContent: 'center' },
  strip: { flexDirection: 'row', height: HEIGHT - 8, marginHorizontal: HANDLE, backgroundColor: COLORS.soft },
  thumbnail: { flex: 1, height: '100%', resizeMode: 'cover' },
  outside: { position: 'absolute', top: 4, bottom: 4, backgroundColor: 'rgba(255,255,255,0.75)' },
  frame: { position: 'absolute', top: 0, bottom: 0, borderTopWidth: 5, borderBottomWidth: 5, borderColor: COLORS.handle },
  handle: {
    position: 'absolute', top: 0, bottom: 0, width: HANDLE,
    backgroundColor: COLORS.handle, alignItems: 'center', justifyContent: 'center',
  },
  startHandle: { borderTopLeftRadius: 14, borderBottomLeftRadius: 14 },
  endHandle: { borderTopRightRadius: 14, borderBottomRightRadius: 14 },
  grip: { width: 5, height: 34, borderRadius: 3, backgroundColor: COLORS.ink },
});
