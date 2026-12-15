import json,glob,os,difflib,re
def text(r):
    s=r.get('system')
    if isinstance(s,list): s='\n'.join(b.get('text','') if isinstance(b,dict) else str(b) for b in s)
    return s or ''
for f in sorted(glob.glob('rerun1/captures/program_day_*.json')):
    n=os.path.basename(f); A=text(json.load(open('captures/'+n))['result']); B=text(json.load(open(f))['result'])
    def split(t):
        i=t.find('[Source 1:'); 
        if i<0: return t,'',''
        # end of library: find next line that looks like a section header after last Source
        j=t.rfind('[Source ')
        m=re.search(r'\n(?=[A-Z][A-Z \'’\-]{6,}:?\n|===|---\n|USER TIER)',t[j:])
        e=j+m.start() if m else len(t)
        return t[:i],t[i:e],t[e:]
    a0,al,a1=split(A); b0,bl,b1=split(B)
    d0=[l for l in difflib.unified_diff(a0.splitlines(),b0.splitlines(),lineterm='',n=0) if l[:1] in '+-' and l[:3] not in('+++','---')]
    d1=[l for l in difflib.unified_diff(a1.splitlines(),b1.splitlines(),lineterm='',n=0) if l[:1] in '+-' and l[:3] not in('+++','---')]
    sa=re.findall(r'\[Source \d+: ([^|\]]+)',al); sb=re.findall(r'\[Source \d+: ([^|\]]+)',bl)
    print('\n==',n,'before-lib diff',len(d0),'after-lib diff',len(d1),'| lib chars',len(al),'->',len(bl),'| sources',len(sa),'->',len(sb),'same titles' if sorted(sa)==sorted(sb) else 'titles differ')
    for l in (d0+d1)[:14]: print('  ',l[:200])
