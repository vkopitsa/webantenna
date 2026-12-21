/*
 * Solves the J-pole's feed tap height and stub length for 50 ohm over a grid of wire diameter and leg spacing
 * (both in wavelengths) with the app's own MoM at the app's mesh (lambda/60). See README.md.
 * Usage: node fit.mjs <worker> <workers>   -> one JSON line per grid point
 */
import { buildMesh, solve } from "../../src/lib/mom";
import { jpoleWires } from "../../src/lib/antennas/jpole";
import type { Design } from "../../src/lib/types";

export const DS = [1e-4, 3e-4, 1e-3, 3e-3, 6e-3, 0.012, 0.02];
export const SS = [0.002, 0.004, 0.008, 0.012, 0.016, 0.02, 0.025, 0.03, 0.0375, 0.045, 0.0525, 0.06, 0.07, 0.08];
const F = 299792458, [k, n] = process.argv.slice(2).map(Number);   // lambda = 1 m

function at(d: number, s: number, tap: number, stubK: number) {
  const wires = jpoleWires(1, d, s, tap, stubK).wires;
  const z = solve(buildMesh({ wires, plates: [], feed: { wire: 5, at: "center" }, necSupported: true } as unknown as Design, 1, 60, 450)!, F)!.z;
  const D = (z[0] + 50) ** 2 + z[1] ** 2, g = [(z[0] ** 2 - 2500 + z[1] ** 2) / D, (100 * z[1]) / D], m = Math.hypot(g[0], g[1]);
  return { g, swr: (1 + m) / (1 - m), z };
}

DS.forEach((d, i) => {
  if (i % n !== k) return;
  let u = [Math.log(0.017), 0];
  for (const s of SS) {
    if (s < 2 * d - 1e-12) continue;
    const ev = (q: number[]) => at(d, s, Math.exp(q[0]), 1 + q[1]);
    let e = ev(u), mu = 1e-3;
    // Levenberg-Marquardt on the complex reflection, started from the previous (narrower) spacing.
    for (let it = 0; it < 40 && e.swr > 1.003; it++) {
      const h = 1e-3, a = ev([u[0] + h, u[1]]).g, b = ev([u[0], u[1] + h]).g;
      const J = [[(a[0] - e.g[0]) / h, (b[0] - e.g[0]) / h], [(a[1] - e.g[1]) / h, (b[1] - e.g[1]) / h]];
      let ok = false;
      for (let t = 0; t < 7 && !ok; t++) {
        const A = J[0][0] ** 2 + J[1][0] ** 2 + mu, B = J[0][0] * J[0][1] + J[1][0] * J[1][1], C = J[0][1] ** 2 + J[1][1] ** 2 + mu;
        const r0 = J[0][0] * e.g[0] + J[1][0] * e.g[1], r1 = J[0][1] * e.g[0] + J[1][1] * e.g[1], det = A * C - B * B;
        const du = [-(C * r0 - B * r1) / det, -(A * r1 - B * r0) / det], c = Math.min(1, 0.3 / Math.abs(du[0]), 0.05 / Math.abs(du[1]));
        const v = [u[0] + du[0] * c, u[1] + du[1] * c], x = ev(v);
        if (x.swr < e.swr) { u = v; e = x; ok = true; mu /= 5; } else mu = mu * 10 + 1e-4;
      }
      if (!ok) break;
    }
    console.log(JSON.stringify({ d, s, swr: +e.swr.toFixed(3), r: +e.z[0].toFixed(1), x: +e.z[1].toFixed(1), tap: +Math.exp(u[0]).toFixed(5), stub: +(1 + u[1]).toFixed(4) }));
  }
});
