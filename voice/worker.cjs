// One speech engine in its own thread, so X-Plane readings and callouts never
// wait for it. role "hear": Parakeet, sound to text. role "speak": Kokoro.
const { parentPort, workerData } = require('node:worker_threads');
const { join } = require('node:path');
const { existsSync } = require('node:fs');
const sherpa = require('sherpa-onnx-node');
const { trim, sane } = require('./sound.cjs');
const { role, dir, threads } = workerData;

let engine;
const bpeVocab = join(dir, 'bpe.vocab'), guided = role === 'hear' && existsSync(bpeVocab);   // expected words need the model's word list
if (role === 'hear') {
  const config = {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: { transducer: { encoder: join(dir, 'encoder.int8.onnx'), decoder: join(dir, 'decoder.int8.onnx'), joiner: join(dir, 'joiner.int8.onnx') }, tokens: join(dir, 'tokens.txt'), numThreads: threads, provider: 'cpu', modelType: 'nemo_transducer', ...(guided ? { modelingUnit: 'bpe', bpeVocab } : {}) },
  };
  const search = { decodingMethod: 'modified_beam_search', maxActivePaths: 4, hotwordsScore: 1.5 };
  engine = new sherpa.OfflineRecognizer({ ...config, ...(guided ? search : {}) });
  // the plain way hears short words like "yes" better, the guided way hears names
  let now = guided;
  engine.expect = on => { if (on !== now) { engine.setConfig({ ...config, ...(on ? search : { decodingMethod: 'greedy_search' }) }); now = on; } };
} else {
  engine = new sherpa.OfflineTts({
    model: { kokoro: { model: join(dir, 'model.onnx'), voices: join(dir, 'voices.bin'), tokens: join(dir, 'tokens.txt'), dataDir: join(dir, 'espeak-ng-data') }, numThreads: threads, provider: 'cpu' },
    maxNumSentences: 1,
  });
}

const jobs = {
  hear({ samples, words }) {
    const sound = trim(samples), listen = names => {
      engine.expect(Boolean(names));
      const s = names ? engine.createStream(names) : engine.createStream();
      s.acceptWaveform({ sampleRate: 16000, samples: sound });
      engine.decode(s);
      return engine.getResult(s).text.trim();
    };
    const plain = listen();
    if (!guided || !words?.length || !plain) return { text: plain };
    const named = listen(words.join('/'));   // hears names, but may invent them in a pause: the plain result is the judge
    return { text: sane(named, plain, words) ? named : plain };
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
