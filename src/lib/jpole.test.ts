import { describe, expect, it } from "vitest";
import { ANTENNA_BY_ID } from "./antennas";
import { s11, simulate } from "./simulate";
import { wavelength } from "./rf";

const def = ANTENNA_BY_ID.jpole;
function run(bands: string, d: number, sp: number) {
  const p = { ...def.defaults, bands, d, sp }, des = def.build(p);
  des.sweeps = [{ ...des.sweeps[0], start: des.f, stop: des.f * 1.0001 }];
  const g = 10 ** (s11(simulate(def, p, des, { perBand: 2 }).z[0], 50).db / 20);
  return { swr: (1 + g) / (1 - g), warns: des.notes.filter((n) => n.startsWith("Warning")), des };
}

describe("J-pole matching section", () => {
  it("matches with the default 25 mm spacing on other bands", () => {
    for (const b of ["50e6-52e6", "144e6-146e6", "433.05e6-434.79e6", "863e6-870e6"]) {
      expect(run(b, 6e-3, 25e-3).swr, b).toBeLessThan(1.3);
    }
  });
  it("matches between the table's grid points", () => {
    const lam = wavelength(145e6);
    for (const d of [2e-4, 5e-4, 1.7e-3, 4.2e-3, 8.5e-3]) {
      for (const s of [0.003, 0.01, 0.018, 0.0225, 0.0275, 0.034, 0.041, 0.049]) {
        if (s >= 2 * d) expect(run("144e6-146e6", d * lam, s * lam).swr, `d ${d} s ${s}`).toBeLessThan(1.3);
      }
    }
  });
  it("warns when the legs are too far apart for the band, and only then", () => {
    expect(run("144e6-146e6", 6e-3, 25e-3).warns).toHaveLength(0);
    expect(run("433.05e6-434.79e6", 6e-3, 25e-3).warns).toHaveLength(0);
    expect(run("863e6-870e6", 6e-3, 25e-3).warns.join()).toMatch(/legs are far apart/);
  });
  it("keeps the tap on the stub for thin and thick buildable wire", () => {
    for (const bands of ["1.8e6-2e6", "144e6-146e6", "5.65e9-5.925e9"]) for (const d of [5e-5, 1e-3]) for (const sp of [1e-3, 0.5]) {
      const w = def.build({ ...def.defaults, bands, d, sp }).wires;
      expect(w[4].b[2], `${bands} ${d} ${sp}`).toBeGreaterThan(w[4].a[2]);
    }
  });
});
