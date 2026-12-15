import subprocess,json
def q(s):
    r=json.loads(subprocess.run(['scripts/db-query.sh',s],capture_output=True,text=True).stdout)
    if isinstance(r,dict): raise SystemExit(str(r)+' '+s)
    return r
SHORT="3e5ecee8 4aaa05b5 ae77df7e 977d7043 8819c441 ee2a243a 96d5598f 937c104f f6c5672b 741bf770 00084e78 fe5cae7a f8d18b00 47ecf343 f79f18d3 ef69bdb8 2e37970d 9a3eaf8a".split()
ENGINE="3e5ecee8 4aaa05b5 ae77df7e 977d7043 8819c441 ee2a243a 96d5598f 937c104f f6c5672b 741bf770 f79f18d3".split()
PROG="f6c5672b 741bf770 00084e78 fe5cae7a f8d18b00 ef69bdb8".split()
profs=q('athlete_profiles?select=user_id,engine_current_day,engine_program_version,updated_at&limit=1000')
full={}
for s in SHORT:
    m=[p for p in profs if p['user_id'].startswith(s)]
    assert len(m)==1,(s,len(m)); full[s]=m[0]
plan={}
for s in SHORT:
    p=full[s]; u=p['user_id']; e={'user':u,'profile_updated_at':p['updated_at']}
    if s in ENGINE:
        last=q(f'engine_workout_sessions?select=modality,units,date,sequence_position&user_id=eq.{u}&order=created_at.desc&limit=1')
        e['engine']={'day':p['engine_current_day'],'version':p['engine_program_version'],'modality':last[0]['modality'] if last else None,'units':last[0]['units'] if last else None,'last_session':last[0] if last else None}
    if s in PROG:
        progs=q(f'programs?select=*&user_id=eq.{u}&order=created_at.desc')
        e['programs']=[{k:pp.get(k) for k in ('id','name','created_at','committed','archived_at','is_ongoing','source')} for pp in progs]
        if progs:
            pid=progs[0]['id']
            days=q(f'program_workouts?select=id,month_number,week_num,day_num,sort_order,status,day_type&program_id=eq.{pid}&order=month_number,week_num,day_num,sort_order&limit=1000')
            logs={l['source_id'] for l in q(f'workout_logs?select=source_id&user_id=eq.{u}&limit=1000')}
            nxt=[d for d in days if d['status']=='written' and d['id'] not in logs]
            e['program']={'id':pid,'days':len(days),'written':sum(d['status']=='written' for d in days),'logged':sum(d['id'] in logs for d in days),'next':nxt[0] if nxt else None}
    plan[s]=e
json.dump(plan,open('/tmp/claude-0/s/358955979938/scratchpad/baseline/plan.json','w'),indent=1)
for s,e in plan.items():
    print(s, e.get('engine') and {k:e['engine'][k] for k in ('day','version','modality','units')}, e.get('program'), [ (x['name'],x.get('archived_at')) for x in e.get('programs',[])])
