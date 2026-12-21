import type { AntennaDef, Design, Wire } from "../types";
import { num } from "../types";
import { fmt, interp, wavelength } from "../rf";
import { v } from "../geom";
import { band, BANDS, DIAM } from "./common";

const SP = [0.08, 0.1, 0.12, 0.15, 0.2, 0.25, 0.3];
const DL = [1e-5, 1e-4, 1e-3, 3e-3, 1e-2];
/**
 * [driven perimeter / λ, reflector perimeter / λ, feed R (Ω)] by element spacing (rows, SP) and wire diameter / λ (columns, DL):
 * the reflector for a 15 dB front-to-back (its maximum, ≈ 14 dB, at 0.08 and 0.3 λ) with the driven loop resonant in its presence.
 * From the built-in MoM (λ/60), checked with NEC-2 (docs/ANTENNAS.md). A closed loop has to grow with the wire diameter,
 * which the classic 1005/f and 1030/f ft (1.022 / 1.047 λ) leave out: they fit only hair-thin HF wire.
 */
const LOOPS: [number, number, number][][] = [
  [[0.9982, 1.0330, 49], [0.9975, 1.0450, 53], [0.9986, 1.0650, 50], [1.0000, 1.0830, 50], [1.0019, 1.1190, 51]],
  [[1.0010, 1.0342, 56], [1.0018, 1.0452, 56], [1.0039, 1.0658, 56], [1.0059, 1.0839, 56], [1.0095, 1.1186, 56]],
  [[1.0026, 1.0364, 70], [1.0039, 1.0477, 69], [1.0065, 1.0698, 70], [1.0091, 1.0889, 70], [1.0141, 1.1248, 70]],
  [[1.0051, 1.0395, 94], [1.0069, 1.0520, 95], [1.0109, 1.0755, 95], [1.0147, 1.0964, 96], [1.0236, 1.1352, 97]],
  [[1.0113, 1.0445, 138], [1.0151, 1.0583, 138], [1.0232, 1.0848, 140], [1.0315, 1.1083, 142], [1.0539, 1.1514, 151]],
  [[1.0217, 1.0502, 174], [1.0291, 1.0658, 176], [1.0446, 1.0955, 180], [1.0610, 1.1214, 186], [1.1182, 1.1692, 216]],
  [[1.0357, 1.0590, 189], [1.0486, 1.0790, 192], [1.0762, 1.1170, 201], [1.1084, 1.1530, 213], [1.2323, 1.1850, 306]],
];
const GAIN: [number, number][] = [[0.08, 7.3], [0.1, 7.65], [0.12, 7.7], [0.15, 7.65], [0.2, 7.4], [0.25, 6.9], [0.3, 5.9]];

/** Loop perimeters (λ) and feed resistance (Ω): linear in spacing and log(d/λ), clamped to the table. */
export function quadLoops(sp: number, dl: number): { driven: number; reflector: number; R: number } {
  const x = Math.log10(dl);
  const at = (k: 0 | 1 | 2) => interp(SP.map((s, i) => [s, interp(DL.map((q, j) => [Math.log10(q), LOOPS[i][j][k]]), x)]), sp);
  return { driven: at(0), reflector: at(1), R: at(2) };
}

export const quad: AntennaDef = {
  id: "quad",
  name: "Cubical quad (2 elements)",
  category: "Directional",
  traits: { pol: "horizontal", pattern: "beam" },
  summary: "Full-wave square loops: a driven loop and a reflector loop.",
  params: [BANDS, DIAM, { key: "sp", label: "Element spacing (λ)", kind: "number", min: 0.08, max: 0.3, step: 0.01, hint: "0.10 suits 50 Ω coax; wider raises the feed resistance" },
    { key: "rod", label: "Spreader rod diameter", kind: "length", min: 3e-3, max: 25e-3, hint: "For the printed parts; 8.5 mm = 3/8\" fibreglass" },
    { key: "bd", label: "Boom diameter", kind: "length", min: 10e-3, max: 60e-3 }],
  defaults: { bands: "144e6-146e6", d: 2e-3, sp: 0.1, rod: 8.5e-3, bd: 25e-3 },
  build(p): Design {
    const { f, sweeps } = band(p);
    const d = num(p, "d"), sp = num(p, "sp", 0.1);
    const lam = wavelength(f), r = d / 2;
    const q = quadLoops(sp, d / lam), Pd = q.driven * lam, Pr = q.reflector * lam;
    const direct = q.R <= 75; // SWR ≤ 1.5 on 50 Ω coax
    const sd = Pd / 4, sr = Pr / 4, S = sp * lam;
    const loop = (x: number, s: number, group: Wire["group"], tag: string, split: boolean): Wire[] => {
      const h = s / 2;
      const pts = [v(x, -h, -h), v(x, h, -h), v(x, h, h), v(x, -h, h)];
      const w: Wire[] = [];
      if (split) {
        w.push({ a: v(x, -h, -h), b: v(x, h, -h), r, group: "driven", tag });
      } else w.push({ a: pts[0], b: pts[1], r, group, tag });
      w.push({ a: pts[1], b: pts[2], r, group }, { a: pts[2], b: pts[3], r, group }, { a: pts[3], b: pts[0], r, group });
      return w;
    };
    const wires = [...loop(S / 2, sd, "driven", "DE", true), ...loop(-S / 2, sr, "reflector", "R", false)];
    return {
      wires,
      plates: [],
      feed: { wire: 0, at: "center" },
      feedZ0: direct ? 50 : Math.round(q.R),
      dims: [
        { label: "Wavelength λ", value: lam },
        { label: "Driven loop perimeter", value: Pd },
        { label: "Driven loop side", value: sd, at: [wires[0].a, wires[0].b], tags: ["DE"] },
        { label: "Reflector loop perimeter", value: Pr },
        { label: "Reflector loop side", value: sr, at: [wires[4].a, wires[4].b], tags: ["R"] },
        { label: "Element spacing", value: S, at: [v(S / 2, 0, 0), v(-S / 2, 0, 0)] },
        { label: "Spreader length (centre to corner, driven)", value: sd / Math.SQRT2, at: [v(S / 2, 0, 0), wires[1].b] },
        { label: "Spreader length (centre to corner, reflector)", value: sr / Math.SQRT2, at: [v(-S / 2, 0, 0), wires[5].b] },
      ],
      tables: [],
      perf: [
        { label: "Gain (free space)", value: `≈ ${fmt(interp(GAIN, sp), 1)} dBi` },
        { label: "Front-to-back", value: "≈ 15 dB" },
        { label: "Feed impedance", value: `≈ ${fmt(q.R, 0)} Ω` },
        { label: "Polarisation", value: "Horizontal (fed at the bottom)" },
      ],
      notes: [
        ...(d / lam > 0.0101 ? ["Warning: the wire is thicker than λ/100, outside the range the loops were sized for. Use thinner wire, or check the match and trim in the Simulation tab."] : []),
        "Loop perimeters from the built-in MoM (checked with NEC-2) for your wire diameter and spacing. The classic 1005/f and 1030/f (feet, MHz) loops only suit very thin HF wire; with thicker wire they lose the front-to-back.",
        direct
          ? "Feed at the middle of the bottom side with 50 Ω coax and a choke balun."
          : "Feed at the middle of the bottom side through a choke balun. At this spacing the feed resistance is well above 50 Ω: match it with a λ/4 line section (75 Ω coax suits about 110 Ω), or use 0.10 λ spacing.",
      ],
      necSupported: true,
      f, sweeps,
    };
  },
};
