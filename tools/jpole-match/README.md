# J-pole matching table

Regenerates `src/lib/antennas/jpole.data.ts`: the feed tap height and stub length that give 50 Ω for a wire
diameter and leg spacing in wavelengths. It uses the app's own MoM at the app's mesh (λ/60). Run from the repo root (about 10 s):

```bash
O=$(mktemp -d)
npx esbuild tools/jpole-match/fit.ts --bundle --platform=node --format=esm --outfile=$O/fit.mjs
for i in 0 1 2 3; do node $O/fit.mjs $i 4 > $O/$i.txt & done; wait
cat $O/?.txt | node tools/jpole-match/to-ts.mjs > $O/jpole.data.ts && cp $O/jpole.data.ts src/lib/antennas/
npx vitest run src/lib/jpole.test.ts
```

`nec_check.py cases.json` runs J-pole wires through NEC-2 (PyNEC, from the `tools/wideband-antenna` venv) at λ/40…λ/320.
NEC rejects fine meshes when the wire is too thick for the segments.

Why λ/60: the MoM's resistance falls slowly on finer meshes (50 → 42 Ω at λ/360 for the 2 m design), while NEC-2
converges to 49–55 Ω for the designs solved at λ/60. So these are the values to keep.
