let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume();
  }
  return audioCtx;
}

/** Call inside a direct user click/tap handler to unlock Web Audio on iOS/Android */
export function unlockAudio(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.01);
  } catch {
    // Ignore unlock errors
  }
}

function playTone(
  freq: number,
  startOffsetSec: number,
  durationSec: number,
  type: OscillatorType,
  volume: number
): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime + startOffsetSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(volume, now + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + durationSec + 0.01);
}

/** Crisp, unmistakable high double-beep + short vibration */
export function playAddedFeedback(soundEnabled = true): void {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    navigator.vibrate(100);
  }
  if (!soundEnabled) return;
  playTone(987.77, 0, 0.09, 'sine', 0.35); // B5
  playTone(1318.51, 0.095, 0.13, 'sine', 0.4); // E6
}

/** Unmistakable low double-buzz + double vibration for duplicates */
export function playDuplicateFeedback(soundEnabled = true): void {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    navigator.vibrate([160, 70, 160]);
  }
  if (!soundEnabled) return;
  playTone(220, 0, 0.14, 'sawtooth', 0.28);
  playTone(165, 0.16, 0.22, 'sawtooth', 0.32);
}

/** Sharp descending error tone for network/server errors */
export function playErrorFeedback(soundEnabled = true): void {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    navigator.vibrate([220, 80, 220]);
  }
  if (!soundEnabled) return;
  playTone(300, 0, 0.15, 'square', 0.22);
  playTone(140, 0.17, 0.25, 'square', 0.25);
}
