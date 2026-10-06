/** The GL operations Teapot uses. Hosts retain context and resource ownership. */
export interface DrawingGL<S, P, B, U> {
  readonly VERTEX_SHADER: number;
  readonly FRAGMENT_SHADER: number;
  readonly COMPILE_STATUS: number;
  readonly LINK_STATUS: number;
  readonly ARRAY_BUFFER: number;
  readonly ELEMENT_ARRAY_BUFFER: number;
  readonly STATIC_DRAW: number;
  readonly FLOAT: number;
  readonly DEPTH_TEST: number;
  readonly CULL_FACE: number;
  readonly COLOR_BUFFER_BIT: number;
  readonly DEPTH_BUFFER_BIT: number;
  readonly TRIANGLES: number;
  readonly UNSIGNED_SHORT: number;
  createShader(type: number): S | null;
  shaderSource(shader: S, source: string): void;
  compileShader(shader: S): void;
  getShaderParameter(shader: S, parameter: number): unknown;
  getShaderInfoLog(shader: S): string | null;
  createProgram(): P | null;
  attachShader(program: P, shader: S): void;
  linkProgram(program: P): void;
  getProgramParameter(program: P, parameter: number): unknown;
  getProgramInfoLog(program: P): string | null;
  useProgram(program: P): void;
  createBuffer(): B | null;
  bindBuffer(target: number, buffer: B | null): void;
  bufferData(target: number, data: Float32Array | Uint16Array, usage: number): void;
  getAttribLocation(program: P, name: string): number;
  enableVertexAttribArray(index: number): void;
  vertexAttribPointer(
    index: number,
    size: number,
    type: number,
    normalized: boolean,
    stride: number,
    offset: number,
  ): void;
  getUniformLocation(program: P, name: string): U | null;
  uniform3f(location: U, x: number, y: number, z: number): void;
  uniformMatrix4fv(location: U, transpose: boolean, data: Float32Array): void;
  uniformMatrix3fv(location: U, transpose: boolean, data: Float32Array): void;
  enable(capability: number): void;
  disable(capability: number): void;
  clearColor(r: number, g: number, b: number, a: number): void;
  viewport(x: number, y: number, width: number, height: number): void;
  clear(mask: number): void;
  drawElements(mode: number, count: number, type: number, offset: number): void;
}
