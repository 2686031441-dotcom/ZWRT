import gzip,hashlib,json,os,subprocess,sys,urllib.request
from pathlib import Path
root=Path.cwd(); package=Path(__file__).resolve().parent; record=root/'build-record';runtime=root/'native-runtime';runtime.mkdir(exist_ok=True)
manifest=json.loads((package/'runtime-manifest.json').read_text())
def sha(b):return hashlib.sha256(b).hexdigest()
prefix='https://raw.githubusercontent.com/2686031441-dotcom/ZWRT/'+manifest['commit']+'/.github/sr1010-abi13-runtime/'
for f in manifest['downloads']:
 with urllib.request.urlopen(prefix+f['path'],timeout=90) as r:b=r.read()
 assert len(b)==f['bytes'] and sha(b)==f['sha256'],f['path']
 p=runtime/f['path'];p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(b)
image=gzip.decompress(b''.join((runtime/f).read_bytes() for f in manifest['kernel_parts']))
assert sha(image)=='0cdb048e36b790d305a975134a404e070f06c7a528745a6d05e3d08873533772'
(runtime/'Image').write_bytes(image)
subprocess.run(['aarch64-linux-gnu-gcc','-O2','-static','-o',str(runtime/'probe'),str(package/'probe-integration.c')],check=True)
subprocess.run(['go','run',str(package/'cache-seed.go'),str(runtime/'cache.db')],cwd=root/'prism-source',check=True)
src=gzip.decompress((runtime/'guest-base.cpio.gz').read_bytes())
for mode in ['baseline','guards']:
 new={'probe':(runtime/'probe').read_bytes(),'prism-fence':(root/'lab-artifacts/prism-abi13-lab-linux-arm64-NOT-FOR-ROUTER').read_bytes(),'lib/tun-upstream.ko':(runtime/'abi13/tun.ko').read_bytes(),'lib/issuerlab.ko':(runtime/'abi13/issuerlab.ko').read_bytes(),'lab/cache.db':(runtime/'cache.db').read_bytes()}
 new['init']=('''#!/bin/sh
set -eu
export PATH=/bin:/sbin
finish() { ret=$?; trap - EXIT; echo "SR1010_RECEIPT_LAB_EXIT=$ret"; poweroff -f; }
trap finish EXIT
mount -t proc proc /proc
mount -t devtmpfs devtmpfs /dev
for mod in nf_defrag_ipv4 nf_defrag_ipv6 nf_conntrack nf_tables nft_ct veth tun-upstream issuerlab; do /load "/lib/$mod.ko"; done
mkdir -p /tmp
/probe '''+('guards' if mode=='guards' else '')+'\n').encode()
 chunks=[]
 def emit(b):chunks.extend([b,bytes((-len(b))%4)])
 def emitfile(v,n,b):
  v[6]=len(b);v[11]=len(n);emit(b'070701'+b''.join(b'%08x'%x for x in v)+n);emit(b)
 i=0
 while src[i:i+6]==b'070701':
  v=[int(src[i+6+j:i+14+j],16) for j in range(0,104,8)];i+=110
  n=src[i:i+v[11]];i=(i+v[11]+3)&~3;b=src[i:i+v[6]];i=(i+v[6]+3)&~3;name=n[:-1].decode()
  if name=='TRAILER!!!':
   emitfile([89999,0o040700,0,0,1,0,0,0,0,0,0,0,0],b'lab\0',b'')
   for idx,(p,data) in enumerate(new.items()):emitfile([90000+idx,0o100755 if p in ('init','probe','prism-fence') else 0o100600,0,0,1,0,0,0,0,0,0,0,0],p.encode()+b'\0',data)
   emitfile(v,n,b);break
  if name in new:emitfile(v,n,new.pop(name))
  else:emitfile(v,n,b)
 else:raise ValueError('Missing cpio trailer')
 initrd=runtime/('guest-'+mode+'.cpio.gz');initrd.write_bytes(gzip.compress(b''.join(chunks),compresslevel=1,mtime=0))
 log=record/('native-'+mode+'.log')
 cmd=['qemu-system-aarch64','-machine','virt,gic-version=3','-cpu','cortex-a53','-m','384','-smp','2','-display','none','-nodefaults','-serial','stdio','-monitor','none','-nic','none','-no-reboot','-kernel',str(runtime/'Image'),'-initrd',str(initrd),'-append','console=ttyAMA0 rdinit=/init panic=1']
 with log.open('wb') as f:subprocess.run(cmd,stdout=f,stderr=subprocess.STDOUT,timeout=180,check=True)
 print(log.read_text(),flush=True)
 subprocess.run([sys.executable,str(package/'check-join.py'),str(log)],check=True)
 if mode=='guards':
  text=log.read_text()
  for m in ['MALFORMED_PATCH_400','MANUAL_SELECTION_409_UNCHANGED','PARTIAL_PATCH_409_UNCHANGED','RULE_TOGGLE_409_UNCHANGED','FULL_PUT_409','DELETE_CLEAR_409_UNCHANGED','DELAY_CLEAR_409_UNCHANGED','NATIVE_PUBLICATION_GUARDS_PASS']:
   assert text.count('ABI13_COMBINED_'+m)==1,m
 print('ABI13_COMBINED_NATIVE_RUN_PASS',mode)
(record/'native-summary.json').write_text(json.dumps({'runs':['baseline','guards'],'actual_core_ABI13_join':True,'native_publication_refusals':6,'native_kernel_tested':True,'physical_NPU_tested':False,'production_trusted_issuer':False},indent=2)+'\n')
