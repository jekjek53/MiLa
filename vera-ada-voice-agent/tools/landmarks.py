import cv2,numpy as np,urllib.request,os,json
import mediapipe as mp
from mediapipe.tasks import python as P
from mediapipe.tasks.python import vision as V
if not os.path.exists('/tmp/f.task'):
    urllib.request.urlretrieve('https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task','/tmp/f.task')
d=V.FaceLandmarker.create_from_options(V.FaceLandmarkerOptions(base_options=P.BaseOptions(model_asset_path='/tmp/f.task')))
o={}
for n in['base','blink','aa']:
    im=cv2.imread(n+'.png');h,w=im.shape[:2]
    r=d.detect(mp.Image(image_format=mp.ImageFormat.SRGB,data=cv2.cvtColor(im,cv2.COLOR_BGR2RGB)))
    l=np.array([[p.x*w,p.y*h] for p in r.face_landmarks[0]]);o[n]=l.tolist();Z=[p.z for p in r.face_landmarks[0]] if n=='base' else Z;print(n,w,h,len(l))
b=np.array(o['base'])
names=dict(irisL=468,irisR=473,LeyeOut=33,LeyeIn=133,LeyeTop=159,LeyeBot=145,ReyeIn=362,ReyeOut=263,ReyeTop=386,ReyeBot=374,mouthL=61,mouthR=291,upLipTop=0,upLipIn=13,loLipIn=14,loLipBot=17,chin=152,nose=1,LbrowIn=55,LbrowMid=105,LbrowOut=46,RbrowIn=285,RbrowMid=334,RbrowOut=276,Lface=234,Rface=454,top=10)
for k,i in names.items(): print(k,*[np.round(np.array(o[n])[i]).astype(int).tolist() for n in o])
json.dump(o,open('lm.json','w'));json.dump(Z,open('lmz.json','w'))
B=cv2.imread('base.png').astype(np.float32)
for n in['blink','aa']:
    I=cv2.imread(n+'.png').astype(np.float32);print(n,abs(I-B).mean());cv2.imwrite(n+'_diff.png',np.clip(abs(I-B)*4,0,255))
cv2.imwrite('sheet.jpg',cv2.resize(np.hstack([cv2.imread(f+'.png') for f in['base','blink','aa','blink_diff','aa_diff']]),None,fx=.45,fy=.45))
