import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeFovCompensatedDistance } from '@neeko/rendering-core';
import { describe, expect, it } from 'vitest';
import {
  CAMERA_PRESETS,
  computeCameraPresetPose,
  DEFAULT_VRM_MEASUREMENT,
  type CameraPresetId,
} from '../camera-presets.js';

const APP_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

const FORBIDDEN_PACKAGES = [
  '@neeko/client',
  '@neeko/protocol',
  '@neeko/memory',
  '@neeko/telemetry',
  'openai',
  '@anthropic-ai/',
  '@google/genai',
  '@google/generative-ai',
  '@ai-sdk/',
] as const;

describe('rendering-lab camera presets', () => {
  it('defines all 9 required fixed look-dev camera presets', () => {
    const expectedIds: CameraPresetId[] = [
      'front_full',
      'face_closeup',
      'left_45',
      'right_45',
      'left_side',
      'right_side',
      'back',
      'hair_closeup',
      'eye_closeup',
    ];
    expect(CAMERA_PRESETS.map((preset) => preset.id)).toEqual(expectedIds);
  });

  it('scales camera target and distance dynamically from normalized VrmMeasurement', () => {
    const petite = computeCameraPresetPose('front_full', { headY: 1.2, heightMeters: 1.32 });
    const tall = computeCameraPresetPose('front_full', { headY: 1.72, heightMeters: 1.88 });

    expect(tall.distance).toBeGreaterThan(petite.distance);
    expect(tall.target[1]).toBeGreaterThan(petite.target[1]);
    expect(petite.position[2]).toBeGreaterThan(0);

    const backPose = computeCameraPresetPose('back', DEFAULT_VRM_MEASUREMENT);
    expect(backPose.position[2]).toBeLessThan(0);

    const leftSide = computeCameraPresetPose('left_side', DEFAULT_VRM_MEASUREMENT);
    const rightSide = computeCameraPresetPose('right_side', DEFAULT_VRM_MEASUREMENT);
    expect(leftSide.position[0]).toBeLessThan(0);
    expect(rightSide.position[0]).toBeGreaterThan(0);

    const facePose = computeCameraPresetPose('face_closeup', DEFAULT_VRM_MEASUREMENT);
    const eyePose = computeCameraPresetPose('eye_closeup', DEFAULT_VRM_MEASUREMENT);
    expect(eyePose.distance).toBeLessThan(facePose.distance);
    expect(facePose.target[1]).toBeCloseTo(DEFAULT_VRM_MEASUREMENT.headY + 0.02, 4);

    // Close-up anchors must land on the actual head features: eyes at the head
    // bone height, hair at the head/hair center below the crown (not above it).
    const hairPose = computeCameraPresetPose('hair_closeup', DEFAULT_VRM_MEASUREMENT);
    expect(eyePose.target[1]).toBeCloseTo(DEFAULT_VRM_MEASUREMENT.headY + 0.002, 4);
    expect(hairPose.target[1]).toBeGreaterThan(DEFAULT_VRM_MEASUREMENT.headY);
    expect(hairPose.target[1]).toBeLessThan(DEFAULT_VRM_MEASUREMENT.heightMeters);
    expect(hairPose.target[1]).toBeLessThan(facePose.target[1] + 0.06);
  });

  it('applies exact FOV distance compensation when fovOverride is supplied', () => {
    const basePose = computeCameraPresetPose('front_full', DEFAULT_VRM_MEASUREMENT, null);
    const telePose = computeCameraPresetPose('front_full', DEFAULT_VRM_MEASUREMENT, 28);
    const widePose = computeCameraPresetPose('front_full', DEFAULT_VRM_MEASUREMENT, 45);

    expect(telePose.fov).toBe(28);
    expect(widePose.fov).toBe(45);
    expect(telePose.distance).toBeGreaterThan(basePose.distance);
    expect(widePose.distance).toBeLessThan(basePose.distance);

    const expectedTele = computeFovCompensatedDistance(basePose.distance, basePose.fov, 28);
    const expectedWide = computeFovCompensatedDistance(basePose.distance, basePose.fov, 45);
    expect(telePose.distance).toBeCloseTo(expectedTele, 6);
    expect(widePose.distance).toBeCloseTo(expectedWide, 6);
  });

  it('clamps close-up anchors to model height and tolerates invalid measurements', () => {
    const highHead = { headY: 2.4, heightMeters: 1.6 };
    const hairHigh = computeCameraPresetPose('hair_closeup', highHead);
    const eyeHigh = computeCameraPresetPose('eye_closeup', highHead);
    expect(hairHigh.target[1]).toBeLessThanOrEqual(highHead.heightMeters + 1e-9);
    expect(eyeHigh.target[1]).toBeLessThanOrEqual(highHead.heightMeters + 1e-9);

    const invalid = { headY: Number.NaN, heightMeters: Number.POSITIVE_INFINITY };
    for (const id of ['hair_closeup', 'eye_closeup'] as const) {
      const pose = computeCameraPresetPose(id, invalid);
      expect(Number.isFinite(pose.target[1])).toBe(true);
      expect(pose.target[1]).toBeGreaterThan(0);
      expect(pose.target[1]).toBeLessThanOrEqual(1.56 + 1e-9);
    }

    const lowHead = computeCameraPresetPose('eye_closeup', { headY: -5, heightMeters: 1.5 });
    expect(lowHead.target[1]).toBeGreaterThanOrEqual(0.3);
  });
});

describe('rendering-lab zero business dependency boundary', () => {
  it('declares zero forbidden business or AI SDK dependencies in package.json', () => {
    const pkgRaw = fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ];

    for (const dep of allDeps) {
      for (const forbidden of FORBIDDEN_PACKAGES) {
        const matches = forbidden.endsWith('/')
          ? dep.startsWith(forbidden)
          : dep === forbidden || dep.startsWith(`${forbidden}/`);
        expect(matches, `Forbidden dependency detected: ${dep}`).toBe(false);
      }
    }
  });

  it('contains zero forbidden imports or process.env accesses in browser source', () => {
    const srcDir = path.join(APP_ROOT, 'src');
    const sourceFiles: string[] = [];
    const collectSourceFiles = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          collectSourceFiles(fullPath);
        } else if (/\.(ts|tsx)$/.test(entry.name)) {
          sourceFiles.push(fullPath);
        }
      }
    };
    collectSourceFiles(srcDir);

    expect(sourceFiles.length).toBeGreaterThan(0);

    for (const filePath of sourceFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content.includes('process.env'), `process.env found in ${filePath}`).toBe(false);
      for (const forbidden of FORBIDDEN_PACKAGES) {
        expect(
          content.includes(`'${forbidden}`) || content.includes(`"${forbidden}`),
          `Forbidden import ${forbidden} found in ${filePath}`,
        ).toBe(false);
      }
    }
  });
});
