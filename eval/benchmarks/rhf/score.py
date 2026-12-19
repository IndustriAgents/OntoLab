"""Offline replay of the three paired workflows using the frozen source-alias scorer."""
import csv
import hashlib
import json
from collections import Counter
from pathlib import Path
import random
import sys

base, out = map(Path, sys.argv[1:3])
previous = Path(sys.argv[3]) if len(sys.argv)>3 else None
sys.path.insert(0, str(base/'scorer'))
from redocred import fact_sets, HASHES

def load(folder,name):
    return json.loads((folder/(name+'.json')).read_text())

def save(name,rows):
    with (out/(name+'.csv')).open('w',newline='') as f:
        writer=csv.DictWriter(f, fieldnames=rows[0])
        writer.writeheader()
        writer.writerows(rows)

def metrics(h,p,g):
    return dict(hits=h,predicted=p,gold=g,precision=round(100*h/max(1,p),2),
                recall=round(100*h/max(1,g),2),F1=round(200*h/max(1,p+g),2))

def triples(graph):
    nodes={n['id']:n for n in graph['individuals']}
    assert len(nodes)==len(graph['individuals'])
    for n in nodes.values():
        for p in n.get('objectProperties',[])+n.get('dataProperties',[]):
            v=p['value'] if 'value' in p else nodes[p['targetId']]['label']
            yield n.get('label',n['id']),mapping[p['propUri'].split('#')[-1]],v

for name,digest in [('reference/test',HASHES['test']),
                    ('inputs','054277441bdfa89de59d1d99bc9450d8f2cb8fcb49e1e1347ec41390b7356eba'),
                    ('schema','6c76a803ffdae05818202c7d3de43b19f48fae64ba09f051e9bfa9ab2fa949a9')]:
    assert hashlib.sha256((base/(name+'.json')).read_bytes()).hexdigest()==digest
schema=load(base,'schema')
props=schema['props']
mapping={v:k for k,v in props.items()}
panels={p:load(base,p)['sample'] for p in ['seven','confirmation']}
panels['pooled']=panels['seven']+panels['confirmation']
assert len(set(panels['pooled']))==len(panels['pooled'])==20
docs=load(base,'reference/test')
inputs=load(base,'inputs')
with (base/'scores.csv').open() as f:
    controls={(r['panel'],r['method']):r for r in csv.DictReader(f)}

methods=['direct','autore','rhf']
if previous:
    with (previous/'scores.csv').open() as f:
        controls.update({(r['panel'],'previous'):{**r,'method':'previous'} for r in csv.DictReader(f) if r['method']=='rhf'})
    methods.insert(2,'previous')
selection=[]
pid_by_key={'P'+str(idx):mapping[p['uri'].split('#')[-1]] for idx,p in enumerate(schema['tbox']['objectProps']+schema['tbox']['dataProps'])}
records,stages,summary,properties,paired=[],[],[],[],[]
counts={}
facts={}
for i in panels['pooled']:
    doc=docs[int(i)]
    text=inputs[int(i)]['text']
    assert text=='\n\n'.join(' '.join(t) for t in doc['sents'])
    for m in methods:
        x=load(previous,f'rhf-{i}') if m=='previous' else load(out if m=='rhf' else base,f'{m}-{i}')
        assert x['mode']==('rhf' if m=='previous' else m) and x['id']==i and i in panels[x['panel']]
        assert x['doc_sha256']==hashlib.sha256(text.encode()).hexdigest()
        if m in ('rhf','previous'):
            assert x['config']==schema['ctx']
            assert 1<=len(x['calls'])<=3
            assert [c['stage'] for c in x['calls']]==['rhf_relations','rhf_subjects','rhf_facts'][:len(x['calls'])]
        usage=Counter()
        for c in x['calls']:
            usage.update(c['usage'])
            stages.append(dict(id=i,method=m,stage=c['stage'],input=c['usage']['input_tokens'],output=c['usage']['output_tokens']))
        assert all(usage[k]==x['result']['usage'][k] for k in ['input_tokens','output_tokens'])
        pred,gold=fact_sets(doc,list(triples(x['result']['abox'])),'source')
        gold={f for f in gold if f[1] in props}
        if previous and m=='rhf':
            checkpoints={}
            for call in x['calls']:
                path=out/f"rhf-{i}.json.{call['stage']}.stage"
                stage=json.loads(path.read_text())['result']
                assert stage['usage']==call['usage']
                checkpoints[call['stage']]=stage['data']['rows']
            initial={pid_by_key[k] for k in checkpoints['rhf_relations']}
            proposed={pid_by_key[k] for row in checkpoints['rhf_subjects'] for k in row['properties']}
            matches=pred&gold
            assert all(t[1] in proposed for t in pred)
            selection.append(dict(id=i,title=doc['title'],gold=len(gold),initial_properties=len(initial),
                proposed_properties=len(proposed),added_properties=len(proposed-initial),
                eligible_first=sum(t[1] in initial for t in gold),
                eligible_subjects=sum(t[1] in proposed for t in gold),
                recovered_hits=sum(t[1] not in initial for t in matches),
                hits=len(matches),empty=int(not pred),notes=' '.join(x['result']['notes'])))
        facts[m,i]=pred,gold
        counts[m,i]=len(pred&gold),len(pred),len(gold)
        records.append(dict(id=i,title=doc['title'],method=m,**metrics(*counts[m,i]),calls=len(x['calls']),
                            input=usage['input_tokens'],output=usage['output_tokens'],cached_reported=usage['cache_read_input_tokens'],
                            tokens=usage['input_tokens']+usage['output_tokens']))

def totals(m,ids):
    return tuple(map(sum,zip(*(counts[m,i] for i in ids))))

def f1(m,ids):
    h,p,g=totals(m,ids)
    return 200*h/(p+g)

for panel,ids in panels.items():
    for m in methods:
        rows=[r for r in records if r['method']==m and r['id'] in ids]
        result=dict(panel=panel,method=m,n=len(ids),**metrics(*totals(m,ids)))
        for k in ['calls','input','output','cached_reported','tokens']:
            result[k]=sum(r[k] for r in rows)
        if m!='rhf':
            assert all(str(v)==controls[panel,m][k] for k,v in result.items())
        summary.append(result)
        print(*result.values())
        for pid,label in props.items():
            p,g=({(i,t) for i in ids for t in facts[m,i][j] if t[1]==pid} for j in [0,1])
            properties.append(dict(panel=panel,method=m,property=label,**metrics(len(p&g),len(p),len(g))))
    for m in methods[:-1]:
        rng=random.Random(72)
        dist=sorted(f1('rhf',sample)-f1(m,sample) for sample in (rng.choices(ids,k=len(ids)) for _ in range(10000)))
        paired.append(dict(panel=panel,baseline=m,F1_delta=round(f1('rhf',ids)-f1(m,ids),2),
                           low=round(dist[249],2),high=round(dist[9749],2)))
for name,rows in [('scores',summary),('documents',records),('stages',stages),('properties',properties),('paired',paired)]:
    save(name,rows)

if selection: save('selection',selection)
