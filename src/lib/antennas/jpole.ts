import type { AntennaDef, Design, Wire } from "../types";
import { num } from "../types";
import { endEffect, fmt, wavelength } from "../rf";
import { v } from "../geom";
import { band, BANDS, DIAM } from "./common";
import { jpoleMatch } from "./jpole.data";

/** Legs further apart than this (λ) need a high tap and a long stub that radiates too. */
const WIDE = 0.05;

/** The J-pole's wires for a tap height and a stub length factor (1 = 0.26 λ K). Also used by tools/jpole-match. */
export function jpoleWires(lam: number, d: number, s: number, tap: number, stubK: number): { wires: Wire[]; stub: number; long: number } {
  const k = endEffect(lam, d), r = d / 2;
  const stub = 0.25 * lam * k * 1.04 * stubK, long = stub + 0.5 * lam * k;
  return {
    stub, long,
    wires: [
      { a: v(0, 0, 0), b: v(s, 0, 0), r, tag: "D", group: "line" },
      { a: v(0, 0, 0), b: v(0, 0, tap), r, group: "driven" },
      { a: v(0, 0, tap), b: v(0, 0, long), r, tag: "A", group: "driven" },
      { a: v(s, 0, 0), b: v(s, 0, tap), r, group: "line" },
      { a: v(s, 0, tap), b: v(s, 0, stub), r, tag: "B", group: "line" },
      { a: v(0, 0, tap), b: v(s, 0, tap), r: r / 2, tag: "C", group: "feed" },
    ],
  };
}

export const jpole: AntennaDef = {
  id: "jpole",
  name: "J-pole",
  category: "Vertical",
  traits: { pol: "vertical", pattern: "omni" },
  summary: "End-fed λ/2 radiator matched by a λ/4 shorted stub. No radials needed.",
  params: [BANDS, DIAM, { key: "sp", label: "Stub spacing (centre to centre)", kind: "length", min: 1e-3, max: 0.5 }],
  defaults: { bands: "144e6-146e6", d: 6e-3, sp: 25e-3 },
  build(p): Design {
    const { f, sweeps } = band(p);
    const d = num(p, "d"), sIn = num(p, "sp", 25e-3);
    const s = Math.max(sIn, 2 * d); // legs must not overlap
    const lam = wavelength(f), k = endEffect(lam, d);
    const m = jpoleMatch(d / lam, s / lam);
    const tap = Math.max(m.tap * lam, d); // the tap must clear the shorting bar
    const clamped = sIn < 2 * d || tap > m.tap * lam;
    const wide = !clamped && s > WIDE * lam;
    const { wires, stub, long } = jpoleWires(lam, d, s, tap, m.stub);
    return {
      wires,
      plates: [],
      feed: { wire: 5, at: "center" },
      dims: [
        { label: "Wavelength λ", value: lam },
        { key: "A", label: "Long element (radiator + stub section)", value: long, at: [wires[1].a, wires[2].b] },
        { key: "B", label: "Short stub", value: stub, at: [wires[3].a, wires[4].b] },
        { key: "C", label: "Feed tap height above the shorting bar", value: tap, at: [wires[1].a, wires[1].b] },
        { key: "D", label: "Spacing between elements", value: s, at: [wires[0].a, wires[0].b] },
        { label: "Radiating section (above the stub)", value: long - stub, at: [v(0, 0, stub), wires[2].b] },
      ],
      tables: [],
      perf: [
        { label: "Shortening factor K", value: fmt(k, 3) },
        { label: "Gain (free space)", value: "≈ 1–2 dBi" },
        { label: "Feed impedance", value: "50 Ω (slide the tap)" },
        { label: "Polarisation", value: "Vertical" },
      ],
      notes: [
        ...(clamped ? ["Warning: the wire is too thick for this band; the stub spacing and the feed tap height were raised to fit. Use thinner wire."] : []),
        ...(wide ? ["Warning: the legs are far apart for this band, so the tap sits high and the stub radiates too. Set the stub spacing to about 1–3 % of the wavelength."] : []),
        "Slide the feed tap up or down for lowest SWR, then trim the long element for frequency.",
        "Add a choke (a few turns of coax) at the feed to keep current off the feedline.",
      ],
      necSupported: true,
      f, sweeps,
    };
  },
};
