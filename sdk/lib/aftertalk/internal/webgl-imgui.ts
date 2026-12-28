// sdk/lib/aftertalk/internal/webgl-imgui.ts — Zero-copy WebGL2 renderer for
// Dear ImGui v1.93.1 draw lists produced by `AfterTalkGUI.wasm` on an
// OffscreenCanvas. Supports both full-frame rendering (`renderFrame`) and
// per-window subrect rendering (`renderWindow`) on ONE shared WebGL2 context.

const VERTEX_SHADER_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUV;
layout(location = 2) in vec4 aColor;
uniform mat4 uProj;
out vec2 vUV;
out vec4 vColor;
void main() {
    vUV = aUV;
    vColor = aColor;
    gl_Position = uProj * vec4(aPos.xy, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SRC = `#version 300 es
precision mediump float;
in vec2 vUV;
in vec4 vColor;
uniform sampler2D uTexture;
out vec4 outColor;
void main() {
    outColor = vColor * texture(uTexture, vUV);
}
`;

const VTX_STRIDE = 20;
const DRAW_LIST_DESC_BYTES = 24;
const DRAW_CMD_BYTES = 36;

interface TextureEntry {
  readonly glTex: WebGLTexture;
  width: number;
  height: number;
  readonly defaultNearest: boolean;
  currentFilter: number;
}

export interface ImGuiFrameMeta {
  readonly mouseCursor: number;
  readonly isDarkMode: boolean;
  readonly wantTextInput: boolean;
  readonly fbScaleX: number;
  readonly fbScaleY: number;
}

export interface ImGuiWindowRenderTarget {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly listIndices: readonly number[];
}

export class WebGL2ImGuiRenderer {
  readonly #canvas: OffscreenCanvas;
  readonly #gl: WebGL2RenderingContext;
  readonly #transparent: boolean;
  readonly #textures = new Map<number, TextureEntry>();
  readonly #projMatrix = new Float32Array(16);
  readonly #program: WebGLProgram;
  readonly #uProjLoc: WebGLUniformLocation | null;
  readonly #uTexLoc: WebGLUniformLocation | null;
  readonly #vao: WebGLVertexArrayObject;
  readonly #vbo: WebGLBuffer;
  readonly #ibo: WebGLBuffer;
  #nextTextureId = 1;

  constructor(canvas: OffscreenCanvas, options: { transparent?: boolean } = {}) {
    this.#canvas = canvas;
    this.#transparent = Boolean(options.transparent);
    const gl = canvas.getContext("webgl2", {
      alpha: this.#transparent,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: this.#transparent,
      preserveDrawingBuffer: true,
    });
    if (!gl) {
      throw new Error("WebGL2 is required to run AfterTalk.");
    }
    this.#gl = gl;

    const vs = this.#compileShader(gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = this.#compileShader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) ?? "unknown";
      throw new Error(`WebGL2 program link error: ${log}`);
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    this.#program = prog;
    this.#uProjLoc = gl.getUniformLocation(prog, "uProj");
    this.#uTexLoc = gl.getUniformLocation(prog, "uTexture");

    this.#vao = gl.createVertexArray();
    this.#vbo = gl.createBuffer();
    this.#ibo = gl.createBuffer();

    gl.bindVertexArray(this.#vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#vbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.#ibo);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.enableVertexAttribArray(2);
    this.#bindVertexLayout(0);
    gl.bindVertexArray(null);
  }

  get canvas(): OffscreenCanvas {
    return this.#canvas;
  }

  #compileShader(type: number, source: string): WebGLShader {
    const gl = this.#gl;
    const shader = gl.createShader(type);
    if (!shader) throw new Error("Failed to create WebGL2 shader");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? "unknown";
      gl.deleteShader(shader);
      throw new Error(`WebGL2 shader compile error: ${log}`);
    }
    return shader;
  }

  #bindVertexLayout(baseByteOffset: number): void {
    const gl = this.#gl;
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, VTX_STRIDE, baseByteOffset + 0);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, VTX_STRIDE, baseByteOffset + 8);
    gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, VTX_STRIDE, baseByteOffset + 16);
  }

  createTexture(pixels: Uint8Array, width: number, height: number, nearest: boolean): number {
    const gl = this.#gl;
    const tex = gl.createTexture();
    const id = this.#nextTextureId++;
    const filter = nearest ? gl.NEAREST : gl.LINEAR;

    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.bindTexture(gl.TEXTURE_2D, null);

    this.#textures.set(id, {
      glTex: tex,
      width,
      height,
      defaultNearest: nearest,
      currentFilter: filter,
    });
    return id;
  }

  updateTexture(
    texId: number,
    fullPixels: Uint8Array,
    fullW: number,
    fullH: number,
    rx: number,
    ry: number,
    rw: number,
    rh: number,
  ): void {
    const entry = this.#textures.get(texId);
    if (!entry) return;
    const gl = this.#gl;
    gl.bindTexture(gl.TEXTURE_2D, entry.glTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

    if (entry.width !== fullW || entry.height !== fullH || rw <= 0 || rh <= 0) {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        fullW,
        fullH,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        fullPixels,
      );
      entry.width = fullW;
      entry.height = fullH;
    } else if (rx === 0 && ry === 0 && rw === fullW && rh === fullH) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, fullW, fullH, gl.RGBA, gl.UNSIGNED_BYTE, fullPixels);
    } else {
      const sub = new Uint8Array(rw * rh * 4);
      const srcStride = fullW * 4;
      const dstStride = rw * 4;
      for (let y = 0; y < rh; y++) {
        const srcOff = (ry + y) * srcStride + rx * 4;
        sub.set(fullPixels.subarray(srcOff, srcOff + dstStride), y * dstStride);
      }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, rx, ry, rw, rh, gl.RGBA, gl.UNSIGNED_BYTE, sub);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  destroyTexture(texId: number): void {
    const entry = this.#textures.get(texId);
    if (!entry) return;
    this.#gl.deleteTexture(entry.glTex);
    this.#textures.delete(texId);
  }

  readFrameMeta(memoryBuffer: ArrayBuffer, headerPtr: number): ImGuiFrameMeta | null {
    if (!headerPtr) return null;
    const dv = new DataView(memoryBuffer);
    return {
      fbScaleX: dv.getFloat32(headerPtr + 16, true) || 1,
      fbScaleY: dv.getFloat32(headerPtr + 20, true) || 1,
      mouseCursor: dv.getUint32(headerPtr + 40, true),
      isDarkMode: dv.getUint32(headerPtr + 44, true) !== 0,
      wantTextInput: dv.getUint32(headerPtr + 48, true) !== 0,
    };
  }

  #drawLists(
    memoryBuffer: ArrayBuffer,
    dv: DataView,
    listsPtr: number,
    cmdsPtr: number,
    listCount: number,
    listIndices: readonly number[] | null,
    originX: number,
    originY: number,
    viewW: number,
    viewH: number,
    fbScaleX: number,
    fbScaleY: number,
    fbHeight: number,
  ): void {
    const gl = this.#gl;

    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.SCISSOR_TEST);

    const L = originX;
    const R = originX + viewW;
    const T = originY;
    const B = originY + viewH;
    const m = this.#projMatrix;
    m[0] = 2.0 / (R - L);
    m[1] = 0;
    m[2] = 0;
    m[3] = 0;
    m[4] = 0;
    m[5] = 2.0 / (T - B);
    m[6] = 0;
    m[7] = 0;
    m[8] = 0;
    m[9] = 0;
    m[10] = -1;
    m[11] = 0;
    m[12] = (R + L) / (L - R);
    m[13] = (T + B) / (B - T);
    m[14] = 0;
    m[15] = 1.0;

    gl.useProgram(this.#program);
    gl.uniform1i(this.#uTexLoc, 0);
    gl.uniformMatrix4fv(this.#uProjLoc, false, m);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(this.#vao);

    const drawOne = (li: number): void => {
      if (li < 0 || li >= listCount) return;
      const lOff = listsPtr + li * DRAW_LIST_DESC_BYTES;
      const vtxPtr = dv.getUint32(lOff + 0, true);
      const vtxByteSize = dv.getUint32(lOff + 4, true);
      const idxPtr = dv.getUint32(lOff + 8, true);
      const idxByteSize = dv.getUint32(lOff + 12, true);
      const cmdOffset = dv.getUint32(lOff + 16, true);
      const listCmdCount = dv.getUint32(lOff + 20, true);

      if (vtxByteSize === 0 || idxByteSize === 0 || listCmdCount === 0) return;

      gl.bindBuffer(gl.ARRAY_BUFFER, this.#vbo);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Uint8Array(memoryBuffer, vtxPtr, vtxByteSize),
        gl.STREAM_DRAW,
      );
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.#ibo);
      gl.bufferData(
        gl.ELEMENT_ARRAY_BUFFER,
        new Uint8Array(memoryBuffer, idxPtr, idxByteSize),
        gl.STREAM_DRAW,
      );

      let lastVtxOffset = -1;
      for (let ci = 0; ci < listCmdCount; ci++) {
        const cOff = cmdsPtr + (cmdOffset + ci) * DRAW_CMD_BYTES;
        const clipMinX = (dv.getFloat32(cOff + 0, true) - originX) * fbScaleX;
        const clipMinY = (dv.getFloat32(cOff + 4, true) - originY) * fbScaleY;
        const clipMaxX = (dv.getFloat32(cOff + 8, true) - originX) * fbScaleX;
        const clipMaxY = (dv.getFloat32(cOff + 12, true) - originY) * fbScaleY;
        if (clipMaxX <= clipMinX || clipMaxY <= clipMinY) continue;

        const texId = dv.getUint32(cOff + 16, true);
        const elemCount = dv.getUint32(cOff + 20, true);
        const idxOffset = dv.getUint32(cOff + 24, true);
        const vtxOffset = dv.getUint32(cOff + 28, true);
        const samplerMode = dv.getUint32(cOff + 32, true);

        const texEntry = this.#textures.get(texId);
        if (!texEntry) continue;

        if (vtxOffset !== lastVtxOffset) {
          this.#bindVertexLayout(vtxOffset * VTX_STRIDE);
          lastVtxOffset = vtxOffset;
        }

        const scX = Math.max(0, Math.floor(clipMinX));
        const scY = Math.max(0, Math.floor(fbHeight - clipMaxY));
        const scW = Math.max(0, Math.ceil(clipMaxX) - scX);
        const scH = Math.max(0, Math.ceil(fbHeight - clipMinY) - scY);
        if (scW <= 0 || scH <= 0) continue;
        gl.scissor(scX, scY, scW, scH);

        gl.bindTexture(gl.TEXTURE_2D, texEntry.glTex);
        const desiredFilter =
          samplerMode === 1
            ? gl.NEAREST
            : samplerMode === 2
              ? gl.LINEAR
              : texEntry.defaultNearest
                ? gl.NEAREST
                : gl.LINEAR;
        if (texEntry.currentFilter !== desiredFilter) {
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, desiredFilter);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, desiredFilter);
          texEntry.currentFilter = desiredFilter;
        }

        gl.drawElements(gl.TRIANGLES, elemCount, gl.UNSIGNED_SHORT, idxOffset * 2);
      }
    };

    if (listIndices) {
      for (const li of listIndices) drawOne(li);
    } else {
      for (let li = 0; li < listCount; li++) drawOne(li);
    }

    gl.bindVertexArray(null);
    gl.disable(gl.SCISSOR_TEST);
  }

  /** Renders all draw lists into the full display canvas (single-window mode). */
  renderFrame(memoryBuffer: ArrayBuffer, headerPtr: number): ImGuiFrameMeta | null {
    if (!headerPtr) return null;
    const gl = this.#gl;
    const dv = new DataView(memoryBuffer);

    const displayPosX = dv.getFloat32(headerPtr + 0, true);
    const displayPosY = dv.getFloat32(headerPtr + 4, true);
    const displaySizeX = dv.getFloat32(headerPtr + 8, true);
    const displaySizeY = dv.getFloat32(headerPtr + 12, true);
    const fbScaleX = dv.getFloat32(headerPtr + 16, true) || 1;
    const fbScaleY = dv.getFloat32(headerPtr + 20, true) || 1;
    const listCount = dv.getUint32(headerPtr + 24, true);
    const listsPtr = dv.getUint32(headerPtr + 28, true);
    const cmdCount = dv.getUint32(headerPtr + 32, true);
    const cmdsPtr = dv.getUint32(headerPtr + 36, true);
    const mouseCursor = dv.getUint32(headerPtr + 40, true);
    const isDarkMode = dv.getUint32(headerPtr + 44, true) !== 0;
    const wantTextInput = dv.getUint32(headerPtr + 48, true) !== 0;

    const fbWidth = Math.round(displaySizeX * fbScaleX);
    const fbHeight = Math.round(displaySizeY * fbScaleY);
    if (fbWidth <= 0 || fbHeight <= 0) {
      return { mouseCursor, isDarkMode, wantTextInput, fbScaleX, fbScaleY };
    }

    gl.viewport(0, 0, fbWidth, fbHeight);
    gl.disable(gl.SCISSOR_TEST);
    if (this.#transparent) {
      gl.clearColor(0, 0, 0, 0);
    } else if (isDarkMode) {
      gl.clearColor(32 / 255, 32 / 255, 46 / 255, 1.0);
    } else {
      gl.clearColor(102 / 255, 102 / 255, 153 / 255, 1.0);
    }
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (listCount > 0 && cmdCount > 0) {
      this.#drawLists(
        memoryBuffer,
        dv,
        listsPtr,
        cmdsPtr,
        listCount,
        null,
        displayPosX,
        displayPosY,
        displaySizeX,
        displaySizeY,
        fbScaleX,
        fbScaleY,
        fbHeight,
      );
    }

    return { mouseCursor, isDarkMode, wantTextInput, fbScaleX, fbScaleY };
  }

  /** Renders a single top-level ImGui window's draw lists onto the shared
   *  transparent WebGL2 canvas, shifted by (-win.x, -win.y). */
  renderWindow(
    memoryBuffer: ArrayBuffer,
    headerPtr: number,
    target: ImGuiWindowRenderTarget,
  ): { readonly fbWidth: number; readonly fbHeight: number } | null {
    if (!headerPtr) return null;
    const gl = this.#gl;
    const dv = new DataView(memoryBuffer);

    const fbScaleX = dv.getFloat32(headerPtr + 16, true) || 1;
    const fbScaleY = dv.getFloat32(headerPtr + 20, true) || 1;
    const listCount = dv.getUint32(headerPtr + 24, true);
    const listsPtr = dv.getUint32(headerPtr + 28, true);
    const cmdCount = dv.getUint32(headerPtr + 32, true);
    const cmdsPtr = dv.getUint32(headerPtr + 36, true);

    const fbWidth = Math.max(1, Math.ceil(target.w * fbScaleX));
    const fbHeight = Math.max(1, Math.ceil(target.h * fbScaleY));
    if (this.#canvas.width !== fbWidth) this.#canvas.width = fbWidth;
    if (this.#canvas.height !== fbHeight) this.#canvas.height = fbHeight;

    gl.viewport(0, 0, fbWidth, fbHeight);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (listCount > 0 && cmdCount > 0 && target.listIndices.length > 0) {
      this.#drawLists(
        memoryBuffer,
        dv,
        listsPtr,
        cmdsPtr,
        listCount,
        target.listIndices,
        target.x,
        target.y,
        fbWidth / fbScaleX,
        fbHeight / fbScaleY,
        fbScaleX,
        fbScaleY,
        fbHeight,
      );
    }

    return { fbWidth, fbHeight };
  }
}
