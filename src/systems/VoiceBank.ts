import { createSeededRandom } from '../utils/random';

/**
 * Bubu and Dudu do not talk — they babble (GAME_DESIGN §11: no words, and no
 * free-text anything, ever). A "voice" is therefore a bank of interchangeable
 * nonsense syllables plus a set of playback recipes, not a line library.
 *
 * The flavour of a line comes from how a syllable is played, never from which
 * file is picked: rate, trim, envelope and gain. One sample can carry the whole
 * character, and adding a second sample deepens every flavour at once.
 */
export type VoiceFlavor =
  /** Neutral babble — the Talk button. */
  | 'chirp'
  /** Bright and up — waving, collecting, celebrating. */
  | 'happy'
  /** Short, clipped, pitched up — a punch or a jump. Cut so it never drags. */
  | 'effort'
  /** Low and stretched — startled, or "oof". */
  | 'surprise';

type FlavorRecipe = {
  /** Base playback rate. >1 is higher and faster (chipmunked, which is the point). */
  rate: number;
  /** ±fraction of `rate` added per utterance so mashing a button babbles. */
  jitter: number;
  /** Seconds of the source to play, or 0 for all of it. */
  trim: number;
  gain: number;
  /** Release tail in seconds; a trimmed clip needs one or it clicks. */
  release: number;
};

const RECIPES: Record<VoiceFlavor, FlavorRecipe> = {
  chirp: { rate: 1.0, jitter: 0.09, trim: 0, gain: 0.85, release: 0.06 },
  happy: { rate: 1.14, jitter: 0.08, trim: 0, gain: 0.9, release: 0.06 },
  // Trimmed hard: an action button gets a bark, not a sentence. 0.32 s is about
  // one syllable at 1.3× and keeps rapid punches from overlapping into mush.
  effort: { rate: 1.3, jitter: 0.1, trim: 0.32, gain: 0.75, release: 0.05 },
  surprise: { rate: 0.84, jitter: 0.06, trim: 0.5, gain: 0.8, release: 0.08 },
};

/**
 * Build-time discovery of the syllable bank. `import.meta.glob` is resolved by
 * Vite when it bundles, so an EMPTY folder produces an empty record and the game
 * issues no request at all.
 *
 * That is the whole reason this is not a runtime fetch of a manifest: the voice
 * files are gitignored (see `src/assets/voice/README.md`), so on a clean clone a
 * fetch-based bank would 404, and a 404 is a console error — which fails
 * CLAUDE.md's zero-console-error gate for everyone who has not been handed the
 * samples. With a glob, "no samples" is indistinguishable from "no audio code".
 */
const SAMPLE_URLS: Record<string, Record<string, string>> = {
  bubu: import.meta.glob('../assets/voice/bubu/*.{mp3,ogg,wav,m4a}', {
    query: '?url',
    import: 'default',
    eager: true,
  }) as Record<string, string>,
  dudu: import.meta.glob('../assets/voice/dudu/*.{mp3,ogg,wav,m4a}', {
    query: '?url',
    import: 'default',
    eager: true,
  }) as Record<string, string>,
};

export type VoiceCharacter = keyof typeof SAMPLE_URLS;

/** Minimum gap between utterances. Below this a mashed button is just noise. */
const MIN_INTERVAL = 0.11;

/**
 * One character's voice. Samples are fetched as soon as the bank is created
 * (no AudioContext needed for that) and decoded when the context unlocks, so the
 * first button press is not also the first download.
 */
export class VoiceBank {
  /** Decoded syllables, in glob order. Empty until decode finishes — or forever. */
  private readonly buffers: AudioBuffer[] = [];
  private readonly encoded: Promise<ArrayBuffer | null>[];
  private context: AudioContext | null = null;
  private output: GainNode | null = null;
  /** The one live utterance. A second press interrupts it rather than stacking. */
  private voice: AudioBufferSourceNode | null = null;
  private lastPlayedAt = -Infinity;
  private cursor = 0;
  private utterances = 0;
  private decoded = false;
  private disposed = false;
  // Cosmetic, but CLAUDE.md bans Math.random outright — seeded keeps a --freeze
  // capture's audio path as reproducible as its visuals.
  private readonly rng = createSeededRandom(0x6bb0);

  constructor(private readonly character: VoiceCharacter) {
    const urls = Object.keys(SAMPLE_URLS[character])
      .sort()
      .map((key) => SAMPLE_URLS[character][key]);
    this.encoded = urls.map((url) =>
      fetch(url)
        .then((response) => (response.ok ? response.arrayBuffer() : null))
        .catch(() => null),
    );
  }

  /** True once at least one real syllable decoded; false means procedural babble. */
  get hasSamples(): boolean {
    return this.buffers.length > 0;
  }

  get sampleCount(): number {
    return this.buffers.length;
  }

  get spokenLines(): number {
    return this.utterances;
  }

  /** Hand over the unlocked context; decoding starts here and runs in background. */
  attach(context: AudioContext): void {
    if (this.context === context) return;
    this.context = context;
    this.output = context.createGain();
    this.output.gain.value = 1;
    this.output.connect(context.destination);
    void this.decodeAll();
  }

  /**
   * Say one babble syllable. Silent (and free) before the context unlocks, so
   * callers never have to check.
   */
  say(flavor: VoiceFlavor = 'chirp'): void {
    const context = this.context;
    const output = this.output;
    if (!context || !output || context.state !== 'running') return;
    const now = context.currentTime;
    if (now - this.lastPlayedAt < MIN_INTERVAL) return;
    this.lastPlayedAt = now;
    this.utterances += 1;

    // Interrupt rather than layer: two overlapping copies of the same voice read
    // as a glitch, not as a character talking faster.
    this.stopVoice();

    const recipe = RECIPES[flavor];
    const rate = recipe.rate * (1 + (this.rng() * 2 - 1) * recipe.jitter);
    if (this.buffers.length > 0) this.playSample(context, output, recipe, rate, now);
    else this.playSynthetic(context, output, recipe, rate, now);
  }

  dispose(): void {
    this.disposed = true;
    this.stopVoice();
    this.output?.disconnect();
    this.output = null;
    this.context = null;
    this.buffers.length = 0;
  }

  private async decodeAll(): Promise<void> {
    if (this.decoded) return;
    this.decoded = true;
    for (const pending of this.encoded) {
      const bytes = await pending;
      const context = this.context;
      if (!bytes || !context || this.disposed) continue;
      try {
        this.buffers.push(await context.decodeAudioData(bytes.slice(0)));
      } catch {
        // A corrupt or unsupported file must not take the voice down with it:
        // one bad syllable just means the bank is one syllable smaller.
      }
    }
  }

  /**
   * Round-robin, not random pick: with a one-sample bank they are identical, and
   * with three samples a cycle guarantees you hear all of them instead of
   * hearing the same one four times running.
   */
  private playSample(
    context: AudioContext,
    output: GainNode,
    recipe: FlavorRecipe,
    rate: number,
    now: number,
  ): void {
    const buffer = this.buffers[this.cursor % this.buffers.length];
    this.cursor += 1;

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;

    const gain = context.createGain();
    // Source seconds, not output seconds: `trim` is how much tape we play, and
    // the rate decides how long that takes to come out.
    const sourceSeconds = recipe.trim > 0 ? Math.min(recipe.trim, buffer.duration) : buffer.duration;
    const outSeconds = sourceSeconds / rate;
    const attack = 0.012;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(recipe.gain, now + attack);
    gain.gain.setValueAtTime(recipe.gain, now + Math.max(attack, outSeconds - recipe.release));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + outSeconds);

    source.connect(gain).connect(output);
    source.start(now, 0, sourceSeconds);
    source.stop(now + outSeconds + 0.02);
    this.trackVoice(source);
  }

  /**
   * Procedural stand-in when the bank is empty (a clean clone, or CI). Two or
   * three vowel-ish blips on a bandpassed saw, each gliding in pitch — the shape
   * of a babble rather than a beep, so an empty bank still sounds like a
   * character and the feature is verifiable without shipping any audio file.
   */
  private playSynthetic(
    context: AudioContext,
    output: GainNode,
    recipe: FlavorRecipe,
    rate: number,
    now: number,
  ): void {
    // Bubu is the smaller of the two, so its formants sit higher.
    const base = (this.character === 'dudu' ? 300 : 380) * rate;
    const syllables = recipe.trim > 0 && recipe.trim < 0.4 ? 1 : 2 + Math.floor(this.rng() * 2);
    const length = 0.13 / rate;

    // One carrier per utterance, retuned per syllable: a single node keeps the
    // "same voice" through the phrase the way separate oscillators would not.
    const carrier = context.createOscillator();
    carrier.type = 'sawtooth';
    const formant = context.createBiquadFilter();
    formant.type = 'bandpass';
    formant.Q.value = 4.5;
    const envelope = context.createGain();
    envelope.gain.setValueAtTime(0.0001, now);
    carrier.connect(formant).connect(envelope).connect(output);

    let cursor = now;
    for (let index = 0; index < syllables; index += 1) {
      const vowel = 0.78 + this.rng() * 0.7;
      const pitch = base * vowel;
      const end = cursor + length;
      carrier.frequency.setValueAtTime(pitch, cursor);
      carrier.frequency.exponentialRampToValueAtTime(pitch * (1 + (this.rng() - 0.4) * 0.5), end);
      formant.frequency.setValueAtTime(pitch * 2.6, cursor);
      formant.frequency.exponentialRampToValueAtTime(pitch * 1.7, end);
      envelope.gain.exponentialRampToValueAtTime(recipe.gain * 0.22, cursor + length * 0.28);
      envelope.gain.exponentialRampToValueAtTime(0.0001, end);
      // Gap between syllables — this is what makes it read as babble, not a siren.
      cursor = end + length * 0.42;
    }

    carrier.start(now);
    carrier.stop(cursor + 0.03);
    this.trackVoice(carrier);
  }

  /** Remember the live node so the next utterance can cut it short. */
  private trackVoice(node: AudioBufferSourceNode | OscillatorNode): void {
    this.voice = node as AudioBufferSourceNode;
    node.onended = () => {
      if (this.voice === (node as AudioBufferSourceNode)) this.voice = null;
    };
  }

  private stopVoice(): void {
    if (!this.voice) return;
    try {
      this.voice.stop();
    } catch {
      // Already finished or never started — nothing to interrupt.
    }
    this.voice = null;
  }
}
