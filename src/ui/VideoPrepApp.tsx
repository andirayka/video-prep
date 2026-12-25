import * as DocumentPicker from 'expo-document-picker';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import VideoPrep from '../../modules/video-prep';
import type { ErrorCode, ExportState } from '../../modules/video-prep';
import { ERROR_TEXT, errorCode } from '../messages.ts';
import { EditScreen } from './EditScreen';
import type { Draft } from './EditScreen';
import { ResultScreen } from './ResultScreen';
import { Button, COLORS, Screen } from './theme';

/** Shows exactly one screen: what the native export says first, then what the user is editing. */
export function VideoPrepApp() {
  const [state, setState] = useState<ExportState | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problem, setProblem] = useState<ErrorCode | null>(null);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    let changed = false;
    const subscription = VideoPrep.addListener('onState', (next) => {
      changed = true;
      setState(next);
    });
    // An export may be running, or have ended, while there was no screen. An event is newer.
    void VideoPrep.getState().then((now) => {
      if (!changed) setState(now);
    });
    return () => subscription.remove();
  }, []);

  async function pick() {
    const picked = await DocumentPicker.getDocumentAsync({ type: 'video/*', copyToCacheDirectory: false });
    if (picked.canceled) return;
    setOpening(true);
    try {
      const video = await VideoPrep.inspect(picked.assets[0].uri);
      setProblem(null);
      setDraft({ video, trim: { startMs: 0, endMs: video.durationMs }, target: '10' });
    } catch (error) {
      setDraft(null);
      setProblem(errorCode(error));
    } finally {
      setOpening(false);
    }
  }
  const back = () => void VideoPrep.dismiss();

  if (!state) return <View style={{ flex: 1, backgroundColor: COLORS.paper }} />;
  switch (state.status) {
    case 'running':
      return <RunningScreen state={state} />;
    case 'done':
      return (
        <ResultScreen
          done={state}
          onNew={() => {
            setDraft(null);
            back();
          }}
        />
      );
    case 'failed':
      return (
        <Notice {...ERROR_TEXT[state.code]} bad detail={state.detail}>
          <Button testID="back" title="Back" onPress={back} />
        </Notice>
      );
    case 'cancelled':
      return (
        <Notice title="Cancelled" help="The unfinished file was deleted.">
          <Button testID="back" title="Back" onPress={back} />
        </Notice>
      );
    case 'interrupted':
      return (
        <Notice
          title="The export was interrupted"
          help={`The app was closed while it worked on ${state.sourceName}. The unfinished file was deleted. Start again when you are ready.`}
          bad
        >
          <Button testID="back" title="OK" onPress={back} />
        </Notice>
      );
    case 'idle':
      break;
  }

  if (opening) return <Notice title="Opening the video" help="One moment." />;
  if (problem) {
    return (
      <Notice {...ERROR_TEXT[problem]} bad>
        <Button testID="pick" title="Pick a video" onPress={pick} />
        {draft && <Button testID="back" title="Back" outline onPress={() => setProblem(null)} />}
      </Notice>
    );
  }
  if (draft) {
    return (
      <EditScreen
        draft={draft}
        onChange={setDraft}
        onPickAnother={pick}
        onError={(error) => setProblem(errorCode(error))}
      />
    );
  }
  return (
    <Notice title="Make a video small enough to send" help="Pick a video, cut out the part you need and choose a size.">
      <Button testID="pick" title="Pick a video" onPress={pick} />
    </Notice>
  );
}

function Notice(props: { title: string; help: string; bad?: boolean; detail?: string; children?: React.ReactNode }) {
  return (
    <Screen title={props.title} actions={props.children}>
      <View style={[styles.bar, { backgroundColor: props.bad ? COLORS.bad : COLORS.action }]} />
      <Text testID="help" style={styles.help}>{props.help}</Text>
      {props.detail && <Text testID="detail" style={styles.detail}>{props.detail}</Text>}
    </Screen>
  );
}

function RunningScreen({ state }: { state: Extract<ExportState, { status: 'running' }> }) {
  const percent = state.progress === null ? null : Math.round(state.progress * 100);
  return (
    <Screen
      title="Making your video"
      actions={<Button testID="cancel" title="Cancel" outline onPress={() => void VideoPrep.cancelExport()} />}
    >
      <Text testID="progress" style={styles.percent}>{percent === null ? 'Starting' : `${percent}%`}</Text>
      <View
        accessibilityRole="progressbar"
        accessibilityValue={percent === null ? undefined : { min: 0, max: 100, now: percent }}
        style={styles.track}
      >
        <View style={[styles.done, { width: `${percent ?? 0}%` }]} />
      </View>
      <Text style={styles.help}>
        {state.pass === 2
          ? 'The first try came out too large. Trying again with a lower quality.'
          : `${state.sourceName}\nYou can leave the app. It goes on in the background.`}
      </Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  bar: { width: 64, height: 8, borderRadius: 4 },
  help: { fontSize: 22, lineHeight: 30, color: COLORS.ink },
  detail: { fontSize: 14, color: COLORS.muted },
  percent: { fontSize: 72, fontWeight: '800', color: COLORS.ink, fontVariant: ['tabular-nums'] },
  track: { height: 20, borderRadius: 10, backgroundColor: COLORS.soft, overflow: 'hidden' },
  done: { height: '100%', backgroundColor: COLORS.action },
});
