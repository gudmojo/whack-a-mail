import type { WhackApi } from '../src/shared/types';

declare global {
  interface Window {
    whack: WhackApi;
  }
}

export {};
