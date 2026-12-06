#!/bin/bash
# runK.sh's three boxes all reached the 1.3 floor (k40w: Ø0.8 mm physical wire at Ø20 mm, SWR <= 1.24), so: how small
# can the Ø0.8 mm cage go? Seed: best_k40w (box-normalised, so it scales to each box).
cd "$(dirname "$0")"
PY=${PY:-../.venv/bin/python}
PROF=g,r0u,ru,kx,ky,ht,hc,capu,gd,rl,gkx,gky,gs,shr
export OMP_NUM_THREADS=1 FAMILY=family13 SEG=2.5e-3 ABORT=50 NCAGE=16 FLO=3e9 FHI=6e9 NFREQ=12 POP=12 WORKERS=4 \
  SIGMA=0.08 SWRFLOOR=1.3 FREE=$PROF X0=best_k40w.json RWIRE=0.8e-3 HUB_R=0.0045
export FEXTRA=2.85e9,$(python3 -c "print(','.join('%de6' % f for f in range(5500,6301,100)))")
SIZE=0.030 $PY ../opt_cma.py k30w 30 1 > k30w.log 2>&1 &
SIZE=0.024 $PY ../opt_cma.py k24w 30 1 > k24w.log 2>&1 &
wait
echo done > runK2.done
