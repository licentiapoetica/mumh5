// Runs the noise model on a thread of its own, so a slow device never holds up the audio thread, which
// also plays everyone's voice. Frames come from the worklet and go back to it over a port between the two.
import { NoiseModel, type DeepFilterAssets, type NoiseReport } from './denoise-model.ts';

const scope = globalThis as unknown as { onmessage: ((e: MessageEvent) => void) | null; postMessage(m: NoiseReport): void };

scope.onmessage = e => {
  const { assets, port } = e.data as { assets: DeepFilterAssets; port: MessagePort };
  const model = new NoiseModel(assets, msg => scope.postMessage(msg));
  port.onmessage = ({ data }: MessageEvent<{ run: number; pcm: Float32Array<ArrayBuffer> }>) => {
    data.pcm.set(model.process(data.pcm));
    port.postMessage(data, [data.pcm.buffer]);
  };
};
