#!/bin/sh
# App tables of design K15 (6-12 GHz, runK2.sh / k30w): the search ran at half scale (3-6 GHz, Ø30 mm box), so the
# tables are at that reference scale (fLo 3 GHz) and the app scales them by 0.5 for a 6 GHz start: the reference
# wire Ø1.6 mm is Ø0.8 mm in the hand, Ø2.0 mm reference is Ø1.0 mm. No Ø1.0 (0.5 mm physical) variant: its 3 mm
# hub's ground spokes next to the 1.79 mm bare jacket make PyNEC's geometry_complete fail at every cable length
# (also with the jacket at 1.6 mm and the spokes split), so the bare tables can't be made.
# Base grid + bare-cable tables, per wire diameter. Resumable. No EXT_TOP extension: above 2.2 f_lo the bare cable's
# segments (lambda / 20) get shorter than the jacket radius and PyNEC fails, so the tables end at 1.1 f_hi (13.2 GHz).
# Then: cp wires/app_K15_d1.6.json app_K15.json; to_ts.py --entry app_K15.json >> skycone.data.ts;
# add_bare.py skycone.data.ts SKYCONE_K15=wires/bare_K15_d1.6.json; ONLY=K15 to_ts.py --add-wires wires skycone.data.ts.
PY=${PY:-python}
cd "$(dirname "$0")/.." || exit 1
mkdir -p wires
export NCAGE=16 OMP_NUM_THREADS=1
seg() { case $1 in 1.6) echo 2e-3;; *) echo 2.5e-3;; esac; }   # >= 2.5 radii, <= lambda / 18 at 6.6 GHz
DS="1.6 2.0"
for d in $DS; do
  E="RWIRE=$($PY -c "print($d*1e-3/2)") HUB_R=$($PY -c "from wire_variant import hub_for; print(hub_for($d*1e-3))") SEG=$(seg $d)"
  [ -s wires/app_K15_d$d.json ] || ( export $E; $PY export_shaped_table.py designs/K15.json 3e9 6e9 64 wires/app_K15_d$d.json > wires/app_K15_d$d.log 2>&1 ) &
done
wait
for d in $DS; do
  E="RWIRE=$($PY -c "print($d*1e-3/2)") HUB_R=$($PY -c "from wire_variant import hub_for; print(hub_for($d*1e-3))") SEG=$(seg $d)"
  [ -s wires/bare_K15_d$d.json ] || ( export $E; $PY export_bare_table.py cage - designs/K15.json 3e9 6e9 64 wires/bare_K15_d$d.json > wires/bare_K15_d$d.log 2>&1 )
done
echo done > wires/done_K15
