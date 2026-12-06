#!/bin/bash
# 6-12 GHz cage (skyconecage12): searched at half scale, 3-6 GHz (physical design = this x 0.5, so the
# UT-141 feed model becomes Ø1.8 mm RG-178 and Ø1 / 1.6 mm reference wire is Ø0.5 / 0.8 mm). Seed: B44f, whose
# box-normalised profile scaled to these boxes is already SWR <= 1.4-1.54 over 3-6 GHz with Ø1 mm wire.
cd "$(dirname "$0")"
PY=${PY:-../.venv/bin/python}
PROF=g,r0u,ru,kx,ky,ht,hc,capu,gd,rl,gkx,gky,gs,shr
export OMP_NUM_THREADS=1 FAMILY=family13 SEG=2.5e-3 ABORT=50 NCAGE=16 FLO=3e9 FHI=6e9 NFREQ=12 POP=12 WORKERS=2 \
  SIGMA=0.05 SWRFLOOR=1.3 FREE=$PROF X0=best_b44f.json
export FEXTRA=2.85e9,$(python3 -c "print(','.join('%de6' % f for f in range(5500,6301,100)))")
SIZE=0.036 RWIRE=0.5e-3 HUB_R=0.003 $PY ../opt_cma.py k36 40 1 > k36.log 2>&1 &
SIZE=0.030 RWIRE=0.5e-3 HUB_R=0.003 $PY ../opt_cma.py k30 40 1 > k30.log 2>&1 &
SIZE=0.040 RWIRE=0.8e-3 HUB_R=0.0045 $PY ../opt_cma.py k40w 40 1 > k40w.log 2>&1 &
wait
echo done > runK.done
