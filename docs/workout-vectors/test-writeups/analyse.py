import json, glob, itertools, statistics, sys, os
build, judge = sys.argv[1], sys.argv[2]
AX=["olympic_lifting","powerlifting_strength","posterior_chain","upper_body_pressing","gymnastics_pulling","gymnastics_pressing","midline","skill_coordination","squat_cycling","aerobic_capacity","anaerobic_capacity","mixed_modal_conditioning"]
key=json.load(open(f"{build}/key.json"))
drafts={}; bad=[]
for f in sorted(glob.glob(f"{judge}/out_d*_b*.json")):
    for c,v in json.load(open(f)).items():
        if c not in key: bad.append((f,c,"unknown code")); continue
        if set(v)!=set(AX): bad.append((f,c,"keys")); continue
        s=sum(v.values())
        if abs(s-100)>0.5: bad.append((f,c,f"sum {s}")); continue
        k=key[c]; drafts.setdefault((k["workout"],k["version"]),[]).append([v[a] for a in AX])
dist=lambda a,b: sum(abs(x-y) for x,y in zip(a,b))/2
mean=lambda vs:[sum(c)/len(vs) for c in zip(*vs)]
print("files",len(glob.glob(f"{judge}/out_d*_b*.json")),"versions",len(drafts),"bad",bad)
print("drafts per version:",sorted(set(len(v) for v in drafts.values())))
res={}; allpair=[]; allnoise=[]
ws=[]
for (w,v) in drafts:
    if w not in ws: ws.append(w)
for w in ws:
    vers={v:drafts[(w,v)] for (ww,v) in drafts if ww==w}
    means={v:mean(d) for v,d in vers.items()}
    # noise: mean pairwise distance between drafts of one version
    noise={v:statistics.mean(dist(a,b) for a,b in itertools.combinations(d,2)) if len(d)>1 else None for v,d in vers.items()}
    pairs={f"{a}|{b}":dist(means[a],means[b]) for a,b in itertools.combinations(means,2)}
    centre=mean(list(means.values()))
    stray={v:dist(m,centre) for v,m in means.items()}
    res[w]={"means":{v:dict(zip(AX,[round(x,2) for x in m])) for v,m in means.items()},"noise":noise,"pairs":pairs,"stray":stray}
    allpair+=pairs.values(); allnoise+=[n for n in noise.values() if n is not None]
    print(f"\n{w}: version-to-version mean {statistics.mean(pairs.values()):.1f} max {max(pairs.values()):.1f} | draft noise {statistics.mean(n for n in noise.values() if n is not None):.1f}")
    for p,dv in sorted(pairs.items(), key=lambda x:-x[1]): print(f"   {p:28s} {dv:5.1f}")
    far=max(stray,key=stray.get); other=mean([m for v,m in means.items() if v!=far])
    diffs=sorted(((means[far][i]-other[i],AX[i]) for i in range(12)), key=lambda x:-abs(x[0]))[:3]
    print(f"   furthest from centre: {far} ({stray[far]:.1f}); vs other three: "+", ".join(f"{a} {d:+.1f}" for d,a in diffs))
print(f"\nALL: {len(allpair)} version pairs: mean {statistics.mean(allpair):.1f} median {statistics.median(allpair):.1f} max {max(allpair):.1f}; over 10: {sum(x>10 for x in allpair)}")
print(f"draft noise (same version, different drafts): mean {statistics.mean(allnoise):.1f} max {max(allnoise):.1f}")
# different workouts for scale
wm={w:mean([mean(drafts[(w,v)]) for (ww,v) in drafts if ww==w]) for w in ws}
dw=[dist(wm[a],wm[b]) for a,b in itertools.combinations(ws,2)]
print(f"different workouts: mean {statistics.mean(dw):.1f} min {min(dw):.1f} max {max(dw):.1f}")
# by version style
st={}
for w in ws:
    for v,sv in res[w]["stray"].items(): st.setdefault(v,[]).append(sv)
print("stray from workout centre by style:",{k:round(statistics.mean(v),1) for k,v in st.items()})
json.dump(res, open(f"{build}/results.json","w"), indent=1)
