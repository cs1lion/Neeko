import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createNeutralLive2DExpressionWeights,
  type CompiledPartMesh,
  type FrameSnapshot,
  type RigManifest,
} from '../engine/types.js';
import { NeekoWebGL2Renderer } from '../renderer/webgl2-renderer.js';

function createFakeGl() {
  let contextLost = false;
  let createProgramCalls = 0;
  let createTextureCalls = 0;

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    TEXTURE_2D: 0x0de1,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    CLAMP_TO_EDGE: 0x812f,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    LINEAR: 0x2601,
    RGBA: 0x1908,
    RGBA8: 0x8058,
    UNSIGNED_BYTE: 0x1401,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    DYNAMIC_DRAW: 0x88e8,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    DEPTH_TEST: 0x0b71,
    CULL_FACE: 0x0b44,
    BLEND: 0x0be2,
    COLOR_BUFFER_BIT: 0x4000,
    TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    DST_COLOR: 0x0306,
    ZERO: 0,
    SRC_ALPHA: 0x0302,
    TRIANGLES: 0x0004,
    LINES: 0x0001,
    UNSIGNED_SHORT: 0x1403,
    isContextLost: () => contextLost,
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: () => {},
    createProgram: () => {
      createProgramCalls += 1;
      return { id: createProgramCalls };
    },
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteProgram: () => {},
    getUniformLocation: () => ({}),
    createTexture: () => {
      createTextureCalls += 1;
      return { id: createTextureCalls };
    },
    bindTexture: () => {},
    pixelStorei: () => {},
    texParameteri: () => {},
    texImage2D: () => {},
    generateMipmap: () => {},
    deleteTexture: () => {},
    createVertexArray: () => ({}),
    bindVertexArray: () => {},
    deleteVertexArray: () => {},
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    bufferSubData: () => {},
    deleteBuffer: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    createFramebuffer: () => ({}),
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    deleteFramebuffer: () => {},
    viewport: () => {},
    disable: () => {},
    enable: () => {},
    clearColor: () => {},
    clear: vi.fn(),
    useProgram: () => {},
    uniform2f: () => {},
    uniform1f: () => {},
    uniform1i: () => {},
    uniform4f: () => {},
    activeTexture: () => {},
    blendFunc: () => {},
    blendFuncSeparate: () => {},
    drawElements: vi.fn(),
    finish: () => {},
  };

  return {
    gl: gl as unknown as WebGL2RenderingContext,
    setContextLost(lost: boolean) {
      contextLost = lost;
    },
    getCreateProgramCalls: () => createProgramCalls,
    getCreateTextureCalls: () => createTextureCalls,
  };
}

describe('Omitted Live2D Lifecycle Regressions (N-12)', () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      globalThis.window = originalWindow;
    }
  });

  it('avoids per-frame getBoundingClientRect reflows in render() and supports WebGL2 context loss/recovery', () => {
    (globalThis as { window: unknown }).window = { devicePixelRatio: 1 };
    const fakeGl = createFakeGl();
    const getBoundingClientRect = vi.fn(() => ({ width: 640, height: 480 }));

    const canvas = {
      width: 0,
      height: 0,
      getContext: () => fakeGl.gl,
      getBoundingClientRect,
      toDataURL: () => 'data:image/png;base64,',
    } as unknown as HTMLCanvasElement;

    const manifest: RigManifest = {
      schema_version: '1.0',
      character: 'Neeko',
      canvas: { width: 1024, height: 1024, mid_x: 512 },
      face_crop: {
        x0: 0,
        y0: 0,
        x1: 1024,
        y1: 1024,
        crop_w: 1024,
        crop_h: 1024,
        base_w: 1024,
        base_h: 1024,
      },
      groups_bottom_to_top: ['body'],
      part_count: 1,
      parts: [
        {
          id: 'Body',
          file: 'body.png',
          group: 'body',
          source_plate: 'base',
          bbox: [0, 0, 100, 100],
          width: 100,
          height: 100,
          opaque_pixels: 5000,
          pivot: [50, 50],
          visible: true,
          clipping: false,
          clip_base: null,
          blend_mode: 'normal',
          opacity: 1,
          parent_bone: 'root',
          physics_group: null,
          role: 'body',
          z_index: 0,
        },
      ],
    };

    const mesh: CompiledPartMesh = {
      id: 'Body',
      vertexCount: 3,
      triangleCount: 1,
      basePos: new Float32Array([0, 0, 100, 0, 0, 100]),
      uv: new Float32Array([0, 0, 1, 0, 0, 1]),
      chainT: new Float32Array([0, 0.5, 1]),
      lateral: new Float32Array([0, 0, 0]),
      indices: new Uint16Array([0, 1, 2]),
    };

    const renderer = new NeekoWebGL2Renderer(
      canvas,
      manifest,
      new Map([['Body', mesh]]),
      new Map([['Body', {} as HTMLImageElement]]),
    );

    // Constructor calls resize() exactly once.
    expect(getBoundingClientRect).toHaveBeenCalledTimes(1);

    const snapshot: FrameSnapshot = {
      timeSec: 0.1,
      turnId: 0,
      params: {} as FrameSnapshot['params'],
      expressionWeights: { neutral: 1, happy: 0, surprised: 0, shy: 0 },
      expressionChannels: createNeutralLive2DExpressionWeights(),
      eyeVfx: 'none',
      earMode: 'neutral',
      vowels: { a: 0, e: 0, i: 0, u: 0, o: 0 },
      holoUniforms: {
        enabled: false,
        strength: 0,
        viewAngleX: 0,
        viewAngleY: 0,
        skirtPhase: 0,
        timeSec: 0.1,
      },
      shadingUniforms: {
        enabled: false,
        strength: 0,
        yaw: 0,
        pitch: 0,
      },
      parts: [
        {
          id: 'Body',
          role: 'body',
          visible: true,
          opacity: 1,
          blendMode: 'normal',
          clipping: false,
          clipBase: null,
          deformedPos: new Float32Array([0, 0, 100, 0, 0, 100]),
        },
      ],
    };
    const camera = { panX: 0, panY: 0, zoom: 1 };

    // Render 10 consecutive frames: zero extra getBoundingClientRect calls!
    for (let i = 0; i < 10; i += 1) {
      renderer.render(snapshot, camera);
    }
    expect(getBoundingClientRect).toHaveBeenCalledTimes(1);
    expect(fakeGl.gl.drawElements).toHaveBeenCalledTimes(10);

    // When WebGL2 context is lost, render() is a safe no-op and restoreContext() returns false.
    fakeGl.setContextLost(true);
    renderer.render(snapshot, camera);
    expect(fakeGl.gl.drawElements).toHaveBeenCalledTimes(10);
    expect(renderer.restoreContext()).toBe(false);

    // Once context is restored, restoreContext() rebuilds shaders/textures and rendering resumes.
    const programsBefore = fakeGl.getCreateProgramCalls();
    const texturesBefore = fakeGl.getCreateTextureCalls();
    fakeGl.setContextLost(false);
    expect(renderer.restoreContext()).toBe(true);
    expect(fakeGl.getCreateProgramCalls()).toBe(programsBefore + 3);
    expect(fakeGl.getCreateTextureCalls()).toBeGreaterThan(texturesBefore);

    renderer.render(snapshot, camera);
    expect(fakeGl.gl.drawElements).toHaveBeenCalledTimes(11);
    renderer.dispose();
  });
});
