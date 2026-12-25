"""Собирает риг лица: base/blink/aa.png + landmarks -> src/assets/face/*"""
import cv2,numpy as np,json
from scipy.spatial import Delaunay
OUT='../src/assets/face/'
o={k:np.array(v) for k,v in json.load(open('lm.json')).items()}
B,K,A=[cv2.imread(f+'.png') for f in('base','blink','aa')];H,W=B.shape[:2]
b,k,a=[o[n][:468].copy() for n in('base','blink','aa')]
ss=lambda x,e0,e1:(lambda t:t*t*(3-2*t))(np.clip((x-e0)/(e1-e0),0,1))
# --- aa -> координаты base (снять сдвиг головы)
rig=[33,133,362,263,168,6,197,127,356,10,67,297,109,338,234,454]
M,_=cv2.estimateAffinePartial2D(a[rig],b[rig],ransacReprojThreshold=4);print(M)
A=cv2.warpAffine(A,M,(W,H),flags=cv2.INTER_CUBIC,borderMode=cv2.BORDER_REPLICATE)
a=a@M[:,:2].T+M[:,2]
# --- пары губ/век
UP=[191,80,81,82,13,312,311,310,415];LO=[95,88,178,87,14,317,402,318,324]
ULe=[246,161,160,159,158,157,173];LLe=[7,163,144,145,153,154,155]
URe=[466,388,387,386,385,384,398];LRe=[249,390,373,374,380,381,382]
g=cv2.GaussianBlur(cv2.cvtColor(B,cv2.COLOR_BGR2GRAY),(0,0),1.2).astype(float)
def seam(p):
    x,y=p;ys=np.arange(int(y)-7,int(y)+5);v=[g[yy,int(round(x))]+.6*abs(yy-y+1) for yy in ys];return np.array([x,ys[int(np.argmin(v))]+.5])
sy=[]
for u,l in zip(UP,LO): sy.append(seam((b[u]+b[l])/2))
sy=np.array(sy);sy[:,1]=np.convolve(np.pad(sy[:,1],1,mode='edge'),[.25,.5,.25],'valid')
for i,(u,l) in enumerate(zip(UP,LO)): b[u]=b[l]=sy[i]
b[78]=[371,680.5];b[308]=[556,691]
for l in LO: a[l,1]-=2.5
for U,L in((ULe,LLe),(URe,LRe)):
    for u,l in zip(U,L): k[u]=k[l]=(k[u]+k[l])/2
Mring=[78]+UP+[308]+LO[::-1]
EL=[33]+ULe+[133]+LLe[::-1];ER=[263]+URe+[362]+LRe[::-1]
# --- точки вне лица
oval=[10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109]
hull=cv2.convexHull(np.vstack([b[oval],b[oval]*0+(a-b)[oval]+b[oval]]).astype(np.float32))
gp=[]
for j,y in enumerate(np.arange(0,H+1,30)):
    for x in np.linspace(0,W,31):
        if cv2.pointPolygonTest(hull,(float(x),float(y)),True)<-13: gp.append([x,y])
gp=np.array(gp,float);n0=468
V=np.vstack([b,gp]);N=len(V)
# --- открытие рта
d=a-b
d*=ss(b[:,1],585,665)[:,None]
def spread(dl,sig):
    D=np.linalg.norm(gp[:,None]-b[None,oval],axis=2);w=np.exp(-(D/22)**1)+1e-12
    return (w@dl[oval])/w.sum(1,keepdims=True)*np.exp(-(D.min(1)/sig)**2)[:,None]
dOpen=np.vstack([d,spread(d,55)]);uA=V+dOpen
full=np.vstack([a-b,spread(a-b,55)]);uA=V+full*ss(V[:,1],560,600)[:,None]
dK=k-b
eyeW=lambda c,rx,ry:lambda P:1-ss(np.hypot((P[:,0]-c[0])/rx,(P[:,1]-c[1])/ry),.72,1.0)
wl=eyeW((373,480),80,48);wr=eyeW((582,492),76,48)
dBL=np.zeros((N,2));dBR=dBL.copy();dBL[:n0]=dK*wl(b)[:,None];dBR[:n0]=dK*wr(b)[:,None]
uK=V+np.vstack([dK*np.maximum(wl(b),wr(b))[:,None],gp*0])
# --- остальные формы: сумма гауссовых сдвигов
def G(*it):
    r=np.zeros((N,2))
    for cx,cy,sx,sy_,dx,dy in it:
        w=np.exp(-.5*(((V[:,0]-cx)/sx)**2+((V[:,1]-cy)/sy_)**2));r+=w[:,None]*[dx,dy]
    return r
inHead=np.concatenate([np.ones(n0),np.exp(-(np.linalg.norm(gp[:,None]-b[None],axis=2).min(1)/40)**2)])[:,None]
T={}
T['open']=dOpen;T['blinkL']=dBL;T['blinkR']=dBR
T['smile']=G((366,682,30,26,-12,-19),(560,692,30,26,12,-19),(318,610,38,36,-3,-11),(622,622,30,36,2,-11),(464,735,50,22,0,-3),(464,680,40,14,0,2))
T['frown']=G((370,684,24,24,1,8),(558,694,24,24,-1,8),(464,750,45,24,0,-3))
cx,cy=464,702;w=np.exp(-.5*(2*((V[:,0]-cx)/108)**4+((V[:,1]-cy)/40)**2))[:,None]
T['pucker']=w*np.c_[(V[:,0]-cx)*-.46,(V[:,1]-cy)*.10]
T['wide']=G((368,684,28,28,-10,-2),(560,693,28,28,10,-2))
lipU=np.exp(-.5*(((V[:,0]-464)/62)**2+((V[:,1]-684)/17)**2));lipL=np.exp(-.5*(((V[:,0]-464)/62)**2+((V[:,1]-722)/20)**2))
# сжать губы к линии смыкания
sm=np.interp(V[:,0],sy[:,0],sy[:,1]);T['press']=np.c_[0*sm,(sm-V[:,1])*.32*np.exp(-.5*(((V[:,0]-464)/75)**2+((V[:,1]-sm)/30)**2))]
up=np.zeros(N);up[[185,40,39,37,0,267,269,270,409]]=.8;up[[184,74,73,72,11,302,303,304,408]]=.9;up[[183,42,41,38,12,268,271,272,407]]=1;up[UP]=1
up=np.maximum(up,.8*np.exp(-.5*(((V[:,0]-464)/60)**2+((V[:,1]-668)/14)**2))*(V[:,1]<674))
T['upperLip']=np.c_[0*up,-7*up*np.exp(-.5*((V[:,0]-464)/48)**2)]
T['browUp']=G((350,405,48,30,0,-18),(600,415,42,30,0,-18),(475,350,110,40,0,-5),(366,455,34,8,0,-2),(588,466,34,8,0,-2))
T['browInner']=G((434,432,26,26,5,-11),(532,436,26,26,-5,-11),(300,425,30,24,0,3),(645,440,26,24,0,3))
T['browDown']=G((428,432,32,24,9,12),(537,438,32,24,-9,12),(350,400,40,20,0,4),(606,410,36,20,0,4))
sqz=np.zeros((N,2));lu=np.zeros((N,2))
for U,L in((ULe,LLe),(URe,LRe)):
    prof=np.array([.35,.75,1,1,1,.75,.35])
    for q,(u,l) in enumerate(zip(U,L)): sqz[l]=[0,-4.2*prof[q]];sqz[u]=[0,2*prof[q]];lu[u]=[0,-4*prof[q]];lu[l]=[0,.8*prof[q]]
sqz+=G((366,520,38,16,0,-4),(588,530,34,16,0,-4))*(np.array([0 if i in set(EL+ER) else 1 for i in range(N)])[:,None]);T['squint']=sqz
T['lidUp']=lu+G((366,446,34,9,0,-2.5),(588,457,34,9,0,-2.5))*(np.array([0 if i in set(EL+ER) else 1 for i in range(N)])[:,None])
for n in T: T[n]=T[n]*inHead if n not in('open',) else T[n]
# --- маски смешивания
rr=np.hypot((V[:,0]-464)/118,np.where(V[:,1]<745,(V[:,1]-745)/98,(V[:,1]-745)/100));wA=1-ss(rr,.9,1.32)
wK=np.maximum(wl(V),wr(V))
# --- глубина и поза
z=np.array(json.load(open('lmz.json')))[:468]*W
zo=np.array([z[oval][np.argmin(np.linalg.norm(b[oval]-p,axis=1))] for p in gp]);zc=np.concatenate([z,zo]);zc=np.where(zc>20,20+30*np.tanh((zc-20)/30),zc)
# сгладить глубину у контура лица, чтобы щека не ломалась при повороте
DD=np.linalg.norm(V[:,None]-V[None],axis=2);KK=np.exp(-(DD/34)**2);zs=(KK@zc)/KK.sum(1)
do=np.linalg.norm(V[:,None]-b[None,oval],axis=2).min(1);mixz=np.exp(-(do/45)**2);mixz[n0:]=1;zc=zc*(1-mixz)+zs*mixz
hr=np.hypot((V[:,0]-460)/330,np.where(V[:,1]<470,(V[:,1]-470)/440,(V[:,1]-470)/400));hW=1-ss(hr,.78,1.38)
hW*=1-.85*ss(V[:,1],850,1060)
hW*=ss(V[:,0],0,60)*(1-ss(V[:,0],W-60,W))*1.0
bW=ss(V[:,1],820,1010)
# --- триангуляция
P=V+dOpen
for i in range(N):  # разнести для рёбер век
    pass
tri=Delaunay(P).simplices
def orient(t,Q): return np.cross(Q[t[:,1]]-Q[t[:,0]],Q[t[:,2]]-Q[t[:,0]])
cen=P[tri].mean(1)
inp=lambda ring:np.array([cv2.pointPolygonTest(P[ring].astype(np.float32),(float(x),float(y)),False)>0 for x,y in cen])
mM,mE=inp(Mring),inp(EL)|inp(ER)
area=lambda q:abs(orient(q,P)).sum()/2
for n,m,r in(('mouth',mM,[Mring]),('eyes',mE,[EL,ER])): print(n,area(tri[m]),sum(cv2.contourArea(P[x].astype(np.float32)) for x in r))
sk=tri[~(mM|mE)]
for nm,Q in(('base',V),('blink',V+dBL+dBR),('smile',V+T['smile']),('puck+open',V+.3*T['open']+T['pucker'])):
    s0=np.sign(orient(sk,P));print(nm,'flips',(orient(sk,Q)*s0<-1).sum())
# --- пластина глаз
eye=B.copy();mask=np.zeros((H,W),np.uint8)
for r in(EL,ER): cv2.fillPoly(mask,[np.round(b[r]).astype(np.int32)],255)
mask=cv2.erode(mask,np.ones((3,3),np.uint8));ys,xs=np.mgrid[0:H,0:W]
mask&=np.roll(mask,3,axis=0)  # срезать ресницы у верхнего века
hole=cv2.dilate(mask,np.ones((25,31),np.uint8))&~mask;known=mask.copy()
for c in(468,473):
    ix,iy=o['base'][c];rad=np.mean([np.linalg.norm(o['base'][c+q]-o['base'][c]) for q in(1,3)])
    print('iris',ix,iy,rad);IR=np.hypot(xs-ix,ys-iy)<rad*1.02
    for y,x in zip(*np.where(IR&(mask==0))):
        yy,xx=int(round(2*iy-y)),x
        if mask[yy,xx]: eye[y,x]=B[yy,xx]*(np.array([.80,.92,.88])*(.5+.42*min(1,max(0,(y-(iy-rad))/(rad*.7)))) if y<iy else 1);known[y,x]=255
IRall=np.minimum(*[np.hypot(xs-o['base'][c][0],ys-o['base'][c][1]) for c in(468,473)])
for c in(468,473):  # белок под и над радужкой
    ix,iy=o['base'][c];D=np.hypot(xs-ix,ys-iy);side=(mask>0)&(D>rad*1.12)&(D<rad*1.5)&(abs(ys-iy)<12)
    col=np.percentile(B[side],85,axis=0)*np.array([.97,.99,1.05]);print('sclera',col)
    m=(hole>0)&(D>=rad*1.02)&(abs(xs-ix)<rad*1.25);f_=np.clip((D-rad*1.0)/2,0,1)[...,None]
    dark=np.array([88,92,78.])
    eye=np.where(m[...,None],(dark*(1-f_)+col*f_),eye).astype(np.uint8);known[m]=255
eye=cv2.inpaint(eye,((hole>0)&(known==0)).astype(np.uint8),5,cv2.INPAINT_TELEA)
sh=cv2.GaussianBlur((mask>0).astype(np.float32),(0,0),3)[...,None];floor=np.where((ys>np.interp(xs[0],[330,420,540,625],[480,486,494,494])[None])[...,None],.93,.74);soft=np.where(mask[...,None]>0,1,floor+(1-floor)*np.clip(sh*2,0,1));eye=(eye*soft).astype(np.uint8)
band=cv2.GaussianBlur(((cv2.dilate(mask,np.ones((5,5),np.uint8))>0)&~(cv2.erode(mask,np.ones((5,5),np.uint8))>0)).astype(np.float32),(0,0),1.2)[...,None]
eye=(eye*(1-band)+cv2.GaussianBlur(eye,(0,0),2.2)*band).astype(np.uint8)
# --- пластины рта
mx0,my0,mx1,my1=350,660,590,810
ring=a[Mring];mm=np.zeros((H,W),np.uint8);cv2.fillPoly(mm,[np.round(ring).astype(np.int32)],255);mm=cv2.erode(mm,np.ones((3,3),np.uint8))
lab=cv2.cvtColor(A,cv2.COLOR_BGR2HSV).astype(int);midy=a[13,1]+18
xsd=np.array([a[i,0] for i in[78]+UP+[308]]);ysd=np.array([a[i,1] for i in[78]+UP+[308]]);top=np.interp(xs[0],xsd,ysd)
tb=np.array([(405,684),(410,687),(416,689),(430,689.6),(433.5,693.6),(438,694.8),(457,695),(460.5,693.4),(464,695),(484,694.8),(488.5,691),(501,690.3),(506,687),(510,683)],float)@M[:,:2].T+M[:,2]
bot=np.interp(xs[0],tb[:,0],tb[:,1]);teeth=((ys<=bot[None])&(ys>=top[None]-1)&(xs>=tb[0,0])&(xs<=tb[-1,0])).astype(np.uint8)*255
low=cv2.inpaint(A,cv2.dilate(teeth,np.ones((5,5),np.uint8))|cv2.bitwise_not(mm),4,cv2.INPAINT_TELEA) if False else A.copy()
bg=np.full_like(A,(14,12,26));f=cv2.GaussianBlur((cv2.erode(mm,np.ones((3,3),np.uint8))>0).astype(np.float32),(0,0),1.5)[...,None]
td=cv2.dilate(teeth,np.ones((7,7),np.uint8));sub=np.s_[my0:my1,mx0:mx1]
low[sub]=cv2.inpaint(A[sub],td[sub],5,cv2.INPAINT_TELEA);
shade=ss(ys.astype(float),a[13,1]+2,a[13,1]+34)[...,None];lowt=low*(np.where(td[...,None]>0,.35+.65*shade,1.));low=lowt*f+bg*(1-f)
up_=A.copy();al=teeth.copy()
for x in range(395,540):
    c=np.where(teeth[:,x])[0]
    if len(c)>4:
        e=c[-1];ref=A[e-6:e-3,x-1:x+2].reshape(-1,3).mean(0)
        for y in range(e-30,e-4):
            real=y>=top[x]+2 and lab[y,x,1]<112
            if not real: up_[y,x]=np.clip(ref*(1-.45*np.clip((e-8-y)/18,0,1)),0,255)
        al[e-30:e,x]=255
al=cv2.GaussianBlur(al,(0,0),.9);print('teeth px',(teeth>0).sum())
tp=np.dstack([up_,al])
cv2.imwrite('plates.jpg',cv2.resize(np.vstack([low[sub].astype(np.uint8),(up_[sub]*(al[sub][...,None]/255.)).astype(np.uint8)]),None,fx=3,fy=3))
cv2.imwrite('eyep.jpg',cv2.resize(eye[430:540,300:660],None,fx=3,fy=3))
# --- вывод
q=[cv2.IMWRITE_JPEG_QUALITY,93]
cv2.imwrite(OUT+'base.jpg',B,q)
crop={'aa':(290,560,650,920),'blink':(280,410,670,550),'eyes':(300,430,660,540),'mouth':(mx0,my0,mx1,my1)}
for n,im in(('aa',A),('blink',K),('eyes',eye),('mouth',low.astype(np.uint8))):
    x0,y0,x1,y1=crop[n];cv2.imwrite(OUT+n+'.jpg',im[y0:y1,x0:x1],[cv2.IMWRITE_JPEG_QUALITY,95])
cv2.imwrite(OUT+'teeth.png',tp[sub])
R=lambda x,n=1:np.round(np.asarray(x,float).ravel(),n).tolist()
json.dump(dict(size=[W,H],crop=crop,count=N,pos=R(V),uvA=R(uA),uvK=R(uK),z=R(zc,0),wA=R(wA,3),wK=R(wK,3),wHead=R(hW,3),wBody=R(bW,3),
 iris=[R(o['base'][468]),R(o['base'][473])],
 targets={n:R(t,2) for n,t in T.items()},skin=sk.ravel().tolist(),eyes=tri[mE].ravel().tolist(),mouth=tri[mM].ravel().tolist()),open(OUT+'rig.json','w'),separators=(',',':'))
