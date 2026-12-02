// snaps-jest 10.2.4 depends on @metamask packages that ship ESM only
// (@metamask/utils 12 and others). Jest 30 can require() them natively on
// Node >= 24.9 when Node runs with --experimental-vm-modules (see the test script).
module.exports = {
  preset: '@metamask/snaps-jest',
  testMatch: ['<rootDir>/test/**/*.test.ts?(x)'],
  transform: {
    '^.+\\.tsx?$': [
      'ts-jest',
      {
        tsconfig: {
          jsx: 'react-jsx',
          jsxImportSource: '@metamask/snaps-sdk',
          module: 'commonjs',
          esModuleInterop: true,
          isolatedModules: true,
        },
      },
    ],
  },
};
