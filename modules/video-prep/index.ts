import { requireNativeModule } from 'expo';

import type { VideoPrep } from './src/types.ts';

export * from './src/types.ts';

export default requireNativeModule<VideoPrep>('VideoPrep');
