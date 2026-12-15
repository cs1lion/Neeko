import { MToonMaterial } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  applyLookTuningToMToonSnapshots,
  applyRenderingProfileToRoot,
  cloneRibbonMaterials,
  computeTurntableLightPosition,
  DesktopCelProfile,
  injectAnimeMaterialGlsl,
  inspectModelMaterials,
  isMToonMaterial,
  NEEKO_ANIME_V1_CAL_ACES_PROFILE,
  NEEKO_ANIME_V1_CAL_AGX_PROFILE,
  NEEKO_BASELINE_PROFILE,
  parseRenderingProfile,
  resolveAnimeMaterialRole,
  resolveDesktopCelProfile,
  serializeRenderingProfile,
  snapshotMToonMaterials,
  type RenderingProfile,
} from '../index.js';

describe('@neeko/rendering-core', () => {
  describe('RenderingProfile baseline & serialization', () => {
    it('matches apps/client production baseline defaults', () => {
      expect(NEEKO_BASELINE_PROFILE.version).toBe('1.0');
      expect(NEEKO_BASELINE_PROFILE.renderer.toneMapping).toBe('AgX');
      expect(NEEKO_BASELINE_PROFILE.renderer.exposure).toBe(0.98);
      expect(NEEKO_BASELINE_PROFILE.lighting.keyLight.azimuthDeg).toBe(36);
      expect(NEEKO_BASELINE_PROFILE.lighting.keyLight.elevationDeg).toBe(44);
      expect(NEEKO_BASELINE_PROFILE.lighting.keyLight.intensity).toBe(1.15);
      expect(NEEKO_BASELINE_PROFILE.lighting.ibl.intensity).toBe(0.28);
      expect(NEEKO_BASELINE_PROFILE.postProcessing.bloom.threshold).toBe(1.8);
      expect(NEEKO_BASELINE_PROFILE.postProcessing.bloom.strength).toBe(0.18);
      expect(NEEKO_BASELINE_PROFILE.postProcessing.bloom.radius).toBe(0.34);
      expect(NEEKO_BASELINE_PROFILE.postProcessing.bloomGuard.maxLuminance).toBe(0.92);
      expect(NEEKO_BASELINE_PROFILE.postProcessing.vignette.strength).toBe(0.08);
      expect(NEEKO_BASELINE_PROFILE.postProcessing.cas.sharpness).toBe(0.22);
      expect(NEEKO_BASELINE_PROFILE.materialRules.shaderModel).toBe('mtoon');
      expect(NEEKO_BASELINE_PROFILE.materialRules.celExtension.faceSdf.softness).toBe(0.075);
      expect(NEEKO_BASELINE_PROFILE.materialRules.celExtension.faceSdf.sssIntensity).toBe(0.16);
      expect(NEEKO_BASELINE_PROFILE.materialRules.celExtension.faceSdf.shadowStrength).toBe(0.85);
      expect(NEEKO_BASELINE_PROFILE.materialRules.celExtension.hairSpecScale).toBe(1);
    });

    it('round-trips serializeRenderingProfile and parseRenderingProfile cleanly', () => {
      const json = serializeRenderingProfile(NEEKO_BASELINE_PROFILE);
      const parsed = parseRenderingProfile(json);
      expect(parsed).toEqual(NEEKO_BASELINE_PROFILE);
    });

    it('supports backward-compatible celExtension.hairSpecScale (defaults to 1 for legacy JSON, 0..2 range)', () => {
      const legacy = JSON.parse(serializeRenderingProfile(NEEKO_BASELINE_PROFILE)) as {
        materialRules: { celExtension: Record<string, unknown> };
      };
      delete legacy.materialRules.celExtension.hairSpecScale;
      expect(parseRenderingProfile(legacy).materialRules.celExtension.hairSpecScale).toBe(1);

      const hairOff: RenderingProfile = {
        ...NEEKO_BASELINE_PROFILE,
        name: 'hair-spec-off',
        materialRules: {
          ...NEEKO_BASELINE_PROFILE.materialRules,
          celExtension: { ...NEEKO_BASELINE_PROFILE.materialRules.celExtension, hairSpecScale: 0 },
        },
      };
      const reparsed = parseRenderingProfile(serializeRenderingProfile(hairOff));
      expect(reparsed.materialRules.celExtension.hairSpecScale).toBe(0);

      const outOfRange: RenderingProfile = {
        ...NEEKO_BASELINE_PROFILE,
        materialRules: {
          ...NEEKO_BASELINE_PROFILE.materialRules,
          celExtension: { ...NEEKO_BASELINE_PROFILE.materialRules.celExtension, hairSpecScale: 2.5 },
        },
      };
      expect(() => parseRenderingProfile(outOfRange)).toThrow(/hairSpecScale/);
      expect(() =>
        parseRenderingProfile({
          ...NEEKO_BASELINE_PROFILE,
          materialRules: {
            ...NEEKO_BASELINE_PROFILE.materialRules,
            celExtension: {
              ...NEEKO_BASELINE_PROFILE.materialRules.celExtension,
              hairSpecScale: -0.1,
            },
          },
        }),
      ).toThrow(/hairSpecScale/);
    });

    it('rejects malformed or out-of-range profiles', () => {
      expect(() => parseRenderingProfile('{invalid-json')).toThrow(/Invalid RenderingProfile JSON/);
      expect(() => parseRenderingProfile({ ...NEEKO_BASELINE_PROFILE, version: '2.0' })).toThrow(
        /unsupported version/,
      );
      expect(() =>
        parseRenderingProfile({
          ...NEEKO_BASELINE_PROFILE,
          materialRules: {
            ...NEEKO_BASELINE_PROFILE.materialRules,
            shaderModel: 'lambert',
          },
        }),
      ).toThrow(/shaderModel/);
    });
  });

  describe('material classifier & MToon PBR guardrail', () => {
    it('classifies MToon, PBR, and Unlit materials and never writes roughness/metalness to MToon', () => {
      const root = new THREE.Group();
      const geom = new THREE.BoxGeometry(1, 1, 1);

      const mtoonFace = new MToonMaterial({ name: 'Face_00_SKIN' });
      const mtoonHair = new MToonMaterial({ name: 'Hair_Main' });
      const pbrMat = new THREE.MeshStandardMaterial({
        name: 'Desk_Metal',
        roughness: 0.5,
        metalness: 0.4,
      });
      const unlitMat = new THREE.MeshBasicMaterial({
        name: 'Hud_Screen',
        transparent: true,
      });

      root.add(new THREE.Mesh(geom, mtoonFace));
      root.add(new THREE.Mesh(geom, mtoonHair));
      root.add(new THREE.Mesh(geom, pbrMat));
      root.add(new THREE.Mesh(geom, unlitMat));

      expect(isMToonMaterial(mtoonFace)).toBe(true);
      expect(isMToonMaterial(pbrMat)).toBe(false);
      expect(isMToonMaterial(unlitMat)).toBe(false);

      const inspection = inspectModelMaterials(root);
      expect(inspection.total).toBe(4);
      expect(inspection.mtoon).toBe(2);
      expect(inspection.pbr).toBe(1);
      expect(inspection.unlit).toBe(1);
      expect(inspection.other).toBe(0);

      const profileWithPbrOverrides: RenderingProfile = {
        ...NEEKO_BASELINE_PROFILE,
        materialRules: {
          ...NEEKO_BASELINE_PROFILE.materialRules,
          celExtension: {
            ...NEEKO_BASELINE_PROFILE.materialRules.celExtension,
            hairSpecScale: 0.5,
          },
          pbrOverrides: {
            envMapIntensity: 0.6,
            roughnessScale: 0.8,
            metalnessScale: 0.5,
          },
        },
      };

      const result = applyRenderingProfileToRoot(root, profileWithPbrOverrides);
      expect(result.mtoonSnapshots).toHaveLength(2);
      expect(result.desktopCelHandles).toHaveLength(2);
      expect(result.faceSdfHandles).toHaveLength(1);

      // Hair-profile specular follows celExtension.hairSpecScale (0.44 × 0.5 = 0.22); Skin stays at 0.
      const hairHandle = result.desktopCelHandles.find((h) => h.material === mtoonHair);
      const faceHandle = result.desktopCelHandles.find((h) => h.material === mtoonFace);
      expect(hairHandle?.uniforms.uCelSpecIntensity.value).toBeCloseTo(0.22, 6);
      expect(faceHandle?.uniforms.uCelSpecIntensity.value).toBe(0);

      // MToon materials MUST NOT receive PBR roughness / metalness properties
      expect('roughness' in mtoonFace).toBe(false);
      expect('metalness' in mtoonFace).toBe(false);
      expect('roughness' in mtoonHair).toBe(false);
      expect('metalness' in mtoonHair).toBe(false);

      // Standard PBR material receives the PBR overrides
      expect(pbrMat.envMapIntensity).toBeCloseTo(0.6, 5);
      expect(pbrMat.roughness).toBeCloseTo(0.4, 5);
      expect(pbrMat.metalness).toBeCloseTo(0.2, 5);

      const snaps = snapshotMToonMaterials(root);
      applyLookTuningToMToonSnapshots(snaps, { rimLightIntensity: 1.5, shadeSoftnessOffset: 0.1 }, [1, 0.8, 1]);
      expect(mtoonHair.shadingToonyFactor).toBeLessThan(snaps[1]!.baseShadingToony);

      result.faceSdfHandles.forEach((h) => h.dispose());
      result.desktopCelHandles.forEach((h) => h.dispose());
      geom.dispose();
      mtoonFace.dispose();
      mtoonHair.dispose();
      pbrMat.dispose();
      unlitMat.dispose();
    });
  });

  describe('computeTurntableLightPosition', () => {
    it('places 0° in front (+Z), 90° to the right (+X), and 180° behind (-Z)', () => {
      const [fx, fy, fz] = computeTurntableLightPosition(0, 45, 4, 1.0);
      expect(fx).toBeCloseTo(0, 5);
      expect(fz).toBeGreaterThan(2.5);
      expect(fy).toBeGreaterThan(3.5);

      const [sx, , sz] = computeTurntableLightPosition(90, 30, 4, 1.0);
      expect(sx).toBeGreaterThan(3.0);
      expect(sz).toBeCloseTo(0, 5);

      const [bx, , bz] = computeTurntableLightPosition(180, 30, 4, 1.0);
      expect(bx).toBeCloseTo(0, 5);
      expect(bz).toBeLessThan(-3.0);
    });

    it('clamps elevation between 5° and 82°', () => {
      const [, yLow] = computeTurntableLightPosition(0, -30, 3.4, 1.1);
      const [, yMin] = computeTurntableLightPosition(0, 5, 3.4, 1.1);
      expect(yLow).toBeCloseTo(yMin, 5);

      const [, yHigh] = computeTurntableLightPosition(0, 120, 3.4, 1.1);
      const [, yMax] = computeTurntableLightPosition(0, 82, 3.4, 1.1);
      expect(yHigh).toBeCloseTo(yMax, 5);
    });
  });

  describe('resolveDesktopCelProfile', () => {
    it('maps material names to the expected cel profiles', () => {
      expect(resolveDesktopCelProfile('N00_000_Hair_00_HAIR')).toBe(DesktopCelProfile.Hair);
      expect(resolveDesktopCelProfile('Hair_Crystal_Ornament')).toBe(DesktopCelProfile.Crystal);
      expect(resolveDesktopCelProfile('Accessory_Metal_Buckle')).toBe(DesktopCelProfile.Metal);
      expect(resolveDesktopCelProfile('Jacket_Outer')).toBe(DesktopCelProfile.Cloth);
      expect(resolveDesktopCelProfile('CatEars_Headband')).toBe(DesktopCelProfile.Cloth);
      expect(resolveDesktopCelProfile('Face_00_SKIN')).toBe(DesktopCelProfile.Skin);
    });
  });

  describe('Anime Material & Lighting v1 integration', () => {
    it('round-trips NEEKO_ANIME_V1_CAL_ACES_PROFILE and NEEKO_ANIME_V1_CAL_AGX_PROFILE cleanly', () => {
      expect(parseRenderingProfile(serializeRenderingProfile(NEEKO_ANIME_V1_CAL_ACES_PROFILE))).toEqual(
        NEEKO_ANIME_V1_CAL_ACES_PROFILE,
      );
      expect(parseRenderingProfile(serializeRenderingProfile(NEEKO_ANIME_V1_CAL_AGX_PROFILE))).toEqual(
        NEEKO_ANIME_V1_CAL_AGX_PROFILE,
      );
      expect(NEEKO_ANIME_V1_CAL_ACES_PROFILE.renderer.toneMapping).toBe('ACES');
      expect(NEEKO_ANIME_V1_CAL_AGX_PROFILE.renderer.toneMapping).toBe('AgX');
      expect(NEEKO_ANIME_V1_CAL_ACES_PROFILE.lighting.fillLight?.enabled).toBe(true);
      expect(NEEKO_ANIME_V1_CAL_ACES_PROFILE.materialRules.celExtension.hairSpecScale).toBe(0);
      expect(NEEKO_ANIME_V1_CAL_ACES_PROFILE.materialRules.celExtension.animeMaterial?.hairMode).toBe(
        'flow_dual_color',
      );
      // Baseline remains strictly opt-out / unchanged
      expect(NEEKO_BASELINE_PROFILE.lighting.fillLight).toBeUndefined();
      expect(NEEKO_BASELINE_PROFILE.materialRules.celExtension.animeMaterial).toBeUndefined();
    });

    it('rejects invalid animeMaterial hairMode or shadingProfileMode', () => {
      expect(() =>
        parseRenderingProfile({
          ...NEEKO_ANIME_V1_CAL_ACES_PROFILE,
          materialRules: {
            ...NEEKO_ANIME_V1_CAL_ACES_PROFILE.materialRules,
            celExtension: {
              ...NEEKO_ANIME_V1_CAL_ACES_PROFILE.materialRules.celExtension,
              animeMaterial: {
                ...NEEKO_ANIME_V1_CAL_ACES_PROFILE.materialRules.celExtension.animeMaterial!,
                hairMode: 'invalid_mode' as never,
              },
            },
          },
        }),
      ).toThrow(/hairMode/);

      expect(() =>
        parseRenderingProfile({
          ...NEEKO_ANIME_V1_CAL_ACES_PROFILE,
          materialRules: {
            ...NEEKO_ANIME_V1_CAL_ACES_PROFILE.materialRules,
            celExtension: {
              ...NEEKO_ANIME_V1_CAL_ACES_PROFILE.materialRules.celExtension,
              animeMaterial: {
                ...NEEKO_ANIME_V1_CAL_ACES_PROFILE.materialRules.celExtension.animeMaterial!,
                shadingProfileMode: 'hard_step' as never,
              },
            },
          },
        }),
      ).toThrow(/shadingProfileMode/);
    });

    it('clones ribbon materials with zero extra slots and resolves anime roles cleanly', () => {
      const root = new THREE.Group();
      const geom = new THREE.BoxGeometry(1, 1, 1);
      const sharedCloth = new MToonMaterial({ name: 'Cloth_Dark' });
      const metalMat = new MToonMaterial({ name: 'Hair_Metal_Clip' });
      const crystalMat = new MToonMaterial({ name: 'Chest_Crystal' });
      const hairMat = new MToonMaterial({ name: 'Hair_Front' });

      const skirtMesh = new THREE.Mesh(geom, sharedCloth);
      skirtMesh.name = 'Skirt_Main';
      const ribbonMesh = new THREE.Mesh(geom, [sharedCloth, sharedCloth]);
      ribbonMesh.name = 'Spring_04_ribbons';

      root.add(skirtMesh, ribbonMesh);

      const summary = cloneRibbonMaterials(root);
      expect(summary.meshNames).toEqual(['Spring_04_ribbons']);
      expect(summary.slotCount).toBe(2);
      expect(Array.isArray(ribbonMesh.material)).toBe(true);
      const clonedSlots = ribbonMesh.material as THREE.Material[];
      expect(clonedSlots).toHaveLength(2);
      expect(clonedSlots[0]).not.toBe(sharedCloth);
      expect(resolveAnimeMaterialRole(clonedSlots[0], ribbonMesh)).toBe('ribbon');
      expect(resolveAnimeMaterialRole(sharedCloth, skirtMesh)).toBe('cloth');
      expect(resolveAnimeMaterialRole(metalMat)).toBe('metal');
      expect(resolveAnimeMaterialRole(crystalMat)).toBe('crystal');
      expect(resolveAnimeMaterialRole(hairMat)).toBe('hair');

      // Idempotent on second call
      expect(cloneRibbonMaterials(root).slotCount).toBe(0);

      geom.dispose();
      sharedCloth.dispose();
      clonedSlots.forEach((m) => m.dispose());
      metalMat.dispose();
      crystalMat.dispose();
      hairMat.dispose();
    });

    it('injects anime material GLSL onto DesktopCel anchors and is idempotent', () => {
      const vert = 'void main() {\n  gl_Position = vec4(0.0);\n}';
      const frag = [
        'struct MToonMaterial { vec3 diffuseColor; float shadingShift; };',
        'void RE_Direct_MToon() {',
        '  float shading = getShading( dotNL, shadow, material.shadingShift );',
        '  reflectedLight.directDiffuse += computeDesktopCelSpecular( geometryNormal, geometryViewDir, directLight.direction, directLight.color, shading, material.diffuseColor );',
        '}',
      ].join('\n');

      const first = injectAnimeMaterialGlsl(vert, frag);
      expect(first.injected).toBe(true);
      expect(first.alreadyInjected).toBe(false);
      expect(first.fragmentShader).toContain('animeMatApplyShading(');
      expect(first.fragmentShader).toContain('animeMatSpecular(');

      const second = injectAnimeMaterialGlsl(first.vertexShader, first.fragmentShader);
      expect(second.injected).toBe(true);
      expect(second.alreadyInjected).toBe(true);
    });

    it('attaches animeMaterialController only when enabled and restores cleanly on dispose', () => {
      const root = new THREE.Group();
      const geom = new THREE.BoxGeometry(1, 1, 1);
      const hairMat = new MToonMaterial({ name: 'Hair_Main' });
      const outlineMat = new MToonMaterial({ name: 'Hair_Main (outline)' });
      (outlineMat as unknown as { isOutline: boolean }).isOutline = true;
      const origShift = hairMat.shadingShiftFactor;
      const origShade = hairMat.shadeColorFactor.clone();

      root.add(new THREE.Mesh(geom, hairMat));
      root.add(new THREE.Mesh(geom, outlineMat));

      const baselineRes = applyRenderingProfileToRoot(root, NEEKO_BASELINE_PROFILE);
      expect(baselineRes.animeMaterialController).toBeNull();
      baselineRes.faceSdfHandles.forEach((h) => h.dispose());
      baselineRes.desktopCelHandles.forEach((h) => h.dispose());

      const flowTex = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
      const strandTex = new THREE.DataTexture(new Uint8Array([200, 200, 200, 255]), 1, 1);
      const animeRes = applyRenderingProfileToRoot(root, NEEKO_ANIME_V1_CAL_ACES_PROFILE, {
        hairFlowMapTexture: flowTex,
        hairStrandMaskTexture: strandTex,
      });

      expect(animeRes.animeMaterialController).not.toBeNull();
      const ctrl = animeRes.animeMaterialController!;
      expect(ctrl.attachedMaterials.has(hairMat)).toBe(true);
      expect(ctrl.attachedMaterials.has(outlineMat)).toBe(false);
      expect(ctrl.skippedOutlineCount).toBe(1);
      expect(ctrl.uniforms.uAnimeHairMode.value).toBe(4);
      expect(ctrl.uniforms.uAnimeShadeMode.value).toBe(1);
      expect(ctrl.uniforms.uAnimeHasHairFlowMap.value).toBe(1);
      expect(ctrl.uniforms.uAnimeHasHairStrandMask.value).toBe(1);
      expect(ctrl.uniforms.uAnimeAccMetal.value).toBe(1);
      expect(ctrl.uniforms.uAnimeAccCrystal.value).toBe(1);
      expect(ctrl.uniforms.uAnimeAccRibbon.value).toBe(1);
      // Legacy DesktopCel hair specular is disabled when hairSpecScale === 0
      const hairCelHandle = animeRes.desktopCelHandles.find((h) => h.material === hairMat);
      expect(hairCelHandle?.uniforms.uCelSpecIntensity.value).toBe(0);
      // Hair shift adjusted by flow_dual_color
      expect(hairMat.shadingShiftFactor).toBeCloseTo(origShift + 0.06, 5);

      // Dispose restores hair shade & shift cleanly
      ctrl.dispose();
      expect(hairMat.shadingShiftFactor).toBeCloseTo(origShift, 6);
      expect(hairMat.shadeColorFactor.r).toBeCloseTo(origShade.r, 6);
      expect(hairMat.shadeColorFactor.g).toBeCloseTo(origShade.g, 6);
      expect(hairMat.shadeColorFactor.b).toBeCloseTo(origShade.b, 6);

      animeRes.faceSdfHandles.forEach((h) => h.dispose());
      animeRes.desktopCelHandles.forEach((h) => h.dispose());
      flowTex.dispose();
      strandTex.dispose();
      geom.dispose();
      hairMat.dispose();
      outlineMat.dispose();
    });
  });
});
