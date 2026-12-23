/* J.A.R.V.I.S — ITACHI "Aperture / Oculus" eye, ported to WebGL2 from the ITACHI app's own shader + motion code.
   Sources (techgptoffical/ITACHI): Fx.hlsl ps_iris / ps_arc / ps_glow / ps_disc / ps_flare / ps_voice, Oculus.cs (springs,
   boot / deepen / relax timelines, orbits, seat, gimbal, parts, marks / wheel / melt), cues.json (shared sound/picture
   times), Motion.cs (Cue, Mo, Tone, Spring). Pipeline simplified to one transparent layer (no HDR/bloom); timing, shapes
   and motion are the originals. */
'use strict';
(() => {
  const TAU = Math.PI * 2, PI = Math.PI;
  const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
  const sat = (x) => clamp(x, 0, 1);
  const fract = (x) => x - Math.floor(x);
  const mixN = (a, b, t) => a + (b - a) * t;
  const ease = (t) => { t = sat(t); return t * t * t * (t * (6 * t - 15) + 10); };
  const out4 = (t) => { t = sat(t); return 1 - Math.pow(1 - t, 4); };
  const seat = (t, at, travel) => { const u = sat((t - at + travel) / travel); return u * u * (2.2 - 1.2 * u); };
  const knock = (t, at, f = 26, d = .055) => { const u = t - at; return (u < 0 || u > .5) ? 0 : Math.exp(-u / d) * Math.sin(u * f * TAU); };

  /* cues.json — the moments sound and picture share */
  const Cue = {
    Cage: [.46, .64, .80], Gimbal: [1.02, 1.18], Lens: 1.40, Ignite: 1.72, Travel: 2.30, Dock: 2.92,
    DeepCage: [.66, .92, 1.18], Unlock: .16, Spin: 1.95, Peak: 3.05, DeepEnd: 3.9,
    RelaxLock: .62, RelaxEnd: .9,
  };
  /* Tone (Motion.cs) */
  const Tone = {
    Ice: [.96, .985, 1, 1], Mist: [.80, .92, 1, .88], Faint: [.68, .86, 1, .80], Cyan: [.14, .58, 1, 1], Ink: [.46, .82, 1, 1],
    Crimson: [1, .20, .20, 1], Amber: [1, .78, .36, 1], Good: [.46, .96, .80, 1], Black: [.010, .050, .125, 1],
  };
  const al = (c, a) => [c[0], c[1], c[2], c[3] * a];
  const lerp4 = (a, b, t) => [mixN(a[0], b[0], t), mixN(a[1], b[1], t), mixN(a[2], b[2], t), mixN(a[3], b[3], t)];

  /* ------------------------------- Spring (Motion.cs) ------------------------------- */
  class Spring {
    constructor(v, speed = 9, damp = .86) { this.v = v; this.to = v; this.vel = 0; this.w = speed; this.z = damp; }
    get still() { return Math.abs(this.to - this.v) < .0015 * Math.max(1, Math.abs(this.to)) && Math.abs(this.vel) < .01 * Math.max(1, Math.abs(this.to)); }
    step(dt) {
      const n = Math.max(1, Math.floor(dt / .006)); const h = dt / n;
      for (let i = 0; i < n; i++) { this.vel += (this.w * this.w * (this.to - this.v) - 2 * this.z * this.w * this.vel) * h; this.v += this.vel * h; }
      if (this.still) { this.v = this.to; this.vel = 0; }
    }
    jump(v) { this.v = this.to = v; this.vel = 0; }
  }

  /* ------------------------------- 4x4 matrices (row-vector, as System.Numerics) ------------------------------- */
  const I4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const mul = (a, b) => { const o = new Array(16); for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) { let s = 0; for (let k = 0; k < 4; k++) s += a[r * 4 + k] * b[k * 4 + c]; o[r * 4 + c] = s; } return o; };
  const mulAll = (...ms) => ms.reduce(mul);
  const scaleM = (x, y, z) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
  const transM = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
  const rotX = (a) => { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]; };
  const rotY = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; };
  const rotZ = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; };
  const xf = (m, x, y, z) => [x * m[0] + y * m[4] + z * m[8] + m[12], x * m[1] + y * m[5] + z * m[9] + m[13], x * m[2] + y * m[6] + z * m[10] + m[14]];

  /* ------------------------------------- shaders ------------------------------------- */
  const VS = `#version 300 es
layout(location = 0) in vec4 aPos; layout(location = 1) in vec2 aT; out vec2 vT;
void main() { vT = aT; gl_Position = aPos; }`;

  const PRELUDE = `#version 300 es
precision highp float;
in vec2 vT; out vec4 o;
uniform vec4 uCol, uA, uB, uC, uMood, uScr;
uniform float uHist[96];
const float TAU = 6.2831853, PI = 3.14159265;
const vec3 ICE = vec3(.93, .97, 1), CYAN = vec3(.14, .58, 1), CRIM = vec3(1, .13, .15), GOLD = vec3(1, .64, .15);
float sstep(float a, float b, float x) { float t = clamp((x - a) / (b - a), 0., 1.); return t * t * (3. - 2. * t); }
float ease(float t) { t = clamp(t, 0., 1.); return t * t * t * (t * (6. * t - 15.) + 10.); }
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise1(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1., 0.)), f.x), mix(hash(i + vec2(0., 1.)), hash(i + 1.), f.x), f.y); }
vec3 accent() { return mix(CYAN, uMood.z > .5 ? GOLD : CRIM, uMood.x); }
/* Soft edge so glows, rings, shockwaves and slash flares dissolve before the canvas border
   instead of being cut off in a visible square around the eye. */
float edgeFade() { vec2 e = min(gl_FragCoord.xy, uScr.xy - gl_FragCoord.xy); float band = max(6., min(uScr.x, uScr.y) * .085); return smoothstep(0., band, min(e.x, e.y)); }
`;

  /* ps_iris — The eye. SDF ball + bowl, fibres, marks / wheel / lattice, dome reflections. */
  const FS_IRIS = PRELUDE + `
float wrap(float x) { return x - TAU * round(x / TAU); }
float melt(float x, float y, float m)
{
    if (m <= .001) return x; if (m >= .999) return y;
    x += .16 * ease((m - .60) / .40); y += .34 * (1. - ease(m / .80));
    float k = .11 * sin(m * PI) + .001, h = clamp(.5 + .5 * (y - x) / k, 0., 1.);
    return mix(y, x, h) - k * h * (1. - h);
}
float marks(float r, float th, vec3 on)
{
    float d = r - mix(.02, .225, clamp(on.x * 3., 0., 1.));
    for (int k = 0; k < 3; k++)
    {
        float q = k == 0 ? on.x : k == 1 ? on.y : on.z; if (q < .01) continue;
        float a1 = wrap(th - float(k) * TAU / 3. - .2 + (1. - q) * 2.2), R = mix(.16, .575, q), z = .128 * q;
        vec2 h = vec2(r * sin(a1), r * cos(a1) - R); d = min(d, length(h) - z);
        float s1 = a1 / .74, rc = R + z * 1.35 * s1 * (1.7 - s1);
        if (s1 > 0. && s1 < 1.) d = min(d, (abs(r - rc) - z * pow(1. - s1, .72)) * .86);
    }
    return d;
}
float wheel(float r, float th)
{
    float u = r - .34, L = -1.047 + 2.27 * u - .593 * u * u, R = .75 * exp(-(r - .31) / .07) - .017 + .21 * pow(clamp((r - .31) / .69, 0., 1.), 1.2), d = r - .325;
    float m_ = (L + R) * .5, h = max((R - L) * .5, 0.);
    for (int k = 0; k < 3; k++) { float a1 = wrap(th - float(k) * TAU / 3. - m_); d = min(d, (abs(a1) - h) * r * .82); }
    return d;
}
/* Madara Mangekyō arm in arm-local space (x lateral, y along the arm): a triangular blade
   polygon from the canonical design plus the ring and solid pupil it grows out of. */
float madaraArm(vec2 q)
{
    const vec2 A[23] = vec2[23](
        vec2(0.007, 0.836), vec2(0.161, 0.713), vec2(0.200, 0.450), vec2(0.378, 0.454),
        vec2(0.507, 0.364), vec2(0.593, 0.223), vec2(0.639, 0.074), vec2(0.649, -0.040),
        vec2(0.627, -0.075), vec2(0.663, -0.137), vec2(0.694, -0.180), vec2(0.721, -0.206),
        vec2(0.741, -0.219), vec2(0.753, -0.213), vec2(0.746, -0.198), vec2(0.742, -0.186),
        vec2(0.739, -0.165), vec2(0.739, -0.140), vec2(0.729, 0.084), vec2(0.674, 0.299),
        vec2(0.573, 0.493), vec2(0.428, 0.655), vec2(0.239, 0.773));
    float d = 1e3, s = 1.0;
    for (int i = 0; i < 23; i++) {
        int j = i == 0 ? 22 : i - 1;
        vec2 e = A[j] - A[i], w = q - A[i];
        vec2 b = w - e * clamp(dot(w, e) / max(dot(e, e), 1e-6), 0., 1.);
        d = min(d, dot(b, b));
        bvec3 c = bvec3(q.y >= A[i].y, q.y < A[j].y, e.x * w.y > e.y * w.x);
        if (all(c) || all(not(c))) s *= -1.0;
    }
    float poly = s * sqrt(d);
    float ring = abs(length(q - vec2(0.0, 0.600)) - 0.200) - 0.050;
    return min(poly, ring);
}
float lattice(float r, float th, vec3 on, float m)
{
    const float R = .80, INNER = R * .258819; float d = r - mix(.02, .155, clamp(on.x * 3., 0., 1.)); float openR = r - R;
    for (int j = 0; j < 12; j++) { float g = j % 3 == 0 ? on.x : j % 3 == 1 ? on.y : on.z; float t = th - float(j) * TAU / 12. + (1. - g) * 1.4; float l = max(abs(r * cos(t) - INNER) - mix(-.02, .017, g), openR); d = min(d, l); vec2 n = vec2(r * sin(t), r * cos(t) - R * g); d = min(d, length(n) - mix(-.02, .040, g) - .012 * m); }
    return min(d, abs(r - R) - mix(-.02, .016, m));
}
float inkAt(vec2 e, float ang, vec3 on, float m) { float r = length(e) / .945, th = atan(e.x, -e.y) - ang; if (uMood.z > .5) return lattice(r, th, on, m); return melt(marks(r, th, on), wheel(r, th), m); }
float relief(vec2 e, float pupil, float red, float m, float ang, vec3 on, float blur)
{
    float r = length(e), z = -.30 * (1. - r * r); float hole = mix(pupil, .212, red); z -= .20 * sstep(hole + .02, hole - .05, r) * (1. - m);
    if (red > .01) { float d = inkAt(e, ang, on, m); z += .135 * sstep(.022, -.040, d) * red * clamp(1. - blur * 5., 0., 1.) * mix(sstep(.215, .30, r), 1., m); float g = .165 * ease((m - .72) / .28); z += .05 * sqrt(max(0., 1. - r * r / (g * g + 1e-5))) * step(.001, g); }
    return z * .80;
}
void main()
{
    vec2 p = (vT * 2. - 1.) * 1.05; float r0 = length(p), w = max(fwidth(r0), .003); if (r0 > 1. + w) discard;
    vec3 N = vec3(p, sqrt(clamp(1. - r0 * r0, 0., 1.))), ray = normalize(vec3(p * .16, -1.));
    float sy = sin(uCol.g), cy = cos(uCol.g), sx = sin(uCol.b), cx = cos(uCol.b);
    vec3 F = vec3(sy * cx, sx, cy * cx), X = vec3(cy, 0., -sy), Y = normalize(vec3(0., 1., 0.) - F * F.y); X = normalize(X - F * dot(X, F));
    mat3 to = mat3(X, Y, F);
    vec3 n = to * N, v = to * ray, Lw = normalize(vec3(-.50, -.62, .60)), L = to * Lw;
    float ang = uCol.r, red = clamp(uA.z * 1.4 - .2, 0., 1.), mm = uMood.w > .5 ? 0. : uC.w, blur = uB.w, pupil = uA.y; vec3 on = uC.xyz;
    const float Z0 = .60, RI = .80;
    vec3 glow = mix(CYAN, vec3(1., .10, .10), uA.z), k; float lit = .30 + .70 * uA.x;
    if (n.z > Z0)
    {
        vec3 d = refract(v, n, 1. / 1.22); vec3 q = n; float t0 = (n.z - (Z0 + .12)) / max(-d.z, .2); q += d * max(t0, 0.);
        float dt = (.12 + .46) / 30. / max(-d.z, .2); vec3 last = q;
        for (int s1 = 0; s1 < 30; s1++) { if (q.z < Z0 + relief(q.xy / RI, pupil, red, mm, ang, on, blur)) break; last = q; q += d * dt; }
        for (int s2 = 0; s2 < 5; s2++) { vec3 h = (last + q) * .5; if (h.z < Z0 + relief(h.xy / RI, pupil, red, mm, ang, on, blur)) q = h; else last = h; }
        vec2 e = q.xy / RI; float r = length(e), w1 = w * 1.5, dd = .006; float h0 = relief(e, pupil, red, mm, ang, on, blur);
        vec3 nn = normalize(vec3(-(relief(e + vec2(dd, 0.), pupil, red, mm, ang, on, blur) - h0) / (dd * RI), -(relief(e + vec2(0., dd), pupil, red, mm, ang, on, blur) - h0) / (dd * RI), 1.));
        float tq = atan(e.y, e.x) + uB.x, u = clamp((r - uA.y) / (1. - uA.y), 0., 1.); vec2 c1 = vec2(cos(tq), sin(tq));
        float f1 = noise1(c1 * 17. + u * 1.1 + 3.), f2 = noise1(c1 * 41. + u * 2.3 + 9.), f3 = noise1(c1 * 88. + u * 3. + 21.);
        float fib = clamp(f1 * .5 + f2 * .36 + f3 * .30 - .22, 0., 1.); fib = fib * fib * 1.9;
        float jag = (f2 - .5) * .34, rd = ease((uA.z * 1.5 - u - .18 + jag) / .20), front = exp(-pow((uA.z * 1.5 - u - .18 + jag) / .07, 2.)) * step(.001, uA.z) * step(uA.z, .995);
        float dif = clamp(dot(nn, L), 0., 1.); vec3 H = normalize(L - v);
        k = mix(vec3(.006, .050, .170), vec3(.05, .36, .92), fib); k = mix(k, vec3(.62, .92, 1.12), clamp(fib * 1.5 - .62, 0., 1.) * (1. - u * .55));
        k += vec3(.40, .85, 1.1) * exp(-pow((u - .14) / .05, 2.)) * .40 * (.5 + fib); k *= (.45 + .75 * dif) * lit * (1. + .55 * uA.w);
        k *= mix(1., .40, ease((r - .62) / .38));
        k = mix(k, vec3(.001, .008, .024) + vec3(.45, .85, 1.1) * exp(-r * r / (.0016 + .006 * uA.w + .02 * uB.y)) * uA.x * 1.4, sstep(uA.y + w1, uA.y - w1, r));
        k += CYAN * exp(-pow((r - uA.y) / .016, 2.)) * .55 * uA.x;
        if (uA.z > .001)
        {
            float th = atan(e.x, -e.y) - uCol.r, m = uC.w; vec3 g = mix(vec3(.46, .008, .018), vec3(.95, .070, .060), ease((r - .14) / .42)); g *= .80 + .42 * fib;
            float band = sstep(.775 - w1, .775 + w1, r); g = mix(g, vec3(.34, .022, .060) * (.85 + .35 * fib), band * mix(.62, 1., m));
            float ta = fract(th / TAU * 60.), tk = sstep(.5 * w1 * 60. / (TAU * max(r, .1)) + .10, .06, abs(ta - .5));
            float dial = sstep(.040, .040 - w1, abs(r - .405)) * tk * clamp(uB.x, 0., 1.) * (1. - m) * .75;
            float sect = wrap((th - .90) * 3.) / 3., ar = sstep(.40, .37, abs(sect)), tb = fract(sect / .105 + .5), bow = r - .715 + sect * sect * .10;
            float scale_ = (sstep(.006 + w1, .006, abs(bow)) + sstep(.5 * w1 / (.105 * .7) + .07, .05, abs(tb - .5)) * step(0., bow) * sstep(.062, .062 - w1, bow)) * ar * ease(m * 2. - 1.);
            float ink = 0.; int cnt = uB.w > .004 ? 12 : 1;
            for (int j = 0; j < 12; j++) { if (j >= cnt) break; float a1 = ang + (cnt > 1 ? ((float(j) + .5) / float(cnt) - .5) * uB.w : 0.); ink += sstep(w1 * .8, -w1 * .8, inkAt(e, a1, on, m)); }
            ink /= float(cnt);
            float sh = sstep(.05, -.05, inkAt(e + L.xy * .085, ang, on, m)) * (1. - ink) * clamp(1. - uB.w * 5., 0., 1.);
            g *= (.52 + .72 * dif) * (1. - .62 * sh); g += vec3(1., .16, .10) * exp(-pow((r - .50) / .20, 2.)) * .16 * (1. - band);
            g = mix(g, vec3(.05, .003, .008), clamp(max(dial, scale_), 0., 1.) * .9);
            vec3 metal = vec3(.012, .004, .007) + vec3(.07, .026, .030) * dif * dif + vec3(1., .80, .78) * pow(clamp(dot(nn, H), 0., 1.), 90.) * .30 + vec3(1., .10, .08) * pow(1. - clamp(nn.z, 0., 1.), 1.6) * .85;
            float hollow = sstep(.235, .20, r) * (1. - m); metal = mix(metal, vec3(.006, .001, .002), hollow); g = mix(g, metal, ink);
            float ge = .165 * ease((m - .72) / .28), gm = sstep(ge + w1, ge - w1, r) * step(.001, ge);
            g = mix(g, vec3(.95, .060, .055) * (.55 + .70 * dif) + pow(clamp(dot(nn, H), 0., 1.), 24.) * .5, gm);
            k = mix(k, g, red);
        }
        k *= mix(1., .12, sstep(.93, 1.0, r)); k += glow * exp(-pow((r - .985) / .020, 2.)) * .55 * lit;
        k += mix(CYAN, vec3(1.3, .35, .28), uA.z) * uB.y * exp(-r * r * 3.2) * .8;
    }
    else
    {
        k = mix(vec3(.008, .030, .068), vec3(.050, .006, .012), uA.z) * (.5 + 1.6 * clamp(dot(n, L), 0., 1.)); float la = atan(n.x, -n.y) / TAU;
        float ln = exp(-pow((n.z - .47) / .010, 2.)) + .6 * exp(-pow((n.z - .20) / .008, 2.));
        float tick = sstep(.16, .08, abs(fract(la * 48.) - .5)) * step(.30, n.z) * step(n.z, .40);
        k += glow * (ln * .55 + tick * .38) * lit; k += glow * .30 * exp(-(Z0 - n.z) / .07) * lit;
    }
    vec3 rf = reflect(ray, N); float fr = pow(1. - clamp(N.z, 0., 1.), 3.);
    vec2 hl = vec2((p.x + .36) * .88 + (p.y + .43) * -.47, (p.y + .43) * .88 + (p.x + .36) * .47);
    k += vec3(1., .99, .98) * sstep(1.10, .80, length(hl / vec2(.200, .070))) * .95 * lit;
    vec2 h2 = vec2(p.x - .34, p.y - .47);
    k += mix(vec3(.5, .8, 1.), vec3(1., .62, .58), uA.z) * sstep(1.2, .2, length(h2 / vec2(.11, .040))) * .30 * lit;
    float strip = sstep(.10, 0., abs(r0 - .90)) * sstep(.15, .85, dot(normalize(p + 1e-4), normalize(vec2(.45, .89))));
    k += glow * strip * .42 * lit; k += mix(glow, vec3(1.), .25) * fr * .75 * lit;
    /* uMood.w > .5: Sharingan mode — Kakashi's Mangekyō (w = 1) and Madara's Mangekyō (w = 2,
       +1 for the Eternal gap bars). The sentinel is exactly 0/1/2 so no other mode can match it.
       Kakashi: three slender black comma-blades spiral clockwise out of a black hub.
       Madara: three pinwheel arms with ringed "eyes" swept out of a black pupil — drawn
       INSTEAD of the three-blade wheel, never on top of it. */
    if (uMood.w > .5 && uMood.w < 1.5) {
        float spin = uCol.r * 2.2;
        float r = clamp(r0, 0., 1.);
        float a = atan(p.y, p.x) + spin;
        float live = sstep(.945, .895, r) * sstep(.050, .080, r);
        float c = .09 + .70 * r + .07 * sin(3.14159 * r);   // swept blade centreline
        float hw = .26 * pow(max(1. - r, 0.), 1.02) + .004; // taper to a sharp tip
        float du = abs(fract(fract(a / TAU * 3.) - c + .5) - .5);
        float bl = sstep(hw + .009, hw - .009, du) * live;
        float edge = sstep(hw + .026, hw + .004, du) * sstep(hw - .010, hw + .006, du) * live;
        // deep-unlock motion blur: when the click animation spins the iris, smear the blades
        // across the blur window (uB.w) so the Mangekyō whirls instead of strobing.
        if (uB.w > .02) {
            int taps = 6; float sb = 0., se = 0.;
            for (int j = 0; j < 6; j++) {
                float da = ((float(j) + .5) / float(taps) - .5) * uB.w * 2.2;
                float dj = abs(fract(fract((a + da) / TAU * 3.) - c + .5) - .5);
                sb += sstep(hw + .009, hw - .009, dj) * live;
                se += sstep(hw + .026, hw + .004, dj) * sstep(hw - .010, hw + .006, dj) * live;
            }
            bl = mix(bl, sb / float(taps), .85); edge = mix(edge, se / float(taps), .85);
        }
        float hub = sstep(.098, .076, r);
        vec3 black = vec3(.008, .000, .003);
        k = mix(k, black, .975 * max(bl, hub));
        // soft crimson bleed along the blade edge, brightening with the deep flash; thin dark iris ring
        float hot = clamp(uB.y, 0., 1.);
        k = mix(k, vec3(1., .10, .07), .45 * edge + .35 * edge * hot);
        float ring = sstep(.011, .0, abs(r - .915));
        k = mix(k, black, .82 * ring);
        k += vec3(1., .12, .08) * sstep(.022, .0, abs(r - .882)) * (.35 + .65 * hot);
        k += vec3(1., .16, .10) * edge * hot * .55;
    }
    /* Madara Uchiha's Mangekyō (uMood.w > 1.5): three pinwheel arms swept out of a black
       pupil. Each arm is a black annulus (the "eye" of the arm) cradled in a swept black
       blade that tapers to the rim, plus a solid black centre disc. The geometry follows
       the canonical 300-unit design: polygon arm + ring at 0.60, radius 0.20, thickness
       0.10, pupil 0.187, black iris border 0.933..1.0.
       uMood.w >= 1.9 (the awakened sentinel, 2) adds the Eternal Mangekyō marks: three radial
       bars filling the gaps between arms from 0.667 to the border. */
    if (uMood.w > 1.5) {
        float spinM = uCol.r * 2.2;
        float hot4 = clamp(uB.y, 0., 1.);
        float r0m = length(p);
        vec3 black4 = vec3(.006, .000, .003);
        float dM = r0m - .187;
        for (int k = 0; k < 3; k++) {
            float ck = cos(spinM + float(k) * TAU / 3.), sk = sin(spinM + float(k) * TAU / 3.);
            vec2 pM = vec2(ck * p.x - sk * p.y, sk * p.x + ck * p.y);
            dM = min(dM, madaraArm(pM));
            if (uMood.w >= 1.9) {
                float gk = cos(spinM + float(k) * TAU / 3. + TAU / 6.), gs = sin(spinM + float(k) * TAU / 3. + TAU / 6.);
                vec2 pG = vec2(gk * p.x - gs * p.y, gs * p.x + gk * p.y);
                dM = min(dM, max(abs(pG.x) - .2333, .6667 - pG.y));
            }
        }
        dM = min(dM, abs(r0m - .9667) - .0333);
        float inkM = sstep(.012, -.004, dM);
        float haloM = sstep(.060, .0, dM) * sstep(.004, .0, dM);
        k = mix(k, black4, .975 * inkM);
        k = mix(k, vec3(1., .13, .08), (.30 + .42 * hot4) * haloM);
        k += vec3(1., .15, .10) * sstep(.028, .0, abs(r0m - .895)) * (.30 + .62 * hot4);
        k += vec3(.76, .34, 1.) * sstep(.016, .0, abs(r0m - .958)) * (.32 + .55 * hot4);
    }
    if (uMood.z > .5) k = mix(k, vec3(k.r, max(k.g, k.r * .64), k.b), uA.z);
    float a = sstep(1. + w, 1. - w, r0) * uCol.a * clamp(.25 + uA.x * 2., 0., 1.) * uB.z;
    o = vec4(k, .985) * a;
}`;

  /* ps_arc — precision arcs: dust at the tips, optional tick scale, soft glow halo. a=(radius,width,start,sweep) b=(size,glow,tail,_) c=(ticks,_,_,_) */
  const FS_ARC = PRELUDE + `
void main()
{
    float sz = uB.x; vec2 p = (vT - .5) * sz; float r = length(p), th = atan(p.x, -p.y) / TAU; float k = fract(th - uA.z); if (uA.w < 0.) k = fract(-(th - uA.z)); float sw = abs(uA.w);
    float w = max(fwidth(r), .6), ring = sstep(uA.y * .5 + w * .5, uA.y * .5 - w * .5, abs(r - uA.x)); float edge = w / (TAU * max(r, 1.));
    float on_ = sw >= 1. ? 1. : sstep(sw + edge, sw - edge, k) * sstep(0., edge, k + edge * .5);
    if (uC.x > 0.) { float q = abs(fract(th * uC.x) - .5) / uC.x * TAU * r; on_ *= sstep(.5 + w, .5 - w * .2, (.5 / uC.x * TAU * r) - q); }
    on_ *= mix(1., clamp(k / max(sw, .001), 0., 1.), uB.z);
    float past = sw >= 1. ? 0. : max(0., min(k - sw, 1. - k)) * TAU * r; float fall = uA.y * 1.1 + 2.5;
    float g = exp(-(pow(r - uA.x, 2.) + past * past) / (fall * fall)) * uB.y * (sw >= 1. ? on_ : mix(1., clamp(k > sw + (1. - sw) * .5 ? 0. : k / max(sw, .001), 0., 1.), uB.z)) * ease((abs(r - uA.x) < fall * 3.) ? 1. : 0.);
    float a = ring * on_ * uCol.a, ef = edgeFade(); a *= ef; g *= ef; o = vec4(uCol.rgb * (a + g * uCol.a), clamp(a + g * .22 * uCol.a, 0., 1.));
}`;

  /* ps_glow (additive) / ps_disc / ps_flare (additive) / ps_voice */
  const FS_GLOW = PRELUDE + `
void main() { vec2 p = vT * 2. - 1.; float r = dot(p, p); float g = exp(-r * 5.) * clamp(1. - r, 0., 1.); o = vec4(uCol.rgb * g * uCol.a, g * uCol.a * uA.x) * edgeFade(); }`;
  const FS_DISC = PRELUDE + `
void main() { vec2 p = (vT - .5) * uB.x; float r = length(p); float w = max(fwidth(r), .6); float m = sstep(uA.x + w * .5, uA.x - w * .5, r) * uCol.a; m *= mix(1., sstep(uA.x, uA.x * .2, r), uA.y); o = vec4(uCol.rgb * m, m) * edgeFade(); }`;
  const FS_FLARE = PRELUDE + `
void main() { vec2 p = vT * 2. - 1.; p.y += p.x * p.x * uA.y; float x = abs(p.x), th = uA.x * pow(clamp(1. - x, 0., 1.), 1.6) + .001; float g = exp(-p.y * p.y / (th * th)) * clamp(1. - x, 0., 1.), h = exp(-p.y * p.y / (th * th * .05)) * clamp(1. - x * 1.15, 0., 1.); vec3 k = uCol.rgb * g * .55 + mix(uCol.rgb, vec3(1.), .7) * h; o = vec4(k * uCol.a, clamp(g * .5 + h, 0., 1.) * uCol.a) * edgeFade(); }`;
  const FS_VOICE = PRELUDE + `
void main()
{
    vec2 p = (vT - .5) * uB.x; float r = length(p), th = atan(p.y, p.x); float N = 96.;
    float s = (th / TAU + .5) * N; float id = floor(s), fr = abs(fract(s) - .5); float age = abs(id + .5 - N * .5);
    int n = int(min(95., age * 1.9)); float lv = uHist[n]; float len = 1.5 + lv * uA.y; float w = max(fwidth(r), .6);
    float arc = TAU * r / N;
    float bar = sstep(1.25 + w * .5, 1.25 - w * .5, fr * arc) * sstep(uA.x - w, uA.x, r) * sstep(uA.x + len + w, uA.x + len, r);
    float fade = 1. - age / (N * .5); vec3 k = mix(ICE, accent(), .25 + .6 * uA.z); float a = bar * (.20 + .80 * fade) * uA.w;
    o = vec4(k * a * (1. + lv * .7), a) * edgeFade();
}`;

  /* ------------------------------------- GL setup ------------------------------------- */
  const canvas = document.getElementById('hudEye');
  let gl = null, ok = false, W = 1, H = 1, dpr = 1;
  const progs = {};
  function compile(type, src) {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.error('ITACHI shader:', gl.getShaderInfoLog(s)); return null; }
    return s;
  }
  function program(fs) {
    const v = compile(gl.VERTEX_SHADER, VS), f = compile(gl.FRAGMENT_SHADER, fs); if (!v || !f) return null;
    const p = gl.createProgram(); gl.attachShader(p, v); gl.attachShader(p, f); gl.bindAttribLocation(p, 0, 'aPos'); gl.bindAttribLocation(p, 1, 'aT'); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { console.error('ITACHI link:', gl.getProgramInfoLog(p)); return null; }
    const u = {};
    for (const n of ['uCol', 'uA', 'uB', 'uC', 'uMood', 'uScr', 'uHist']) u[n] = gl.getUniformLocation(p, n);
    return { p, u };
  }
  let vao = null, vbo = null;
  function initGL() {
    if (!canvas) return;
    try { gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' }); } catch { gl = null; }
    if (!gl) { canvas.style.display = 'none'; return; }
    progs.iris = program(FS_IRIS); progs.arc = program(FS_ARC); progs.glow = program(FS_GLOW); progs.disc = program(FS_DISC); progs.flare = program(FS_FLARE); progs.voice = program(FS_VOICE);
    ok = !!(progs.iris && progs.arc && progs.glow && progs.disc && progs.flare && progs.voice);
    if (!ok) { console.error('ITACHI eye: shader programs failed to build'); return; }
    vao = gl.createVertexArray(); vbo = gl.createBuffer();
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, 6 * 6 * 4, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 24, 16);
    gl.bindVertexArray(null);
    gl.enable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
  }
  const buf = new Float32Array(6 * 6);
  const T6 = [[0, 0], [1, 0], [0, 1], [0, 1], [1, 0], [1, 1]];
  function submit(prog, corners) {
    for (let k = 0; k < 6; k++) { const c = corners[T6[k][0] + T6[k][1] * 2], t = T6[k]; buf[k * 6] = c[0]; buf[k * 6 + 1] = c[1]; buf[k * 6 + 2] = 0; buf[k * 6 + 3] = 1; buf[k * 6 + 4] = t[0]; buf[k * 6 + 5] = t[1]; }
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferSubData(gl.ARRAY_BUFFER, 0, buf);
    gl.drawArrays(gl.TRIANGLES, 0, 6); gl.bindVertexArray(null);
  }
  const ndc = (px, py) => [px / W * 2 - 1, 1 - py / H * 2];
  function setU(prog, time, col, a, b, c) {
    gl.useProgram(prog.p);
    gl.uniform4f(prog.u.uScr, W, H, time, 1);
    gl.uniform4f(prog.u.uCol, col[0] || 0, col[1] || 0, col[2] || 0, col[3] || 0);
    gl.uniform4f(prog.u.uA, a[0] || 0, a[1] || 0, a[2] || 0, a[3] || 0);
    gl.uniform4f(prog.u.uB, b[0] || 0, b[1] || 0, b[2] || 0, b[3] || 0);
    gl.uniform4f(prog.u.uC, c[0] || 0, c[1] || 0, c[2] || 0, c[3] || 0);
    gl.uniform4f(prog.u.uMood, mood[0], mood[1], mood[2], mood[3]);
  }
  let mood = [0, 0, 0, 0], curTime = 0, hist = new Float32Array(96);
  /* screen-aligned quad (Engine.Quad): x,y top-left, w,h size in device px, z world depth */
  function quad(fx, x, y, w, h, col, a = [], b = [], c = [], z = 0) {
    if ((col[3] || 0) <= .002) return;
    const prog = progs[fx], k = 1900 / (1900 + z);
    const x0 = W * .5 + (x - W * .5) * k, x1 = W * .5 + (x + w - W * .5) * k, y0 = H * .5 + (y - H * .5) * k, y1 = H * .5 + (y + h - H * .5) * k;
    gl.blendFunc(gl.ONE, fx === 'glow' || fx === 'flare' ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
    setU(prog, curTime, col, a, b, c); if (fx === 'voice') gl.uniform1fv(prog.u.uHist, hist);
    submit(prog, [ndc(x0, y0), ndc(x1, y0), ndc(x0, y1), ndc(x1, y1)]);
  }
  /* quad transformed by a matrix (Engine.Put on the unit quad): local corners (±.5, ±.5, 0) */
  function quadM(fx, M, w, h, col, a = [], b = [], c = []) {
    if ((col[3] || 0) <= .002) return;
    const prog = progs[fx], pts = [];
    for (const [lx, ly] of [[-.5, -.5], [.5, -.5], [-.5, .5], [.5, .5]]) {
      const p = xf(M, lx * w, ly * h, 0), k = 1900 / (1900 + p[2]);
      pts.push(ndc(W * .5 + (p[0] - W * .5) * k, H * .5 + (p[1] - H * .5) * k));
    }
    gl.blendFunc(gl.ONE, fx === 'glow' || fx === 'flare' ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
    setU(prog, curTime, col, a, b, c);
    submit(prog, pts);
  }

  /* ------------------------------------- state ------------------------------------- */
  const state = { eye: 'ambient', mode: 'safe', tier: 'standard', deep: false, hud: false, visible: false, ready: false, booted: false, still: false, muted: false };
  const X = new Spring(0, 7.5, .92), Y = new Spring(0, 7.5, .92), R = new Spring(26, 8.5, .9);
  const pupil = new Spring(.36, 13, .7), voiceS = new Spring(0, 10, .9), ign = new Spring(0, 9, 1), work = new Spring(0, 5, 1), look = new Spring(0, 5, .9), lookY = new Spring(0, 5, .9);
  let bootT = -1, deepT = -1, relaxT = -1, turn = 0, run = 0, level = 0, mine = false, flash = 0;
  let morphT = -1, morphDir = 1, morphSeq = 0; const MORPH_DUR = .95;
  let bootClock = null, deepClock = null; const fired = new Set();
  let rHud = 84, bootR = 116, curRaf = 0, lastTs = 0, started = false, inited = false, preloaded = null;
  const histBuf = new Float32Array(96); let histT = 0;
  const fire = (s) => { if (!fired.has(s)) { fired.add(s); reached(s); } };
  const booting = () => bootT >= 0;

  function reached(what) {
    if (what === 'ready') { state.booted = true; revealHud(); }
    if (what === 'set') home();
  }
  function home() {
    if (booting()) return;
    const tx = W / 2, ty = H * .5, tr = rHud;
    if (state.still) { X.jump(tx); Y.jump(ty); R.jump(tr); } else { X.to = tx; Y.to = ty; R.to = tr; }
  }

  function boot() {
    if (!ok || bootT >= 0) return;
    fired.clear(); state.ready = false; state.booted = false;
    if (state.still) { bootT = -1; ign.jump(1); state.booted = true; revealHud(); return; }
    X.jump(W / 2); Y.jump(H * .5); R.jump(bootR); look.jump(0); lookY.jump(0); ign.jump(0);
    state.deep = false; deepT = -1; relaxT = -1; bootT = 0;
    document.body.classList.remove('deep');
    bootClock = sfx('startup', .8);
  }
  function skipBoot() { if (bootT >= 0) { bootT = -1; ign.jump(1); bootClock = null; state.booted = true; revealHud(true); } }
  function revealHud(silent) {
    if (state.hud) { document.body.classList.add('hud-ready'); return; }
    state.hud = true; state.ready = true; home();
    document.body.classList.add('hud-ready');
    if (silent || state.muted) return;
    sfx('activate', .8);
    if (!state.still) {
      let i = 0;
      document.querySelectorAll('.hudcol .hud-panel').forEach((el) => {
        const d = i * 0.085; i++;
        el.style.animationDelay = d + 's';
        setTimeout(() => { if (!state.muted) sfx('panel', .5); }, 560 + d * 1000);
      });
      document.querySelectorAll('.dock .railbtn').forEach((el) => { el.style.animationDelay = (0.55 + i * 0.085) + 's'; i++; });
    }
  }

  function setState(s) {
    state.eye = s;
    pupil.to = s === 'listening' ? .44 : s === 'thinking' ? .28 : s === 'speaking' ? .34 : .36;
    voiceS.to = (s === 'listening' || s === 'speaking') ? 1 : 0;
    work.to = s === 'thinking' ? 1 : 0;
    mine = s === 'speaking';
    if (state.still) { pupil.jump(pupil.to); voiceS.jump(voiceS.to); work.jump(work.to); renderOnce(); }
    ensureLoop();
  }
  function deepen() {
    if (state.deep) return;
    skipBoot(); state.deep = true; deepT = state.still ? Cue.DeepEnd : 0; relaxT = -1; fired.delete('deep'); fired.delete('set');
    document.body.classList.add('deep');
    deepClock = state.still ? null : sfx('advanced', .62);
    ensureLoop();
  }
  function relax() {
    if (!state.deep) return;
    state.deep = false; deepT = -1; relaxT = state.still ? -1 : 0;
    document.body.classList.remove('deep');
    if (!state.still) sfx('relax', .62);
    home(); ensureLoop();
  }
  function setDeep(on) { if (on) deepen(); else relax(); }
  /* Mode / form switch transition: the eye whirls a full turn, pops, flashes and sends a
     shockwave out in the new look's colour (drawn in draw() while morphT >= 0). */
  function morphEye() {
    if (state.still || !state.ready || bootT >= 0) return;
    morphT = 0; morphDir = (morphSeq++ % 2) ? -1 : 1;
  }
  function setMode(m) {
    const next = m === 'unrestricted' || m === 'sharingan' ? m : 'safe';
    if (next === state.mode) return;
    // Switching mode leaves any click-deep state with the closing animation, so the new mode
    // starts clean in its own idle look instead of inheriting the previous mode's unlock.
    if (state.deep) relax();
    state.mode = next;
    if (state.ready) { morphEye(); sfx('shift', .62); }
    if (state.still) renderOnce();
    ensureLoop();
  }
  /* Every mode has two forms: 'standard' or 'awakened' (see draw()). Switching form does not
     close a click-deep state; it just repaints with the new form's look. */
  function setTier(t) {
    const next = t === 'awakened' ? 'awakened' : 'standard';
    if (next === state.tier) return;
    // Like setMode: switching form mid-unlock closes the deep animation cleanly so the new
    // form never inherits the previous form's spin/flood (Eternal swaps the whole iris shader).
    if (state.deep) relax();
    state.tier = next;
    if (state.ready) {
      morphEye();
      if (next === 'awakened') { sfx('reveal', .62); sfx('tick', .30); }
      else { sfx('dismiss', .62); sfx('tick', .30); }
    }
    if (state.still) renderOnce();
    ensureLoop();
  }
  function setLook(lx, ly) { look.to = clamp(lx, -1, 1); lookY.to = clamp(ly, -1, 1); }

  /* ------------------------------------- step (Oculus.Step) ------------------------------------- */
  function step(dt, wall) {
    X.step(dt); Y.step(dt); R.step(dt); pupil.step(dt); voiceS.step(dt); ign.step(dt); work.step(dt); look.step(dt); lookY.step(dt);
    const w = wall || dt;
    if (bootT >= 0) {
      bootT = bootClock ? (bootClock() ?? bootT + w) : bootT + w;
      if (bootT >= Cue.Ignite) { ign.to = 1; fire('ignite'); }
      if (bootT >= Cue.Travel) fire('travel');
      if (bootT >= Cue.Dock) { bootT = -1; bootClock = null; fire('ready'); }
    }
    if (deepT >= 0) {
      deepT = deepClock ? (deepClock() ?? deepT + w) : deepT + w;
      if (deepT >= Cue.Peak) fire('deep');
      if (deepT >= Cue.DeepEnd) { deepT = Cue.DeepEnd; deepClock = null; fire('set'); }
    }
    if (relaxT >= 0 && (relaxT += w) > Cue.RelaxEnd) relaxT = -1;
    if (morphT >= 0) { morphT += w; if (morphT >= MORPH_DUR) morphT = -1; }
    turn += dt * ((state.mode === 'sharingan' ? 1.9 : state.mode === 'unrestricted' ? 1.5 : state.eye === 'listening' ? 1.15 : 1) * (state.tier === 'awakened' ? 1.25 : 1) + (deepT >= 0 ? 1.4 : 0) + (morphT >= 0 ? morphDir * 30 * Math.pow(1 - sat(morphT / MORPH_DUR), 3) : 0));
    if (state.eye === 'thinking' || state.deep || state.mode !== 'safe') run += dt * (.35 + .65 * sat((deepT >= 0 ? deepT : 1) / Cue.Peak)) * (state.mode === 'sharingan' ? 1.6 : state.mode === 'unrestricted' ? 1.35 : 1) * (state.tier === 'awakened' ? 1.3 : 1);
    if (state.eye === 'listening' || state.eye === 'speaking') { histT += dt; while (histT > .022) { histT -= .022; histBuf.copyWithin(1, 0, 95); histBuf[0] = level; } }
    else if (level > 0) { level = 0; histBuf.fill(0); }
    return !(X.still && Y.still && R.still && pupil.still && voiceS.still && ign.still && work.still && look.still && lookY.still) || bootT >= 0 || deepT >= 0 || relaxT >= 0 || morphT >= 0 || state.eye !== 'ambient' || state.deep;
  }

  /* ------------------------------------- draw (Oculus.Draw) ------------------------------------- */
  function draw(time) {
    if (!ok) return;
    gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    curTime = time;
    const t = bootT, d = deepT; if (t >= 0 && t < .02) return;
    const boot_ = t >= 0, small = R.v < 40, s = R.v / 100;
    const back = relaxT < 0 ? 0 : 1 - ease(relaxT / Cue.RelaxLock);
    const E = state.eye, safe = state.mode === 'safe', unrestricted = state.mode === 'unrestricted', sharingan = state.mode === 'sharingan';
    const awk = state.tier === 'awakened';
    /* Two forms per mode (state.tier):
         safe · Guard (standard)      -> tomoe unlock, emerald eye, teal cockpit
         safe · Lockdown (awakened)   -> guard brackets double into a closed lock ring, teal hardens to steel
         unrestricted · Kira          -> clean crimson Kira eye, halo + cross-flare, two electron-style orbit rings
         unrestricted · Awakened      -> deeper crimson, halo + cross-flare always lit, four red blades, crimson-hot cockpit
         sharingan · Mangekyō         -> three-blade pinwheel, violet-magenta cockpit
         sharingan · Eternal          -> Madara's Mangekyō (shader uMood.w = 2): three pinwheel arms + three gap bars, violet rim, brighter magenta cockpit
       No Restriction = Death Note "Kira" eye (Light Yagami): clean, fully red iris, no marks,
       crimson halo + red cross-flare, electron-style orbits. Sharingan = Kakashi's Mangekyō: red iris carrying the
       three-blade black pinwheel (drawn in the iris shader via uMood.w), faster turn + slash flares.
       Clicking the core plays a MODE-SPECIFIC unlock animation: Computer Safe keeps the classic
       tomoe wheel + lattice (cages, spin, unlock flash), No Restriction answers with a crimson
       Kira burst (no wheel/tomoe at all), Sharingan awakens the Mangekyō pinwheel with the full
       deep choreography (cages, spin + blade motion-blur, shockwaves, slash flares). */
    const deep = d >= 0;
    const morphing = morphT >= 0, mo = morphing ? sat(morphT / MORPH_DUR) : 1;
    const rise = deep ? sat((d - Cue.Unlock) / .62) : 0;
    const flood = deep ? (safe ? rise : unrestricted ? 1 : Math.min(1, .86 + .14 * rise))
      : (unrestricted ? 1 : sharingan ? (awk ? .93 : .86) : sat(back * 1.6));
    const open = deep ? (safe ? out4((d - Cue.Unlock) / .5) : Math.max(unrestricted ? .20 : .26, out4((d - Cue.Unlock) / .5)))
      : Math.max(back, unrestricted ? (awk ? .16 : .20) : sharingan ? (awk ? .22 : .26) : 0);
    // Shader sentinel: 0 = plain iris, 1 = Kakashi Mangekyō pinwheel, 2 = Madara Mangekyō (Eternal adds gap bars).
    // No Restriction is the plain crimson iris (Kira); the shader pinwheel is Sharingan only.
    mood = [flood, 0, 0, sharingan ? (awk ? 2 : 1) : 0];
    // Only Computer Safe draws the classic tomoe marks + melt wheel during the unlock;
    // No Restriction never draws them, Sharingan replaces them with its pinwheel.
    const mark = (i) => deep ? (safe ? out4((d - Cue.DeepCage[i] - .20) / .30) : 0)
      : ((unrestricted || sharingan) ? 0 : sat(back * 2.2 - i * .25));
    const run_ = sat((d - Cue.Spin) / (Cue.Peak - Cue.Spin));
    const melt_ = deep ? (safe ? ease((d - Cue.Spin - .38) / (Cue.Peak - Cue.Spin - .38)) : 0)
      : ((unrestricted || sharingan) ? 0 : sat(back * 2 - 1));
    const turn_ = d >= 0 ? 7 / 3 * Math.pow(run_, 2.2) : 1 - back;
    const blur = d >= 0 && run_ < 1 ? 7 / 3 * 2.2 * Math.pow(run_, 1.2) / (Cue.Peak - Cue.Spin) * .011 * TAU : 0;
    let fl = 0;
    if (d >= 0) { fl = d >= Cue.Peak ? Math.exp(-(d - Cue.Peak) / .22) : d > Cue.Spin ? .30 * run_ * run_ : 0; for (const k of Cue.DeepCage) if (d > k) fl = Math.max(fl, .28 * Math.exp(-(d - k) / .10)); }
    if (boot_ && t >= Cue.Ignite) fl = Math.max(fl, Math.exp(-(t - Cue.Ignite) / .16));
    if (morphing) fl = Math.max(fl, .85 * Math.pow(1 - mo, 2.4));
    flash = fl;
    let kn = 0;
    if (boot_) { [...Cue.Cage, ...Cue.Gimbal, Cue.Lens].forEach((k, i) => { kn += knock(t, k) * (i % 2 === 0 ? 1 : -1); }); }
    if (d >= 0) { for (const k of [...Cue.DeepCage, Cue.Unlock]) kn += knock(d, k) * .7; kn += knock(d, Cue.Peak) * 1.8; }
    if (relaxT >= 0) kn += knock(relaxT, Cue.RelaxLock);
    if (morphing) kn += Math.sin(mo * Math.PI * 3) * (1 - mo) * 1.1 * morphDir;
    if (state.still) kn = 0;
    const sway = state.still ? 0 : Math.sin(turn * 2.2) * .07 * (state.eye !== 'ambient' || state.deep || state.mode !== 'safe' ? 1 : 0);
    /* Palette per mode/state: Computer Safe idles emerald, listening ice-cyan, thinking amber,
       speaking mint; No Restriction is the crimson Kira / Light Yagami eye; Sharingan is
       Kakashi's Mangekyō (red iris + spinning black pinwheel on a violet-magenta cockpit). Deep (click) still floods red. */
    let baseTone = Tone.Cyan, basePale = Tone.Ink;
    if (E === 'ambient') { baseTone = Tone.Good; basePale = [.82, 1, .95, 1]; }
    else if (E === 'listening') { baseTone = [.30, .86, 1, 1]; basePale = [.92, .99, 1, 1]; }
    else if (E === 'thinking') { baseTone = Tone.Amber; basePale = [1, .95, .82, 1]; }
    else if (E === 'speaking') { baseTone = [.42, 1, .86, 1]; basePale = [.90, 1, .97, 1]; }
    if (unrestricted) {
      baseTone = awk ? [1, .13, .10, 1] : [1, .22, .18, 1];
      basePale = awk ? [1, .58, .50, 1] : [1, .68, .62, 1];
    }
    if (sharingan) {
      baseTone = awk ? [.80, .10, .58, 1] : [.88, .12, .36, 1];
      basePale = awk ? [1, .72, .95, 1] : [1, .72, .84, 1];
    }
    const tone = lerp4(baseTone, Tone.Crimson, flood), pale = lerp4(basePale, [1, .62, .56, 1], flood);
    const gx = look.v * .36 + sway * .5, gy = lookY.v * .30;
    const pop = morphing ? 1 + .12 * Math.sin(mo * Math.PI) : 1;
    const pose = mulAll(scaleM(s * pop, s * pop, 1), rotY(-gx * .85 + kn * .05), rotX(gy * .85 + kn * .035), transM(X.v + kn * 1.2 * s * 2, Y.v, kn * 14 * s));
    const lit = ign.v, presence = boot_ ? sat(t / .35) : 1;
    const I = I4;
    const thin = () => small ? 3.2 : Math.max(1.1, 1.25 / s);

    /* something for light to sit against when the desktop behind is white (clamped to this canvas) */
    const dRad = Math.min(R.v * 2.05, W * .48), gRad = Math.min(R.v * 2.6, W * .5);
    quad('disc', X.v - dRad, Y.v - dRad, dRad * 2, dRad * 2, al(lerp4([.006, .070, .190, 1], [.22, .008, .020, 1], flood), (small ? .85 : .96) * presence * (1 - .45 * flood)), [dRad, 1, 0, 0], [dRad * 2, 0, 0, 0]);
    quad('glow', X.v - gRad, Y.v - gRad, gRad * 2, gRad * 2, al(tone, .16 * lit * presence + .22 * flood), [1, 0, 0, 0]);
    if (flash > .004) quad('glow', X.v - gRad, Y.v - gRad, gRad * 2, gRad * 2, al(tone, Math.min(1, flash * 1.0)), [1, 0, 0, 0]);

    const Ring = (rad, w, start, sweepT, c, glow, z, m, tail = 0, ticks = 0) => {
      if (c[3] < .003) return;
      const q = (rad + w + 12) * 2;
      const M = mulAll(scaleM(q, q, 1), transM(0, 0, z), m || I, pose);
      quadM('arc', M, 1, 1, c, [rad, w, start, sweepT], [q, glow, tail, 0], [ticks, 0, 0, 0]);
    };
    /* solids: Forge.Arc(inner, outer, z0, z1, a0, a1, bevel) stand in as a thick luminous arc band at the mesh's mean radius */
    const Solid = (r0, r1, a0deg, a1deg, z, m, c, glow, rmul = 1) => {
      if (c[3] < .003) return;
      const rad = (r0 + r1) / 2 * rmul, w = (r1 - r0) * rmul + 1.2, st = a0deg / 360, sw = (a1deg - a0deg) / 360;
      const q = (rad + w + 12) * 2;
      const M = mulAll(scaleM(q, q, 1), transM(0, 0, z), m || I, pose);
      quadM('arc', M, 1, 1, c, [rad, w, st, sw], [q, glow, .20, 0], [0, 0, 0, 0]);
    };

    /* two tilted orbits: the far half is drawn now, the near half after the ball */
    const swing = d >= 0 ? ease((d - .3) / 1.2) : Math.max(back, (unrestricted ? .85 : sharingan ? .95 : 0) * (morphing ? ease(mo) : 1));
    const Orbits = (near) => {
      // Sharingan and No Restriction (Kira / Awakened Kira) draw the two tilted electron-style orbits.
      if (swing < .01 || small) return;
      for (let i = 0; i < 2; i++) {
        const sg = i === 0 ? 1 : -1;
        const m = mul(rotX(.98 * swing + sway), rotZ(sg * (.60 + turn * .30) + turn_ * 1.4 * sg));
        const o = near ? .25 : -.25;
        Ring(118, thin() * 1.4, o, .5, al(tone, (near ? .85 : .30) * swing), near ? .25 : 0, 0, m);
        const at = fract(turn * .35 + run * 2.5 + i * .4);
        if ((at > .25 && at < .75) === near) {
          const v = xf(mul(m, pose), Math.sin(at * TAU) * 118, -Math.cos(at * TAU) * 118, 0);
          const q = s * (near ? 7 : 4);
          quad('disc', v[0] - q, v[1] - q, q * 2, q * 2, al(pale, swing), [q * .8, .6, 0, 0], [q * 2, 0, 0, 0], [], v[2]);
          quad('glow', v[0] - q * 5, v[1] - q * 5, q * 10, q * 10, al(tone, .7 * swing), [1, 0, 0, 0], [], [], v[2]);
        }
      }
    };
    Orbits(false);

    /* the fine dial, then the broad band in three unequal pieces; each piece arrives from its own depth */
    const ga = boot_ ? seat(t, Cue.Gimbal[0], .36) : 1, gb = boot_ ? seat(t, Cue.Gimbal[1], .36) : 1;
    if (!small && ga > 0) {
      const m = mul(rotZ((1 - ga) * 2), transM(0, 0, (1 - ga) * 500 - 6 * ga));
      Solid(68, 76, -9, -9 + 360 * .999, 0, m, al(lerp4([.030, .066, .120, 1], [.100, .018, .026, 1], flood), ga), .10 + .55 * flash);
      Ring(72, 3.4, 0, 1, al(pale, .75 * ga), 0, -9.6, m, 0, 72);
      Ring(68.4, thin(), 0, 1, al(pale, .9 * ga), .30 + .35 * flash, -8, m);
    }
    const Parts = [[-20, 88], [100, 172], [184, 328]], DeepTurn = [38, -318, 41];
    for (let i = 0; i < 3; i++) {
      const [a0, a1] = Parts[i]; const q = boot_ ? seat(t, Cue.Cage[i], .40) : 1; if (q <= 0) continue;
      const away = 1 - q, st = (a0 + 5) / 360, sw = (a1 - a0 - 10) / 360;
      let hot = boot_ && t > Cue.Cage[i] ? Math.exp(-(t - Cue.Cage[i]) / .16) : 0; if (d > Cue.DeepCage[i]) hot = Math.max(hot, Math.exp(-(d - Cue.DeepCage[i]) / .16));
      const m = mulAll(rotY(away * (i % 2 === 0 ? 1.9 : -1.9)), transM(0, 0, away * (i === 1 ? 900 : -760)), rotZ((open * DeepTurn[i] + away * 60) * Math.PI / 180 + turn * .10 * TAU * (i === 1 ? -1 : 1) * .5));
      const rad = 86 + open * (3 + i * 3);
      const zz = 4.4 + i * 8 + open * (i - 1) * 16;
      Solid(81, 94, a0 + 5, a1 - 5, 10 + i * 8 + open * (i - 1) * 16, m, al(lerp4([.030, .066, .120, 1], [.100, .018, .026, 1], flood), q), .25 * hot, rad / 86);
      Ring(rad + 2, 3.4, st + .012, sw - .024, al(tone, q * (.85 + .15 * hot)), .45 + .9 * hot, zz, m);
      Ring(rad - 4, thin(), st + .012, sw - .024, al(pale, q * .7), 0, zz, m);
    }

    /* the ball itself faces you; only what is inside it turns */
    const lens = boot_ ? seat(t, Cue.Lens, .34) : 1;
    if (lens > 0) {
      const pupilV = pupil.v + level * .05 * voiceS.v - (d >= 0 ? .10 * ease(d / .5) : 0);
      const er = R.v * .70 * (1 + (1 - lens) * 2.2);
      quad('iris', X.v - er + kn * 1.6 * s, Y.v - er, er * 2, er * 2,
        [fract((turn_ * TAU + turn * .8) / TAU) * TAU + (sharingan ? turn * .24 : 0), gx, gy, lens],
        [lit, pupilV, flood, level * voiceS.v],
        [turn, flash, lens, blur],
        [mark(0), mark(1), mark(2), melt_]);
    }
    if (small) { if (work.v > .01) Ring(86, 6, fract(run), -.2, al(Tone.Ice, work.v), .9, -4, I, 1); return; }

    /* outside: one full hairline, a scale on part of it, two lights that travel only while something is happening */
    if (gb > 0) {
      const m = mul(rotX((1 - gb) * 2), transM(0, 0, (1 - gb) * 500)); const o = open * 12, drift = turn * .10;
      Ring(101 + o, thin() * .8, 0, 1, al(tone, .50 * gb), 0, 2, m);
      Ring(105.5 + o, 4.5, .06 + drift, .30, al(pale, .65 * gb), 0, 2, m, 0, 120);
      Ring(105.5 + o, 3, .62 + drift, .045, al(pale, .95 * gb), .35, 2, m);
      Ring(105.5 + o, 3, .68 + drift, .015, al(pale, .95 * gb), .35, 2, m);
      if (safe) {
        // Computer Safe · Guard: two steady lock brackets that breathe slowly around the aperture.
        // Awakened (Lockdown): the brackets double into a closed lock ring with two extra clamps.
        const lock = state.still ? .7 : .55 + .25 * Math.sin(turn * 1.6);
        const bA = awk ? .10 + turn * .04 : .10 + turn * .04, bB = awk ? .60 - turn * .04 : .60 - turn * .04;
        Ring(112 + o, thin() * 2.2, bA, awk ? .30 : .16, al(tone, (awk ? .85 : .6) * gb * lock), .35, 3, m);
        Ring(112 + o, thin() * 2.2, bB, awk ? .30 : .16, al(tone, (awk ? .85 : .6) * gb * lock), .35, 3, m);
        if (awk) {
          Ring(112 + o, thin() * 1.6, .25 + turn * .04, .10, al(pale, .7 * gb), .30, 3, m);
          Ring(112 + o, thin() * 1.6, .75 - turn * .04, .10, al(pale, .7 * gb), .30, 3, m);
          Ring(117 + o, thin() * 1.2, 0, 1, al(tone, .42 * gb * lock), .25, 3, m);
        }
      } else if (sharingan) {
        // Sharingan / Kakashi Mangekyō: three hooked outer blades spinning with the pinwheel
        // (whirling faster during the deep click animation), a violet halo ring that flares
        // with the deep flash, and a thin broken outer ring.
        // Eternal form: four blades, a counter-rotating inner set, a violet outer rim and a
        // second halo ring.
        const bs = turn * .22 + run_ * .95, bhot = 1 + flash * 1.2;
        const nb = awk ? 4 : 3;
        for (let k = 0; k < nb; k++) {
          Ring(112 + o, awk ? 3.0 : 3.2, fract(bs + k / nb), awk ? .17 : .20, al(tone, Math.min(1, (awk ? .92 : .82) * gb * bhot)), .60 + flash * .8, 3, m, 1);
          Ring(112 + o, 1.6, fract(bs + k / nb + .24), .05, al(pale, Math.min(1, .70 * gb * bhot)), .30 + flash * .6, 3, m);
          if (awk) Ring(108 + o, 2.2, fract(-bs * 1.15 + k / nb + .5), .15, al([.86, .38, 1, 1], Math.min(1, .80 * gb * bhot)), .55 + flash * .6, 3, m, 1);
        }
        const gp = state.still ? .8 : .62 + .38 * Math.pow(.5 + .5 * Math.sin(turn * 2.8), 2);
        Ring(98 + o, awk ? 4.4 : 3.8, 0, 1, al(tone, Math.min(1, (awk ? .72 : .55) * gb * gp + flash * .5)), .80 + flash * .6, 3, m);
        if (awk) Ring(94 + o, 2.2, fract(turn * .12), .42, al([1, .56, .92, 1], .75 * gb), .70, 3, m);
        Ring(104 + o, thin() * 1.2, fract(-turn * .18 - run_ * .5), .34, al(pale, .55 * gb), .30, 3, m);
        if (awk) Ring(117 + o, thin() * 1.8, 0, 1, al([.86, .38, 1, 1], .70 * gb), .60, 3, m);
      } else {
        // No Restriction / Kira eye: a tight crimson halo that pulses like a heartbeat,
        // plus two counter-rotating red blades outside the scale (spinning faster on a deep click).
        // Eternal form: halo and a second thin ring stay lit, four red blades instead of two.
        const pulse = awk ? (state.still ? 1 : .86 + .14 * Math.pow(.5 + .5 * Math.sin(turn * 3.4), 2.2))
          : (state.still ? .8 : .62 + .38 * Math.pow(.5 + .5 * Math.sin(turn * 3.4), 2.2));
        Ring(99 + o, awk ? 5.0 : 4.2, 0, 1, al(tone, Math.min(1, (awk ? .85 : .60) * gb * pulse + flash * .45)), .85 + flash * .5, 3, m);
        if (awk) Ring(95 + o, 2.2, 0, 1, al([1, .42, .32, 1], .70 * gb), .70, 3, m);
        const nb = awk ? 4 : 2, ba = -turn * .34 - run_ * .85;
        for (let k = 0; k < nb; k++) {
          Ring(112 + o, awk ? 2.4 : 2.6, fract(ba + k / nb), awk ? .17 : .22, al(tone, (k % 2 ? .55 : .80) * gb), .60 + flash * .5, 3, m, 1);
        }
        if (awk) Ring(117 + o, thin() * 1.8, 0, 1, al([1, .30, .26, 1], .62 * gb), .55, 3, m);
      }
    }
    if (work.v > .01) {
      Ring(101 + open * 12, 2.6, fract(run), -.24, al(pale, work.v), .9, -7, I, 1);
      Ring(101 + open * 12, 2.6, fract(run + .5), -.14, al(pale, work.v * .8), .9, -7, I, 1);
    }
    if (d > Cue.Peak && d < Cue.Peak + .7 && !state.still) { const u = (d - Cue.Peak) / .7; Ring(112 + 130 * out4(u), 3 * (1 - u) + .6, 0, 1, al(tone, (1 - u) * (1 - u)), .5, -10, I); }
    /* mode-specific unlock shockwaves (click the core): No Restriction = crimson Kira bursts,
       Sharingan = violet Mangekyō rings at unlock, each cage lock and the peak. */
    if (!state.still && d >= 0 && !safe) {
      if (sharingan) {
        const marks_ = [Cue.Unlock, ...Cue.DeepCage, Cue.Peak];
        for (let k = 0; k < marks_.length; k++) {
          const age = d - marks_[k]; if (age < 0 || age > .85) continue;
          const u = age / .85, last = k === marks_.length - 1;
          Ring(104 + (last ? 180 : 130) * out4(u), (last ? 5 : 3.4) * (1 - u) + .6, 0, 1, al([.84, .34, 1, 1], (1 - u) * (1 - u) * (last ? 1 : .8)), last ? .9 : .55, -11, I);
          if (age > .12) { const u2 = (age - .12) / .73; Ring(98 + (last ? 150 : 105) * out4(u2), 2 * (1 - u2) + .5, 0, 1, al([1, .42, .72, 1], (1 - u2) * (1 - u2) * .7), .5, -11, I); }
        }
      } else {
        const marks_ = [Cue.Unlock, Cue.Peak];
        for (const t0 of marks_) {
          const age = d - t0; if (age < 0 || age > .8) continue;
          const u = age / .8;
          Ring(100 + 140 * out4(u), 5 * (1 - u) + .7, 0, 1, al(Tone.Crimson, (1 - u) * (1 - u) * .9), .85, -11, I);
        }
      }
    }
    /* mode / form switch transition: shockwave pair in the new eye's colour, plus a counter-
       rotating rim glint swept in the switch direction. */
    if (morphing && !state.still) {
      const u = mo, fade = (1 - u) * (1 - u);
      Ring(102 + 150 * out4(u), 4.4 * (1 - u) + .7, 0, 1, al(tone, fade * .95), .80, -11, I);
      Ring(102 + 205 * out4(u), 2.4 * (1 - u) + .5, 0, 1, al(pale, fade * .60), .50, -11, I);
      if (awk) Ring(102 + 250 * out4(u), 2.0 * (1 - u) + .4, 0, 1, al([.86, .38, 1, 1], fade * .55), .45, -11, I);
      Ring(112, 2.6, fract(-morphDir * mo * 1.4), .22, al(tone, fade * .85), .70, 3, I, 1);
    }
    /* light leaves the eye in a streak when a mark lands and when the wheel locks */
    if (flood > .2 && d >= 0) { const stv = Math.max(flash, .13 * flood); quad('flare', X.v - R.v * 3.6, Y.v - R.v * .62, R.v * 7.2, R.v * .9, al(Tone.Crimson, sat(stv * 1.1)), [.16 + .22 * flash, -.9, 0, 0], [], [], -30 * s); }
    if (unrestricted) {
      // Kira cross-flare: a thin red horizontal + vertical gleam with a slow breathing pulse;
      // on a deep click the pulse swells into a hard crimson burst at the peak.
      const mp = state.still ? .7 : (awk ? .86 + .14 * Math.pow(.5 + .5 * Math.sin(turn * 3.4), 2.2) : .62 + .38 * Math.pow(.5 + .5 * Math.sin(turn * 3.4), 2.2));
      const burst = deep ? (d >= Cue.Peak ? Math.exp(-(d - Cue.Peak) / .45) : run_ * run_) : 0;
      const mq = mp + burst * .9;
      quad('flare', X.v - R.v * (4.4 + burst * 1.6), Y.v - R.v * (.34 + burst * .16), R.v * (8.8 + burst * 3.2), R.v * (.68 + burst * .32), al(Tone.Crimson, Math.min(1, .72 * mq)), [.14 + .10 * mp, -.9, 0, 0], [], [], -30 * s);
      quad('flare', X.v - R.v * (.22 + burst * .08), Y.v - R.v * 3.4, R.v * (.44 + burst * .16), R.v * 6.8, al([1, .42, .36, 1], Math.min(1, .38 * mq)), [.55, 1, 0, 0], [], [], -24 * s);
    }
    if (sharingan) {
      // Sharingan slash-flare: two thin diagonal crimson gleams that counter-sweep like spinning blades.
      // During the deep click animation they brighten with the spin and burst at the peak lock.
      const sp = state.still ? .7 : (awk ? .72 + .28 * Math.pow(.5 + .5 * Math.sin(turn * 5.2), 2) : .55 + .45 * Math.pow(.5 + .5 * Math.sin(turn * 5.2), 2));
      const burst = deep ? (d >= Cue.Peak ? Math.exp(-(d - Cue.Peak) / .5) : run_ * run_) : 0;
      const sq = sp * (1 + burst * 1.4);
      quad('flare', X.v - R.v * 4.0, Y.v - R.v * .24, R.v * 8.0, R.v * .48, al(Tone.Crimson, Math.min(1, .62 * sq)), [.12 + .10 * sp, -.9, 0, 0], [], [], -38 * s);
      quad('flare', X.v - R.v * 3.2, Y.v - R.v * .18, R.v * 6.4, R.v * .36, al([1, .38, .52, 1], Math.min(1, .42 * sq)), [.12 + .10 * sp, -.9, 0, 0], [], [], 34 * s);
      if (burst > .02) {
        // peak lock: a broad violet-white diagonal slash + thin crossing slash
        quad('flare', X.v - R.v * 5.0, Y.v - R.v * .20, R.v * 10.0, R.v * .40, al([.92, .50, 1, 1], Math.min(1, .85 * burst)), [.10 + .14 * burst, -.9, 0, 0], [], [], -34 * s);
        quad('flare', X.v - R.v * 4.2, Y.v - R.v * .14, R.v * 8.4, R.v * .28, al([1, .70, .84, 1], Math.min(1, .6 * burst)), [.10 + .12 * burst, -.9, 0, 0], [], [], 40 * s);
      }
    }
    Orbits(true);
    if (voiceS.v > .01) { const sz = R.v * 4.4; hist = histBuf; quad('voice', X.v - sz / 2, Y.v - sz / 2, sz, sz, Tone.Ice, [R.v * (1.15 + open * .14), R.v * .62, mine ? 0 : 1, voiceS.v], [sz, 0, 0, 0]); hist = new Float32Array(96); }
  }

  /* ------------------------------------- loop ------------------------------------- */
  function frame(ts) {
    curRaf = 0;
    const wall = Math.min(.25, lastTs ? (ts - lastTs) / 1000 : .016), dt = Math.min(.05, wall); lastTs = ts;
    step(dt, wall);
    draw(ts / 1000);
    if (!state.visible) return;
    curRaf = requestAnimationFrame(frame);
  }
  function ensureLoop() {
    if (!ok || !state.visible) return;
    if (!curRaf && started) { lastTs = 0; curRaf = requestAnimationFrame(frame); }
  }
  function renderOnce() { if (ok && state.visible) draw(performance.now() / 1000); }

  function resize() {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect(); dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(120, Math.round((rect.width || 380) * dpr)), ch = Math.max(120, Math.round((rect.height || rect.width || 380) * dpr));
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    /* 0.34 (not 0.39): the canvas carries 15% extra CSS height so the outer ring, shockwaves,
       glows and slash flares have room inside the canvas and are never clipped by its square. */
    W = cw; H = ch; rHud = Math.min(W, H) * .34; bootR = rHud * 168 / 205;
    if ((!started && !state.ready) || bootT < 0) { if (!state.still && bootT < 0) { X.jump(W / 2); Y.jump(H * .5); R.jump(rHud); } }
  }
  /* After the window changes size (minimize/restore) the graph is put straight at the new home. */
  function layout() {
    if (!ok) return;
    resize();
    if (bootT < 0) {
      X.jump(W / 2); Y.jump(H * .5); R.jump(rHud);
      home();
      if (state.still) renderOnce();
    }
    ensureLoop();
  }

  /* ------------------------------------- audio ------------------------------------- */
  let actx = null; const bufs = new Map(); const PRELOAD = ['startup', 'activate', 'panel', 'advanced', 'relax', 'done', 'task', 'tick', 'warning', 'listen', 'dismiss', 'shift', 'wake'];
  function audio() {
    if (state.muted) return null;
    if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; } }
    return actx;
  }
  async function load(name) {
    const ctx = audio(); if (!ctx || bufs.has(name)) return;
    try { const r = await fetch('/sounds/' + name + '.wav'); if (!r.ok) return; const ab = await r.arrayBuffer(); const b = await ctx.decodeAudioData(ab); bufs.set(name, b); } catch { }
  }
  function preload() { const ctx = audio(); if (!ctx) return Promise.resolve(); return Promise.all(PRELOAD.map(load)).catch(() => { }); }
  function playBuf(ctx, name, vol) {
    const buf = bufs.get(name); if (!buf) return null;
    try {
      const src = ctx.createBufferSource(); src.buffer = buf; const g = ctx.createGain(); g.gain.value = vol; src.connect(g); g.connect(ctx.destination);
      const when = ctx.currentTime + .015; src.start(when);
      return () => clamp(ctx.currentTime - when, 0, buf.duration);
    } catch { return null; }
  }
  /* plays a cue; returns a clock (seconds of that sound actually heard) for motion to follow, or null without audio.
     If the AudioContext is still suspended (before the first user gesture) the cue is queued and played on resume. */
  function sfx(name, vol = .8) {
    const ctx = audio(); if (!ctx) return null;
    if (!bufs.has(name)) {
      const go = () => load(name).then(() => { if (ctx.state === 'running') playBuf(ctx, name, vol); });
      if (ctx.state !== 'running') ctx.resume().then(go).catch(() => { }); else go();
      return null;
    }
    if (ctx.state !== 'running') { ctx.resume().then(() => playBuf(ctx, name, vol)).catch(() => { }); return null; }
    return playBuf(ctx, name, vol);
  }
  /* catch the first click / key so audio is unlocked before the first mode switch cue arrives */
  const wakeAudio = () => {
    const ctx = audio(); if (!ctx) return;
    if (ctx.state !== 'running') ctx.resume().catch(() => { });
    for (const n of PRELOAD) if (!bufs.has(n)) load(n);
  };
  window.addEventListener('pointerdown', wakeAudio, { capture: true, passive: true });
  window.addEventListener('keydown', wakeAudio, { capture: true, passive: true });

  /* ------------------------------------- public API ------------------------------------- */
  function startWhenVisible() {
    if (!ok || started || !state.visible || !inited) return;
    started = true;
    (preloaded || Promise.resolve()).then(() => {
      if (!state.visible) { started = false; return; }
      if (state.still) { if (!state.ready) skipBoot(); if (!state.ready && !state.hud) revealHud(true); }
      else if (!state.ready) boot();
      resize(); home(); ensureLoop();
    });
  }
  window.ItachiEye = {
    sfx, setDeep, deepen, relax, setState, setMode, setTier,
    get state() { return state.eye; },
    get mode() { return state.mode; },
    get tier() { return state.tier; },
    get deep() { return state.deep; },
    get morphing() { return morphT >= 0; },
    get booting() { return bootT >= 0; },
    setVisible(on) {
      state.visible = !!on;
      if (on) { startWhenVisible(); layout(); }
      else if (curRaf) { cancelAnimationFrame(curRaf); curRaf = 0; }
    },
    layout,
    skip() { skipBoot(); },
    reveal() { if (!state.hud) revealHud(true); else document.body.classList.add('hud-ready'); },
    setMuted(m) { state.muted = !!m; },
    // Loudness 0..1 while listening or speaking; drives the waveform inside the pupil.
    setLevel(v) { const n = Math.max(0, Math.min(1, Number(v) || 0)); if (Math.abs(n - level) < .002) return; level = n; if (state.still) renderOnce(); else ensureLoop(); },
  };

  function hit(e) {
    if (state.still || !state.visible || !ok) return;
    const r = canvas.getBoundingClientRect(); if (!r.width) return;
    const k = (rHud / dpr) * 5.08 || 500;
    setLook((e.clientX - r.left - r.width / 2) / k, (e.clientY - r.top - r.height / 2) / k);
  }
  window.addEventListener('mousemove', hit, { passive: true });
  if (canvas) { canvas.style.cursor = 'pointer'; canvas.addEventListener('click', () => { if (!state.visible) return; if (state.deep) relax(); else deepen(); }); }
  window.addEventListener('resize', () => { if (ok) { resize(); if (state.still) renderOnce(); } });

  function init() {
    if (inited) return; inited = true;
    state.still = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    initGL(); if (!ok) return;
    resize();
    document.body.classList.remove('hud-ready');
    preloaded = Promise.race([preload(), new Promise(r => setTimeout(r, 900))]);
    startWhenVisible();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
