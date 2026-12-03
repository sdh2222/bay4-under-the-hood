import type { SnapConfig } from '@metamask/snaps-cli';

export default {
  input: './src/snap/index.tsx',
  output: { path: 'snap-dist' },
  polyfills: { buffer: true },
  server: { port: 8080 },
} satisfies SnapConfig;
