export const MAIN_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUv;

uniform vec2 uCanvasSize;   // (1752, 2336)
uniform vec2 uViewportSize; // framebuffer pixels (w, h)
uniform vec2 uCameraPan;    // screen-space pixel pan (dx, dy)
uniform float uCameraZoom;  // zoom scale (1.0 = fit height)

out vec2 vUv;
out vec2 vCanvasNorm;

void main() {
  // Fit model height cleanly inside viewport with subtle vertical breathing room
  float fitScale = min(uViewportSize.x / uCanvasSize.x, uViewportSize.y / uCanvasSize.y) * 0.94 * uCameraZoom;
  vec2 centered = aPos - uCanvasSize * 0.5;
  vec2 screenPx = centered * fitScale + uCameraPan;

  vec2 ndc = vec2(
    (screenPx.x / (uViewportSize.x * 0.5)),
    -(screenPx.y / (uViewportSize.y * 0.5))
  );

  gl_Position = vec4(ndc, 0.0, 1.0);
  vUv = aUv;
  vCanvasNorm = aPos / uCanvasSize;
}
`;

export const MAIN_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;
in vec2 vCanvasNorm;

uniform sampler2D uTex;
uniform sampler2D uClipMaskTex;
uniform vec2 uViewportSize;
uniform float uOpacity;
uniform int uUseClipMask;
uniform int uBlendMode;         // 0 = normal, 1 = multiply
uniform int uShaderRole;        // 0 = standard, 1 = holo_skirt, 2 = gold_acc, 3 = torso_neck
uniform float uHoloEnabled;     // 0.0 or 1.0
uniform float uHoloStrength;    // 0.0 .. 1.5
uniform vec2 uViewAngle;        // (viewAngleX, viewAngleY)
uniform float uSkirtPhase;
uniform float uTimeSec;
uniform float uShadingEnabled;  // 0.0 or 1.0
uniform float uShadingStrength; // 0.0 .. 1.5
uniform vec2 uHeadYawPitch;     // (yaw -1..1, pitch -1..1)

out vec4 fragColor;

vec3 iridescencePalette(float t) {
  // Refined pastel holographic organza spectrum (cyan -> lilac -> rose -> champagne)
  vec3 a = vec3(0.68, 0.72, 0.88);
  vec3 b = vec3(0.30, 0.26, 0.24);
  vec3 c = vec3(1.0, 1.0, 1.0);
  vec3 d = vec3(0.55, 0.80, 0.12);
  return a + b * cos(6.2831853 * (c * t + d));
}

void main() {
  // Discard outside padded UV margin cleanly
  if (vUv.x < 0.0 || vUv.x > 1.0 || vUv.y < 0.0 || vUv.y > 1.0) {
    discard;
  }

  vec4 tex = texture(uTex, vUv);
  float alpha = tex.a * uOpacity;

  if (uUseClipMask == 1) {
    vec2 screenUv = gl_FragCoord.xy / uViewportSize;
    float maskA = texture(uClipMaskTex, screenUv).a;
    alpha *= maskA;
  }

  if (alpha < 0.002) {
    discard;
  }

  vec3 rgb = tex.rgb;

  // View-angle-responsive Holographic Iridescence on Skirt_Inner_Holo (with A/B toggle!)
  if (uShaderRole == 1 && uHoloEnabled > 0.5 && uHoloStrength > 0.001) {
    float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
    float midBrightMask = smoothstep(0.28, 0.72, lum);
    float foldWave = sin(vUv.x * 26.0 + vUv.y * 5.0 + uSkirtPhase * 3.8 + uViewAngle.x * 3.2);
    float phase = vUv.x * 0.95 + vUv.y * 0.45 + uViewAngle.x * 0.55 + uViewAngle.y * 0.35 + uSkirtPhase * 0.42 + uTimeSec * 0.12;
    vec3 irid = iridescencePalette(phase);

    float sheenBand = pow(max(0.0, 0.5 + 0.5 * foldWave), 4.0);
    float sparkle = pow(max(0.0, sin(vUv.x * 68.0 - vUv.y * 34.0 + uViewAngle.x * 7.5 + uTimeSec * 1.4)), 14.0);

    float mixAmt = clamp(uHoloStrength * 0.34 * midBrightMask, 0.0, 0.55);
    rgb = mix(rgb, mix(rgb, irid, 0.65) + irid * sheenBand * 0.22 + vec3(0.95, 0.96, 1.0) * sparkle * 0.16, mixAmt);
    rgb = clamp(rgb, 0.0, 1.0);
  } else if (uShaderRole == 2 && uHoloEnabled > 0.5 && uHoloStrength > 0.001) {
    // Subtle metallic gold glint on Hair_Star_Clip
    float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
    float glintPos = sin((vUv.x + vUv.y) * 5.0 + uViewAngle.x * 4.5 + uTimeSec * 1.1);
    float glint = pow(max(0.0, glintPos), 12.0) * smoothstep(0.35, 0.75, lum);
    rgb = clamp(rgb + vec3(1.0, 0.93, 0.72) * glint * 0.26 * uHoloStrength, 0.0, 1.0);
  } else if (uShaderRole == 3) {
    // Root visual fix for Torso_Upper neck skin & shadow continuity:
    // The raw Torso_Upper texture has its entire neck (y=822..918) baked as flat dark salmon
    // RGB(220,162,161) — 60 lum points darker than Head_Face RGB(254,240,228).
    // Reconstruct face-matched porcelain neck skin + cast a soft dynamic chin shadow that
    // moves naturally with uHeadYawPitch, and warm the harsh dark upper-neck border ink!
    float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
    float neckUvY = 1.0 - smoothstep(0.112, 0.140, vUv.y);
    float neckUvX = 1.0 - smoothstep(0.088, 0.128, abs(vUv.x - 0.5));
    float inNeckRegion = neckUvY * neckUvX;
    if (inNeckRegion > 0.001) {
      // Mask strictly selects the baked neck skin (excludes black choker & dark ink outlines)
      float isNeckSkin = smoothstep(0.48, 0.62, lum) * smoothstep(0.08, 0.17, rgb.r - rgb.b);
      float skinMask = inNeckRegion * isNeckSkin;

      // Dynamic U/V-shaped chin cast shadow that follows head yaw & lifts when looking up
      float sx = (vUv.x - (0.5 + uHeadYawPitch.x * 0.030)) / 0.066;
      float shadowBottom = 0.064 - uHeadYawPitch.y * 0.032 - sx * sx * 0.022;
      float chinShadow = 1.0 - smoothstep(shadowBottom - 0.026, shadowBottom + 0.028, vUv.y);
      // Soft cylindrical ambient shading on neck sides so it reads as a 3D cylinder
      float cylEdge = clamp(abs(vUv.x - 0.5) / 0.084, 0.0, 1.0);
      float totalShadow = clamp(max(chinShadow * 0.82, cylEdge * cylEdge * 0.34), 0.0, 1.0);

      vec3 litNeckSkin = vec3(0.992, 0.928, 0.882);    // Matches Head_Face warm ivory skin
      vec3 shadedNeckSkin = vec3(0.912, 0.742, 0.722); // Soft warm-peach cast shadow (not muddy brown)
      vec3 harmonizedSkin = mix(litNeckSkin, shadedNeckSkin, totalShadow);
      rgb = mix(rgb, harmonizedSkin, skinMask * 0.88);

      // Soften harsh dark-black upper neck side borders toward warm anime lineart matching jawline
      float isUpperNeckEdge = inNeckRegion * (1.0 - smoothstep(0.070, 0.108, vUv.y)) * (1.0 - smoothstep(0.28, 0.52, lum));
      vec3 warmJawInk = vec3(0.54, 0.34, 0.36);
      rgb = mix(rgb, max(rgb, warmJawInk), isUpperNeckEdge * 0.55);
    }
  }

  // Sculptural 2.5D Volumetric Turn Shading (breaks flat-card feel while preserving crisp ink lineart)
  if (uBlendMode == 0 && uShadingEnabled > 0.5 && uShadingStrength > 0.001) {
    float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
    // Protect dark ink lineart so outlines stay pure and sharp
    float lineProtect = smoothstep(0.16, 0.42, lum);
    float side = clamp((vCanvasNorm.x - 0.5) * 3.0, -1.0, 1.0);
    // Anchor vertical shading pivot at chest/shoulder height (0.45) so head & neck receive
    // unified lighting instead of flipping from bright to dark across the jaw-neck seam!
    float vert = clamp((vCanvasNorm.y - 0.45) * 2.0, -1.0, 1.0);

    // Far side softly recedes into cool ambient shadow; near side catches warm studio key light
    float turnShade = side * uHeadYawPitch.x * 0.068 + vert * uHeadYawPitch.y * 0.022;
    float shadeAmt = clamp(turnShade * uShadingStrength * lineProtect, -0.09, 0.08);

    vec3 shadowTint = vec3(0.92, 0.94, 1.0);
    vec3 rimTint = vec3(1.0, 0.98, 0.95);
    if (shadeAmt > 0.0) {
      // Far side subtle shadow
      rgb = mix(rgb, rgb * shadowTint * 0.86, shadeAmt * 4.8);
    } else {
      // Near side gentle studio fill/rim
      rgb = clamp(rgb + rimTint * (-shadeAmt) * 0.45, 0.0, 1.0);
    }
  }

  // Output premultiplied RGB:
  //   - Normal blend (ONE, ONE_MINUS_SRC_ALPHA): C_out = rgb*a + C_dst*(1-a)
  //   - Multiply blend (DST_COLOR, ONE_MINUS_SRC_ALPHA, ZERO, ONE): C_out = C_dst*(rgb*a + 1 - a)
  fragColor = vec4(rgb * alpha, alpha);
}
`;

export const MASK_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;
uniform sampler2D uTex;
uniform float uOpacity;
out vec4 fragColor;

void main() {
  if (vUv.x < 0.0 || vUv.x > 1.0 || vUv.y < 0.0 || vUv.y > 1.0) {
    discard;
  }
  float a = texture(uTex, vUv).a * uOpacity;
  if (a < 0.002) {
    discard;
  }
  fragColor = vec4(a, a, a, a);
}
`;

export const WIREFRAME_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform vec4 uWireColor;
out vec4 fragColor;

void main() {
  fragColor = uWireColor;
}
`;
