// The one material every asset uses: MeshStandardMaterial with vertex colours,
// patched to read the per-vertex "mask" attribute (see kit.ts):
//   glow     = vertex colour * mask.x * uGlow * uGroupGlow[group]
//   tint     = instance colour applied only where mask.y > 0
// Arc variant: bends a straight tube into a parabola of per-instance height aHeight.
import * as THREE from 'three';

export const GROUPS = 8;

export interface AssetMaterialOptions {
  roughness?: number;
  metalness?: number;
  glow?: number;
  arc?: boolean;
  /** Shadows only matter for the naive perf mode. */
  name?: string;
}

export interface AssetMaterial extends THREE.MeshStandardMaterial {
  userData: {
    glow: { value: number };
    groupGlow: { value: Float32Array };
    /** Tint for a non-instanced mesh (naive perf mode); instanced meshes use instance colours. */
    tint: { value: THREE.Color };
  };
}

export function createAssetMaterial(o: AssetMaterialOptions = {}): AssetMaterial {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: o.roughness ?? 0.5,
    metalness: o.metalness ?? 0.08, // low: there is no environment map
  }) as AssetMaterial;
  mat.name = o.name ?? (o.arc ? 'asset-arc' : 'asset');
  const glow = { value: o.glow ?? 1.6 };
  const groupGlow = { value: new Float32Array(GROUPS).fill(1) };
  const tint = { value: new THREE.Color(1, 1, 1) };
  mat.userData = { glow, groupGlow, tint };
  const arc = !!o.arc;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uGlow = glow;
    shader.uniforms.uGroupGlow = groupGlow;
    shader.uniforms.uTint = tint;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec3 mask;
uniform float uGroupGlow[${GROUPS}];
uniform vec3 uTint;
varying float vGlow;
${arc ? 'attribute float arcT;\nattribute float aHeight;' : ''}`,
      )
      .replace(
        '#include <color_vertex>',
        `#if defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )
  vColor = vec4( 1.0 );
#endif
#ifdef USE_COLOR
  vColor.rgb *= color;
#endif
#ifdef USE_INSTANCING_COLOR
  vColor.rgb *= mix( vec3( 1.0 ), instanceColor.rgb, mask.y );
#endif
#if defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )
  vColor.rgb *= mix( vec3( 1.0 ), uTint, mask.y );
#endif
  vGlow = mask.x * uGroupGlow[ int( mask.z + 0.5 ) ];`,
      );

    if (arc) {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
  {
    float slope = 4.0 * aHeight * ( 1.0 - 2.0 * arcT );
    float th = atan( slope );
    float c = cos( th ), s = sin( th );
    objectNormal = vec3( objectNormal.x * c - objectNormal.y * s, objectNormal.x * s + objectNormal.y * c, objectNormal.z );
  }`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
  transformed.y += 4.0 * arcT * ( 1.0 - arcT ) * aHeight;`,
        );
    }

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uGlow;
varying float vGlow;`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
  totalEmissiveRadiance += diffuseColor.rgb * vGlow * uGlow;`,
      );
  };
  mat.customProgramCacheKey = () => (arc ? 'asset-arc' : 'asset');
  return mat;
}

/** Set how strongly one group glows (agent ring segments, button caps). */
export function setGroupGlow(mat: AssetMaterial, group: number, value: number): void {
  mat.userData.groupGlow.value[group] = value;
}
