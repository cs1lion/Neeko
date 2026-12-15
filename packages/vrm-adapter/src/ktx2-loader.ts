import type * as THREE from 'three';
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';

export const BASIS_TRANSCODER_PATH = '/basis/';
const DEFAULT_KTX2_WORKER_LIMIT = 2;

let sharedKtx2Loader: KTX2Loader | null = null;
let detectedRenderer: THREE.WebGLRenderer | null = null;
let configuredBasisPath: string | null = null;

function getOrCreateSharedKtx2Loader(basisPath: string): KTX2Loader {
  if (!sharedKtx2Loader) {
    sharedKtx2Loader = new KTX2Loader()
      .setTranscoderPath(basisPath)
      .setWorkerLimit(DEFAULT_KTX2_WORKER_LIMIT);
    configuredBasisPath = basisPath;
  } else if (configuredBasisPath !== basisPath) {
    sharedKtx2Loader.setTranscoderPath(basisPath);
    configuredBasisPath = basisPath;
  }
  return sharedKtx2Loader;
}

/**
 * Attaches a shared BasisU `KTX2Loader` singleton to a `GLTFLoader` so models
 * using `KHR_texture_basisu` transcode GPU-compressed textures on a worker pool.
 *
 * When `renderer` is omitted, reuses an already-initialized singleton if one
 * exists; otherwise returns `null` safely so headless PNG VRM loads stay no-op.
 */
export function attachKtx2Loader(
  loader: GLTFLoader,
  renderer?: THREE.WebGLRenderer,
  basisPath: string = BASIS_TRANSCODER_PATH,
): KTX2Loader | null {
  if (!renderer) {
    if (sharedKtx2Loader && sharedKtx2Loader.workerConfig !== null) {
      if (configuredBasisPath !== basisPath) {
        sharedKtx2Loader.setTranscoderPath(basisPath);
        configuredBasisPath = basisPath;
      }
      loader.setKTX2Loader(sharedKtx2Loader);
      return sharedKtx2Loader;
    }
    return null;
  }

  const ktx2 = getOrCreateSharedKtx2Loader(basisPath);
  if (detectedRenderer !== renderer || ktx2.workerConfig === null) {
    ktx2.detectSupport(renderer);
    detectedRenderer = renderer;
  }
  loader.setKTX2Loader(ktx2);
  return ktx2;
}

/**
 * Returns the currently active `KTX2Loader` singleton, if initialized.
 */
export function getSharedKtx2Loader(): KTX2Loader | null {
  return sharedKtx2Loader;
}

/**
 * Disposes the shared `KTX2Loader` worker pool and clears cached renderer state.
 */
export function disposeKtx2Loader(): void {
  if (sharedKtx2Loader) {
    sharedKtx2Loader.dispose();
    sharedKtx2Loader = null;
  }
  detectedRenderer = null;
  configuredBasisPath = null;
}
