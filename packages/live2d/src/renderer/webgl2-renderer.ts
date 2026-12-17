import type {
  CompiledPartMesh,
  FrameSnapshot,
  PartFrameState,
  RigManifest,
} from "../engine/types.js";
import type { CameraState } from "../live/pointer-tracker.js";
import {
  MAIN_FRAGMENT_SHADER,
  MAIN_VERTEX_SHADER,
  MASK_FRAGMENT_SHADER,
  WIREFRAME_FRAGMENT_SHADER,
} from "./shaders.js";

interface GpuPartResource {
  id: string;
  texture: WebGLTexture;
  vao: WebGLVertexArrayObject;
  posBuffer: WebGLBuffer;
  uvBuffer: WebGLBuffer;
  indexBuffer: WebGLBuffer;
  wireIndexBuffer: WebGLBuffer;
  indexCount: number;
  wireIndexCount: number;
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error("Failed to create WebGL2 shader");
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) ?? "unknown error";
    gl.deleteShader(sh);
    throw new Error(`WebGL2 shader compile error: ${log}`);
  }
  return sh;
}

function createProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error("Failed to create WebGL2 program");
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? "unknown link error";
    gl.deleteProgram(prog);
    throw new Error(`WebGL2 program link error: ${log}`);
  }
  return prog;
}

function buildWireframeIndices(triIndices: Uint16Array): Uint16Array {
  const edges = new Set<number>();
  const lines: number[] = [];
  for (let i = 0; i < triIndices.length; i += 3) {
    const tri: [number, number, number] = [
      triIndices[i] ?? 0,
      triIndices[i + 1] ?? 0,
      triIndices[i + 2] ?? 0,
    ];
    for (let e = 0; e < 3; e++) {
      const a = tri[e]!;
      const b = tri[(e + 1) % 3]!;
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const key = (lo << 16) | hi;
      if (!edges.has(key)) {
        edges.add(key);
        lines.push(lo, hi);
      }
    }
  }
  return new Uint16Array(lines);
}

/**
 * Pure WebGL2 Renderer with:
 *  - Dynamic deformed Delaunay ArtMesh streaming (60/120 FPS)
 *  - Soft-Alpha FBO Clipping Mask (zero jagged 1-bit stencil aliasing!)
 *  - Exact Premultiplied Alpha Normal + Multiply blend modes
 *  - Sculptural 2.5D Volumetric Turn Shading + Holographic Inner Skirt shader
 *  - Optional live Adaptive Delaunay Wireframe overlay + transparent PNG capture
 */
export class NeekoWebGL2Renderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly manifest: RigManifest;
  private readonly meshes: Map<string, CompiledPartMesh>;
  private readonly texturesByPartId: Map<string, HTMLImageElement | ImageBitmap>;
  private readonly partsGpu = new Map<string, GpuPartResource>();
  private readonly stateById = new Map<string, PartFrameState>();

  private mainProg!: WebGLProgram;
  private maskProg!: WebGLProgram;
  private wireProg!: WebGLProgram;

  private mainLoc!: Record<
    | "uCanvasSize"
    | "uViewportSize"
    | "uCameraPan"
    | "uCameraZoom"
    | "uTex"
    | "uClipMaskTex"
    | "uOpacity"
    | "uUseClipMask"
    | "uBlendMode"
    | "uShaderRole"
    | "uHoloEnabled"
    | "uHoloStrength"
    | "uViewAngle"
    | "uSkirtPhase"
    | "uTimeSec"
    | "uShadingEnabled"
    | "uShadingStrength"
    | "uHeadYawPitch",
    WebGLUniformLocation | null
  >;
  private maskLoc!: Record<
    "uCanvasSize" | "uViewportSize" | "uCameraPan" | "uCameraZoom" | "uTex" | "uOpacity",
    WebGLUniformLocation | null
  >;
  private wireLoc!: Record<
    "uCanvasSize" | "uViewportSize" | "uCameraPan" | "uCameraZoom" | "uWireColor",
    WebGLUniformLocation | null
  >;

  private maskFbo: WebGLFramebuffer | null = null;
  private maskTex: WebGLTexture | null = null;
  private fboWidth = 0;
  private fboHeight = 0;

  showWireframe = false;

  constructor(
    canvas: HTMLCanvasElement,
    manifest: RigManifest,
    meshes: Map<string, CompiledPartMesh>,
    texturesByPartId: Map<string, HTMLImageElement | ImageBitmap>,
  ) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error("WebGL2 context is not available in this browser.");
    }
    this.gl = gl;
    this.manifest = manifest;
    this.meshes = meshes;
    this.texturesByPartId = texturesByPartId;

    this.initGpuResources();
    this.resize();
  }

  private initGpuResources(): void {
    const gl = this.gl;
    this.mainProg = createProgram(gl, MAIN_VERTEX_SHADER, MAIN_FRAGMENT_SHADER);
    this.maskProg = createProgram(gl, MAIN_VERTEX_SHADER, MASK_FRAGMENT_SHADER);
    this.wireProg = createProgram(gl, MAIN_VERTEX_SHADER, WIREFRAME_FRAGMENT_SHADER);

    this.mainLoc = {
      uCanvasSize: gl.getUniformLocation(this.mainProg, "uCanvasSize"),
      uViewportSize: gl.getUniformLocation(this.mainProg, "uViewportSize"),
      uCameraPan: gl.getUniformLocation(this.mainProg, "uCameraPan"),
      uCameraZoom: gl.getUniformLocation(this.mainProg, "uCameraZoom"),
      uTex: gl.getUniformLocation(this.mainProg, "uTex"),
      uClipMaskTex: gl.getUniformLocation(this.mainProg, "uClipMaskTex"),
      uOpacity: gl.getUniformLocation(this.mainProg, "uOpacity"),
      uUseClipMask: gl.getUniformLocation(this.mainProg, "uUseClipMask"),
      uBlendMode: gl.getUniformLocation(this.mainProg, "uBlendMode"),
      uShaderRole: gl.getUniformLocation(this.mainProg, "uShaderRole"),
      uHoloEnabled: gl.getUniformLocation(this.mainProg, "uHoloEnabled"),
      uHoloStrength: gl.getUniformLocation(this.mainProg, "uHoloStrength"),
      uViewAngle: gl.getUniformLocation(this.mainProg, "uViewAngle"),
      uSkirtPhase: gl.getUniformLocation(this.mainProg, "uSkirtPhase"),
      uTimeSec: gl.getUniformLocation(this.mainProg, "uTimeSec"),
      uShadingEnabled: gl.getUniformLocation(this.mainProg, "uShadingEnabled"),
      uShadingStrength: gl.getUniformLocation(this.mainProg, "uShadingStrength"),
      uHeadYawPitch: gl.getUniformLocation(this.mainProg, "uHeadYawPitch"),
    };

    this.maskLoc = {
      uCanvasSize: gl.getUniformLocation(this.maskProg, "uCanvasSize"),
      uViewportSize: gl.getUniformLocation(this.maskProg, "uViewportSize"),
      uCameraPan: gl.getUniformLocation(this.maskProg, "uCameraPan"),
      uCameraZoom: gl.getUniformLocation(this.maskProg, "uCameraZoom"),
      uTex: gl.getUniformLocation(this.maskProg, "uTex"),
      uOpacity: gl.getUniformLocation(this.maskProg, "uOpacity"),
    };

    this.wireLoc = {
      uCanvasSize: gl.getUniformLocation(this.wireProg, "uCanvasSize"),
      uViewportSize: gl.getUniformLocation(this.wireProg, "uViewportSize"),
      uCameraPan: gl.getUniformLocation(this.wireProg, "uCameraPan"),
      uCameraZoom: gl.getUniformLocation(this.wireProg, "uCameraZoom"),
      uWireColor: gl.getUniformLocation(this.wireProg, "uWireColor"),
    };

    this.partsGpu.clear();
    for (const part of this.manifest.parts) {
      const mesh = this.meshes.get(part.id);
      const img = this.texturesByPartId.get(part.id);
      if (!mesh || !img) {
        throw new Error(`Missing mesh or texture for part: ${part.id}`);
      }
      this.partsGpu.set(part.id, this.createPartGpuResource(mesh, img));
    }
  }

  /** Rebuilds all WebGL2 programs, textures, buffers, and mask FBO after `webglcontextrestored`. */
  restoreContext(): boolean {
    if (this.gl.isContextLost()) {
      return false;
    }
    this.maskFbo = null;
    this.maskTex = null;
    this.fboWidth = 0;
    this.fboHeight = 0;
    this.initGpuResources();
    this.resize();
    return true;
  }

  private createPartGpuResource(
    mesh: CompiledPartMesh,
    image: HTMLImageElement | ImageBitmap,
  ): GpuPartResource {
    const gl = this.gl;

    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);

    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);

    const posBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.basePos, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const uvBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.uv, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);

    const indexBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);

    const wireIndices = buildWireframeIndices(mesh.indices);
    const wireIndexBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIndexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, wireIndices, gl.STATIC_DRAW);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bindVertexArray(null);

    return {
      id: mesh.id,
      texture,
      vao,
      posBuffer,
      uvBuffer,
      indexBuffer,
      wireIndexBuffer,
      indexCount: mesh.indices.length,
      wireIndexCount: wireIndices.length,
    };
  }

  resize(): void {
    if (this.gl.isContextLost()) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));

    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    if (this.fboWidth !== w || this.fboHeight !== h || !this.maskFbo) {
      this.rebuildMaskFbo(w, h);
    }
  }

  private rebuildMaskFbo(w: number, h: number): void {
    const gl = this.gl;
    if (this.maskTex) gl.deleteTexture(this.maskTex);
    if (this.maskFbo) gl.deleteFramebuffer(this.maskFbo);

    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this.maskTex = tex;
    this.maskFbo = fbo;
    this.fboWidth = w;
    this.fboHeight = h;
  }

  /** Synchronously render the current frame and capture a transparent PNG data URL. */
  captureTransparentPng(snapshot: FrameSnapshot, camera: CameraState): string {
    this.render(snapshot, camera);
    this.gl.finish();
    return this.canvas.toDataURL("image/png");
  }

  private rasterizeClipBaseToFbo(
    baseId: string,
    cw: number,
    ch: number,
    vw: number,
    vh: number,
    panX: number,
    panY: number,
    zoom: number,
  ): boolean {
    const baseState = this.stateById.get(baseId);
    const baseGpu = this.partsGpu.get(baseId);
    if (!baseState || !baseState.visible || !baseGpu) {
      return false;
    }
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.maskFbo);
    gl.viewport(0, 0, vw, vh);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(this.maskProg);
    gl.uniform2f(this.maskLoc.uCanvasSize, cw, ch);
    gl.uniform2f(this.maskLoc.uViewportSize, vw, vh);
    gl.uniform2f(this.maskLoc.uCameraPan, panX, panY);
    gl.uniform1f(this.maskLoc.uCameraZoom, zoom);
    gl.uniform1f(this.maskLoc.uOpacity, baseState.opacity);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, baseGpu.texture);
    gl.uniform1i(this.maskLoc.uTex, 0);

    gl.bindVertexArray(baseGpu.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, baseGpu.indexBuffer);
    gl.drawElements(gl.TRIANGLES, baseGpu.indexCount, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, vw, vh);
    gl.enable(gl.BLEND);
    return true;
  }

  render(snapshot: FrameSnapshot, camera: CameraState): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    if (this.canvas.width <= 0 || this.canvas.height <= 0 || !this.maskFbo) {
      this.resize();
    }
    const vw = this.canvas.width;
    const vh = this.canvas.height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const panX = camera.panX * dpr;
    const panY = camera.panY * dpr;
    const zoom = camera.zoom;
    const cw = this.manifest.canvas.width;
    const ch = this.manifest.canvas.height;

    this.stateById.clear();
    for (const ps of snapshot.parts) {
      this.stateById.set(ps.id, ps);
      if (!ps.visible) continue;
      const gpu = this.partsGpu.get(ps.id);
      if (!gpu) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.posBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, ps.deformedPos);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, vw, vh);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    let activeMaskBase: string | null = null;

    gl.useProgram(this.mainProg);
    gl.uniform2f(this.mainLoc.uCanvasSize, cw, ch);
    gl.uniform2f(this.mainLoc.uViewportSize, vw, vh);
    gl.uniform2f(this.mainLoc.uCameraPan, panX, panY);
    gl.uniform1f(this.mainLoc.uCameraZoom, zoom);
    gl.uniform1i(this.mainLoc.uTex, 0);
    gl.uniform1i(this.mainLoc.uClipMaskTex, 1);
    gl.uniform1f(this.mainLoc.uHoloEnabled, snapshot.holoUniforms.enabled ? 1.0 : 0.0);
    gl.uniform1f(this.mainLoc.uHoloStrength, snapshot.holoUniforms.strength);
    gl.uniform2f(this.mainLoc.uViewAngle, snapshot.holoUniforms.viewAngleX, snapshot.holoUniforms.viewAngleY);
    gl.uniform1f(this.mainLoc.uSkirtPhase, snapshot.holoUniforms.skirtPhase);
    gl.uniform1f(this.mainLoc.uTimeSec, snapshot.holoUniforms.timeSec);
    gl.uniform1f(this.mainLoc.uShadingEnabled, snapshot.shadingUniforms.enabled ? 1.0 : 0.0);
    gl.uniform1f(this.mainLoc.uShadingStrength, snapshot.shadingUniforms.strength);
    gl.uniform2f(this.mainLoc.uHeadYawPitch, snapshot.shadingUniforms.yaw, snapshot.shadingUniforms.pitch);

    for (const ps of snapshot.parts) {
      if (!ps.visible || ps.opacity <= 0.002) continue;
      const gpu = this.partsGpu.get(ps.id);
      if (!gpu) continue;

      let useClip = 0;
      if (ps.clipping && ps.clipBase) {
        if (activeMaskBase !== ps.clipBase) {
          const ok = this.rasterizeClipBaseToFbo(ps.clipBase, cw, ch, vw, vh, panX, panY, zoom);
          if (!ok) continue;
          activeMaskBase = ps.clipBase;
          gl.useProgram(this.mainProg);
        }
        useClip = 1;
      }

      if (ps.blendMode === "multiply") {
        gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
        gl.uniform1i(this.mainLoc.uBlendMode, 1);
      } else {
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.uniform1i(this.mainLoc.uBlendMode, 0);
      }

      const shaderRole =
        ps.role === "holo_shader"
          ? 1
          : ps.role === "gold_acc"
            ? 2
            : ps.id === "Torso_Upper"
              ? 3
              : 0;
      gl.uniform1i(this.mainLoc.uShaderRole, shaderRole);
      gl.uniform1i(this.mainLoc.uUseClipMask, useClip);
      gl.uniform1f(this.mainLoc.uOpacity, ps.opacity);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, gpu.texture);
      if (useClip === 1 && this.maskTex) {
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
      }

      gl.bindVertexArray(gpu.vao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gpu.indexBuffer);
      gl.drawElements(gl.TRIANGLES, gpu.indexCount, gl.UNSIGNED_SHORT, 0);
    }
    gl.bindVertexArray(null);

    if (this.showWireframe) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.wireProg);
      gl.uniform2f(this.wireLoc.uCanvasSize, cw, ch);
      gl.uniform2f(this.wireLoc.uViewportSize, vw, vh);
      gl.uniform2f(this.wireLoc.uCameraPan, panX, panY);
      gl.uniform1f(this.wireLoc.uCameraZoom, zoom);

      for (const ps of snapshot.parts) {
        if (!ps.visible || ps.opacity <= 0.05) continue;
        const gpu = this.partsGpu.get(ps.id);
        if (!gpu) continue;

        if (ps.role === "holo_shader") {
          gl.uniform4f(this.wireLoc.uWireColor, 0.92, 0.45, 1.0, 0.55);
        } else if (ps.clipping) {
          gl.uniform4f(this.wireLoc.uWireColor, 1.0, 0.78, 0.25, 0.52);
        } else {
          gl.uniform4f(this.wireLoc.uWireColor, 0.24, 0.9, 1.0, 0.36);
        }

        gl.bindVertexArray(gpu.vao);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gpu.wireIndexBuffer);
        gl.drawElements(gl.LINES, gpu.wireIndexCount, gl.UNSIGNED_SHORT, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gpu.indexBuffer);
      }
      gl.bindVertexArray(null);
    }
  }

  dispose(): void {
    const gl = this.gl;
    for (const gpu of this.partsGpu.values()) {
      gl.deleteTexture(gpu.texture);
      gl.deleteBuffer(gpu.posBuffer);
      gl.deleteBuffer(gpu.uvBuffer);
      gl.deleteBuffer(gpu.indexBuffer);
      gl.deleteBuffer(gpu.wireIndexBuffer);
      gl.deleteVertexArray(gpu.vao);
    }
    this.partsGpu.clear();
    if (this.maskTex) gl.deleteTexture(this.maskTex);
    if (this.maskFbo) gl.deleteFramebuffer(this.maskFbo);
    gl.deleteProgram(this.mainProg);
    gl.deleteProgram(this.maskProg);
    gl.deleteProgram(this.wireProg);
  }
}
