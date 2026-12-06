export {};
declare global {
  interface Window {
    lambdaDesktop?: {
      readonly distribution?: 'portable' | 'setup';
      onBeforeClose(listener: () => Promise<void>): () => void;
      chooseVcdsLog(): Promise<{ cancelled?: boolean; fileName?: string }>;
      stopVcdsLog(): Promise<void>;
      flushVcdsLog(): Promise<void>;
      onVcdsData(listener: (event: VcdsWireEvent) => void): () => void;
    };
  }
  type VcdsWireEvent = { type: 'chunk'; text: string; fileName: string; encoding: string; updatedAt: number }
    | { type: 'error'; message: string } | { type: 'stopped' };
}
