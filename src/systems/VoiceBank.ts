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
 * Below this a file is taken at face value as one syllable and left alone. Above
 * it, the file is assumed to be a phrase and gets split.
 */
const SYLLABLE_SPLIT_MIN = 0.75;
/** Analysis hop for the loudness envelope. */
const ENVELOPE_HOP = 0.01;
/** Sound quieter than this fraction of the clip's loud percentile is a gap. */
const SILENCE_FRACTION = 0.08;
/** A run of sound shorter than this is a click or a breath, not a syllable. */
const MIN_SYLLABLE = 0.08;
/** A gap shorter than this is inside a syllable, not between two. */
const MIN_GAP = 0.04;
/** Kept either side of a slice so the onset transient survives the cut. */
const SLICE_PAD = 0.015;
/** Silence between syllables of one spoken phrase, before rate scaling. */
const SYLLABLE_GAP = 0.05;

/**
 * Split one decoded file into its syllables on the silences between them.
 *
 * The bank's contract is "one file, one interchangeable syllable" — that is what
 * makes round-robin, `trim` and the flavour recipes work. A file recorded off a
 * phone is a whole PHRASE, and dropping one in breaks all three at once: every
 * `chirp` replays the same two-second run, `effort` always clips the same first
 * 0.32 s, and round-robin over a one-entry bank cycles nothing. Rather than
 * demand hand-chopped files, honour the contract by chopping here.
 *
 * The gate is relative to the clip's own 90th-percentile loudness, not an
 * absolute dB floor, so a quiet recording and a hot one both split correctly.
 * Deterministic — no rng — so a `--freeze` capture stays reproducible.
 *
 * Anything the detector cannot split confidently (fewer than two runs found) is
 * returned whole: a bad split is worse than none, and the caller must always get
 * back at least the audio it handed in.
 */
function sliceSyllables(context: BaseAudioContext, buffer: AudioBuffer): AudioBuffer[] {
  if (buffer.duration < SYLLABLE_SPLIT_MIN) return [buffer];

  const rate = buffer.sampleRate;
  const channels = buffer.numberOfChannels;
  // Summed across channels: a syllable panned hard right is still a syllable,
  // and reading only channel 0 would miss it.
  const mono = new Float32Array(buffer.length);
  for (let c = 0; c < channels; c += 1) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < buffer.length; i += 1) mono[i] += data[i] / channels;
  }

  const hop = Math.max(1, Math.floor(rate * ENVELOPE_HOP));
  const envelope: number[] = [];
  for (let i = 0; i + hop <= mono.length; i += hop) {
    let sum = 0;
    for (let k = i; k < i + hop; k += 1) sum += mono[k] * mono[k];
    envelope.push(Math.sqrt(sum / hop));
  }
  if (envelope.length === 0) return [buffer];

  const ranked = [...envelope].sort((a, b) => a - b);
  // 90th percentile rather than the peak: one stray transient must not drag the
  // gate up until every real syllable falls under it.
  const gate = ranked[Math.floor(ranked.length * 0.9)] * SILENCE_FRACTION;
  if (gate <= 0) return [buffer];

  const minRun = Math.round(MIN_SYLLABLE / ENVELOPE_HOP);
  const minGap = Math.round(MIN_GAP / ENVELOPE_HOP);
  const runs: Array<[number, number]> = [];
  let start = -1;
  let quiet = 0;
  for (let i = 0; i < envelope.length; i += 1) {
    if (envelope[i] > gate) {
      if (start < 0) start = i;
      quiet = 0;
      continue;
    }
    if (start < 0) continue;
    quiet += 1;
    if (quiet < minGap) continue;
    const end = i - quiet + 1;
    if (end - start >= minRun) runs.push([start, end]);
    start = -1;
    quiet = 0;
  }
  if (start >= 0 && envelope.length - start >= minRun) runs.push([start, envelope.length]);
  if (runs.length < 2) return [buffer];

  const pad = Math.round(SLICE_PAD * rate);
  return runs.map(([from, to]) => {
    const begin = Math.max(0, from * hop - pad);
    const finish = Math.min(buffer.length, to * hop + pad);
    const slice = context.createBuffer(channels, finish - begin, rate);
    for (let c = 0; c < channels; c += 1) {
      slice.copyToChannel(buffer.getChannelData(c).subarray(begin, finish), c);
    }
    return slice;
  });
}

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
  /** Nodes of the one live utterance. A second press interrupts it, never stacks. */
  private readonly voices: Array<AudioBufferSourceNode | OscillatorNode> = [];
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

  /**
   * Hand over the unlocked context; decoding starts here and runs in background.
   * `destination` lets the caller park the voice on a shared bus (AudioSystem
   * puts it on the SFX bus so the settings panel's Sound slider actually moves
   * the babble too, instead of leaving voices pinned at full behind a fader
   * that claims to control them).
   */
  attach(context: AudioContext, destination?: AudioNode): void {
    if (this.context === context) return;
    this.context = context;
    this.output = context.createGain();
    this.output.gain.value = 1;
    this.output.connect(destination ?? context.destination);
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
        const decoded = await context.decodeAudioData(bytes.slice(0));
        this.buffers.push(...sliceSyllables(context, decoded));
      } catch {
        // A corrupt or unsupported file must not take the voice down with it:
        // one bad syllable just means the bank is one syllable smaller.
      }
    }
  }

  /**
   * Speak a PHRASE — two or three syllables run together — not a single blip.
   *
   * One press has to produce something that sounds like a small creature saying
   * a thing. A lone syllable does not: it reads as a UI blip, and getting a
   * sentence out of it means hammering the button, which the 0.11 s interrupt
   * guard turns into stutter rather than speech. The synthetic fallback already
   * strings 2–3 blips together for exactly this reason; this is the sample path
   * catching up, so both voices have the same cadence.
   *
   * Syllables are taken round-robin rather than at random: over a seven-syllable
   * bank a cycle guarantees you hear all of them instead of the same one four
   * times running, and `cursor` persists across utterances so consecutive
   * phrases keep advancing through the bank instead of both starting at zero.
   *
   * `effort` stays one syllable on purpose. An action button wants a bark.
   */
  private playSample(
    context: AudioContext,
    output: GainNode,
    recipe: FlavorRecipe,
    rate: number,
    now: number,
  ): void {
    const syllables = recipe.trim > 0 && recipe.trim < 0.4 ? 1 : 2 + Math.floor(this.rng() * 2);
    let cursor = now;

    for (let index = 0; index < syllables; index += 1) {
      const buffer = this.buffers[this.cursor % this.buffers.length];
      this.cursor += 1;

      // A few percent of drift per syllable. Without it a repeated syllable is
      // audibly the same tape twice; with it, it is the same voice twice.
      const syllableRate = rate * (1 + (this.rng() - 0.5) * 0.12);

      const source = context.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = syllableRate;

      const gain = context.createGain();
      // Source seconds, not output seconds: `trim` is how much tape we play, and
      // the rate decides how long that takes to come out.
      const sourceSeconds =
        recipe.trim > 0 ? Math.min(recipe.trim, buffer.duration) : buffer.duration;
      const outSeconds = sourceSeconds / syllableRate;
      const attack = 0.012;
      gain.gain.setValueAtTime(0.0001, cursor);
      gain.gain.exponentialRampToValueAtTime(recipe.gain, cursor + attack);
      gain.gain.setValueAtTime(
        recipe.gain,
        cursor + Math.max(attack, outSeconds - recipe.release),
      );
      gain.gain.exponentialRampToValueAtTime(0.0001, cursor + outSeconds);

      source.connect(gain).connect(output);
      source.start(cursor, 0, sourceSeconds);
      source.stop(cursor + outSeconds + 0.02);
      this.trackVoice(source);

      // Butted straight together the syllables slur into one long vowel; too far
      // apart and it is three separate noises. This gap is what makes it a word.
      cursor += outSeconds + SYLLABLE_GAP / syllableRate;
    }
  }

  /**
   * Procedural stand-in when the bank is empty (a clean clone, or CI). Two or
   * three soft vowel blips, so an empty bank still sounds like a character and
   * the feature is verifiable without shipping any audio file.
   *
   * This used to be a sawtooth through a resonant bandpass whose centre swept
   * from 2.6x the fundamental down to 1.7x, with a +-30% pitch glide inside every
   * syllable. That is not a description of a plush toy; it is a recipe for
   * BRASS. A buzzy all-harmonic source under a moving resonant peak is how you
   * synthesise a muted trumpet, and the glide supplies the slide. Measured on the
   * old settings, the loudest partial sat at 1163 Hz against a 300-560 Hz
   * fundamental -- the energy peak an octave and a half above f0 is the trumpet
   * signature itself, not an incidental colour.
   *
   * Three changes, each aimed at that measurement:
   *
   *   - TRIANGLE carrier, not sawtooth. Odd harmonics only, falling off as 1/n^2
   *     instead of 1/n, which is the difference between a soft "boo" and a buzz.
   *   - LOWPASS at gentle Q, not a resonant bandpass, and its cutoff STEPS per
   *     syllable instead of sweeping. A moving resonant peak is a wah; a stepped
   *     gentle one is a change of vowel.
   *   - Pitch steps between syllables and only inflects +-6% over the last 40% of
   *     one. A little inflection is life; a swoop is a slide trombone.
   *
   * After: the peak sits ON the fundamental (474 Hz for bubu, 345 Hz for dudu),
   * the spectral centroid drops 1762 Hz -> 588 Hz, and energy above 2 kHz falls
   * from 1.4% to zero. Output level is matched to the old one on purpose
   * (RMS 0.018 -> 0.023): the narrow bandpass was throwing most of the signal
   * away, so passing it instead needed roughly a 4x cut in envelope gain to
   * avoid the voice suddenly shouting.
   */
  private playSynthetic(
    context: AudioContext,
    output: GainNode,
    recipe: FlavorRecipe,
    rate: number,
    now: number,
  ): void {
    // Bubu is the smaller of the two, so it speaks higher.
    const base = (this.character === 'dudu' ? 400 : 520) * rate;
    const syllables = recipe.trim > 0 && recipe.trim < 0.4 ? 1 : 2 + Math.floor(this.rng() * 2);
    const length = 0.115 / rate;

    // One carrier per utterance, retuned per syllable: a single node keeps the
    // "same voice" through the phrase the way separate oscillators would not.
    const carrier = context.createOscillator();
    carrier.type = 'triangle';
    const vowelFilter = context.createBiquadFilter();
    vowelFilter.type = 'lowpass';
    vowelFilter.Q.value = 0.9;
    const envelope = context.createGain();
    envelope.gain.setValueAtTime(0.0001, now);
    carrier.connect(vowelFilter).connect(envelope).connect(output);

    let cursor = now;
    for (let index = 0; index < syllables; index += 1) {
      const vowel = 0.86 + this.rng() * 0.34;
      const pitch = base * vowel;
      const end = cursor + length;

      // Hold, then inflect only over the tail. The second `setValueAtTime` is
      // what pins the hold: without it the ramp would start from the previous
      // syllable's value and glide across the whole blip.
      carrier.frequency.setValueAtTime(pitch, cursor);
      carrier.frequency.setValueAtTime(pitch, cursor + length * 0.6);
      carrier.frequency.linearRampToValueAtTime(pitch * (1 + (this.rng() - 0.5) * 0.12), end);

      // Tracks the fundamental so every syllable keeps the same brightness
      // relative to its pitch; the spread is the vowel.
      vowelFilter.frequency.setValueAtTime(pitch * (2.0 + this.rng() * 0.9), cursor);

      envelope.gain.exponentialRampToValueAtTime(recipe.gain * 0.065, cursor + length * 0.22);
      envelope.gain.exponentialRampToValueAtTime(0.0001, end);
      // Gap between syllables — this is what makes it read as babble, not a siren.
      cursor = end + length * 0.55;
    }

    carrier.start(now);
    carrier.stop(cursor + 0.03);
    this.trackVoice(carrier);
  }

  /**
   * Remember a live node so the next utterance can cut it short. A phrase is
   * several scheduled nodes, most of which have not started yet — all of them
   * have to be stoppable, or interrupting would silence the syllable playing now
   * and let the rest of the old phrase arrive on top of the new one.
   */
  private trackVoice(node: AudioBufferSourceNode | OscillatorNode): void {
    this.voices.push(node);
    node.onended = () => {
      const at = this.voices.indexOf(node);
      if (at >= 0) this.voices.splice(at, 1);
    };
  }

  private stopVoice(): void {
    for (const node of this.voices) {
      try {
        node.stop();
      } catch {
        // Already finished or never started — nothing to interrupt.
      }
    }
    this.voices.length = 0;
  }
}
