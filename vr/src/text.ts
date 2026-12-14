// Text helpers built on troika-three-text, kept fully offline.
//
// troika fetches fallback fonts from a CDN when a glyph is missing from the
// font we give it. We bundle Inter (Latin subset) in public/fonts and pass every
// string through safeText(), which replaces any character outside that subset
// with '?', so troika never needs a fallback font and never goes online.
import { BatchedText, Text, configureTextBuilder } from 'troika-three-text';
import * as THREE from 'three';

// Belt and braces: even if a glyph were missing, troika must not go to its CDN.
configureTextBuilder({ unicodeFontsURL: `${import.meta.env.BASE_URL}fonts/no-fallback/` });

/**
 * A container for text. Optimized mode uses troika's BatchedText, which draws all
 * member Text objects in one draw call. Naive mode uses a plain Group (one draw
 * call per Text).
 */
export function makeTextGroup(batched: boolean): THREE.Object3D {
  return batched ? new BatchedText() : new THREE.Group();
}

const BASE = import.meta.env.BASE_URL;
export const FONT_REGULAR = `${BASE}fonts/inter-latin-400-normal.woff`;
export const FONT_BOLD = `${BASE}fonts/inter-latin-700-normal.woff`;

// Unicode ranges covered by @fontsource/inter "latin" subset.
const LATIN_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x00ff], [0x0131, 0x0131], [0x0152, 0x0153], [0x02bb, 0x02bc],
  [0x02c6, 0x02c6], [0x02da, 0x02da], [0x02dc, 0x02dc], [0x0304, 0x0304],
  [0x0308, 0x0308], [0x0329, 0x0329], [0x2000, 0x206f], [0x20ac, 0x20ac],
  [0x2122, 0x2122], [0x2191, 0x2191], [0x2193, 0x2193], [0x2212, 0x2212],
  [0x2215, 0x2215], [0xfeff, 0xfeff], [0xfffd, 0xfffd],
];

function covered(cp: number): boolean {
  for (const [lo, hi] of LATIN_RANGES) if (cp >= lo && cp <= hi) return true;
  return false;
}

/** Replace characters the bundled font cannot draw, so troika never fetches a CDN font. */
export function safeText(s: string): string {
  let out = '';
  for (const ch of s) out += covered(ch.codePointAt(0)!) ? ch : '?';
  return out;
}

export interface TextOptions {
  size?: number;
  color?: number;
  bold?: boolean;
  anchorX?: 'left' | 'center' | 'right';
  anchorY?: 'top' | 'middle' | 'bottom';
  maxWidth?: number;
}

export function makeText(content: string, o: TextOptions = {}): Text {
  const t = new Text();
  t.text = safeText(content);
  t.font = o.bold ? FONT_BOLD : FONT_REGULAR;
  t.fontSize = o.size ?? 0.03;
  t.color = o.color ?? 0xe8eef7;
  t.anchorX = o.anchorX ?? 'center';
  t.anchorY = o.anchorY ?? 'middle';
  if (o.maxWidth) t.maxWidth = o.maxWidth;
  t.sync();
  return t;
}

/** Update text only when it changed (each sync re-runs layout in troika's worker). */
export function setText(t: Text, content: string): void {
  const s = safeText(content);
  if (t.text !== s) {
    t.text = s;
    t.sync();
  }
}
