"""Generate just the public development recording on standard output."""
import math,random,struct,sys
def recording(seed):
    r=random.Random(seed)
    buf=bytearray()
    acc=[r.randint(-800,800) for _ in range(3)]
    gain=r.uniform(.9,1.1)
    freq=r.uniform(.91,1.09)
    phase=r.random()*6
    level=0
    for i in range(16384):
        if r.random()<.006: level=r.randint(-1400,1400)
        t=i*freq
        for k in range(3): acc[k]=max(-2200,min(2200,acc[k]+r.choice((-2,-1,0,0,1,2))))
        x=round(8000*gain*math.sin(phase+t/210)+2500*math.cos(t/30))+acc[0]
        y=round(3900*math.sin(t/65)+6300*math.cos(t/390))+acc[1]
        z=acc[2]+level
        a=x+r.randint(-2,2)
        b=y+r.randint(-3,3)
        c=z+r.choice((-1,0,0,0,1))
        d=(x+y)//2+r.randint(-3,3)
        e=x-y+r.randint(-4,4)
        f=z+x//3+r.choice((0,0,0,1,-1))
        g=(y+z)//4+r.randrange(-2,3)
        h=200*(level//200)+100*(x>0)+20*(y>0)+(i//128)%8
        vals=[a,b,c,d,e,f,g,h]
        if r.random()<.02: vals[r.randrange(8)]+=r.randint(-3200,3200)
        buf.extend(struct.pack('<8H',*(v+32768 for v in vals)))
    sys.stdout.buffer.write(buf)

recording(938116)
