// Simulation results for the charts (openEMS-style: S11, Zin, Smith, far-field cuts, 3D pattern).
// Wire antennas: MoM (mom.ts). Patch: cavity + two-slot model. Collinear: array factor. No DOM.
import type { AntennaDef, Design, Params } from "./types";
import { buildMesh, gainFn, solve } from "./mom";
import { patchDesign } from "./antennas/patch";
import { airRaw, airSetup, airZ } from "./antennas/airpatch";
import { axialRatio, cpResponse, cpScan, cpSetup } from "./antennas/cppatch";
import { arBoresight, arrayMetrics, arrayScan, netSolve } from "./antennas/arraymodel";
import { arrayLayout } from "./antennas/arraylayout";
import { pcoMetrics, pcoSetup } from "./antennas/pcbcollinear";
import { loopModel, loopTraceW, loopZin } from "./antennas/pcbloop";
import { SKYCONE_TABLES, baseWire, skyconeGain, skyconeRange, skyconeZ, tableAt } from "./antennas/skycone";
import { num } from "./types";
import { C0, wavelength } from "./rf";
import { centre, parseBands } from "./bands";

export interface ZPoint { f: number; r: number; x: number }
export interface Cut { id: "xy" | "xz" | "yz"; label: string; /** angle (deg) of each sample, 0..360 */ deg: number[]; dbi: number[] }
export interface Pattern {
  f: number;
  cuts: Cut[];
  /** Gain grid for the 3D view: theta 0..180 step dTheta (rows), phi 0..360 step dPhi (cols), dBi. */
  grid: { dTheta: number; dPhi: number; dbi: number[][] };
  max: { dbi: number; theta: number; phi: number };
  /** Gain toward the opposite direction of the maximum. */
  back: number;
  /** Narrowest −3 dB beamwidth among the great-circle cuts through the maximum (deg), NaN if no cut falls 3 dB on both sides. */
  hpbw: number;
}
export interface SimResult {
  method: "mom" | "analytic" | "pattern-only" | "openems" | "none";
  z: ZPoint[];
  pattern: Pattern | null;
  /** Mesh size of the pattern solve (MoM). */
  unknowns?: number;
  /** Circularly polarised designs: boresight axial ratio (dB) per frequency, the hand, the value at the design frequency and the
   *  width (Hz) of the AR < 3 dB range round it. The pattern is then the co-polar circular gain (dBic). */
  ar?: { f: number; dB: number }[];
  sense?: "rhcp" | "lhcp";
  arF0?: number;
  arBw?: number;
  notes: string[];
}

const DEG = Math.PI / 180;

/** Sweep frequencies (merged over the design's sweeps), capped for speed. */
export function sweepFreqs(d: Design, perBand = 21, exact = false): number[] {
  const out: number[] = [];
  for (const s of d.sweeps) {
    const n = Math.max(2, exact ? perBand : Math.min(perBand, s.steps));
    for (let i = 0; i < n; i++) out.push(s.start + ((s.stop - s.start) * i) / (n - 1));
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/** Longest extension of the sweep above the bands, as a multiple of the highest sweep stop. */
export const SIM_TOP_MAX_RATIO = 10;

/**
 * "Simulate up to": the effective top frequency (Hz) of the extension, or 0 when off / not above the sweeps / unusable.
 * Clamped to SIM_TOP_MAX_RATIO times the highest sweep stop.
 */
export function simTopOf(d: Design, fTop: number | undefined): { top: number; clamped: boolean } {
  const hi = Math.max(0, ...d.sweeps.map((s) => s.stop));
  if (!(fTop != null && Number.isFinite(fTop) && hi > 0 && fTop > hi * 1.001)) return { top: 0, clamped: false };
  const cap = hi * SIM_TOP_MAX_RATIO;
  return { top: Math.min(fTop, cap), clamped: fTop > cap };
}

/** Extension points above `from` up to `top` (included): log spaced, about 20 per octave, 2…60 points. */
export function extensionFreqs(from: number, top: number): number[] {
  if (!(top > from * 1.001)) return [];
  const n = Math.min(60, Math.max(2, Math.ceil(Math.log2(top / from) * 20)));
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? top : from * (top / from) ** ((i + 1) / n)));
}

/** `freqs` plus the extension up to `top` (0 = none). */
function withExtension(freqs: number[], d: Design, top: number): number[] {
  if (!top) return freqs;
  const hi = Math.max(...d.sweeps.map((s) => s.stop));
  return [...freqs, ...extensionFreqs(hi, top)];
}

/**
 * Indices i where frequency fs[i] starts a new piece of line: fs[i − 1] and fs[i] both lie in sweeps but in no
 * common one (separate bands with nothing computed between them). Points outside every sweep never break.
 */
export function sweepBreaks(fs: number[], sweeps: { start: number; stop: number }[]): number[] {
  const tol = (f: number) => f * 1e-9;
  const inS = (f: number) => sweeps.filter((s) => f >= s.start - tol(f) && f <= s.stop + tol(f));
  const out: number[] = [];
  for (let i = 1; i < fs.length; i++) {
    const a = inS(fs[i - 1]), b = inS(fs[i]);
    if (a.length && b.length && !a.some((s) => b.includes(s))) out.push(i);
  }
  return out;
}

/** Sample a gain function into cuts, a 3D grid and summary numbers. θ from +z, φ from +x. */
export function samplePattern(f: number, g: (th: number, ph: number) => number): Pattern {
  const step = 2;
  const ang = Array.from({ length: 360 / step + 1 }, (_, i) => i * step);
  // xy: θ = 90°, φ = a.  xz: φ = 0 for a ≤ 180 measured from +z… expressed as elevation around the y axis.
  const xz = (a: number) => { const t = a * DEG; return g(Math.acos(Math.cos(t)), Math.sin(t) >= 0 ? 0 : Math.PI); };
  const yz = (a: number) => { const t = a * DEG; return g(Math.acos(Math.cos(t)), Math.sin(t) >= 0 ? Math.PI / 2 : -Math.PI / 2); };
  const cuts: Cut[] = [
    { id: "xy", label: "Horizontal plane XY (θ = 90°)", deg: ang, dbi: ang.map((a) => g(Math.PI / 2, a * DEG)) },
    { id: "xz", label: "Vertical plane XZ (φ = 0°)", deg: ang, dbi: ang.map(xz) },
    { id: "yz", label: "Vertical plane YZ (φ = 90°)", deg: ang, dbi: ang.map(yz) },
  ];
  const dT = 5, dP = 5;
  const grid: number[][] = [];
  let max = { dbi: -Infinity, theta: 0, phi: 0 };
  for (let t = 0; t <= 180; t += dT) {
    const row: number[] = [];
    for (let p = 0; p <= 360; p += dP) {
      const v = g(t * DEG, p * DEG);
      row.push(v);
      if (v > max.dbi) max = { dbi: v, theta: t, phi: p % 360 };
    }
    grid.push(row);
  }
  const back = g((180 - max.theta) * DEG, (max.phi + 180) * DEG);
  // Beamwidth: the narrowest −3 dB width among the great-circle cuts through the maximum direction (cut orientation in
  // 15° steps, so the E-plane of a dipole is found wherever the maximum lands on its ridge). A cut that never falls 3 dB
  // on both sides (an H-plane of a dipole, an omni ring) has no width and is skipped.
  const mt = max.theta * DEG, mp = max.phi * DEG;
  const m3: [number, number, number] = [Math.sin(mt) * Math.cos(mp), Math.sin(mt) * Math.sin(mp), Math.cos(mt)];
  const eT: [number, number, number] = [Math.cos(mt) * Math.cos(mp), Math.cos(mt) * Math.sin(mp), -Math.sin(mt)];
  const eP: [number, number, number] = [-Math.sin(mp), Math.cos(mp), 0];
  const gAt = (psi: number, s: number) => {
    const c = Math.cos(psi), sn = Math.sin(psi), cs = Math.cos(s), ss = Math.sin(s);
    const x = cs * m3[0] + ss * (c * eT[0] + sn * eP[0]), y = cs * m3[1] + ss * (c * eT[1] + sn * eP[1]), z = cs * m3[2] + ss * (c * eT[2] + sn * eP[2]);
    return g(Math.acos(Math.max(-1, Math.min(1, z))), Math.atan2(y, x));
  };
  const half = (psi: number): number => {
    let prev = max.dbi;
    for (let a = 1; a <= 180; a++) {
      const val = gAt(psi, a * DEG);
      if (val < max.dbi - 3) return a - 1 + (prev - (max.dbi - 3)) / (prev - val);
      prev = val;
    }
    return NaN;
  };
  let hpbw = Infinity;
  for (let k = 0; k < 12; k++) {
    const psi = (k * 15 * DEG);
    const w = half(psi) + half(psi + Math.PI);
    if (Number.isFinite(w) && w < hpbw) hpbw = w;
  }
  return { f, cuts, grid: { dTheta: dT, dPhi: dP, dbi: grid }, max, back, hpbw: Number.isFinite(hpbw) ? hpbw : NaN };
}

/** Rectangular patch: cavity RLC input impedance + two-slot far field over an infinite ground plane (Balanis ch. 14). */
function patchSim(params: Params, d: Design, freqs: number[], fPat: number): SimResult {
  const er = num(params, "er", 4.4), h = num(params, "h", 1.6e-3), z0 = num(params, "z0", 50);
  const q = patchDesign(d.f, er, h, z0, undefined, num(params, "tanD", 0.02));
  const R0 = q.Rin * Math.cos((Math.PI * q.y0) / q.L) ** 2;
  const Q = 1 / (Math.SQRT2 * q.bw);
  const z = freqs.map((f) => {
    const u = Q * (f / d.f - d.f / f);
    const den = 1 + u * u;
    return { f, r: R0 / den, x: (-R0 * u) / den };
  });
  const k0 = (2 * Math.PI * fPat) / C0, Le = q.L + 2 * q.dL, W = q.W;
  // Two slots at x = ±Le/2, magnetic current along y; upper hemisphere only.
  const raw = (th: number, ph: number) => {
    if (th > Math.PI / 2) return 0;
    const st = Math.sin(th), ct = Math.cos(th), sp = Math.sin(ph), cp = Math.cos(ph);
    const af = Math.cos((k0 * Le * st * cp) / 2);
    const xw = (k0 * W * st * sp) / 2;
    const sinc = Math.abs(xw) < 1e-9 ? 1 : Math.sin(xw) / xw;
    const lth = cp, lph = -ct * sp; // |ŷ·φ̂|, |ŷ·θ̂| components of the slot current
    return (af * sinc) ** 2 * (lth * lth + lph * lph);
  };
  // Normalise to directivity by integrating over the sphere, then take off the dielectric loss.
  let P = 0;
  for (let t = 0.5; t < 90; t += 1) for (let p = 0.5; p < 360; p += 1) P += raw(t * DEG, p * DEG) * Math.sin(t * DEG) * DEG * DEG;
  const g = (th: number, ph: number) => 10 * Math.log10(Math.max((4 * Math.PI * q.eff * raw(th, ph)) / P, 1e-6));
  return {
    method: "analytic", z, pattern: samplePattern(fPat, g),
    notes: ["Patch: cavity-model impedance and two-slot pattern over an infinite ground plane (no back radiation). Use openEMS or another full-wave tool for final numbers."],
  };
}

/** Air patch (airpatch.ts): cavity impedance with the probe inductance in series, and the two-slot pattern over an infinite ground (slot height included), upper hemisphere. */
function airPatchSim(params: Params, d: Design, freqs: number[], fPat: number): SimResult {
  const { q } = airSetup(params, d.f);
  const z = freqs.map((f) => { const [r, x] = airZ(q.model, f); return { f, r, x }; });
  const raw = airRaw(q, fPat);
  let P = 0;
  for (let t = 0.5; t < 90; t += 1) for (let p = 0.5; p < 360; p += 1) P += raw(t * DEG, p * DEG) * Math.sin(t * DEG) * DEG * DEG;
  const g = (th: number, ph: number) => 10 * Math.log10(Math.max((4 * Math.PI * raw(th, ph)) / P, 1e-6));
  return {
    method: "analytic", z, pattern: samplePattern(fPat, g),
    notes: ["Air patch: cavity impedance with the probe inductance, two-slot pattern over an infinite ground plane (no back radiation); a director is not modelled. Use the FDTD for final numbers."],
  };
}

/**
 * Patch array (patcharray.ts, arraymodel.ts): the corporate-feed network solved as a lossy-line circuit (Zin at the port, amplitude and phase at
 * every element), element field × array factor over an infinite ground plane, normalised to directivity; the gain pattern includes the feed
 * line loss, the patches' dielectric loss and the mismatch. CP: co-polar circular gain and the boresight axial ratio of the sequentially rotated sum.
 */
function patchArraySim(params: Params, d: Design, freqs: number[], fPat: number): SimResult {
  const L = arrayLayout(params, d.f);
  const z = freqs.map((f) => { const n = netSolve(L, f); return { f, r: n.z[0], x: n.z[1] }; });
  const m = arrayMetrics(L, fPat, 1), off = m.gain - m.d0, g = (th: number, ph: number) => m.dir(th, ph) + off;
  const scan = arrayScan(L);
  return {
    method: "analytic", z, pattern: samplePattern(fPat, g),
    ...(L.cp ? { ar: freqs.map((f) => ({ f, dB: arBoresight(L, f) })), sense: L.lhcp ? "lhcp" as const : "rhcp" as const, arF0: arBoresight(L, d.f), arBw: scan.arBw } : {}),
    notes: [L.cp
      ? "Circularly polarised patch array: lossy-line circuit of the corporate feed, truncated-corner elements rotated 0/90/180/270° with matching feed phases, array factor over an infinite ground plane. The pattern is the co-polar circular gain (dBic) including feed, dielectric and mismatch losses; the axial ratio is on the boresight. No mutual coupling. Use the FDTD or openEMS for final numbers."
      : "Patch array: lossy-line circuit of the corporate feed (impedance at the port), two-slot element pattern times the array factor over an infinite ground plane, gain with feed, dielectric and mismatch losses. No mutual coupling or surface waves. Use the FDTD or openEMS for final numbers."],
  };
}

/**
 * Circularly polarised patch: the two orthogonal cavity modes of cppatch.ts radiate like the patch's two slots, one rotated by 90°.
 * Eθ = Ax sx cos φ + Ay sy sin φ, Eφ = cos θ (−Ax sx sin φ + Ay sy cos φ); the pattern is the co-polar circular gain
 * (Eθ + jEφ)/√2 for RHCP, (Eθ − jEφ)/√2 for LHCP (the cpGainFn convention), normalised to the accepted power (radiated plus dielectric loss).
 */
function cpPatchSim(params: Params, d: Design, freqs: number[], fPat: number): SimResult {
  const { lhcp, q, model } = cpSetup(params, d.f);
  const z = freqs.map((f) => { const { z: zz } = cpResponse(model, f); return { f, r: zz[0], x: zz[1] }; });
  const ar = freqs.map((f) => { const a = cpResponse(model, f); return { f, dB: axialRatio(a.ax, a.ay) }; });
  const { ax, ay } = cpResponse(model, fPat), k0 = (2 * Math.PI * fPat) / C0, Le = q.aT + 2 * q.dL, W = q.aT;
  const slot = (th: number, ph: number) => {
    const af = Math.cos((k0 * Le * Math.sin(th) * Math.cos(ph)) / 2), xw = (k0 * W * Math.sin(th) * Math.sin(ph)) / 2;
    return af * (Math.abs(xw) < 1e-9 ? 1 : Math.sin(xw) / xw);
  };
  let P = 0; // ∫ |Fx|² dΩ over the upper hemisphere (|Fy|² is the same, the cross term integrates to 0)
  for (let t = 0.5; t < 90; t += 1) for (let p = 0.5; p < 360; p += 1) {
    const th = t * DEG, ph = p * DEG, s = slot(th, ph);
    P += s * s * (Math.cos(ph) ** 2 + (Math.cos(th) * Math.sin(ph)) ** 2) * Math.sin(th) * DEG * DEG;
  }
  const pin = (q.Qr / q.Q) * P * (ax[0] ** 2 + ax[1] ** 2 + ay[0] ** 2 + ay[1] ** 2), sg = lhcp ? -1 : 1;
  const g = (th: number, ph: number) => {
    if (th > Math.PI / 2) return -60;
    const sx = slot(th, ph), sy = slot(th, ph - Math.PI / 2), c = Math.cos(th);
    // Eθ = ax sx cosφ + ay sy sinφ, Eφ = c (ay sy cosφ − ax sx sinφ): complex
    const et: [number, number] = [ax[0] * sx * Math.cos(ph) + ay[0] * sy * Math.sin(ph), ax[1] * sx * Math.cos(ph) + ay[1] * sy * Math.sin(ph)];
    const ep: [number, number] = [c * (ay[0] * sy * Math.cos(ph) - ax[0] * sx * Math.sin(ph)), c * (ay[1] * sy * Math.cos(ph) - ax[1] * sx * Math.sin(ph))];
    // Eθ + j sg Eφ
    const re = et[0] - sg * ep[1], im = et[1] + sg * ep[0];
    return 10 * Math.log10(Math.max((4 * Math.PI * (re * re + im * im) * 0.5) / pin, 1e-6));
  };
  const scan = cpScan(model);
  return {
    method: "analytic", z, pattern: samplePattern(fPat, g), ar, sense: lhcp ? "lhcp" : "rhcp", arF0: scan.ar(d.f), arBw: scan.arBw,
    notes: ["Circularly polarised patch: cavity-model impedance and axial ratio from two orthogonal modes, with the patch's two-slot pattern for each, over an infinite ground plane. The pattern is the co-polar circular gain (dBic); the axial ratio is on the boresight. Use openEMS or another full-wave tool for final numbers."],
  };
}

/**
 * Coaxial collinear: N λ/2 dipoles stacked along z (array factor × dipole pattern). The sections are `sec` = λ(f design)/2 × VF
 * apart (the geometry in collinear.ts, fixed in metres); each coax section adds 2π f sec/(c VF) of phase and the crossed joint
 * another π, so the elements are in phase at the design frequency and drift apart away from it.
 */
function collinearSim(params: Params, d: Design, fPat: number): SimResult {
  const n = Math.round(num(params, "n", 8)), vf = num(params, "vf", 0.66);
  const k = (2 * Math.PI * fPat) / C0, dz = 0.5 * wavelength(d.f) * vf;
  const dPhase = (2 * Math.PI * fPat * dz) / (C0 * vf) + Math.PI; // net feed phase step between sections
  const raw = (th: number) => {
    const ct = Math.cos(th), st = Math.sin(th);
    const el = Math.abs(st) < 1e-9 ? 0 : Math.cos((Math.PI / 2) * ct) / st;
    let ar = 0, ai = 0;
    for (let i = 0; i < n; i++) { ar += Math.cos(i * (k * dz * ct - dPhase)); ai += Math.sin(i * (k * dz * ct - dPhase)); }
    return el * el * (ar * ar + ai * ai);
  };
  let P = 0;
  for (let t = 0.25; t < 180; t += 0.5) P += raw(t * DEG) * Math.sin(t * DEG) * 0.5 * DEG * 2 * Math.PI;
  const g = (th: number) => 10 * Math.log10(Math.max((4 * Math.PI * raw(th)) / P, 1e-6));
  return {
    method: "pattern-only", z: [], pattern: samplePattern(fPat, (th) => g(th)),
    notes: ["Collinear: ideal array-factor pattern (equal currents, in phase at the design frequency). No impedance: a wire model cannot represent the coax."],
  };
}

/**
 * Printed collinear (pcbcollinear.ts): half-sine radiator currents in phase at f0 with the phase drift of the meander delay, element pattern times
 * array factor about the board's long axis (y), normalised over the sphere, minus the line loss. Pattern only: no credible analytic impedance.
 */
function pcbCollinearSim(params: Params, d: Design, fPat: number): SimResult {
  const m = pcoMetrics(pcoSetup(params, d.f), fPat);
  return {
    method: "pattern-only", z: [], pattern: samplePattern(fPat, (th, ph) => m.dir(th, ph) - m.loss),
    notes: ["Printed collinear: half-sine radiator currents in phase at the design frequency, with the phase drift of the meander delay, times the element pattern, over the whole sphere, minus the estimated losses. No impedance: run the FDTD or the openEMS export."],
  };
}

/** Small loop: analytic matched-loop impedance; magnetic-dipole pattern (axis along z, loop in the board plane). */
function loopSim(params: Params, d: Design, freqs: number[], fPat: number): SimResult {
  const m = loopModel(d.f, num(params, "a", 0.03), num(params, "b", 0.02), loopTraceW(num(params, "a", 0.03), num(params, "b", 0.02), num(params, "w", 2e-3)), num(params, "t", 35e-6), 5.8e7, num(params, "qc", 300));
  const z = freqs.map((f) => { const [r, x] = loopZin(f, m, d.f); return { f, r, x }; });
  const gmax = 10 * Math.log10(1.5 * Math.max(m.eff, 1e-6)); // same floor as synthesis (eff 0 gave −∞ dBi)
  const g = (th: number) => gmax + 20 * Math.log10(Math.max(Math.abs(Math.sin(th)), 1e-3));
  return {
    method: "analytic", z, pattern: samplePattern(fPat, (th) => g(th)),
    notes: ["Small loop: analytic model (matched with Cs + Cp at the design frequency; magnetic-dipole pattern, efficiency included)."],
  };
}

const SKYCONE_OUT = "Your bands go above the top of this shape's precomputed sweep: the charts stop where it ends. Lower the bands or pick a sky-tilted bicone with a wider ratio (the 21:1 one covers the most).";

const SKYCONE_TOP_OUT = "\"Simulate up to\" is above the top of this shape's precomputed sweep: the charts stop where it ends.";

const SKYCONE_BARE = "Bare coax: the impedance includes the cable's outside as part of the antenna (precomputed with a straight cable of the length in Dimensions, no ferrite). The pattern is the free-space one without a cable.";

const SKYCONE_WIRE_CLAMP = "Your wire is thinner or thicker (for this size) than the precomputed diameters: the Simulation uses the nearest one.";

const SKYCONE_WIRE_DETUNE = "The shape was optimised for Ø1 mm wire at its reference size; other wire shifts the match. The Simulation shows that wire on the same shape (not re-optimised).";

const SKYCONE_CAGE = "Sky-tilted bicone, wire cage: precomputed NEC-2 sweeps of this cage at several wire diameters (free space, no cable), scaled to your size. The built-in solver's segment limit is too coarse for this much wire at the top of the band.";

/** Sky-tilted bicones: the study's body-of-revolution MoM sweep, scaled to the design's lowest frequency; wire cages
 *  and S40 read at the design's wire diameter. */
function skyconeSim(defId: string, d: Design, fPat: number, fTop = 0): SimResult {
  const t0 = SKYCONE_TABLES[defId], s = d.sweeps[0], w = d.skyconeWire;
  const t = w ? tableAt(t0, w.dRef).t : t0;
  // the geometry's wire differs from the base whenever the table Ø does, or it was clamped (outside the tables, which
  // hold the base) or capped (A55 at its coil, read at the base table)
  const wireNotes = w ? [...(w.clamped ? [SKYCONE_WIRE_CLAMP] : []), ...(w.clamped || w.capped || Math.abs(w.dRef - baseWire(t0)) > 1e-6 * baseWire(t0) ? [SKYCONE_WIRE_DETUNE] : [])] : [];
  const [lo, hi] = skyconeRange(t, s.start);
  const z: ZPoint[] = [];
  // every table row inside the sweep (log-spaced, about 25 per octave), plus the sweep ends
  const stop = Math.max(s.stop, fTop);
  const fs = [s.start, ...t.f.map((u) => u * s.start).filter((f) => f > s.start && f < stop), stop].filter((f) => f >= lo && f <= hi);
  const bare = d.coax?.bare?.row;
  for (const f of fs) { const q = skyconeZ(t, s.start, f, bare); if (q) z.push({ f, ...q }); }
  const fp = Math.min(Math.max(fPat, lo), hi);
  const g = skyconeGain(t, s.start, fp);
  return {
    method: "analytic", z, pattern: samplePattern(fp, (th) => g(th)),
    notes: [...(s.stop > hi * 1.001 ? [SKYCONE_OUT] : fTop > hi * 1.001 ? [SKYCONE_TOP_OUT] : []), ...(bare != null ? [SKYCONE_BARE] : []), ...wireNotes, t.cage
      ? SKYCONE_CAGE
      : t.short
      ? "Sky-tilted bicone, sheet metal with a shorting wire: precomputed NEC-2 sweep of this antenna (the sheet as a fine wire grid, plus the wire; free space, no cable), scaled to your size. The thin-wire solver cannot model solid cones."
      : "Sky-tilted bicone: precomputed body-of-revolution MoM sweep of this shape (solid sheet metal, free space, no cable), scaled to your size. The thin-wire solver cannot model solid cones."],
  };
}

/** True when the wire MoM solver models this design (the `method: "mom"` path of simulate()). */
export function momEligible(defId: string, d: Design): boolean {
  return defId !== "patch" && defId !== "cppatch" && defId !== "airpatch" && defId !== "patcharray" && defId !== "collinear" && defId !== "pcbloop" && !d.pcb && !!d.necSupported && !!d.feed;
}

/**
 * True when the Radiation view can show this design: MoM currents, a wire stand-in of the PCB copper
 * (pcbwires.ts) or an assumed current distribution (idealcurrents.ts).
 */
export function radiationEligible(defId: string, d: Design): boolean {
  return momEligible(defId, d) || !!d.pcb || defId === "collinear" || defId === "pcbloop" || !!SKYCONE_TABLES[defId];
}

export interface SimOptions {
  /** Pattern frequency; default the design frequency. */
  patternF?: number;
  /** Max points per band for the impedance sweep. */
  perBand?: number;
  /** "Simulate up to" (Hz): extends the impedance sweep above the bands; the design is not changed. 0 / absent = off. */
  fTop?: number;
  onProgress?: (done: number, total: number) => void;
}

const SIM_EXT = "Sweep extended above your bands to the \"Simulate up to\" frequency; the antenna is designed for the bands only.";
const SIM_EXT_CLAMP = "\"Simulate up to\" is limited to 10 times the top of your bands.";
const SIM_EXT_COARSE = "Above some frequency the solver's segment limit makes the extended part of the sweep coarse (fewer than 60 segments per wavelength): treat it as approximate.";

export function simulate(def: AntennaDef, params: Params, d: Design, opt: SimOptions = {}): SimResult {
  const { top, clamped } = simTopOf(d, opt.fTop);
  const res = simulateSweep(def, params, d, opt, top);
  if (!top || !res.z.length) return res;
  const notes = [...res.notes, SIM_EXT];
  if (clamped) notes.push(SIM_EXT_CLAMP);
  if (res.method === "mom") {
    const len = d.wires.filter((w) => !w.drawOnly).reduce((a, w) => a + Math.hypot(w.a[0] - w.b[0], w.a[1] - w.b[1], w.a[2] - w.b[2]), 0);
    if (len > 0 && top > (450 * 299792458) / (60 * len)) notes.push(SIM_EXT_COARSE);
  }
  return { ...res, notes };
}

function simulateSweep(def: AntennaDef, params: Params, d: Design, opt: SimOptions, top: number): SimResult {
  const freqs = withExtension(def.id === "patch" || def.id === "cppatch" || def.id === "airpatch" || def.id === "patcharray" ? sweepFreqs(d, 101, true) : sweepFreqs(d, opt.perBand ?? 21), d, top);
  const fPat = opt.patternF ?? d.f;
  if (def.id === "patch") return patchSim(params, d, freqs, fPat);
  if (def.id === "cppatch") return cpPatchSim(params, d, freqs, fPat);
  if (def.id === "airpatch") return airPatchSim(params, d, freqs, fPat);
  if (def.id === "patcharray") return patchArraySim(params, d, freqs, fPat);
  if (def.id === "collinear") return collinearSim(params, d, fPat);
  if (def.id === "pcbcollinear") return pcbCollinearSim(params, d, fPat);
  if (def.id === "pcbloop") return loopSim(params, d, withExtension(sweepFreqs(d, 101, true), d, top), fPat);
  if (SKYCONE_TABLES[def.id]) return skyconeSim(def.id, d, fPat, top);
  if (d.pcb) return { method: "openems", z: [], pattern: null, notes: ["Printed antenna on a dielectric: the wire solver cannot model it. Run the FDTD above, or export the openEMS script and load its results file here."] };
  if (!d.necSupported) return { method: "none", z: [], pattern: null, notes: [] };
  const z: ZPoint[] = [];
  const total = freqs.length + 1;
  freqs.forEach((f, i) => {
    const m = buildMesh(d, wavelength(f), 60, 450);
    const s = m && solve(m, f);
    if (s) z.push({ f, r: s.z[0], x: s.z[1] });
    opt.onProgress?.(i + 1, total);
  });
  const m = buildMesh(d, wavelength(fPat), 60, 450);
  const s = m && solve(m, fPat);
  opt.onProgress?.(total, total);
  return {
    method: "mom",
    z,
    pattern: s ? samplePattern(fPat, gainFn(s)) : null,
    unknowns: m?.unknowns.length,
    notes: ["Thin-wire Method of Moments (MININEC formulation), free space, perfect conductors. Checked against NEC-2 on converged models."],
  };
}

/** Frequencies offered for the pattern: band centres (once each: "+ Add band" starts with a copy of the last band). */
export const patternChoices = (params: Params, d: Design): number[] => {
  const b = parseBands(String(params.bands ?? ""));
  return b.length ? [...new Set(b.map(centre))] : [d.f];
};

/** Lowest frequency where |S11| falls below −10 dB (interpolated in dB), for broadband designs whose tuning target is the band edge; null when it never does. */
export function lowerEdge(z: ZPoint[], z0: number): number | null {
  const g = z.map((p) => 10 * Math.log10(((p.r - z0) ** 2 + p.x ** 2) / ((p.r + z0) ** 2 + p.x ** 2) + 1e-30));
  for (let i = 0; i < z.length; i++) if (g[i] <= -10) return i === 0 ? z[0].f : z[i - 1].f + ((z[i].f - z[i - 1].f) * (g[i - 1] + 10)) / (g[i - 1] - g[i]);
  return null;
}

/** Reflection coefficient and derived values for reference impedance z0. */
export function s11(p: ZPoint, z0: number) {
  const nr = p.r - z0, ni = p.x, dr = p.r + z0, di = p.x;
  const dd = dr * dr + di * di;
  const gr = (nr * dr + ni * di) / dd, gi = (ni * dr - nr * di) / dd;
  const mag = Math.hypot(gr, gi);
  return { gr, gi, mag, db: 20 * Math.log10(Math.max(mag, 1e-6)), swr: mag >= 1 ? Infinity : (1 + mag) / (1 - mag) };
}

/** Touchstone 1-port (S RI, reference z0). */
export function toS1P(name: string, z: ZPoint[], z0: number): string {
  const lines = [`! ${name} — simulated by Antenna Generator (thin-wire MoM / analytic model)`, `# HZ S RI R ${z0}`];
  for (const p of z) { const s = s11(p, z0); lines.push(`${p.f} ${s.gr.toPrecision(8)} ${s.gi.toPrecision(8)}`); }
  return lines.join("\n") + "\n";
}

/** Every English string this module can show (for the i18n coverage test). */
export const SIM_STRINGS = [
  // FDTD notes (fdtdJob.ts, SynthPanel.tsx) are typed messages formatted in the UI
  "FDTD ({0}): {1}×{2}×{3} cells, {4} steps, radiation efficiency {5} %.", "FDTD did not converge within {0} steps: the result is approximate.",
  "FDTD ({0}) tuned, trim {1} %", "FDTD ({0}) tuned, trim {1} %, did not converge: approximate", "FDTD (not run): {0}",
  "Horizontal plane XY (θ = 90°)", "Vertical plane XZ (φ = 0°)", "Vertical plane YZ (φ = 90°)",
  "Patch: cavity-model impedance and two-slot pattern over an infinite ground plane (no back radiation). Use openEMS or another full-wave tool for final numbers.",
  "Air patch: cavity impedance with the probe inductance, two-slot pattern over an infinite ground plane (no back radiation); a director is not modelled. Use the FDTD for final numbers.",
  "Circularly polarised patch: cavity-model impedance and axial ratio from two orthogonal modes, with the patch's two-slot pattern for each, over an infinite ground plane. The pattern is the co-polar circular gain (dBic); the axial ratio is on the boresight. Use openEMS or another full-wave tool for final numbers.",
  "Circularly polarised patch array: lossy-line circuit of the corporate feed, truncated-corner elements rotated 0/90/180/270° with matching feed phases, array factor over an infinite ground plane. The pattern is the co-polar circular gain (dBic) including feed, dielectric and mismatch losses; the axial ratio is on the boresight. No mutual coupling. Use the FDTD or openEMS for final numbers.",
  "Patch array: lossy-line circuit of the corporate feed (impedance at the port), two-slot element pattern times the array factor over an infinite ground plane, gain with feed, dielectric and mismatch losses. No mutual coupling or surface waves. Use the FDTD or openEMS for final numbers.",
  "Collinear: ideal array-factor pattern (equal currents, in phase at the design frequency). No impedance: a wire model cannot represent the coax.",
  "Thin-wire Method of Moments (MININEC formulation), free space, perfect conductors. Checked against NEC-2 on converged models.",
  "Printed antenna on a dielectric: the wire solver cannot model it. Run the FDTD above, or export the openEMS script and load its results file here.",
  "Printed collinear: half-sine radiator currents in phase at the design frequency, with the phase drift of the meander delay, times the element pattern, over the whole sphere, minus the estimated losses. No impedance: run the FDTD or the openEMS export.",
  "Small loop: analytic model (matched with Cs + Cp at the design frequency; magnetic-dipole pattern, efficiency included).",
  "Sky-tilted bicone: precomputed body-of-revolution MoM sweep of this shape (solid sheet metal, free space, no cable), scaled to your size. The thin-wire solver cannot model solid cones.",
  SKYCONE_OUT,
  SKYCONE_TOP_OUT,
  SIM_EXT,
  SIM_EXT_CLAMP,
  SIM_EXT_COARSE,
  SKYCONE_BARE,
  SKYCONE_WIRE_CLAMP,
  SKYCONE_WIRE_DETUNE,
  SKYCONE_CAGE,
  "Sky-tilted bicone, sheet metal with a shorting wire: precomputed NEC-2 sweep of this antenna (the sheet as a fine wire grid, plus the wire; free space, no cable), scaled to your size. The thin-wire solver cannot model solid cones.",
];

/** Impedance at frequency f, linearly interpolated between samples (null outside the sweep). */
export function interpZ(z: ZPoint[], f: number): ZPoint | null {
  if (z.length < 2) return null;
  const tol = (z[z.length - 1].f - z[0].f) * 0.002;
  if (f < z[0].f - tol || f > z[z.length - 1].f + tol) return null;
  let i = 1;
  while (i < z.length - 1 && z[i].f < f) i++;
  const a = z[i - 1], b = z[i], u = Math.max(0, Math.min(1, (f - a.f) / (b.f - a.f || 1)));
  return { f, r: a.r + (b.r - a.r) * u, x: a.x + (b.x - a.x) * u };
}
