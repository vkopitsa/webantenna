# NEC-2 (PyNEC) check of J-pole wires: nec_check.py cases.json, cases = [{dl, sl, f, w: [[a, b, r], ...]}] with the feed on wire 6
import json,sys,math
from PyNEC import nec_context
for c in json.load(open(sys.argv[1])):
    lam=299792458/c['f']; res=[]
    for per in (40,80,160,320):
      try:
          n=nec_context(); g=n.get_geometry(); L=lam/per; ftag=None
          for i,(a,b,r) in enumerate(c['w']):
              l=math.dist(a,b); ns=max(1,round(l/L))
              if i==5: ns=max(3,ns|1); mid=ns//2+1
              g.wire(i+1,ns,*a,*b,r,1,1)
          n.geometry_complete(0); n.gn_card(-1,0,0,0,0,0,0,0)
          n.ex_card(0,6,mid,0,1,0,0,0,0,0); n.fr_card(0,1,c['f']/1e6,0)
          n.xq_card(0); z=n.get_input_parameters(0).get_impedance()[0]; res.append(f"{per}: {z.real:.1f}{z.imag:+.1f}j")
      except RuntimeError: res.append(f"{per}: rejected (wire too thick for the segments)")
    print(c['dl'],c['sl'],'  '.join(res))
