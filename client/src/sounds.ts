type AuctionSound = "bid" | "outbid" | "sold" | "win" | "unsold";

let audioContext: AudioContext | undefined;

function getAudioContext(): AudioContext | undefined {
  if (typeof window === "undefined" || !window.AudioContext) return undefined;
  audioContext ??= new window.AudioContext();
  return audioContext;
}

export function unlockAuctionAudio(): void {
  const context = getAudioContext();
  if (context?.state === "suspended") void context.resume();
}

export function playAuctionSound(sound: AuctionSound): void {
  const context = getAudioContext();
  if (!context) return;

  const notes = sound === "win" ? [523, 659, 784, 1046] : sound === "sold" ? [660, 880, 1100] : sound === "unsold" ? [440, 330] : sound === "outbid" ? [520, 390] : [740];
  const schedule = () => {
    notes.forEach((frequency, index) => {
      const start = context.currentTime + index * 0.11;
      const oscillator = context.createOscillator();
      const volume = context.createGain();
      oscillator.type = sound === "unsold" ? "triangle" : "sine";
      oscillator.frequency.setValueAtTime(frequency, start);
      volume.gain.setValueAtTime(0.0001, start);
      volume.gain.exponentialRampToValueAtTime(sound === "bid" ? 0.08 : 0.12, start + 0.02);
      volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
      oscillator.connect(volume);
      volume.connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.2);
    });
  };

  if (context.state === "suspended") void context.resume().then(schedule);
  else schedule();
}