# Packs the server kit (Windows and Linux in one zip): python -I setup/make-kit.py   (version from the launcher's csproj)
# An explicit file list: no data folders, no logs, no keys, never any game file.
import os, re, sys, time, zipfile
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
version = sys.argv[1] if len(sys.argv) > 1 else re.search(r'<Version>([\d.]+)', open(os.path.join(ROOT, 'launcher', 'QuantumLeagueSelfHost.csproj'), encoding='utf8').read())[1]
FILES = [
    'README.md', 'SELF-HOSTING.md', 'NOT-INCLUDED.md', 'SECURITY.md', 'CREDITS.md', 'LICENSE', 'Install.bat', 'Install-Server.bat', 'Start.bat', 'Stop.bat',
    'setup/install.ps1', 'setup/run.ps1', 'setup/node.ps1', 'setup/runtime.ps1', 'setup/install-linux.sh', 'setup/start.sh', 'setup/stop.sh',
    'backend/server.mjs', 'backend/setup.mjs', 'backend/admin.html', 'backend/make-catalog.mjs',
    'backend/src/store.mjs', 'backend/src/matches.mjs', 'backend/src/game.mjs', 'backend/src/api.mjs', 'backend/src/security.mjs', 'backend/enroll.mjs', 'SECURITY-DEPLOYMENT.md',
    'backend/public/logo.png', 'backend/public/banner.png', 'backend/public/hero.png', 'backend/public/mark.png',
    'agent/agent.mjs', 'agent/platform.mjs', 'agent/match-log.mjs',
]
BINARIES = {'client/QLClient.dll': 'client/out/QLClient.dll', 'client/QLStart.exe': 'client/out/QLStart.exe'}
out = os.path.join(ROOT, 'dist', f'QuantumLeague-SelfHost-Server-{version}.zip')
os.makedirs(os.path.dirname(out), exist_ok=True)
top = f'QuantumLeague-SelfHost-Server-{version}/'
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for rel in FILES + list(BINARIES):
        src = os.path.join(ROOT, BINARIES.get(rel, rel))
        if not os.path.exists(src): sys.exit(f'missing: {rel}')
        data = open(src, 'rb').read()
        if rel.endswith('.sh'): data = data.replace(b'\r\n', b'\n')   # Linux shells choke on CR
        info = zipfile.ZipInfo(top + rel, time.localtime()[:6])
        info.external_attr = ((0o755 if rel.endswith('.sh') else 0o644) | 0o100000) << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        info.create_system = 3   # Unix, so unzip keeps the modes (scripts stay executable)
        z.writestr(info, data)
print(out, os.path.getsize(out) // 1024, 'KB')
