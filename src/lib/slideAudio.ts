import type { TransitionSound } from './slideTypes';

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      audioCtx = new AudioCtx();
    }
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume();
  }
  return audioCtx;
}

const LOOP_PERIOD_MS: Partial<Record<TransitionSound, number>> = {
  click: 120,
  chime: 900,
  camera: 200,
  coin: 450,
  drum: 350,
  laser: 300,
  bomb: 600,
  typewriter: 120,
  voltage: 300,
};
const DEFAULT_LOOP_PERIOD_MS = 600;

let loopingSoundId: ReturnType<typeof setInterval> | null = null;

export function stopLoopingTransitionSound(): void {
  if (loopingSoundId !== null) {
    clearInterval(loopingSoundId);
    loopingSoundId = null;
  }
}

export function playTransitionSound(sound: TransitionSound, loop?: boolean): void {
  if (loop !== undefined) stopLoopingTransitionSound();
  if (sound === 'none') return;
  renderTransitionSound(sound);
  if (loop) loopingSoundId = setInterval(() => renderTransitionSound(sound), LOOP_PERIOD_MS[sound] ?? DEFAULT_LOOP_PERIOD_MS);
}

function renderTransitionSound(sound: TransitionSound): void {
  if (sound === 'none') return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;

    switch (sound) {
      case 'click': {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(800, now);
        osc.frequency.exponentialRampToValueAtTime(100, now + 0.05);
        gain.gain.setValueAtTime(0.3, now);
        gain.gain.linearRampToValueAtTime(0.01, now + 0.05);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.05);
        break;
      }
      case 'chime': {
        [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, now + i * 0.08);
          gain.gain.setValueAtTime(0.2, now + i * 0.08);
          gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.08 + 0.6);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + i * 0.08);
          osc.stop(now + i * 0.08 + 0.6);
        });
        break;
      }
      case 'camera': {
        // Fast shutter click-click
        [0, 0.06].forEach((offset) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'square';
          osc.frequency.setValueAtTime(1200, now + offset);
          gain.gain.setValueAtTime(0.15, now + offset);
          gain.gain.exponentialRampToValueAtTime(0.01, now + offset + 0.03);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + offset);
          osc.stop(now + offset + 0.03);
        });
        break;
      }
      case 'coin': {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(987.77, now); // B5
        osc.frequency.setValueAtTime(1318.51, now + 0.08); // E6
        gain.gain.setValueAtTime(0.25, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.4);
        break;
      }
      case 'drum': {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(160, now);
        osc.frequency.exponentialRampToValueAtTime(40, now + 0.3);
        gain.gain.setValueAtTime(0.5, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 0.3);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.3);
        break;
      }
      case 'laser': {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(1600, now);
        osc.frequency.exponentialRampToValueAtTime(80, now + 0.25);
        gain.gain.setValueAtTime(0.3, now);
        gain.gain.linearRampToValueAtTime(0.01, now + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.25);
        break;
      }
      case 'bomb': {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(120, now);
        osc.frequency.exponentialRampToValueAtTime(20, now + 0.5);
        gain.gain.setValueAtTime(0.6, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 0.5);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.5);
        break;
      }
      case 'typewriter': {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(2200, now);
        gain.gain.setValueAtTime(0.2, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.04);
        break;
      }
      case 'voltage': {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(150, now);
        osc.frequency.linearRampToValueAtTime(600, now + 0.15);
        gain.gain.setValueAtTime(0.25, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 0.2);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.2);
        break;
      }
      case 'whoosh':
      case 'wind':
      case 'applause': {
        // Noise buffer for atmospheric sounds
        const bufferSize = ctx.sampleRate * 0.4;
        const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < bufferSize; i++) {
          data[i] = Math.random() * 2 - 1;
        }
        const noise = ctx.createBufferSource();
        noise.buffer = buffer;
        const filter = ctx.createBiquadFilter();
        filter.type = sound === 'wind' ? 'lowpass' : 'bandpass';
        filter.frequency.setValueAtTime(sound === 'wind' ? 400 : 900, now);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.2, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 0.38);
        noise.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);
        noise.start(now);
        noise.stop(now + 0.4);
        break;
      }
    }
  } catch {
    // Ignore audio playback errors if audio context blocked by browser policy
  }
}

export function playPresenterSound(type: 'applause' | 'ding' | 'drum' | 'fanfare' | 'timer'): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const now = ctx.currentTime;

  try {
    switch (type) {
      case 'ding': {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1760, now); // A6
        gain.gain.setValueAtTime(0.35, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.8);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.8);
        break;
      }
      case 'fanfare': {
        // C4, E4, G4, C5 brass fanfare chord sequence
        const notes = [261.63, 329.63, 392.00, 523.25];
        notes.forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sawtooth';
          const t = now + idx * 0.12;
          osc.frequency.setValueAtTime(freq, t);
          gain.gain.setValueAtTime(0.2, t);
          gain.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(t);
          osc.stop(t + 0.5);
        });
        break;
      }
      case 'applause': {
        playTransitionSound('applause');
        break;
      }
      case 'drum': {
        playTransitionSound('drum');
        break;
      }
      case 'timer': {
        // Two-tone bell alert
        [880, 1320].forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          const t = now + i * 0.18;
          osc.frequency.setValueAtTime(freq, t);
          gain.gain.setValueAtTime(0.3, t);
          gain.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(t);
          osc.stop(t + 0.6);
        });
        break;
      }
    }
  } catch {
    // Audio synthesis fallback
  }
}

// Presentation Ambient BGM with Smart Audio Ducking
let bgmGainNode: GainNode | null = null;
let bgmOscillators: OscillatorNode[] = [];
let bgmIntervalId: ReturnType<typeof setInterval> | null = null;

export function startPresentationBgm(): boolean {
  const ctx = getAudioContext();
  if (!ctx) return false;
  stopPresentationBgm();

  try {
    bgmGainNode = ctx.createGain();
    bgmGainNode.gain.setValueAtTime(0.18, ctx.currentTime);
    bgmGainNode.connect(ctx.destination);

    // Warm ambient chords sequence (Cmaj7 - Am7 - Fmaj7 - Gsus4)
    const chords = [
      [261.63, 329.63, 392.00, 493.88],
      [220.00, 261.63, 329.63, 392.00],
      [174.61, 261.63, 329.63, 349.23],
      [196.00, 261.63, 293.66, 392.00],
    ];
    let chordIdx = 0;

    const playChord = () => {
      if (!ctx || !bgmGainNode) return;
      const notes = chords[chordIdx % chords.length];
      chordIdx++;
      const now = ctx.currentTime;

      notes.forEach((freq) => {
        const osc = ctx.createOscillator();
        const noteGain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now);

        noteGain.gain.setValueAtTime(0.001, now);
        noteGain.gain.linearRampToValueAtTime(0.05, now + 1.2);
        noteGain.gain.exponentialRampToValueAtTime(0.001, now + 5.5);

        osc.connect(noteGain);
        noteGain.connect(bgmGainNode!);
        osc.start(now);
        osc.stop(now + 5.6);
        bgmOscillators.push(osc);
        osc.onended = () => {
          bgmOscillators = bgmOscillators.filter((item) => item !== osc);
        };
      });
    };

    playChord();
    bgmIntervalId = setInterval(playChord, 5000);
    return true;
  } catch {
    return false;
  }
}

export function stopPresentationBgm(): void {
  if (bgmIntervalId) {
    clearInterval(bgmIntervalId);
    bgmIntervalId = null;
  }
  bgmOscillators.forEach((osc) => {
    try { osc.stop(); } catch { /* ignore */ }
  });
  bgmOscillators = [];
  bgmGainNode = null;
}

export function setPresentationBgmDucking(isDucking: boolean): void {
  const ctx = getAudioContext();
  if (!ctx || !bgmGainNode) return;
  const now = ctx.currentTime;
  const targetGain = isDucking ? 0.035 : 0.18;
  bgmGainNode.gain.cancelScheduledValues(now);
  bgmGainNode.gain.setTargetAtTime(targetGain, now, isDucking ? 0.15 : 0.6);
}
