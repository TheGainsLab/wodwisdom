import json,glob,os,difflib,collections
def text(r):
    s=r.get('system'); 
    if isinstance(s,list): s='\n'.join(b.get('text','') if isinstance(b,dict) else str(b) for b in s)
    return s or ''
keys=None; summary=collections.Counter(); removed=collections.Counter(); added=collections.Counter()
for f in sorted(glob.glob('rerun1/captures/*.json')):
    n=os.path.basename(f); a=json.load(open('captures/'+n))['result']; b=json.load(open(f))['result']
    if keys is None: keys=1; print('keys',sorted(a.keys()),sorted(b.keys()))
    ta,tb=text(a).splitlines(),text(b).splitlines()
    d=[l for l in difflib.unified_diff(ta,tb,lineterm='',n=0) if l[:1] in '+-' and l[:3] not in('+++','---')]
    other={k:(str(a.get(k))[:80],str(b.get(k))[:80]) for k in set(a)|set(b) if k not in('system','ran','messages') and a.get(k)!=b.get(k)}
    mm = a.get('messages')!=b.get('messages')
    print(n,'lines',len(ta),'->',len(tb),'diff',len(d),'otherkeys',list(other),'msgs differ' if mm else '')
    for l in d:
        (removed if l[0]=='-' else added)[l[1:].strip()[:230]]+=1
print('\nREMOVED');[print(c,'|',l) for l,c in removed.most_common(40)]
print('\nADDED');[print(c,'|',l) for l,c in added.most_common(40)]
