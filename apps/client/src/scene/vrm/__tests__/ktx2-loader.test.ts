import type * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  attachKtx2Loader,
  BASIS_TRANSCODER_PATH,
  disposeKtx2Loader,
  getSharedKtx2Loader,
} from '../ktx2-loader.js';

function createMockRenderer(supportedExtensions: readonly string[] = [
  'WEBGL_compressed_texture_astc',
  'WEBGL_compressed_texture_etc',
  'EXT_texture_compression_bptc',
  'WEBGL_compressed_texture_s3tc',
]): THREE.WebGLRenderer {
  const extSet = new Set(supportedExtensions);
  return {
    isWebGLRenderer: true,
    extensions: {
      has: (name: string) => extSet.has(name),
      get: () => ({ getSupportedProfiles: () => [] }),
    },
  } as unknown as THREE.WebGLRenderer;
}

describe('ktx2-loader', () => {
  afterEach(() => {
    disposeKtx2Loader();
  });

  it('returns null without attaching when no renderer is available and singleton is uninitialized', () => {
    const gltfLoader = new GLTFLoader();
    const attached = attachKtx2Loader(gltfLoader);
    expect(attached).toBeNull();
    expect(gltfLoader.ktx2Loader).toBeNull();
    expect(getSharedKtx2Loader()).toBeNull();
  });

  it('attaches a singleton KTX2Loader configured for /basis/ and detects support once per renderer', () => {
    const renderer = createMockRenderer();
    const loaderA = new GLTFLoader();
    const loaderB = new GLTFLoader();

    const ktxA = attachKtx2Loader(loaderA, renderer);
    expect(ktxA).not.toBeNull();
    expect(ktxA!.transcoderPath).toBe(BASIS_TRANSCODER_PATH);
    expect(ktxA!.workerConfig).toMatchObject({
      astcSupported: true,
      etc2Supported: true,
      bptcSupported: true,
      dxtSupported: true,
    });
    expect(loaderA.ktx2Loader).toBe(ktxA);

    const detectSpy = vi.spyOn(ktxA!, 'detectSupport');
    const ktxB = attachKtx2Loader(loaderB, renderer);
    expect(ktxB).toBe(ktxA);
    expect(detectSpy).not.toHaveBeenCalled();

    // Subsequent loads without an explicit renderer reuse the initialized singleton
    const loaderC = new GLTFLoader();
    const ktxC = attachKtx2Loader(loaderC);
    expect(ktxC).toBe(ktxA);
    expect(loaderC.ktx2Loader).toBe(ktxA);
  });

  it('re-detects support when a new WebGLRenderer instance is provided and cleans up on dispose', () => {
    const renderer1 = createMockRenderer(['WEBGL_compressed_texture_s3tc']);
    const renderer2 = createMockRenderer(['WEBGL_compressed_texture_astc']);
    const loader1 = new GLTFLoader();
    const loader2 = new GLTFLoader();

    const ktx = attachKtx2Loader(loader1, renderer1)!;
    expect(ktx.workerConfig?.dxtSupported).toBe(true);
    expect(ktx.workerConfig?.astcSupported).toBe(false);

    const disposeSpy = vi.spyOn(ktx, 'dispose');
    const ktx2 = attachKtx2Loader(loader2, renderer2);
    expect(ktx2).toBe(ktx);
    expect(ktx.workerConfig?.astcSupported).toBe(true);
    expect(ktx.workerConfig?.dxtSupported).toBe(false);

    disposeKtx2Loader();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(getSharedKtx2Loader()).toBeNull();

    // After disposal, recreating works cleanly without stale renderer state
    const loader3 = new GLTFLoader();
    expect(attachKtx2Loader(loader3)).toBeNull();
    const ktxFresh = attachKtx2Loader(loader3, renderer1);
    expect(ktxFresh).not.toBeNull();
    expect(ktxFresh).not.toBe(ktx);
  });
});
