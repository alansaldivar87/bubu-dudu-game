/**
 * The one definition of "this is a mobile viewport".
 *
 * Three systems independently need this answer — the grass ring set, the outline
 * pass, and the integrator's road/city/NPC density options — and before this file
 * existed each carried its own byte-identical copy. Identical copies drift: the
 * moment one of them moves the 820 breakpoint, the grass thins at a width where
 * the outlines are still on and the mobile budget row stops meaning anything.
 *
 * `pointer: coarse` is the primary signal (a phone is a phone at any width); the
 * width fallback catches desktop browsers driving a narrow headless viewport,
 * which is exactly how `inspect-threejs-canvas.mjs --mobile` captures.
 */
export function isMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return coarse || window.innerWidth < 820;
}
