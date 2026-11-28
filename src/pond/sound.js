// Two short wooden taps for a capture. Both cues are synthesized locally.
export function playBoardSound(context, capture) {
  if (context?.state !== "running") return;
  const now = context.currentTime;
  function knock(start, pitch, length, volume) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "triangle";
    oscillator.frequency.setValueAtTime(pitch, start);
    oscillator.frequency.exponentialRampToValueAtTime(pitch * 0.48, start + length);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(volume, start + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.onended = () => {
      oscillator.disconnect();
      gain.disconnect();
    };
    oscillator.start(start);
    oscillator.stop(start + length);
  }
  if (capture) {
    knock(now, 980, 0.035, 0.20);
    knock(now + 0.048, 415, 0.105, 0.24);
  } else {
    knock(now, 650, 0.065, 0.13);
  }
}
