import { describe, expect, it } from "vitest";
import type { Params } from "./types";
import { ANTENNA_BY_ID } from "./antennas";
import { buildMesh, cpGainFn, gainFn, solve } from "./mom";
import { s11, simulate, sweepBreaks, sweepFreqs, toS1P } from "./simulate";
import { wavelength } from "./rf";

const run = (id: string, extra = {}) => {
  const def = ANTENNA_BY_ID[id];
  const p = { ...def.defaults, ...extra };
  const d = def.build(p);
  const m = buildMesh(d, wavelength(d.f), 80, 2000)!;
  return { d, s: solve(m, d.f)! };
};

describe("MoM solver vs references", () => {
  it("half-wave dipole: ≈ 73 Ω, 2.15 dBi (theory, NEC-2)", () => {
    const { s } = run("dipole");
    expect(s.z[0]).toBeGreaterThan(70); expect(s.z[0]).toBeLessThan(76);
    const g = gainFn(s);
    expect(g(Math.PI / 2, Math.PI / 2 - Math.PI / 2)).toBeCloseTo(2.15, 0); // broadside to a y-axis dipole is +x
    expect(g(Math.PI / 2, Math.PI / 2)).toBeLessThan(-20); // along the wire
  });
  it("Moxon ≈ 50 Ω, 6 dBi (converged NEC-2)", () => {
    const mx = run("moxon").s;
    expect(Math.hypot(mx.z[0] - 50, mx.z[1])).toBeLessThan(12);
    expect(gainFn(mx)(Math.PI / 2, 0)).toBeGreaterThan(5.5);
  });
  it("quad: matched with ≈ 15 dB front-to-back at any wire diameter (1005/f and 1030/f gave 5 dB with 2 mm wire on 2 m, 3 dB on 70 cm)", () => {
    for (const extra of [{}, { bands: "14e6-14.35e6" }, { bands: "430e6-440e6" }, { bands: "2.4e9-2.4835e9", d: 1e-3 }]) {
      const { s } = run("quad", extra), g = gainFn(s), why = JSON.stringify(extra);
      expect(Math.hypot(s.z[0] - 56, s.z[1]), why).toBeLessThan(8);
      expect(g(Math.PI / 2, 0), why).toBeGreaterThan(7.3);
      expect(g(Math.PI / 2, 0) - g(Math.PI / 2, Math.PI), why).toBeGreaterThan(13.5);
    }
  });
  it("quad: wire thicker than λ/100 warns", () => {
    const w = (extra: Params) => run("quad", extra).d.notes.some((n) => n.startsWith("Warning"));
    expect(w({ bands: "5.65e9-5.925e9" })).toBe(true); expect(w({})).toBe(false);
  });
  it("quad: other spacings keep the front-to-back and report their feed resistance", () => {
    for (const sp of [0.12, 0.15, 0.2]) {
      const { d, s } = run("quad", { sp }), g = gainFn(s);
      expect(g(Math.PI / 2, 0) - g(Math.PI / 2, Math.PI), `${sp}`).toBeGreaterThan(13.5);
      expect(Math.abs(s.z[1]), `${sp}`).toBeLessThan(10);
      if (sp >= 0.15) expect(Math.abs(d.feedZ0! / s.z[0] - 1), `${sp}`).toBeLessThan(0.1);
    }
  });
  it("biquad: the reflector is a solid plate, so the wire diameter does not change what it reflects (fine-grid NEC-2: 48 Ω, F/B 21.5 dB)", () => {
    for (const extra of [{ d: 0.8e-3 }, {}, { bands: "430e6-436e6", d: 2e-3 }] as Params[]) {
      const def = ANTENNA_BY_ID.biquad, d = def.build({ ...def.defaults, ...extra }), s = solve(buildMesh(d, wavelength(d.f), 30, 900)!, d.f)!, g = gainFn(s), why = JSON.stringify(extra);
      expect(Math.hypot(s.z[0] - 48, s.z[1] - 5), why).toBeLessThan(8);
      expect(g(Math.PI / 2, 0) - g(Math.PI / 2, Math.PI), why).toBeGreaterThan(20);
    }
  }, 60_000);
  it("Yagi: forward gain within 1 dB of NEC-2 (13.4 dBi), strong rejection to the rear", () => {
    const g = gainFn(run("yagi").s);
    expect(Math.abs(g(Math.PI / 2, 0) - 13.4)).toBeLessThan(1);
    expect(g(Math.PI / 2, 0) - g(Math.PI / 2, Math.PI)).toBeGreaterThan(15);
  });
});

describe("simulate()", () => {
  it("wire antenna: impedance sweep over every band + pattern with sensible summary", () => {
    const def = ANTENNA_BY_ID.moxon, p = { ...def.defaults, bands: "144e6-146e6;430e6-440e6" };
    const r = simulate(def, p, def.build(p), { perBand: 5 });
    expect(r.method).toBe("mom");
    expect(r.z.length).toBe(10);
    expect(r.z.some((z) => z.f > 400e6)).toBe(true);
    expect(r.pattern!.max.dbi).toBeGreaterThan(5);
    expect(r.pattern!.max.dbi - r.pattern!.back).toBeGreaterThan(10);
    expect(r.pattern!.cuts.map((c) => c.id)).toEqual(["xy", "xz", "yz"]);
  });
  it("patch on FR-4: dielectric loss is in the efficiency, the gain, the bandwidth and the feed position (FDTD: 43 %, 1.8 dBi, 18 Ω at the lossless 50 Ω point)", () => {
    const def = ANTENNA_BY_ID.patch, go = (tanD: number) => { const p = { ...def.defaults, tanD }, d = def.build(p); return { d, r: simulate(def, p, d) }; };
    const lossy = go(0.02), ideal = go(0), y0 = (x: typeof lossy) => x.d.dims.find((q) => q.key === "y0")!.value;
    expect(ideal.r.pattern!.max.dbi - lossy.r.pattern!.max.dbi).toBeCloseTo(-10 * Math.log10(0.44), 0);
    expect(lossy.r.pattern!.max.dbi).toBeGreaterThan(1.5); expect(lossy.r.pattern!.max.dbi).toBeLessThan(3.5);
    expect(y0(lossy)).toBeLessThan(0.85 * y0(ideal)); // the loaded edge resistance is lower, so 50 Ω sits nearer the edge
    const swr = (x: typeof lossy) => { const g = s11(x.r.z[0], 50).mag; return (1 + g) / (1 - g); };
    expect(swr(lossy)).toBeLessThan(swr(ideal)); // loss widens the band
  });
  it("patch: analytic impedance is matched at the design frequency and the beam points up", () => {
    const def = ANTENNA_BY_ID.patch, p = def.defaults, d = def.build(p);
    const r = simulate(def, p, d, { perBand: 41 });
    const best = r.z.reduce((a, b) => (s11(a, 50).mag < s11(b, 50).mag ? a : b));
    expect(Math.abs(best.f - d.f) / d.f).toBeLessThan(0.01);
    expect(s11(best, 50).db).toBeLessThan(-15);
    expect(r.pattern!.max.theta).toBeLessThan(10);
    expect(r.pattern!.max.dbi).toBeGreaterThan(1.5);
    expect(r.pattern!.max.dbi).toBeLessThan(9);
  });
  it("collinear: pattern only, gain grows with sections", () => {
    const def = ANTENNA_BY_ID.collinear;
    const g = (n: number) => simulate(def, { ...def.defaults, n }, def.build({ ...def.defaults, n })).pattern!.max.dbi;
    expect(g(8)).toBeGreaterThan(g(2) + 4);
  });
  it("Touchstone export", () => {
    const t = toS1P("x", [{ f: 1e6, r: 50, x: 0 }, { f: 2e6, r: 100, x: 0 }], 50).split("\n");
    expect(t[1]).toBe("# HZ S RI R 50");
    expect(Number(t[2].split(" ")[1])).toBeCloseTo(0, 9);
    expect(Number(t[3].split(" ")[1])).toBeCloseTo(1 / 3, 6);
  });
});

describe("circular polarisation (cpGainFn)", () => {
  it("a right-hand helix radiates RHCP along its axis, the left-hand one LHCP; RHCP + LHCP = total", () => {
    const helix = (hand: string) => { const def = ANTENNA_BY_ID.helix, d = def.build({ ...def.defaults, hand }); return { s: solve(buildMesh(d, wavelength(d.f), 30, 1500)!, d.f)! }; };
    const r = helix("rhcp"), l = helix("lhcp");
    const cr = cpGainFn(r.s)(0.01, 0), cl = cpGainFn(l.s)(0.01, 0);
    expect(cr.rhcp - cr.lhcp).toBeGreaterThan(20);
    expect(cl.lhcp - cl.rhcp).toBeGreaterThan(20);
    const tot = gainFn(r.s)(0.01, 0);
    expect(10 * Math.log10(10 ** (cr.rhcp / 10) + 10 ** (cr.lhcp / 10))).toBeCloseTo(tot, 6);
  }, 60_000);
  it("cloverleaf: matched to 50 Ω across the FPV band, omni RHCP with the cross-polar well down (MoM ≈ NEC-2)", () => {
    const def = ANTENNA_BY_ID.cloverleaf;
    for (const [leaves, hand] of [["3", "rhcp"], ["4", "lhcp"]]) {
      const d = def.build({ ...def.defaults, leaves, hand });
      const m = buildMesh(d, wavelength(d.f), 40, 1500)!;
      for (const f of [5.65e9, 5.8e9, 5.95e9]) {
        const z = solve(m, f)!.z, g = Math.hypot(z[0] - 50, z[1]) / Math.hypot(z[0] + 50, z[1]);
        expect((1 + g) / (1 - g), `${leaves} ${f}`).toBeLessThan(1.5);
      }
      const cp = cpGainFn(solve(m, d.f)!);
      for (const phi of [0, 1, 2, 3, 4, 5]) {
        const q = cp((65 * Math.PI) / 180, phi), co = hand === "rhcp" ? q.rhcp : q.lhcp, x = hand === "rhcp" ? q.lhcp : q.rhcp;
        expect(co, `${leaves} φ=${phi}`).toBeGreaterThan(-1.5);
        expect(co - x, `${leaves} φ=${phi}`).toBeGreaterThan(5);
      }
    }
  }, 60_000);
});

describe("bands outside a model's range", () => {
  const sim = (id: string, bands: string) => {
    const def = ANTENNA_BY_ID[id], p = { ...def.defaults, bands };
    return { d: def.build(p), r: (d: ReturnType<typeof def.build>) => simulate(def, p, d) };
  };
  it("discone: a narrow band among wide ones still gets sweep points", () => {
    const { d } = sim("discone", "433e6-435e6;2.4e9-2.5e9;5.7e9-5.9e9");
    expect(sweepFreqs(d).some((f) => f >= 433e6 && f <= 435e6)).toBe(true);
  });
  it("sky-cone: bands above the precomputed sweep are flagged, not silently dropped", () => {
    const cage = sim("skyconecage44", "600e6-9e9"), rc = cage.r(cage.d);
    expect(rc.z[rc.z.length - 1].f).toBeLessThan(6.2e9);         // the tables stop at ~10.2 x the lowest frequency
    expect(rc.notes.some((n) => n.startsWith("Your bands go above"))).toBe(true);
    // above the design range (4.6:1) but inside the extended table: SWR computed to the band top, no note
    const s40 = sim("skycone40", "1e9-7.2e9"), rs = s40.r(s40.d);
    expect(rs.z[rs.z.length - 1].f).toBeGreaterThanOrEqual(7.2e9);
    expect(rs.notes.some((n) => n.startsWith("Your bands go above"))).toBe(false);
    const wide = sim("skycone21", "600e6-9e9"), rw = wide.r(wide.d);
    expect(rw.z[rw.z.length - 1].f).toBeCloseTo(9e9, -6);
    expect(rw.notes.some((n) => n.startsWith("Your bands go above"))).toBe(false);
  });
});

describe("sweepBreaks", () => {
  it("lifts the pen only between separate band sweeps", () => {
    const d = ANTENNA_BY_ID.dipole.build({ ...ANTENNA_BY_ID.dipole.defaults, bands: "144e6-146e6;430e6-440e6" });
    const fs = sweepFreqs(d);
    const br = sweepBreaks(fs, d.sweeps);
    expect(br).toHaveLength(1);
    expect(fs[br[0] - 1]).toBeLessThan(200e6);
    expect(fs[br[0]]).toBeGreaterThan(400e6);
    // one wide sweep (discone) or points outside every sweep (measured data): no breaks
    expect(sweepBreaks(fs, [{ start: 100e6, stop: 500e6 }])).toEqual([]);
    expect(sweepBreaks([1e9, 2e9], d.sweeps)).toEqual([]);
  });
});

describe("sky-cone wire diameter", () => {
  const CLAMP = "Your wire is thinner or thicker (for this size) than the precomputed diameters: the Simulation uses the nearest one.";
  const DETUNE = "The shape was optimised for Ø1 mm wire at its reference size; other wire shifts the match. The Simulation shows that wire on the same shape (not re-optimised).";
  const sim = (id: string, d: number) => {
    const def = ANTENNA_BY_ID[id], p = { ...def.defaults, d };
    return simulate(def, p, def.build(p));
  };
  it("cage Ø changes the Simulation", () => {
    const a = sim("skyconecage", 0.5e-3), b = sim("skyconecage", 2e-3), c = sim("skyconecage", 1e-3);
    expect(a.z.length).toBe(b.z.length);
    expect(Math.max(...a.z.map((q, i) => Math.hypot(q.r - b.z[i].r, q.x - b.z[i].x)))).toBeGreaterThan(1);
    expect(a.notes).toContain(DETUNE);
    expect(b.notes).toContain(DETUNE);
    expect(c.notes).not.toContain(DETUNE);
    expect(c.notes).not.toContain(CLAMP);
    expect(c.notes.some((n) => n.includes("precomputed NEC-2 sweeps of this cage at several wire diameters"))).toBe(true);
  });
  it("A55 at its coil cap: the nearest table and the detune note", () => {
    const n = sim("skyconecage55", 3e-3).notes;
    expect(n).toContain(CLAMP);
    expect(n).toContain(DETUNE);
    expect(sim("skyconecage55", 1e-3).notes).not.toContain(DETUNE);
  });
  it("cage Ø outside the tables is noted", () => {
    expect(sim("skyconecage", 5e-3).notes).toContain(CLAMP);
    expect(sim("skyconecage", 0.8e-3).notes).not.toContain(CLAMP);
  });
});

describe("Simulate up to (fTop)", () => {
  const go = (id: string, extra: Params, fTop?: number) => {
    const def = ANTENNA_BY_ID[id], p = { ...def.defaults, ...extra }, d = def.build(p);
    return { d, r: simulate(def, p, d, { fTop }) };
  };
  const last = (z: { f: number }[]) => z[z.length - 1].f;
  it("dipole (MoM): extends the sweep to fTop, bands and design unchanged", () => {
    const base = go("dipole", {}), ext = go("dipole", {}, 2 * last(base.r.z));
    expect(last(ext.r.z)).toBeCloseTo(2 * last(base.r.z), 0);
    expect(ext.r.z.length).toBeGreaterThan(base.r.z.length);
    expect(ext.r.z.length - base.r.z.length).toBeLessThanOrEqual(60);
    expect(ext.r.z.slice(0, base.r.z.length)).toEqual(base.r.z);
    expect(ext.d.sweeps).toEqual(base.d.sweeps);
    expect(ext.r.notes.some((n) => n.startsWith("Sweep extended"))).toBe(true);
    expect(base.r.notes.some((n) => n.startsWith("Sweep extended"))).toBe(false);
  });
  it("is clamped to 10x the bands and ignored when not above them", () => {
    const base = go("dipole", {}), top = last(base.r.z);
    expect(last(go("dipole", {}, 100 * top).r.z)).toBeCloseTo(10 * top, 0);
    expect(go("dipole", {}, 100 * top).r.notes.some((n) => n.includes("limited to 10 times"))).toBe(true);
    expect(go("dipole", {}, top * 0.5).r).toEqual(base.r);
    expect(go("dipole", {}, 0).r).toEqual(base.r);
  });
  it("patch: extends to fTop", () => {
    const base = go("patch", {}), ext = go("patch", {}, 1.5 * last(base.r.z));
    expect(last(ext.r.z)).toBeCloseTo(1.5 * last(base.r.z), 0);
    expect(ext.r.z.slice(0, base.r.z.length)).toEqual(base.r.z);
  });
  it("skyconecage44: default bands plus fTop 7.2 GHz reaches 7.2 GHz", () => {
    const base = go("skyconecage44", {}), ext = go("skyconecage44", {}, 7.2e9);
    expect(last(ext.r.z)).toBeCloseTo(7.2e9, -6);
    expect(last(base.r.z)).toBeLessThan(7.2e9);
    expect(go("skyconecage44", {}, undefined).r).toEqual(base.r);
  });
});
