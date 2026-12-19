// Push-to-talk recorder: MediaRecorder + an analyser for level metering.

const TYPES = [
  ['audio/webm;codecs=opus', 'webm'],
  ['audio/webm', 'webm'],
  ['audio/mp4;codecs=mp4a.40.2', 'm4a'],
  ['audio/mp4', 'm4a'],
];

export class Recorder {
  constructor() {
    this.stream = null;
    this.rec = null;
    this.chunks = [];
    this.ctx = null;
    this.analyser = null;
    this.startedAt = 0;
    this.ext = 'webm';
    this.mime = '';
  }

  get active() { return !!this.rec && this.rec.state === 'recording'; }

  async start() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot record audio here.');
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const pick = TYPES.find(([t]) => window.MediaRecorder?.isTypeSupported?.(t));
    this.mime = pick?.[0] || '';
    this.ext = pick?.[1] || 'webm';
    this.rec = new MediaRecorder(this.stream, this.mime ? { mimeType: this.mime } : undefined);
    this.chunks = [];
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.rec.start(250);
    this.startedAt = performance.now();
    try {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      const src = this.ctx.createMediaStreamSource(this.stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.6;
      src.connect(this.analyser);
    } catch {
      this.analyser = null;
    }
  }

  elapsed() { return this.startedAt ? (performance.now() - this.startedAt) / 1000 : 0; }

  level() {
    if (!this.analyser) return 0;
    const buf = new Uint8Array(this.analyser.fftSize);
    this.analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += ((v - 128) / 128) ** 2;
    return Math.min(1, Math.sqrt(sum / buf.length) * 3.2);
  }

  stop() {
    return new Promise((resolve) => {
      const rec = this.rec;
      if (!rec || rec.state === 'inactive') { this.#teardown(); resolve(null); return; }
      rec.onstop = () => {
        const type = this.mime.split(';')[0] || rec.mimeType || 'audio/webm';
        const blob = new Blob(this.chunks, { type });
        const duration = this.elapsed();
        this.#teardown();
        resolve({ blob, filename: `voice.${this.ext}`, duration });
      };
      rec.stop();
    });
  }

  cancel() {
    if (this.rec && this.rec.state !== 'inactive') {
      this.rec.onstop = null;
      this.rec.stop();
    }
    this.#teardown();
  }

  #teardown() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
    this.stream = this.rec = this.ctx = this.analyser = null;
    this.startedAt = 0;
  }
}
