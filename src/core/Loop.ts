/** Longest frame any system is asked to integrate; a slow frame becomes slow motion. */
const MAX_DELTA = 0.05;

export class Loop {
  private frameId = 0;
  private lastTime = 0;
  private running = false;
  private elapsedSeconds = 0;

  constructor(
    private readonly update: (deltaSeconds: number, elapsedSeconds: number) => void,
    private readonly render: () => void,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    this.frameId = requestAnimationFrame(this.tick);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.frameId);
  }

  private readonly tick = (time: number) => {
    if (!this.running) return;
    // Clamp BELOW ZERO as well as above. A rAF timestamp is sampled at the start of
    // the frame it belongs to, so it can predate the `performance.now()` taken in
    // `start()` — the first tick then delivers a NEGATIVE delta. Measured: the mobile
    // capture ran with elapsed = -0.636 s, which surfaced as a "-1:-1" HUD clock and
    // silently ran gravity, wind, cloud drift and the gait phase backwards for a frame.
    const deltaSeconds = Math.min(Math.max((time - this.lastTime) / 1000, 0), MAX_DELTA);
    this.lastTime = time;
    // Accumulated from clamped deltas rather than `time / 1000`: FrameContext.elapsed
    // is documented as "seconds since world start", and the raw rAF timestamp is
    // seconds since the page's time origin — which includes however long the module
    // graph took to load, and is therefore neither zero-based nor reproducible.
    this.elapsedSeconds += deltaSeconds;
    this.update(deltaSeconds, this.elapsedSeconds);
    this.render();
    this.frameId = requestAnimationFrame(this.tick);
  };
}
