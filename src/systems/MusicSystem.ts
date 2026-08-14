/**
 * MusicSystem — the game's main theme, fully original and fully procedural.
 *
 * Nothing here is sampled, downloaded, ripped, or derived from any existing
 * recording: every note is a Web Audio oscillator scheduled against a
 * hand-written score (the plain data below). That keeps the theme
 * licence-free by construction — see CLAUDE.md "Asset provenance" and the
 * audio agent's IP constraint. Alan's brief, after the "imitate the Bubu/Dudu
 * social clips" request was declined for IP reasons, was: original theme,
 * "common chord progressions, melodic and funny." This is that theme.
 *
 * Composition
 * -----------
 * Key: C major. Tempo: 116 BPM. Form: one 8-bar (32-beat) loop that repeats
 * seamlessly.
 *  - Bars 1-4 walk the classic I-V-vi-IV "axis" progression: C - G - Am - F.
 *  - Bars 5-8 restate it as a I-V-IV-V turnaround: C - G - F - G, so the loop
 *    always lands on the dominant (G) right before it repeats — that pulls
 *    the ear straight back into the tonic (C) at the seam instead of just
 *    cutting, which is what makes an instrumental loop feel like it wants to
 *    go around again rather than just restarting.
 *
 * Three voices, three tiny instruments:
 *  - bass (triangle): a staccato "oom-pah" — root on beat 1, the fifth on
 *    beat 3 — with quick, quiet octave "hop" pickups on the off-beats so the
 *    bassline has some bounce instead of just planting the root.
 *  - chord (sine): a two-note-per-bar chiming three-note arpeggio, quiet,
 *    tucked in behind the melody.
 *  - lead (triangle): the actual tune. Built call-and-response over the two
 *    4-bar phrases, with a handful of fast grace-note slides into the
 *    landing note (the "silly little flourish" from the brief) and one
 *    comedic descending slide-whistle glide as a button on the very last
 *    beat of the loop, right before it repeats.
 *
 * This is deliberately NOT a quote, paraphrase, or soundalike of any
 * specific existing song — it is built from a generic, widely-used chord
 * skeleton (I-V-vi-IV is common to hundreds of unrelated songs, which is
 * exactly why using it doesn't point at any one of them) with an original
 * melody composed for this file.
 */

const TEMPO_BPM = 116;
const SECONDS_PER_BEAT = 60 / TEMPO_BPM;
const LOOP_BEATS = 32; // 8 bars x 4 beats

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

interface NoteEvent {
  kind: 'bass' | 'chord' | 'lead';
  beat: number;
  note: number;
  dur: number;
  peak: number;
  type: OscillatorType;
  /** A very short neighbour-tone note played just before this one — the flourish. */
  grace?: number;
  attack?: number;
}

interface GlideEvent {
  kind: 'glide';
  beat: number;
  startNote: number;
  endNote: number;
  dur: number;
  peak: number;
}

type ScheduledEvent = NoteEvent | GlideEvent;

interface Bar {
  /** Bass root, low octave. */
  rootBass: number;
  /** Bass fifth (root + 7), same octave. */
  fifthBass: number;
  /** Chord tones for the chiming arpeggio, mid octave. */
  tones: [number, number, number];
}

// C  G  Am F  C  G  F  G  — I-V-vi-IV, then a I-V-IV-V turnaround into the seam.
const BARS: Bar[] = [
  { rootBass: 48, fifthBass: 55, tones: [60, 64, 67] }, // 0: C  (C3, G3 | C4 E4 G4)
  { rootBass: 43, fifthBass: 50, tones: [67, 71, 74] }, // 1: G  (G2, D3 | G4 B4 D5)
  { rootBass: 45, fifthBass: 52, tones: [69, 72, 76] }, // 2: Am (A2, E3 | A4 C5 E5)
  { rootBass: 41, fifthBass: 48, tones: [65, 69, 72] }, // 3: F  (F2, C3 | F4 A4 C5)
  { rootBass: 48, fifthBass: 55, tones: [60, 64, 67] }, // 4: C
  { rootBass: 43, fifthBass: 50, tones: [67, 71, 74] }, // 5: G
  { rootBass: 41, fifthBass: 48, tones: [65, 69, 72] }, // 6: F
  { rootBass: 43, fifthBass: 50, tones: [67, 71, 74] }, // 7: G (turnaround)
];

function bassEventsForBar(bar: number, root: number, fifth: number): NoteEvent[] {
  const b = bar * 4;
  return [
    { kind: 'bass', beat: b + 0, note: root, dur: 0.4, peak: 0.06, type: 'triangle' },
    { kind: 'bass', beat: b + 1.5, note: root + 12, dur: 0.16, peak: 0.022, type: 'triangle' },
    { kind: 'bass', beat: b + 2, note: fifth, dur: 0.4, peak: 0.05, type: 'triangle' },
    { kind: 'bass', beat: b + 3.5, note: fifth + 12, dur: 0.16, peak: 0.022, type: 'triangle' },
  ];
}

function chordEventsForBar(bar: number, tones: [number, number, number]): NoteEvent[] {
  const b = bar * 4;
  const spacing = 0.09;
  const arpeggio = (base: number): NoteEvent[] =>
    tones.map((note, i) => ({
      kind: 'chord',
      beat: b + base + i * spacing,
      note,
      dur: 0.35,
      peak: 0.02,
      type: 'sine',
    }));
  return [...arpeggio(0.75), ...arpeggio(2.75)];
}

// The tune. Call (bars 0-1) rises to a bright C5, response (bars 2-3) skips
// down for a comedic "plop" then climbs back to the phrase's high point.
// Bars 4-5 restate the call/response; bar 6 is new, building into the
// turnaround; bar 7 lands the turnaround, pauses, and hands off to the glide.
const LEAD_EVENTS: NoteEvent[] = [
  { kind: 'lead', beat: 0.0, note: 64, dur: 0.4, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 0.5, note: 67, dur: 0.4, peak: 0.05, type: 'triangle', grace: 65 },
  { kind: 'lead', beat: 1.0, note: 72, dur: 0.9, peak: 0.055, type: 'triangle' },
  { kind: 'lead', beat: 2.5, note: 69, dur: 0.4, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 3.0, note: 67, dur: 0.9, peak: 0.05, type: 'triangle' },

  { kind: 'lead', beat: 4.0, note: 71, dur: 0.4, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 4.5, note: 74, dur: 0.4, peak: 0.05, type: 'triangle', grace: 72 },
  { kind: 'lead', beat: 5.0, note: 67, dur: 0.9, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 6.5, note: 71, dur: 0.4, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 7.0, note: 62, dur: 0.9, peak: 0.05, type: 'triangle' },

  { kind: 'lead', beat: 8.0, note: 72, dur: 0.4, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 8.5, note: 76, dur: 0.4, peak: 0.05, type: 'triangle', grace: 74 },
  { kind: 'lead', beat: 9.0, note: 69, dur: 0.9, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 10.5, note: 72, dur: 0.4, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 11.0, note: 76, dur: 0.9, peak: 0.055, type: 'triangle' },

  { kind: 'lead', beat: 12.0, note: 65, dur: 0.4, peak: 0.05, type: 'triangle', grace: 67 },
  { kind: 'lead', beat: 12.5, note: 69, dur: 0.4, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 13.0, note: 72, dur: 0.9, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 14.5, note: 69, dur: 0.4, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 15.0, note: 65, dur: 0.9, peak: 0.05, type: 'triangle' },

  { kind: 'lead', beat: 16.0, note: 64, dur: 0.4, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 16.5, note: 67, dur: 0.4, peak: 0.05, type: 'triangle', grace: 65 },
  { kind: 'lead', beat: 17.0, note: 72, dur: 0.9, peak: 0.055, type: 'triangle' },
  { kind: 'lead', beat: 18.5, note: 69, dur: 0.4, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 19.0, note: 67, dur: 0.9, peak: 0.05, type: 'triangle' },

  { kind: 'lead', beat: 20.0, note: 71, dur: 0.4, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 20.5, note: 74, dur: 0.4, peak: 0.05, type: 'triangle', grace: 72 },
  { kind: 'lead', beat: 21.0, note: 67, dur: 0.9, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 22.5, note: 71, dur: 0.4, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 23.0, note: 62, dur: 0.9, peak: 0.05, type: 'triangle' },

  { kind: 'lead', beat: 24.0, note: 65, dur: 0.4, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 24.5, note: 69, dur: 0.4, peak: 0.05, type: 'triangle', grace: 67 },
  { kind: 'lead', beat: 25.0, note: 72, dur: 0.9, peak: 0.055, type: 'triangle' },
  { kind: 'lead', beat: 26.5, note: 69, dur: 0.4, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 27.0, note: 65, dur: 0.4, peak: 0.045, type: 'triangle' },
  { kind: 'lead', beat: 27.5, note: 67, dur: 0.4, peak: 0.045, type: 'triangle' },

  { kind: 'lead', beat: 28.0, note: 67, dur: 0.4, peak: 0.06, type: 'triangle' },
  { kind: 'lead', beat: 28.5, note: 71, dur: 0.4, peak: 0.05, type: 'triangle' },
  { kind: 'lead', beat: 29.0, note: 74, dur: 0.9, peak: 0.06, type: 'triangle' },
  // beat 30.0 is a rest — the comedic pause before the punchline glide below.
];

// The "funny" button: a slide-whistle-style descending glide that fills the
// last beat and a half of the loop, right after the pause, and resolves just
// before the seam back to bar 0.
const GLIDE_EVENT: GlideEvent = {
  kind: 'glide',
  beat: 30.5,
  startNote: 86, // D6
  endNote: 55, // G3
  dur: 1.3,
  peak: 0.045,
};

const LOOP_EVENTS: ScheduledEvent[] = [
  ...BARS.flatMap((bar, i) => [
    ...bassEventsForBar(i, bar.rootBass, bar.fifthBass),
    ...chordEventsForBar(i, bar.tones),
  ]),
  ...LEAD_EVENTS,
  GLIDE_EVENT,
].sort((a, b) => a.beat - b.beat);

const DEFAULT_VOLUME = 0.55;
const LOOKAHEAD_MS = 25;
const SCHEDULE_AHEAD_SECONDS = 0.15;

export class MusicSystem {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private timerId: number | null = null;
  private loopStartTime = 0;
  private eventCursor = 0;
  private volume = DEFAULT_VOLUME;
  private playing = false;

  get isPlaying(): boolean {
    return this.playing;
  }

  /** Set the master music level (0-1). Applies immediately if already playing. */
  setVolume(value: number): void {
    this.volume = Math.min(1, Math.max(0, value));
    if (this.master && this.context) {
      this.master.gain.setTargetAtTime(this.volume, this.context.currentTime, 0.05);
    }
  }

  /**
   * Begin the loop. Must only be called after the shared AudioContext has
   * been unlocked by a user gesture (see AudioSystem.unlock) — same rule as
   * every SFX in this game. No-op if already playing.
   */
  start(context: AudioContext, destination: AudioNode): void {
    if (this.playing) return;
    this.context = context;
    const master = context.createGain();
    const now = context.currentTime;
    // Fade in gently rather than snapping to full volume — no startle, ever.
    master.gain.setValueAtTime(0.0001, now);
    // An exponential ramp cannot target zero — it throws a RangeError, which is a
    // console error, which fails the gate. The settings panel can hold the music
    // slider at 0, so the target is floored and the silent case rides the floor.
    master.gain.exponentialRampToValueAtTime(Math.max(this.volume, 0.0001), now + 1.4);
    master.connect(destination);
    this.master = master;

    this.loopStartTime = now + 0.05;
    this.eventCursor = 0;
    this.playing = true;
    this.timerId = window.setInterval(() => this.scheduler(), LOOKAHEAD_MS);
    this.scheduler();
  }

  /** Stop the loop with a short fade-out (no hard cut / click) and free nodes. */
  stop(): void {
    if (!this.playing) return;
    this.playing = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.master && this.context) {
      const now = this.context.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setValueAtTime(Math.max(this.master.gain.value, 0.0001), now);
      this.master.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
      const master = this.master;
      window.setTimeout(() => master.disconnect(), 400);
    }
    this.master = null;
  }

  dispose(): void {
    this.stop();
    this.context = null;
  }

  private scheduler(): void {
    const ctx = this.context;
    if (!ctx) return;
    const horizon = ctx.currentTime + SCHEDULE_AHEAD_SECONDS;
    while (this.eventCursor < LOOP_EVENTS.length) {
      const event = LOOP_EVENTS[this.eventCursor];
      const time = this.loopStartTime + event.beat * SECONDS_PER_BEAT;
      if (time > horizon) break;
      this.playEvent(event, time);
      this.eventCursor += 1;
    }
    if (this.eventCursor >= LOOP_EVENTS.length) {
      this.loopStartTime += LOOP_BEATS * SECONDS_PER_BEAT;
      this.eventCursor = 0;
    }
  }

  private playEvent(event: ScheduledEvent, time: number): void {
    const ctx = this.context;
    if (!ctx) return;
    const startTime = Math.max(ctx.currentTime, time);
    if (event.kind === 'glide') {
      this.playGlide(event, startTime);
      return;
    }
    if (event.grace !== undefined) {
      const graceDur = 0.07;
      const graceStart = Math.max(ctx.currentTime, startTime - graceDur);
      this.playTone(event.type, midiToFreq(event.grace), graceStart, graceDur, event.peak * 0.55, 0.006);
    }
    this.playTone(event.type, midiToFreq(event.note), startTime, event.dur, event.peak, event.attack ?? 0.012);
  }

  private playTone(
    type: OscillatorType,
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number,
    attack: number,
  ): void {
    const ctx = this.context;
    const master = this.master;
    if (!ctx || !master) return;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(freq, startTime);
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(peakGain, startTime + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
    oscillator.connect(gain).connect(master);
    oscillator.start(startTime);
    oscillator.stop(startTime + duration + 0.03);
  }

  private playGlide(event: GlideEvent, startTime: number): void {
    const ctx = this.context;
    const master = this.master;
    if (!ctx || !master) return;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(midiToFreq(event.startNote), startTime);
    oscillator.frequency.exponentialRampToValueAtTime(midiToFreq(event.endNote), startTime + event.dur);
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(event.peak, startTime + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + event.dur);
    oscillator.connect(gain).connect(master);
    oscillator.start(startTime);
    oscillator.stop(startTime + event.dur + 0.05);
  }
}
