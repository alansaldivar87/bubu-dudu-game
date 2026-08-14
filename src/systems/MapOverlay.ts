/**
 * MapOverlay — a top-down reference view of the CURRENT world state.
 *
 * This is a planning tool for Alan while he reworks zoning and shifts spots
 * around, not a finished kid-facing feature (that is a future pass — see
 * docs/GAME_DESIGN.md §10). It draws directly from the same live data the
 * world is built from, so it can never drift from what is actually placed:
 *
 *   - zoning        Zoning.cityBlocks()            (civic/commercial/residential/park)
 *   - roads         world.roads.edges              (RoadNetwork.ts, named via streetNames.ts)
 *   - buildings     world.placedBuildings           (CityDistrict.ts; named venues + kit filler)
 *   - venue names   VenueCatalogue.VENUES            (static catalogue, id -> displayName)
 *   - transit stops planBusStops(world.roads)       (TransitStops.ts; pure, no RNG)
 *   - farmland      FIELDS / FARMSTEADS              (worldMap.ts; outskirts context)
 *   - player        live position passed in each render() call
 *
 * Projection matches `worldToUv` in worldMap.ts exactly (north is up, no
 * rotation, linear over the full WORLD extent) so the picture never has to be
 * hand-tuned to match the ground truth.
 *
 * Structurally this mirrors SettingsPanel.ts (§7.5 precedent): a self-contained
 * DOM overlay built into a host element, own open/close lifecycle, Escape and
 * click-outside to close, `bindTrigger()` for the HUD button. No RNG, no
 * gameplay mutation — this only reads.
 */

import type { World } from '../world/World';
import { WORLD, FIELDS, FARMSTEADS, type FieldPlot } from '../world/worldMap';
import { cityBlocks, type CityBlock, type Zone } from '../world/Zoning';
import { streetName } from '../world/streetNames';
import { VENUES, type VenueKind } from '../world/VenueCatalogue';
import { planBusStops } from '../world/TransitStops';
import type { RoadClass } from '../world/RoadNetwork';

/* ---------------------------------------------------------------------------
   Small DOM helpers — same shape as SettingsPanel's, kept local so this file
   has no dependency on that module beyond the CSS classes it already ships.
--------------------------------------------------------------------------- */

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className: string, label: string): HTMLButtonElement {
  const node = el('button', className);
  node.type = 'button';
  node.setAttribute('aria-label', label);
  return node;
}

/* ---------------------------------------------------------------------------
   Palette — mirrors src/styles.css's ART_BIBLE-safe tokens (no pure black or
   white, §6.1). Hardcoded because a 2D canvas cannot read CSS custom
   properties for free; values are copied from :root in styles.css.
--------------------------------------------------------------------------- */

const INK = '#332621'; // --c-espresso
const CREAM = '#fff8f0'; // --c-cream

const ZONE_FILL: Record<Zone, string> = {
  civic: 'rgba(143, 160, 200, 0.55)', // --c-violet
  commercial: 'rgba(242, 183, 126, 0.55)', // --c-honey
  residential: 'rgba(198, 182, 240, 0.45)', // --c-lilac
  park: 'rgba(140, 210, 100, 0.45)', // --c-grass
};

const FIELD_FILL: Record<FieldPlot['kind'], string> = {
  0: 'rgba(200, 152, 120, 0.5)', // ploughed soil -- --c-biscuit
  1: 'rgba(255, 216, 102, 0.45)', // standing crop -- --c-butter
  2: 'rgba(185, 196, 168, 0.5)', // pasture -- --c-sage
};

const ROAD_STYLE: Record<RoadClass, { color: string; width: number }> = {
  highway: { color: '#a87a5c', width: 4.5 }, // --c-toffee
  arterial: { color: '#8fa0c8', width: 3.2 }, // --c-violet
  street: { color: 'rgba(51, 38, 33, 0.55)', width: 2 },
  lane: { color: 'rgba(51, 38, 33, 0.35)', width: 1.2 },
  path: { color: 'rgba(51, 38, 33, 0.25)', width: 0.9 },
};

/** One glyph per venue kind so a marker reads before its label does. */
const VENUE_ICON: Record<VenueKind, string> = {
  bakery: '\u{1F950}',
  clinic: '\u{2695}\u{FE0F}',
  school: '\u{1F3EB}',
  cafe: '\u{2615}',
  library: '\u{1F4DA}',
  post: '\u{2709}\u{FE0F}',
  fire: '\u{1F692}',
  police: '\u{1F693}',
  grocer: '\u{1F6D2}',
  florist: '\u{1F490}',
  icecream: '\u{1F366}',
  toys: '\u{1F9F8}',
  bank: '\u{1F3E6}',
  station: '\u{1F689}',
  townhall: '\u{1F3DB}\u{FE0F}',
  pavilion: '\u{26FA}',
  gym: '\u{1F3CB}\u{FE0F}',
  music: '\u{1F3B5}',
  petshop: '\u{1F43E}',
  salon: '\u{1F487}',
  arcade: '\u{1F579}\u{FE0F}',
  home: '\u{1F3E0}',
  apartment: '\u{1F3E2}',
};

/** id -> displayName, built once from the static catalogue (never changes). */
const VENUE_NAME = new Map(VENUES.map((v) => [v.id, v.displayName] as const));
const VENUE_KIND = new Map(VENUES.map((v) => [v.id, v.kind] as const));

/* ---------------------------------------------------------------------------
   The overlay
--------------------------------------------------------------------------- */

export class MapOverlay {
  private readonly scrim = el('div', 'set-scrim map-scrim');
  private readonly panel = el('section', 'set-panel map-panel');
  private readonly closeButton = button('set-close', 'Close map');
  private readonly canvasWrap = el('div', 'map-canvas-wrap');
  private readonly canvas = el('canvas', 'map-canvas');
  private readonly legend = el('div', 'map-legend');
  private readonly ctx: CanvasRenderingContext2D;

  /** Static geometry, independent of the live world: computed once. */
  private readonly blocks: readonly CityBlock[] = cityBlocks();

  private open = false;
  private previousFocus: HTMLElement | null = null;
  /** Forces the next render() to redraw even if the player has not moved. */
  private dirty = true;
  private lastPlayerX = NaN;
  private lastPlayerZ = NaN;

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!this.open || event.key !== 'Escape') return;
    event.preventDefault();
    this.close();
  };

  private readonly onScrimPointer = (event: PointerEvent): void => {
    if (event.target === this.scrim) this.close();
  };

  private readonly onResize = (): void => {
    if (!this.open) return;
    this.sizeCanvas();
    this.invalidate();
  };

  constructor(private readonly host: HTMLElement) {
    const context = this.canvas.getContext('2d');
    if (!context) throw new Error('MapOverlay: 2D canvas context unavailable');
    this.ctx = context;

    this.build();
    this.host.append(this.scrim);
    window.addEventListener('keydown', this.onKeyDown);
    this.scrim.addEventListener('pointerdown', this.onScrimPointer);
    window.addEventListener('resize', this.onResize);
  }

  /* -- public API --------------------------------------------------------- */

  get isOpen(): boolean {
    return this.open;
  }

  openPanel(): void {
    if (this.open) return;
    this.open = true;
    this.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.scrim.classList.add('is-open');
    this.scrim.setAttribute('aria-hidden', 'false');
    this.sizeCanvas();
    this.invalidate();
    this.closeButton.focus({ preventScroll: true });
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.scrim.classList.remove('is-open');
    this.scrim.setAttribute('aria-hidden', 'true');
    this.previousFocus?.focus({ preventScroll: true });
    this.previousFocus = null;
  }

  toggle(): void {
    if (this.open) this.close();
    else this.openPanel();
  }

  /** Wire the HUD's map button in one line: `map.bindTrigger(btnMap)`. */
  bindTrigger(trigger: HTMLElement): void {
    trigger.addEventListener('click', () => this.toggle());
  }

  /** Force the next render() to redraw — e.g. once `world.ready` resolves. */
  invalidate(): void {
    this.dirty = true;
  }

  /**
   * Redraw with the live world + player position. Cheap to call every frame:
   * it no-ops unless the panel is open, the player has moved, or `invalidate()`
   * was called (e.g. the world just finished streaming in).
   */
  render(world: World, playerX: number, playerZ: number): void {
    if (!this.open) return;
    if (!this.dirty && playerX === this.lastPlayerX && playerZ === this.lastPlayerZ) return;
    this.dirty = false;
    this.lastPlayerX = playerX;
    this.lastPlayerZ = playerZ;
    this.draw(world, playerX, playerZ);
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('resize', this.onResize);
    this.scrim.removeEventListener('pointerdown', this.onScrimPointer);
    this.scrim.remove();
  }

  /* -- construction --------------------------------------------------------- */

  private build(): void {
    this.scrim.setAttribute('aria-hidden', 'true');
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-modal', 'true');
    this.panel.setAttribute('aria-label', 'Map — current world layout');

    const head = el('div', 'set-head');
    const headIcon = el('span', 'set-head-icon', '\u{1F5FA}\u{FE0F}');
    headIcon.setAttribute('aria-hidden', 'true');
    head.append(headIcon, el('h2', 'set-title', 'Map'));

    this.closeButton.append(
      el('span', 'set-close-glyph', '✕'),
      el('span', 'set-close-word', 'Close'),
    );
    this.closeButton.addEventListener('click', () => this.close());

    this.canvasWrap.append(this.canvas);
    this.buildLegend();

    const body = el('div', 'set-body');
    body.append(this.canvasWrap, this.legend);

    this.panel.append(this.closeButton, head, body);
    this.scrim.append(this.panel);
  }

  private buildLegend(): void {
    const swatch = (color: string, label: string): HTMLSpanElement => {
      const item = el('span', 'map-legend-item');
      const dot = el('span', 'map-legend-swatch');
      dot.style.background = color;
      item.append(dot, el('span', undefined, label));
      return item;
    };
    this.legend.append(
      swatch(ZONE_FILL.civic, 'Civic'),
      swatch(ZONE_FILL.commercial, 'Commercial'),
      swatch(ZONE_FILL.residential, 'Residential'),
      swatch(ZONE_FILL.park, 'Park'),
      swatch(FIELD_FILL[1], 'Farmland'),
      swatch(ROAD_STYLE.arterial.color, 'Boulevard'),
      swatch(ROAD_STYLE.street.color, 'Street'),
      swatch('#8fcbf0', 'Bus stop'),
      swatch('#f2b77e', 'You are here'),
    );
  }

  /** Square canvas sized to the available panel body, capped for crispness. */
  private sizeCanvas(): void {
    const rect = this.canvasWrap.getBoundingClientRect();
    const cssSize = Math.max(240, Math.floor(Math.min(rect.width || 800, window.innerHeight * 0.62)));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.style.width = `${cssSize}px`;
    this.canvas.style.height = `${cssSize}px`;
    this.canvas.width = Math.round(cssSize * dpr);
    this.canvas.height = Math.round(cssSize * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /* -- drawing --------------------------------------------------------------- */

  /** worldToUv-consistent projection (worldMap.ts), scaled to CSS pixels. */
  private project(x: number, z: number, size: number): [number, number] {
    const u = (x + WORLD.half) / WORLD.size;
    const v = (z + WORLD.half) / WORLD.size;
    return [u * size, v * size];
  }

  private draw(world: World, playerX: number, playerZ: number): void {
    const ctx = this.ctx;
    const size = this.canvas.width / Math.min(window.devicePixelRatio || 1, 2);
    const project = (x: number, z: number) => this.project(x, z, size);

    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = CREAM;
    ctx.fillRect(0, 0, size, size);

    // --- Farmland context (outskirts) -------------------------------------
    for (const field of FIELDS) {
      const [x0, y0] = project(field.centerX - field.halfX, field.centerZ - field.halfZ);
      const [x1, y1] = project(field.centerX + field.halfX, field.centerZ + field.halfZ);
      ctx.fillStyle = FIELD_FILL[field.kind];
      ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    }
    ctx.font = '10px sans-serif';
    ctx.fillStyle = INK;
    ctx.globalAlpha = 0.6;
    for (const stead of FARMSTEADS) {
      const [px, py] = project(stead.x, stead.z);
      ctx.fillText('\u{1F69C}', px - 6, py + 4); // tractor glyph, generic farmstead marker
    }
    ctx.globalAlpha = 1;

    // --- Zoning (Bubu Town blocks) -----------------------------------------
    for (const block of this.blocks) {
      const [x0, y0] = project(block.x0, block.z0);
      const [x1, y1] = project(block.x1, block.z1);
      ctx.fillStyle = ZONE_FILL[block.zone];
      ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    }

    // --- Roads, named once per route --------------------------------------
    const labeledRoutes = new Set<string>();
    for (const edge of world.roads.edges) {
      const style = ROAD_STYLE[edge.profile];
      ctx.strokeStyle = style.color;
      ctx.lineWidth = style.width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      const pts = edge.points;
      for (let i = 0; i < pts.length; i += 2) {
        const [px, py] = project(pts[i], pts[i + 1]);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      const name = streetName(edge.route);
      if (name && !labeledRoutes.has(edge.route) && pts.length >= 4) {
        labeledRoutes.add(edge.route);
        const midIndex = Math.floor(pts.length / 4) * 2;
        const [lx, ly] = project(pts[midIndex], pts[midIndex + 1]);
        this.haloText(name, lx, ly, '#332621', 10);
      }
    }

    // --- Transit stops -------------------------------------------------------
    for (const stop of planBusStops(world.roads)) {
      const [px, py] = project(stop.position.x, stop.position.z);
      ctx.fillStyle = '#8fcbf0';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1;
      ctx.fillRect(px - 3, py - 3, 6, 6);
      ctx.strokeRect(px - 3, py - 3, 6, 6);
    }

    // --- Buildings: named venues get a marker + label; kit filler a dot ----
    for (const b of world.placedBuildings) {
      const [px, py] = project(b.x, b.z);
      if (b.venue) {
        const kind = VENUE_KIND.get(b.venue);
        const icon = kind ? VENUE_ICON[kind] : '\u{1F4CD}';
        const name = VENUE_NAME.get(b.venue) ?? b.venue;
        const zone = this.zoneAt(b.x, b.z);
        const label = zone ? `${name} · ${zone}` : name;
        ctx.font = '11px sans-serif';
        ctx.fillText(icon, px - 6, py + 4);
        this.haloText(label, px + 8, py + 4, INK, 10);
      } else {
        ctx.fillStyle = 'rgba(51, 38, 33, 0.32)';
        ctx.beginPath();
        ctx.arc(px, py, 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // --- Player position -----------------------------------------------------
    const [ppx, ppy] = project(playerX, playerZ);
    ctx.fillStyle = '#f2b77e';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(ppx, ppy, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    this.haloText('Bubu & Dudu', ppx + 10, ppy + 4, INK, 11);
  }

  /** White-haloed text so a label stays legible over any zone fill or road. */
  private haloText(text: string, x: number, y: number, color: string, fontPx: number): void {
    const ctx = this.ctx;
    ctx.font = `${fontPx}px sans-serif`;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(255, 248, 240, 0.9)'; // --c-cream halo, never pure white
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  /** Zone label for a point, from the same block table the fills are drawn from. */
  private zoneAt(x: number, z: number): Zone | null {
    for (const block of this.blocks) {
      if (x >= block.x0 && x <= block.x1 && z >= block.z0 && z <= block.z1) return block.zone;
    }
    return null;
  }
}
