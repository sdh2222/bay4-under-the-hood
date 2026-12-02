import type { SnapConfig } from '@metamask/snaps-cli';

const config: SnapConfig = {
  input: 'src/index.tsx',
  server: {
    port: 8080,
  },
  stats: {
    // The CLI warns on any "Buffer" substring in the bundle. Ours is only
    // `ArrayBuffer.isView` (viem/noble), so the warning is a false positive.
    buffer: false,
  },
};

export default config;
