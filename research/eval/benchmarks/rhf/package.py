"""Bundle only the files needed to audit and reproduce the scores."""
import hashlib
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

src=Path(__file__).resolve().parent
root=src.parents[3]
base=root/'research/eval/results/engines'
previous=root/'research/eval/results/rhf'
out=root/'research/eval/results/rhf-v2'
path=out.parent/'ontolab-rhf-v2-benchmark.zip'
files=list(src.glob('*'))+list(out.glob('*.json'))+list(out.glob('*.csv'))+[out/'README.md',root/'server/services/rhf.ts']
files.extend(previous.glob('rhf-*.json'))
files.append(previous/'scores.csv')
files.extend(out.glob('*.stage'))
revised=out.parent/'rhf-revised'
for pattern in ['*.stage','*.json','*.csv']:
    files.extend(revised.glob(pattern))
for pattern in ['direct-*.json','autore-*.json','inputs.json','schema.json','seven.json','confirmation.json',
                'scores.csv','usage-audit.json','scorer/*.py','reference/test.json','base.txt','source-sha256.txt']:
    files.extend(base.glob(pattern))
with zipfile.ZipFile(path,'w',compression=zipfile.ZIP_DEFLATED) as z:
    digests=[]
    for p in sorted(files):
        if p.is_dir():
            continue
        data=p.read_bytes()
        assert str(Path.home()).encode() not in data
        rel=p.relative_to(root).as_posix()
        z.writestr(rel,data)
        digests.append(hashlib.sha256(data).hexdigest()+'  '+rel)
    z.writestr('SHA256SUMS','\n'.join(digests)+'\n')
with tempfile.TemporaryDirectory() as tmp:
    with zipfile.ZipFile(path) as z:
        assert z.testzip() is None
        z.extractall(tmp)
    for run in ['rhf-v2','rhf-revised']:
        subprocess.run([sys.executable,'-B','research/eval/benchmarks/rhf/score.py','research/eval/results/engines','research/eval/results/'+run,'research/eval/results/rhf'],
                   cwd=tmp,check=True,stdout=subprocess.DEVNULL)
    subprocess.run(['sha256sum','-c','SHA256SUMS','--quiet'],cwd=tmp,check=True)
print(len(digests),'files verified after independent replay')
