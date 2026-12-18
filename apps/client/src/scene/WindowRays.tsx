import type { RoomQualityTier } from '@neeko/protocol';
import { useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { SceneBridge } from './scene-bridge.js';

// A sheared volume starts inside the bay window and ends at the floor.
// Slice across the most face-on axis in beam space. Each sample depth-tests
// against opaque scene geometry, including the moving skinned avatar.
const vertexShader = `
uniform float uSlices;
varying vec3 vBeam;
varying vec3 vWorld;
varying vec3 vPlane;
void main() {
  vec3 forward = vec3(viewMatrix[0].z, viewMatrix[1].z, viewMatrix[2].z);
  vec3 dx = vec3(1.,0.,-.62)/1.32;
  vec3 dy = vec3(0.,1.,.55)/1.68;
  vec3 dz = vec3(0.,0.,1./3.15);
  vec3 projected = abs(vec3(dot(dx,forward),dot(dy,forward),dot(dz,forward)));
  float layer = (float(gl_InstanceID)+.5)/uSlices;
  vec2 uv0 = position.xy+.5;
  if (projected.x > max(projected.y,projected.z)) {
    vBeam = vec3(layer,uv0); vPlane = dx;
  } else if (projected.y > projected.z) {
    vBeam = vec3(uv0.x,layer,uv0.y); vPlane = dy;
  } else {
    vBeam = vec3(uv0,layer); vPlane = dz;
  }
  float z = vBeam.z * 3.15;
  vWorld = vec3(-1.92+1.32*vBeam.x+.62*z, .76+1.68*vBeam.y-.55*z, -1.80+z);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld,1.);
}`;

const fragmentShader = `
uniform float uSlices;
uniform vec3 uTint;
uniform vec4 uFlow;
uniform float uDensity;
varying vec3 vBeam;
varying vec3 vWorld;
varying vec3 vPlane;
void main() {
  vec3 edge = min(vBeam, 1.-vBeam);
  float fade = smoothstep(0.,.16,edge.x)*smoothstep(0.,.21,edge.y)
             * smoothstep(0.,.08,edge.z)*smoothstep(.0,.18,vWorld.y);
  float x = vBeam.x + .018*sin(uFlow.x*.43 + vBeam.y*3.);
  float bars = .32 + .68*smoothstep(.04,.24,abs(x-.49));
  float streaks = .62 + .38*cos(22.*x + .24*sin(uFlow.x*.36));
  vec3 ray = normalize(vWorld-cameraPosition);
  float stepSize = 1./(uSlices*max(.24,abs(dot(ray,vPlane))));
  float phase = .7+.65*pow(abs(dot(ray,normalize(vec3(.62,-.55,1.)))),4.);
  float density = uDensity * fade * bars * streaks * phase * exp(-2.3*vBeam.z);
  gl_FragColor = vec4(uTint,density*stepSize);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export function WindowRays({bridge, quality}: {bridge: SceneBridge; quality: RoomQualityTier}) {
  const mesh = useRef<THREE.InstancedMesh<THREE.PlaneGeometry, THREE.ShaderMaterial>>(null);
  const slices = quality === 'eco' ? 12 : quality === 'ultra' ? 36 : 24;
  const uniforms = useMemo(() => ({
    uSlices: {value: slices}, uTint: bridge.roomLight.tint,
    uFlow: bridge.roomLight.flow, uDensity: {value: 0},
  }), [bridge, slices]);
  useFrame(() => {
    const s = bridge.roomLight;
    if (!mesh.current) return;
    mesh.current.visible = s.strength > .001;
    // R3F merges material uniforms on mount. Drive the live wrappers.
    const live = mesh.current.material.uniforms;
    live.uTint!.value = s.tint.value;
    live.uFlow!.value = s.flow.value;
    live.uDensity!.value = .145*s.cream + .105*s.neon + .32*s.sunset + .035*s.pulse;
  });
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, slices]} name="window-rays"
      frustumCulled={false} renderOrder={3} count={slices}>
      <planeGeometry args={[1,1]} />
      <shaderMaterial uniforms={uniforms} vertexShader={vertexShader} fragmentShader={fragmentShader}
        side={THREE.DoubleSide} forceSinglePass transparent depthWrite={false} blending={THREE.AdditiveBlending} />
    </instancedMesh>
  );
}
