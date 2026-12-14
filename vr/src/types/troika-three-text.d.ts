// Minimal hand-written types for troika-three-text 0.54. The package's own
// generated .d.ts files are not wired up in package.json and lose the Mesh base
// class, so we declare only the surface this app uses.
declare module 'troika-three-text' {
  import { Color, Material, Mesh } from 'three';

  export class Text extends Mesh {
    text: string;
    font: string | null;
    fontSize: number;
    fontWeight: number | 'normal' | 'bold';
    color: number | string | Color | null;
    anchorX: number | string;
    anchorY: number | string;
    maxWidth: number;
    lineHeight: number | 'normal';
    letterSpacing: number;
    textAlign: 'left' | 'right' | 'center' | 'justify';
    outlineWidth: number | string;
    outlineColor: number | string | Color;
    depthOffset: number;
    material: Material;
    sync(callback?: () => void): void;
    dispose(): void;
  }

  /** Renders many Text children in one draw call. */
  export class BatchedText extends Text {
    addText(text: Text): void;
    removeText(text: Text): void;
  }

  export function configureTextBuilder(config: {
    defaultFontURL?: string;
    unicodeFontsURL?: string;
    useWorker?: boolean;
    sdfGlyphSize?: number;
  }): void;

  export function preloadFont(
    options: { font?: string; characters?: string | string[] },
    callback: () => void,
  ): void;
}
