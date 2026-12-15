import json,glob,re,os,hashlib,shutil
R='/tmp/claude-0/s/358955979938/scratchpad/baseline/'; O='baseline/2026-12-15/rerun-stage1-preview/'
for d in ('captures','answers','shared','tools'): os.makedirs(O+d,exist_ok=True)
plan=json.load(open(R+'plan.json'))
ID=re.compile(r'("identity"\s*:\s*\{\s*"name"\s*:\s*)(null|"(?:[^"\\]|\\.)*")(\s*,\s*"profile_url"\s*:\s*)(null|"(?:[^"\\]|\\.)*")(\s*,\s*"competitor_id"\s*:\s*)(null|"(?:[^"\\]|\\.)*"|\d+)')
names=set(); nscr=0
def scrub(t):
    global nscr
    def rep(m):
        global nscr; nscr+=1
        if m.group(2)!='null': names.add(json.loads(m.group(2)))
        return m.group(1)+'"[removed]"'+m.group(3)+'"[removed]"'+m.group(5)+'"[removed]"'
    t=ID.sub(rep,t)
    for s,p in plan.items(): t=t.replace(p['user'],s)
    return t
def shared(text):
    h=hashlib.sha256(text.encode()).hexdigest()[:12]; open(O+'shared/'+h+'.txt','w').write(text); return h
capat={}
for f in sorted(glob.glob(R+'rerun1/captures/*.json')):
    n=os.path.basename(f); c=json.load(open(f)); r=c['result']; sysv=r['system']; assert isinstance(sysv,list) and len(sysv)>=2
    capat[n]=c['at']
    out={'screen':c['screen'],'member':c['member'],'question':c['question'],'sent':c['sent'],'captured_at':c['at'],
         'code':'chat-preview, deployed by the owner from branch claude/one-source-lock-179736126328857 at c067fc0 (their report; the plan lines in each capture match that code)',
         'ran':r['ran'],'model':r['model'],'coach_called':r['coach_called'],'saved':r['saved'],
         'shared_instructions':shared(scrub(sysv[0])),'tools':shared(json.dumps(r['tools'],indent=1)),
         'member_and_context':[scrub(x) for x in sysv[1:]],'messages':json.loads(scrub(json.dumps(r['messages'])))}
    json.dump(out,open(O+'captures/'+n,'w'),indent=1,ensure_ascii=False)
for f in sorted(glob.glob(R+'rerun1/answers/*.json')):
    n=os.path.basename(f); c=json.load(open(f)); r=c['result']
    out={'screen':c['screen'],'member':c['member'],'question':c['question'],'sent':c['sent'],'asked_at':c['at'],'prompt_captured_at':capat.get(n),
         'ran':r['ran'],'seconds':r.get('seconds'),'saved':r['saved'],'reply':scrub(r['reply']),
         'receipt':r.get('receipt'),'changes':r.get('changes'),'cards':r.get('cards'),'errors':r.get('errors')}
    json.dump(out,open(O+'answers/'+n,'w'),indent=1,ensure_ascii=False)
for t in ('rerun.py','cmp.py','cmp2.py','store.py'): shutil.copy(R+t,O+'tools/'+t)
# checks
allt=''.join(open(p).read() for p in glob.glob(O+'**/*',recursive=True) if os.path.isfile(p))
emails=set(re.findall(r'[\w.+-]+@[\w-]+\.[\w.-]+',allt))
print('identity blocks scrubbed',nscr,'| distinct names seen',len(names))
print('identity blocks left unscrubbed',len(re.findall(r'"identity"',allt))-allt.count('"identity":{"name":"[removed]"'))
print('full account IDs left',sum(allt.count(p['user']) for p in plan.values()))
print('names left (full)',sum(allt.count(x) for x in names),'| name parts left',{len(w):allt.lower().count(w.lower()) for x in names for w in x.split() if len(w)>3}.values())
print('profile links left',len(re.findall(r'games\.crossfit\.com/athlete',allt)))
print('email-shaped strings',len(emails),sorted(e.split('@')[1] for e in emails))
print('uuids left',len(set(re.findall(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',allt))))
print({d:len(os.listdir(O+d)) for d in ('captures','answers','shared','tools')})
