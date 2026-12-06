import * as THREE from "three";

/*
 * Volumetric haze for every lit surface, replacing three's flat "mix towards fog colour at depth".
 *
 * A real circuit is seen through air that is not evenly spread: it pools on the ground, thins with
 * height, and glows where light passes through it, so distance reads as haze instead of a grey
 * wash. Three's fog only knows the depth of a fragment, so all of that was missing. This patch
 * rewrites the fog chunks once, before any material compiles:
 *
 *  - the fragment's world position is carried through the vertex shader, so the fog can measure the
 *    real distance from the camera rather than a view-space depth (a wide-angle nose camera no
 *    longer fogs the far corner differently from the straight ahead);
 *  - density falls off exponentially with height, which puts a low bank of mist on the tarmac and
 *    keeps the air above it clear: the effect that makes a rainy circuit feel deep;
 *  - the scattered light is a touch brighter low down, so the veil takes the colour of the sky near
 *    the horizon and warms over a sunlit surface instead of tinting everything flat.
 *
 * The existing weather tuning (fogNear/fogFar, mist banks, rain) still drives it, so nothing that
 * was balanced before has to be re-tuned: only the shape of the falloff changes. It costs a few
 * extra instructions per pixel and no extra pass or draw call, so it cannot break the frame budget
 * the way a screen-space march with its own depth texture would.
 */

let installed = false;

export function installVolumetricFog(): void {
  if (installed) return;
  installed = true;

  THREE.ShaderChunk.fog_pars_vertex = /* glsl */ `#ifdef USE_FOG
	varying float vFogDepth;
	varying vec3 vFogWorld;
#endif`;

  // `position` (not `transformed`) is present in every stock vertex shader that includes the fog
  // chunk, including points and sprites, so this can never fail to compile on one material.
  THREE.ShaderChunk.fog_vertex = /* glsl */ `#ifdef USE_FOG
	vFogDepth = - mvPosition.z;
	vFogWorld = ( modelMatrix * vec4( position, 1.0 ) ).xyz;
#endif`;

  THREE.ShaderChunk.fog_pars_fragment = /* glsl */ `#ifdef USE_FOG
	uniform vec3 fogColor;
	varying float vFogDepth;
	varying vec3 vFogWorld;
	#ifdef FOG_EXP2
		uniform float fogDensity;
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
#endif`;

  THREE.ShaderChunk.fog_fragment = /* glsl */ `#ifdef USE_FOG
	// how much air the view ray actually crossed, and how low it sat: the haze is thick on the
	// ground and thins out with height, which is what gives the circuit depth
	float lcFogDist = distance( vFogWorld, cameraPosition );
	float lcFogLow = exp( - max( vFogWorld.y + 1.2, 0.0 ) / 55.0 );
	#ifdef FOG_EXP2
		float lcFogD = fogDensity * vFogDepth;
		float lcFogAmt = 1.0 - exp( - lcFogD * lcFogD * ( 0.76 + 0.52 * lcFogLow ) );
	#else
		float lcFogAmt = smoothstep( fogNear, fogFar, lcFogDist ) * ( 0.80 + 0.34 * lcFogLow );
	#endif
	// light carried by the air itself: a little brighter where the veil is, so a sunlit straight
	// stays bright behind it and the fog reads as distance, not as a dirty tint
	vec3 lcFogCol = fogColor * ( 0.96 + 0.10 * lcFogLow );
	gl_FragColor.rgb = mix( gl_FragColor.rgb, lcFogCol, clamp( lcFogAmt, 0.0, 1.0 ) );
#endif`;
}
