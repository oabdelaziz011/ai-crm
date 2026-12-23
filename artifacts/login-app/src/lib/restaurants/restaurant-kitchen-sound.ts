/** Kitchen ticket alert — a repeating square ring, distinct from the desk chat chime. */

let sharedCtx: AudioContext | null = null;
let lastPlayAt = 0;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedCtx) sharedCtx = new Ctx();
  return sharedCtx;
}

export function playRestaurantKitchenRing(): void {
  const now = Date.now();
  if (now - lastPlayAt < 900) return;
  lastPlayAt = now;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    void ctx.resume();
    const playBurst = (startOffset: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(740, ctx.currentTime + startOffset);
      osc.frequency.setValueAtTime(520, ctx.currentTime + startOffset + 0.12);
      const t0 = ctx.currentTime + startOffset;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.09, t0 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.3);
    };
    playBurst(0);
    playBurst(0.34);
    playBurst(0.68);
  } catch {
    /* autoplay / unsupported */
  }
}
