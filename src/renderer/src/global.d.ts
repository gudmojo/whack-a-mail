import type { WhackApi } from '../../shared/types';

declare global {
  interface Window {
    /** Injected by the preload script (src/preload/index.ts). */
    whack: WhackApi;
  }
}

export {};
