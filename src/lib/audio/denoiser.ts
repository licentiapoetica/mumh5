// The noise model in the audio graph: a worklet node on the audio thread and the worker that runs the model
import type { DeepFilterAssets, NoiseReport } from './denoise-model.ts';

export class Denoiser {
  readonly node: AudioWorkletNode;
  private worker: Worker;

  // denoise.worklet.ts must be loaded into the context already
  constructor(ctx: AudioContext, assets: DeepFilterAssets, report: (msg: NoiseReport) => void) {
    this.worker = new Worker(new URL('./denoise.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = e => report(e.data);
    this.worker.onerror = e => { e.preventDefault(); report({ failed: e.message || 'worker did not load' }); };
    try {
      this.node = new AudioWorkletNode(ctx, 'mumh5-denoise', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit',
        processorOptions: { burst: Math.round((ctx.baseLatency || 0) * ctx.sampleRate) }
      });
    } catch (e) {
      this.worker.terminate();
      throw e;
    }
    this.node.port.onmessage = e => report(e.data);
    this.node.onprocessorerror = () => report({ failed: 'Processor error' });
    // Straight from one to the other, so a busy page does not hold up the microphone
    const { port1, port2 } = new MessageChannel();
    this.node.port.postMessage({ model: port1 }, [port1]);
    this.worker.postMessage({ assets, port: port2 }, [port2, assets.model]);
  }

  pause(paused: boolean): void {
    this.node.port.postMessage({ paused });
  }

  close(): void {
    this.node.port.onmessage = null;
    this.node.onprocessorerror = null;
    this.node.disconnect();
    this.node.port.postMessage({ close: true });
    this.worker.onmessage = this.worker.onerror = null;
    this.worker.terminate();
  }
}
