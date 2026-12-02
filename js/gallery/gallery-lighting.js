(function (global) {
  'use strict';

  /**
   * GalleryLighting — physically based museum lighting for the wall-slide hall.
   *
   * Reproduces the look of a white-cube gallery lit by ceiling track spots:
   *   1. Ceiling track spots placed with the museum "30° rule"
   *      (beam meets the artwork centre 30° off vertical → minimal glare/shadow).
   *   2. Boundary-free TIR / Solite diffuser photometry: pure Gaussian + gentle
   *      stray-halo intensity I(θ) = w·exp(−k₁(1−cosθ)) + (1−w)·exp(−k₂(1−cosθ))
   *      with zero hard step cutoff, plus a recessed cylindrical snoot / baffle
   *      whose exit pupil eclipses wide off-axis rays so the beam neck stays tight.
   *   3. Irradiance on a plane  E = I(θ) · V_snoot(θ) · cos(α) / d²  (inverse-square + Lambert).
   *   4. Indirect (inter-reflected) ambient light with corner ambient occlusion.
   *   5. Colour temperature (3000 K spots, 3900 K ambient LEDs) in linear light,
   *      white-balanced, ACES filmic tone mapping, sRGB encoding, dithering.
   *   6. Glossy floor: exact mirror image + Schlick Fresnel
   *      R(θ) = R0 + (1 − R0)(1 − cosθ)^5  + roughness blur that grows with distance.
   *   7. Exact 3D convex-hull ray-box soft shadows + hemispherical crevice AO
   *      projected from every track spot and composited in linear light.
   */

  const DEG = Math.PI / 180;
  const VINYL_TEXT_SELECTORS = [
    '.title-wall-line',
    '.title-wall-sidemeta span',
    '.title-wall-sub span',
    '.statement-kicker',
    '.statement-heading',
    '.statement-paragraphs p',
    '.statement-quote',
    '.statement-signature',
    '.credit-quote',
    '.credit-line',
    '.btn-credit-link'
  ].join(', ');

  function smoothstepRange(e0, e1, x) {
    if (e1 <= e0) return 1;
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  }

  /**
   * Transform-immune & CSS-zoom-aware box of `node` in `station` wall coordinates.
   * `contentEl` shares any entrance/exit scale transform with `node`, so dividing
   * bounding-rect deltas by `contentScale` cancels transient transforms while
   * preserving CSS `zoom` (e.g. `zoom: 0.5` on `.wall-label`).
   */
  function layoutBoxInStation(node, station, contentEl) {
    const ref = contentEl && contentEl !== node && contentEl.contains(node) ? contentEl : null;
    if (ref && ref.offsetWidth > 0) {
      const cr = ref.getBoundingClientRect();
      const nr = node.getBoundingClientRect();
      const contentScale = cr.width / ref.offsetWidth || 1;
      if (nr.width > 0) {
        return {
          x: ref.offsetLeft + (nr.left - cr.left) / contentScale,
          y: ref.offsetTop + (nr.top - cr.top) / contentScale,
          w: nr.width / contentScale,
          h: nr.height / contentScale
        };
      }
    }
    let x = 0;
    let y = 0;
    for (let el = node; el && el !== station; el = el.offsetParent) {
      x += el.offsetLeft;
      y += el.offsetTop;
    }
    return { x, y, w: node.offsetWidth, h: node.offsetHeight };
  }

  /* ------------------------------------------------------------------------
     Colour science
     ------------------------------------------------------------------------ */
  function srgbToLinear(c) {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function linearToSrgb(c) {
    return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  }

  function hexToLinear(hex) {
    const n = parseInt(hex.replace('#', ''), 16);
    return [
      srgbToLinear(((n >> 16) & 255) / 255),
      srgbToLinear(((n >> 8) & 255) / 255),
      srgbToLinear((n & 255) / 255)
    ];
  }

  function luminance(c) {
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }

  /** CIE mesopic chromatic retention [1 - maxDesat .. 1] (Hunt/Purkinje effect, zero blur). */
  function mesopicSaturation(lux, preset) {
    if (!preset.mesopicMaxDesat || lux >= preset.mesopicHighLux) return 1;
    const m = smoothstepRange(preset.mesopicLowLux, preset.mesopicHighLux, lux);
    return 1 - preset.mesopicMaxDesat * (1 - m);
  }

  function applyMesopicToCssColor(cssColor, saturation, multipliers) {
    const rgb = cssColor && cssColor.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i);
    if (!rgb) return cssColor;

    const [, r, g, b, alpha = '1'] = rgb;
    const linear = [r, g, b].map((value) => srgbToLinear(Number(value) / 255));
    const gray = luminance(linear);
    const channels = linear.map((value, i) => {
      const srgb = linearToSrgb(Math.max(0, gray + (value - gray) * saturation));
      return Math.round(Math.min(255, Math.max(0, srgb * (multipliers ? multipliers[i] : 255))));
    });
    return Number(alpha) < 0.999 ? `rgba(${channels.join(', ')}, ${alpha})` : `rgb(${channels.join(', ')})`;
  }

  /** Black-body colour (Tanner Helland fit) → linear RGB normalised to Y = 1. */
  function kelvinToLinear(kelvin) {
    const t = kelvin / 100;
    let r;
    let g;
    let b;
    if (t <= 66) {
      r = 255;
      g = 99.4708025861 * Math.log(t) - 161.1195681661;
      b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
    } else {
      r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
      g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
      b = 255;
    }
    const c = [r, g, b].map((v) => srgbToLinear(Math.min(255, Math.max(0, v)) / 255));
    const y = luminance(c);
    return c.map((v) => v / y);
  }

  /** Light colour as seen by a camera white-balanced to `wbKelvin`. */
  function lightColor(kelvin, wbKelvin) {
    const c = kelvinToLinear(kelvin);
    const w = kelvinToLinear(wbKelvin);
    const out = [c[0] / w[0], c[1] / w[1], c[2] / w[2]];
    const y = luminance(out);
    return out.map((v) => v / y);
  }

  // ACES filmic curve (Narkowicz) + sRGB OETF baked into one lookup table.
  const LUT_SIZE = 4096;
  const LUT_MAX = 8;
  const TONE_LUT = new Float32Array(LUT_SIZE + 2);
  for (let i = 0; i <= LUT_SIZE + 1; i += 1) {
    const x = (i / LUT_SIZE) * LUT_MAX;
    const y = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
    TONE_LUT[i] = linearToSrgb(Math.min(1, Math.max(0, y))) * 255;
  }

  /** scene-linear value → display sRGB (0‥255 float). */
  function tone(x) {
    if (x <= 0) return 0;
    const f = x * (LUT_SIZE / LUT_MAX);
    if (f >= LUT_SIZE) return TONE_LUT[LUT_SIZE];
    const i = f | 0;
    return TONE_LUT[i] + (TONE_LUT[i + 1] - TONE_LUT[i]) * (f - i);
  }

  /* ------------------------------------------------------------------------
     Lighting presets (one per wall theme)
     ------------------------------------------------------------------------ */
  const PRESETS = {
    'warm-gallery': {
      // Surfaces (sRGB albedo)
      wallAlbedo: '#f6f5f2',
      floorAlbedo: '#eceae6',
      ceilingAlbedo: '#f7f6f4',
      // Light sources
      ambientLux: 170, // inter-reflected light of a white room + linear LEDs
      ambientKelvin: 3980,
      spotLux: 295, // gentle museum accent ratio with clearly legible soft wash above each canvas
      textWallLuxScale: 0.36, // curatorial wall-wash on text walls (gentle, zero glare)
      textBeamScale: 1.48, // wide asymmetric-style wall-wash lens for even copy illumination
      spotKelvin: 2980,
      whiteBalanceK: 3700,
      beamHalfDeg: 12.5, // FWHM/2 = 50 % intensity (collimated narrow-medium museum optic)
      maxBeamHalfDeg: 17.5, // upper cap so wide artworks never force a floody neck
      haloWeight: 0.12, // soft lens / air-scatter veil around the Gaussian core
      haloSpread: 2.2, // halo HWHM multiplier relative to core beamHalfDeg
      snootAspect: 0.8, // baffle depth / aperture diameter → trims stray upper-wall neck
      aimDeg: 30, // museum 30° rule
      // Camera
      hotTarget: 2.25,
      surfaceHotTarget: 1.05,
      mesopicLowLux: 0,
      mesopicHighLux: 0,
      mesopicMaxDesat: 0,
      // Ambient distribution over wall height
      ambBase: 0.92,
      ambTop: 0.14,
      ambBottom: 0.07,
      aoFloor: 0.24,
      aoCeil: 0.18,
      ceilAmb: 0.88,
      ceilBounce: 0.42,
      // Floor: polished white epoxy
      floorR0: 0.06,
      floorRoughness: 0.045,
      floorAmb: 0.68,
      floorBounce: 0.26,
      floorAO: 0.3,
      reflectGain: 2.3,
      // Shadows
      sourceDiamM: 0.075,
      shadowGain: 1.05,
      aoShadow: 0.1,
      shadowGamma: 1.85,
      aoStrength: 0.42,
      labelAoStrength: 0.55
    },
    'dark-gallery': {
      wallAlbedo: '#27292d',
      floorAlbedo: '#1a1b1e',
      ceilingAlbedo: '#131417',
      ambientLux: 7.8,
      ambientKelvin: 4550, // 4000 K room bounce + subtle Purkinje cool shift in shadow
      spotLux: 285,
      textWallLuxScale: 0.36, // keep wall hotspots below the lettering in the dark room
      archiveSideLuxScale: 0.4, // dimmer side spots on the archive poster stack so the center poster leads
      textBeamScale: 1.24, // soft diffuser optic framing the core typography
      vinylFill: 0.86, // keep readable type in the shadows while retaining the light falloff
      spotKelvin: 4000, // 4000 K neutral-white museum LED track spotlight
      whiteBalanceK: 4200,
      beamHalfDeg: 11.5,
      maxBeamHalfDeg: 16.5,
      haloWeight: 0.13,
      haloSpread: 2.25,
      snootAspect: 0.82, // deep dark-baffle snoot keeps the beam neck crisp
      aimDeg: 30,
      hotTarget: 0.32,
      surfaceHotTarget: 0.94, // incident metering: unlit 8 lux drops to ~11% sRGB without clipping
      mesopicLowLux: 6,
      mesopicHighLux: 88,
      mesopicMaxDesat: 0.46,
      ambBase: 0.92,
      ambTop: 0.07,
      ambBottom: 0.04,
      aoFloor: 0.38,
      aoCeil: 0.28,
      ceilAmb: 0.46,
      ceilBounce: 0.72,
      // Floor: dark polished concrete
      floorR0: 0.045,
      floorRoughness: 0.085,
      floorAmb: 0.56,
      floorBounce: 0.42,
      floorAO: 0.42,
      reflectGain: 1.75,
      sourceDiamM: 0.065,
      shadowGain: 0.95,
      aoShadow: 0.28,
      shadowGamma: 1.0,
      aoStrength: 0.48,
      labelAoStrength: 0.62
    }
  };

  const GEOMETRY = {
    wallHeightM: 3.2, // visible wall from ceiling to floor
    fixtureDropM: 0.16, // lamp centre below the ceiling plane
    eyeHeightM: 1.6,
    viewerDistM: 5.5,
    minTrackM: 0.84, // realistic track setback so upper wall never gets point-blank neck flare
    maxTrackM: 1.95
  };

  // Stretched canvas stretcher-bar & foamboard placard depth off the wall.
  const SHADOW_BOUNCE = 0.12; // diffuse light reflected back into a direct-light shadow
  const MOUNT_DEPTH_CM = {
    standard: 3.8, // 38 mm museum gallery-wrap stretcher bar
    compact: 2.6, // 26 mm stretcher bar for smaller multi-panel canvas grids
    label: 0.6 // 5 mm foamboard mounted on 1 mm tape
  };

  function preparePreset(src) {
    const P = Object.assign({}, src);
    P.albedoW = hexToLinear(P.wallAlbedo);
    P.albedoF = hexToLinear(P.floorAlbedo);
    P.albedoC = hexToLinear(P.ceilingAlbedo);
    P.albedoWLum = luminance(P.albedoW);
    P.spotCol = lightColor(P.spotKelvin, P.whiteBalanceK);
    P.ambCol = lightColor(P.ambientKelvin, P.whiteBalanceK);
    // Wall/floor/ceiling exposure: wall luminance at a spot centre maps to `hotTarget`.
    P.exposure = P.hotTarget / (P.albedoWLum * (P.ambientLux + P.spotLux * 1.3));
    // Incident-light exposure for Lambertian objects mounted on the wall
    // (prints, foamboard captions, vinyl lettering), independent of wall paint darkness.
    P.refLux = P.ambientLux + P.spotLux;
    P.surfaceExposure = (P.surfaceHotTarget || 1) / P.refLux;
    P.surfaceRefTone = Math.max(1, tone(P.surfaceHotTarget || 1));

    P.beam = makeBeam(P.beamHalfDeg, P);
    return P;
  }

  /**
   * Boundary-free TIR + Solite diffuser + recessed snoot photometry:
   *   1. Core Gaussian lobe: 50 % intensity at `beamHalfDeg` (IES/NEMA beam angle).
   *   2. Soft diffuser halo: wide, low-amplitude Gaussian tail for lens micro-scatter
   *      so light dissolves smoothly into the ambient room glow with zero sharp rim.
   *   3. Cylindrical snoot / anti-glare baffle (`snootAspect` = L / D_ap):
   *      overlapping circular exit pupils eclipse high-angle stray rays, keeping
   *      the upper-wall "beam neck" narrow and cleanly separated near the ceiling.
   */
  function makeBeam(beamHalfDeg, P) {
    const oneMinusCosCore = Math.max(1e-5, 1 - Math.cos(beamHalfDeg * DEG));
    const haloHalfDeg = Math.min(58, beamHalfDeg * P.haloSpread);
    const oneMinusCosHalo = Math.max(1e-5, 1 - Math.cos(haloHalfDeg * DEG));
    //Cutoff of a cylinder of length/diameter = snootAspect occurs at tan(θ) = 1 / snootAspect.
    const maxTan = 1 / Math.max(0.25, P.snootAspect);
    const cosCutoff = 1 / Math.sqrt(1 + maxTan * maxTan);
    return {
      beamHalfDeg,
      invCore: Math.LN2 / oneMinusCosCore,
      invHalo: Math.LN2 / oneMinusCosHalo,
      haloWeight: P.haloWeight,
      snootAspect: P.snootAspect,
      cosCutoff
    };
  }

  /* ------------------------------------------------------------------------
     Photometry
     ------------------------------------------------------------------------ */

  /**
   * Relative luminous intensity at cos(θ) off the optical axis.
   * C∞ double-Gaussian optics multiplied by exact circular baffle vignetting
   * V(u) = (2/π)·(arccos(u) − u·√(1 − u²)), raised to 1.35 for frosted rim diffusion.
   */
  function beamProfile(c, B) {
    if (c <= B.cosCutoff) return 0;
    const omc = 1 - c;
    const core = Math.exp(-B.invCore * omc);
    const halo = Math.exp(-B.invHalo * omc);
    const raw = (1 - B.haloWeight) * core + B.haloWeight * halo;
    if (raw < 4e-4) return 0;

    // Normalized pupil centre shift u = (L / D_ap) · tan(θ) in [0, 1).
    const sinT = Math.sqrt(Math.max(0, 1 - c * c));
    const u = B.snootAspect * (sinT / c);
    if (u >= 1) return 0;
    if (u <= 0.02) return raw;
    const hood = (2 / Math.PI) * (Math.acos(u) - u * Math.sqrt(1 - u * u));
    return raw * hood * Math.sqrt(hood);
  }

  /** Spot at (x, y, z = distance from wall), aimed at wall point (ax, ay, 0). */
  function makeSpot(x, y, z, ax, ay, lux, B) {
    const vx = ax - x;
    const vy = ay - y;
    const vz = -z;
    const d = Math.hypot(vx, vy, vz);
    return {
      x,
      y,
      z,
      dx: vx / d,
      dy: vy / d,
      dz: vz / d,
      B,
      // E(aim) = I0 · cosα / d²  with cosα = z / d   →   I0 = E · d³ / z
      I0: (lux * d * d * d) / z
    };
  }

  /** Irradiance on the wall plane (normal +z) at (x, y). */
  function wallIrradiance(s, x, y) {
    const vx = x - s.x;
    const vy = y - s.y;
    const vz = -s.z;
    const d2 = vx * vx + vy * vy + vz * vz;
    const d = Math.sqrt(d2);
    const p = beamProfile((vx * s.dx + vy * s.dy + vz * s.dz) / d, s.B);
    return p ? (s.I0 * p * s.z) / (d2 * d) : 0;
  }

  /** Irradiance on the floor plane (normal −y) at (x, yFloor, z). */
  function floorIrradiance(s, x, yFloor, z) {
    const vx = x - s.x;
    const vy = yFloor - s.y;
    const vz = z - s.z;
    const d2 = vx * vx + vy * vy + vz * vz;
    const d = Math.sqrt(d2);
    const p = beamProfile((vx * s.dx + vy * s.dy + vz * s.dz) / d, s.B);
    return p ? (s.I0 * p * vy) / (d2 * d) : 0;
  }

  /** Inter-reflected ambient factor at normalised wall height u (0 = ceiling, 1 = floor). */
  function ambientFactor(u, P) {
    return (
      (P.ambBase + P.ambTop * Math.exp(-u / 0.2) + P.ambBottom * Math.exp(-(1 - u) / 0.1)) *
      (1 - P.aoFloor * Math.exp(-(1 - u) / 0.016)) *
      (1 - P.aoCeil * Math.exp(-u / 0.014))
    );
  }

  function schlick(cosT, R0) {
    const m = 1 - cosT;
    return R0 + (1 - R0) * m * m * m * m * m;
  }

  /* ------------------------------------------------------------------------
     3D convex-hull soft shadows
     ------------------------------------------------------------------------ */

  function smoothstepSym(u) {
    const t = Math.max(0, Math.min(1, 0.5 * (u + 1)));
    return t * t * (3 - 2 * t);
  }

  /**
   * Build the 2D convex-hull shadow polygon for a rectangular prism [xL,xR]×[yT,yB]×[0,depth]
   * projected from light (sx, sy, sz) onto the wall plane z = 0, with contact-hardening
   * penumbra radii (rContact at z = 0, rWall at z = depth).
   */
  function buildShadowHull(xL, xR, yT, yB, sx, sy, sz, depth, rWall, rContact) {
    const f = depth / Math.max(1, sz - depth);
    const pL = xL + (xL - sx) * f;
    const pR = xR + (xR - sx) * f;
    const pT = yT + (yT - sy) * f;
    const pB = yB + (yB - sy) * f;

    const pts = [
      [xL, yT, rContact],
      [xR, yT, rContact],
      [xR, yB, rContact],
      [xL, yB, rContact],
      [pL, pT, rWall],
      [pR, pT, rWall],
      [pR, pB, rWall],
      [pL, pB, rWall]
    ].sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));

    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [];
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i];
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-6) {
        lower.pop();
      }
      lower.push(p);
    }
    const upper = [];
    for (let i = pts.length - 1; i >= 0; i -= 1) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-6) {
        upper.pop();
      }
      upper.push(p);
    }
    const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
    const n = hull.length;
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < n; i += 1) {
      cx += hull[i][0];
      cy += hull[i][1];
    }
    cx /= n;
    cy /= n;

    const pad = rWall + 1;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const edges = [];

    for (let i = 0; i < n; i += 1) {
      const a = hull[i];
      const b = hull[(i + 1) % n];
      if (a[0] < minX) minX = a[0];
      if (a[0] > maxX) maxX = a[0];
      if (a[1] < minY) minY = a[1];
      if (a[1] > maxY) maxY = a[1];

      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const L2 = dx * dx + dy * dy;
      if (L2 < 1e-6) continue;
      const L = Math.sqrt(L2);
      let nx = dy / L;
      let ny = -dx / L;
      if ((cx - a[0]) * nx + (cy - a[1]) * ny > 0) {
        nx = -nx;
        ny = -ny;
      }
      edges.push({
        ax: a[0],
        ay: a[1],
        dx,
        dy,
        invL2: 1 / L2,
        nx,
        ny,
        rA: a[2],
        rB: b[2]
      });
    }

    return {
      edges,
      minX: minX - pad,
      maxX: maxX + pad,
      minY: minY - pad,
      maxY: maxY + pad
    };
  }

  function projectShadowOnSurface(item, spot, pxPerM, sourceDiameter, surfaceDepthCm = 0) {
    const depth = (item.depthCm - surfaceDepthCm) * pxPerM / 100;
    const lightDepth = spot.z - surfaceDepthCm * pxPerM / 100;
    if (depth <= 0 || depth >= lightDepth) return null;

    const label = item.depthCm === MOUNT_DEPTH_CM.label;
    const penumbra = sourceDiameter * pxPerM * depth / (lightDepth - depth) * 2.5;
    const wallRadius = Math.max(depth * 0.28, penumbra + (label ? 0.55 : 0.9));
    return buildShadowHull(item.x, item.x + item.w, item.y, item.y + item.h,
      spot.x, spot.y, lightDepth, depth, wallRadius, label ? 0.45 : 0.65);
  }

  /** Soft occlusion fraction in [0, 1] for point (x, y) against a shadow hull. */
  function evalHullOcclusion(x, y, hull) {
    if (!hull || x < hull.minX || x > hull.maxX || y < hull.minY || y > hull.maxY) return 0;
    let occ = 1;
    const edges = hull.edges;
    for (let i = 0; i < edges.length; i += 1) {
      const e = edges[i];
      const rx = x - e.ax;
      const ry = y - e.ay;
      const s = rx * e.nx + ry * e.ny;
      const lam = Math.max(0, Math.min(1, (rx * e.dx + ry * e.dy) * e.invL2));
      const r = e.rA + lam * (e.rB - e.rA);
      if (s >= r) return 0;
      if (s > -r) occ *= smoothstepSym(-s / r);
    }
    return occ;
  }

  /* ------------------------------------------------------------------------
     Shared DOM & lighting math helpers
     ------------------------------------------------------------------------ */
  function getActivePreset() {
    const theme = document.documentElement.getAttribute('data-theme');
    return preparePreset(PRESETS[theme] || PRESETS['warm-gallery']);
  }

  function createHiddenCanvas(className) {
    const canvas = document.createElement('canvas');
    canvas.className = className;
    canvas.setAttribute('aria-hidden', 'true');
    return canvas;
  }

  function createCeilingFixtureBar() {
    const ceiling = document.createElement('div');
    ceiling.className = 'station-ceiling';
    ceiling.setAttribute('aria-hidden', 'true');
    ceiling.innerHTML = '<span class="ceiling-led"></span><span class="ceiling-track"></span>';
    return ceiling;
  }

  function buildTrackSpots(targets, { ceilH, wallH, pxPerM, preset, shortSetbackFrac }) {
    const P = preset;
    const yL = ceilH + GEOMETRY.fixtureDropM * pxPerM;
    const meanDepth = targets.reduce((s, t) => s + (t.y - yL), 0) / Math.max(1, targets.length);
    const maxBotDepth = targets.reduce(
      (m, t) => Math.max(m, (t.box ? t.box.b : t.y) - yL),
      meanDepth
    );
    const maxSpanH = targets.reduce(
      (m, t) => Math.max(m, t.box ? t.box.b - t.box.t : 0),
      0
    );
    const tallSetback = maxSpanH > wallH * 0.52 ? maxBotDepth * 0.58 : maxBotDepth * shortSetbackFrac;
    const D = Math.min(
      GEOMETRY.maxTrackM * pxPerM,
      Math.max(GEOMETRY.minTrackM * pxPerM, meanDepth * Math.tan(P.aimDeg * DEG), tallSetback)
    );

    const spots = targets.map((t) => {
      const aimX = t.aimX !== undefined ? t.aimX : t.x;
      const aimY = Math.max(t.y, yL + 4);
      const s = makeSpot(t.x, yL, D, aimX, aimY, t.lux, P.beam);
      let spanDeg = 0;
      let botDeg = 0;
      if (t.box) {
        const midY = (t.box.t + t.box.b) * 0.5;
        const midX = (t.box.l + t.box.r) * 0.5;
        [
          [t.box.l, midY],
          [t.box.r, midY],
          [midX, t.box.t],
          [midX, t.box.b]
        ].forEach(([px, py], kIdx) => {
          const vx = px - s.x;
          const vy = py - s.y;
          const vz = -s.z;
          const c = (vx * s.dx + vy * s.dy + vz * s.dz) / Math.hypot(vx, vy, vz);
          const deg = Math.acos(Math.min(1, c)) / DEG;
          spanDeg = Math.max(spanDeg, deg);
          if (kIdx === 3) botDeg = deg;
        });
      }
      const adaptiveMaxHalf = Math.max(
        t.maxBeamHalfDeg || P.maxBeamHalfDeg,
        Math.min(20.5, botDeg * 1.08)
      );
      const minHalf = t.minBeamHalfDeg || P.beamHalfDeg;
      const spanFactor = t.spanFactor || 0.78;
      const beamHalf = Math.min(adaptiveMaxHalf, Math.max(minHalf, spanDeg * spanFactor));
      const beamOpts = t.snootScale
        ? Object.assign({}, P, {
            snootAspect: P.snootAspect * t.snootScale,
            haloWeight: Math.min(0.28, P.haloWeight * 1.35)
          })
        : P;
      s.B = makeBeam(beamHalf, beamOpts);
      s.luxRatio = Math.min(1, t.lux / Math.max(1, P.spotLux));
      return s;
    });

    return { yL, trackD: D, spots };
  }

  function computeCeilingBounce(spots, cw, Sx, yb) {
    const bounce = new Float32Array(cw);
    const ns = spots.length;
    for (let i = 0; i < cw; i += 1) {
      const x = (i + 0.5) / Sx;
      let e = 0;
      for (let s = 0; s < ns; s += 1) e += wallIrradiance(spots[s], x, yb);
      bounce[i] = e;
    }
    return bounce;
  }

  function syncClippedOverlayCanvas(canvas, data, cw, chW, W, H, clipPath, { toggleDisplay = false } = {}) {
    if (!canvas) return;
    if (data && clipPath) {
      canvas.width = cw;
      canvas.height = chW;
      canvas.style.width = `${W}px`;
      canvas.style.height = `${H}px`;
      canvas.getContext('2d').putImageData(new ImageData(data, cw, chW), 0, 0);
      canvas.style.clipPath = clipPath;
      canvas.style.webkitClipPath = clipPath;
      if (toggleDisplay) canvas.style.display = '';
    } else {
      canvas.style.clipPath = 'inset(100%)';
      canvas.style.webkitClipPath = 'inset(100%)';
      if (toggleDisplay) canvas.style.display = 'none';
    }
  }

  function cloneClippedCanvas(srcCanvas, className, W, H, clipPath) {
    const clone = createHiddenCanvas(className);
    clone.removeAttribute('aria-hidden');
    clone.width = srcCanvas.width;
    clone.height = srcCanvas.height;
    clone.style.width = `${W}px`;
    clone.style.height = `${H}px`;
    clone.style.clipPath = clipPath;
    clone.style.webkitClipPath = clipPath;
    clone.getContext('2d').drawImage(srcCanvas, 0, 0);
    return clone;
  }

  /* ------------------------------------------------------------------------
     Controller
     ------------------------------------------------------------------------ */
  class GalleryLightingController {
    constructor() {
      this.viewport = null;
      this.records = [];
      this.getActiveIndex = () => 0;
      this.preset = null;
      this.generation = 0;
      this.dirtyStations = new Set();
      this.dirtyTimer = 0;
      this.deferredQueue = null;
      this.activeRenderOrder = null;
      this.activeRenderGen = 0;
      this.bgPaused = false;
      this.idleHandle = null;
      this.idleIsNative = false;
      this.resizeTimer = 0;
      this.lastSize = '';

      this.archiveRecord = null;
      this.archiveResizeTimer = 0;
      this.lastArchiveSize = '';
      this.archiveStale = false;
      this.galleryStale = false;

      if (global.ResizeObserver) {
        this.resizeObserver = new ResizeObserver(() => this._onResize());
        this.archiveResizeObserver = new ResizeObserver(() => this._onArchiveResize());
      }
    }

    _cancelIdle() {
      if (this.idleHandle === null) return;
      if (this.idleIsNative && typeof global.cancelIdleCallback === 'function') {
        global.cancelIdleCallback(this.idleHandle);
      } else {
        global.clearTimeout(this.idleHandle);
      }
      this.idleHandle = null;
      this.idleIsNative = false;
    }

    _scheduleIdle(fn) {
      this._cancelIdle();
      if (typeof global.requestIdleCallback === 'function') {
        this.idleIsNative = true;
        this.idleHandle = global.requestIdleCallback(() => {
          this.idleHandle = null;
          this.idleIsNative = false;
          fn();
        }, { timeout: 140 });
      } else {
        this.idleIsNative = false;
        this.idleHandle = global.setTimeout(() => {
          this.idleHandle = null;
          fn();
        }, 16);
      }
    }

    _resetGalleryRenderState() {
      this._cancelIdle();
      global.clearTimeout(this.dirtyTimer);
      this.dirtyTimer = 0;
      this.dirtyStations.clear();
      this.deferredQueue = null;
      this.activeRenderOrder = null;
      this.activeRenderGen = 0;
      this.bgPaused = false;
      this.galleryStale = false;
    }

    _runRenderQueue(order, gen, { skipReady = false } = {}) {
      this.activeRenderOrder = order;
      this.activeRenderGen = gen;
      const next = () => {
        if (gen !== this.generation || !order.length) {
          if (this.activeRenderOrder === order) this.activeRenderOrder = null;
          return;
        }
        if (this.bgPaused) return;
        const idx = order.shift();
        const rec = this.records[idx];
        if (rec && (!skipReady || rec.renderedGen !== gen || !rec.canvas.classList.contains('is-ready'))) {
          this._renderStation(rec);
        }
        if (order.length) {
          if (!this.bgPaused) this._scheduleIdle(next);
        } else if (this.activeRenderOrder === order) {
          this.activeRenderOrder = null;
        }
      };
      next();
    }

    mount(viewport, stationEls, virtualStations, getActiveIndex, options) {
      this.records.forEach((r) => r.layoutObserver && r.layoutObserver.disconnect());
      this._resetGalleryRenderState();
      if (this.viewport !== viewport && this.resizeObserver) {
        if (this.viewport) this.resizeObserver.unobserve(this.viewport);
        this.resizeObserver.observe(viewport);
      }
      this.viewport = viewport;
      this.getActiveIndex = getActiveIndex || (() => 0);

      this.records = stationEls.map((el, idx) => this._decorateStation(el, virtualStations[idx], idx));

      if (options && options.deferRest) {
        const gen = ++this.generation;
        this._measureAll();
        const active = this.getActiveIndex();
        const order = this.records
          .map((r) => r.idx)
          .sort((a, b) => Math.abs(a - active) - Math.abs(b - active));
        const firstIdx = order.shift();
        if (firstIdx !== undefined && this.records[firstIdx]) {
          this._renderStation(this.records[firstIdx]);
        }
        this.deferredQueue = { gen, order };
        return;
      }

      this.refresh();
    }

    /** Resume rendering off-screen stations after the entrance animation settles. */
    resumeRest() {
      const q = this.deferredQueue;
      if (!q || this.bgPaused) return;
      const { gen, order } = q;
      this._scheduleIdle(() => {
        if (gen !== this.generation || !order.length) {
          if (this.deferredQueue === q) this.deferredQueue = null;
          if (this.activeRenderOrder === order) this.activeRenderOrder = null;
          return;
        }
        if (this.bgPaused) return;
        if (this.deferredQueue === q) this.deferredQueue = null;
        this._measureAll();
        this._runRenderQueue(order, gen, { skipReady: true });
      });
    }

    /** Pause background lighting work during active slides or drags. */
    pauseBackground() {
      this.bgPaused = true;
      this._cancelIdle();
      global.clearTimeout(this.dirtyTimer);
      this.dirtyTimer = 0;
    }

    /** Resume background lighting work prioritized around `anchorIndex`. */
    resumeBackground(anchorIndex) {
      this.bgPaused = false;
      if (this.deferredQueue) {
        this.resumeRest();
        return;
      }
      if (this.dirtyStations.size && !this.dirtyTimer) {
        this.dirtyTimer = global.setTimeout(() => this._flushDirtyStations(), 90);
      }
      if (this.activeRenderOrder && this.activeRenderOrder.length && this.activeRenderGen === this.generation) {
        const anchor = anchorIndex !== undefined ? anchorIndex : this.getActiveIndex();
        const order = this.activeRenderOrder.sort((a, b) => Math.abs(a - anchor) - Math.abs(b - anchor));
        const gen = this.activeRenderGen;
        this._scheduleIdle(() => this._runRenderQueue(order, gen, { skipReady: true }));
      }
    }

    /** Cancel all pending gallery lighting work when leaving the exhibition. */
    stopGalleryWork() {
      this._resetGalleryRenderState();
    }

    /** Synchronously render a specific station on demand if not yet ready. */
    ensureRendered(index) {
      const rec = this.records[index];
      if (!rec || !rec.el.isConnected) return;
      if (rec.renderedGen === this.generation && rec.canvas.classList.contains('is-ready') && !this.galleryStale) {
        return;
      }
      if (this.deferredQueue) {
        const qPos = this.deferredQueue.order.indexOf(index);
        if (qPos !== -1) this.deferredQueue.order.splice(qPos, 1);
      }
      if (this.activeRenderOrder) {
        const aPos = this.activeRenderOrder.indexOf(index);
        if (aPos !== -1) this.activeRenderOrder.splice(aPos, 1);
      }
      if (!rec.geo || this.galleryStale || rec.renderedGen !== this.generation) {
        this.preset = getActivePreset();
        this._measureStation(rec);
        this._collectNeighbourSpots(rec);
      }
      this._renderStation(rec);
    }

    /** Ensure the archive wall reflects the latest theme before returning to it. */
    ensureArchiveFresh() {
      if (!this.archiveStale) return;
      this.archiveStale = false;
      this.refreshArchive();
    }

    /** Re-measure and re-render everything (theme toggle, resize, mount). */
    refresh({ immediate = false, view = null } = {}) {
      if (view === 'gallery') {
        if (this.archiveRecord) this.archiveStale = true;
      } else if (this.archiveRecord) {
        this.refreshArchive();
      }
      if (view === 'archive') {
        if (this.records.length) {
          this.galleryStale = true;
          this.generation += 1;
        }
        return;
      }
      if (!this.records.length) return;
      this._resetGalleryRenderState();
      const gen = ++this.generation;
      if (immediate) {
        this._renderAll(gen);
        return;
      }
      // Wait two frames so theme CSS variables (floor height, etc.) are laid out.
      global.requestAnimationFrame(() =>
        global.requestAnimationFrame(() => {
          if (gen !== this.generation) return;
          this._renderAll(gen);
        })
      );
    }

    /**
     * Mounts the exact same museum ceiling track spotlight onto `#archive-stage`,
     * aimed at the active center poster inside `arenaEl`.
     */
    mountArchive(stageEl, arenaEl, options) {
      if (!stageEl || !arenaEl) return;
      const onUpdate = options && typeof options.onUpdate === 'function' ? options.onUpdate : null;

      if (!this.archiveRecord || this.archiveRecord.el !== stageEl) {
        if (this.archiveResizeObserver && this.archiveRecord) {
          this.archiveResizeObserver.unobserve(this.archiveRecord.el);
          if (this.archiveRecord.arenaEl) {
            this.archiveResizeObserver.unobserve(this.archiveRecord.arenaEl);
          }
        }

        const canvas = createHiddenCanvas('station-light-canvas');
        const ceiling = createCeilingFixtureBar();

        stageEl.prepend(ceiling);
        stageEl.prepend(canvas);
        stageEl.classList.add('is-lit');

        this.archiveRecord = {
          el: stageEl,
          arenaEl,
          canvas,
          ceiling,
          artStripCanvas: document.createElement('canvas'),
          desatStripCanvas: document.createElement('canvas'),
          singleSpot: true,
          geo: null,
          spots: [],
          allSpots: [],
          panels: [],
          onUpdate
        };

        if (this.archiveResizeObserver) {
          this.archiveResizeObserver.observe(stageEl);
          this.archiveResizeObserver.observe(arenaEl);
        }
      } else {
        this.archiveRecord.arenaEl = arenaEl;
        this.archiveRecord.onUpdate = onUpdate;
      }

      this.refreshArchive();
    }

    _measureArchivePosterBox(rec, W, viewH) {
      const stageEl = rec.el;
      const arenaEl = rec.arenaEl;
      const stageRect = stageEl.getBoundingClientRect();
      const arenaRect = arenaEl.getBoundingClientRect();
      const stageScale = W > 0 ? (stageRect.width / W || 1) : 1;
      const arenaX = (arenaRect.left - stageRect.left) / stageScale;
      const arenaY = (arenaRect.top - stageRect.top) / stageScale;

      const arenaW = arenaEl.clientWidth || W * 0.5;
      const trackEl = arenaEl.querySelector('.poster-track');
      const cards = trackEl ? trackEl.querySelectorAll('.poster-card') : [];
      const sampleCard = cards[0] || null;
      const cardW = sampleCard && sampleCard.offsetWidth > 0
        ? sampleCard.offsetWidth
        : Math.min(arenaW * 0.42, viewH * 0.43, 350);
      const cardH = sampleCard && sampleCard.offsetHeight > 0
        ? sampleCard.offsetHeight
        : (cardW * 4) / 3;
      const cardY = sampleCard && sampleCard.offsetHeight > 0
        ? (sampleCard.getBoundingClientRect().top - stageRect.top) / stageScale
        : arenaY + (arenaEl.offsetHeight - cardH) / 2;
      const cardX = arenaX + (arenaW - cardW) / 2;

      const hasSidePosters = cards.length > 1;
      const stepPx = hasSidePosters
        ? Math.max(cardW + 12, cards[1].offsetLeft - cards[0].offsetLeft)
        : cardW + 18;

      return { arenaX, arenaW, cardX, cardY, cardW, cardH, stepPx, hasSidePosters, cardCount: cards.length };
    }

    /** Synchronously re-measures and re-renders the archive poster spotlight. */
    refreshArchive() {
      const rec = this.archiveRecord;
      if (!rec || !rec.el || !rec.arenaEl) return;
      this.archiveStale = false;

      const P = getActivePreset();
      const prevPreset = this.preset;
      this.preset = P;

      const stageEl = rec.el;
      const W = stageEl.clientWidth;
      const viewH = stageEl.clientHeight;
      const H = Math.max(viewH, stageEl.scrollHeight || viewH);
      if (!W || !viewH) {
        this.preset = prevPreset || P;
        return;
      }

      const ceilH = rec.ceiling.offsetHeight;
      const wallH = Math.max(1, viewH - ceilH);
      const pxPerM = wallH / GEOMETRY.wallHeightM;
      const box = this._measureArchivePosterBox(rec, W, viewH);
      const { arenaX, arenaW, cardX, cardY, cardW, cardH, stepPx, hasSidePosters, cardCount } = box;

      rec.geo = { W, H, F: 0, ceilH, wallH, pxPerM };
      rec.panels = [
        {
          x: cardX,
          y: cardY,
          w: cardW,
          h: cardH,
          el: null,
          depthCm: MOUNT_DEPTH_CM.standard,
          zoom: 1
        }
      ];

      const cx = cardX + cardW / 2;
      const ty = cardY + cardH * 0.47;
      const targets = [
        {
          x: cx,
          aimX: cx,
          y: ty,
          lux: P.spotLux * 1.15,
          snootScale: 0.65,
          box: { l: cardX, r: cardX + cardW, t: cardY, b: cardY + cardH }
        }
      ];
      if (hasSidePosters) {
        [-1, 1].forEach((sign) => {
          const sx = cx + sign * stepPx;
          targets.push({
            x: sx,
            aimX: sx,
            y: ty,
            lux: P.spotLux * (P.archiveSideLuxScale ?? 0.52),
            snootScale: 0.65,
            box: { l: sx - cardW / 2, r: sx + cardW / 2, t: cardY, b: cardY + cardH }
          });
        });
      }

      const track = buildTrackSpots(targets, { ceilH, wallH, pxPerM, preset: P, shortSetbackFrac: 0.48 });
      rec.geo.yL = track.yL;
      rec.geo.trackD = track.trackD;
      rec.spots = track.spots;
      rec.allSpots = rec.spots;

      this._renderArchiveSurface(rec, P, { arenaX, arenaW, cardX, cardY, cardW, cardH });
      this._renderFixtures(rec);
      this._applyArchivePosterShadow(rec, P);

      this.lastArchiveSize = `${W}x${H}:${arenaW.toFixed(0)}x${cardW.toFixed(0)}:${cardCount}`;
      this.preset = prevPreset || P;

      if (rec.onUpdate) {
        rec.onUpdate({
          arenaX,
          stripX: rec.stripX,
          stripW: rec.stripW
        });
      }
    }

    _onArchiveResize() {
      const rec = this.archiveRecord;
      if (!rec || !rec.el || !rec.arenaEl) return;
      const stageEl = rec.el;
      const arenaEl = rec.arenaEl;
      const cards = arenaEl.querySelectorAll('.poster-card');
      const sampleCard = cards[0] || null;
      const cardW = sampleCard ? sampleCard.offsetWidth : 0;
      const sig = `${stageEl.clientWidth}x${Math.max(stageEl.clientHeight, stageEl.scrollHeight || 0)}:${arenaEl.clientWidth}x${cardW}:${cards.length}`;
      if (sig === this.lastArchiveSize) return;
      global.clearTimeout(this.archiveResizeTimer);
      this.archiveResizeTimer = global.setTimeout(() => this.refreshArchive(), 80);
    }

    /* ---------------- DOM decoration ---------------- */

    _decorateStation(el, item, idx) {
      const content = el.querySelector(
        '.station-title-wall, .station-statement-wall, .station-artwork-stage, .station-credit-wall'
      );

      const canvas = createHiddenCanvas('station-light-canvas');
      const ceiling = createCeilingFixtureBar();

      const reflection = document.createElement('div');
      reflection.className = 'station-reflection';
      reflection.setAttribute('aria-hidden', 'true');
      reflection.setAttribute('inert', '');

      el.prepend(reflection);
      el.prepend(ceiling);
      el.prepend(canvas);

      let shadowCanvas = null;
      let artCanvas = null;
      let desatCanvas = null;
      let vinylCanvas = null;
      if (item && item.type === 'artwork') {
        shadowCanvas = createHiddenCanvas('station-shadow-canvas');
        if (content) {
          el.insertBefore(shadowCanvas, content);
        } else {
          el.appendChild(shadowCanvas);
        }

        desatCanvas = createHiddenCanvas('station-art-desat');
        el.appendChild(desatCanvas);

        artCanvas = createHiddenCanvas('station-art-light');
        el.appendChild(artCanvas);
      } else {
        vinylCanvas = document.createElement('canvas');
      }

      el.classList.add('is-lit');

      const rec = {
        idx,
        el,
        type: item ? item.type : 'text',
        content,
        canvas,
        shadowCanvas,
        artCanvas,
        desatCanvas,
        vinylCanvas,
        ceiling,
        reflection,
        geo: null,
        renderedGen: -1,
        spots: [],
        panels: [],
        label: null
      };

      // ArtFallback may swap the src, so re-light the station whenever an image settles.
      if (content) {
        content.querySelectorAll('img').forEach((img) => {
          img.addEventListener('load', () => this._scheduleStation(rec));
        });
        if (global.ResizeObserver) {
          let lastW = content.offsetWidth;
          let lastH = content.offsetHeight;
          rec.layoutObserver = new ResizeObserver((entries) => {
            const w = content.offsetWidth;
            const h = content.offsetHeight;
            const partResized = entries.some(({ target }) => target !== content);
            if (!partResized && w === lastW && h === lastH) return;
            lastW = w;
            lastH = h;
            if (rec.geo) this._scheduleStation(rec);
          });
          rec.layoutObserver.observe(content);
          content.querySelectorAll('.artwork-panel, .wall-label').forEach((part) => rec.layoutObserver.observe(part));
        }
      }
      return rec;
    }

    _scheduleStation(rec) {
      if (this.deferredQueue) return;
      this.dirtyStations.add(rec);
      if (this.bgPaused) return;
      global.clearTimeout(this.dirtyTimer);
      this.dirtyTimer = global.setTimeout(() => this._flushDirtyStations(), 90);
    }

    _flushDirtyStations() {
      this.dirtyTimer = 0;
      if (this.bgPaused) return;
      const dirty = Array.from(this.dirtyStations);
      this.dirtyStations.clear();
      if (!dirty.length) return;

      this.preset = getActivePreset();

      const changed = [];
      dirty.forEach((item) => {
        if (this.records[item.idx] === item && this._measureStation(item)) {
          changed.push(item);
        }
      });
      if (!changed.length) return;

      const toRender = new Set();
      changed.forEach((item) => {
        [item.idx - 1, item.idx, item.idx + 1].forEach((idx) => {
          const neighbor = this.records[idx];
          if (neighbor) {
            this._collectNeighbourSpots(neighbor);
            toRender.add(idx);
          }
        });
      });

      const active = this.getActiveIndex();
      const order = Array.from(toRender).sort((a, b) => Math.abs(a - active) - Math.abs(b - active));
      this._runRenderQueue(order, this.generation);
    }

    _onResize() {
      if (!this.viewport) return;
      const size = `${this.viewport.clientWidth}x${this.viewport.clientHeight}`;
      if (size === this.lastSize) return;
      this.lastSize = size;
      global.clearTimeout(this.resizeTimer);
      this.resizeTimer = global.setTimeout(() => this.refresh(), 140);
    }

    /* ---------------- measuring & light placement ---------------- */

    _measureAll() {
      this.preset = getActivePreset();
      this.records.forEach((rec) => this._measureStation(rec));
      this.records.forEach((rec) => this._collectNeighbourSpots(rec));
    }

    _measureStation(rec) {
      const el = rec.el;
      const W = el.offsetWidth;
      const H = el.offsetHeight;
      if (!W || !H) {
        rec.geo = null;
        rec.geoSig = '';
        return false;
      }
      const F = Math.max(0, this.viewport.clientHeight - H);
      const ceilH = rec.ceiling.offsetHeight;
      const wallH = H - ceilH;
      const pxPerM = wallH / GEOMETRY.wallHeightM;

      rec.offsetLeft = el.offsetLeft;
      rec.geo = { W, H, F, ceilH, wallH, pxPerM };

      rec.panels = [];
      rec.label = null;
      const sigParts = [`${W}x${H}:${F}:${ceilH}`];
      if (rec.type === 'artwork' && rec.content) {
        const isCompactGrid =
          rec.content.classList.contains('layout-grid-3x3') ||
          rec.content.classList.contains('layout-grid-2x4');
        const depthCm = isCompactGrid ? MOUNT_DEPTH_CM.compact : MOUNT_DEPTH_CM.standard;
        rec.content.querySelectorAll('.artwork-panel').forEach((p) => {
          const box = layoutBoxInStation(p, el, rec.content);
          sigParts.push(`${Math.round(box.x)},${Math.round(box.y)},${Math.round(box.w)},${Math.round(box.h)}`);
          rec.panels.push(
            Object.assign(box, {
              el: p,
              depthCm,
              zoom: 1
            })
          );
        });
        const labelEl = rec.content.querySelector('.wall-label');
        if (labelEl) {
          const z = parseFloat(global.getComputedStyle(labelEl).zoom) || 1;
          const box = layoutBoxInStation(labelEl, el, rec.content);
          sigParts.push(`L:${Math.round(box.x)},${Math.round(box.y)},${Math.round(box.w)},${Math.round(box.h)}`);
          rec.label = Object.assign(box, {
            el: labelEl,
            depthCm: MOUNT_DEPTH_CM.label,
            zoom: z
          });
        }
      } else if (rec.content) {
        const cb = layoutBoxInStation(rec.content, el);
        sigParts.push(`C:${Math.round(cb.x)},${Math.round(cb.y)},${Math.round(cb.w)},${Math.round(cb.h)}`);
      }
      const nextSig = sigParts.join('|');
      const changed = rec.geoSig !== nextSig;
      rec.geoSig = nextSig;

      const targets = this._lightingTargets(rec);
      // One track per room: distance from the wall chosen with the 30° rule
      // for the average aim height, plus setback for tall works so inverse-cube
      // cos³(α) wall falloff stays balanced from top edge to bottom edge.
      const track = buildTrackSpots(targets, {
        ceilH,
        wallH,
        pxPerM,
        preset: this.preset,
        shortSetbackFrac: 0.42
      });
      rec.geo.yL = track.yL;
      rec.geo.trackD = track.trackD;
      rec.spots = track.spots;
      return changed;
    }

    _lightingTargets(rec) {
      return rec.panels.length ? this._artworkLightingTargets(rec) : this._textWallLightingTargets(rec);
    }

    _artworkLightingTargets(rec) {
      const P = this.preset;
      const { wallH } = rec.geo;
      // Group panels into columns → one spot per column (like the reference photo).
      const sorted = rec.panels.slice().sort((a, b) => a.x + a.w / 2 - (b.x + b.w / 2));
      const cols = [];
      sorted.forEach((p) => {
        const cx = p.x + p.w / 2;
        const last = cols[cols.length - 1];
        if (last && Math.abs(cx - last.cx) < Math.max(p.w, last.maxW) * 0.5) {
          last.items.push(p);
          last.cx = last.items.reduce((s, q) => s + q.x + q.w / 2, 0) / last.items.length;
          last.left = Math.min(last.left, p.x);
          last.right = Math.max(last.right, p.x + p.w);
          last.top = Math.min(last.top, p.y);
          last.bottom = Math.max(last.bottom, p.y + p.h);
          last.maxW = Math.max(last.maxW, p.w);
        } else {
          cols.push({ items: [p], cx, left: p.x, right: p.x + p.w, top: p.y, bottom: p.y + p.h, maxW: p.w });
        }
      });

      let targets = [];
      const boxOf = (l, r, t, b) => ({ l, r, t, b });
      cols.forEach((c) => {
        const h = c.bottom - c.top;
        const isTall = h > wallH * 0.52;
        const aimFrac = isTall ? 0.47 : 0.45;
        const snootScale = isTall ? 0.72 : undefined;
        const y = c.top + h * aimFrac;
        const w = c.right - c.left;
        if (!rec.singleSpot && cols.length === 1 && w > wallH * 0.48) {
          // Wide works get two spots set toward outer edges and angled gently inward
          // so illumination stays balanced while each lamp casts realistic cross-shadows.
          targets.push({
            x: c.left + w * 0.14,
            aimX: c.left + w * 0.36,
            y,
            lux: P.spotLux * 0.78,
            snootScale,
            box: boxOf(c.left, c.left + w * 0.64, c.top, c.bottom)
          });
          targets.push({
            x: c.right - w * 0.14,
            aimX: c.right - w * 0.36,
            y,
            lux: P.spotLux * 0.78,
            snootScale,
            box: boxOf(c.right - w * 0.64, c.right, c.top, c.bottom)
          });
        } else {
          targets.push({ x: c.cx, y, lux: P.spotLux, snootScale, box: boxOf(c.left, c.right, c.top, c.bottom) });
        }
      });

      if (targets.length > 4) {
        const left = Math.min(...cols.map((c) => c.left));
        const right = Math.max(...cols.map((c) => c.right));
        const y = targets.reduce((s, t) => s + t.y, 0) / targets.length;
        const top = Math.min(...cols.map((c) => c.top));
        const bottom = Math.max(...cols.map((c) => c.bottom));
        const qw = (right - left) / 4;
        targets = [0, 1, 2, 3].map((i) => ({
          x: left + qw * (i + 0.5),
          y,
          lux: P.spotLux,
          box: { l: left + qw * i, r: left + qw * (i + 1), t: top, b: bottom }
        }));
      }
      return targets;
    }

    _textWallLightingTargets(rec) {
      const P = this.preset;
      const { W, H, ceilH, wallH } = rec.geo;
      // Text walls (Title / Artist's Statement / Closing Credits):
      // Curatorial wall-wash — vinyl typography physically reflects this exact field,
      // illuminating letters inside the warm beam while unlit edges recede naturally.
      let box = { x: W * 0.3, y: ceilH + wallH * 0.3, w: W * 0.4, h: wallH * 0.3 };
      if (rec.content) {
        const b = layoutBoxInStation(rec.content, rec.el);
        if (b.w > 0 && b.h > 0) {
          box = b;
        }
      }
      const n = Math.max(1, Math.min(2, Math.round(box.w / (wallH * 0.56))));
      const overlapPenalty = n > 1 ? 0.8 : 1;
      const textLux = P.spotLux * (P.textWallLuxScale || 0.3) * overlapPenalty;
      const beamScale = P.textBeamScale || 1.5;
      const y = Math.max(ceilH + wallH * 0.28, Math.min(H * 0.72, box.y + box.h * 0.44));
      const targets = [];
      for (let i = 0; i < n; i += 1) {
        targets.push({
          x: box.x + (box.w * (i + 0.5)) / n,
          y,
          lux: textLux,
          minBeamHalfDeg: P.beamHalfDeg * beamScale,
          maxBeamHalfDeg: P.maxBeamHalfDeg * beamScale,
          spanFactor: 1.05,
          snootScale: 0.65,
          box: { l: box.x + (box.w * i) / n, r: box.x + (box.w * (i + 1)) / n, t: box.y, b: box.y + box.h }
        });
      }
      return targets;
    }

    /** Wide beams spill across station borders → include neighbours' spots. */
    _collectNeighbourSpots(rec) {
      rec.allSpots = rec.spots.slice();
      if (!rec.geo) return;
      const reach = rec.geo.wallH * 1.3;
      [rec.idx - 1, rec.idx + 1].forEach((ni) => {
        const nb = this.records[ni];
        if (!nb || !nb.geo) return;
        const shift = nb.offsetLeft - rec.offsetLeft;
        nb.spots.forEach((s) => {
          const x = s.x + shift;
          if (x > -reach && x < rec.geo.W + reach) rec.allSpots.push(Object.assign({}, s, { x }));
        });
      });
    }

    /* ---------------- rendering ---------------- */

    _renderAll(gen) {
      this._cancelIdle();
      this._measureAll();
      const active = this.getActiveIndex();
      const order = this.records
        .map((r) => r.idx)
        .sort((a, b) => Math.abs(a - active) - Math.abs(b - active));
      // Active station synchronously, the rest progressively when idle.
      this._runRenderQueue(order, gen);
    }

    _renderStation(rec) {
      const P = this.preset;
      const g = rec.geo;
      if (!P || !g) return;
      const { W, H, F, ceilH, wallH, pxPerM } = g;
      const res = Math.min(0.34, 520 / W);
      const cw = Math.max(8, Math.round(W * res));
      const chW = Math.max(8, Math.round(H * res));
      const Sx = cw / W;
      const Sy = chW / H;
      const chF = Math.max(0, Math.round(F * Sy));
      const dims = { W, H, F, ceilH, wallH, pxPerM, cw, chW, chF, rows: chW + chF, Sx, Sy };

      const spots = rec.allSpots || rec.spots;
      const doArt = !!rec.artCanvas && rec.panels.length > 0;
      const doDesat = doArt && !!rec.desatCanvas && P.mesopicMaxDesat > 0;
      const doVinyl = !doArt && !!rec.vinylCanvas && !!rec.content;

      const { wall, artData, desatData, vinylData } = this._computeStationWallBuffers(
        dims, spots, { doArt, doDesat, doVinyl }
      );

      const img = new ImageData(cw, dims.rows);
      const out = img.data;
      const floorMetrics = this._renderGlossyFloorRows(dims, spots, wall, out);
      this._encodeWallRows(cw, chW, wall, out, P.exposure);

      const cv = rec.canvas;
      cv.width = cw;
      cv.height = dims.rows;
      cv.style.width = `${W}px`;
      cv.style.height = `${H + chF / Sy}px`;
      cv.getContext('2d').putImageData(img, 0, 0);
      cv.classList.add('is-ready');
      rec.renderedGen = this.generation;

      const artClipPath = doArt && rec.artCanvas
        ? `path('${rec.panels.map((p) => `M${p.x.toFixed(1)} ${p.y.toFixed(1)}h${p.w.toFixed(1)}v${p.h.toFixed(1)}h${(-p.w).toFixed(1)}Z`).join(' ')}')`
        : '';
      syncClippedOverlayCanvas(rec.artCanvas, artData, cw, chW, W, H, artClipPath);
      syncClippedOverlayCanvas(rec.desatCanvas, desatData, cw, chW, W, H, artClipPath, { toggleDisplay: true });

      if (rec.label) {
        this._applyLabelLighting(rec, spots);
      }
      if (doVinyl) {
        this._applyVinylTextLighting(rec, vinylData, cw, chW, spots);
      }

      this._renderFixtures(rec);
      this._renderCanvasShadows(rec, spots);
      this._buildReflection(rec, { ...floorMetrics, F, doArt, doDesat, artClipPath });
    }

    _computeStationWallBuffers(dims, spots, { doArt, doDesat, doVinyl }) {
      const P = this.preset;
      const { ceilH, wallH, cw, chW, Sx, Sy } = dims;
      const ns = spots.length;
      const aw = P.albedoW;
      const ac = P.albedoC;
      const sc = P.spotCol;
      const am = P.ambCol;
      const wall = new Float32Array(cw * chW * 3);
      const artData = doArt ? new Uint8ClampedArray(cw * chW * 4) : null;
      const desatData = doDesat ? new Uint8ClampedArray(cw * chW * 4) : null;
      const vinylData = doVinyl ? new Uint8ClampedArray(cw * chW * 4) : null;
      // Incident-light surface transfer for Lambertian objects (artworks, placards,
      // vinyl wall lettering), calibrated independently of dark wall albedo so unlit
      // shadows obey inverse-square + Lambertian falloff without ACES saturation.
      const kSurf = P.surfaceExposure;
      const surfRef = P.surfaceRefTone;
      const bounce = computeCeilingBounce(spots, cw, Sx, ceilH + wallH * 0.1);

      for (let j = 0; j < chW; j += 1) {
        const y = (j + 0.5) / Sy;
        const rowBase = j * cw;

        if (y < ceilH) {
          const v = y / ceilH;
          const Ea = P.ambientLux * P.ceilAmb * (0.62 + 0.38 * v);
          const bw = P.ceilBounce * P.albedoWLum * v * v * v;
          for (let i = 0; i < cw; i += 1) {
            const o = (rowBase + i) * 3;
            const Eb = bounce[i] * bw;
            wall[o] = ac[0] * (Ea * am[0] + Eb * sc[0]);
            wall[o + 1] = ac[1] * (Ea * am[1] + Eb * sc[1]);
            wall[o + 2] = ac[2] * (Ea * am[2] + Eb * sc[2]);
            if (artData) {
              const a = (rowBase + i) * 4;
              artData[a] = artData[a + 1] = artData[a + 2] = artData[a + 3] = 255;
            }
            if (desatData) {
              const a = (rowBase + i) * 4;
              desatData[a] = desatData[a + 1] = desatData[a + 2] = 128;
              desatData[a + 3] = 0;
            }
            if (vinylData) {
              const a = (rowBase + i) * 4;
              vinylData[a] = Math.min(255, (255 * tone(kSurf * (Ea * am[0]))) / surfRef);
              vinylData[a + 1] = Math.min(255, (255 * tone(kSurf * (Ea * am[1]))) / surfRef);
              vinylData[a + 2] = Math.min(255, (255 * tone(kSurf * (Ea * am[2]))) / surfRef);
              vinylData[a + 3] = 255;
            }
          }
          continue;
        }

        const u = (y - ceilH) / wallH;
        const Eamb = P.ambientLux * ambientFactor(u, P);

        for (let i = 0; i < cw; i += 1) {
          const x = (i + 0.5) / Sx;
          let Es = 0;
          for (let s = 0; s < ns; s += 1) Es += wallIrradiance(spots[s], x, y);

          const Er = Eamb * am[0] + Es * sc[0];
          const Eg = Eamb * am[1] + Es * sc[1];
          const Eb = Eamb * am[2] + Es * sc[2];
          const o = (rowBase + i) * 3;
          wall[o] = aw[0] * Er;
          wall[o + 1] = aw[1] * Eg;
          wall[o + 2] = aw[2] * Eb;

          if (artData || vinylData) {
            const a = (rowBase + i) * 4;
            const mr = Math.min(255, (255 * tone(kSurf * Er)) / surfRef);
            const mg = Math.min(255, (255 * tone(kSurf * Eg)) / surfRef);
            const mb = Math.min(255, (255 * tone(kSurf * Eb)) / surfRef);
            if (artData) {
              artData[a] = mr;
              artData[a + 1] = mg;
              artData[a + 2] = mb;
              artData[a + 3] = 255;
            }
            if (vinylData) {
              vinylData[a] = mr;
              vinylData[a + 1] = mg;
              vinylData[a + 2] = mb;
              vinylData[a + 3] = 255;
            }
            if (desatData) {
              const sat = mesopicSaturation(Eamb + Es, P);
              desatData[a] = 128;
              desatData[a + 1] = 128;
              desatData[a + 2] = 128;
              desatData[a + 3] = Math.round((1 - sat) * 255);
            }
          }
        }
      }

      return { wall, artData, desatData, vinylData };
    }

    _renderGlossyFloorRows(dims, spots, wall, out) {
      const P = this.preset;
      const { H, wallH, pxPerM, cw, chW, chF, Sx, Sy } = dims;
      const ns = spots.length;
      const af = P.albedoF;
      const sc = P.spotCol;
      const am = P.ambCol;
      const k = P.exposure;
      const eye = GEOMETRY.eyeHeightM * pxPerM;
      const Dv = GEOMETRY.viewerDistM * pxPerM;
      const focal = wallH * (GEOMETRY.viewerDistM / GEOMETRY.wallHeightM);
      const tanB0 = eye / Dv;
      const pre = new Float64Array((cw + 1) * 3);

      for (let r = 0; r < chF; r += 1) {
        const rpx = (r + 0.5) / Sy;
        const tanB = tanB0 + rpx / focal;
        const cosT = tanB / Math.sqrt(1 + tanB * tanB);
        const R = schlick(cosT, P.floorR0);
        const z = Math.max(0, Dv - eye / tanB);

        // Mirror image of the wall: same scale, flipped about the floor line.
        const jm = Math.max(0, chW - 1 - r);
        const rowO = jm * cw * 3;
        for (let i = 0; i < cw; i += 1) {
          const o = rowO + i * 3;
          pre[(i + 1) * 3] = pre[i * 3] + wall[o];
          pre[(i + 1) * 3 + 1] = pre[i * 3 + 1] + wall[o + 1];
          pre[(i + 1) * 3 + 2] = pre[i * 3 + 2] + wall[o + 2];
        }
        const rad = Math.round(P.floorRoughness * rpx * 2 * Sx);
        const Efa =
          P.ambientLux *
          P.floorAmb *
          (1 + P.floorBounce * Math.exp(-z / (0.6 * pxPerM))) *
          (1 - P.floorAO * Math.exp(-z / (0.05 * pxPerM)));

        const outRow = (chW + r) * cw * 4;
        for (let i = 0; i < cw; i += 1) {
          const x = (i + 0.5) / Sx;
          let Es = 0;
          for (let s = 0; s < ns; s += 1) Es += floorIrradiance(spots[s], x, H, z);

          const a0 = Math.max(0, i - rad);
          const b0 = Math.min(cw - 1, i + rad);
          const inv = 1 / (b0 - a0 + 1);
          const Lr0 = (pre[(b0 + 1) * 3] - pre[a0 * 3]) * inv;
          const Lr1 = (pre[(b0 + 1) * 3 + 1] - pre[a0 * 3 + 1]) * inv;
          const Lr2 = (pre[(b0 + 1) * 3 + 2] - pre[a0 * 3 + 2]) * inv;

          const kd = 1 - R;
          const L0 = af[0] * (Efa * am[0] + Es * sc[0]) * kd + R * Lr0;
          const L1 = af[1] * (Efa * am[1] + Es * sc[1]) * kd + R * Lr1;
          const L2 = af[2] * (Efa * am[2] + Es * sc[2]) * kd + R * Lr2;

          const q = outRow + i * 4;
          const n = Math.random() - 0.5;
          out[q] = tone(L0 * k) + n;
          out[q + 1] = tone(L1 * k) + n;
          out[q + 2] = tone(L2 * k) + n;
          out[q + 3] = 255;
        }
      }

      return { focal, tanB0 };
    }

    _encodeWallRows(cw, chW, wall, out, k) {
      for (let p = 0, n = cw * chW; p < n; p += 1) {
        const o = p * 3;
        const q = p * 4;
        const d = Math.random() - 0.5; // dithering kills gradient banding
        out[q] = tone(wall[o] * k) + d;
        out[q + 1] = tone(wall[o + 1] * k) + d;
        out[q + 2] = tone(wall[o + 2] * k) + d;
        out[q + 3] = 255;
      }
    }

    /* ---------------- surface shading: placard & vinyl typography ---------------- */

    _sampleWallPoint(rec, spots, px, py) {
      const P = this.preset;
      const { ceilH, wallH } = rec.geo;
      const u = Math.max(0, Math.min(1, (py - ceilH) / Math.max(1, wallH)));
      const Eamb = P.ambientLux * ambientFactor(u, P);
      let Es = 0;
      for (let s = 0; s < spots.length; s += 1) {
        Es += wallIrradiance(spots[s], px, py);
      }
      const Er = Eamb * P.ambCol[0] + Es * P.spotCol[0];
      const Eg = Eamb * P.ambCol[1] + Es * P.spotCol[1];
      const Eb = Eamb * P.ambCol[2] + Es * P.spotCol[2];
      const kSurf = P.surfaceExposure;
      const ref = P.surfaceRefTone;
      return {
        lux: Eamb + Es,
        E: [Er, Eg, Eb],
        mul: [
          Math.round(Math.min(255, (255 * tone(kSurf * Er)) / ref)),
          Math.round(Math.min(255, (255 * tone(kSurf * Eg)) / ref)),
          Math.round(Math.min(255, (255 * tone(kSurf * Eb)) / ref))
        ]
      };
    }

    _applyLabelLighting(rec, spots) {
      const lb = rec.label;
      if (!lb || !lb.el) return;

      const P = this.preset;
      const isDark = P.mesopicMaxDesat > 0;
      const boardStop = (x, y) => {
        const pt = this._sampleWallPoint(rec, spots, lb.x + lb.w * x, lb.y + lb.h * y);
        if (isDark) {
          const mult = 1.65;
          const fill = 0.004;
          const r = Math.round(Math.min(86, tone(P.albedoW[0] * mult * P.exposure * pt.E[0] + fill)));
          const g = Math.round(Math.min(87, tone(P.albedoW[1] * mult * P.exposure * pt.E[1] + fill)));
          const b = Math.round(Math.min(90, tone(P.albedoW[2] * mult * P.exposure * pt.E[2] + fill)));
          return `rgb(${r}, ${g}, ${b})`;
        }
        const mult = 1.24;
        const r = Math.round(Math.min(242, tone(P.albedoW[0] * mult * P.exposure * pt.E[0])));
        const g = Math.round(Math.min(239, tone(P.albedoW[1] * mult * P.exposure * pt.E[1])));
        const b = Math.round(Math.min(233, tone(P.albedoW[2] * mult * P.exposure * pt.E[2])));
        return `rgb(${r}, ${g}, ${b})`;
      };

      lb.el.style.setProperty('--label-light-tl', boardStop(0.08, 0.1));
      lb.el.style.setProperty('--label-light-mid', boardStop(0.5, 0.5));
      lb.el.style.setProperty('--label-light-br', boardStop(0.92, 0.9));
      this._renderLabelShadow(rec, spots);
    }

    _applyVinylTextLighting(rec, vinylData, cw, chW, spots) {
      const P = this.preset;
      const { W, H } = rec.geo;
      const vc = rec.vinylCanvas;
      // Downsample smooth irradiance map (~136px wide) for instant PNG encoding + GPU bilinear filtering
      const tw = Math.max(16, Math.min(cw, 144));
      const th = Math.max(12, Math.round((chW * tw) / cw));

      if (!this._scratchVinyl) {
        this._scratchVinyl = document.createElement('canvas');
      }
      const srcCv = this._scratchVinyl;
      srcCv.width = cw;
      srcCv.height = chW;
      srcCv.getContext('2d').putImageData(new ImageData(vinylData, cw, chW), 0, 0);

      vc.width = tw;
      vc.height = th;
      const vctx = vc.getContext('2d');
      vctx.imageSmoothingEnabled = true;
      vctx.drawImage(srcCv, 0, 0, tw, th);
      if (P.vinylFill) {
        vctx.fillStyle = `rgba(255, 255, 255, ${P.vinylFill})`;
        vctx.fillRect(0, 0, tw, th);
      }
      const dataUrl = vc.toDataURL('image/png');

      rec.el.style.setProperty('--station-vinyl-light-map', `url("${dataUrl}")`);
      rec.el.style.setProperty('--station-wall-w', `${W}px`);
      rec.el.style.setProperty('--station-wall-h', `${H}px`);

      const nodes = rec.content.querySelectorAll(VINYL_TEXT_SELECTORS);
      nodes.forEach((node) => {
        // Read fresh theme CSS color (`-webkit-text-fill-color: transparent` leaves `color` intact)
        node.style.removeProperty('--vinyl-ink');
        const baseColor = global.getComputedStyle(node).color;
        const box = layoutBoxInStation(node, rec.el, rec.content);
        const sample = this._sampleWallPoint(rec, spots, box.x + box.w * 0.5, box.y + box.h * 0.5);
        const sat = mesopicSaturation(sample.lux, P);
        const ink = applyMesopicToCssColor(baseColor, sat, null);

        node.classList.add('vinyl-lit-text');
        node.style.setProperty('--vinyl-ox', `${(-box.x).toFixed(1)}px`);
        node.style.setProperty('--vinyl-oy', `${(-box.y).toFixed(1)}px`);
        node.style.setProperty('--vinyl-ink', ink);

        // Physically attenuate decorative ruled borders on titles, quotes, and action links
        if (node.classList.contains('title-wall-line')) {
          this._attenuateRuleBorder(rec, spots, node, 'borderTopColor', box.x + box.w * 0.5, box.y, true);
        } else if (node.classList.contains('statement-quote')) {
          this._attenuateRuleBorder(rec, spots, node, 'borderLeftColor', box.x, box.y + box.h * 0.5, false);
        } else if (node.classList.contains('btn-credit-link')) {
          this._attenuateRuleBorder(rec, spots, node, 'borderBottomColor', box.x + box.w * 0.5, box.y + box.h, false);
        }
      });
    }

    _attenuateRuleBorder(rec, spots, node, prop, sampleX, sampleY, requireWidth) {
      node.style[prop] = '';
      const cs = global.getComputedStyle(node);
      if (requireWidth && !(parseFloat(cs.borderTopWidth) > 0)) return;
      const bSample = this._sampleWallPoint(rec, spots, sampleX, sampleY);
      const bSat = mesopicSaturation(bSample.lux, this.preset);
      node.style[prop] = applyMesopicToCssColor(cs[prop], bSat, bSample.mul);
    }

    /* ---------------- ceiling fixtures ---------------- */

    _renderFixtures(rec) {
      rec.ceiling.querySelectorAll('.track-spot').forEach((n) => n.remove());
      rec.spots.forEach((s) => {
        if (rec.geo && (s.x < 8 || s.x > rec.geo.W - 8)) return;
        const f = document.createElement('span');
        f.className = 'track-spot';
        f.style.left = `${s.x}px`;
        f.style.setProperty('--spot-intensity', (s.luxRatio !== undefined ? s.luxRatio : 1).toFixed(3));
        const yawDeg = (-Math.atan2(s.dx, Math.max(0.1, s.dy)) / DEG) * 0.5;
        f.style.setProperty('--spot-yaw', `${yawDeg.toFixed(1)}deg`);
        f.innerHTML = '<i class="track-spot-stem"></i><i class="track-spot-head"></i>';
        rec.ceiling.appendChild(f);
      });
    }

    /* ---------------- 3D multi-light canvas & foamboard shadows ---------------- */

    _renderCanvasShadows(rec, spots) {
      const g = rec.geo;
      const items = rec.label ? rec.panels.concat([rec.label]) : rec.panels;
      if (!rec.shadowCanvas || !items.length) {
        if (rec.shadowCanvas) rec.shadowCanvas.style.display = 'none';
        return;
      }

      const { occluders, bounds } = this._collectShadowOccluders(rec, spots, items);
      const sw = bounds.boxR - bounds.boxL;
      const sh = bounds.boxB - bounds.boxT;
      if (sw <= 0 || sh <= 0) {
        rec.shadowCanvas.style.display = 'none';
        occluders.forEach((occ) => {
          occ.el.style.boxShadow = 'none';
        });
        return;
      }

      this._rasterizeShadowMap(rec, spots, occluders, bounds);
      occluders.forEach((occ) => {
        occ.el.style.boxShadow = 'none';
      });
    }

    _collectShadowOccluders(rec, spots, items, surfaceDepthCm = 0) {
      const P = this.preset;
      const g = rec.geo;
      let boxL = g.W;
      let boxR = 0;
      let boxT = g.H;
      let boxB = g.ceilH;

      const occluders = items.map((item) => {
        if (item.w <= 0 || item.h <= 0) return null;
        const depthCm = item.depthCm - surfaceDepthCm;
        if (depthCm <= 0) return null;
        const isLabel = item === rec.label;
        const depth = (depthCm / 100) * g.pxPerM;
        const xL = item.x;
        const xR = item.x + item.w;
        const yT = item.y;
        const yB = item.y + item.h;
        const aoDepth = depth * (isLabel ? 1.25 : 0.85);
        const aoMaxR = isLabel ? Math.max(3, depth * 2.5) : Math.max(10, depth * 3.5);
        const aoStrength = isLabel ? P.labelAoStrength : P.aoStrength;

        const hulls = spots.map((spot) => {
          const hull = projectShadowOnSurface(item, spot, g.pxPerM, P.sourceDiamM, surfaceDepthCm);
          if (!hull) return null;
          if (hull.minX < boxL) boxL = hull.minX;
          if (hull.maxX > boxR) boxR = hull.maxX;
          if (hull.minY < boxT) boxT = hull.minY;
          if (hull.maxY > boxB) boxB = hull.maxY;
          return hull;
        });

        const aoL = xL - aoMaxR;
        const aoR = xR + aoMaxR;
        const aoT = yT - aoMaxR;
        const aoB = yB + aoMaxR;
        if (aoL < boxL) boxL = aoL;
        if (aoR > boxR) boxR = aoR;
        if (aoT < boxT) boxT = aoT;
        if (aoB > boxB) boxB = aoB;

        return {
          el: item.el,
          xL,
          xR,
          yT,
          yB,
          aoDepth2: aoDepth * aoDepth,
          aoMaxR,
          aoStrength,
          aoL,
          aoR,
          aoT,
          aoB,
          hulls
        };
      }).filter(Boolean);

      return {
        occluders,
        bounds: {
          boxL: Math.max(0, Math.floor(boxL)),
          boxR: Math.min(g.W, Math.ceil(boxR)),
          boxT: Math.max(g.ceilH, Math.floor(boxT)),
          boxB: Math.min(g.H, Math.ceil(boxB))
        }
      };
    }

    _rasterizeShadowBuffer(rec, spots, occluders, bounds, { maxScale, maxDim, skipInside }) {
      const P = this.preset;
      const g = rec.geo;
      const { boxL, boxR, boxT, boxB } = bounds;
      const sw = boxR - boxL;
      const sh = boxB - boxT;
      const sScale = Math.min(maxScale, maxDim / Math.max(sw, sh, 1));
      const cw = Math.max(4, Math.round(sw * sScale));
      const ch = Math.max(4, Math.round(sh * sScale));
      const stepX = sw / cw;
      const stepY = sh / ch;

      const ns = spots.length;
      const aw = P.albedoW;
      const sc = P.spotCol;
      const am = P.ambCol;
      const k = P.exposure;
      const gamma = P.shadowGamma !== undefined ? P.shadowGamma : 1;

      const img = new ImageData(cw, ch);
      const data = img.data;
      data.fill(255); // opaque white = identity under mix-blend-mode: multiply

      const no = occluders.length;
      const spotVis = new Float32Array(ns);
      let hasShadow = false;

      for (let j = 0; j < ch; j += 1) {
        const y = boxT + (j + 0.5) * stepY;
        const u = Math.max(0, Math.min(1, (y - g.ceilH) / g.wallH));
        const Eamb = P.ambientLux * ambientFactor(u, P);
        const rowOffset = j * cw * 4;

        for (let i = 0; i < cw; i += 1) {
          const x = boxL + (i + 0.5) * stepX;

          if (skipInside) {
            let insidePanel = false;
            for (let o = 0; o < no; o += 1) {
              const oc = occluders[o];
              if (x >= oc.xL + stepX && x <= oc.xR - stepX && y >= oc.yT + stepY && y <= oc.yB - stepY) {
                insidePanel = true;
                break;
              }
            }
            if (insidePanel) continue;
          }

          let vao = 1;
          for (let o = 0; o < no; o += 1) {
            const oc = occluders[o];
            if (x < oc.aoL || x > oc.aoR || y < oc.aoT || y > oc.aoB) continue;
            const cx = x < oc.xL ? oc.xL : x > oc.xR ? oc.xR : x;
            const cy = y < oc.yT ? oc.yT : y > oc.yB ? oc.yB : y;
            const dx = x - cx;
            const dy = y - cy;
            const r2 = dx * dx + dy * dy;
            const r = Math.sqrt(r2);
            if (r < oc.aoMaxR) {
              const sinY = dy / Math.max(1e-4, r);
              const dirBias = 0.9 + 0.25 * sinY;
              const hemi = 1 - r / Math.sqrt(r2 + oc.aoDepth2);
              vao *= Math.max(0.2, 1 - oc.aoStrength * dirBias * hemi);
            }
          }

          let anySpotOccluded = false;
          for (let s = 0; s < ns; s += 1) {
            let vs = 1;
            for (let o = 0; o < no; o += 1) {
              const frac = evalHullOcclusion(x, y, occluders[o].hulls[s]);
              if (frac > 0) vs *= 1 - frac;
            }
            spotVis[s] = vs;
            if (vs < 0.999) anySpotOccluded = true;
          }

          if (vao >= 0.999 && !anySpotOccluded) continue;
          hasShadow = true;

          let EsLit = 0;
          let EsShd = 0;
          for (let s = 0; s < ns; s += 1) {
            const es = wallIrradiance(spots[s], x, y);
            EsLit += es;
            EsShd += es * (spotVis[s] + (1 - spotVis[s]) * SHADOW_BOUNCE);
          }

          const ErLit = Eamb * am[0] + EsLit * sc[0];
          const EgLit = Eamb * am[1] + EsLit * sc[1];
          const EbLit = Eamb * am[2] + EsLit * sc[2];
          const ErShd = Eamb * vao * am[0] + EsShd * sc[0];
          const EgShd = Eamb * vao * am[1] + EsShd * sc[1];
          const EbShd = Eamb * vao * am[2] + EsShd * sc[2];

          let trR = Math.min(1, tone(aw[0] * k * ErShd) / Math.max(1, tone(aw[0] * k * ErLit)));
          let trG = Math.min(1, tone(aw[1] * k * EgShd) / Math.max(1, tone(aw[1] * k * EgLit)));
          let trB = Math.min(1, tone(aw[2] * k * EbShd) / Math.max(1, tone(aw[2] * k * EbLit)));

          if (gamma !== 1) {
            trR = Math.pow(trR, gamma);
            trG = Math.pow(trG, gamma);
            trB = Math.pow(trB, gamma);
          }

          const d = (Math.random() - 0.5) * 0.6;
          const q = rowOffset + i * 4;
          data[q] = Math.max(0, Math.min(255, trR * 255 + d));
          data[q + 1] = Math.max(0, Math.min(255, trG * 255 + d));
          data[q + 2] = Math.max(0, Math.min(255, trB * 255 + d));
        }
      }

      return { img, cw, ch, hasShadow };
    }

    _rasterizeShadowMap(rec, spots, occluders, bounds) {
      const { boxL, boxR, boxT, boxB } = bounds;
      const { img, cw, ch } = this._rasterizeShadowBuffer(
        rec,
        spots,
        occluders,
        bounds,
        { maxScale: 0.5, maxDim: 480, skipInside: true }
      );
      const cv = rec.shadowCanvas;
      cv.width = cw;
      cv.height = ch;
      cv.style.left = `${boxL}px`;
      cv.style.top = `${boxT}px`;
      cv.style.width = `${boxR - boxL}px`;
      cv.style.height = `${boxB - boxT}px`;
      cv.style.display = '';
      cv.getContext('2d').putImageData(img, 0, 0);
    }

    _renderLabelShadow(rec, spots) {
      const lb = rec.label;
      if (!lb || !lb.el || lb.w <= 0 || lb.h <= 0 || !rec.panels.length) {
        if (lb && lb.el) lb.el.style.removeProperty('--label-shadow-map');
        return;
      }

      const { occluders } = this._collectShadowOccluders(rec, spots, rec.panels, lb.depthCm);
      const lbL = lb.x;
      const lbR = lb.x + lb.w;
      const lbT = lb.y;
      const lbB = lb.y + lb.h;
      const hitsLabel = (minX, maxX, minY, maxY) =>
        maxX > lbL && minX < lbR && maxY > lbT && minY < lbB;
      const activeOccluders = occluders.filter((oc) =>
        hitsLabel(oc.aoL, oc.aoR, oc.aoT, oc.aoB) ||
        oc.hulls.some((h) => h && hitsLabel(h.minX, h.maxX, h.minY, h.maxY))
      );
      if (!activeOccluders.length) {
        lb.el.style.removeProperty('--label-shadow-map');
        return;
      }

      const { img, cw, ch, hasShadow } = this._rasterizeShadowBuffer(
        rec,
        spots,
        activeOccluders,
        { boxL: lbL, boxR: lbR, boxT: lbT, boxB: lbB },
        { maxScale: 1, maxDim: 180, skipInside: false }
      );
      if (!hasShadow) {
        lb.el.style.removeProperty('--label-shadow-map');
        return;
      }

      if (!this._scratchLabelShadow) {
        this._scratchLabelShadow = document.createElement('canvas');
      }
      const cv = this._scratchLabelShadow;
      cv.width = cw;
      cv.height = ch;
      cv.getContext('2d').putImageData(img, 0, 0);
      lb.el.style.setProperty('--label-shadow-map', `url("${cv.toDataURL('image/png')}")`);
    }

    /* ---------------- floor reflection of the works ---------------- */

    _buildReflection(rec, fl) {
      const P = this.preset;
      const refl = rec.reflection;
      refl.innerHTML = '';
      if (!rec.content || fl.F < 4) return;

      // Fresnel weight per floor row (strong at grazing angles near the wall).
      const fresnelAt = (rpx) => {
        const tanB = fl.tanB0 + rpx / fl.focal;
        const cosT = tanB / Math.sqrt(1 + tanB * tanB);
        return Math.min(0.88, schlick(cosT, P.floorR0) * P.reflectGain);
      };
      const steps = 10;
      const stops = [];
      for (let s = 0; s <= steps; s += 1) {
        const rpx = (fl.F * s) / steps;
        const falloff = 1 - (s / steps) * 0.25;
        const fade = s === steps ? 0 : 1; // soft end at the bottom of the band
        stops.push(`rgba(0,0,0,${(fresnelAt(rpx) * falloff * fade).toFixed(3)}) ${rpx.toFixed(1)}px`);
      }
      const mask = `linear-gradient(to top, ${stops.join(', ')}, transparent ${fl.F.toFixed(1)}px)`;

      const { W, H } = rec.geo;
      const blurPx = Math.max(1.2, P.floorRoughness * fl.F * 0.45);
      const layer = document.createElement('div');
      layer.className = 'reflection-layer';
      const clone = rec.content.cloneNode(true);
      clone.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
      clone.querySelectorAll('img').forEach((im) => {
        im.addEventListener('error', () => {
          im.style.visibility = 'hidden';
        });
      });
      layer.appendChild(clone);

      // Apply the exact same physical irradiance & mesopic desaturation to reflected artworks
      if (fl.doDesat && rec.desatCanvas && fl.artClipPath) {
        layer.appendChild(cloneClippedCanvas(rec.desatCanvas, 'station-art-desat', W, H, fl.artClipPath));
      }
      if (fl.doArt && rec.artCanvas && fl.artClipPath) {
        layer.appendChild(cloneClippedCanvas(rec.artCanvas, 'station-art-light', W, H, fl.artClipPath));
      }

      layer.style.webkitMaskImage = mask;
      layer.style.maskImage = mask;
      layer.style.filter = `blur(${blurPx.toFixed(1)}px)`;
      refl.appendChild(layer);
    }

    /* ---------------- archive poster stage lighting ---------------- */

    _renderArchiveSurface(rec, P, box) {
      this._renderArchiveWallCanvas(rec, P);
      this._renderArchivePosterStrip(rec, P, box);
    }

    _renderArchiveWallCanvas(rec, P) {
      const { W, H, ceilH, wallH } = rec.geo;
      const res = Math.min(0.34, 520 / W);
      const cw = Math.max(8, Math.round(W * res));
      const chW = Math.max(8, Math.round(H * res));
      const Sx = cw / W;
      const Sy = chW / H;

      const spots = rec.spots;
      const ns = spots.length;
      const aw = P.albedoW;
      const ac = P.albedoC;
      const sc = P.spotCol;
      const am = P.ambCol;
      const k = P.exposure;
      const bounce = computeCeilingBounce(spots, cw, Sx, ceilH + wallH * 0.1);

      const img = new ImageData(cw, chW);
      const out = img.data;

      for (let j = 0; j < chW; j += 1) {
        const y = (j + 0.5) / Sy;
        const rowBase = j * cw;

        if (y < ceilH) {
          const v = y / Math.max(1, ceilH);
          const Ea = P.ambientLux * P.ceilAmb * (0.62 + 0.38 * v);
          const bw = P.ceilBounce * P.albedoWLum * v * v * v;
          for (let i = 0; i < cw; i += 1) {
            const Eb = bounce[i] * bw;
            const L0 = ac[0] * (Ea * am[0] + Eb * sc[0]);
            const L1 = ac[1] * (Ea * am[1] + Eb * sc[1]);
            const L2 = ac[2] * (Ea * am[2] + Eb * sc[2]);
            const q = (rowBase + i) * 4;
            const d = Math.random() - 0.5;
            out[q] = tone(L0 * k) + d;
            out[q + 1] = tone(L1 * k) + d;
            out[q + 2] = tone(L2 * k) + d;
            out[q + 3] = 255;
          }
          continue;
        }

        const u = Math.min(1, (y - ceilH) / wallH);
        const Eamb = P.ambientLux * ambientFactor(u, P);

        for (let i = 0; i < cw; i += 1) {
          const x = (i + 0.5) / Sx;
          let Es = 0;
          for (let s = 0; s < ns; s += 1) Es += wallIrradiance(spots[s], x, y);

          const L0 = aw[0] * (Eamb * am[0] + Es * sc[0]);
          const L1 = aw[1] * (Eamb * am[1] + Es * sc[1]);
          const L2 = aw[2] * (Eamb * am[2] + Es * sc[2]);
          const q = (rowBase + i) * 4;
          const d = Math.random() - 0.5;
          out[q] = tone(L0 * k) + d;
          out[q + 1] = tone(L1 * k) + d;
          out[q + 2] = tone(L2 * k) + d;
          out[q + 3] = 255;
        }
      }

      const cv = rec.canvas;
      cv.width = cw;
      cv.height = chW;
      cv.style.width = `${W}px`;
      cv.style.height = `${H}px`;
      cv.getContext('2d').putImageData(img, 0, 0);
      cv.classList.add('is-ready');
    }

    _renderArchivePosterStrip(rec, P, box) {
      const { H, ceilH, wallH } = rec.geo;
      const spots = rec.spots;
      const ns = spots.length;
      const sc = P.spotCol;
      const am = P.ambCol;

      // Incident-light + mesopic desaturation strip across the poster track band
      const stripX = box.arenaX - box.arenaW;
      const stripW = Math.max(64, box.arenaW * 3);
      const sw = 192;
      const sh = 96;
      const doDesat = P.mesopicMaxDesat > 0;
      const artStrip = new Uint8ClampedArray(sw * sh * 4);
      const desatStrip = doDesat ? new Uint8ClampedArray(sw * sh * 4) : null;
      const kSurf = P.surfaceExposure;
      const surfRef = P.surfaceRefTone;

      for (let j = 0; j < sh; j += 1) {
        const y = box.cardY + ((j + 0.5) / sh) * box.cardH;
        const u = Math.max(0, Math.min(1, (y - ceilH) / wallH));
        const Eamb = P.ambientLux * ambientFactor(u, P);
        const rowBase = j * sw;

        for (let i = 0; i < sw; i += 1) {
          const x = stripX + ((i + 0.5) / sw) * stripW;
          let Es = 0;
          for (let s = 0; s < ns; s += 1) Es += wallIrradiance(spots[s], x, y);

          const Er = Eamb * am[0] + Es * sc[0];
          const Eg = Eamb * am[1] + Es * sc[1];
          const Eb = Eamb * am[2] + Es * sc[2];
          const a = (rowBase + i) * 4;
          artStrip[a] = Math.min(255, (255 * tone(kSurf * Er)) / surfRef);
          artStrip[a + 1] = Math.min(255, (255 * tone(kSurf * Eg)) / surfRef);
          artStrip[a + 2] = Math.min(255, (255 * tone(kSurf * Eb)) / surfRef);
          artStrip[a + 3] = 255;

          if (desatStrip) {
            const sat = mesopicSaturation(Eamb + Es, P);
            desatStrip[a] = 128;
            desatStrip[a + 1] = 128;
            desatStrip[a + 2] = 128;
            desatStrip[a + 3] = Math.round((1 - sat) * 255);
          }
        }
      }

      rec.artStripCanvas.width = sw;
      rec.artStripCanvas.height = sh;
      rec.artStripCanvas.getContext('2d').putImageData(new ImageData(artStrip, sw, sh), 0, 0);
      const artUrl = rec.artStripCanvas.toDataURL('image/png');

      rec.stripX = stripX;
      rec.stripW = stripW;
      rec.el.style.setProperty('--archive-wall-h', `${H}px`);
      rec.el.style.setProperty('--archive-strip-w', `${stripW.toFixed(1)}px`);
      rec.el.style.setProperty('--archive-art-light-map', `url("${artUrl}")`);

      if (desatStrip) {
        rec.desatStripCanvas.width = sw;
        rec.desatStripCanvas.height = sh;
        rec.desatStripCanvas.getContext('2d').putImageData(new ImageData(desatStrip, sw, sh), 0, 0);
        const desatUrl = rec.desatStripCanvas.toDataURL('image/png');
        rec.el.style.setProperty('--archive-art-desat-map', `url("${desatUrl}")`);
      } else {
        rec.el.style.setProperty('--archive-art-desat-map', 'none');
      }
    }

    _applyArchivePosterShadow(rec, P) {
      const g = rec.geo;
      const panel = rec.panels[0];
      if (!g || !panel) return;
      const k = P.exposure * P.albedoWLum;
      const depth = (panel.depthCm / 100) * g.pxPerM;
      const cx = panel.x + panel.w / 2;
      const bottom = panel.y + panel.h;
      const yProbe = Math.min(g.H - 1, bottom + depth * 1.5);
      const u = Math.max(0, Math.min(1, (yProbe - g.ceilH) / g.wallH));
      const Eamb = P.ambientLux * ambientFactor(u, P);
      const parts = rec.spots.map((s) => wallIrradiance(s, cx, yProbe));
      const Etot = Eamb + parts.reduce((a, b) => a + b, 0);
      const shadows = [];

      rec.spots.forEach((s, i) => {
        const Ek = parts[i];
        if (Ek < Etot * 0.04) return;
        const f = depth / Math.max(1, s.z - depth);
        const dx = (cx - s.x) * f;
        const dy = (bottom - s.y) * f;
        const blur = Math.max(depth * 0.45, P.sourceDiamM * g.pxPerM * f * 2 + 0.8);
        const lit = tone(k * Etot);
        const unlit = tone(k * (Etot - Ek));
        const alpha = Math.min(0.85, (1 - unlit / Math.max(1, lit)) * P.shadowGain);
        shadows.push(
          `${dx.toFixed(1)}px ${dy.toFixed(1)}px ${blur.toFixed(1)}px rgba(8, 9, 12, ${alpha.toFixed(3)})`
        );
      });

      shadows.push(
        `0 ${(depth * 0.35).toFixed(1)}px ${Math.max(1.5, depth * 1.7).toFixed(1)}px rgba(6, 7, 10, ${P.aoShadow.toFixed(3)})`
      );
      rec.el.style.setProperty('--poster-shadow-active', shadows.join(', '));
    }
  }

  global.GalleryLighting = new GalleryLightingController();
})(window);
