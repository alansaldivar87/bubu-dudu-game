/**
 * Read-only right-of-way queries for vehicle traffic (groundwork for the fleet).
 *
 * WORLD_STANDARDS §2.6/§7.3. This module owns NO state and mutates NOTHING: it
 * is a pure view over `RoadNetwork` node control and the §2.6 signal clock
 * (`signalStateAt` — the same function that colours the rendered lenses and
 * gates the NPC crosswalks, so a vehicle obeying this API can never disagree
 * with what a screenshot of the junction shows).
 *
 * Usage, from any vehicle system:
 *
 * ```ts
 * const traffic = createTrafficControl(network);
 * const entry = traffic.approach(nodeId, edgeId, elapsed);
 * if (entry.mustStopFirst) { ...come to a stop at the line, then... }
 * if (entry.mayEnter) { ...proceed... } else { ...hold for entry.wait seconds... }
 * ```
 *
 * Everything is deterministic in (node, edge, elapsed) — replaying a clock value
 * replays the decision, which is what makes bot playtests reproducible.
 */

import {
  SIGNAL_CYCLE_SECONDS,
  SIGNAL_GREEN_SECONDS,
  SIGNAL_AMBER_SECONDS,
  SIGNAL_PHASE_SECONDS,
  signalAxisOf,
  signalStateAt,
  type NodeControl,
  type RoadNetwork,
  type SignalState,
} from './RoadNetwork';

/** The answer to "may a vehicle enter node N from edge E at time t?". */
export interface ApproachDecision {
  /** What governs the node: 'signal', 'stop', or 'none' (2-leg joints/bends). */
  readonly control: NodeControl;
  /** Signal axis of the approach street: 0 east-west, 1 north-south. */
  readonly axis: 0 | 1;
  /** Live lens state for this approach; null when the node has no signal. */
  readonly state: SignalState | null;
  /**
   * True when the junction may be entered NOW: green or amber at a signal
   * (amber = clear the junction, do not brake into it), always at a stop sign
   * (after the stop) and at uncontrolled nodes.
   */
  readonly mayEnter: boolean;
  /**
   * True when the vehicle must first come to a full stop at the line (stop
   * control). Signals never set this — a red is `mayEnter: false` instead.
   */
  readonly mustStopFirst: boolean;
  /** Seconds until `mayEnter` turns true; 0 when it already is. */
  readonly wait: number;
}

export interface TrafficControl {
  /**
   * Right-of-way for entering `node` from `edge` at `elapsed` seconds.
   * THROWS on an unknown node or an edge that is not an approach of it —
   * a silently-permissive answer to a malformed query is how a vehicle ends
   * up crossing a junction the map says it never approached.
   */
  approach(node: number, edge: number, elapsed: number): ApproachDecision;
  /** Convenience: `approach(...).mayEnter`. */
  mayEnter(node: number, edge: number, elapsed: number): boolean;
}

/** Seconds from `elapsed` until the given axis next shows green (0 if it does now). */
function secondsUntilGreen(axis: 0 | 1, offsetSeconds: number, elapsed: number): number {
  let t = (elapsed + offsetSeconds) % SIGNAL_CYCLE_SECONDS;
  if (t < 0) t += SIGNAL_CYCLE_SECONDS;
  const local =
    (((t - axis * SIGNAL_PHASE_SECONDS) % SIGNAL_CYCLE_SECONDS) + SIGNAL_CYCLE_SECONDS) %
    SIGNAL_CYCLE_SECONDS;
  if (local < SIGNAL_GREEN_SECONDS + SIGNAL_AMBER_SECONDS) return 0; // green or amber: go
  return SIGNAL_CYCLE_SECONDS - local;
}

export function createTrafficControl(network: RoadNetwork): TrafficControl {
  const approach = (node: number, edge: number, elapsed: number): ApproachDecision => {
    const found = network.nodes[node];
    if (!found) throw new Error(`TrafficControl: unknown node ${node}`);
    if (!found.approaches.includes(edge)) {
      throw new Error(`TrafficControl: edge ${edge} is not an approach of node ${node}`);
    }
    const road = network.edges[edge];
    const axis = signalAxisOf(road.points[2] - road.points[0], road.points[3] - road.points[1]);

    if (found.control === 'signal') {
      const state = signalStateAt(axis, found.signalOffset, elapsed);
      return {
        control: 'signal',
        axis,
        state,
        // Amber means "clear the junction", so an approach may still enter on it;
        // vehicles that want to be gentler can brake whenever `wait` is short.
        mayEnter: state !== 'red',
        mustStopFirst: false,
        wait: secondsUntilGreen(axis, found.signalOffset, elapsed),
      };
    }

    return {
      control: found.control,
      axis,
      state: null,
      mayEnter: true,
      mustStopFirst: found.control === 'stop',
      wait: 0,
    };
  };

  return {
    approach,
    mayEnter: (node, edge, elapsed) => approach(node, edge, elapsed).mayEnter,
  };
}
