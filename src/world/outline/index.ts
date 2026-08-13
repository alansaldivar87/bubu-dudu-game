/**
 * The world's cartoon ink line.
 *
 * ```ts
 * import { WorldOutlines, markOutlined } from './outline';
 *
 * const outlines = new WorldOutlines({ camera });
 * scene.add(outlines.group);
 * outlines.register(world.group);   // repeat after world.ready
 * // per frame, before the screenshot pause:
 * outlines.update({ camera });
 * ```
 *
 * See `outlineTags.ts` for the opt-in convention every other system follows.
 */
export { WorldOutlines } from './WorldOutlines';
export type {
  OutlineFrameContext,
  WorldOutlineDiagnostics,
  WorldOutlineOptions,
} from './WorldOutlines';
export {
  createOutlineMaterial,
  pixelScaleFor,
  DEFAULT_OUTLINE_WIDTH_PX,
  OUTLINE_COLOR,
} from './OutlineMaterial';
export type { OutlineMaterialHandle, OutlineMaterialOptions } from './OutlineMaterial';
export {
  markOutlined,
  markNoOutline,
  resolveOutlineTag,
  EXCLUDED_NAME,
  OUTLINE_USERDATA_KEY,
} from './outlineTags';
export type { OutlineTag, OutlineTagOptions } from './outlineTags';
export {
  bakeOutlineNormals,
  clearOutlineNormals,
  hasOutlineNormals,
  outlineNormalStats,
  DEFAULT_WELD_EPSILON,
  MIN_CREASE_DOT,
  OUTLINE_NORMAL_ATTRIBUTE,
  OUTLINE_SCALE_ATTRIBUTE,
} from './outlineNormals';
export type { OutlineNormalStats } from './outlineNormals';
export { attachWorldOutlines } from './attach';
