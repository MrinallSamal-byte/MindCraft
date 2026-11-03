// Zero-dependency procedural Web Audio sound synthesizer for Mindcraft.
// Synthesizes retro Minecraft-style sound effects on the fly: block placement pops,
// block breaking crunches, water splashes, footsteps and jumps.

let ctx = null;
let muted = false;

try {
  muted = localStorage.getItem("mindcraft_muted") === "true";
} catch {
  muted = false;
}

function getContext() {
  if (muted) return null;
  if (!ctx && (globalThis.AudioContext || globalThis.webkitAudioContext)) {
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    ctx = new AudioCtx();
  }
  if (ctx && ctx.state === "suspended") {
    ctx.resume().catch(() => {});
  }
  return ctx;
}

export function isMuted() {
  return muted;
}

export function toggleMute() {
  muted = !muted;
  try {
    localStorage.setItem("mindcraft_muted", muted ? "true" : "false");
  } catch {}
  return muted;
}

// Block place pop
export function playPlace() {
  const c = getContext();
  if (!c) return;
  const now = c.currentTime;
  const osc = c.createOscillator();
  const gain = c.createGain();

  osc.type = "triangle";
  osc.frequency.setValueAtTime(140, now);
  osc.frequency.exponentialRampToValueAtTime(260, now + 0.05);

  gain.gain.setValueAtTime(0.25, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

  osc.connect(gain);
  gain.connect(c.destination);
  osc.start(now);
  osc.stop(now + 0.1);
}

// Block break crunch
export function playBreak() {
  const c = getContext();
  if (!c) return;
  const now = c.currentTime;

  // Noise buffer
  const bufferSize = c.sampleRate * 0.12;
  const buffer = c.createBuffer(1, bufferSize, c.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < bufferSize; i++) {
    data[i] = Math.random() * 2 - 1;
  }

  const noise = c.createBufferSource();
  noise.buffer = buffer;

  const filter = c.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(800, now);
  filter.frequency.exponentialRampToValueAtTime(120, now + 0.12);

  const gain = c.createGain();
  gain.gain.setValueAtTime(0.35, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

  noise.connect(filter);
  filter.connect(gain);
  gain.connect(c.destination);

  noise.start(now);
  noise.stop(now + 0.12);
}

// Footstep tap
let lastStep = 0;
export function playStep() {
  const nowMs = performance.now();
  if (nowMs - lastStep < 320) return;
  lastStep = nowMs;

  const c = getContext();
  if (!c) return;
  const now = c.currentTime;

  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(90, now);
  osc.frequency.exponentialRampToValueAtTime(40, now + 0.05);

  gain.gain.setValueAtTime(0.12, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);

  osc.connect(gain);
  gain.connect(c.destination);
  osc.start(now);
  osc.stop(now + 0.06);
}

// Jump swoop
let lastJump = 0;
export function playJump() {
  const nowMs = performance.now();
  if (nowMs - lastJump < 280) return;
  lastJump = nowMs;

  const c = getContext();
  if (!c) return;
  const now = c.currentTime;

  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(120, now);
  osc.frequency.exponentialRampToValueAtTime(280, now + 0.15);

  gain.gain.setValueAtTime(0.18, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

  osc.connect(gain);
  gain.connect(c.destination);
  osc.start(now);
  osc.stop(now + 0.18);
}

// Water splash
export function playSplash() {
  const c = getContext();
  if (!c) return;
  const now = c.currentTime;

  const bufferSize = c.sampleRate * 0.22;
  const buffer = c.createBuffer(1, bufferSize, c.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < bufferSize; i++) {
    data[i] = Math.random() * 2 - 1;
  }

  const noise = c.createBufferSource();
  noise.buffer = buffer;

  const filter = c.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.setValueAtTime(600, now);
  filter.Q.value = 2.0;

  const gain = c.createGain();
  gain.gain.setValueAtTime(0.3, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);

  noise.connect(filter);
  filter.connect(gain);
  gain.connect(c.destination);

  noise.start(now);
  noise.stop(now + 0.22);
}
