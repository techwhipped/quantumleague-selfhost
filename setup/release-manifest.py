# Writes dist/SHA256SUMS and dist/release-manifest.json for every release file in dist/ (after make-kit.py and make-launcher.py):
#   python -I setup/release-manifest.py [version]   (default: the launcher's csproj version)
# The manifest lists each file's SHA-256, size, the source commit it was built from, and the build tools used (an inventory, not a full SBOM).
# Signing it is a separate step with the maintainer's own key (see SECURITY-DEPLOYMENT.md, "Release files"); no key is ever kept here.
# A checksum shows a file arrived unchanged. It does not show the file is safe, or that it was built from this source.
import hashlib, json, os, re, subprocess, sys, time
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, 'dist')
version = sys.argv[1] if len(sys.argv) > 1 else re.search(r'<Version>([\d.]+)', open(os.path.join(ROOT, 'launcher', 'QuantumLeagueSelfHost.csproj'), encoding='utf8').read())[1]
names = sorted(f for f in os.listdir(DIST) if re.match(rf'QuantumLeague-(SelfHost-Server|Revival)-{re.escape(version)}(-linux)?\.(zip|tar\.gz)$', f))
if not names: sys.exit('no release files in dist/')

def sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''): h.update(block)
    return h.hexdigest()

def run(*cmd):
    try: return subprocess.run(cmd, capture_output=True, text=True, cwd=ROOT).stdout.strip()
    except OSError: return ''

commit = run('git', 'rev-parse', 'HEAD'); dirty = bool(run('git', 'status', '--porcelain'))
files = [{'name': n, 'sha256': sha(os.path.join(DIST, n)), 'size': os.path.getsize(os.path.join(DIST, n))} for n in names]
csproj = open(os.path.join(ROOT, 'launcher', 'QuantumLeagueSelfHost.csproj'), encoding='utf8').read()
manifest = {
    'project': 'quantumleague-selfhost', 'built': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'commit': commit, 'uncommittedChanges': dirty,
    'files': files,
    'tools': {'dotnet': run('dotnet', '--version'), 'node': run('node', '-v'), 'python': sys.version.split()[0]},
    'launcherPackages': [{'name': n, 'version': v} for n, v in re.findall(r'<PackageReference Include="([^"]+)" Version="([^"]+)"', csproj)],
    'notIncluded': 'No game files. The backend and server machine use Node.js built-in modules only (no npm packages).',
}
with open(os.path.join(DIST, 'SHA256SUMS'), 'w', newline='\n') as f:
    for x in files: f.write(f"{x['sha256']}  {x['name']}\n")
with open(os.path.join(DIST, 'release-manifest.json'), 'w', newline='\n') as f: json.dump(manifest, f, indent=1)
if dirty: print('Warning: built from uncommitted changes: the manifest says so, and the files cannot be rebuilt from a commit.')
for x in files: print(x['sha256'], x['name'])
