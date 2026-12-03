/**
 * Wood's ground (ADR 0029): three levels of one material, strong to weak.
 *  - Known land is a thick slab cut across a trunk, drawn as end grain: pale earlywood and thin dark latewood rings
 *    of uneven width (denser towards the bark, a slight wobble), faint medullary rays, a pith dot at each core,
 *    sapwood paler than heartwood, one or two short drying checks from a core (at most ~52 px on screen), a rough
 *    bark rim and a soft shadow on what lies below it; each contour step is one bolder ring burned in with uneven heat.
 *  - Weak ground (covered, not known) is a thin flat veneer of the same wood: a pale sheet clearly lighter than the
 *    bench, a few faint rings, easing a little at its edge, a fine burned outline and a soft shadow on the bench.
 *    The veneer also takes a margin round known land, so a slab always sits on it: known, then weak, then the bench.
 *  - The rest is a workbench top: planks with a flowing grain bending round a knot here and there, seams with a hint
 *    of depth, a few old scratches; far back and faint, gone under the veneer and slabs.
 * The plane's fresh stripe is the disturbance's r (paler wood, crisper rings; heals in ~40 s). A click is a small
 * shaving curl that springs up, settles and fades, in the ground (so behind the topics).
 */

export const MAXC = 12;
// q ~ the distance from a core in bells (sqrt(log(K / land)) is linear in the distance for one bell); W grows a
// little faster outwards (rings denser towards the bark) plus two slow sines for uneven years: monotone. Ring
// boundaries are whole multiples of the period P (1, 2, 4... where rings crowd under MINPX px).
const RK = 6, NR = 11, MINPX = 3.2;

// Budget: field() 4 reads + one map-space noiseTex() read (the bench's grain, or the wood's pores) + disturb() 1;
// one noise() only near a burned ring. The rings' rate is analytic, so all wood work happens on the wood only; the
// core loop (12) runs on slabs only. The disturbance is read at the top, in uniform control flow: read inside the
// nested slab branch it returned 0 on one GPU's driver.
export const fragment = `
const float RK = ${RK.toFixed(1)}, NR = ${NR.toFixed(1)}, MINPX = ${MINPX.toFixed(2)};
float ringQ(float land) { return sqrt(max(log(RK / max(land, 1e-3)), 0.0)); }
float wobble(vec2 m) { return 0.24 * sin(m.x / 41.0 + m.y / 97.0) + 0.16 * sin(m.y / 29.0 - m.x / 83.0); }
// W and its change per device px, from the land and the land's rate (analytic: callable in a branch).
vec2 ringWG(float land, float g, vec2 map) {
  float q = ringQ(land), s = q * NR;
  float W = s * (1.0 + 0.3 * q) + 0.7 * sin(s * 0.41 + 1.3) + 0.22 * sin(s * 1.37 + 0.4) + wobble(map);
  float dW = NR * (1.0 + 0.6 * q + 0.287 * cos(s * 0.41 + 1.3) + 0.301 * cos(s * 1.37 + 0.4));
  return vec2(W, dW * g / max(2.0 * q * land, 1e-6));
}
float hair(float d, float w) { return clamp(max(w, 1.0) * 0.5 + 0.5 - d, 0.0, 1.0) * min(w, 1.0); }

// One period of rings: 1 in the thin dark latewood just before each boundary, a slight darkening across the pale
// earlywood towards it, 0 right after it. per: device px per period.
float ringTone(float W, float P, float per) {
  float p = fract(W / P);
  float dd = (1.0 - p) * per, d0 = p * per;
  float lw = max(0.9 * uDpr, 0.24 * per);
  float late = max(1.0 - smoothstep(0.3 * lw, lw, dd), 1.0 - smoothstep(0.0, 1.0, d0));
  return (late * 0.85 + 0.15 * smoothstep(0.2, 1.0, p)) * mix(0.55, 1.0, hash(vec2(floor(W / P), P)));
}
// The rings at this zoom: the period doubles where they crowd under MINPX, cross-faded.
float rings(float W, float gW) {
  float lev = max(0.0, log2(MINPX * uDpr * gW));
  float k = floor(lev), fr = smoothstep(0.0, 1.0, lev - k), P = exp2(k);
  float a = ringTone(W, P, P / max(gW, 1e-6));
  float b = fr > 0.0 ? ringTone(W, 2.0 * P, 2.0 * P / max(gW, 1e-6)) : 0.0;
  return mix(a, b, fr);
}

// The bench top: straight planks along x, each its own shade; a flowing grain (soft streaks from the noise read,
// and fine lines) that bends round a knot here and there; seams with a dark gap and a lit lip; a few old
// scratches. benchCoord: the grain's coordinate (bent round the knot) and the knot (offset, radius or 0).
vec2 benchCoord(vec2 map, out float gy, out vec3 knot) {
  float PW = 160.0;
  float j = floor(map.y / PW), ph = hash(vec2(j, 7.0));
  float KL = 760.0, kc = floor(map.x / KL + ph * 3.0);
  float hk = hash(vec2(j * 7.0 + kc, 31.0));
  // A knot in one stretch of plank in eight (the rest skip its hashes).
  float R = 0.0, bulge = 0.0; vec2 kd = vec2(1e4);
  if (hk > 0.875) {
    vec2 kp = vec2((kc - ph * 3.0 + 0.25 + 0.5 * fract(hk * 37.1)) * KL, (j + 0.3 + 0.4 * fract(hk * 91.7)) * PW);
    R = mix(12.0, 22.0, fract(hk * 13.3));
    kd = map - kp;
    bulge = R * R * 2.2 / (kd.x * kd.x * 0.22 + kd.y * kd.y + R * R);
  }
  float flow = sin(map.x / 310.0 + ph * 6.0 + 1.2 * sin(map.y / 140.0 + ph * 3.0)) * 26.0 + sin(map.x / 127.0 + ph * 11.0) * 7.0;
  gy = map.y + flow + kd.y * bulge;
  knot = vec3(kd, R);
  return vec2(map.x * 0.05 + ph * 211.0, gy * 0.85);
}
vec3 bench(vec2 map, vec4 nz, float far, float gy, vec3 knot) {
  float PW = 160.0;
  float j = floor(map.y / PW), ph = hash(vec2(j, 7.0));
  float streak = nz.g * 0.65 + nz.r * 0.35;
  vec3 col = mix(uBg, uHeartwood, 0.4) * (1.0 + (ph - 0.5) * 0.05 * far + (streak - 0.5) * 0.1 * far);
  // Fine grain lines, 24 map units apart, faded where they crowd.
  float GL = 24.0;
  float gl = abs(fract(gy / GL + 0.5) - 0.5) * GL * uScale * uDpr;
  col *= 1.0 - 0.07 * hair(gl, 0.8 * uDpr) * smoothstep(3.0, 6.0, GL * uScale) * far;
  // The knot: a darker oval with a few rings of its own and a dark rim.
  float R = knot.z;
  if (R > 0.0) {
    float kr = length(knot.xy * vec2(0.6, 1.4)) / R;
    if (kr < 1.3) {
      float kpx = R * uScale;
      float krings = abs(fract(kr * 3.0 + 0.5) - 0.5) / 3.0 * kpx * uDpr;
      float body = 1.0 - smoothstep(0.85, 1.0, kr);
      col = mix(col, col * 0.88, body * far);
      col = mix(col, col * 0.8, hair(krings, 0.8 * uDpr) * body * far * smoothstep(3.0, 8.0, kpx));
      col = mix(col, col * 0.72, hair(abs(kr - 1.0) * kpx * uDpr, 1.1 * uDpr) * far);
    }
  }
  // Seams: a dark gap with a lit lip just below it; butt joints now and then.
  float sy = fract(map.y / PW) * PW * uScale;
  float BL = 1300.0;
  float sx = fract(map.x / BL - ph) * BL * uScale;
  float gap = hair(min(min(sy, PW * uScale - sy), min(sx, BL * uScale - sx)) * uDpr, 1.0 * uDpr);
  float lip = hair(abs(sy - 1.6) * uDpr, 1.0 * uDpr) + hair(abs(sx - 1.6) * uDpr, 1.0 * uDpr);
  col *= 1.0 - 0.26 * gap * far;
  col *= 1.0 + 0.06 * min(lip, 1.0) * (1.0 - gap) * far;
  // Old scratches: a straight hairline here and there.
  float SC = 520.0;
  vec2 sc = floor(map / SC);
  float hs = hash(sc + 41.0);
  if (hs > 0.72) {
    vec2 p0 = (sc + 0.2 + 0.6 * vec2(hash(sc + 3.0), hash(sc + 9.0))) * SC;
    float a = hash(sc + 17.0) * 3.1416, len = mix(70.0, 190.0, fract(hs * 13.0));
    vec2 d = vec2(cos(a), sin(a)), v = map - p0;
    float t = clamp(dot(v, d), 0.0, len);
    float dist = length(v - d * t) * uScale * uDpr;
    col *= 1.0 + 0.09 * hair(dist, 0.6 * uDpr) * smoothstep(0.0, 12.0, t) * smoothstep(len, len - 12.0, t) * far;
  }
  return col;
}

// A click: a small curl of shaving springs up from the wood (overshooting a little), turns a little as it settles,
// then fades; ~1 s, under ~28 px. uTap: x, y, time, its angle. The same pale ribbon rolled into a loose spiral as
// the plane's shavings, with a soft shadow.
const float CURL_R = 8.0, CURL_TURNS = 2.3;
vec3 tapCurl(vec3 col, vec2 map) {
  float age = uTime - uTap.z;
  if (age < 0.0 || age > 1.05) return col;
  vec2 v = (map - uTap.xy) * uFxScale;
  if (dot(v, v) > 900.0) return col;
  float grow = 1.0 - exp(-age * 9.0) * cos(age * 13.0);
  float lift = smoothstep(0.0, 0.1, age) * (1.0 - smoothstep(0.12, 0.5, age));
  float fade = 1.0 - smoothstep(0.62, 1.02, age);
  float R = CURL_R * grow, aa = 0.6 / uDpr;
  // Its shadow on the wood: further off while it is up in the air.
  vec2 so = v - vec2(1.5 + 3.0 * lift, 2.0 + 4.0 * lift);
  col *= 1.0 - 0.32 * fade * (1.0 - 0.35 * lift) * exp(-dot(so, so) / max(R * R * 0.55, 1e-3));
  if (R < 0.5) return col;
  // Into the curl's frame (raised by the lift, turned, the spiral's ellipse undone).
  float a0 = uTap.w + 0.75 * (1.0 - exp(-age * 5.0));
  vec2 l = v + vec2(0.0, 3.0 * lift);
  l = vec2(cos(a0) * l.x + sin(a0) * l.y, -sin(a0) * l.x + cos(a0) * l.y);
  vec2 q = vec2(l.x / 1.25, l.y / 0.8);
  float rho = length(q), phi = mod(atan(q.y, q.x), 6.2831853);
  float A = CURL_TURNS * 6.2831853, sd = 1e3, tt = 0.0;
  for (int n = 0; n < 3; n++) {
    float a = phi + 6.2831853 * float(n);
    if (a > A) break;
    float t = a / A, r = R * (0.12 + 0.88 * t), w = max(0.8, R * (0.12 + 0.2 * t)) * 0.5;
    float d = abs(rho - r) - w;
    if (d < sd) { sd = d; tt = t; }
  }
  vec3 pale = vec3(0.925, 0.827, 0.627) * mix(0.84, 1.0, tt), edge = vec3(0.616, 0.463, 0.275);
  float body = 1.0 - smoothstep(-aa, aa, sd), rim = 1.0 - smoothstep(-aa, aa, sd - 0.55);
  col = mix(col, edge, rim * fade);
  return mix(col, pale, body * fade);
}

vec3 ground(vec2 map, vec2 css) {
  vec2 f = field(map);
  float land = f.x, g = rate(land);
  float gv = groundValue(f), gg = rate(gv);
  vec2 lg = fieldGrad(land);
  // Read in uniform control flow (inside the nested branch one driver returned 0).
  vec2 dist = disturb(map);
  float inside = (land - uLevels[0]) / max(g, 1e-7) / uDpr;           // CSS px inside the coast
  // The veneer (weak ground): covered ground, and a margin round known land (so a slab always sits on it); CSS px
  // inside its edge (the max of two signed distances: their union).
  float vin = max((gv - uGroundLevel) / max(gg, 1e-7), (land - 0.03) / max(g, 1e-7)) / uDpr;
  float veneer = clamp(vin * uDpr + 0.5, 0.0, 1.0);
  float onWood = step(-2.0, max(vin, inside));

  // One read of the tiling noise: in the bench's stretched grain coordinates, or the wood's pores (map space).
  float gy; vec3 knot;
  vec2 uvB = benchCoord(map, gy, knot);
  vec4 nz = noiseTex(onWood > 0.5 ? map * 1.1 : uvB);
  float far = 1.0 - max(veneer, smoothstep(-0.35, 0.05, gv - uGroundLevel));
  vec3 col = veneer < 0.999 ? bench(map, nz, far, gy, knot) : vec3(0.0);
  // The light comes from the top left: the slab's shadow falls on its far side.
  vec2 nOut = -lg / max(length(lg), 1e-7);
  float lit = 0.45 + 0.55 * max(0.0, dot(nOut, vec2(0.6, 0.8)));

  if (onWood > 0.5) {
    vec2 wg = ringWG(land, g, map);
    float W = wg.x, gW = wg.y;
    float ring = rings(W, gW);

    // The veneer: the same wood, thin, pale and flat, a clear step above the bench; a few faint rings; over its
    // last few px it eases a little towards the bench; a fine burned outline.
    vec3 ven = mix(mix(uBg, uHeartwood, 0.42), uSapwood, 0.42) * (0.965 + 0.07 * nz.r);
    ven = mix(ven, vec3(dot(ven, vec3(0.3, 0.55, 0.15))), 0.14);
    ven *= 1.0 - 0.04 * rings(W * 0.125, gW * 0.125);
    float thick = max(smoothstep(0.0, 7.0, vin), max(smoothstep(0.02, 0.3, gv - uGroundLevel), smoothstep(0.03, 0.12, land)));
    ven *= mix(0.9, 1.0, thick);
    vec3 c = mix(col, ven, veneer);
    c = mix(c, vec3(0.17, 0.105, 0.06), hair(abs(vin) * uDpr, 0.85 * uDpr) * 0.62);
    // A soft shadow round the veneer's edge on the bench, and the slab's soft shadow on the veneer (deeper on the
    // side away from the light), falling off smoothly.
    if (vin < 0.0) c *= 1.0 - 0.2 * pow(1.0 - smoothstep(0.0, 4.0, -vin), 1.5);
    if (inside < 0.0) { float sh = 1.0 - smoothstep(0.0, 11.0, -inside); c *= 1.0 - 0.4 * lit * sh * sh; }

    // The slab, with a rough bark edge.
    float rough = (nz.g - 0.5) * 1.6;
    float slab = clamp((inside + rough) * uDpr + 0.5, 0.0, 1.0);
    if (slab > 0.0) {
      vec3 sap = mix(uBg, uSapwood, 0.68), hw = mix(uBg, uHeartwood, 0.9);
      vec3 wood = mix(sap, hw, smoothstep(0.35, 1.2, land));
      wood *= (1.0 - 0.1 * smoothstep(1.6, 4.0, land)) * (0.955 + 0.09 * nz.r);
      // The plane's fresh stripe: paler, the rings a little crisper. The heal is exponential (half gone in ~9 s);
      // this keeps the stripe clear for ~20 s, gone by ~40 s.
      float fresh = smoothstep(0.0, 0.4, dist.r) * smoothstep(0.0, 4.0, inside);
      wood = mix(wood, mix(uSapwood, vec3(1.0, 0.93, 0.8), 0.15), fresh * 0.72);
      wood *= 1.0 - 0.28 * ring * (1.0 + 0.25 * fresh);

      // The cores: the nearest strong one gives the rays, the pith and the checks.
      float best = 0.0, second = 0.0; vec4 core = vec4(0.0); vec2 dv = vec2(1.0);
      if (land > 0.3) {
        for (int i = 0; i < ${MAXC}; i++) {
          vec4 cc = uCores[i];
          vec2 d = map - cc.xy;
          float cz = floor(cc.z), d2 = dot(d, d);
          if (d2 > 12.0 * cz * cz) continue;
          float w = cc.w * exp(-d2 / (2.0 * cz * cz));
          if (w > best) { second = best; best = w; core = cc; dv = d; } else second = max(second, w);
        }
      }
      if (best > 0.0) {
        float own = smoothstep(1.15, 1.9, best / max(second, 1e-4)) * smoothstep(0.3, 0.8, land);
        float rpx = length(dv) * uScale, th = atan(dv.y, dv.x), cs = fract(core.z) * 1000.0;
        // Medullary rays: hairline radial streaks, broken, faint and pale.
        float ai = th / 6.2831853 * 72.0, ri = floor(ai + 0.5);
        float off = abs(ai - ri) / 72.0 * 6.2831853 * rpx * uDpr;
        float seg = hash(vec2(ri * 3.1 + floor(rpx / (14.0 + 30.0 * uScale)), cs + 2.0));
        float ray = hair(off, 0.5 * uDpr) * step(0.42, seg) * smoothstep(2.2, 5.0, 6.2831853 * rpx / 72.0) * smoothstep(4.0, 12.0, rpx);
        wood *= 1.0 + 0.16 * ray * own;
        // The pith: a small dark dot at the core.
        wood = mix(wood, hw * 0.55, (1.0 - smoothstep(1.0, 2.3, rpx)) * own * 0.8);
        // Drying checks: one (two on the highest cores), at most ~52 px, fine, tapering at both ends.
        float chk = 0.0;
        for (int k = 0; k < 2; k++) {
          float hk = hash(vec2(cs, float(k) + 11.0));
          if (k == 1 && core.w < 2.3) break;
          float Lp = min(floor(core.z) * uScale * mix(0.75, 1.0, hk), 52.0);
          float a = cs * 0.731 + float(k) * (2.2 + hk);
          float along = cos(th - a) * rpx, across = sin(th - a) * rpx + 0.45 * sin(along / 5.0 + cs);
          float u = (along - 2.5) / max(Lp, 1.0);
          if (u <= 0.0 || u >= 1.0) continue;
          float wp = mix(0.35, 1.5, pow(u, 1.2)) * smoothstep(0.0, 0.15, u) * (1.0 - smoothstep(0.7, 1.0, u));
          chk = max(chk, hair(abs(across) * uDpr, max(wp, 0.3) * uDpr) * min(1.0, wp * 2.0 + 0.2));
        }
        wood = mix(wood, hw * 0.42, chk * own * 0.85);
      }

      // Each contour step: one bolder ring, burned in with uneven heat and a soft scorch.
      float dmin = 1e5, fadeL = 0.0;
      for (int i = 1; i < 5; i++) {
        float d = abs(land - uLevels[i]) / max(g, 1e-7);
        float fl = uLevelFade[i] * smoothstep(uGap * 0.75, uGap * 1.1, uStep[i] / max(g * uDpr * uScale, 1e-7));
        if (d < dmin && fl > 0.01) { dmin = d; fadeL = fl; }
      }
      if (dmin < 9.0 * uDpr) {
        float heat = smoothstep(0.15, 0.95, noise(map / 34.0 + 3.0));
        float wl = mix(0.9, 1.9, heat) * uDpr;
        float burnt = hair(dmin, wl) * mix(0.55, 0.92, heat) * fadeL;
        float sc = exp(-dmin * dmin / (2.0 * pow(wl * 1.8, 2.0))) * mix(0.1, 0.22, heat) * fadeL;
        vec3 BURN = vec3(0.15, 0.078, 0.04);
        wood = mix(wood, mix(wood, BURN, 0.5), sc);
        wood = mix(wood, BURN, burnt);
      }

      // The bark: dark, rough, its fissures lighter, a thin pale inner bark inside it; its lit side a touch lighter.
      float bw = max(2.4, 7.0 * uScale) * (0.8 + 0.45 * nz.b);
      float ins = inside + rough;
      float bark = 1.0 - smoothstep(bw - 0.6, bw + 0.6, ins);
      float inner = (1.0 - smoothstep(0.0, 0.9, abs(ins - bw - 0.7))) * 0.45;
      wood = mix(wood, mix(uHeartwood, uSapwood, 0.35) * 0.85, inner);
      vec3 barkC = mix(mix(uBg, uHeartwood, 0.22), mix(uBg, uHeartwood, 0.48), smoothstep(0.45, 0.75, nz.r) * 0.8);
      barkC *= 1.0 + 0.18 * (1.0 - lit);
      wood = mix(wood, barkC, bark);
      c = mix(c, wood, slab);
    }
    col = c;
  }
  return tapCurl(col, map);
}`;
