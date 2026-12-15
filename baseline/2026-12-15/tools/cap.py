import json,sys,os,time,datetime
sys.path.insert(0,'/tmp/claude-0/s/358955979938/scratchpad/dry')
from run import ask, URL, ANON
import subprocess
plan=json.load(open('plan.json'))
os.makedirs('captures',exist_ok=True)
LOG='captures/_log.json'
log=json.load(open(LOG)) if os.path.exists(LOG) else []
CAP=60
Q_NUM="What are my current numbers?"; Q_PLAN="What does my plan include and how many questions do I have left?"; Q_TRACK="Which Engine track am I on and what day is next?"
Q_PACE="What pace should I hold today?"; Q_WT="What weight should I use for today's strength?"
jobs=[]
for s,e in plan.items(): jobs.append(('chat_numbers',s,Q_NUM,{}))
for s in ('f79f18d3','ef69bdb8','2e37970d'): jobs.append(('chat_plan',s,Q_PLAN,{}))
jobs.append(('chat_track','937c104f',Q_TRACK,{}))
for s,e in plan.items():
    if 'engine' in e:
        x={'engine_day':e['engine']['day']}
        if e['engine']['modality']: x['engine_modality']=e['engine']['modality']; x['engine_units']=e['engine']['units']
        jobs.append(('engine_day',s,Q_PACE,x))
for s,e in plan.items():
    if e.get('program'): jobs.append(('program_day',s,Q_WT,{'workout_id':e['program']['next']['id']}))
for s in "f6c5672b 741bf770 00084e78 fe5cae7a f8d18b00 ef69bdb8 47ecf343".split(): jobs.append(('review',s,None,{}))
only=sys.argv[1:] 
done={(l['screen'],l['member']) for l in log if l['ok']}
for screen,s,qn,extra in jobs:
    if only and f'{screen}:{s}' not in only and only!=['all']: continue
    if (screen,s) in done: continue
    if len(log)>=CAP: print('CAP REACHED'); break
    u=plan[s]['user']; t=datetime.datetime.utcnow().isoformat()+'Z'
    if screen=='review':
        p=subprocess.run(['curl','-sS','-m','90','-X','POST',URL+'/functions/v1/metcon-dry-run','-H','apikey: '+ANON,'-H','Content-Type: application/json','--data-binary',json.dumps({'user_id':u,'step':'review'})],capture_output=True)
        try: r=json.loads(p.stdout.decode())
        except Exception: r={'error':p.stdout.decode()[:400]}
        ok='member_text' in r
    else:
        r=ask(u,qn,prompt_only=True,**extra); ok=r.get('coach_called') is False and 'system' in r
    json.dump({'screen':screen,'member':s,'question':qn,'sent':extra,'at':t,'result':r},open(f'captures/{screen}_{s}.json','w'),indent=1)
    size=len(json.dumps(r.get('system',r.get('member_text',''))))
    log.append({'screen':screen,'member':s,'at':t,'ok':ok,'model':r.get('model'),'chars':size,'err':None if ok else str(r)[:300]})
    json.dump(log,open(LOG,'w'),indent=1)
    print(screen,s,ok,r.get('model'),size, '' if ok else str(r)[:300])
print('calls so far',len(log))
