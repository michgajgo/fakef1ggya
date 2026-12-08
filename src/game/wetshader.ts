import * as THREE from "three";

// Wet-track shader, in the spirit of the reference sim's asphalt sheen. The road, the run-off and the
// kerbs use one shared set of uniforms, so a single write per frame (from world.setSky) reaches every
// patched surface. The work happens per pixel, in world space, so nothing can slide along with the
// texture coordinates or repeat at a tile edge:
//  - water in the pores darkens the tarmac and takes the white out of it;
//  - a film of water smooths it towards a gloss, and standing water in the hollows turns it into a
//    near mirror, so the environment map (the sky, the floods) reflects off it sharply;
//  - raindrop rings perturb the normal, so a puddle is never a dead-flat pane;
//  - the aggregate normal map is drowned wherever the water stands.
// All of it fades out at the distance where a pixel is wider than a ripple, which keeps rain from
// crawling into noise at the far end of a straight.

const shared = {
  uCircuitLights: { value: 0 },
  uWet: { value: 0 },
  uRain: { value: 0 },
  uWetTime: { value: 0 },
  uRayRange: { value: 170 },
  uAnalytic: { value: 1 },
  // The four nearest red rain lights, so a wet road carries their reflection. Four points is a
  // good trade: the player's car and the three closest rivals are the only ones whose light could
  // land in the road under the camera.
  uTail: { value: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] },
  uTailOn: { value: 0 },
  // The same four cars as body proxies: centre + forward direction (xz) and a lit paint colour.
  // A wet road traces its reflected ray against each car's ellipsoid, so the cars appear in the
  // water as dark, coloured shapes that cut the sky reflection instead of floating over a mirror.
  uCarP: { value: [new THREE.Vector4(0, -999, 0, 0), new THREE.Vector4(0, -999, 0, 0), new THREE.Vector4(0, -999, 0, 0), new THREE.Vector4(0, -999, 0, 0)] },
  uCarF: { value: [new THREE.Vector2(0, 1), new THREE.Vector2(0, 1), new THREE.Vector2(0, 1), new THREE.Vector2(0, 1)] },
  uCarC: { value: [new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color()] },
  uCarOn: { value: 0 },
};

export function setCarReflections(cars: { x: number; y: number; z: number; fx: number; fz: number; color: THREE.Color }[], on: number): void {
  for (let i = 0; i < 4; i++) {
    const c = cars[i];
    if (c) {
      shared.uCarP.value[i].set(c.x, c.y, c.z, 1);
      shared.uCarF.value[i].set(c.fx, c.fz);
      shared.uCarC.value[i].copy(c.color);
    } else shared.uCarP.value[i].set(0, -999, 0, 0);
  }
  shared.uCarOn.value = Math.max(0, Math.min(1, on));
}

export type WetState = { wet: number; rain: number };

export function setWetReflectionBudget(scale: number) {
  shared.uRayRange.value = 28 + 142 * scale;
  shared.uAnalytic.value = scale > 0.75 ? 1 : 0;
}

export function setWetSurface(wetness: number, rain: number, lamps: number): WetState {
  const wet = Math.max(0, Math.min(1.15, wetness * 1.34));
  const r = Math.max(0, Math.min(1, rain));
  shared.uCircuitLights.value = lamps * 1.22;
  shared.uWet.value = wet;
  shared.uRain.value = r;
  return { wet, rain: r };
}

// The ripple clock runs only while it rains, and is brought back to zero the moment it stops: the
// rings' phase is time x a per-drop rate, so a wrap would jump every ring at once.
// Called once a frame with the rear-light positions of the nearest cars: the road shader turns
// them into a red, elongated highlight under each one, which is what a wet night race looks like
// from behind the field. `on` is 0 in daylight on a dry track.
export function setTailLights(points: THREE.Vector3[], on: number): void {
  for (let i = 0; i < 4; i++) {
    const p = points[i] ?? points[0];
    if (p) shared.uTail.value[i].copy(p);
  }
  shared.uTailOn.value = Math.max(0, Math.min(1, on));
}

export function advanceWetSurface(dt: number): void {
  if (!(Number.isFinite(dt) && dt > 0)) return;
  if (shared.uRain.value > 0.001) {
    shared.uWetTime.value += Math.min(0.1, dt);
    if (shared.uWetTime.value > 4 * 3600) shared.uWetTime.value = 0;
  } else shared.uWetTime.value = 0;
}

const NOISE_GLSL = /* glsl */ `
float wsHash( vec2 p ) {
  vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
  p3 += dot( p3, p3.yzx + 33.33 );
  return fract( ( p3.x + p3.y ) * p3.z );
}
// value noise in [-1, 1]
float wsNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  vec2 u = f * f * ( 3.0 - 2.0 * f );
  float a = wsHash( i );
  float b = wsHash( i + vec2( 1.0, 0.0 ) );
  float c = wsHash( i + vec2( 0.0, 1.0 ) );
  float d = wsHash( i + vec2( 1.0, 1.0 ) );
  return mix( mix( a, b, u.x ), mix( c, d, u.x ), u.y ) * 2.0 - 1.0;
}
// Enhanced raindrop ring slope with more realistic ripple propagation
vec2 wsRippleLayer( vec2 p, float cellM, float rate, float t, float seed ) {
  vec2 q = p / cellM + seed;
  vec2 cell = floor( q );
  float h = wsHash( cell + seed );
  float cyc = t * rate + h;
  float n = floor( cyc );
  float ph = cyc - n;
  // More natural ripple centers with slight randomness
  vec2 c = 0.35 + 0.3 * vec2( wsHash( cell + vec2( n * 1.37, 3.1 ) ), wsHash( cell + vec2( 7.7, n * 2.11 ) ) );
  vec2 d = ( fract( q ) - c ) * cellM;
  float r = length( d );
  // Enhanced ripple propagation with realistic damping
  float x = ( r - ph * 0.16 ) / 0.024;
  if ( abs( x ) > 2.6 ) return vec2( 0.0 );
  float e = exp( -x * x );
  // Enhanced envelope for more natural ripple decay
  float env = ( 1.0 - ph ) * ( 1.0 - ph ) * smoothstep( 0.0, 0.06, ph );
  // Improved ripple wave equation for more realistic water displacement
  float dhdr = 0.06 * ( 3.14159 * cos( 3.14159 * x ) - 2.0 * x * sin( 3.14159 * x ) ) * e * env;
  return dhdr * d / max( r, 1e-4 );
}
// Enhanced ripple system with multiple layers for more realistic water effects
vec2 wsRipples( vec2 p, float t ) {
  // Primary ripple layer
  vec2 primary = wsRippleLayer( p, RIPPLE_CELL_SIZE, RIPPLE_SPEED, t, 0.0 );
  // Secondary ripple layer with different frequency and offset
  vec2 secondary = wsRippleLayer( p, RIPPLE_CELL_SIZE * 0.75, RIPPLE_SECONDARY_SPEED, t, RIPPLE_SECONDARY_OFFSET );
  // Combine ripples with proper weighting
  return primary + secondary * 0.6;
}
`;

// Enhanced wet road parameters for more realistic water effects
const WET_ALBEDO = 0.34;
const DAMP_ROUGHNESS = 0.20;
const PUDDLE_ROUGHNESS = 0.045;

export function applyWetRoad(material: THREE.MeshStandardMaterial): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec3 lampA, lampB; varying vec3 vLampA, vLampB; attribute float lineOffset; varying float vLineOffset; varying vec3 vWetP; attribute vec3 roadDir; varying vec3 vRoadDir; varying vec2 vRoadUv;")
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvLampA = lampA; vLampB = lampB; vLineOffset = lineOffset; vWetP = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz; vRoadDir = roadDir; vRoadUv = uv;",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `#include <common>
varying vec3 vWetP;
varying float vLineOffset;
varying vec3 vLampA, vLampB;
varying vec3 vRoadDir;
varying vec2 vRoadUv;
uniform float uCircuitLights;
uniform float uWet;
uniform float uRain;
uniform float uWetTime;
uniform float uRayRange;
uniform vec3 uTail[4];
uniform float uTailOn;
uniform vec4 uCarP[4];
uniform vec2 uCarF[4];
uniform vec3 uCarC[4];
uniform float uCarOn;
uniform float uAnalytic;
${NOISE_GLSL}
// One-bounce analytic ray tracing against finite light-source proxies. No extra render target.
float wsTraceEmitter(vec3 origin, vec3 dir, vec3 center, float radius, float rough) {
  vec3 oc = center - origin;
  float t = dot(oc, dir);
  if (t <= 0.0 || t > uRayRange) return 0.0;
  float d2 = max(0.0, dot(oc, oc) - t*t);
  float footprint = radius + t * (0.009 + rough * 0.10);
  float discriminant = footprint*footprint - d2;
  if (discriminant <= 0.0) return 0.0;
  float hit = t - sqrt(discriminant);
  if (hit < 0.0) return 0.0;
  return smoothstep(0.0, footprint*footprint, discriminant) * radius / max(radius, footprint)
    * (1.0 - smoothstep(uRayRange * 0.65, uRayRange, t));
}
vec2 fixtureLight(vec3 fixture, vec3 viewDir, vec3 surface, vec3 refl, float film, float rough, float rayFade) {
  vec3 ray = fixture - vWetP;
  float d2 = max(dot(ray, ray), 1.0);
  vec3 L = ray * inversesqrt(d2);
  // A floodlight's lens throws a cone, not a wash: keep the bright part under the fixture and
  // let the skirt die off quickly. The old broad spill painted a wide, flat disc of light over
  // the road as the car drove under each pole.
  float downwardBeam = smoothstep(0.24, 0.82, L.y);
  float attenuation = (240.0 * downwardBeam + 8.0 * smoothstep(0.04, 0.5, L.y)) / (90.0 + d2);
  float glossy = max(0.0, dot(reflect(-L, surface), viewDir));
  float specular = pow(glossy, mix(64.0, 11.0, rough));
  // Simple height-based falloff for the light beam: core is brightest near the fixture,
  // fading smoothly toward the edges. This avoids needing full ray-marching in the fragment
  // shader while still selling the "volume" feel of floodlights.
  float Ldist = length(L);
  float beamWidth = smoothstep(0.24, 0.82, L.y / max(Ldist, 0.001));
  float coreFalloff = 1.0 - smoothstep(0.0, 0.3, Ldist);
  // Mix the narrow emitter image into the lobe; don't add the same lamp twice at its peak.
  return vec2(max(0.0, dot(L, surface)), mix(specular, max(specular, 2.6 * traced), rayFade) * film) * attenuation * (0.8 + 0.2 * coreFalloff);
}`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        /* glsl */ `#include <roughnessmap_fragment>
float wsFilm = 0.0, wsPuddle = 0.0, wsSoak = 0.0;
// The camera ray is the same for every wet-light calculation in this fragment: sharing it saves
// two normalizes and a second length in the floodlight and tail-light reflection blocks.
vec3 wsToCam = cameraPosition - vWetP;
float wsCameraDistance = length( wsToCam );
vec3 wsSight = wsToCam / max( wsCameraDistance, 1e-4 );
{
  float line = 1.0 - smoothstep(0.6, 2.8, abs(vLineOffset));
  roughnessFactor = mix(roughnessFactor, 0.64, line * 0.75);
  if (uWet > 0.001) {
  vec2 wp = vWetP.xz;
  float broadWet = wsNoise( wp / 9.0 );
  float fine = wsNoise( wp / 2.3 );
  // a damp road dries unevenly; a soaked one is evenly wet
  // the racing line is swept clean by every car and drains faster: it dries before the rest of
  // the road, which is exactly what a real racing line looks like in a drying session
  float wet = clamp( uWet * (1.0 - 0.58 * line) * ( 1.0 + ( 0.22 * broadWet + 0.08 * fine ) * ( 1.0 - uWet ) ), 0.0, 1.35 );
  // Lowered wet threshold for more responsive water detection
  float level = clamp( ( uWet - 0.50 ) / 0.50, 0.0, 1.0 );
  // Enhanced puddle formation with more natural distribution
  float relief = 0.5 + 0.34 * broadWet + 0.16 * fine;
  float puddle = smoothstep( 0.62, 0.82, relief ) * level * (1.0 - 0.88 * line);
  float soak = smoothstep( 0.0, 0.55, wet );
  wsFilm = clamp(wet * 0.85 + puddle * 0.45, 0.0, 1.0);
  wsPuddle = puddle;
  wsSoak = soak;
  float luma = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
  // water in the pores: darker and a little more saturated, less light scattered back out white
  diffuseColor.rgb = max( mix( vec3( luma ), diffuseColor.rgb, 1.0 + 0.3 * soak ), 0.0 )
    * mix( 1.0, ${WET_ALBEDO.toFixed(2)}, soak ) * mix( 1.0, 0.8, puddle );
  // rough when damp, smoother under a film, a mirror where water stands; rain impacts roughen it
  roughnessFactor = mix( roughnessFactor, ${DAMP_ROUGHNESS.toFixed(2)}, soak );
  // LibreCorsa asphalt-sheen.ts @ 0b3dbd9, adapted for this track's world-space mask.
  float lc26NdotV = abs(wsSight.y);
  float lc26WetFresnel = pow( 1.0 - lc26NdotV, 3.0 ) * min(wet, 1.0);
  roughnessFactor = mix(roughnessFactor, ${PUDDLE_ROUGHNESS.toFixed(3)} + 0.04 * uRain,
    clamp(puddle + 0.35 * lc26WetFresnel, 0.0, 1.0));
  // the roughness map's own variation only nudges the wet result
  roughnessFactor = mix( roughnessFactor, roughnessFactor * ( 0.92 + 0.16 * fine ), soak * 0.5 );
  }
}
// ---- asphalt: the road's own surface, dry or wet --------------------------------------------
// The aggregate is not a uniform matte sheet. Seen at a shallow angle the sheen is stretched along
// the direction of travel; the wheel tracks are polished smoother than the crown between them; a
// tar seam crosses the ribbon every 24 m. None of this is in the tile texture, so it cannot repeat.
{
  vec3 sight = normalize( vWetP - cameraPosition );
  vec3 rd = vec3( vRoadDir.x, 0.0, vRoadDir.z ) + vec3( 1e-4 );
  float along = abs( dot( normalize( vec2( sight.x, sight.z ) + 1e-4 ), normalize( vec2( rd.x, rd.z ) + 1e-4 ) ) );
  float dry = clamp( 1.0 - uWet * 1.5, 0.0, 1.0 );
  float track = 1.0 - smoothstep( 0.6, 2.8, abs( vLineOffset ) );
  roughnessFactor *= mix( 1.0, 0.88 + 0.12 * along, dry * 0.6 );
  roughnessFactor = mix( roughnessFactor, roughnessFactor * 0.88, track * dry * 0.55 );
  float seamDist = vRoadUv.y * 9.0;
  float seam = smoothstep( 0.975, 0.999, fract( seamDist / 24.0 ) ) * ( 1.0 - smoothstep( 0.02, 0.09, fwidth( seamDist ) ) );
  diffuseColor.rgb *= 1.0 - 0.42 * seam;
  roughnessFactor = mix( roughnessFactor, roughnessFactor * 0.9, seam );
}
`,
      )
      .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
float wsRayFade = 1.0 - smoothstep(uRayRange * 0.48, uRayRange, wsCameraDistance);
vec3 wsSurface = normalize(transpose(mat3(viewMatrix)) * normal);
vec3 wsReflect = reflect(-wsSight, wsSurface);
if (uCircuitLights > 0.001) {
  float fresnel = 0.025 + 0.975 * pow(1.0 - clamp(dot(wsSurface, wsSight), 0.0, 1.0), 5.0);
   vec2 lit = fixtureLight(vLampA, wsSight, wsSurface, wsReflect, wsFilm, roughnessFactor, wsRayFade)
            + fixtureLight(vLampB, wsSight, wsSurface, wsReflect, wsFilm, roughnessFactor, wsRayFade);
  vec3 lampColor = uCircuitLights * vec3(1.0, 0.94, 0.83);
  // Wet tarmac catches the lamp pools; a dry road should keep its own lighting instead of a
  // second painted pool from this shader.
  reflectedLight.directDiffuse += lit.x * lampColor * diffuseColor.rgb * (0.45 + 0.55 * wsFilm);
  reflectedLight.directSpecular += lit.y * fresnel * lampColor;
}
// Enhanced taillight reflections on wet road with proper falloff and color
if (uTailOn * wsFilm > 0.002 && wsCameraDistance < uRayRange) {
  // Enhanced taillight color with deeper reds for night racing
  vec3 tailColor = vec3(1.0, 0.03, 0.01);
  float fresnel = 0.04 + 0.96 * pow(1.0 - clamp(dot(wsSurface, wsSight), 0.0, 1.0), 5.0);
  for (int i = 0; i < 4; i++) {
    vec3 ray = uTail[i] - vWetP;
    float r2 = dot(ray, ray);
    if (r2 > 52.0 * 52.0 || ray.y < 0.03) continue;
    float d2 = max(r2, 0.8);
    vec3 L = ray * inversesqrt(d2);
    vec3 H = normalize(L + wsSight);
    float glossy = pow(max(dot(wsSurface, H), 0.0), 90.0);
    float pool = 1.0 / (1.0 + d2 * 0.35);
    float traced = 0.0;
    if (uAnalytic > 0.5) traced = wsTraceEmitter(vWetP, wsReflect, uTail[i], 0.13, roughnessFactor);
    // Enhanced falloff based on distance and road curvature
    float falloff = (1.0 - smoothstep(36.0 * 36.0, 52.0 * 52.0, r2)) * wsRayFade;
    // Enhanced reflection with wet road multiplier
    reflectedLight.directSpecular += tailColor * max(glossy * pool * 8.0, traced * 3.5)
      * uTailOn * wsFilm * falloff * (0.30 + 0.70 * fresnel);
  }
}
if (uCarOn * wsFilm * wsRayFade > 0.02 && uAnalytic > 0.5 && wsReflect.y > 0.0) {
  float carHit = 0.0; float carDepth = 65.0; vec3 carCol = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    if (uCarP[i].w < 0.5) continue;
    vec3 o = vWetP - uCarP[i].xyz;
    if (dot(o.xz, o.xz) > 60.0 * 60.0) continue;
    vec2 f = uCarF[i], r = vec2(f.y, -f.x);
    // ray into the car frame, scaled so the body ellipsoid (1.0 x 0.5 x 2.75 m half-axes) is a unit sphere
    vec3 lo = vec3(dot(o.xz, r) / 1.0, o.y / 0.5, dot(o.xz, f) / 2.75);
    vec3 ld = vec3(dot(wsReflect.xz, r) / 1.0, wsReflect.y / 0.5, dot(wsReflect.xz, f) / 2.75);
    float a = dot(ld, ld), b = dot(lo, ld), c = dot(lo, lo) - 1.0;
    float disc = b * b - a * c;
    if (disc <= 0.0 || b > 0.0) continue;
    float invA = 1.0 / max(a, 1e-4);
    float depth = (-b - sqrt(disc)) * invA;
    if (depth < 0.0 || depth >= carDepth) continue;
    // soft silhouette widened by roughness, so a damp road blurs the shape and a puddle keeps it sharp
    float h = smoothstep(0.0, 0.05 + roughnessFactor * 0.45, disc * invA);
    if (h > 0.015) { carDepth = depth; carHit = h; carCol = uCarC[i]; }
  }
  float carFres = 0.05 + 0.95 * pow(1.0 - clamp(dot(wsSurface, wsSight), 0.0, 1.0), 4.0);
  // Enhanced car reflection strength: brighter reflections on wet surfaces
  float k = carHit * wsFilm * carFres * uCarOn * wsRayFade;
  reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, carCol * carFres, clamp(k * 1.4, 0.0, 0.92));
}`)
      .replace(
        "#include <normal_fragment_maps>",
        /* glsl */ `#include <normal_fragment_maps>
{
  vec2 wp = vWetP.xz;
  // derivatives taken outside the branches: inside one they are undefined
  float foot = max( fwidth( wp.x ), fwidth( wp.y ) );
  if (uWet > 0.001) {
  float puddle = wsPuddle;
  float soak = wsSoak;
  // water fills the tarmac's texture: the stone normal map drowns under a film and goes under standing water
  normal = normalize( mix( normal, nonPerturbedNormal,
    clamp( 0.85 * puddle + 0.9 * soak, 0.0, 1.0 ) ) );
  // the water's own unevenness at the metre scale, which a wet road really has, faded out before
  // it can shimmer: the texture's high-frequency relief is exactly what the water hides
  float undFade = 1.0 - smoothstep( 0.01, 0.05, foot );
  if ( uAnalytic > 0.5 && soak * undFade > 0.01 ) {
    float h0 = wsNoise( wp / 0.9 );
    vec2 g = vec2( wsNoise( wp / 0.9 + vec2( 0.6, 0.0 ) ) - h0, wsNoise( wp / 0.9 + vec2( 0.0, 0.6 ) ) - h0 );
    normal = normalize( normal - mat3( viewMatrix ) * vec3( g.x, 0.0, g.y ) * ( 0.3 * soak * undFade ) );
  }
  // raindrop rings: mostly on standing water, faintly on the film, gone once a pixel is wider than a ripple
  float fade = 1.0 - smoothstep( 0.012, 0.035, foot );
  float amount = uRain * ( puddle + 0.5 * ( 1.0 - puddle ) * soak ) * fade;
  if ( amount > 0.020 && (uAnalytic > 0.5 || wsCameraDistance < 24.0) ) {
    // Enhanced rain impact: stronger ripples on puddles, visible even on thin film
    vec2 slope = wsRipples( wp, uWetTime ) * amount * 1.2;
    normal = normalize( normal - mat3( viewMatrix ) * vec3( slope.x, 0.0, slope.y ) );
  }
  }
  // The aggregate itself: chips of stone standing proud of the binder. It is far finer than the
  // tiled normal map, so it is derived in world space and faded out once a pixel is wider than a
  // stone (otherwise it would shimmer into noise at the end of a straight). Water covers it.
  {
    vec2 gp2 = vWetP.xz;
    float foot2 = max( fwidth( gp2.x ), fwidth( gp2.y ) );
    float fade2 = 1.0 - smoothstep( 0.006, 0.03, foot2 );
    float dry2 = clamp( 1.0 - uWet * 1.6, 0.0, 1.0 );
    if ( uAnalytic > 0.5 && fade2 * dry2 > 0.01 ) {
      vec2 q = gp2 / 0.27;
      float h0 = wsNoise( q );
      vec2 g2 = vec2( wsNoise( q + vec2( 0.65, 0.0 ) ) - h0, wsNoise( q + vec2( 0.0, 0.65 ) ) - h0 );
      normal = normalize( normal - mat3( viewMatrix ) * vec3( g2.x, 0.0, g2.y ) * ( 0.22 * fade2 * dry2 ) );
    }
  }
}`,
      );
  };
  material.customProgramCacheKey = () => "wet-road-analytic-ray-v7";
  material.needsUpdate = true;
}
