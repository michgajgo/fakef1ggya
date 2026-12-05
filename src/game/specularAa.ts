import * as THREE from "three";

/**
 * Specular anti-aliasing from the shading normal (Kaplanyan et al., HPG 2016 / GDC 2016;
 * Tokuyoshi and Kaplanyan, JCGT 10(2), 2021). Adapted from LibreCorsa's render/specular-aa.ts.
 *
 * three widens roughness only by how fast the geometry's own normal turns across a pixel
 * (`geometryRoughness`, from the unperturbed normal). A normal the shader perturbs (normal maps,
 * the asphalt's scanned aggregate, raindrop rings, water beads on a car) can turn many times inside
 * one pixel: its highlight then lands on some pixels and misses their neighbours, and the road and
 * the cars sparkle as the camera moves. Worst on standing water, where roughness is near zero.
 *
 * The fix adds the variance of the perturbation across the pixel to the GGX alpha squared:
 *   alpha'^2 = min(alpha^2 + min(2*sigma^2*(|dn/dx|^2 + |dn/dy|^2), kappa), 1)
 * with sigma^2 = 1/(2*pi) and kappa = 0.18. Only the perturbation's change counts (the shading
 * normal less the geometry's); three's own geometric term stays as it was.
 *
 * WebGL: one change to three's `lights_physical_fragment` chunk, so every standard and physical
 * material gets it. The patch is skipped (with a warning) if a three.js update renamed a chunk,
 * so the material falls back to its stock look instead of failing to compile.
 */

export const SPEC_AA_SIGMA2 = 0.15915494;
export const SPEC_AA_KAPPA = 0.18;

export function specularAaRequested(): boolean {
  try {
    return new URLSearchParams(window.location.search).get("specaa") !== "off";
  } catch {
    return true;
  }
}

const filter = (r: string, n: string, n0: string) =>
  `{\n` +
  `\tvec3 lcSaaDu = dFdx( ${n} - ${n0} );\n` +
  `\tvec3 lcSaaDv = dFdy( ${n} - ${n0} );\n` +
  `\tfloat lcSaaK = min( ${(2 * SPEC_AA_SIGMA2).toFixed(6)} * ( dot( lcSaaDu, lcSaaDu ) + dot( lcSaaDv, lcSaaDv ) ), ${SPEC_AA_KAPPA.toFixed(2)} );\n` +
  `\tfloat lcSaaA = ${r} * ${r};\n` +
  `\t${r} = sqrt( sqrt( min( lcSaaA * lcSaaA + lcSaaK, 1.0 ) ) );\n` +
  `}`;

let installed = false;

export function installSpecularAa(): void {
  if (installed || !specularAaRequested()) return;
  installed = true;
  const source = THREE.ShaderChunk.lights_physical_fragment;
  const patches: Array<[string, string]> = [
    [
      "material.roughness = min( material.roughness, 1.0 );",
      "material.roughness = min( material.roughness, 1.0 );\n" + filter("material.roughness", "normal", "nonPerturbedNormal"),
    ],
    [
      "material.clearcoatRoughness = min( material.clearcoatRoughness, 1.0 );",
      "material.clearcoatRoughness = min( material.clearcoatRoughness, 1.0 );\n\t" + filter("material.clearcoatRoughness", "clearcoatNormal", "nonPerturbedNormal"),
    ],
  ];
  let out = source;
  for (const [anchor, replacement] of patches) {
    const parts = out.split(anchor);
    if (parts.length !== 2) {
      console.warn(`[specular-aa] anchor "${anchor}" found ${parts.length - 1} times, skipped`);
      continue;
    }
    out = parts[0] + replacement + parts[1];
  }
  THREE.ShaderChunk.lights_physical_fragment = out;
}
