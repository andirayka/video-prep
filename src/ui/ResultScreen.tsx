import * as Sharing from 'expo-sharing';
import { StyleSheet, Text, View } from 'react-native';
import type { ExportState, VideoInfo } from '../../modules/video-prep';
import { formatSize, formatTime } from '../messages.ts';
import { displaySize } from '../plan.ts';
import { Button, COLORS, Screen } from './theme';

type Done = Extract<ExportState, { status: 'done' }>;

const HOW = {
  copied: 'Cut without converting. The quality is untouched.',
  encoded: 'Converted to fit the size you chose.',
};

export function ResultScreen({ done, onNew }: { done: Done; onNew: () => void }) {
  return (
    <Screen
      title="Ready to send"
      actions={
        <>
          <Button testID="share" title="Share" onPress={() => void Sharing.shareAsync(done.result.uri, { mimeType: 'video/mp4' })} />
          <Button testID="new" title="New video" outline onPress={onNew} />
        </>
      }
    >
      <Text testID="result-name" style={styles.name}>{done.result.name}</Text>
      {done.videoStream && <Text testID="how" style={styles.name}>{HOW[done.videoStream]}</Text>}
      <Facts id="result" heading="New file" video={done.result} strong />
      {done.source
        ? <Facts id="source" heading="Original" video={done.source} />
        : <Text style={styles.name}>The original can no longer be read.</Text>}
    </Screen>
  );
}

function Facts(props: { id: string; heading: string; video: VideoInfo; strong?: boolean }) {
  const { id, video } = props;
  const { width, height } = displaySize(video);
  return (
    <View style={[styles.card, props.strong && styles.strong]}>
      <Text style={styles.heading}>{props.heading}</Text>
      <Text testID={`${id}-size`} style={styles.size}>{formatSize(video.sizeBytes)}</Text>
      <Text testID={`${id}-length`} style={styles.fact}>{formatTime(video.durationMs)} long</Text>
      <Text testID={`${id}-resolution`} style={styles.fact}>{width} × {height}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  name: { fontSize: 18, lineHeight: 25, color: COLORS.muted },
  card: { borderRadius: 16, padding: 18, gap: 4, backgroundColor: COLORS.soft },
  strong: { backgroundColor: COLORS.paper, borderWidth: 3, borderColor: COLORS.good },
  heading: { fontSize: 18, fontWeight: '700', color: COLORS.muted },
  size: { fontSize: 38, fontWeight: '800', color: COLORS.ink },
  fact: { fontSize: 20, fontWeight: '600', color: COLORS.ink },
});
