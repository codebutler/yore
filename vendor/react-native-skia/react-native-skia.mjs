// vendor/react-native-skia/upstream/packages/skia/src/skia/web/Host.ts
var throwNotImplementedOnRNWeb = () => {
  if (typeof jest !== "undefined") {
    return jest.fn();
  }
  throw new Error("Not implemented on React Native Web");
};

class Host {
  CanvasKit;
  constructor(CanvasKit) {
    this.CanvasKit = CanvasKit;
  }
}

class BaseHostObject extends Host {
  __typename__;
  ref;
  constructor(CanvasKit, ref, typename) {
    super(CanvasKit);
    this.ref = ref;
    this.__typename__ = typename;
  }
  dispose() {
    this[Symbol.dispose]();
  }
  [Symbol.dispose]() {
    if (this.ref !== null && typeof this.ref === "object" && "delete" in this.ref && typeof this.ref.delete === "function") {
      const ref = this.ref;
      if (typeof ref.isDeleted === "function" && ref.isDeleted()) {
        return;
      }
      this.ref.delete();
    }
  }
}

class HostObject extends BaseHostObject {
  static fromValue(value) {
    return value.ref;
  }
}
var getEnum = (CanvasKit, name, v) => {
  const e = CanvasKit[name];
  if (typeof e !== "function") {
    throw new Error(`${name} is not an number`);
  }
  const result = Object.values(e).find((entry) => entry !== null && typeof entry === "object" && ("value" in entry) && entry.value === v);
  if (!result) {
    throw new Error(`Enum ${name} does not have value ${v} on React Native Web`);
  }
  return result;
};
var optEnum = (CanvasKit, name, v) => {
  return v === undefined ? undefined : getEnum(CanvasKit, name, v);
};

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkPoint.ts
class JsiSkPoint extends BaseHostObject {
  static fromValue(point) {
    if (point instanceof JsiSkPoint) {
      return point.ref;
    }
    return new Float32Array([point.x, point.y]);
  }
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "Point");
  }
  get x() {
    return this.ref[0];
  }
  get y() {
    return this.ref[1];
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkColorFilter.ts
class JsiSkColorFilter extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "ColorFilter");
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkImageFilter.ts
class JsiSkImageFilter extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "ImageFilter");
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkMaskFilter.ts
class JsiSkMaskFilter extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "MaskFilter");
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkPathEffect.ts
class JsiSkPathEffect extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "PathEffect");
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkShader.ts
class JsiSkShader extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "Shader");
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkPaint.ts
var kBlendModePlusDarker = 1001;
var kBlendModePlusLighter = 1002;
var plusDarkerSkSL = `
    vec4 main(vec4 src, vec4 dst) {
        float outAlpha = src.a + dst.a - src.a * dst.a;
        vec3 srcUnpremul = src.a > 0.0 ? src.rgb / src.a : vec3(0.0);
        vec3 dstUnpremul = dst.a > 0.0 ? dst.rgb / dst.a : vec3(0.0);
        vec3 blended = max(vec3(0.0), srcUnpremul + dstUnpremul - vec3(1.0));
        return vec4(blended * outAlpha, outAlpha);
    }
`;
var plusLighterSkSL = `
    vec4 main(vec4 src, vec4 dst) {
        float outAlpha = src.a + dst.a - src.a * dst.a;
        vec3 srcUnpremul = src.a > 0.0 ? src.rgb / src.a : vec3(0.0);
        vec3 dstUnpremul = dst.a > 0.0 ? dst.rgb / dst.a : vec3(0.0);
        vec3 blended = min(vec3(1.0), srcUnpremul + dstUnpremul);
        return vec4(blended * outAlpha, outAlpha);
    }
`;
var blenderCache = new WeakMap;
var getBlenderCache = (ck) => {
  let cache = blenderCache.get(ck);
  if (!cache) {
    cache = { plusDarker: null, plusLighter: null };
    blenderCache.set(ck, cache);
  }
  return cache;
};

class JsiSkPaint extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "Paint");
  }
  copy() {
    return new JsiSkPaint(this.CanvasKit, this.ref.copy());
  }
  assign(paint) {
    const previous = this.ref;
    this.ref = paint.ref.copy();
    previous.delete();
  }
  reset() {
    const previous = this.ref;
    this.ref = new this.CanvasKit.Paint;
    previous.delete();
  }
  getAlphaf() {
    return this.getColor()[3];
  }
  getColor() {
    return this.ref.getColor();
  }
  getStrokeCap() {
    return this.ref.getStrokeCap().value;
  }
  getStrokeJoin() {
    return this.ref.getStrokeJoin().value;
  }
  getStrokeMiter() {
    return this.ref.getStrokeMiter();
  }
  getStrokeWidth() {
    return this.ref.getStrokeWidth();
  }
  setAlphaf(alpha) {
    this.ref.setAlphaf(alpha);
  }
  setAntiAlias(aa) {
    this.ref.setAntiAlias(aa);
  }
  setDither(dither) {
    this.ref.setDither(dither);
  }
  setBlendMode(blendMode) {
    if (blendMode === kBlendModePlusDarker) {
      const cache = getBlenderCache(this.CanvasKit);
      if (!cache.plusDarker) {
        const effect = this.CanvasKit.RuntimeEffect.MakeForBlender(plusDarkerSkSL);
        if (effect) {
          cache.plusDarker = effect.makeBlender([]);
        }
      }
      if (cache.plusDarker) {
        this.ref.setBlender(cache.plusDarker);
      }
    } else if (blendMode === kBlendModePlusLighter) {
      const cache = getBlenderCache(this.CanvasKit);
      if (!cache.plusLighter) {
        const effect = this.CanvasKit.RuntimeEffect.MakeForBlender(plusLighterSkSL);
        if (effect) {
          cache.plusLighter = effect.makeBlender([]);
        }
      }
      if (cache.plusLighter) {
        this.ref.setBlender(cache.plusLighter);
      }
    } else {
      this.ref.setBlendMode(getEnum(this.CanvasKit, "BlendMode", blendMode));
    }
  }
  setColor(color) {
    this.ref.setColor(color);
  }
  setColorFilter(filter) {
    this.ref.setColorFilter(filter ? JsiSkColorFilter.fromValue(filter) : null);
  }
  setImageFilter(filter) {
    this.ref.setImageFilter(filter ? JsiSkImageFilter.fromValue(filter) : null);
  }
  setMaskFilter(filter) {
    this.ref.setMaskFilter(filter ? JsiSkMaskFilter.fromValue(filter) : null);
  }
  setPathEffect(effect) {
    this.ref.setPathEffect(effect ? JsiSkPathEffect.fromValue(effect) : null);
  }
  setShader(shader) {
    this.ref.setShader(shader ? JsiSkShader.fromValue(shader) : null);
  }
  setStrokeCap(cap) {
    this.ref.setStrokeCap(getEnum(this.CanvasKit, "StrokeCap", cap));
  }
  setStrokeJoin(join) {
    this.ref.setStrokeJoin(getEnum(this.CanvasKit, "StrokeJoin", join));
  }
  setStrokeMiter(limit) {
    this.ref.setStrokeMiter(limit);
  }
  setStrokeWidth(width) {
    this.ref.setStrokeWidth(width);
  }
  setStyle(style) {
    this.ref.setStyle({ value: style });
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkRect.ts
class JsiSkRect extends BaseHostObject {
  static fromValue(CanvasKit, rect) {
    if (rect instanceof JsiSkRect) {
      return rect.ref;
    }
    return CanvasKit.XYWHRect(rect.x, rect.y, rect.width, rect.height);
  }
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "Rect");
  }
  setXYWH(x, y, width, height) {
    this.ref[0] = x;
    this.ref[1] = y;
    this.ref[2] = x + width;
    this.ref[3] = y + height;
  }
  get x() {
    return this.ref[0];
  }
  get y() {
    return this.ref[1];
  }
  get width() {
    return this.ref[2] - this.ref[0];
  }
  get height() {
    return this.ref[3] - this.ref[1];
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkColor.ts
var alphaf = (c) => (c >> 24 & 255) / 255;
var red = (c) => c >> 16 & 255;
var green = (c) => c >> 8 & 255;
var blue = (c) => c & 255;
var CSSColorTable = {
  transparent: Float32Array.of(0, 0, 0, 0),
  aliceblue: Float32Array.of(240, 248, 255, 1),
  antiquewhite: Float32Array.of(250, 235, 215, 1),
  aqua: Float32Array.of(0, 255, 255, 1),
  aquamarine: Float32Array.of(127, 255, 212, 1),
  azure: Float32Array.of(240, 255, 255, 1),
  beige: Float32Array.of(245, 245, 220, 1),
  bisque: Float32Array.of(255, 228, 196, 1),
  black: Float32Array.of(0, 0, 0, 1),
  blanchedalmond: Float32Array.of(255, 235, 205, 1),
  blue: Float32Array.of(0, 0, 255, 1),
  blueviolet: Float32Array.of(138, 43, 226, 1),
  brown: Float32Array.of(165, 42, 42, 1),
  burlywood: Float32Array.of(222, 184, 135, 1),
  cadetblue: Float32Array.of(95, 158, 160, 1),
  chartreuse: Float32Array.of(127, 255, 0, 1),
  chocolate: Float32Array.of(210, 105, 30, 1),
  coral: Float32Array.of(255, 127, 80, 1),
  cornflowerblue: Float32Array.of(100, 149, 237, 1),
  cornsilk: Float32Array.of(255, 248, 220, 1),
  crimson: Float32Array.of(220, 20, 60, 1),
  cyan: Float32Array.of(0, 255, 255, 1),
  darkblue: Float32Array.of(0, 0, 139, 1),
  darkcyan: Float32Array.of(0, 139, 139, 1),
  darkgoldenrod: Float32Array.of(184, 134, 11, 1),
  darkgray: Float32Array.of(169, 169, 169, 1),
  darkgreen: Float32Array.of(0, 100, 0, 1),
  darkgrey: Float32Array.of(169, 169, 169, 1),
  darkkhaki: Float32Array.of(189, 183, 107, 1),
  darkmagenta: Float32Array.of(139, 0, 139, 1),
  darkolivegreen: Float32Array.of(85, 107, 47, 1),
  darkorange: Float32Array.of(255, 140, 0, 1),
  darkorchid: Float32Array.of(153, 50, 204, 1),
  darkred: Float32Array.of(139, 0, 0, 1),
  darksalmon: Float32Array.of(233, 150, 122, 1),
  darkseagreen: Float32Array.of(143, 188, 143, 1),
  darkslateblue: Float32Array.of(72, 61, 139, 1),
  darkslategray: Float32Array.of(47, 79, 79, 1),
  darkslategrey: Float32Array.of(47, 79, 79, 1),
  darkturquoise: Float32Array.of(0, 206, 209, 1),
  darkviolet: Float32Array.of(148, 0, 211, 1),
  deeppink: Float32Array.of(255, 20, 147, 1),
  deepskyblue: Float32Array.of(0, 191, 255, 1),
  dimgray: Float32Array.of(105, 105, 105, 1),
  dimgrey: Float32Array.of(105, 105, 105, 1),
  dodgerblue: Float32Array.of(30, 144, 255, 1),
  firebrick: Float32Array.of(178, 34, 34, 1),
  floralwhite: Float32Array.of(255, 250, 240, 1),
  forestgreen: Float32Array.of(34, 139, 34, 1),
  fuchsia: Float32Array.of(255, 0, 255, 1),
  gainsboro: Float32Array.of(220, 220, 220, 1),
  ghostwhite: Float32Array.of(248, 248, 255, 1),
  gold: Float32Array.of(255, 215, 0, 1),
  goldenrod: Float32Array.of(218, 165, 32, 1),
  gray: Float32Array.of(128, 128, 128, 1),
  green: Float32Array.of(0, 128, 0, 1),
  greenyellow: Float32Array.of(173, 255, 47, 1),
  grey: Float32Array.of(128, 128, 128, 1),
  honeydew: Float32Array.of(240, 255, 240, 1),
  hotpink: Float32Array.of(255, 105, 180, 1),
  indianred: Float32Array.of(205, 92, 92, 1),
  indigo: Float32Array.of(75, 0, 130, 1),
  ivory: Float32Array.of(255, 255, 240, 1),
  khaki: Float32Array.of(240, 230, 140, 1),
  lavender: Float32Array.of(230, 230, 250, 1),
  lavenderblush: Float32Array.of(255, 240, 245, 1),
  lawngreen: Float32Array.of(124, 252, 0, 1),
  lemonchiffon: Float32Array.of(255, 250, 205, 1),
  lightblue: Float32Array.of(173, 216, 230, 1),
  lightcoral: Float32Array.of(240, 128, 128, 1),
  lightcyan: Float32Array.of(224, 255, 255, 1),
  lightgoldenrodyellow: Float32Array.of(250, 250, 210, 1),
  lightgray: Float32Array.of(211, 211, 211, 1),
  lightgreen: Float32Array.of(144, 238, 144, 1),
  lightgrey: Float32Array.of(211, 211, 211, 1),
  lightpink: Float32Array.of(255, 182, 193, 1),
  lightsalmon: Float32Array.of(255, 160, 122, 1),
  lightseagreen: Float32Array.of(32, 178, 170, 1),
  lightskyblue: Float32Array.of(135, 206, 250, 1),
  lightslategray: Float32Array.of(119, 136, 153, 1),
  lightslategrey: Float32Array.of(119, 136, 153, 1),
  lightsteelblue: Float32Array.of(176, 196, 222, 1),
  lightyellow: Float32Array.of(255, 255, 224, 1),
  lime: Float32Array.of(0, 255, 0, 1),
  limegreen: Float32Array.of(50, 205, 50, 1),
  linen: Float32Array.of(250, 240, 230, 1),
  magenta: Float32Array.of(255, 0, 255, 1),
  maroon: Float32Array.of(128, 0, 0, 1),
  mediumaquamarine: Float32Array.of(102, 205, 170, 1),
  mediumblue: Float32Array.of(0, 0, 205, 1),
  mediumorchid: Float32Array.of(186, 85, 211, 1),
  mediumpurple: Float32Array.of(147, 112, 219, 1),
  mediumseagreen: Float32Array.of(60, 179, 113, 1),
  mediumslateblue: Float32Array.of(123, 104, 238, 1),
  mediumspringgreen: Float32Array.of(0, 250, 154, 1),
  mediumturquoise: Float32Array.of(72, 209, 204, 1),
  mediumvioletred: Float32Array.of(199, 21, 133, 1),
  midnightblue: Float32Array.of(25, 25, 112, 1),
  mintcream: Float32Array.of(245, 255, 250, 1),
  mistyrose: Float32Array.of(255, 228, 225, 1),
  moccasin: Float32Array.of(255, 228, 181, 1),
  navajowhite: Float32Array.of(255, 222, 173, 1),
  navy: Float32Array.of(0, 0, 128, 1),
  oldlace: Float32Array.of(253, 245, 230, 1),
  olive: Float32Array.of(128, 128, 0, 1),
  olivedrab: Float32Array.of(107, 142, 35, 1),
  orange: Float32Array.of(255, 165, 0, 1),
  orangered: Float32Array.of(255, 69, 0, 1),
  orchid: Float32Array.of(218, 112, 214, 1),
  palegoldenrod: Float32Array.of(238, 232, 170, 1),
  palegreen: Float32Array.of(152, 251, 152, 1),
  paleturquoise: Float32Array.of(175, 238, 238, 1),
  palevioletred: Float32Array.of(219, 112, 147, 1),
  papayawhip: Float32Array.of(255, 239, 213, 1),
  peachpuff: Float32Array.of(255, 218, 185, 1),
  peru: Float32Array.of(205, 133, 63, 1),
  pink: Float32Array.of(255, 192, 203, 1),
  plum: Float32Array.of(221, 160, 221, 1),
  powderblue: Float32Array.of(176, 224, 230, 1),
  purple: Float32Array.of(128, 0, 128, 1),
  rebeccapurple: Float32Array.of(102, 51, 153, 1),
  red: Float32Array.of(255, 0, 0, 1),
  rosybrown: Float32Array.of(188, 143, 143, 1),
  royalblue: Float32Array.of(65, 105, 225, 1),
  saddlebrown: Float32Array.of(139, 69, 19, 1),
  salmon: Float32Array.of(250, 128, 114, 1),
  sandybrown: Float32Array.of(244, 164, 96, 1),
  seagreen: Float32Array.of(46, 139, 87, 1),
  seashell: Float32Array.of(255, 245, 238, 1),
  sienna: Float32Array.of(160, 82, 45, 1),
  silver: Float32Array.of(192, 192, 192, 1),
  skyblue: Float32Array.of(135, 206, 235, 1),
  slateblue: Float32Array.of(106, 90, 205, 1),
  slategray: Float32Array.of(112, 128, 144, 1),
  slategrey: Float32Array.of(112, 128, 144, 1),
  snow: Float32Array.of(255, 250, 250, 1),
  springgreen: Float32Array.of(0, 255, 127, 1),
  steelblue: Float32Array.of(70, 130, 180, 1),
  tan: Float32Array.of(210, 180, 140, 1),
  teal: Float32Array.of(0, 128, 128, 1),
  thistle: Float32Array.of(216, 191, 216, 1),
  tomato: Float32Array.of(255, 99, 71, 1),
  turquoise: Float32Array.of(64, 224, 208, 1),
  violet: Float32Array.of(238, 130, 238, 1),
  wheat: Float32Array.of(245, 222, 179, 1),
  white: Float32Array.of(255, 255, 255, 1),
  whitesmoke: Float32Array.of(245, 245, 245, 1),
  yellow: Float32Array.of(255, 255, 0, 1),
  yellowgreen: Float32Array.of(154, 205, 50, 1)
};
var clampCSSByte = (j) => {
  const i = Math.round(j);
  return i < 0 ? 0 : i > 255 ? 255 : i;
};
var clampCSSFloat = (f) => {
  return f < 0 ? 0 : f > 1 ? 1 : f;
};
var parseCSSInt = (str) => {
  if (str[str.length - 1] === "%") {
    return clampCSSByte(parseFloat(str) / 100 * 255);
  }
  return clampCSSByte(parseInt(str));
};
var parseCSSFloat = (str) => {
  if (str === undefined) {
    return 1;
  }
  if (str[str.length - 1] === "%") {
    return clampCSSFloat(parseFloat(str) / 100);
  }
  return clampCSSFloat(parseFloat(str));
};
var CSSHueToRGB = (m1, m2, h) => {
  if (h < 0) {
    h += 1;
  } else if (h > 1) {
    h -= 1;
  }
  if (h * 6 < 1) {
    return m1 + (m2 - m1) * h * 6;
  }
  if (h * 2 < 1) {
    return m2;
  }
  if (h * 3 < 2) {
    return m1 + (m2 - m1) * (2 / 3 - h) * 6;
  }
  return m1;
};
var parseCSSColor = (cssStr) => {
  var str = cssStr.replace(/ /g, "").toLowerCase();
  if (str in CSSColorTable) {
    const cl = CSSColorTable[str];
    if (cl) {
      return Float32Array.of(...cl);
    }
    return null;
  }
  if (str[0] === "#") {
    if (str.length === 4) {
      var iv = parseInt(str.substr(1), 16);
      if (!(iv >= 0 && iv <= 4095)) {
        return null;
      }
      return [
        (iv & 3840) >> 4 | (iv & 3840) >> 8,
        iv & 240 | (iv & 240) >> 4,
        iv & 15 | (iv & 15) << 4,
        1
      ];
    } else if (str.length === 7) {
      var iv = parseInt(str.substr(1), 16);
      if (!(iv >= 0 && iv <= 16777215)) {
        return null;
      }
      return [(iv & 16711680) >> 16, (iv & 65280) >> 8, iv & 255, 1];
    } else if (str.length === 9) {
      var iv = parseInt(str.substr(1), 16);
      if (!(iv >= 0 && iv <= 4294967295)) {
        return null;
      }
      return [
        (iv & 4278190080) >> 24 & 255,
        (iv & 16711680) >> 16,
        (iv & 65280) >> 8,
        (iv & 255) / 255
      ];
    }
    return null;
  }
  var op = str.indexOf("("), ep = str.indexOf(")");
  if (op !== -1 && ep + 1 === str.length) {
    var fname = str.substr(0, op);
    var params = str.substr(op + 1, ep - (op + 1)).split(",");
    var alpha = 1;
    switch (fname) {
      case "rgba":
        if (params.length !== 4) {
          return null;
        }
        alpha = parseCSSFloat(params.pop());
      case "rgb":
        if (params.length !== 3) {
          return null;
        }
        return [
          parseCSSInt(params[0]),
          parseCSSInt(params[1]),
          parseCSSInt(params[2]),
          alpha
        ];
      case "hsla":
        if (params.length !== 4) {
          return null;
        }
        alpha = parseCSSFloat(params.pop());
      case "hsl":
        if (params.length !== 3) {
          return null;
        }
        var h = (parseFloat(params[0]) % 360 + 360) % 360 / 360;
        var s = parseCSSFloat(params[1]);
        var l = parseCSSFloat(params[2]);
        var m2 = l <= 0.5 ? l * (s + 1) : l + s - l * s;
        var m1 = l * 2 - m2;
        return [
          clampCSSByte(CSSHueToRGB(m1, m2, h + 1 / 3) * 255),
          clampCSSByte(CSSHueToRGB(m1, m2, h) * 255),
          clampCSSByte(CSSHueToRGB(m1, m2, h - 1 / 3) * 255),
          alpha
        ];
      default:
        return null;
    }
  }
  return null;
};
var Color = (color) => {
  if (color instanceof Float32Array) {
    return color;
  } else if (Array.isArray(color)) {
    return new Float32Array(color);
  } else if (typeof color === "string") {
    const r = parseCSSColor(color);
    const rgba = r === null ? CSSColorTable.black : r;
    return Float32Array.of(rgba[0] / 255, rgba[1] / 255, rgba[2] / 255, rgba[3]);
  } else {
    return Float32Array.of(red(color) / 255, green(color) / 255, blue(color) / 255, alphaf(color));
  }
};
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Data/Data.ts
var isRNModule = (mod) => typeof mod === "number";
var unwrapModule = (mod) => typeof mod === "object" && mod !== null && ("default" in mod) ? mod.default : mod;
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Surface/SurfaceFactory.ts
var ColorSpace = {
  SRGB: "srgb",
  DisplayP3: "display-p3"
};
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Vertices/Vertices.tsx
var VertexMode;
((VertexMode) => {
  VertexMode[VertexMode["Triangles"] = 0] = "Triangles";
  VertexMode[VertexMode["TriangleStrip"] = 1] = "TriangleStrip";
  VertexMode[VertexMode["TriangleFan"] = 2] = "TriangleFan";
})(VertexMode ||= {});
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Shader/Shader.ts
var isShader = (obj) => obj !== null && obj.__typename__ === "Shader";
var isVector = (obj) => {
  "worklet";
  return obj.x !== undefined && obj.y !== undefined;
};
function processValue(values, value) {
  "worklet";
  if (typeof value === "number") {
    values.push(value);
  } else if (Array.isArray(value)) {
    value.forEach((v) => processValue(values, v));
  } else if (isVector(value)) {
    values.push(value.x, value.y);
  } else if (value instanceof Float32Array) {
    values.push(...value);
  }
}
var processUniforms = (source, uniforms, builder) => {
  "worklet";
  const result = [];
  const uniformsCount = source.getUniformCount();
  for (let i = 0;i < uniformsCount; i++) {
    const name = source.getUniformName(i);
    const value = uniforms[name];
    if (value === undefined) {
      throw new Error(`The runtime effect has the uniform value "${name}" declared, but it is missing from the uniforms property of the Runtime effect.`);
    }
    if (builder === undefined) {
      processValue(result, value);
    } else {
      const uniformValue = [];
      processValue(uniformValue, value);
      builder.setUniform(name, uniformValue);
      result.push(...uniformValue);
    }
  }
  return result;
};
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Image/Image.ts
var FilterMode;
((FilterMode) => {
  FilterMode[FilterMode["Nearest"] = 0] = "Nearest";
  FilterMode[FilterMode["Linear"] = 1] = "Linear";
})(FilterMode ||= {});
var MipmapMode;
((MipmapMode) => {
  MipmapMode[MipmapMode["None"] = 0] = "None";
  MipmapMode[MipmapMode["Nearest"] = 1] = "Nearest";
  MipmapMode[MipmapMode["Linear"] = 2] = "Linear";
})(MipmapMode ||= {});
var ImageFormat;
((ImageFormat) => {
  ImageFormat[ImageFormat["JPEG"] = 3] = "JPEG";
  ImageFormat[ImageFormat["PNG"] = 4] = "PNG";
  ImageFormat[ImageFormat["WEBP"] = 6] = "WEBP";
})(ImageFormat ||= {});
var isCubicSampling = (sampling) => {
  "worklet";
  return "B" in sampling && "C" in sampling;
};
var MitchellCubicSampling = { B: 1 / 3, C: 1 / 3 };
var CatmullRomCubicSampling = { B: 0, C: 1 / 2 };
var CubicSampling = { B: 0, C: 0 };
var MakeCubic = (B, C) => ({ B, C });
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Image/ImageFactory.ts
var AlphaType;
((AlphaType) => {
  AlphaType[AlphaType["Unknown"] = 0] = "Unknown";
  AlphaType[AlphaType["Opaque"] = 1] = "Opaque";
  AlphaType[AlphaType["Premul"] = 2] = "Premul";
  AlphaType[AlphaType["Unpremul"] = 3] = "Unpremul";
})(AlphaType ||= {});
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Image/ColorType.ts
var ColorType;
((ColorType) => {
  ColorType[ColorType["Unknown"] = 0] = "Unknown";
  ColorType[ColorType["Alpha_8"] = 1] = "Alpha_8";
  ColorType[ColorType["RGB_565"] = 2] = "RGB_565";
  ColorType[ColorType["ARGB_4444"] = 3] = "ARGB_4444";
  ColorType[ColorType["RGBA_8888"] = 4] = "RGBA_8888";
  ColorType[ColorType["RGB_888x"] = 5] = "RGB_888x";
  ColorType[ColorType["BGRA_8888"] = 6] = "BGRA_8888";
  ColorType[ColorType["RGBA_1010102"] = 7] = "RGBA_1010102";
  ColorType[ColorType["BGRA_1010102"] = 8] = "BGRA_1010102";
  ColorType[ColorType["RGB_101010x"] = 9] = "RGB_101010x";
  ColorType[ColorType["BGR_101010x"] = 10] = "BGR_101010x";
  ColorType[ColorType["BGR_101010x_XR"] = 11] = "BGR_101010x_XR";
  ColorType[ColorType["BGRA_10101010_XR"] = 12] = "BGRA_10101010_XR";
  ColorType[ColorType["RGBA_10x6"] = 13] = "RGBA_10x6";
  ColorType[ColorType["Gray_8"] = 14] = "Gray_8";
  ColorType[ColorType["RGBA_F16Norm"] = 15] = "RGBA_F16Norm";
  ColorType[ColorType["RGBA_F16"] = 16] = "RGBA_F16";
  ColorType[ColorType["RGB_F16F16F16x"] = 17] = "RGB_F16F16F16x";
  ColorType[ColorType["RGBA_F32"] = 18] = "RGBA_F32";
})(ColorType ||= {});
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/ColorFilter/ColorFilter.ts
var isColorFilter = (obj) => obj !== null && obj.__typename__ === "ColorFilter";
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/ImageFilter/ImageFilter.ts
var TileMode;
((TileMode) => {
  TileMode[TileMode["Clamp"] = 0] = "Clamp";
  TileMode[TileMode["Repeat"] = 1] = "Repeat";
  TileMode[TileMode["Mirror"] = 2] = "Mirror";
  TileMode[TileMode["Decal"] = 3] = "Decal";
})(TileMode ||= {});
var isImageFilter = (obj) => obj !== null && obj.__typename__ === "ImageFilter";
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/ImageFilter/ImageFilterFactory.ts
var ColorChannel;
((ColorChannel) => {
  ColorChannel[ColorChannel["R"] = 0] = "R";
  ColorChannel[ColorChannel["G"] = 1] = "G";
  ColorChannel[ColorChannel["B"] = 2] = "B";
  ColorChannel[ColorChannel["A"] = 3] = "A";
})(ColorChannel ||= {});
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Font/Font.ts
var fontStyle = (weight, width, slant) => ({ weight, width, slant });
var FontWeight;
((FontWeight) => {
  FontWeight[FontWeight["Invisible"] = 0] = "Invisible";
  FontWeight[FontWeight["Thin"] = 100] = "Thin";
  FontWeight[FontWeight["ExtraLight"] = 200] = "ExtraLight";
  FontWeight[FontWeight["Light"] = 300] = "Light";
  FontWeight[FontWeight["Normal"] = 400] = "Normal";
  FontWeight[FontWeight["Medium"] = 500] = "Medium";
  FontWeight[FontWeight["SemiBold"] = 600] = "SemiBold";
  FontWeight[FontWeight["Bold"] = 700] = "Bold";
  FontWeight[FontWeight["ExtraBold"] = 800] = "ExtraBold";
  FontWeight[FontWeight["Black"] = 900] = "Black";
  FontWeight[FontWeight["ExtraBlack"] = 1000] = "ExtraBlack";
})(FontWeight ||= {});
var FontWidth;
((FontWidth) => {
  FontWidth[FontWidth["UltraCondensed"] = 1] = "UltraCondensed";
  FontWidth[FontWidth["ExtraCondensed"] = 2] = "ExtraCondensed";
  FontWidth[FontWidth["Condensed"] = 3] = "Condensed";
  FontWidth[FontWidth["SemiCondensed"] = 4] = "SemiCondensed";
  FontWidth[FontWidth["Normal"] = 5] = "Normal";
  FontWidth[FontWidth["SemiExpanded"] = 6] = "SemiExpanded";
  FontWidth[FontWidth["Expanded"] = 7] = "Expanded";
  FontWidth[FontWidth["ExtraExpanded"] = 8] = "ExtraExpanded";
  FontWidth[FontWidth["UltraExpanded"] = 9] = "UltraExpanded";
})(FontWidth ||= {});
var FontSlant;
((FontSlant) => {
  FontSlant[FontSlant["Upright"] = 0] = "Upright";
  FontSlant[FontSlant["Italic"] = 1] = "Italic";
  FontSlant[FontSlant["Oblique"] = 2] = "Oblique";
})(FontSlant ||= {});
var FontEdging;
((FontEdging) => {
  FontEdging[FontEdging["Alias"] = 0] = "Alias";
  FontEdging[FontEdging["AntiAlias"] = 1] = "AntiAlias";
  FontEdging[FontEdging["SubpixelAntiAlias"] = 2] = "SubpixelAntiAlias";
})(FontEdging ||= {});
var FontHinting;
((FontHinting) => {
  FontHinting[FontHinting["None"] = 0] = "None";
  FontHinting[FontHinting["Slight"] = 1] = "Slight";
  FontHinting[FontHinting["Normal"] = 2] = "Normal";
  FontHinting[FontHinting["Full"] = 3] = "Full";
})(FontHinting ||= {});
var FontStyle = {
  Normal: fontStyle(400 /* Normal */, 5 /* Normal */, 0 /* Upright */),
  Bold: fontStyle(700 /* Bold */, 5 /* Normal */, 0 /* Upright */),
  Italic: fontStyle(400 /* Normal */, 5 /* Normal */, 1 /* Italic */),
  BoldItalic: fontStyle(700 /* Bold */, 5 /* Normal */, 1 /* Italic */)
};
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Paint/Paint.ts
var PaintStyle;
((PaintStyle) => {
  PaintStyle[PaintStyle["Fill"] = 0] = "Fill";
  PaintStyle[PaintStyle["Stroke"] = 1] = "Stroke";
})(PaintStyle ||= {});
var StrokeCap;
((StrokeCap) => {
  StrokeCap[StrokeCap["Butt"] = 0] = "Butt";
  StrokeCap[StrokeCap["Round"] = 1] = "Round";
  StrokeCap[StrokeCap["Square"] = 2] = "Square";
})(StrokeCap ||= {});
var StrokeJoin;
((StrokeJoin) => {
  StrokeJoin[StrokeJoin["Miter"] = 0] = "Miter";
  StrokeJoin[StrokeJoin["Round"] = 1] = "Round";
  StrokeJoin[StrokeJoin["Bevel"] = 2] = "Bevel";
})(StrokeJoin ||= {});
var isPaint = (obj) => obj !== null && obj.__typename__ === "Paint";
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Paint/BlendMode.ts
var BlendMode;
((BlendMode) => {
  BlendMode[BlendMode["Clear"] = 0] = "Clear";
  BlendMode[BlendMode["Src"] = 1] = "Src";
  BlendMode[BlendMode["Dst"] = 2] = "Dst";
  BlendMode[BlendMode["SrcOver"] = 3] = "SrcOver";
  BlendMode[BlendMode["DstOver"] = 4] = "DstOver";
  BlendMode[BlendMode["SrcIn"] = 5] = "SrcIn";
  BlendMode[BlendMode["DstIn"] = 6] = "DstIn";
  BlendMode[BlendMode["SrcOut"] = 7] = "SrcOut";
  BlendMode[BlendMode["DstOut"] = 8] = "DstOut";
  BlendMode[BlendMode["SrcATop"] = 9] = "SrcATop";
  BlendMode[BlendMode["DstATop"] = 10] = "DstATop";
  BlendMode[BlendMode["Xor"] = 11] = "Xor";
  BlendMode[BlendMode["Plus"] = 12] = "Plus";
  BlendMode[BlendMode["Modulate"] = 13] = "Modulate";
  BlendMode[BlendMode["Screen"] = 14] = "Screen";
  BlendMode[BlendMode["Overlay"] = 15] = "Overlay";
  BlendMode[BlendMode["Darken"] = 16] = "Darken";
  BlendMode[BlendMode["Lighten"] = 17] = "Lighten";
  BlendMode[BlendMode["ColorDodge"] = 18] = "ColorDodge";
  BlendMode[BlendMode["ColorBurn"] = 19] = "ColorBurn";
  BlendMode[BlendMode["HardLight"] = 20] = "HardLight";
  BlendMode[BlendMode["SoftLight"] = 21] = "SoftLight";
  BlendMode[BlendMode["Difference"] = 22] = "Difference";
  BlendMode[BlendMode["Exclusion"] = 23] = "Exclusion";
  BlendMode[BlendMode["Multiply"] = 24] = "Multiply";
  BlendMode[BlendMode["Hue"] = 25] = "Hue";
  BlendMode[BlendMode["Saturation"] = 26] = "Saturation";
  BlendMode[BlendMode["Color"] = 27] = "Color";
  BlendMode[BlendMode["Luminosity"] = 28] = "Luminosity";
  BlendMode[BlendMode["PlusDarker"] = 1001] = "PlusDarker";
  BlendMode[BlendMode["PlusLighter"] = 1002] = "PlusLighter";
})(BlendMode ||= {});
//!< r = 0
//!< r = s
//!< r = d
//!< r = s + (1-sa)*d
//!< r = d + (1-da)*s
//!< r = s * da
//!< r = d * sa
//!< r = s * (1-da)
//!< r = d * (1-sa)
//!< r = s*da + d*(1-sa)
//!< r = d*sa + s*(1-da)
//!< r = s*(1-da) + d*(1-sa)
//!< r = min(s + d, 1)
//!< r = s*d
//!< r = s + d - s*d
//!< multiply or screen, depending on destination
//!< rc = s + d - max(s*da, d*sa), ra = kSrcOver
//!< rc = s + d - min(s*da, d*sa), ra = kSrcOver
//!< brighten destination to reflect source
//!< darken destination to reflect source
//!< multiply or screen, depending on source
//!< lighten or darken, depending on source
//!< rc = s + d - 2*(min(s*da, d*sa)), ra = kSrcOver
//!< rc = s + d - two(s*d), ra = kSrcOver
//!< r = s*(1-da) + d*(1-sa) + s*d
//!< hue of source with saturation and luminosity of destination
//!< saturation of source with hue and luminosity of
//!< destination
//!< hue and saturation of source with luminosity of destination
//!< luminosity of source with hue and saturation of
//!< rc = max(0, 1 - ((1-dst) + (1-src))), similar to iOS kCGBlendModePlusDarker
//!< rc = min(1, dst + src), similar to iOS kCGBlendModePlusLighter
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Path/Path.ts
var FillType;
((FillType) => {
  FillType[FillType["Winding"] = 0] = "Winding";
  FillType[FillType["EvenOdd"] = 1] = "EvenOdd";
  FillType[FillType["InverseWinding"] = 2] = "InverseWinding";
  FillType[FillType["InverseEvenOdd"] = 3] = "InverseEvenOdd";
})(FillType ||= {});
var PathOp;
((PathOp) => {
  PathOp[PathOp["Difference"] = 0] = "Difference";
  PathOp[PathOp["Intersect"] = 1] = "Intersect";
  PathOp[PathOp["Union"] = 2] = "Union";
  PathOp[PathOp["XOR"] = 3] = "XOR";
  PathOp[PathOp["ReverseDifference"] = 4] = "ReverseDifference";
})(PathOp ||= {});
//!< subtract the op path from the first path
//!< intersect the two paths
//!< union (inclusive-or) the two paths
//!< exclusive-or the two paths
var PathVerb;
((PathVerb) => {
  PathVerb[PathVerb["Move"] = 0] = "Move";
  PathVerb[PathVerb["Line"] = 1] = "Line";
  PathVerb[PathVerb["Quad"] = 2] = "Quad";
  PathVerb[PathVerb["Conic"] = 3] = "Conic";
  PathVerb[PathVerb["Cubic"] = 4] = "Cubic";
  PathVerb[PathVerb["Close"] = 5] = "Close";
})(PathVerb ||= {});
var isPath = (obj) => {
  "worklet";
  return obj !== null && obj.__typename__ === "Path";
};
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Canvas.ts
var ClipOp;
((ClipOp) => {
  ClipOp[ClipOp["Difference"] = 0] = "Difference";
  ClipOp[ClipOp["Intersect"] = 1] = "Intersect";
})(ClipOp ||= {});
var SaveLayerFlag;
((SaveLayerFlag) => {
  SaveLayerFlag[SaveLayerFlag["SaveLayerInitWithPrevious"] = 4] = "SaveLayerInitWithPrevious";
  SaveLayerFlag[SaveLayerFlag["SaveLayerF16ColorType"] = 16] = "SaveLayerF16ColorType";
})(SaveLayerFlag ||= {});
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/MaskFilter.ts
var BlurStyle;
((BlurStyle) => {
  BlurStyle[BlurStyle["Normal"] = 0] = "Normal";
  BlurStyle[BlurStyle["Solid"] = 1] = "Solid";
  BlurStyle[BlurStyle["Outer"] = 2] = "Outer";
  BlurStyle[BlurStyle["Inner"] = 3] = "Inner";
})(BlurStyle ||= {});
//!< fuzzy inside and outside
//!< solid inside, fuzzy outside
//!< nothing inside, fuzzy outside
//!< fuzzy inside, nothing outside
var isMaskFilter = (obj) => obj !== null && obj.__typename__ === "MaskFilter";
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Matrix4.ts
var exhaustiveCheck = (a) => {
  "worklet";
  throw new Error(`Unexhaustive handling for ${a}`);
};
var Matrix4 = () => {
  "worklet";
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
};
var translate = (x, y, z = 0) => {
  "worklet";
  return [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
};
var perspective = (p) => {
  "worklet";
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -1 / p, 1];
};
var normalizeVec = (vec) => {
  "worklet";
  const [x, y, z] = vec;
  const length = Math.sqrt(x * x + y * y + z * z);
  if (length === 0) {
    return [0, 0, 0];
  }
  return [x / length, y / length, z / length];
};
var rotatedUnitSinCos = (axisVec, sinAngle, cosAngle) => {
  "worklet";
  const x = axisVec[0];
  const y = axisVec[1];
  const z = axisVec[2];
  const c = cosAngle;
  const s = sinAngle;
  const t = 1 - c;
  return [
    t * x * x + c,
    t * x * y - s * z,
    t * x * z + s * y,
    0,
    t * x * y + s * z,
    t * y * y + c,
    t * y * z - s * x,
    0,
    t * x * z - s * y,
    t * y * z + s * x,
    t * z * z + c,
    0,
    0,
    0,
    0,
    1
  ];
};
var matrixVecMul4 = (m, v) => {
  "worklet";
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2] + m[3] * v[3],
    m[4] * v[0] + m[5] * v[1] + m[6] * v[2] + m[7] * v[3],
    m[8] * v[0] + m[9] * v[1] + m[10] * v[2] + m[11] * v[3],
    m[12] * v[0] + m[13] * v[1] + m[14] * v[2] + m[15] * v[3]
  ];
};
var mapPoint3d = (m, v) => {
  "worklet";
  const r = matrixVecMul4(m, [...v, 1]);
  return [r[0] / r[3], r[1] / r[3], r[2] / r[3]];
};
var multiply4 = (a, b) => {
  "worklet";
  const result = new Array(16).fill(0);
  for (let i = 0;i < 4; i++) {
    for (let j = 0;j < 4; j++) {
      result[i * 4 + j] = a[i * 4] * b[j] + a[i * 4 + 1] * b[j + 4] + a[i * 4 + 2] * b[j + 8] + a[i * 4 + 3] * b[j + 12];
    }
  }
  return result;
};
var skewX = (angle) => {
  "worklet";
  return [1, Math.tan(angle), 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
};
var skewY = (angle) => {
  "worklet";
  return [1, 0, 0, 0, Math.tan(angle), 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
};
var toMatrix3 = (m) => {
  "worklet";
  return [m[0], m[1], m[3], m[4], m[5], m[7], m[12], m[13], m[15]];
};
var rotate = (axis, value) => {
  "worklet";
  return rotatedUnitSinCos(normalizeVec(axis), Math.sin(value), Math.cos(value));
};
var pivot = (m, p) => {
  "worklet";
  return multiply4(translate(p.x, p.y), multiply4(m, translate(-p.x, -p.y)));
};
var scale = (sx, sy, sz = 1, p) => {
  "worklet";
  const m4 = [sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, 0, 0, 0, 1];
  if (p) {
    return pivot(m4, p);
  }
  return m4;
};
var rotateAxis = (axis, angle, p) => {
  "worklet";
  const result = rotate(axis, angle);
  if (p) {
    return pivot(result, p);
  }
  return result;
};
var rotateZ = (value, p) => {
  "worklet";
  return rotateAxis([0, 0, 1], value, p);
};
var rotateX = (value, p) => {
  "worklet";
  return rotateAxis([1, 0, 0], value, p);
};
var rotateY = (value, p) => {
  "worklet";
  return rotateAxis([0, 1, 0], value, p);
};
var processTransform3d = (transforms) => {
  "worklet";
  return transforms.reduce((acc, val) => {
    const key = Object.keys(val)[0];
    const transform = val;
    if (key === "translateX") {
      const value = transform[key];
      return multiply4(acc, translate(value, 0, 0));
    }
    if (key === "translate") {
      const [x, y, z = 0] = transform[key];
      return multiply4(acc, translate(x, y, z));
    }
    if (key === "translateY") {
      const value = transform[key];
      return multiply4(acc, translate(0, value, 0));
    }
    if (key === "translateZ") {
      const value = transform[key];
      return multiply4(acc, translate(0, 0, value));
    }
    if (key === "scale") {
      const value = transform[key];
      return multiply4(acc, scale(value, value, 1));
    }
    if (key === "scaleX") {
      const value = transform[key];
      return multiply4(acc, scale(value, 1, 1));
    }
    if (key === "scaleY") {
      const value = transform[key];
      return multiply4(acc, scale(1, value, 1));
    }
    if (key === "skewX") {
      const value = transform[key];
      return multiply4(acc, skewX(value));
    }
    if (key === "skewY") {
      const value = transform[key];
      return multiply4(acc, skewY(value));
    }
    if (key === "rotateX") {
      const value = transform[key];
      return multiply4(acc, rotate([1, 0, 0], value));
    }
    if (key === "rotateY") {
      const value = transform[key];
      return multiply4(acc, rotate([0, 1, 0], value));
    }
    if (key === "perspective") {
      const value = transform[key];
      return multiply4(acc, perspective(value));
    }
    if (key === "rotate" || key === "rotateZ") {
      const value = transform[key];
      return multiply4(acc, rotate([0, 0, 1], value));
    }
    if (key === "matrix") {
      const value = transform[key];
      return multiply4(acc, value);
    }
    return exhaustiveCheck(key);
  }, Matrix4());
};
var convertToColumnMajor = (rowMajorMatrix) => {
  "worklet";
  const colMajorMatrix = new Array(16);
  const size = 4;
  for (let row = 0;row < size; row++) {
    for (let col = 0;col < size; col++) {
      colMajorMatrix[col * size + row] = rowMajorMatrix[row * size + col];
    }
  }
  return colMajorMatrix;
};
var convertToColumnMajor3 = (rowMajorMatrix) => {
  "worklet";
  const colMajorMatrix = new Array(9);
  const size = 3;
  for (let row = 0;row < size; row++) {
    for (let col = 0;col < size; col++) {
      colMajorMatrix[col * size + row] = rowMajorMatrix[row * size + col];
    }
  }
  return colMajorMatrix;
};
var convertToAffineMatrix = (m4) => {
  "worklet";
  const a = m4[0];
  const b = m4[1];
  const c = m4[4];
  const d = m4[5];
  const tx = m4[12];
  const ty = m4[13];
  return [a, b, c, d, tx, ty];
};
var det3x3 = (a00, a01, a02, a10, a11, a12, a20, a21, a22) => {
  "worklet";
  return a00 * (a11 * a22 - a12 * a21) + a01 * (a12 * a20 - a10 * a22) + a02 * (a10 * a21 - a11 * a20);
};
var invert4 = (m) => {
  "worklet";
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
  const b00 = det3x3(a11, a12, a13, a21, a22, a23, a31, a32, a33);
  const b01 = -det3x3(a10, a12, a13, a20, a22, a23, a30, a32, a33);
  const b02 = det3x3(a10, a11, a13, a20, a21, a23, a30, a31, a33);
  const b03 = -det3x3(a10, a11, a12, a20, a21, a22, a30, a31, a32);
  const b10 = -det3x3(a01, a02, a03, a21, a22, a23, a31, a32, a33);
  const b11 = det3x3(a00, a02, a03, a20, a22, a23, a30, a32, a33);
  const b12 = -det3x3(a00, a01, a03, a20, a21, a23, a30, a31, a33);
  const b13 = det3x3(a00, a01, a02, a20, a21, a22, a30, a31, a32);
  const b20 = det3x3(a01, a02, a03, a11, a12, a13, a31, a32, a33);
  const b21 = -det3x3(a00, a02, a03, a10, a12, a13, a30, a32, a33);
  const b22 = det3x3(a00, a01, a03, a10, a11, a13, a30, a31, a33);
  const b23 = -det3x3(a00, a01, a02, a10, a11, a12, a30, a31, a32);
  const b30 = -det3x3(a01, a02, a03, a11, a12, a13, a21, a22, a23);
  const b31 = det3x3(a00, a02, a03, a10, a12, a13, a20, a22, a23);
  const b32 = -det3x3(a00, a01, a03, a10, a11, a13, a20, a21, a23);
  const b33 = det3x3(a00, a01, a02, a10, a11, a12, a20, a21, a22);
  const det = a00 * b00 + a01 * b01 + a02 * b02 + a03 * b03;
  if (Math.abs(det) < 0.00000001) {
    return Matrix4();
  }
  const invDet = 1 / det;
  return [
    b00 * invDet,
    b10 * invDet,
    b20 * invDet,
    b30 * invDet,
    b01 * invDet,
    b11 * invDet,
    b21 * invDet,
    b31 * invDet,
    b02 * invDet,
    b12 * invDet,
    b22 * invDet,
    b32 * invDet,
    b03 * invDet,
    b13 * invDet,
    b23 * invDet,
    b33 * invDet
  ];
};
var vecSub = (a, b) => {
  "worklet";
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
};
var vecCross = (a, b) => {
  "worklet";
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
};
var lookat = (eyeVec, centerVec, upVec) => {
  "worklet";
  const f = normalizeVec(vecSub(centerVec, eyeVec));
  const u = normalizeVec(upVec);
  const s = normalizeVec(vecCross(f, u));
  const uf = vecCross(s, f);
  const m = [
    s[0],
    uf[0],
    -f[0],
    eyeVec[0],
    s[1],
    uf[1],
    -f[1],
    eyeVec[1],
    s[2],
    uf[2],
    -f[2],
    eyeVec[2],
    0,
    0,
    0,
    1
  ];
  return invert4(m);
};
var perspectiveMatrix = (near, far, angle) => {
  "worklet";
  const dInv = 1 / (far - near);
  const halfAngle = angle / 2;
  const cot = Math.cos(halfAngle) / Math.sin(halfAngle);
  return [
    cot,
    0,
    0,
    0,
    0,
    cot,
    0,
    0,
    0,
    0,
    (far + near) * dInv,
    2 * far * near * dInv,
    0,
    0,
    -1,
    1
  ];
};
var setupCamera = (area, zscale, cam) => {
  "worklet";
  const camera = lookat(cam.eye, cam.coa, cam.up);
  const p = perspectiveMatrix(cam.near, cam.far, cam.angle);
  const center = [(area[0] + area[2]) / 2, (area[1] + area[3]) / 2, 0];
  const viewScale = [
    (area[2] - area[0]) / 2,
    (area[3] - area[1]) / 2,
    zscale
  ];
  const viewport = multiply4(translate(center[0], center[1], center[2]), scale(viewScale[0], viewScale[1], viewScale[2]));
  return multiply4(multiply4(viewport, p), multiply4(camera, invert4(viewport)));
};

// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Matrix.ts
var isMatrix = (obj) => obj !== null && obj.__typename__ === "Matrix";
var processTransform = (m, transforms) => {
  "worklet";
  const m3 = processTransform3d(transforms);
  m.concat(m3);
  return m;
};
var toDegrees = (rad) => {
  return rad * 180 / Math.PI;
};
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/PathEffect.ts
var isPathEffect = (obj) => obj !== null && obj.__typename__ === "PathEffect";
var Path1DEffectStyle;
((Path1DEffectStyle) => {
  Path1DEffectStyle[Path1DEffectStyle["Translate"] = 0] = "Translate";
  Path1DEffectStyle[Path1DEffectStyle["Rotate"] = 1] = "Rotate";
  Path1DEffectStyle[Path1DEffectStyle["Morph"] = 2] = "Morph";
})(Path1DEffectStyle ||= {});
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Point.ts
var PointMode;
((PointMode) => {
  PointMode[PointMode["Points"] = 0] = "Points";
  PointMode[PointMode["Lines"] = 1] = "Lines";
  PointMode[PointMode["Polygon"] = 2] = "Polygon";
})(PointMode ||= {});
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Rect.ts
var isRect = (def) => {
  "worklet";
  if (typeof def === "object" && def !== null) {
    const rect = def;
    return typeof rect.x === "number" && typeof rect.y === "number" && typeof rect.width === "number" && typeof rect.height === "number";
  }
  return false;
};
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/RRect.ts
var isRRect = (def) => {
  "worklet";
  return typeof def === "object" && def !== null && typeof def.rect === "object";
};
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Paragraph/Paragraph.ts
var RectHeightStyle;
((RectHeightStyle) => {
  RectHeightStyle[RectHeightStyle["Tight"] = 0] = "Tight";
  RectHeightStyle[RectHeightStyle["Max"] = 1] = "Max";
  RectHeightStyle[RectHeightStyle["IncludeLineSpacingMiddle"] = 2] = "IncludeLineSpacingMiddle";
  RectHeightStyle[RectHeightStyle["IncludeLineSpacingTop"] = 3] = "IncludeLineSpacingTop";
  RectHeightStyle[RectHeightStyle["IncludeLineSpacingBottom"] = 4] = "IncludeLineSpacingBottom";
  RectHeightStyle[RectHeightStyle["Strut"] = 5] = "Strut";
})(RectHeightStyle ||= {});
var RectWidthStyle;
((RectWidthStyle) => {
  RectWidthStyle[RectWidthStyle["Tight"] = 0] = "Tight";
  RectWidthStyle[RectWidthStyle["Max"] = 1] = "Max";
})(RectWidthStyle ||= {});
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Paragraph/ParagraphBuilder.ts
var PlaceholderAlignment;
((PlaceholderAlignment) => {
  PlaceholderAlignment[PlaceholderAlignment["Baseline"] = 0] = "Baseline";
  PlaceholderAlignment[PlaceholderAlignment["AboveBaseline"] = 1] = "AboveBaseline";
  PlaceholderAlignment[PlaceholderAlignment["BelowBaseline"] = 2] = "BelowBaseline";
  PlaceholderAlignment[PlaceholderAlignment["Top"] = 3] = "Top";
  PlaceholderAlignment[PlaceholderAlignment["Bottom"] = 4] = "Bottom";
  PlaceholderAlignment[PlaceholderAlignment["Middle"] = 5] = "Middle";
})(PlaceholderAlignment ||= {});
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Paragraph/ParagraphStyle.ts
var TextDirection;
((TextDirection) => {
  TextDirection[TextDirection["RTL"] = 0] = "RTL";
  TextDirection[TextDirection["LTR"] = 1] = "LTR";
})(TextDirection ||= {});
var TextAlign;
((TextAlign) => {
  TextAlign[TextAlign["Left"] = 0] = "Left";
  TextAlign[TextAlign["Right"] = 1] = "Right";
  TextAlign[TextAlign["Center"] = 2] = "Center";
  TextAlign[TextAlign["Justify"] = 3] = "Justify";
  TextAlign[TextAlign["Start"] = 4] = "Start";
  TextAlign[TextAlign["End"] = 5] = "End";
})(TextAlign ||= {});
var TextHeightBehavior;
((TextHeightBehavior) => {
  TextHeightBehavior[TextHeightBehavior["All"] = 0] = "All";
  TextHeightBehavior[TextHeightBehavior["DisableFirstAscent"] = 1] = "DisableFirstAscent";
  TextHeightBehavior[TextHeightBehavior["DisableLastDescent"] = 2] = "DisableLastDescent";
  TextHeightBehavior[TextHeightBehavior["DisableAll"] = 3] = "DisableAll";
})(TextHeightBehavior ||= {});
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Paragraph/TextStyle.ts
var TextDecoration;
((TextDecoration) => {
  TextDecoration[TextDecoration["NoDecoration"] = 0] = "NoDecoration";
  TextDecoration[TextDecoration["Underline"] = 1] = "Underline";
  TextDecoration[TextDecoration["Overline"] = 2] = "Overline";
  TextDecoration[TextDecoration["LineThrough"] = 4] = "LineThrough";
})(TextDecoration ||= {});
var TextDecorationStyle;
((TextDecorationStyle) => {
  TextDecorationStyle[TextDecorationStyle["Solid"] = 0] = "Solid";
  TextDecorationStyle[TextDecorationStyle["Double"] = 1] = "Double";
  TextDecorationStyle[TextDecorationStyle["Dotted"] = 2] = "Dotted";
  TextDecorationStyle[TextDecorationStyle["Dashed"] = 3] = "Dashed";
  TextDecorationStyle[TextDecorationStyle["Wavy"] = 4] = "Wavy";
})(TextDecorationStyle ||= {});
var TextBaseline;
((TextBaseline) => {
  TextBaseline[TextBaseline["Alphabetic"] = 0] = "Alphabetic";
  TextBaseline[TextBaseline["Ideographic"] = 1] = "Ideographic";
})(TextBaseline ||= {});
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/NativeBuffer/NativeBufferFactory.ts
class CanvasKitWebGLBuffer {
}
var isNativeBufferAddr = (buffer) => buffer instanceof BigInt;
var isNativeBufferWeb = (buffer) => buffer instanceof HTMLVideoElement || buffer instanceof HTMLCanvasElement || buffer instanceof ImageBitmap || buffer instanceof OffscreenCanvas || typeof VideoFrame !== "undefined" && buffer instanceof VideoFrame || buffer instanceof HTMLImageElement || buffer instanceof SVGImageElement || buffer instanceof CanvasKitWebGLBuffer;
var isNativeBufferNode = (buffer) => buffer instanceof ArrayBuffer;
// vendor/react-native-skia/upstream/packages/skia/src/skia/types/Skottie.ts
var LineBreakType;
((LineBreakType) => {
  LineBreakType[LineBreakType["SoftLineBreak"] = 0] = "SoftLineBreak";
  LineBreakType[LineBreakType["HardtLineBreak"] = 1] = "HardtLineBreak";
})(LineBreakType ||= {});
var VerticalTextAlign;
((VerticalTextAlign) => {
  VerticalTextAlign[VerticalTextAlign["Top"] = 0] = "Top";
  VerticalTextAlign[VerticalTextAlign["TopBaseline"] = 1] = "TopBaseline";
  VerticalTextAlign[VerticalTextAlign["VisualTop"] = 2] = "VisualTop";
  VerticalTextAlign[VerticalTextAlign["VisualCenter"] = 3] = "VisualCenter";
  VerticalTextAlign[VerticalTextAlign["VisualBottom"] = 4] = "VisualBottom";
})(VerticalTextAlign ||= {});
var ResizePolicy;
((ResizePolicy) => {
  ResizePolicy[ResizePolicy["None"] = 0] = "None";
  ResizePolicy[ResizePolicy["ScaleToFit"] = 1] = "ScaleToFit";
  ResizePolicy[ResizePolicy["DownscaleToFit"] = 2] = "DownscaleToFit";
})(ResizePolicy ||= {});
var InputState;
((InputState) => {
  InputState[InputState["Down"] = 0] = "Down";
  InputState[InputState["Up"] = 1] = "Up";
  InputState[InputState["Move"] = 2] = "Move";
  InputState[InputState["Right"] = 3] = "Right";
  InputState[InputState["Left"] = 4] = "Left";
})(InputState ||= {});
var ModifierKey;
((ModifierKey) => {
  ModifierKey[ModifierKey["None"] = 0] = "None";
  ModifierKey[ModifierKey["Shift"] = 1] = "Shift";
  ModifierKey[ModifierKey["Control"] = 2] = "Control";
  ModifierKey[ModifierKey["Option"] = 3] = "Option";
  ModifierKey[ModifierKey["Command"] = 4] = "Command";
  ModifierKey[ModifierKey["FirstPress"] = 5] = "FirstPress";
})(ModifierKey ||= {});
// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkRRect.ts
class JsiSkRRect extends BaseHostObject {
  [Symbol.dispose]() {}
  static fromValue(CanvasKit, rect) {
    if (rect instanceof JsiSkRect) {
      return rect.ref;
    }
    if ("topLeft" in rect && "topRight" in rect && "bottomRight" in rect && "bottomLeft" in rect) {
      return Float32Array.of(rect.rect.x, rect.rect.y, rect.rect.x + rect.rect.width, rect.rect.y + rect.rect.height, rect.topLeft.x, rect.topLeft.y, rect.topRight.x, rect.topRight.y, rect.bottomRight.x, rect.bottomRight.y, rect.bottomLeft.x, rect.bottomLeft.y);
    }
    return CanvasKit.RRectXY(JsiSkRect.fromValue(CanvasKit, rect.rect), rect.rx, rect.ry);
  }
  constructor(CanvasKit, rect, rx, ry) {
    if (rx === Infinity || ry === Infinity) {
      rx = ry = 0;
    }
    if (rect.width < rx + rx || rect.height < ry + ry) {
      const scale = Math.min(rect.width / (rx + rx), rect.height / (ry + ry));
      rx *= scale;
      ry *= scale;
    }
    const ref = CanvasKit.RRectXY(JsiSkRect.fromValue(CanvasKit, rect), rx, ry);
    super(CanvasKit, ref, "RRect");
  }
  get rx() {
    return this.ref[4];
  }
  get ry() {
    return this.ref[5];
  }
  get rect() {
    return new JsiSkRect(this.CanvasKit, Float32Array.of(this.ref[0], this.ref[1], this.ref[2], this.ref[3]));
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkMatrix.ts
var isMatrixHostObject = (obj) => !Array.isArray(obj);

class JsiSkMatrix extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "Matrix");
  }
  preMultiply(matrix) {
    this.ref.set(this.CanvasKit.Matrix.multiply(this.ref, matrix));
  }
  postMultiply(matrix) {
    this.ref.set(this.CanvasKit.Matrix.multiply(matrix, this.ref));
  }
  concat(matrix) {
    this.preMultiply(isMatrixHostObject(matrix) ? JsiSkMatrix.fromValue(matrix) : matrix.length === 16 ? toMatrix3(matrix) : [...matrix]);
    return this;
  }
  translate(x, y) {
    this.preMultiply(this.CanvasKit.Matrix.translated(x, y));
    return this;
  }
  postTranslate(x, y) {
    this.postMultiply(this.CanvasKit.Matrix.translated(x, y));
    return this;
  }
  scale(x, y) {
    this.preMultiply(this.CanvasKit.Matrix.scaled(x, y ?? x));
    return this;
  }
  postScale(x, y) {
    this.postMultiply(this.CanvasKit.Matrix.scaled(x, y ?? x));
    return this;
  }
  skew(x, y) {
    this.preMultiply(this.CanvasKit.Matrix.skewed(x, y));
    return this;
  }
  postSkew(x, y) {
    this.postMultiply(this.CanvasKit.Matrix.skewed(x, y));
    return this;
  }
  rotate(value) {
    this.preMultiply(this.CanvasKit.Matrix.rotated(value));
    return this;
  }
  postRotate(value) {
    this.postMultiply(this.CanvasKit.Matrix.rotated(value));
    return this;
  }
  identity() {
    this.ref.set(this.CanvasKit.Matrix.identity());
    return this;
  }
  get() {
    return Array.from(this.ref);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkImage.ts
var toBase64String = (bytes) => {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  } else {
    var CHUNK_SIZE = 32768;
    var index = 0;
    var { length } = bytes;
    var result = "";
    var slice;
    while (index < length) {
      slice = bytes.slice(index, Math.min(index + CHUNK_SIZE, length));
      result += String.fromCharCode.apply(null, slice);
      index += CHUNK_SIZE;
    }
    return btoa(result);
  }
};

class JsiSkImage extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "Image");
  }
  height() {
    return this.ref.height();
  }
  width() {
    return this.ref.width();
  }
  getImageInfo() {
    const info = this.ref.getImageInfo();
    return {
      width: info.width,
      height: info.height,
      colorType: info.colorType.value,
      alphaType: info.alphaType.value
    };
  }
  makeShaderOptions(tx, ty, fm, mm, localMatrix) {
    return new JsiSkShader(this.CanvasKit, this.ref.makeShaderOptions(getEnum(this.CanvasKit, "TileMode", tx), getEnum(this.CanvasKit, "TileMode", ty), getEnum(this.CanvasKit, "FilterMode", fm), getEnum(this.CanvasKit, "MipmapMode", mm), localMatrix ? JsiSkMatrix.fromValue(localMatrix) : undefined));
  }
  makeShaderCubic(tx, ty, B, C, localMatrix) {
    return new JsiSkShader(this.CanvasKit, this.ref.makeShaderCubic(getEnum(this.CanvasKit, "TileMode", tx), getEnum(this.CanvasKit, "TileMode", ty), B, C, localMatrix ? JsiSkMatrix.fromValue(localMatrix) : undefined));
  }
  encodeToBytes(fmt, quality) {
    let result;
    if (fmt !== undefined && quality !== undefined) {
      result = this.ref.encodeToBytes(getEnum(this.CanvasKit, "ImageFormat", fmt), Math.max(quality, 1));
    } else if (fmt !== undefined) {
      result = this.ref.encodeToBytes(getEnum(this.CanvasKit, "ImageFormat", fmt));
    } else {
      result = this.ref.encodeToBytes();
    }
    if (!result) {
      throw new Error("encodeToBytes failed");
    }
    return result;
  }
  encodeToBase64(fmt, quality) {
    const bytes = this.encodeToBytes(fmt, quality);
    return toBase64String(bytes);
  }
  readPixels(srcX, srcY, imageInfo) {
    const info = this.getImageInfo();
    const pxInfo = {
      colorSpace: this.CanvasKit.ColorSpace.SRGB,
      width: imageInfo?.width ?? info.width,
      height: imageInfo?.height ?? info.height,
      alphaType: getEnum(this.CanvasKit, "AlphaType", (imageInfo ?? info).alphaType),
      colorType: getEnum(this.CanvasKit, "ColorType", (imageInfo ?? info).colorType)
    };
    return this.ref.readPixels(srcX ?? 0, srcY ?? 0, pxInfo);
  }
  makeNonTextureImage() {
    const partialInfo = this.ref.getImageInfo();
    const colorSpace = this.ref.getColorSpace();
    const info = {
      ...partialInfo,
      colorSpace
    };
    const pixels = this.ref.readPixels(0, 0, info);
    if (!pixels) {
      throw new Error("Could not read pixels from image");
    }
    const img = this.CanvasKit.MakeImage(info, pixels, info.width * 4);
    if (!img) {
      throw new Error("Could not create image from bytes");
    }
    return new JsiSkImage(this.CanvasKit, img);
  }
  getNativeTextureUnstable() {
    console.warn("getBackendTexture is not implemented on Web");
    return null;
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkVertices.ts
class JsiSkVertices extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "Vertices");
  }
  bounds() {
    return new JsiSkRect(this.CanvasKit, this.ref.bounds());
  }
  uniqueID() {
    return this.ref.uniqueID();
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkPath.ts
var CommandCount = {
  [0 /* Move */]: 3,
  [1 /* Line */]: 3,
  [2 /* Quad */]: 5,
  [3 /* Conic */]: 6,
  [4 /* Cubic */]: 7,
  [5 /* Close */]: 1
};
var shownDeprecationWarnings = new Set;
var warnDeprecatedPathMethod = (methodName, suggestion) => {
  if (shownDeprecationWarnings.has(methodName)) {
    return;
  }
  shownDeprecationWarnings.add(methodName);
  console.warn(`[react-native-skia] SkPath.${methodName}() is deprecated and will be removed in a future release. ${suggestion} See migration guide: https://shopify.github.io/react-native-skia/docs/shapes/path-migration`);
};
var toMatrix3x3 = (m) => {
  let matrix = m instanceof JsiSkMatrix ? Array.from(JsiSkMatrix.fromValue(m)) : m;
  if (matrix.length === 16) {
    matrix = [
      matrix[0],
      matrix[1],
      matrix[3],
      matrix[4],
      matrix[5],
      matrix[7],
      matrix[12],
      matrix[13],
      matrix[15]
    ];
  } else if (matrix.length !== 9) {
    throw new Error(`Invalid matrix length: ${matrix.length}`);
  }
  return matrix;
};

class JsiSkPath extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "Path");
  }
  asPath() {
    return this.ref.snapshot();
  }
  static pathFromValue(value) {
    return JsiSkPath.fromValue(value).snapshot();
  }
  addPath(src, matrix, extend = false) {
    warnDeprecatedPathMethod("addPath", "Use Skia.PathBuilder.Make().addPath() instead.");
    const srcBuilder = JsiSkPath.fromValue(src);
    const srcPath = srcBuilder.snapshot();
    const args = [
      srcPath,
      ...matrix ? JsiSkMatrix.fromValue(matrix) : [],
      extend
    ];
    this.ref.addPath(...args);
    srcPath.delete();
    return this;
  }
  addArc(oval, startAngleInDegrees, sweepAngleInDegrees) {
    warnDeprecatedPathMethod("addArc", "Use Skia.PathBuilder.Make().addArc() instead.");
    this.ref.addArc(JsiSkRect.fromValue(this.CanvasKit, oval), startAngleInDegrees, sweepAngleInDegrees);
    return this;
  }
  addOval(oval, isCCW, startIndex) {
    warnDeprecatedPathMethod("addOval", "Use Skia.Path.Oval() or Skia.PathBuilder.Make().addOval() instead.");
    this.ref.addOval(JsiSkRect.fromValue(this.CanvasKit, oval), isCCW, startIndex);
    return this;
  }
  addPoly(points, close) {
    warnDeprecatedPathMethod("addPoly", "Use Skia.Path.Polygon() or Skia.PathBuilder.Make().addPoly() instead.");
    this.ref.addPolygon(points.map((p) => Array.from(JsiSkPoint.fromValue(p))).flat(), close);
    return this;
  }
  addRect(rect, isCCW) {
    warnDeprecatedPathMethod("addRect", "Use Skia.Path.Rect() or Skia.PathBuilder.Make().addRect() instead.");
    this.ref.addRect(JsiSkRect.fromValue(this.CanvasKit, rect), isCCW);
    return this;
  }
  addRRect(rrect, isCCW) {
    warnDeprecatedPathMethod("addRRect", "Use Skia.Path.RRect() or Skia.PathBuilder.Make().addRRect() instead.");
    this.ref.addRRect(JsiSkRRect.fromValue(this.CanvasKit, rrect), isCCW);
    return this;
  }
  addCircle(x, y, r) {
    warnDeprecatedPathMethod("addCircle", "Use Skia.Path.Circle() or Skia.PathBuilder.Make().addCircle() instead.");
    this.ref.addCircle(x, y, r);
    return this;
  }
  moveTo(x, y) {
    warnDeprecatedPathMethod("moveTo", "Use Skia.PathBuilder.Make().moveTo() instead.");
    this.ref.moveTo(x, y);
    return this;
  }
  rMoveTo(x, y) {
    warnDeprecatedPathMethod("rMoveTo", "Use Skia.PathBuilder.Make().rMoveTo() instead.");
    this.ref.rMoveTo(x, y);
    return this;
  }
  lineTo(x, y) {
    warnDeprecatedPathMethod("lineTo", "Use Skia.PathBuilder.Make().lineTo() instead.");
    this.ref.lineTo(x, y);
    return this;
  }
  rLineTo(x, y) {
    warnDeprecatedPathMethod("rLineTo", "Use Skia.PathBuilder.Make().rLineTo() instead.");
    this.ref.rLineTo(x, y);
    return this;
  }
  quadTo(x1, y1, x2, y2) {
    warnDeprecatedPathMethod("quadTo", "Use Skia.PathBuilder.Make().quadTo() instead.");
    this.ref.quadTo(x1, y1, x2, y2);
    return this;
  }
  rQuadTo(x1, y1, x2, y2) {
    warnDeprecatedPathMethod("rQuadTo", "Use Skia.PathBuilder.Make().rQuadTo() instead.");
    this.ref.rQuadTo(x1, y1, x2, y2);
    return this;
  }
  conicTo(x1, y1, x2, y2, w) {
    warnDeprecatedPathMethod("conicTo", "Use Skia.PathBuilder.Make().conicTo() instead.");
    this.ref.conicTo(x1, y1, x2, y2, w);
    return this;
  }
  rConicTo(x1, y1, x2, y2, w) {
    warnDeprecatedPathMethod("rConicTo", "Use Skia.PathBuilder.Make().rConicTo() instead.");
    this.ref.rConicTo(x1, y1, x2, y2, w);
    return this;
  }
  cubicTo(cpx1, cpy1, cpx2, cpy2, x, y) {
    warnDeprecatedPathMethod("cubicTo", "Use Skia.PathBuilder.Make().cubicTo() instead.");
    this.ref.cubicTo(cpx1, cpy1, cpx2, cpy2, x, y);
    return this;
  }
  rCubicTo(cpx1, cpy1, cpx2, cpy2, x, y) {
    warnDeprecatedPathMethod("rCubicTo", "Use Skia.PathBuilder.Make().rCubicTo() instead.");
    this.ref.rCubicTo(cpx1, cpy1, cpx2, cpy2, x, y);
    return this;
  }
  close() {
    warnDeprecatedPathMethod("close", "Use Skia.PathBuilder.Make().close() instead.");
    this.ref.close();
    return this;
  }
  reset() {
    warnDeprecatedPathMethod("reset", "Use Skia.PathBuilder.Make().reset() instead.");
    const newBuilder = new this.CanvasKit.PathBuilder;
    if (this.ref !== null && typeof this.ref === "object" && "delete" in this.ref && typeof this.ref.delete === "function") {
      this.ref.delete();
    }
    this.ref = newBuilder;
    return this;
  }
  rewind() {
    warnDeprecatedPathMethod("rewind", "Use Skia.PathBuilder.Make().reset() instead.");
    return this.reset();
  }
  arcToOval(oval, startAngleInDegrees, sweepAngleInDegrees, forceMoveTo) {
    warnDeprecatedPathMethod("arcToOval", "Use Skia.PathBuilder.Make().arcToOval() instead.");
    this.ref.arcToOval(JsiSkRect.fromValue(this.CanvasKit, oval), startAngleInDegrees, sweepAngleInDegrees, forceMoveTo);
    return this;
  }
  arcToRotated(rx, ry, xAxisRotateInDegrees, useSmallArc, isCCW, x, y) {
    warnDeprecatedPathMethod("arcToRotated", "Use Skia.PathBuilder.Make().arcToRotated() instead.");
    this.ref.arcToRotated(rx, ry, xAxisRotateInDegrees, useSmallArc, isCCW, x, y);
    return this;
  }
  rArcTo(rx, ry, xAxisRotateInDegrees, useSmallArc, isCCW, dx, dy) {
    warnDeprecatedPathMethod("rArcTo", "Use Skia.PathBuilder.Make().rArcTo() instead.");
    this.ref.rArcTo(rx, ry, xAxisRotateInDegrees, useSmallArc, isCCW, dx, dy);
    return this;
  }
  arcToTangent(x1, y1, x2, y2, radius) {
    warnDeprecatedPathMethod("arcToTangent", "Use Skia.PathBuilder.Make().arcToTangent() instead.");
    this.ref.arcToTangent(x1, y1, x2, y2, radius);
    return this;
  }
  setFillType(fill) {
    warnDeprecatedPathMethod("setFillType", "Use Skia.PathBuilder.Make().setFillType() instead.");
    this.ref.setFillType(getEnum(this.CanvasKit, "FillType", fill));
    return this;
  }
  setIsVolatile(_volatile) {
    warnDeprecatedPathMethod("setIsVolatile", "Use Skia.PathBuilder.Make().setIsVolatile() instead.");
    return this;
  }
  offset(dx, dy) {
    warnDeprecatedPathMethod("offset", "Use Skia.PathBuilder.Make().offset() instead.");
    this.ref.offset(dx, dy);
    return this;
  }
  transform(m) {
    warnDeprecatedPathMethod("transform", "Use Skia.PathBuilder.Make().transform() instead.");
    const matrix = toMatrix3x3(m);
    this.ref.transform(matrix);
    return this;
  }
  makeAsWinding() {
    warnDeprecatedPathMethod("makeAsWinding", "Use Skia.Path.AsWinding(path) instead.");
    const path = this.asPath();
    const result = path.makeAsWinding();
    path.delete();
    if (result === null) {
      return null;
    }
    const old = this.ref;
    this.ref = new this.CanvasKit.PathBuilder(result);
    result.delete();
    old.delete();
    return this;
  }
  simplify() {
    warnDeprecatedPathMethod("simplify", "Use Skia.Path.Simplify(path) instead.");
    const path = this.asPath();
    const result = path.makeSimplified();
    path.delete();
    if (result === null) {
      return false;
    }
    const old = this.ref;
    this.ref = new this.CanvasKit.PathBuilder(result);
    result.delete();
    old.delete();
    return true;
  }
  op(path, op) {
    warnDeprecatedPathMethod("op", "Use Skia.Path.MakeFromOp() instead.");
    const self = this.asPath();
    const other = JsiSkPath.fromValue(path).snapshot();
    const result = self.makeCombined(other, getEnum(this.CanvasKit, "PathOp", op));
    self.delete();
    other.delete();
    if (result === null) {
      return false;
    }
    const old = this.ref;
    this.ref = new this.CanvasKit.PathBuilder(result);
    result.delete();
    old.delete();
    return true;
  }
  dash(on, off, phase) {
    warnDeprecatedPathMethod("dash", "Use Skia.Path.Dash(path, on, off, phase) instead.");
    const path = this.asPath();
    const result = path.makeDashed(on, off, phase);
    path.delete();
    if (result === null) {
      return false;
    }
    const old = this.ref;
    this.ref = new this.CanvasKit.PathBuilder(result);
    result.delete();
    old.delete();
    return true;
  }
  stroke(opts) {
    warnDeprecatedPathMethod("stroke", "Use Skia.Path.Stroke(path, opts) instead.");
    const path = this.asPath();
    const result = path.makeStroked(opts === undefined ? undefined : {
      width: opts.width,
      miter_limit: opts.miter_limit,
      precision: opts.precision,
      join: optEnum(this.CanvasKit, "StrokeJoin", opts.join),
      cap: optEnum(this.CanvasKit, "StrokeCap", opts.cap)
    });
    path.delete();
    if (result === null) {
      return null;
    }
    const old = this.ref;
    this.ref = new this.CanvasKit.PathBuilder(result);
    result.delete();
    old.delete();
    return this;
  }
  trim(start, stop, isComplement) {
    warnDeprecatedPathMethod("trim", "Use Skia.Path.Trim(path, start, end, isComplement) instead.");
    const startT = Math.min(Math.max(start, 0), 1);
    const stopT = Math.min(Math.max(stop, 0), 1);
    if (startT === 0 && stopT === 1 && !isComplement) {
      return this;
    }
    const path = this.asPath();
    const result = path.makeTrimmed(startT, stopT, isComplement);
    path.delete();
    if (result === null) {
      return null;
    }
    const old = this.ref;
    this.ref = new this.CanvasKit.PathBuilder(result);
    result.delete();
    old.delete();
    return this;
  }
  countPoints() {
    return this.ref.countPoints();
  }
  computeTightBounds() {
    const path = this.asPath();
    const result = new JsiSkRect(this.CanvasKit, path.computeTightBounds());
    path.delete();
    return result;
  }
  contains(x, y) {
    const path = this.asPath();
    const result = path.contains(x, y);
    path.delete();
    return result;
  }
  copy() {
    const path = this.asPath();
    const result = new JsiSkPath(this.CanvasKit, new this.CanvasKit.PathBuilder(path));
    path.delete();
    return result;
  }
  equals(other) {
    const p1 = this.asPath();
    const p2 = JsiSkPath.fromValue(other).snapshot();
    const result = p1.equals(p2);
    p1.delete();
    p2.delete();
    return result;
  }
  getBounds() {
    return new JsiSkRect(this.CanvasKit, this.ref.getBounds());
  }
  getFillType() {
    const path = this.asPath();
    const result = path.getFillType().value;
    path.delete();
    return result;
  }
  getPoint(index) {
    const path = this.asPath();
    const result = new JsiSkPoint(this.CanvasKit, path.getPoint(index));
    path.delete();
    return result;
  }
  isEmpty() {
    return this.ref.isEmpty();
  }
  isVolatile() {
    return false;
  }
  getLastPt() {
    const count = this.ref.countPoints();
    if (count === 0) {
      return { x: 0, y: 0 };
    }
    const path = this.asPath();
    const pt = path.getPoint(count - 1);
    path.delete();
    return { x: pt[0], y: pt[1] };
  }
  toSVGString() {
    const path = this.asPath();
    const result = path.toSVGString();
    path.delete();
    return result;
  }
  isInterpolatable(path2) {
    const p1 = this.asPath();
    const p2 = JsiSkPath.fromValue(path2).snapshot();
    const result = this.CanvasKit.Path.CanInterpolate(p1, p2);
    p1.delete();
    p2.delete();
    return result;
  }
  interpolate(end, weight, output) {
    const p1 = this.asPath();
    const p2 = JsiSkPath.fromValue(end).snapshot();
    const path = this.CanvasKit.Path.MakeFromPathInterpolation(p1, p2, weight);
    p1.delete();
    p2.delete();
    if (path === null) {
      return null;
    }
    if (output) {
      const outRef = output;
      const old = outRef.ref;
      outRef.ref = new this.CanvasKit.PathBuilder(path);
      path.delete();
      old.delete();
      return output;
    }
    const result = new JsiSkPath(this.CanvasKit, new this.CanvasKit.PathBuilder(path));
    path.delete();
    return result;
  }
  toCmds() {
    const path = this.asPath();
    const cmds = path.toCmds();
    path.delete();
    const result = cmds.reduce((acc, cmd, i) => {
      if (i === 0) {
        acc.push([]);
      }
      const current = acc[acc.length - 1];
      if (current.length === 0) {
        current.push(cmd);
        const length = CommandCount[current[0]];
        if (current.length === length && i !== cmds.length - 1) {
          acc.push([]);
        }
      } else {
        const length = CommandCount[current[0]];
        if (current.length < length) {
          current.push(cmd);
        }
        if (current.length === length && i !== cmds.length - 1) {
          acc.push([]);
        }
      }
      return acc;
    }, []);
    return result;
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkTypeface.ts
class JsiSkTypeface extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "Typeface");
  }
  get bold() {
    console.warn("Typeface.bold is deprecated and will be removed in a future release. The property will return false.");
    return false;
  }
  get italic() {
    console.warn("Typeface.italic is deprecated and will be removed in a future release. The property will return false.");
    return false;
  }
  getGlyphIDs(str, numCodePoints) {
    return Array.from(this.ref.getGlyphIDs(str, numCodePoints));
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkFont.ts
class JsiSkFont extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "Font");
  }
  measureText(text, paint) {
    const glyphs = this.ref.getGlyphIDs(text);
    if (glyphs.length === 0) {
      return new JsiSkRect(this.CanvasKit, this.CanvasKit.XYWHRect(0, 0, 0, 0));
    }
    const skPaint = paint ? JsiSkPaint.fromValue(paint) : null;
    const bounds = this.ref.getGlyphBounds(glyphs, skPaint);
    const advances = this.ref.getGlyphWidths(glyphs, skPaint);
    let left = 0;
    let top = 0;
    let right = 0;
    let bottom = 0;
    let isEmpty = true;
    let xPos = 0;
    for (let i = 0;i < glyphs.length; i++) {
      const l = bounds[i * 4] + xPos;
      const t = bounds[i * 4 + 1];
      const r = bounds[i * 4 + 2] + xPos;
      const b = bounds[i * 4 + 3];
      xPos += advances[i];
      if (l >= r || t >= b) {
        continue;
      }
      if (isEmpty) {
        left = l;
        top = t;
        right = r;
        bottom = b;
        isEmpty = false;
      } else {
        left = Math.min(left, l);
        top = Math.min(top, t);
        right = Math.max(right, r);
        bottom = Math.max(bottom, b);
      }
    }
    return new JsiSkRect(this.CanvasKit, this.CanvasKit.LTRBRect(left, top, right, bottom));
  }
  getTextWidth(text, paint) {
    const ids = this.getGlyphIDs(text);
    const widths = this.getGlyphWidths(ids, paint);
    return widths.reduce((a, b) => a + b, 0);
  }
  getMetrics() {
    const result = this.ref.getMetrics();
    return {
      ascent: result.ascent,
      descent: result.descent,
      leading: result.leading,
      bounds: result.bounds ? new JsiSkRect(this.CanvasKit, result.bounds) : undefined
    };
  }
  getGlyphIDs(str, numCodePoints) {
    return [...this.ref.getGlyphIDs(str, numCodePoints)];
  }
  getGlyphWidths(glyphs, paint) {
    return [
      ...this.ref.getGlyphWidths(glyphs, paint ? JsiSkPaint.fromValue(paint) : null)
    ];
  }
  getGlyphIntercepts(glyphs, positions, top, bottom) {
    return [
      ...this.ref.getGlyphIntercepts(glyphs, positions.map((p) => Array.from(JsiSkPoint.fromValue(p))).flat(), top, bottom)
    ];
  }
  getScaleX() {
    return this.ref.getScaleX();
  }
  getSize() {
    return this.ref.getSize();
  }
  getSkewX() {
    return this.ref.getSkewX();
  }
  isEmbolden() {
    return this.ref.isEmbolden();
  }
  getTypeface() {
    const tf = this.ref.getTypeface();
    return tf ? new JsiSkTypeface(this.CanvasKit, tf) : null;
  }
  setEdging(edging) {
    this.ref.setEdging(getEnum(this.CanvasKit, "FontEdging", edging));
  }
  setEmbeddedBitmaps(embeddedBitmaps) {
    this.ref.setEmbeddedBitmaps(embeddedBitmaps);
  }
  setHinting(hinting) {
    this.ref.setHinting(getEnum(this.CanvasKit, "FontHinting", hinting));
  }
  setLinearMetrics(linearMetrics) {
    this.ref.setLinearMetrics(linearMetrics);
  }
  setScaleX(sx) {
    this.ref.setScaleX(sx);
  }
  setSize(points) {
    this.ref.setSize(points);
  }
  setSkewX(sx) {
    this.ref.setSkewX(sx);
  }
  setEmbolden(embolden) {
    this.ref.setEmbolden(embolden);
  }
  setSubpixel(subpixel) {
    this.ref.setSubpixel(subpixel);
  }
  setTypeface(face) {
    this.ref.setTypeface(face ? JsiSkTypeface.fromValue(face) : null);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkTextBlob.ts
class JsiSkTextBlob extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "TextBlob");
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkPicture.ts
class JsiSkPicture extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "Picture");
  }
  makeShader(tmx, tmy, mode, localMatrix, tileRect) {
    return new JsiSkShader(this.CanvasKit, this.ref.makeShader(getEnum(this.CanvasKit, "TileMode", tmx), getEnum(this.CanvasKit, "TileMode", tmy), getEnum(this.CanvasKit, "FilterMode", mode), localMatrix ? JsiSkMatrix.fromValue(localMatrix) : undefined, tileRect ? JsiSkRect.fromValue(this.CanvasKit, tileRect) : undefined));
  }
  serialize() {
    return this.ref.serialize();
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkRSXform.ts
class JsiSkRSXform extends BaseHostObject {
  static fromValue(rsxform) {
    if (rsxform instanceof JsiSkRSXform) {
      return rsxform.ref;
    }
    return Float32Array.of(rsxform.scos, rsxform.ssin, rsxform.tx, rsxform.ty);
  }
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "RSXform");
  }
  set(scos, ssin, tx, ty) {
    this.ref[0] = scos;
    this.ref[1] = ssin;
    this.ref[2] = tx;
    this.ref[3] = ty;
  }
  get scos() {
    return this.ref[0];
  }
  get ssin() {
    return this.ref[1];
  }
  get tx() {
    return this.ref[2];
  }
  get ty() {
    return this.ref[3];
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkCanvas.ts
class JsiSkCanvas extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "Canvas");
  }
  drawRect(rect, paint) {
    this.ref.drawRect(JsiSkRect.fromValue(this.CanvasKit, rect), JsiSkPaint.fromValue(paint));
  }
  drawImage(image, x, y, paint) {
    this.ref.drawImage(JsiSkImage.fromValue(image), x, y, paint ? JsiSkPaint.fromValue(paint) : paint);
  }
  drawImageRect(img, src, dest, paint, fastSample) {
    this.ref.drawImageRect(JsiSkImage.fromValue(img), JsiSkRect.fromValue(this.CanvasKit, src), JsiSkRect.fromValue(this.CanvasKit, dest), JsiSkPaint.fromValue(paint), fastSample);
  }
  drawImageCubic(img, left, top, B, C, paint) {
    this.ref.drawImageCubic(JsiSkImage.fromValue(img), left, top, B, C, paint ? JsiSkPaint.fromValue(paint) : paint);
  }
  drawImageOptions(img, left, top, fm, mm, paint) {
    this.ref.drawImageOptions(JsiSkImage.fromValue(img), left, top, getEnum(this.CanvasKit, "FilterMode", fm), getEnum(this.CanvasKit, "MipmapMode", mm), paint ? JsiSkPaint.fromValue(paint) : paint);
  }
  drawImageNine(img, center, dest, filter, paint) {
    this.ref.drawImageNine(JsiSkImage.fromValue(img), Array.from(JsiSkRect.fromValue(this.CanvasKit, center)), JsiSkRect.fromValue(this.CanvasKit, dest), getEnum(this.CanvasKit, "FilterMode", filter), paint ? JsiSkPaint.fromValue(paint) : paint);
  }
  drawImageRectCubic(img, src, dest, B, C, paint) {
    this.ref.drawImageRectCubic(JsiSkImage.fromValue(img), JsiSkRect.fromValue(this.CanvasKit, src), JsiSkRect.fromValue(this.CanvasKit, dest), B, C, paint ? JsiSkPaint.fromValue(paint) : paint);
  }
  drawImageRectOptions(img, src, dest, fm, mm, paint) {
    this.ref.drawImageRectOptions(JsiSkImage.fromValue(img), JsiSkRect.fromValue(this.CanvasKit, src), JsiSkRect.fromValue(this.CanvasKit, dest), getEnum(this.CanvasKit, "FilterMode", fm), getEnum(this.CanvasKit, "MipmapMode", mm), paint ? JsiSkPaint.fromValue(paint) : paint);
  }
  drawPaint(paint) {
    this.ref.drawPaint(JsiSkPaint.fromValue(paint));
  }
  drawLine(x0, y0, x1, y1, paint) {
    this.ref.drawLine(x0, y0, x1, y1, JsiSkPaint.fromValue(paint));
  }
  drawCircle(cx, cy, radius, paint) {
    this.ref.drawCircle(cx, cy, radius, JsiSkPaint.fromValue(paint));
  }
  drawVertices(verts, mode, paint) {
    this.ref.drawVertices(JsiSkVertices.fromValue(verts), getEnum(this.CanvasKit, "BlendMode", mode), JsiSkPaint.fromValue(paint));
  }
  drawPatch(cubics, colors, texs, mode, paint) {
    const defaultPaint = paint ? null : new this.CanvasKit.Paint;
    try {
      this.ref.drawPatch(cubics.map(({ x, y }) => [x, y]).flat(), colors, texs ? texs.flatMap((p) => Array.from(JsiSkPoint.fromValue(p))) : texs, mode !== undefined && mode !== null ? getEnum(this.CanvasKit, "BlendMode", mode) : null, paint ? JsiSkPaint.fromValue(paint) : defaultPaint);
    } finally {
      defaultPaint?.delete();
    }
  }
  restoreToCount(saveCount) {
    this.ref.restoreToCount(saveCount);
  }
  getTotalMatrix() {
    return new JsiSkMatrix(this.CanvasKit, Float32Array.of(...this.ref.getTotalMatrix()));
  }
  drawPoints(mode, points, paint) {
    this.ref.drawPoints(getEnum(this.CanvasKit, "PointMode", mode), points.map(({ x, y }) => [x, y]).flat(), JsiSkPaint.fromValue(paint));
  }
  drawArc(oval, startAngle, sweepAngle, useCenter, paint) {
    this.ref.drawArc(JsiSkRect.fromValue(this.CanvasKit, oval), startAngle, sweepAngle, useCenter, JsiSkPaint.fromValue(paint));
  }
  drawRRect(rrect, paint) {
    this.ref.drawRRect(JsiSkRRect.fromValue(this.CanvasKit, rrect), JsiSkPaint.fromValue(paint));
  }
  drawDRRect(outer, inner, paint) {
    this.ref.drawDRRect(JsiSkRRect.fromValue(this.CanvasKit, outer), JsiSkRRect.fromValue(this.CanvasKit, inner), JsiSkPaint.fromValue(paint));
  }
  drawOval(oval, paint) {
    this.ref.drawOval(JsiSkRect.fromValue(this.CanvasKit, oval), JsiSkPaint.fromValue(paint));
  }
  drawPath(path, paint) {
    const p = JsiSkPath.pathFromValue(path);
    this.ref.drawPath(p, JsiSkPaint.fromValue(paint));
    p.delete();
  }
  drawText(str, x, y, paint, font) {
    this.ref.drawText(str, x, y, JsiSkPaint.fromValue(paint), JsiSkFont.fromValue(font));
  }
  drawTextBlob(blob, x, y, paint) {
    this.ref.drawTextBlob(JsiSkTextBlob.fromValue(blob), x, y, JsiSkPaint.fromValue(paint));
  }
  drawGlyphs(glyphs, positions, x, y, font, paint) {
    this.ref.drawGlyphs(glyphs, positions.map((p) => [p.x, p.y]).flat(), x, y, JsiSkFont.fromValue(font), JsiSkPaint.fromValue(paint));
  }
  drawSvg(svg, _width, _height) {
    const image = this.CanvasKit.MakeImageFromCanvasImageSource(svg.ref);
    this.ref.drawImage(image, 0, 0);
  }
  save() {
    return this.ref.save();
  }
  saveLayer(paint, bounds, backdrop, flags) {
    return this.ref.saveLayer(paint ? JsiSkPaint.fromValue(paint) : undefined, bounds ? JsiSkRect.fromValue(this.CanvasKit, bounds) : bounds, backdrop ? JsiSkImageFilter.fromValue(backdrop) : backdrop, flags);
  }
  restore() {
    this.ref.restore();
  }
  rotate(rotationInDegrees, rx, ry) {
    this.ref.rotate(rotationInDegrees, rx, ry);
  }
  scale(sx, sy) {
    this.ref.scale(sx, sy);
  }
  skew(sx, sy) {
    this.ref.skew(sx, sy);
  }
  translate(dx, dy) {
    this.ref.translate(dx, dy);
  }
  drawColor(color, blendMode) {
    this.ref.drawColor(color, blendMode !== undefined ? getEnum(this.CanvasKit, "BlendMode", blendMode) : undefined);
  }
  clear(color) {
    this.ref.clear(color);
  }
  clipPath(path, op, doAntiAlias) {
    const p = JsiSkPath.pathFromValue(path);
    this.ref.clipPath(p, getEnum(this.CanvasKit, "PathOp", op), doAntiAlias);
    p.delete();
  }
  clipRect(rect, op, doAntiAlias) {
    this.ref.clipRect(JsiSkRect.fromValue(this.CanvasKit, rect), getEnum(this.CanvasKit, "PathOp", op), doAntiAlias);
  }
  clipRRect(rrect, op, doAntiAlias) {
    this.ref.clipRRect(JsiSkRRect.fromValue(this.CanvasKit, rrect), getEnum(this.CanvasKit, "PathOp", op), doAntiAlias);
  }
  concat(m) {
    this.ref.concat(Array.isArray(m) ? m : JsiSkMatrix.fromValue(m));
  }
  drawPicture(skp) {
    this.ref.drawPicture(JsiSkPicture.fromValue(skp));
  }
  drawAtlas(atlas, srcs, dsts, paint, blendMode, colors, sampling) {
    const src = srcs.flatMap((s) => Array.from(JsiSkRect.fromValue(this.CanvasKit, s)));
    const dst = dsts.flatMap((s) => Array.from(JsiSkRSXform.fromValue(s)));
    let cls;
    if (colors) {
      cls = new Uint32Array(colors.length);
      for (let i = 0;i < colors.length; i++) {
        const [r, g, b, a] = colors[i];
        cls[i] = this.CanvasKit.ColorAsInt(r * 255, g * 255, b * 255, a * 255);
      }
    }
    let ckSampling = {
      filter: this.CanvasKit.FilterMode.Linear,
      mipmap: this.CanvasKit.MipmapMode.None
    };
    if (sampling && isCubicSampling(sampling)) {
      ckSampling = sampling;
    } else if (sampling) {
      ckSampling = {
        filter: getEnum(this.CanvasKit, "FilterMode", sampling.filter),
        mipmap: sampling.mipmap !== undefined ? getEnum(this.CanvasKit, "MipmapMode", sampling.mipmap) : this.CanvasKit.MipmapMode.None
      };
    }
    this.ref.drawAtlas(JsiSkImage.fromValue(atlas), src, dst, JsiSkPaint.fromValue(paint), blendMode !== undefined ? getEnum(this.CanvasKit, "BlendMode", blendMode) : this.CanvasKit.BlendMode.DstOver, cls, ckSampling);
  }
  readPixels(srcX, srcY, imageInfo) {
    const pxInfo = {
      width: imageInfo.width,
      height: imageInfo.height,
      colorSpace: this.CanvasKit.ColorSpace.SRGB,
      alphaType: getEnum(this.CanvasKit, "AlphaType", imageInfo.alphaType),
      colorType: getEnum(this.CanvasKit, "ColorType", imageInfo.colorType)
    };
    return this.ref.readPixels(srcX, srcY, pxInfo);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkSurface.ts
class JsiSkSurface extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "Surface");
  }
  [Symbol.dispose]() {
    this.ref.dispose();
  }
  flush(_sync) {
    this.ref.flush();
  }
  width() {
    return this.ref.width();
  }
  height() {
    return this.ref.height();
  }
  getCanvas() {
    return new JsiSkCanvas(this.CanvasKit, this.ref.getCanvas());
  }
  makeImageSnapshot(bounds, outputImage) {
    const image = this.ref.makeImageSnapshot(bounds ? Array.from(JsiSkRect.fromValue(this.CanvasKit, bounds)) : undefined);
    if (outputImage) {
      outputImage.ref = image;
    }
    return new JsiSkImage(this.CanvasKit, image);
  }
  getNativeTextureUnstable() {
    console.warn("getBackendTexture is not implemented on Web");
    return null;
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkSurfaceFactory.ts
class JsiSkSurfaceFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  Make(width, height) {
    return new JsiSkSurface(this.CanvasKit, this.CanvasKit.MakeSurface(width, height));
  }
  MakeOffscreen(width, height) {
    const OC = globalThis.OffscreenCanvas;
    let surface;
    if (OC === undefined) {
      return this.Make(width, height);
    } else {
      const offscreen = new OC(width, height);
      const webglContext = this.CanvasKit.GetWebGLContext(offscreen);
      const grContext = this.CanvasKit.MakeWebGLContext(webglContext);
      if (!grContext) {
        throw new Error("Could not make a graphics context");
      }
      surface = this.CanvasKit.MakeRenderTarget(grContext, width, height);
    }
    if (!surface) {
      return null;
    }
    return new JsiSkSurface(this.CanvasKit, surface);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkContourMeasure.ts
class JsiSkContourMeasure extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "ContourMeasure");
  }
  getPosTan(distance) {
    const posTan = this.ref.getPosTan(distance);
    return [
      new JsiSkPoint(this.CanvasKit, posTan.slice(0, 2)),
      new JsiSkPoint(this.CanvasKit, posTan.slice(2))
    ];
  }
  getSegment(startD, stopD, startWithMoveTo) {
    const segment = this.ref.getSegment(startD, stopD, startWithMoveTo);
    const builder = new this.CanvasKit.PathBuilder(segment);
    segment.delete();
    return new JsiSkPath(this.CanvasKit, builder);
  }
  isClosed() {
    return this.ref.isClosed();
  }
  length() {
    return this.ref.length();
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkContourMeasureIter.ts
class JsiSkContourMeasureIter extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "ContourMeasureIter");
  }
  next() {
    const result = this.ref.next();
    if (result === null) {
      return null;
    }
    return new JsiSkContourMeasure(this.CanvasKit, result);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkPictureRecorder.ts
class JsiSkPictureRecorder extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "PictureRecorder");
  }
  beginRecording(bounds) {
    return new JsiSkCanvas(this.CanvasKit, this.ref.beginRecording(bounds ? JsiSkRect.fromValue(this.CanvasKit, bounds) : Float32Array.of(0, 0, 2000000, 2000000)));
  }
  finishRecordingAsPicture() {
    return new JsiSkPicture(this.CanvasKit, this.ref.finishRecordingAsPicture());
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkPictureFactory.ts
class JsiSkPictureFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  MakePicture(bytes) {
    const pic = this.CanvasKit.MakePicture(bytes);
    if (pic === null) {
      return null;
    }
    return new JsiSkPicture(this.CanvasKit, pic);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkPathFactory.ts
var pinT = (t) => Math.min(Math.max(t, 0), 1);

class JsiSkPathFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  Make() {
    return new JsiSkPath(this.CanvasKit, new this.CanvasKit.PathBuilder);
  }
  MakeFromSVGString(str) {
    const path = this.CanvasKit.Path.MakeFromSVGString(str);
    if (path === null) {
      return null;
    }
    const result = new JsiSkPath(this.CanvasKit, new this.CanvasKit.PathBuilder(path));
    path.delete();
    return result;
  }
  MakeFromOp(one, two, op) {
    const p1 = JsiSkPath.fromValue(one).snapshot();
    const p2 = JsiSkPath.fromValue(two).snapshot();
    const path = this.CanvasKit.Path.MakeFromOp(p1, p2, getEnum(this.CanvasKit, "PathOp", op));
    p1.delete();
    p2.delete();
    if (path === null) {
      return null;
    }
    const result = new JsiSkPath(this.CanvasKit, new this.CanvasKit.PathBuilder(path));
    path.delete();
    return result;
  }
  MakeFromCmds(cmds) {
    const path = this.CanvasKit.Path.MakeFromCmds(cmds.flat());
    if (path === null) {
      return null;
    }
    const result = new JsiSkPath(this.CanvasKit, new this.CanvasKit.PathBuilder(path));
    path.delete();
    return result;
  }
  MakeFromText(_text, _x, _y, _font) {
    return throwNotImplementedOnRNWeb();
  }
  Rect(rect, isCCW) {
    const builder = new this.CanvasKit.PathBuilder;
    builder.addRect(JsiSkRect.fromValue(this.CanvasKit, rect), isCCW);
    return new JsiSkPath(this.CanvasKit, builder);
  }
  Oval(rect, isCCW, startIndex) {
    const builder = new this.CanvasKit.PathBuilder;
    builder.addOval(JsiSkRect.fromValue(this.CanvasKit, rect), isCCW, startIndex);
    return new JsiSkPath(this.CanvasKit, builder);
  }
  Circle(x, y, r) {
    const builder = new this.CanvasKit.PathBuilder;
    builder.addCircle(x, y, r);
    return new JsiSkPath(this.CanvasKit, builder);
  }
  RRect(rrect, isCCW) {
    const builder = new this.CanvasKit.PathBuilder;
    builder.addRRect(JsiSkRRect.fromValue(this.CanvasKit, rrect), isCCW);
    return new JsiSkPath(this.CanvasKit, builder);
  }
  Line(p1, p2) {
    const builder = new this.CanvasKit.PathBuilder;
    const pt1 = JsiSkPoint.fromValue(p1);
    const pt2 = JsiSkPoint.fromValue(p2);
    builder.moveTo(pt1[0], pt1[1]);
    builder.lineTo(pt2[0], pt2[1]);
    return new JsiSkPath(this.CanvasKit, builder);
  }
  Polygon(points, close) {
    const builder = new this.CanvasKit.PathBuilder;
    builder.addPolygon(points.map((p) => Array.from(JsiSkPoint.fromValue(p))).flat(), close);
    return new JsiSkPath(this.CanvasKit, builder);
  }
  Stroke(srcPath, opts) {
    const path = JsiSkPath.fromValue(srcPath).snapshot();
    const result = path.makeStroked(opts === undefined ? undefined : {
      width: opts.width,
      miter_limit: opts.miter_limit,
      precision: opts.precision,
      join: optEnum(this.CanvasKit, "StrokeJoin", opts.join),
      cap: optEnum(this.CanvasKit, "StrokeCap", opts.cap)
    });
    path.delete();
    if (result === null) {
      return null;
    }
    const r = new JsiSkPath(this.CanvasKit, new this.CanvasKit.PathBuilder(result));
    result.delete();
    return r;
  }
  Trim(srcPath, start, end, isComplement) {
    const startT = pinT(start);
    const stopT = pinT(end);
    const path = JsiSkPath.fromValue(srcPath).snapshot();
    if (startT <= 0 && stopT >= 1 && !isComplement) {
      const r = new JsiSkPath(this.CanvasKit, new this.CanvasKit.PathBuilder(path));
      path.delete();
      return r;
    }
    const result = path.makeTrimmed(startT, stopT, isComplement);
    path.delete();
    if (result === null) {
      return null;
    }
    const r = new JsiSkPath(this.CanvasKit, new this.CanvasKit.PathBuilder(result));
    result.delete();
    return r;
  }
  Simplify(srcPath) {
    const path = JsiSkPath.fromValue(srcPath).snapshot();
    const result = path.makeSimplified();
    path.delete();
    if (result === null) {
      return null;
    }
    const r = new JsiSkPath(this.CanvasKit, new this.CanvasKit.PathBuilder(result));
    result.delete();
    return r;
  }
  Dash(srcPath, on, off, phase) {
    const path = JsiSkPath.fromValue(srcPath).snapshot();
    const result = path.makeDashed(on, off, phase);
    path.delete();
    if (result === null) {
      return null;
    }
    const r = new JsiSkPath(this.CanvasKit, new this.CanvasKit.PathBuilder(result));
    result.delete();
    return r;
  }
  AsWinding(srcPath) {
    const path = JsiSkPath.fromValue(srcPath).snapshot();
    const result = path.makeAsWinding();
    path.delete();
    if (result === null) {
      return null;
    }
    const r = new JsiSkPath(this.CanvasKit, new this.CanvasKit.PathBuilder(result));
    result.delete();
    return r;
  }
  Interpolate(start, end, weight) {
    const p1 = JsiSkPath.fromValue(start).snapshot();
    const p2 = JsiSkPath.fromValue(end).snapshot();
    const path = this.CanvasKit.Path.MakeFromPathInterpolation(p1, p2, weight);
    p1.delete();
    p2.delete();
    if (path === null) {
      return null;
    }
    const r = new JsiSkPath(this.CanvasKit, new this.CanvasKit.PathBuilder(path));
    path.delete();
    return r;
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkPathBuilder.ts
class JsiSkPathBuilder extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "PathBuilder");
  }
  moveTo(x, y) {
    this.ref.moveTo(x, y);
    return this;
  }
  rMoveTo(x, y) {
    this.ref.rMoveTo(x, y);
    return this;
  }
  lineTo(x, y) {
    this.ref.lineTo(x, y);
    return this;
  }
  rLineTo(x, y) {
    this.ref.rLineTo(x, y);
    return this;
  }
  quadTo(x1, y1, x2, y2) {
    this.ref.quadTo(x1, y1, x2, y2);
    return this;
  }
  rQuadTo(x1, y1, x2, y2) {
    this.ref.rQuadTo(x1, y1, x2, y2);
    return this;
  }
  conicTo(x1, y1, x2, y2, w) {
    this.ref.conicTo(x1, y1, x2, y2, w);
    return this;
  }
  rConicTo(x1, y1, x2, y2, w) {
    this.ref.rConicTo(x1, y1, x2, y2, w);
    return this;
  }
  cubicTo(x1, y1, x2, y2, x3, y3) {
    this.ref.cubicTo(x1, y1, x2, y2, x3, y3);
    return this;
  }
  rCubicTo(x1, y1, x2, y2, x3, y3) {
    this.ref.rCubicTo(x1, y1, x2, y2, x3, y3);
    return this;
  }
  close() {
    this.ref.close();
    return this;
  }
  arcToOval(oval, startAngleInDegrees, sweepAngleInDegrees, forceMoveTo) {
    this.ref.arcToOval(JsiSkRect.fromValue(this.CanvasKit, oval), startAngleInDegrees, sweepAngleInDegrees, forceMoveTo);
    return this;
  }
  arcToRotated(rx, ry, xAxisRotateInDegrees, useSmallArc, isCCW, x, y) {
    this.ref.arcToRotated(rx, ry, xAxisRotateInDegrees, useSmallArc, isCCW, x, y);
    return this;
  }
  rArcTo(rx, ry, xAxisRotateInDegrees, useSmallArc, isCCW, dx, dy) {
    this.ref.rArcTo(rx, ry, xAxisRotateInDegrees, useSmallArc, isCCW, dx, dy);
    return this;
  }
  arcToTangent(x1, y1, x2, y2, radius) {
    this.ref.arcToTangent(x1, y1, x2, y2, radius);
    return this;
  }
  addRect(rect, isCCW) {
    this.ref.addRect(JsiSkRect.fromValue(this.CanvasKit, rect), isCCW);
    return this;
  }
  addOval(oval, isCCW, startIndex) {
    this.ref.addOval(JsiSkRect.fromValue(this.CanvasKit, oval), isCCW, startIndex);
    return this;
  }
  addArc(oval, startAngleInDegrees, sweepAngleInDegrees) {
    this.ref.addArc(JsiSkRect.fromValue(this.CanvasKit, oval), startAngleInDegrees, sweepAngleInDegrees);
    return this;
  }
  addRRect(rrect, isCCW) {
    this.ref.addRRect(JsiSkRRect.fromValue(this.CanvasKit, rrect), isCCW);
    return this;
  }
  addCircle(x, y, r, isCCW) {
    this.ref.addCircle(x, y, r, isCCW);
    return this;
  }
  addPoly(points, close) {
    this.ref.addPolygon(points.map((p) => Array.from(JsiSkPoint.fromValue(p))).flat(), close);
    return this;
  }
  addPath(src, matrix, extend = false) {
    const srcPath = JsiSkPath.pathFromValue(src);
    const args = [
      srcPath,
      ...matrix ? JsiSkMatrix.fromValue(matrix) : [],
      extend
    ];
    this.ref.addPath(...args);
    srcPath.delete();
    return this;
  }
  setFillType(fill) {
    this.ref.setFillType(getEnum(this.CanvasKit, "FillType", fill));
    return this;
  }
  setIsVolatile(_isVolatile) {
    return this;
  }
  reset() {
    const newBuilder = new this.CanvasKit.PathBuilder;
    if (this.ref !== null && typeof this.ref === "object" && "delete" in this.ref && typeof this.ref.delete === "function") {
      this.ref.delete();
    }
    this.ref = newBuilder;
    return this;
  }
  offset(dx, dy) {
    this.ref.offset(dx, dy);
    return this;
  }
  transform(m) {
    const matrix = toMatrix3x3(m);
    this.ref.transform(matrix);
    return this;
  }
  computeBounds() {
    return new JsiSkRect(this.CanvasKit, this.ref.getBounds());
  }
  isEmpty() {
    return this.ref.isEmpty();
  }
  getLastPt() {
    const count = this.ref.countPoints();
    if (count === 0) {
      return { x: 0, y: 0 };
    }
    const path = this.ref.snapshot();
    const pt = path.getPoint(count - 1);
    path.delete();
    return { x: pt[0], y: pt[1] };
  }
  countPoints() {
    return this.ref.countPoints();
  }
  build() {
    const path = this.ref.snapshot();
    const builder = new this.CanvasKit.PathBuilder(path);
    path.delete();
    return new JsiSkPath(this.CanvasKit, builder);
  }
  detach() {
    const path = this.ref.detach();
    const builder = new this.CanvasKit.PathBuilder(path);
    path.delete();
    return new JsiSkPath(this.CanvasKit, builder);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkPathBuilderFactory.ts
class JsiSkPathBuilderFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  Make() {
    return new JsiSkPathBuilder(this.CanvasKit, new this.CanvasKit.PathBuilder);
  }
  MakeFromPath(path) {
    const srcBuilder = JsiSkPath.fromValue(path);
    const srcPath = srcBuilder.snapshot();
    const builder = new this.CanvasKit.PathBuilder(srcPath);
    srcPath.delete();
    return new JsiSkPathBuilder(this.CanvasKit, builder);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkColorFilterFactory.ts
class JsiSkColorFilterFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  MakeMatrix(cMatrix) {
    return new JsiSkColorFilter(this.CanvasKit, this.CanvasKit.ColorFilter.MakeMatrix(cMatrix));
  }
  MakeBlend(color, mode) {
    return new JsiSkColorFilter(this.CanvasKit, this.CanvasKit.ColorFilter.MakeBlend(color, getEnum(this.CanvasKit, "BlendMode", mode)));
  }
  MakeCompose(outer, inner) {
    return new JsiSkColorFilter(this.CanvasKit, this.CanvasKit.ColorFilter.MakeCompose(JsiSkColorFilter.fromValue(outer), JsiSkColorFilter.fromValue(inner)));
  }
  MakeLerp(t, dst, src) {
    return new JsiSkColorFilter(this.CanvasKit, this.CanvasKit.ColorFilter.MakeLerp(t, JsiSkColorFilter.fromValue(dst), JsiSkColorFilter.fromValue(src)));
  }
  MakeLinearToSRGBGamma() {
    return new JsiSkColorFilter(this.CanvasKit, this.CanvasKit.ColorFilter.MakeLinearToSRGBGamma());
  }
  MakeSRGBToLinearGamma() {
    return new JsiSkColorFilter(this.CanvasKit, this.CanvasKit.ColorFilter.MakeSRGBToLinearGamma());
  }
  MakeLumaColorFilter() {
    return new JsiSkColorFilter(this.CanvasKit, this.CanvasKit.ColorFilter.MakeLuma());
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkTypefaceFactory.tsx
class JsiSkTypefaceFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  MakeFreeTypeFaceFromData(data) {
    const tf = this.CanvasKit.Typeface.MakeFreeTypeFaceFromData(JsiSkTypeface.fromValue(data));
    if (tf === null) {
      return null;
    }
    return new JsiSkTypeface(this.CanvasKit, tf);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkMaskFilterFactory.ts
class JsiSkMaskFilterFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  MakeBlur(style, sigma, respectCTM) {
    return new JsiSkMaskFilter(this.CanvasKit, this.CanvasKit.MaskFilter.MakeBlur(getEnum(this.CanvasKit, "BlurStyle", style), sigma, respectCTM));
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkRuntimeEffect.ts
class JsiSkRuntimeEffect extends HostObject {
  sksl;
  constructor(CanvasKit, ref, sksl) {
    super(CanvasKit, ref, "RuntimeEffect");
    this.sksl = sksl;
  }
  source() {
    return this.sksl;
  }
  makeShader(uniforms, localMatrix) {
    return new JsiSkShader(this.CanvasKit, this.ref.makeShader(uniforms, localMatrix !== undefined ? JsiSkMatrix.fromValue(localMatrix) : localMatrix));
  }
  makeShaderWithChildren(uniforms, children, localMatrix) {
    return new JsiSkShader(this.CanvasKit, this.ref.makeShaderWithChildren(uniforms, children?.map((child) => JsiSkShader.fromValue(child)), localMatrix !== undefined ? JsiSkMatrix.fromValue(localMatrix) : localMatrix));
  }
  getUniform(index) {
    return this.ref.getUniform(index);
  }
  getUniformCount() {
    return this.ref.getUniformCount();
  }
  getUniformFloatCount() {
    return this.ref.getUniformFloatCount();
  }
  getUniformName(index) {
    return this.ref.getUniformName(index);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkRuntimeEffectFactory.ts
class JsiSkRuntimeEffectFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  Make(sksl) {
    const re = this.CanvasKit.RuntimeEffect.Make(sksl);
    if (re === null) {
      return null;
    }
    return new JsiSkRuntimeEffect(this.CanvasKit, re, sksl);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkImageFilterFactory.ts
class JsiSkImageFilterFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  MakeRuntimeShaderWithChildren(_builder, _sampleRadius, _childShaderNames, _inputs) {
    throw throwNotImplementedOnRNWeb();
  }
  MakeArithmetic(_k1, _k2, _k3, _k4, _enforcePMColor, _background, _foreground, _cropRect) {
    throw throwNotImplementedOnRNWeb();
  }
  MakeCrop(_rect, _tileMode, _input) {
    throw throwNotImplementedOnRNWeb();
  }
  MakeEmpty() {
    throw throwNotImplementedOnRNWeb();
  }
  MakeImage(_image, _srcRect, _dstRect, _filterMode, _mipmap) {
    throw throwNotImplementedOnRNWeb();
  }
  MakeMagnifier(_lensBounds, _zoomAmount, _inset, _filterMode, _mipmap, _input, _cropRect) {
    throw throwNotImplementedOnRNWeb();
  }
  MakeMatrixConvolution(_kernelSizeX, _kernelSizeY, _kernel, _gain, _bias, _kernelOffsetX, _kernelOffsetY, _tileMode, _convolveAlpha, _input, _cropRect) {
    throw throwNotImplementedOnRNWeb();
  }
  MakeMatrixTransform(_matrix, _filterMode, _mipmap, _input) {
    throw throwNotImplementedOnRNWeb();
  }
  MakeMerge(_filters, _cropRect) {
    throw throwNotImplementedOnRNWeb();
  }
  MakePicture(_picture, _targetRect) {
    throw throwNotImplementedOnRNWeb();
  }
  MakeTile(_src, _dst, _input) {
    throw throwNotImplementedOnRNWeb();
  }
  MakeDistantLitDiffuse(_direction, _lightColor, _surfaceScale, _kd, _input, _cropRect) {
    throw throwNotImplementedOnRNWeb();
  }
  MakePointLitDiffuse(_location, _lightColor, _surfaceScale, _kd, _input, _cropRect) {
    throw throwNotImplementedOnRNWeb();
  }
  MakeSpotLitDiffuse(_location, _target, _falloffExponent, _cutoffAngle, _lightColor, _surfaceScale, _kd, _input, _cropRect) {
    throw throwNotImplementedOnRNWeb();
  }
  MakeDistantLitSpecular(_direction, _lightColor, _surfaceScale, _ks, _shininess, _input, _cropRect) {
    throw throwNotImplementedOnRNWeb();
  }
  MakePointLitSpecular(_location, _lightColor, _surfaceScale, _ks, _shininess, _input, _cropRect) {
    throw throwNotImplementedOnRNWeb();
  }
  MakeSpotLitSpecular(_location, _target, _falloffExponent, _cutoffAngle, _lightColor, _surfaceScale, _ks, _shininess, _input, _cropRect) {
    throw throwNotImplementedOnRNWeb();
  }
  MakeOffset(dx, dy, input, cropRect) {
    const inputFilter = input === null || input === undefined ? null : JsiSkImageFilter.fromValue(input);
    if (cropRect) {
      console.warn("cropRect is not supported on React Native Web for MakeOffset");
    }
    const filter = this.CanvasKit.ImageFilter.MakeOffset(dx, dy, inputFilter);
    return new JsiSkImageFilter(this.CanvasKit, filter);
  }
  MakeDisplacementMap(channelX, channelY, scale, in1, input, cropRect) {
    const inputFilter = input === null || input === undefined ? null : JsiSkImageFilter.fromValue(input);
    if (cropRect) {
      console.warn("cropRect is not supported on React Native Web for MakeDisplacementMap");
    }
    const filter = this.CanvasKit.ImageFilter.MakeDisplacementMap(getEnum(this.CanvasKit, "ColorChannel", channelX), getEnum(this.CanvasKit, "ColorChannel", channelY), scale, JsiSkImageFilter.fromValue(in1), inputFilter);
    return new JsiSkImageFilter(this.CanvasKit, filter);
  }
  MakeShader(shader, dither, cropRect) {
    if (dither !== undefined) {
      console.warn("dither parameter is not supported on React Native Web for MakeShader");
    }
    if (cropRect) {
      console.warn("cropRect is not supported on React Native Web for MakeShader");
    }
    const filter = this.CanvasKit.ImageFilter.MakeShader(JsiSkImageFilter.fromValue(shader));
    return new JsiSkImageFilter(this.CanvasKit, filter);
  }
  MakeBlur(sigmaX, sigmaY, mode, input, cropRect) {
    if (cropRect) {
      console.warn("cropRect is not supported on React Native Web for MakeBlur");
    }
    return new JsiSkImageFilter(this.CanvasKit, this.CanvasKit.ImageFilter.MakeBlur(sigmaX, sigmaY, getEnum(this.CanvasKit, "TileMode", mode), input === null || input === undefined ? null : JsiSkImageFilter.fromValue(input)));
  }
  MakeColorFilter(colorFilter, input, cropRect) {
    if (cropRect) {
      console.warn("cropRect is not supported on React Native Web for MakeColorFilter");
    }
    return new JsiSkImageFilter(this.CanvasKit, this.CanvasKit.ImageFilter.MakeColorFilter(JsiSkColorFilter.fromValue(colorFilter), input === null || input === undefined ? null : JsiSkImageFilter.fromValue(input)));
  }
  MakeCompose(outer, inner) {
    return new JsiSkImageFilter(this.CanvasKit, this.CanvasKit.ImageFilter.MakeCompose(outer === null ? null : JsiSkImageFilter.fromValue(outer), inner === null ? null : JsiSkImageFilter.fromValue(inner)));
  }
  MakeDropShadow(dx, dy, sigmaX, sigmaY, color, input, cropRect) {
    const inputFilter = input === null || input === undefined ? null : JsiSkImageFilter.fromValue(input);
    if (cropRect) {
      console.warn("cropRect is not supported on React Native Web for MakeDropShadow");
    }
    const filter = this.CanvasKit.ImageFilter.MakeDropShadow(dx, dy, sigmaX, sigmaY, color, inputFilter);
    return new JsiSkImageFilter(this.CanvasKit, filter);
  }
  MakeDropShadowOnly(dx, dy, sigmaX, sigmaY, color, input, cropRect) {
    const inputFilter = input === null || input === undefined ? null : JsiSkImageFilter.fromValue(input);
    if (cropRect) {
      console.warn("cropRect is not supported on React Native Web for MakeDropShadowOnly");
    }
    const filter = this.CanvasKit.ImageFilter.MakeDropShadowOnly(dx, dy, sigmaX, sigmaY, color, inputFilter);
    return new JsiSkImageFilter(this.CanvasKit, filter);
  }
  MakeErode(rx, ry, input, cropRect) {
    const inputFilter = input === null || input === undefined ? null : JsiSkImageFilter.fromValue(input);
    if (cropRect) {
      console.warn("cropRect is not supported on React Native Web for MakeErode");
    }
    const filter = this.CanvasKit.ImageFilter.MakeErode(rx, ry, inputFilter);
    return new JsiSkImageFilter(this.CanvasKit, filter);
  }
  MakeDilate(rx, ry, input, cropRect) {
    const inputFilter = input === null || input === undefined ? null : JsiSkImageFilter.fromValue(input);
    if (cropRect) {
      console.warn("cropRect is not supported on React Native Web for MakeDilate");
    }
    const filter = this.CanvasKit.ImageFilter.MakeDilate(rx, ry, inputFilter);
    return new JsiSkImageFilter(this.CanvasKit, filter);
  }
  MakeBlend(mode, background, foreground, cropRect) {
    const inputFilter = foreground === null || foreground === undefined ? null : JsiSkImageFilter.fromValue(foreground);
    if (cropRect) {
      console.warn("cropRect is not supported on React Native Web for MakeBlend");
    }
    const filter = this.CanvasKit.ImageFilter.MakeBlend(getEnum(this.CanvasKit, "BlendMode", mode), JsiSkImageFilter.fromValue(background), inputFilter);
    return new JsiSkImageFilter(this.CanvasKit, filter);
  }
  MakeRuntimeShader(_builder, _childShaderName, _input) {
    return throwNotImplementedOnRNWeb();
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkShaderFactory.ts
class JsiSkShaderFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  MakeLinearGradient(start, end, colors, pos, mode, localMatrix, flags) {
    return new JsiSkShader(this.CanvasKit, this.CanvasKit.Shader.MakeLinearGradient(JsiSkPoint.fromValue(start), JsiSkPoint.fromValue(end), colors, pos, getEnum(this.CanvasKit, "TileMode", mode), localMatrix === undefined ? undefined : JsiSkMatrix.fromValue(localMatrix), flags));
  }
  MakeRadialGradient(center, radius, colors, pos, mode, localMatrix, flags) {
    return new JsiSkShader(this.CanvasKit, this.CanvasKit.Shader.MakeRadialGradient(JsiSkPoint.fromValue(center), radius, colors, pos, getEnum(this.CanvasKit, "TileMode", mode), localMatrix === undefined ? undefined : JsiSkMatrix.fromValue(localMatrix), flags));
  }
  MakeTwoPointConicalGradient(start, startRadius, end, endRadius, colors, pos, mode, localMatrix, flags) {
    return new JsiSkShader(this.CanvasKit, this.CanvasKit.Shader.MakeTwoPointConicalGradient(JsiSkPoint.fromValue(start), startRadius, JsiSkPoint.fromValue(end), endRadius, colors, pos, getEnum(this.CanvasKit, "TileMode", mode), localMatrix === undefined ? undefined : JsiSkMatrix.fromValue(localMatrix), flags));
  }
  MakeSweepGradient(cx, cy, colors, pos, mode, localMatrix, flags, startAngleInDegrees, endAngleInDegrees) {
    return new JsiSkShader(this.CanvasKit, this.CanvasKit.Shader.MakeSweepGradient(cx, cy, colors, pos, getEnum(this.CanvasKit, "TileMode", mode), localMatrix === undefined || localMatrix === null ? undefined : JsiSkMatrix.fromValue(localMatrix), flags, startAngleInDegrees, endAngleInDegrees));
  }
  MakeTurbulence(baseFreqX, baseFreqY, octaves, seed, tileW, tileH) {
    return new JsiSkShader(this.CanvasKit, this.CanvasKit.Shader.MakeTurbulence(baseFreqX, baseFreqY, octaves, seed, tileW, tileH));
  }
  MakeFractalNoise(baseFreqX, baseFreqY, octaves, seed, tileW, tileH) {
    return new JsiSkShader(this.CanvasKit, this.CanvasKit.Shader.MakeFractalNoise(baseFreqX, baseFreqY, octaves, seed, tileW, tileH));
  }
  MakeBlend(mode, one, two) {
    return new JsiSkShader(this.CanvasKit, this.CanvasKit.Shader.MakeBlend(getEnum(this.CanvasKit, "BlendMode", mode), JsiSkShader.fromValue(one), JsiSkShader.fromValue(two)));
  }
  MakeColor(color) {
    return new JsiSkShader(this.CanvasKit, this.CanvasKit.Shader.MakeColor(color, this.CanvasKit.ColorSpace.SRGB));
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkPathEffectFactory.ts
class JsiSkPathEffectFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  MakeCorner(radius) {
    const pe = this.CanvasKit.PathEffect.MakeCorner(radius);
    if (pe === null) {
      return null;
    }
    return new JsiSkPathEffect(this.CanvasKit, pe);
  }
  MakeDash(intervals, phase) {
    const pe = this.CanvasKit.PathEffect.MakeDash(intervals, phase);
    return new JsiSkPathEffect(this.CanvasKit, pe);
  }
  MakeDiscrete(segLength, dev, seedAssist) {
    const pe = this.CanvasKit.PathEffect.MakeDiscrete(segLength, dev, seedAssist);
    return new JsiSkPathEffect(this.CanvasKit, pe);
  }
  MakeCompose(_outer, _inner) {
    return throwNotImplementedOnRNWeb();
  }
  MakeSum(_outer, _inner) {
    return throwNotImplementedOnRNWeb();
  }
  MakeLine2D(width, matrix) {
    const pe = this.CanvasKit.PathEffect.MakeLine2D(width, JsiSkMatrix.fromValue(matrix));
    if (pe === null) {
      return null;
    }
    return new JsiSkPathEffect(this.CanvasKit, pe);
  }
  MakePath1D(path, advance, phase, style) {
    const p = JsiSkPath.pathFromValue(path);
    const pe = this.CanvasKit.PathEffect.MakePath1D(p, advance, phase, getEnum(this.CanvasKit, "Path1DEffect", style));
    p.delete();
    if (pe === null) {
      return null;
    }
    return new JsiSkPathEffect(this.CanvasKit, pe);
  }
  MakePath2D(matrix, path) {
    const p = JsiSkPath.pathFromValue(path);
    const pe = this.CanvasKit.PathEffect.MakePath2D(JsiSkMatrix.fromValue(matrix), p);
    p.delete();
    if (pe === null) {
      return null;
    }
    return new JsiSkPathEffect(this.CanvasKit, pe);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkData.ts
class JsiSkData extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "Data");
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkDataFactory.ts
class JsiSkDataFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  fromURI(uri) {
    return fetch(uri).then((response) => response.arrayBuffer()).then((data) => new JsiSkData(this.CanvasKit, data));
  }
  fromBytes(bytes) {
    return new JsiSkData(this.CanvasKit, bytes);
  }
  fromBase64(base64) {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    return this.fromBytes(bytes);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkImageFactory.ts
class JsiSkImageFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  MakeNull() {
    return new JsiSkImage(this.CanvasKit, null);
  }
  MakeImageFromViewTag(viewTag) {
    const view = viewTag;
    console.log(view);
    return Promise.resolve(null);
  }
  MakeImageFromNativeBuffer(buffer, surface, image) {
    if (!isNativeBufferWeb(buffer)) {
      throw new Error("Invalid NativeBuffer");
    }
    if (!surface) {
      let img;
      if (buffer instanceof HTMLImageElement || buffer instanceof HTMLVideoElement || buffer instanceof ImageBitmap) {
        img = this.CanvasKit.MakeLazyImageFromTextureSource(buffer);
      } else if (buffer instanceof CanvasKitWebGLBuffer) {
        img = buffer.toImage();
      } else {
        img = this.CanvasKit.MakeImageFromCanvasImageSource(buffer);
      }
      return new JsiSkImage(this.CanvasKit, img);
    } else if (!image) {
      const img = surface.makeImageFromTextureSource(buffer);
      return new JsiSkImage(this.CanvasKit, img);
    } else {
      const img = surface.updateTextureFromSource(image, buffer);
      return new JsiSkImage(this.CanvasKit, img);
    }
  }
  MakeImageFromEncoded(encoded) {
    const image = this.CanvasKit.MakeImageFromEncoded(JsiSkData.fromValue(encoded));
    if (image === null) {
      return null;
    }
    return new JsiSkImage(this.CanvasKit, image);
  }
  MakeImageFromNativeTextureUnstable() {
    return throwNotImplementedOnRNWeb();
  }
  MakeImage(info, data, bytesPerRow) {
    const image = this.CanvasKit.MakeImage({
      alphaType: getEnum(this.CanvasKit, "AlphaType", info.alphaType),
      colorSpace: this.CanvasKit.ColorSpace.SRGB,
      colorType: getEnum(this.CanvasKit, "ColorType", info.colorType),
      height: info.height,
      width: info.width
    }, JsiSkData.fromValue(data), bytesPerRow);
    if (image === null) {
      return null;
    }
    return new JsiSkImage(this.CanvasKit, image);
  }
  MakeImageFromNativeTexture(_pointer) {
    return throwNotImplementedOnRNWeb();
  }
  MakeNativeTextureFromImage(_image) {
    return throwNotImplementedOnRNWeb();
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkSVG.ts
class JsiSkSVG extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "SVG");
  }
  width() {
    return this.ref.width;
  }
  height() {
    return this.ref.height;
  }
  [Symbol.dispose]() {
    if (this.ref.parentNode) {
      this.ref.parentNode.removeChild(this.ref);
    }
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkSVGFactory.ts
class JsiSkSVGFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  MakeFromData(data) {
    const decoder = new TextDecoder("utf-8");
    const str = decoder.decode(data.ref);
    return this.MakeFromString(str);
  }
  MakeFromString(str) {
    const parser = new DOMParser;
    const svgDoc = parser.parseFromString(str, "image/svg+xml");
    const svgElement = svgDoc.documentElement;
    const attrWidth = svgElement.getAttribute("width");
    const attrHeight = svgElement.getAttribute("height");
    let width = attrWidth ? parseFloat(attrWidth) : null;
    let height = attrHeight ? parseFloat(attrHeight) : null;
    const svgDataUrl = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(str);
    const img = new Image;
    img.src = svgDataUrl;
    img.style.display = "none";
    img.alt = "SVG Image";
    if (!width || !height) {
      const viewBox = svgElement.getAttribute("viewBox");
      if (viewBox) {
        const viewBoxValues = viewBox.split(" ");
        if (viewBoxValues.length === 4) {
          width = width || parseFloat(viewBoxValues[2]);
          height = height || parseFloat(viewBoxValues[3]);
        }
      }
    }
    if (width && height) {
      img.width = width;
      img.height = height;
    }
    img.onerror = (e) => {
      console.error("SVG failed to load", e);
    };
    document.body.appendChild(img);
    return new JsiSkSVG(this.CanvasKit, img);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkTextBlobFactory.ts
class JsiSkTextBlobFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  MakeFromText(str, font) {
    return new JsiSkTextBlob(this.CanvasKit, this.CanvasKit.TextBlob.MakeFromText(str, JsiSkFont.fromValue(font)));
  }
  MakeFromGlyphs(glyphs, font) {
    return new JsiSkTextBlob(this.CanvasKit, this.CanvasKit.TextBlob.MakeFromGlyphs(glyphs, JsiSkFont.fromValue(font)));
  }
  MakeFromRSXform(str, rsxforms, font) {
    return new JsiSkTextBlob(this.CanvasKit, this.CanvasKit.TextBlob.MakeFromRSXform(str, rsxforms.map((f) => Array.from(JsiSkRSXform.fromValue(f))).flat(), JsiSkFont.fromValue(font)));
  }
  MakeFromRSXformGlyphs(glyphs, rsxforms, font) {
    const transforms = rsxforms.flatMap((s) => Array.from(JsiSkRSXform.fromValue(s)));
    return new JsiSkTextBlob(this.CanvasKit, this.CanvasKit.TextBlob.MakeFromRSXformGlyphs(glyphs, transforms, JsiSkFont.fromValue(font)));
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkVerticesFactory.ts
var concat = (...arrays) => {
  let totalLength = 0;
  for (const arr of arrays) {
    totalLength += arr.length;
  }
  const result = new Float32Array(totalLength);
  let offset = 0;
  for (const arr of arrays) {
    result.set(arr, offset);
    offset += arr.length;
  }
  return result;
};
var MakeVertices = (CanvasKit, mode, positions, textureCoordinates, colors, indices, isVolatile) => new JsiSkVertices(CanvasKit, CanvasKit.MakeVertices(getEnum(CanvasKit, "VertexMode", mode), positions.map(({ x, y }) => [x, y]).flat(), (textureCoordinates || []).map(({ x, y }) => [x, y]).flat(), !colors ? null : colors.reduce((a, c) => concat(a, c)), indices, isVolatile));

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkTypefaceFontProvider.ts
class JsiSkTypefaceFontProvider extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "FontMgr");
  }
  matchFamilyStyle(_name, _style) {
    return throwNotImplementedOnRNWeb();
  }
  countFamilies() {
    return this.ref.countFamilies();
  }
  getFamilyName(index) {
    return this.ref.getFamilyName(index);
  }
  registerFont(typeface, familyName) {
    const strLen = lengthBytesUTF8(familyName) + 1;
    const strPtr = this.CanvasKit._malloc(strLen);
    stringToUTF8(this.CanvasKit, familyName, strPtr, strLen);
    this.ref._registerFont(typeface.ref, strPtr);
  }
}
var lengthBytesUTF8 = (str) => {
  const encoder = new TextEncoder;
  const utf8 = encoder.encode(str);
  return utf8.length;
};
var stringToUTF8 = (CanvasKit, str, outPtr, maxBytesToWrite) => {
  const encoder = new TextEncoder;
  const utf8 = encoder.encode(str);
  const heap = CanvasKit.HEAPU8;
  if (utf8.length > maxBytesToWrite) {
    throw new Error("Not enough space to write UTF8 encoded string");
  }
  for (let i = 0;i < utf8.length; i++) {
    heap[outPtr + i] = utf8[i];
  }
  if (utf8.length < maxBytesToWrite) {
    heap[outPtr + utf8.length] = 0;
  }
};

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkTypefaceFontProviderFactory.ts
class JsiSkTypefaceFontProviderFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  Make() {
    const tf = this.CanvasKit.TypefaceFontProvider.Make();
    return new JsiSkTypefaceFontProvider(this.CanvasKit, tf);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkFontMgr.ts
class JsiSkFontMgr extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "FontMgr");
  }
  dispose() {
    this[Symbol.dispose]();
  }
  countFamilies() {
    return this.ref.countFamilies();
  }
  getFamilyName(index) {
    return this.ref.getFamilyName(index);
  }
  matchFamilyStyle(_familyName, _fontStyle) {
    return throwNotImplementedOnRNWeb();
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkFontMgrFactory.ts
class JsiSkFontMgrFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  System() {
    const fontMgr = this.CanvasKit.TypefaceFontProvider.Make();
    if (!fontMgr) {
      throw new Error("Couldn't create system font manager");
    }
    return new JsiSkFontMgr(this.CanvasKit, fontMgr);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkAnimatedImage.ts
class JsiSkAnimatedImage extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "AnimatedImage");
  }
  decodeNextFrame() {
    return this.ref.decodeNextFrame();
  }
  currentFrameDuration() {
    return this.ref.currentFrameDuration();
  }
  getFrameCount() {
    return this.ref.getFrameCount();
  }
  getCurrentFrame() {
    const image = this.ref.makeImageAtCurrentFrame();
    if (image === null) {
      return null;
    }
    return new JsiSkImage(this.CanvasKit, image);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkAnimatedImageFactory.ts
class JsiSkAnimatedImageFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  MakeAnimatedImageFromEncoded(encoded) {
    const image = this.CanvasKit.MakeAnimatedImageFromEncoded(JsiSkData.fromValue(encoded));
    if (image === null) {
      return null;
    }
    return new JsiSkAnimatedImage(this.CanvasKit, image);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkParagraph.ts
class JsiSkParagraph extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "Paragraph");
  }
  getMinIntrinsicWidth() {
    return this.ref.getMinIntrinsicWidth();
  }
  getMaxIntrinsicWidth() {
    return this.ref.getMaxIntrinsicWidth();
  }
  getLongestLine() {
    return this.ref.getLongestLine();
  }
  layout(width) {
    this.ref.layout(width);
  }
  paint(canvas, x, y) {
    canvas.ref.drawParagraph(this.ref, x, y);
  }
  getHeight() {
    return this.ref.getHeight();
  }
  getAlphabeticBaseline() {
    return this.ref.getAlphabeticBaseline();
  }
  unresolvedCodepoints() {
    return this.ref.unresolvedCodepoints();
  }
  getMaxWidth() {
    return this.ref.getMaxWidth();
  }
  getGlyphPositionAtCoordinate(x, y) {
    return this.ref.getGlyphPositionAtCoordinate(x, y).pos;
  }
  getRectsForPlaceholders() {
    return this.ref.getRectsForPlaceholders().map(({ rect, dir }) => ({
      rect: new JsiSkRect(this.CanvasKit, rect),
      direction: dir.value
    }));
  }
  getRectsForRange(start, end, heightStyle = 0 /* Tight */, widthStyle = 0 /* Tight */) {
    return this.ref.getRectsForRange(start, end, { value: heightStyle }, { value: widthStyle }).map(({ rect }) => new JsiSkRect(this.CanvasKit, rect));
  }
  getLineMetrics() {
    return this.ref.getLineMetrics();
  }
  getPath(_lineNumber) {
    return throwNotImplementedOnRNWeb();
  }
  extendedVisit(_visitor) {
    return throwNotImplementedOnRNWeb();
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkTextStyle.ts
class JsiSkTextStyle {
  static toTextStyle(value) {
    return {
      backgroundColor: value.backgroundColor,
      color: value.color,
      decoration: value.decoration,
      decorationColor: value.decorationColor,
      decorationStyle: value.decorationStyle !== undefined ? { value: value.decorationStyle } : undefined,
      decorationThickness: value.decorationThickness,
      fontFamilies: value.fontFamilies,
      fontSize: value.fontSize,
      fontStyle: value.fontStyle ? {
        slant: value.fontStyle.slant !== undefined ? { value: value.fontStyle.slant } : undefined,
        weight: value.fontStyle.weight !== undefined ? { value: value.fontStyle.weight } : undefined,
        width: value.fontStyle.width !== undefined ? { value: value.fontStyle.width } : undefined
      } : undefined,
      fontFeatures: value.fontFeatures,
      foregroundColor: value.foregroundColor,
      fontVariations: value.fontVariations,
      halfLeading: value.halfLeading,
      heightMultiplier: value.heightMultiplier,
      letterSpacing: value.letterSpacing,
      locale: value.locale,
      shadows: value.shadows ? value.shadows.map((shadow) => ({
        blurRadius: shadow.blurRadius,
        color: shadow.color,
        offset: shadow.offset ? [shadow.offset.x, shadow.offset.y] : undefined
      })) : undefined,
      textBaseline: value.textBaseline !== undefined ? { value: value.textBaseline } : undefined,
      wordSpacing: value.wordSpacing
    };
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkParagraphBuilder.ts
class JsiSkParagraphBuilder extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "ParagraphBuilder");
  }
  addPlaceholder(width = 0, height = 0, alignment = 0 /* Baseline */, baseline = 0 /* Alphabetic */, offset = 0) {
    this.ref.addPlaceholder(width, height, { value: alignment }, { value: baseline }, offset);
    return this;
  }
  addText(text) {
    this.ref.addText(text);
    return this;
  }
  build() {
    return new JsiSkParagraph(this.CanvasKit, this.ref.build());
  }
  reset() {
    this.ref.reset();
  }
  pushStyle(style, foregroundPaint, backgroundPaint) {
    const textStyle = JsiSkTextStyle.toTextStyle(style);
    if (foregroundPaint || backgroundPaint) {
      const fg = foregroundPaint ? JsiSkPaint.fromValue(foregroundPaint) : this.makePaint(textStyle.color ?? Float32Array.of(0, 0, 0, 1));
      const bg = backgroundPaint ? JsiSkPaint.fromValue(backgroundPaint) : this.makePaint(textStyle.backgroundColor ?? Float32Array.of(0, 0, 0, 0));
      this.ref.pushPaintStyle(new this.CanvasKit.TextStyle(textStyle), fg, bg);
    } else {
      this.ref.pushStyle(new this.CanvasKit.TextStyle(textStyle));
    }
    return this;
  }
  pop() {
    this.ref.pop();
    return this;
  }
  makePaint(color) {
    const paint = new this.CanvasKit.Paint;
    paint.setColor(color);
    return paint;
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkParagraphStyle.ts
class JsiSkParagraphStyle {
  static toParagraphStyle(ck, value) {
    const textStyle = { color: ck.BLACK };
    if (value.textStyle) {
      Object.entries(JsiSkTextStyle.toTextStyle(value.textStyle)).forEach(([key, v]) => {
        if (v !== undefined) {
          textStyle[key] = v;
        }
      });
    }
    const ps = new ck.ParagraphStyle({ textStyle });
    ps.disableHinting = value.disableHinting ?? ps.disableHinting;
    ps.applyRoundingHack = value.applyRoundingHack ?? ps.applyRoundingHack;
    ps.ellipsis = value.ellipsis ?? ps.ellipsis;
    ps.heightMultiplier = value.heightMultiplier ?? ps.heightMultiplier;
    ps.maxLines = value.maxLines ?? ps.maxLines;
    ps.replaceTabCharacters = value.replaceTabCharacters ?? ps.replaceTabCharacters;
    ps.textAlign = value.textAlign !== undefined ? { value: value.textAlign } : ps.textAlign;
    ps.textDirection = value.textDirection !== undefined ? { value: value.textDirection === 1 /* LTR */ ? 1 : 0 } : ps.textDirection;
    ps.textHeightBehavior = value.textHeightBehavior !== undefined ? { value: value.textHeightBehavior } : ps.textHeightBehavior;
    ps.strutStyle = ps.strutStyle ?? {};
    ps.strutStyle.cssLineHeight = value.strutStyle?.cssLineHeight ?? ps.strutStyle.cssLineHeight;
    ps.strutStyle.fontFamilies = value.strutStyle?.fontFamilies ?? ps.strutStyle.fontFamilies;
    ps.strutStyle.fontSize = value.strutStyle?.fontSize ?? ps.strutStyle.fontSize;
    ps.strutStyle.heightMultiplier = value.strutStyle?.heightMultiplier ?? ps.strutStyle.heightMultiplier;
    ps.strutStyle.leading = value.strutStyle?.leading ?? ps.strutStyle.leading;
    ps.strutStyle.forceStrutHeight = value.strutStyle?.forceStrutHeight ?? ps.strutStyle.forceStrutHeight;
    ps.strutStyle.fontStyle = ps.strutStyle.fontStyle ?? {};
    ps.strutStyle.fontStyle.slant = value.strutStyle?.fontStyle?.slant !== undefined ? { value: value.strutStyle.fontStyle.slant } : ps.strutStyle.fontStyle.slant;
    ps.strutStyle.fontStyle.width = value.strutStyle?.fontStyle?.width !== undefined ? { value: value.strutStyle.fontStyle.width } : ps.strutStyle.fontStyle.width;
    ps.strutStyle.fontStyle.weight = value.strutStyle?.fontStyle?.weight !== undefined ? { value: value.strutStyle.fontStyle.weight } : ps.strutStyle.fontStyle.weight;
    ps.strutStyle.halfLeading = value.strutStyle?.halfLeading ?? ps.strutStyle.halfLeading;
    ps.strutStyle.strutEnabled = value.strutStyle?.strutEnabled ?? ps.strutStyle.strutEnabled;
    return ps;
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkParagraphBuilderFactory.ts
class JsiSkParagraphBuilderFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  Make(paragraphStyle, typefaceProvider) {
    const style = new this.CanvasKit.ParagraphStyle(JsiSkParagraphStyle.toParagraphStyle(this.CanvasKit, paragraphStyle ?? {}));
    if (typefaceProvider === undefined) {
      throw new Error("SkTypefaceFontProvider is required on React Native Web.");
    }
    const fontCollection = this.CanvasKit.FontCollection.Make();
    fontCollection.setDefaultFontManager(JsiSkTypefaceFontProvider.fromValue(typefaceProvider));
    fontCollection.enableFontFallback();
    return new JsiSkParagraphBuilder(this.CanvasKit, this.CanvasKit.ParagraphBuilder.MakeFromFontCollection(style, fontCollection));
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkNativeBufferFactory.ts
class JsiSkNativeBufferFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  MakeFromImage(image) {
    const info = image.getImageInfo();
    const uint8ClampedArray = new Uint8ClampedArray(image.readPixels());
    const imageData = new ImageData(uint8ClampedArray, info.width, info.height);
    const canvas = new OffscreenCanvas(info.width, info.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Failed to get 2d context from canvas");
    }
    ctx.putImageData(imageData, 0, 0);
    return canvas;
  }
  MakeTestBuffer(width, height) {
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0;y < height; y++) {
      for (let x = 0;x < width; x++) {
        const i = (y * width + x) * 4;
        pixels[i + 0] = Math.floor(x * 255 / Math.max(width - 1, 1));
        pixels[i + 1] = Math.floor(y * 255 / Math.max(height - 1, 1));
        pixels[i + 2] = x + y & 32 ? 220 : 30;
        pixels[i + 3] = 255;
      }
    }
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Failed to get 2d context from canvas");
    }
    ctx.putImageData(new ImageData(pixels, width, height), 0, 0);
    return canvas;
  }
  Release(_nativeBuffer) {}
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/CanvasKitWebGLBufferImpl.ts
class CanvasKitWebGLBufferImpl extends CanvasKitWebGLBuffer {
  surface;
  source;
  image = null;
  constructor(surface, source) {
    super();
    this.surface = surface;
    this.source = source;
  }
  toImage() {
    if (this.image === null) {
      this.image = this.surface.makeImageFromTextureSource(this.source);
    }
    if (this.image === null) {
      throw new Error("Failed to create image from texture source");
    }
    this.surface.updateTextureFromSource(this.image, this.source);
    return this.image;
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiVideo.ts
var createVideo = async (CanvasKit, url) => {
  const video = document.createElement("video");
  return new Promise((resolve, reject) => {
    video.src = url;
    video.style.display = "none";
    video.crossOrigin = "anonymous";
    video.volume = 0;
    video.addEventListener("loadedmetadata", () => {
      document.body.appendChild(video);
      resolve(new JsiVideo(new JsiSkImageFactory(CanvasKit), video));
    });
    video.addEventListener("error", () => {
      reject(new Error(`Failed to load video from URL: ${url}`));
    });
  });
};

class JsiVideo {
  ImageFactory;
  videoElement;
  __typename__ = "Video";
  webglBuffer = null;
  constructor(ImageFactory, videoElement) {
    this.ImageFactory = ImageFactory;
    this.videoElement = videoElement;
    document.body.appendChild(this.videoElement);
  }
  duration() {
    return this.videoElement.duration * 1000;
  }
  framerate() {
    return throwNotImplementedOnRNWeb();
  }
  currentTime() {
    return this.videoElement.currentTime * 1000;
  }
  setSurface(surface) {
    this.webglBuffer = new CanvasKitWebGLBufferImpl(surface, this.videoElement);
  }
  nextImage() {
    return this.ImageFactory.MakeImageFromNativeBuffer(this.webglBuffer ? this.webglBuffer : this.videoElement);
  }
  seek(time) {
    if (isNaN(time)) {
      throw new Error(`Invalid time: ${time}`);
    }
    this.videoElement.currentTime = time / 1000;
  }
  rotation() {
    return 0;
  }
  size() {
    return {
      width: this.videoElement.videoWidth,
      height: this.videoElement.videoHeight
    };
  }
  pause() {
    this.videoElement.pause();
  }
  play() {
    this.videoElement.play();
  }
  setVolume(volume) {
    this.videoElement.volume = volume;
  }
  setLooping(looping) {
    this.videoElement.loop = looping;
  }
  isPlaying() {
    return !this.videoElement.paused && !this.videoElement.ended;
  }
  [Symbol.dispose]() {
    if (this.videoElement.parentNode) {
      this.videoElement.parentNode.removeChild(this.videoElement);
    }
  }
  dispose() {
    this[Symbol.dispose]();
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkottieAnimation.ts
class JsiSkottieAnimation extends HostObject {
  constructor(CanvasKit, ref) {
    super(CanvasKit, ref, "SkottieAnimation");
  }
  getOpacityProps() {
    return this.ref.getOpacityProps();
  }
  getTextProps() {
    return this.ref.getTextProps();
  }
  getColorProps() {
    return this.ref.getColorProps().map(({ key, value }) => ({ key, value: Color(value) }));
  }
  getTransformProps() {
    return this.ref.getTransformProps().map(({ key, value }) => ({
      key,
      value: {
        anchor: { x: value.anchor[0], y: value.anchor[1] },
        position: { x: value.position[0], y: value.position[1] },
        scale: { x: value.scale[0], y: value.scale[1] },
        rotation: value.rotation,
        skew: value.skew,
        skewAxis: value.skew_axis
      }
    }));
  }
  setColor(key, color) {
    return this.ref.setColor(key, color);
  }
  setText(key, text, size) {
    return this.ref.setText(key, text, size);
  }
  setOpacity(key, opacity) {
    return this.ref.setOpacity(key, opacity);
  }
  setTransform(key, anchor, position, scale, rotation, skew, skewAxis) {
    const a = Float32Array.of(anchor.x, anchor.y);
    const p = Float32Array.of(position.x, position.y);
    const s = Float32Array.of(scale.x, scale.y);
    return this.ref.setTransform(key, a, p, s, rotation, skew, skewAxis);
  }
  getSlotInfo() {
    return this.ref.getSlotInfo();
  }
  setColorSlot(key, color) {
    return this.ref.setColorSlot(key, color);
  }
  setScalarSlot(key, scalar) {
    return this.ref.setScalarSlot(key, scalar);
  }
  setVec2Slot(key, vec2) {
    return this.ref.setVec2Slot(key, Float32Array.of(vec2.x, vec2.y));
  }
  setTextSlot(key, text) {
    const txt = {
      typeface: text.typeface && text.typeface instanceof JsiSkTypeface ? text.typeface.ref : null,
      text: text.text ?? "",
      textSize: text.textSize ?? 0,
      minTextSize: text.minTextSize ?? 0,
      maxTextSize: text.maxTextSize ?? Number.MAX_VALUE,
      strokeWidth: text.strokeWidth ?? 0,
      lineHeight: text.lineHeight ?? 0,
      lineShift: text.lineShift ?? 0,
      ascent: text.ascent,
      maxLines: text.maxLines,
      horizAlign: this.CanvasKit.TextAlign.Left,
      vertAlign: this.CanvasKit.VerticalTextAlign.Top,
      strokeJoin: this.CanvasKit.StrokeJoin.Miter,
      direction: this.CanvasKit.TextDirection.LTR,
      linebreak: this.CanvasKit.LineBreakType.HardLineBreak,
      resize: this.CanvasKit.ResizePolicy.None,
      boundingBox: text.boundingBox ? this.CanvasKit.XYWHRect(text.boundingBox.x, text.boundingBox.y, text.boundingBox.width, text.boundingBox.height) : [0, 0, 0, 0],
      fillColor: text.fillColor ? Color(text.fillColor) : this.CanvasKit.TRANSPARENT,
      strokeColor: text.strokeColor ? Color(text.strokeColor) : this.CanvasKit.TRANSPARENT
    };
    return this.ref.setTextSlot(key, txt);
  }
  setImageSlot(key, assetName) {
    return this.ref.setImageSlot(key, assetName);
  }
  getColorSlot(key) {
    const color = this.ref.getColorSlot(key);
    return color;
  }
  getScalarSlot(key) {
    return this.ref.getScalarSlot(key);
  }
  getVec2Slot(key) {
    const vec2 = this.ref.getVec2Slot(key);
    if (!vec2) {
      return null;
    }
    return { x: vec2[0], y: vec2[1] };
  }
  getTextSlot(key) {
    const result = this.ref.getTextSlot(key);
    const textSlot = {};
    if (result) {
      if (result.typeface) {
        textSlot.typeface = new JsiSkTypeface(this.CanvasKit, result.typeface);
      }
      if (result.text) {
        textSlot.text = result.text;
      }
      if (result.textSize !== undefined) {
        textSlot.textSize = result.textSize;
      }
      if (result.minTextSize !== undefined) {
        textSlot.minTextSize = result.minTextSize;
      }
      if (result.maxTextSize !== undefined) {
        textSlot.maxTextSize = result.maxTextSize;
      }
      if (result.strokeWidth !== undefined) {
        textSlot.strokeWidth = result.strokeWidth;
      }
      if (result.lineHeight !== undefined) {
        textSlot.lineHeight = result.lineHeight;
      }
      if (result.lineShift !== undefined) {
        textSlot.lineShift = result.lineShift;
      }
      if (result.ascent !== undefined) {
        textSlot.ascent = result.ascent;
      }
      if (result.maxLines !== undefined) {
        textSlot.maxLines = result.maxLines;
      }
    }
    return textSlot;
  }
  duration() {
    return this.ref.duration();
  }
  fps() {
    return this.ref.fps();
  }
  render(canvas, dstRect) {
    const [width, height] = this.ref.size();
    this.ref.render(canvas.ref, dstRect && dstRect instanceof JsiSkRect ? dstRect.ref : Float32Array.of(0, 0, width, height));
  }
  seekFrame(frame, damageRect) {
    const result = this.ref.seekFrame(frame);
    if (damageRect && damageRect instanceof JsiSkRect) {
      damageRect.ref[0] = result[0];
      damageRect.ref[1] = result[1];
      damageRect.ref[2] = result[2];
      damageRect.ref[3] = result[3];
    }
  }
  size() {
    const [width, height] = this.ref.size();
    return { width, height };
  }
  version() {
    return this.ref.version();
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkottieFactory.ts
class JsiSkottieFactory extends Host {
  constructor(CanvasKit) {
    super(CanvasKit);
  }
  Make(json, assets) {
    const rawAssets = {};
    for (const [key, value] of Object.entries(assets ?? {})) {
      rawAssets[key] = value.ref;
    }
    const animation = this.CanvasKit.MakeManagedAnimation(json, rawAssets);
    if (!animation) {
      throw new Error("Failed to create SkottieAnimation");
    }
    return new JsiSkottieAnimation(this.CanvasKit, animation);
  }
}

// vendor/react-native-skia/upstream/packages/skia/src/skia/web/JsiSkia.ts
var JsiSkApi = (CanvasKit) => ({
  Point: (x, y) => new JsiSkPoint(CanvasKit, Float32Array.of(x, y)),
  RuntimeShaderBuilder: (_) => {
    return throwNotImplementedOnRNWeb();
  },
  RRectXY: (rect, rx, ry) => new JsiSkRRect(CanvasKit, rect, rx, ry),
  RSXform: (scos, ssin, tx, ty) => new JsiSkRSXform(CanvasKit, Float32Array.of(scos, ssin, tx, ty)),
  RSXformFromRadians: (scale, r, tx, ty, px, py) => {
    const s = Math.sin(r) * scale;
    const c = Math.cos(r) * scale;
    return new JsiSkRSXform(CanvasKit, Float32Array.of(c, s, tx - c * px + s * py, ty - s * px - c * py));
  },
  Color,
  ContourMeasureIter: (path, forceClosed, resScale) => (() => {
    const p = JsiSkPath.pathFromValue(path);
    const iter = new JsiSkContourMeasureIter(CanvasKit, new CanvasKit.ContourMeasureIter(p, forceClosed, resScale));
    p.delete();
    return iter;
  })(),
  Paint: () => {
    const paint = new JsiSkPaint(CanvasKit, new CanvasKit.Paint);
    paint.setAntiAlias(true);
    return paint;
  },
  PictureRecorder: () => new JsiSkPictureRecorder(CanvasKit, new CanvasKit.PictureRecorder),
  Picture: new JsiSkPictureFactory(CanvasKit),
  Path: new JsiSkPathFactory(CanvasKit),
  PathBuilder: new JsiSkPathBuilderFactory(CanvasKit),
  Matrix: (matrix) => new JsiSkMatrix(CanvasKit, matrix ? Float32Array.of(...matrix) : Float32Array.of(...CanvasKit.Matrix.identity())),
  ColorFilter: new JsiSkColorFilterFactory(CanvasKit),
  Font: (typeface, size) => new JsiSkFont(CanvasKit, new CanvasKit.Font(typeface === undefined ? null : JsiSkTypeface.fromValue(typeface), size)),
  Typeface: new JsiSkTypefaceFactory(CanvasKit),
  MaskFilter: new JsiSkMaskFilterFactory(CanvasKit),
  RuntimeEffect: new JsiSkRuntimeEffectFactory(CanvasKit),
  ImageFilter: new JsiSkImageFilterFactory(CanvasKit),
  Shader: new JsiSkShaderFactory(CanvasKit),
  PathEffect: new JsiSkPathEffectFactory(CanvasKit),
  MakeVertices: MakeVertices.bind(null, CanvasKit),
  Data: new JsiSkDataFactory(CanvasKit),
  Image: new JsiSkImageFactory(CanvasKit),
  AnimatedImage: new JsiSkAnimatedImageFactory(CanvasKit),
  SVG: new JsiSkSVGFactory(CanvasKit),
  TextBlob: new JsiSkTextBlobFactory(CanvasKit),
  XYWHRect: (x, y, width, height) => {
    return new JsiSkRect(CanvasKit, CanvasKit.XYWHRect(x, y, width, height));
  },
  Surface: new JsiSkSurfaceFactory(CanvasKit),
  TypefaceFontProvider: new JsiSkTypefaceFontProviderFactory(CanvasKit),
  FontMgr: new JsiSkFontMgrFactory(CanvasKit),
  ParagraphBuilder: new JsiSkParagraphBuilderFactory(CanvasKit),
  NativeBuffer: new JsiSkNativeBufferFactory(CanvasKit),
  Skottie: new JsiSkottieFactory(CanvasKit),
  Video: createVideo.bind(null, CanvasKit),
  Recorder: () => {
    return throwNotImplementedOnRNWeb();
  },
  getNativeDevice: () => {
    return throwNotImplementedOnRNWeb();
  }
});
export {
  AlphaType,
  BlendMode,
  BlurStyle,
  CanvasKitWebGLBuffer,
  CatmullRomCubicSampling,
  ClipOp,
  ColorChannel,
  ColorSpace,
  ColorType,
  CubicSampling,
  FillType,
  FilterMode,
  FontEdging,
  FontHinting,
  FontSlant,
  FontStyle,
  FontWeight,
  FontWidth,
  ImageFormat,
  InputState,
  JsiSkApi,
  JsiSkSurface,
  LineBreakType,
  MakeCubic,
  Matrix4,
  MipmapMode,
  MitchellCubicSampling,
  ModifierKey,
  PaintStyle,
  Path1DEffectStyle,
  PathOp,
  PathVerb,
  PlaceholderAlignment,
  PointMode,
  RectHeightStyle,
  RectWidthStyle,
  ResizePolicy,
  SaveLayerFlag,
  StrokeCap,
  StrokeJoin,
  TextAlign,
  TextBaseline,
  TextDecoration,
  TextDecorationStyle,
  TextDirection,
  TextHeightBehavior,
  TileMode,
  VertexMode,
  VerticalTextAlign,
  convertToAffineMatrix,
  convertToColumnMajor,
  convertToColumnMajor3,
  invert4,
  isColorFilter,
  isCubicSampling,
  isImageFilter,
  isMaskFilter,
  isMatrix,
  isNativeBufferAddr,
  isNativeBufferNode,
  isNativeBufferWeb,
  isPaint,
  isPath,
  isPathEffect,
  isRNModule,
  isRRect,
  isRect,
  isShader,
  mapPoint3d,
  matrixVecMul4,
  multiply4,
  perspective,
  pivot,
  processTransform,
  processTransform3d,
  processUniforms,
  rotateX,
  rotateY,
  rotateZ,
  scale,
  setupCamera,
  toDegrees,
  toMatrix3,
  translate,
  unwrapModule
};
