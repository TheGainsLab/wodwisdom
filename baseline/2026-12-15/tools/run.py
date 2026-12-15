import json,sys,subprocess,re
ROOT='/home/user/wodwisdom'
src=open(ROOT+'/src/lib/supabase.ts').read()
URL=re.search(r"https://[a-z0-9]*\.supabase\.co",src).group(0)
ANON=re.search(r"eyJ[A-Za-z0-9_.-]*",src).group(0)
def ask(user,question,history=None,**extra):
    body={'user_id':user,'step':'chat','question':question}
    if history: body['history']=history+[{'role':'user','content':question}]
    body.update(extra)
    p=subprocess.run(['curl','-sS','-m','200','-X','POST',URL+'/functions/v1/metcon-dry-run','-H','apikey: '+ANON,'-H','Content-Type: application/json','--data-binary','@-'],input=json.dumps(body).encode(),capture_output=True)
    try: return json.loads(p.stdout.decode())
    except Exception: return {'error':p.stdout.decode()[:500]+p.stderr.decode()[:300]}
