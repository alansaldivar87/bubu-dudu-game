import { VoiceBank, type VoiceCharacter, type VoiceFlavor } from './VoiceBank';
import { MusicSystem } from './MusicSystem';

export class AudioSystem {
  private context: AudioContext | null = null;
  private unlocked = false;
  /** The original main theme (MusicSystem.ts) — starts the instant the context unlocks. */
  private readonly music = new MusicSystem();

  /**
   * One babble bank per character (§11: they communicate by babbling, never in
   * words). Built eagerly so the samples are already downloading while the
   * player is still reading the spawn frame; they only need the context to
   * decode, which happens on the first tap.
   */
  private readonly voices: Record<VoiceCharacter, VoiceBank> = {
    bubu: new VoiceBank('bubu'),
    dudu: new VoiceBank('dudu'),
  };

  constructor() {
    const unlock = () => {
      void this.unlock();
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
  }

  async unlock(): Promise<void> {
    if (this.unlocked) return;
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    this.context = new AudioContextClass();
    await this.context.resume();
    this.unlocked = true;
    for (const voice of Object.values(this.voices)) voice.attach(this.context);
    // Same unlock gate as every SFX below: the theme never plays before the
    // first tap/keypress resumes the context (autoplay policy, no startle).
    this.music.start(this.context, this.context.destination);
  }

  /** Whether the main theme loop is currently playing (diagnostics). */
  get musicPlaying(): boolean {
    return this.music.isPlaying;
  }

  /** Master level for the background theme, separate from SFX (0-1). */
  setMusicVolume(value: number): void {
    this.music.setVolume(value);
  }

  /** One babble syllable from a character. No-op until the context unlocks. */
  say(character: VoiceCharacter, flavor: VoiceFlavor = 'chirp'): void {
    this.voices[character].say(flavor);
  }

  /** Diagnostics row: whether the real sample bank loaded, and how much talking. */
  get voiceStats(): { source: 'samples' | 'synth'; samples: number; lines: number } {
    const bubu = this.voices.bubu;
    const dudu = this.voices.dudu;
    return {
      source: bubu.hasSamples || dudu.hasSamples ? 'samples' : 'synth',
      samples: bubu.sampleCount + dudu.sampleCount,
      lines: bubu.spokenLines + dudu.spokenLines,
    };
  }

  pickup(index: number): void {
    if (!this.context || this.context.state !== 'running') return;
    const oscillator = this.context.createOscillator();
    const gain = this.context.createGain();
    const now = this.context.currentTime;

    oscillator.type = 'triangle';
    oscillator.frequency.setValueAtTime(320 + index * 22, now);
    oscillator.frequency.exponentialRampToValueAtTime(680 + index * 24, now + 0.12);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
    oscillator.connect(gain).connect(this.context.destination);
    oscillator.start(now);
    oscillator.stop(now + 0.2);
  }

  /** Low whump on every swing — throwing the punch, whether or not it lands. */
  punch(): void {
    if (!this.context || this.context.state !== 'running') return;
    const oscillator = this.context.createOscillator();
    const gain = this.context.createGain();
    const now = this.context.currentTime;

    oscillator.type = 'triangle';
    oscillator.frequency.setValueAtTime(150, now);
    oscillator.frequency.exponentialRampToValueAtTime(65, now + 0.09);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.1, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
    oscillator.connect(gain).connect(this.context.destination);
    oscillator.start(now);
    oscillator.stop(now + 0.14);
  }

  /** Woody thwack when a swing connects with a tree or breakable. */
  thwack(): void {
    if (!this.context || this.context.state !== 'running') return;
    const oscillator = this.context.createOscillator();
    const gain = this.context.createGain();
    const now = this.context.currentTime;

    oscillator.type = 'square';
    oscillator.frequency.setValueAtTime(190, now);
    oscillator.frequency.exponentialRampToValueAtTime(95, now + 0.06);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.07, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);
    oscillator.connect(gain).connect(this.context.destination);
    oscillator.start(now);
    oscillator.stop(now + 0.11);
  }

  /** Cartoon pop when a breakable bursts into chips. */
  pop(): void {
    if (!this.context || this.context.state !== 'running') return;
    const oscillator = this.context.createOscillator();
    const gain = this.context.createGain();
    const now = this.context.currentTime;

    oscillator.type = 'triangle';
    oscillator.frequency.setValueAtTime(520, now);
    oscillator.frequency.exponentialRampToValueAtTime(110, now + 0.08);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.09, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.13);
    oscillator.connect(gain).connect(this.context.destination);
    oscillator.start(now);
    oscillator.stop(now + 0.15);
  }

  dispose(): void {
    this.music.dispose();
    for (const voice of Object.values(this.voices)) voice.dispose();
    void this.context?.close();
    this.context = null;
  }
}
