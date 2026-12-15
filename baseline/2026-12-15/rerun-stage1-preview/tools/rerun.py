import json,sys,os,datetime,glob
sys.path.insert(0,'/tmp/claude-0/s/358955979938/scratchpad/dry')
from run import ask
plan=json.load(open('plan.json'))
OUT='rerun1'; os.makedirs(f'{OUT}/captures',exist_ok=True); os.makedirs(f'{OUT}/answers',exist_ok=True)
LOG=f'{OUT}/_log.json'; log=json.load(open(LOG)) if os.path.exists(LOG) else []
CAPC,CAPA=60-3,20   # 3 check captures already made against the preview
done={(l['kind'],l['name']) for l in log if l['ok']}
def n(kind): return sum(1 for l in log if l['kind']==kind)
for kind,src,cap in (('capture','captures',CAPC),('answer','answers',CAPA)):
    for f in sorted(glob.glob(f'{src}/[!_]*.json')):
        name=os.path.basename(f)[:-5]
        if not (name.startswith('chat_') or name.startswith('program_day_')): continue
        if (kind,name) in done: continue
        if n(kind)>=cap: print('CAP REACHED',kind); break
        c=json.load(open(f)); s=c['member']; t=datetime.datetime.now(datetime.UTC).isoformat()
        extra=dict(c['sent'])
        if kind=='capture': extra['prompt_only']=True
        r=ask(plan[s]['user'],c['question'],preview=True,**extra)
        ok=(r.get('coach_called') is False and 'system' in r) if kind=='capture' else (bool(r.get('reply')) and not r.get('errors'))
        ok=ok and r.get('ran')=='chat-preview' and r.get('saved')=='nothing'
        json.dump({'screen':c['screen'],'member':s,'question':c['question'],'sent':c['sent'],'at':t,'result':r},open(f'{OUT}/{src}/{name}.json','w'),indent=1)
        log.append({'kind':kind,'name':name,'at':t,'ok':ok,'err':None if ok else str(r)[:300]}); json.dump(log,open(LOG,'w'),indent=1)
        print(kind,name,ok,'' if ok else str(r)[:200])
print('captures',n('capture'),'answers',n('answer'))
