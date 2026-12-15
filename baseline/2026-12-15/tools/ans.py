import json,sys,os,datetime
sys.path.insert(0,'/tmp/claude-0/s/358955979938/scratchpad/dry')
from run import ask
plan=json.load(open('plan.json'))
os.makedirs('answers',exist_ok=True)
LOG='answers/_log.json'; log=json.load(open(LOG)) if os.path.exists(LOG) else []
CAP=20
jobs=[('chat_numbers',s) for s in '3e5ecee8 00084e78 96d5598f 9a3eaf8a'.split()]+[('chat_plan',s) for s in 'f79f18d3 ef69bdb8 2e37970d'.split()]+[('chat_track','937c104f')]+[('engine_day',s) for s in '3e5ecee8 4aaa05b5 937c104f 977d7043 ee2a243a'.split()]+[('program_day',s) for s in '00084e78 fe5cae7a f8d18b00'.split()]
done={(l['screen'],l['member']) for l in log if l['ok']}
for sc,s in jobs:
    if (sc,s) in done: continue
    if len(log)>=CAP: print('CAP REACHED'); break
    c=json.load(open(f'captures/{sc}_{s}.json'))
    t=datetime.datetime.now(datetime.UTC).isoformat()
    r=ask(plan[s]['user'],c['question'],**c['sent'])
    ok=bool(r.get('reply')) and not r.get('errors') and r.get('saved')=='nothing'
    json.dump({'screen':sc,'member':s,'question':c['question'],'sent':c['sent'],'at':t,'prompt_captured_at':c['at'],'result':r},open(f'answers/{sc}_{s}.json','w'),indent=1)
    log.append({'screen':sc,'member':s,'at':t,'ok':ok,'seconds':r.get('seconds'),'saved':r.get('saved'),'err':None if ok else str(r)[:300]})
    json.dump(log,open(LOG,'w'),indent=1)
    print(sc,s,ok,r.get('seconds'),'|',(r.get('reply') or str(r))[:160].replace('\n',' '))
print('answer calls so far',len(log))
