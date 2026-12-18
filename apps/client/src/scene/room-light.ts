import * as THREE from 'three';
import { computeTurntableLightPositionInto, type LookDevQaState } from '../engine/lookdev-qa.js';
import type { MToonMaterialSnapshot } from '@neeko/rendering-core';

const peach = new THREE.Color(0xffb98f);
const cream = new THREE.Color(0xfff4ed);
const ice = new THREE.Color(0x69eaff);
const rose = new THREE.Color(0xff75d9);
const dusk = new THREE.Color(0x96a4ff);
const moon = new THREE.Color(0xffd7ec);

export function createRoomLightState() {
  return {
    cream: 0, neon: 0, sunset: 0, strength: 0,
    touchAge: 2, touchSide: 0, pulse: 0, clock: 0,
    key: new THREE.Vector3(), rim: new THREE.Vector3(),
    tint: { value: new THREE.Color() },
    flow: { value: new THREE.Vector4() },
  };
}
type LightState = ReturnType<typeof createRoomLightState>;

export function stepRoomLight(s: LightState, qa: LookDevQaState, delta: number, beat: number) {
  const dt = Math.min(.05, Math.max(0, delta));
  const enabled = qa.lightingPreset === 'default' && qa.viewMode === 'normal';
  const look = enabled ? qa.roomLook ?? 'cream' : 'original';
  const k = look === 'original' ? 1 : 1 - Math.exp(-6 * dt);
  s.cream += ((look === 'cream' ? 1 : 0) - s.cream) * k;
  s.sunset += ((look === 'sunset' ? 1 : 0) - s.sunset) * k;
  s.neon += ((look === 'neon' ? 1 : 0) - s.neon) * k;
  s.strength = s.cream + s.neon + s.sunset;
  s.clock += dt;
  s.touchAge = Math.min(1.2, s.touchAge + dt);
  const t = s.touchAge / 1.2;
  s.pulse = s.strength * Math.min(1, 6.75 * t * (1-t) * (1-t) + .24 * beat);
  s.tint.value.copy(moon).lerp(ice, s.neon).lerp(peach, s.sunset);
  s.flow.value.set(s.clock, s.strength, s.pulse, s.touchSide);
  // Offset the existing turntable instead of stealing its manual/auto controls.
  computeTurntableLightPositionInto(s.key, qa.turntableAzimuthDeg - 68 * s.sunset,
    qa.turntableElevationDeg - 26 * s.sunset, 3.4, 1.1);
}

export function applyRoomLight(s: LightState, yaw: number, key: THREE.DirectionalLight,
  fill: THREE.DirectionalLight, rim: THREE.DirectionalLight, hemi: THREE.HemisphereLight) {
  if (!s.strength) {
    // The caller rebuilds base key/fill/hemi values from lighting every frame; only the rim
    // offset lives here, so restoring it is the complete "original" reset.
    rim.position.set(-2, 2.2, -1.8);
    return;
  }
  key.color.lerp(cream, .55 * s.cream).lerp(peach, .83 * s.sunset).lerp(dusk, .35 * s.neon);
  key.intensity *= 1 + .05 * s.cream - .23 * s.neon;
  // Keep the bounce and kicker on opposite sides of the head as the avatar turns.
  const deg = THREE.MathUtils.radToDeg(yaw);
  computeTurntableLightPositionInto(s.rim, deg - 38 + 95 * s.neon, 12, 3.2, 1.1);
  fill.position.lerp(s.rim, s.strength);
  fill.color.lerp(cream, s.strength).lerp(rose, .67 * s.neon);
  fill.intensity += (.63 - fill.intensity) * s.strength + .23 * s.sunset + .09 * s.pulse;
  computeTurntableLightPositionInto(s.rim, deg - 132 + 23 * s.neon, 13, 3, .85);
  rim.position.set(-2, 2.2, -1.8).lerp(s.rim, s.strength);
  rim.color.lerp(moon, .61 * s.cream).lerp(ice, s.neon).lerp(dusk, s.sunset);
  rim.intensity *= 1 + .15 * s.cream + .34 * s.neon + .16 * s.pulse;
  hemi.color.lerp(s.tint.value, .19 * s.strength);
  hemi.intensity += .05 * s.strength;
}

// Rest coordinates keep the fabric seams and hair lighting attached through skinning.
const output = 'gl_FragColor = vec4( col, diffuseColor.a );';
// G7 shares its dark cloth atlas with gloves and accessories. Define the
// piping in bind-space metres so it follows skinning across UV seams.
const bodice = `
#ifndef OUTLINE
{
  float x = abs(vRoomStrand.x + .002);
  float y = vRoomStrand.y;
  float front = smoothstep(.07, .135, vRoomStrand.z);
  float garment = (1.0 - smoothstep(.124, .14, x)) * smoothstep(1.105, 1.115, y)
                * (1.0 - smoothstep(1.348, 1.36, y));
  // Shallow sweetheart curve in bind space. Keep one antialiased edge.
  float lobe = sin(3.14159*clamp(x/.118,0.,1.));
  float bib = y - 1.245 - .017*lobe + .009*smoothstep(.08,.125,x);
  float aa = max(.0004, fwidth(bib)*.55);
  float trim = 1.-smoothstep(.0004,.0004+aa,abs(bib));
  float lightness = dot(col, vec3(.21,.72,.07));
  float light = .68 + .32*lightness/(lightness+.038);
  float side = smoothstep(.055,.119,x);
  vec3 satin = vec3(.024,.029,.083)*light*(1.-.38*side) + .035*min(col,vec3(.12));
  vec3 panel = mix(vec3(.10,.078,.128),vec3(.03,.026,.065),smoothstep(.0,.10,bib));
  satin = mix(satin,panel*light,front*smoothstep(-aa,aa,bib));
  satin = mix(satin,vec3(.39,.39,.54)*light,front*.72*trim);
  satin *= .84 + .16*smoothstep(1.121,1.125,y);
  col = mix(col,satin,garment);
}
#endif
`;

// G7's exposed midriff shares the jacket atlas. Preserve the shaded
// intensity of the original pass and confine the skin tint to the torso.
const midriff = `
#ifndef OUTLINE
{
  float x = abs(vRoomStrand.x + .002);
  float y = vRoomStrand.y;
  float waist = (1.-smoothstep(.097,.107,x))*smoothstep(1.051,1.062,y)
              * (1.-smoothstep(1.13,1.14,y))*smoothstep(.08,.11,vRoomStrand.z);
  vec3 skin = vec3(1.19,.875,.735)*col;
  col = mix(col,skin,waist);
}
#endif
`;

const sheen = `
#ifndef OUTLINE
{
  float side = smoothstep(-0.045, 0.045, vRoomStrand.x * uRoomFlow.w);
  float phase = vRoomStrand.y * 32.0 + abs(vRoomStrand.x)*6.0
    + 0.24*sin(vRoomStrand.x*94.0 + vRoomStrand.z*33.0) - uRoomFlow.x*1.1;
  float ring = pow(max(0.0,cos(phase)), 12.0);
  float edge = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))),0.0,1.0), 2.0);
  float flash = uRoomFlow.z * (0.08 + 0.92*side);
  float hairShade = 1.0 - smoothstep(0.02,0.32,dot(col, vec3(.21,.72,.07)));
  float energy = uRoomFlow.y*(0.036*ring + 0.052*edge) + flash*(0.20*ring + 0.23*edge + 0.038);
  vec3 coolBounce = vec3(.34,.43,1.) * (0.012 + 0.092*edge + 0.026*ring);
  col += uRoomTint*energy + coolBounce*hairShade*uRoomFlow.y;
}
#endif
`;

export function bindRoomSheen(snaps: readonly MToonMaterialSnapshot[], s: LightState, isG7Layout: boolean) {
  const restore: Array<() => void> = [];
  for (const {material: mat} of snaps) {
    const cloth = isG7Layout && mat.name === 'Neeko_Cloth_Dark_Upper';
    const waist = isG7Layout && mat.name === 'Neeko_Jacket_Upper';
    const hair = /^(Neeko_V3_Hair|Neeko_Hair_00_HAIR|Neeko_Hair_Bangs|tripo_mat_01a27dc8)$/.test(mat.name);
    if (mat.isOutline || (!cloth && !hair && !waist)) continue;
    const compile = mat.onBeforeCompile;
    const cacheKey = mat.customProgramCacheKey;
    const base = cacheKey.call(mat);
    mat.customProgramCacheKey = () => base + (cloth ? ':g7-bodice-v2' : waist ? ':g7-midriff-v1' : ':room-sheen-v1');
    mat.onBeforeCompile = function(shader: THREE.WebGLProgramParametersWithUniforms, renderer: THREE.WebGLRenderer) {
      compile.call(this, shader, renderer);
      // MToon repeats the output in DEBUG_LITSHADERATE. Only the last write
      // reaches the normal render pass, after rim lighting and emission.
      const end = shader.fragmentShader.lastIndexOf(output);
      if (end < 0 || !shader.vertexShader.includes('void main()')) return;
      if (hair) {
        shader.uniforms.uRoomFlow = s.flow;
        shader.uniforms.uRoomTint = s.tint;
      }
      shader.vertexShader = 'varying vec3 vRoomStrand;\n' +
        shader.vertexShader.replace(/void main\(\)\s*\{/, '$&\n vRoomStrand = position;');
      shader.fragmentShader = 'varying vec3 vRoomStrand; uniform vec4 uRoomFlow; uniform vec3 uRoomTint;\n' +
        shader.fragmentShader.slice(0, end) + (cloth ? bodice : waist ? midriff : sheen) + shader.fragmentShader.slice(end);
    };
    mat.needsUpdate = true;
    restore.push(() => {
      mat.onBeforeCompile = compile;
      mat.customProgramCacheKey = cacheKey;
      mat.needsUpdate = true;
    });
  }
  return () => { for (const undo of restore) undo(); };
}
