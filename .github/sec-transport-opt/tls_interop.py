"""Ordinary TCP payload interop through stock TLS peer and kTLS options.

Kernel kTLS on the CI host is not ZTE SEC emulation. Actual upgrade counters
are recorded separately so a supported software fallback is not called offload.
"""
import hashlib
import http.server
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time
import urllib.request

stock, candidate, root = [Path(s).resolve() for s in sys.argv[1:4]]
root.mkdir(parents=True, exist_ok=True)
body = bytes(range(256)) * 32768
digest = hashlib.sha256(body).hexdigest()
(root / 'payload.bin').write_bytes(body)
cert, key = root / 'cert.pem', root / 'key.pem'
subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', str(key), '-out', str(cert)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        data = self.rfile.read(int(self.headers['Content-Length']))
        reply = hashlib.sha256(data).hexdigest().encode()
        self.send_response(200)
        self.send_header('Content-Length', str(len(reply)))
        self.end_headers()
        self.wfile.write(reply)

    def log_message(self, *args):
        pass

def port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]

origin = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
threading.Thread(target=origin.serve_forever, daemon=True).start()
server_port = port()
server = {'log': {'level': 'warn'}, 'inbounds': [{'type': 'trojan', 'listen': '127.0.0.1', 'listen_port': server_port, 'users': [{'name': 'fixture', 'password': 'isolated-tls-fixture'}], 'tls': {'enabled': True, 'min_version': '1.3', 'max_version': '1.3', 'certificate_path': str(cert), 'key_path': str(key)}}], 'outbounds': [{'type': 'direct', 'tag': 'direct'}]}
(root / 'server.json').write_text(json.dumps(server))
processes, handles, results = [], [], []

def launch(binary, config, name):
    log = (root / (name + '.log')).open('wb')
    handles.append(log)
    p = subprocess.Popen([str(binary), 'run', '-c', str(config)], stdout=log, stderr=subprocess.STDOUT)
    processes.append(p)
    return p

try:
    launch(stock, root / 'server.json', 'server')
    time.sleep(.5)
    for name, tx, rx in [('normal', False, False), ('ktls-tx', True, False), ('ktls-tx-rx', True, True)]:
        socks_port, api_port = port(), port()
        options = {'enabled': True, 'server_name': 'localhost', 'certificate_path': str(cert), 'min_version': '1.3', 'max_version': '1.3', 'kernel_tx': tx, 'kernel_rx': rx}
        client = {'log': {'level': 'warn'}, 'inbounds': [{'type': 'mixed', 'listen': '127.0.0.1', 'listen_port': socks_port}], 'outbounds': [{'type': 'trojan', 'tag': 'proxy', 'server': '127.0.0.1', 'server_port': server_port, 'password': 'isolated-tls-fixture', 'tls': options}], 'route': {'final': 'proxy'}, 'experimental': {'clash_api': {'external_controller': f'127.0.0.1:{api_port}'}}}
        config = root / (name + '.json')
        config.write_text(json.dumps(client))
        p = launch(candidate, config, name)
        for _ in range(100):
            if p.poll() is not None:
                raise RuntimeError(f'{name} exited; see {name}.log')
            try:
                with socket.create_connection(('127.0.0.1', socks_port), timeout=.1):
                    break
            except OSError:
                time.sleep(.05)
        url = f'http://127.0.0.1:{origin.server_port}/payload'
        common = ['curl', '--fail', '--silent', '--show-error', '--max-time', '30', '--noproxy', '', '--socks5-hostname', f'127.0.0.1:{socks_port}']
        output = subprocess.run(common + [url], capture_output=True, check=True).stdout
        assert hashlib.sha256(output).hexdigest() == digest, name
        upload = subprocess.run(common + ['--data-binary', '@' + str(root / 'payload.bin'), url], capture_output=True, check=True).stdout.decode()
        assert upload == digest, name
        with urllib.request.urlopen(f'http://127.0.0.1:{api_port}/zxsec', timeout=3) as response:
            telemetry = json.load(response)
        results.append({'case': name, 'bytes_each_direction': len(body), 'sha256': digest, 'tls': telemetry.get('tls'), 'correctness_passed': True})
        p.terminate()
        p.wait(timeout=5)
    report = {'hardware_emulated': False, 'cases': results, 'note': 'Host kernel kTLS counters are separate from ZTE SEC evidence.'}
    (root / 'results.json').write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))
finally:
    for p in processes:
        if p.poll() is None:
            p.terminate()
            try:
                p.wait(timeout=5)
            except subprocess.TimeoutExpired:
                p.kill()
    for handle in handles:
        handle.close()
    origin.shutdown()
