#!/usr/bin/env python3
"""Stock HY2 server / candidate client over loopback, with ordinary TCP payloads."""
import hashlib
import http.server
import json
import os
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

stock, candidate, work = map(lambda x: Path(x).resolve(), sys.argv[1:4])
work.mkdir(parents=True, exist_ok=True)
body = bytes(range(256)) * 8192
digest = hashlib.sha256(body).hexdigest()
(work / 'payload.bin').write_bytes(body)
cert, key = work / 'cert.pem', work / 'key.pem'
subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost','-keyout',str(key),'-out',str(cert)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.send_header('Content-Length',str(len(body))); self.end_headers(); self.wfile.write(body)
    def do_POST(self):
        data=self.rfile.read(int(self.headers['Content-Length']))
        answer=hashlib.sha256(data).hexdigest().encode()
        self.send_response(200); self.send_header('Content-Length',str(len(answer))); self.end_headers(); self.wfile.write(answer)
    def log_message(self,*args): pass

httpd=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
threading.Thread(target=httpd.serve_forever,daemon=True).start()
with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as probe:
    probe.bind(('127.0.0.1',0)); hyport=probe.getsockname()[1]

server={'log':{'level':'warn'},'inbounds':[{'type':'hysteria2','tag':'hy-in','listen':'127.0.0.1','listen_port':hyport,'users':[{'name':'fixture','password':'isolated-fixture-only'}],'tls':{'enabled':True,'certificate_path':str(cert),'key_path':str(key)}}],'outbounds':[{'type':'direct','tag':'direct'}]}
(work/'server.json').write_text(json.dumps(server))
processes=[]; handles=[]; results=[]
def launch(binary,config,name,enabled):
    env=os.environ.copy();env['SINGBOX_QUIC_SEC']=str(enabled)
    handle=(work/(name+'.log')).open('wb');handles.append(handle)
    p=subprocess.Popen([str(binary),'run','-c',str(config)],env=env,stdout=handle,stderr=subprocess.STDOUT);processes.append(p)
    return p

try:
    sp=launch(stock,work/'server.json','stock-server',0)
    time.sleep(.5)
    for name,binary,enabled in [('stock',stock,0),('candidate-off',candidate,0),('candidate-on',candidate,1)]:
        with socket.socket() as probe:
            probe.bind(('127.0.0.1',0)); port=probe.getsockname()[1]
        config={'log':{'level':'warn'},'inbounds':[{'type':'mixed','listen':'127.0.0.1','listen_port':port}], 'outbounds':[{'type':'hysteria2','tag':'hy','server':'127.0.0.1','server_port':hyport,'password':'isolated-fixture-only','tls':{'enabled':True,'server_name':'localhost','certificate_path':str(cert)}}], 'route':{'final':'hy'}}
        path=work/(name+'.json');path.write_text(json.dumps(config))
        p=launch(binary,path,name,enabled)
        for attempt in range(100):
            if p.poll() is not None: raise RuntimeError(f'{name} exited: {(work/(name+".log")).read_text()}')
            try:
                with socket.create_connection(('127.0.0.1',port),timeout=.1): break
            except OSError: time.sleep(.05)
        url=f'http://127.0.0.1:{httpd.server_port}/payload'
        common=['curl','--fail','--silent','--show-error','--max-time','20','--noproxy','','--socks5-hostname',f'127.0.0.1:{port}']
        downloaded=subprocess.run(common+[url],capture_output=True,check=True).stdout
        if hashlib.sha256(downloaded).hexdigest()!=digest: raise RuntimeError(f'{name}: download hash mismatch')
        upload=subprocess.run(common+['--data-binary','@'+str(work/'payload.bin'),url],capture_output=True,check=True).stdout.decode()
        if upload!=digest: raise RuntimeError(f'{name}: upload hash mismatch')
        results.append({'case':name,'download_bytes':len(downloaded),'download_sha256':digest,'upload_sha256':upload,'passed':True})
        p.terminate();p.wait(timeout=5)
    (work/'results.json').write_text(json.dumps({'hardware_emulated':False,'tests':results},indent=2))
    print(json.dumps({'interop_cases':len(results),'passed':all(x['passed'] for x in results),'hardware_test':False}))
finally:
    for p in processes:
        if p.poll() is None:
            p.terminate()
            try:p.wait(timeout=5)
            except subprocess.TimeoutExpired:p.kill();p.wait()
    for h in handles:h.close()
    httpd.shutdown()
