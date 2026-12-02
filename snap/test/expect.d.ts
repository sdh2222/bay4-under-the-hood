import type { ComponentOrElement } from '@metamask/snaps-sdk';

// snaps-jest adds its matchers to the `expect` it depends on (Jest 29). The
// tests run on Jest 30, so declare the matcher they use on Jest 30's `expect`.
declare module 'expect' {
  interface Matchers<R extends void | Promise<void>, T = unknown> {
    toRender(component: ComponentOrElement): R;
  }
}
