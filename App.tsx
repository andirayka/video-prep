import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { VideoPrepApp } from './src/ui/VideoPrepApp';

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <VideoPrepApp />
    </SafeAreaProvider>
  );
}
