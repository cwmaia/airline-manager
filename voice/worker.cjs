// One speech engine in its own thread, so X-Plane readings and callouts never
// wait for it. role "hear": Parakeet, sound to text. role "speak": Kokoro.
const { parentPort, workerData } = require('node:worker_threads');
const { join } = require('node:path');
const sherpa = require('sherpa-onnx-node');
const { role, dir, threads } = workerData;

let engine;
if (role === 'hear') {
  engine = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: { transducer: { encoder: join(dir, 'encoder.int8.onnx'), decoder: join(dir, 'decoder.int8.onnx'), joiner: join(dir, 'joiner.int8.onnx') }, tokens: join(dir, 'tokens.txt'), numThreads: threads, provider: 'cpu', modelType: 'nemo_transducer' },
  });
} else {
  engine = new sherpa.OfflineTts({
    model: { kokoro: { model: join(dir, 'model.onnx'), voices: join(dir, 'voices.bin'), tokens: join(dir, 'tokens.txt'), dataDir: join(dir, 'espeak-ng-data') }, numThreads: threads, provider: 'cpu' },
    maxNumSentences: 1,
  });
}

const jobs = {
  hear({ samples }) {
    const s = engine.createStream();
    s.acceptWaveform({ sampleRate: 16000, samples });
    engine.decode(s);
    return { text: engine.getResult(s).text.trim() };
  },
  speak({ text, voice, speed }) {
    const a = engine.generate({ text, sid: voice, speed });
    return { samples: Float32Array.from(a.samples), rate: a.sampleRate };
  },
};
parentPort.on('message', m => {
  try { parentPort.postMessage({ id: m.id, ...jobs[role](m) }); } catch (e) { parentPort.postMessage({ id: m.id, error: e.message }); }
});
parentPort.postMessage({ ready: true });
