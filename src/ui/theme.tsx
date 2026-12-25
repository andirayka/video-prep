import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export const COLORS = {
  ink: '#0b0b0f',
  muted: '#44444c',
  line: '#8a8a94',
  paper: '#ffffff',
  soft: '#eeeef4',
  good: '#0a6b2d',
  bad: '#a3161b',
  action: '#1d4ed8',
  handle: '#ffc400',
};

/** Every screen: one title, its content, and the actions at the bottom within reach of a thumb. */
export function Screen(props: { title: string; children?: ReactNode; actions: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.screen, { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 16 }]}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" testID="title" style={styles.title}>{props.title}</Text>
        {props.children}
      </ScrollView>
      <View style={styles.actions}>{props.actions}</View>
    </View>
  );
}

export function Button(props: {
  title: string;
  onPress: () => void;
  testID: string;
  outline?: boolean;
  disabled?: boolean;
}) {
  const color = props.disabled ? COLORS.line : COLORS.action;
  return (
    <Pressable
      testID={props.testID}
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[styles.button, { borderColor: color, backgroundColor: props.outline ? COLORS.paper : color }]}
    >
      <Text style={[styles.buttonText, { color: props.outline ? color : COLORS.paper }]}>{props.title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.paper },
  content: { paddingHorizontal: 28, gap: 16, paddingBottom: 16 },
  title: { fontSize: 32, fontWeight: '800', color: COLORS.ink },
  actions: { paddingHorizontal: 28, gap: 12, paddingTop: 8 },
  button: { minHeight: 56, paddingHorizontal: 16, borderRadius: 14, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontSize: 20, fontWeight: '800', textAlign: 'center' },
});
