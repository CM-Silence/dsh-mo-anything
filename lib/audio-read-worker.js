import { createRequire } from 'node:module';

const SAMPLE_RATE = 16_000;
const EVENT_WINDOW = 4 * SAMPLE_RATE;
const EVENT_HOP = 2 * SAMPLE_RATE;
const SPEECH_WINDOW = 20 * SAMPLE_RATE;
const MAX_EVENTS = 24;
const timeOf = (offset, sample) => Math.round((offset + sample / SAMPLE_RATE) * 1000) / 1000;

function audioLevel(samples) {
  return samples.some((amplitude) => Math.abs(amplitude) >= 0.0001);
}

function classify(tagger, { samples, offset }) {
  const byLabel = new Map();
  for (let first = 0; first < samples.length; first += EVENT_HOP) {
    const last = Math.min(first + EVENT_WINDOW, samples.length);
    const part = samples.subarray(first, last);
    if (audioLevel(part)) {
      const padded = part.length < SAMPLE_RATE ? new Float32Array(SAMPLE_RATE) : part;
      if (padded !== part) padded.set(part);
      const stream = tagger.createStream();
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: padded });
      const from = timeOf(offset, first);
      const to = timeOf(offset, last);
      for (const { name, prob } of tagger.compute(stream)) {
        if (!name || !Number.isFinite(prob) || prob < 0.35) continue;
        const spans = byLabel.get(name) ?? [];
        const previous = spans.at(-1);
        if (previous && previous.to >= from) {
          previous.to = to;
          previous.score = Math.max(previous.score, prob);
        } else {
          spans.push({ label: name, from, to, score: prob });
          byLabel.set(name, spans);
        }
      }
    }
    if (last === samples.length) break;
  }
  const events = [...byLabel.values()].flat();
  const selected = events.sort((a, b) => b.score - a.score).slice(0, MAX_EVENTS).sort((a, b) => a.from - b.from || b.score - a.score);
  return { windowSeconds: EVENT_WINDOW / SAMPLE_RATE, moreEvents: events.length > selected.length,
    events: selected.map(({ score, ...event }) => ({ ...event, score: Math.round(score * 100) / 100 })) };
}

function speechBoundary(samples, first) {
  const target = first + SPEECH_WINDOW;
  if (target >= samples.length) return samples.length;
  const step = SAMPLE_RATE / 10;
  let boundary = target;
  let lowest = Infinity;
  // Look for a quiet 100 ms window near the split so chunks are less likely to cut a word.
  for (let at = target - SAMPLE_RATE; at <= target + SAMPLE_RATE && at + step < samples.length; at += step) {
    let energy = 0;
    for (let i = at; i < at + step; i += 4) energy += samples[i] ** 2;
    if (energy < lowest) { lowest = energy; boundary = at + step / 2; }
  }
  return boundary;
}

function transcribe(recognizer, { samples, offset, delivery }) {
  const segments = [];
  let moreText = false;
  let remaining = delivery === 'file' ? 64_000 : 8_000;
  for (let first = 0; first < samples.length;) {
    const last = speechBoundary(samples, first);
    const part = samples.subarray(first, last);
    if (audioLevel(part)) {
      const stream = recognizer.createStream();
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: part });
      recognizer.decode(stream);
      const text = recognizer.getResult(stream).text?.trim();
      if (text) {
        if (text.length > remaining) moreText = true;
        if (remaining) segments.push({ from: timeOf(offset, first), to: timeOf(offset, last), text: text.slice(0, remaining) });
        remaining = Math.max(0, remaining - text.length);
      }
    }
    first = last;
  }
  return { segments, moreText };
}

function loadModel({ runtime, mode, files, language }) {
  const sherpa = createRequire(import.meta.url)(runtime);
  if (mode === 'events') return new sherpa.AudioTagging({
    model: { zipformer: { model: files.model }, provider: 'cpu', numThreads: 2 }, labels: files.labels, topK: 5
  });
  return new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: { whisper: { encoder: files.encoder, decoder: files.decoder, language: language === 'auto' ? '' : language, task: 'transcribe' },
      tokens: files.tokens, provider: 'cpu', numThreads: 2 }
  });
}

let model;
process.once('disconnect', () => process.exit(0));
process.on('message', (request) => {
  try {
    model ??= loadModel(request);
    const result = request.mode === 'events' ? classify(model, request) : transcribe(model, request);
    process.send({ result });
  } catch (error) {
    process.send({ error: error.message });
  }
});
