# Builds and packs the players' launcher: python -I setup/make-launcher.py   (client/build.bat first; version from the csproj)
# dist/QuantumLeague-Revival-<version>.zip (Windows) and -linux.tar.gz: one exe, its game folder (QLClient.dll, QLStart.exe) and the license. Never any game file.
import io, os, re, shutil, subprocess, sys, tarfile, zipfile
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
version = re.search(r'<Version>([\d.]+)', open(os.path.join(ROOT, 'launcher', 'QuantumLeagueSelfHost.csproj'), encoding='utf8').read())[1]
top = 'QuantumLeague-Revival/'
for rid, exe in (('win-x64', '.exe'), ('linux-x64', '')):
    build = os.path.join(ROOT, 'dist', 'launcher-release-' + rid)
    shutil.rmtree(build, ignore_errors=True)
    subprocess.run(['dotnet', 'publish', os.path.join(ROOT, 'launcher'), '-c', 'Release', '-r', rid, '--self-contained', '-o', build, '-v', 'q'], check=True)
    left = [f for f in os.listdir(build) if f not in ('QuantumLeague-SelfHost' + exe, 'game')]
    if left: sys.exit(f'files outside the single program: {left}')
    files = {'QuantumLeague-Revival' + exe: os.path.join(build, 'QuantumLeague-SelfHost' + exe)}
    for f in ('QLClient.dll', 'QLStart.exe'): files['game/' + f] = os.path.join(build, 'game', f)
    for f in ('LICENSE', 'CREDITS.md'): files[f] = os.path.join(ROOT, f)
    files['README.md'] = os.path.join(ROOT, 'launcher', 'README.md')
    out = os.path.join(ROOT, 'dist', f'QuantumLeague-Revival-{version}' + ('.zip' if exe else '-linux.tar.gz'))
    if exe:
        with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
            for name, src in files.items(): z.write(src, top + name)
    else:
        with tarfile.open(out, 'w:gz') as t:
            for name, src in files.items():
                with open(src, 'rb') as f: data = f.read()
                e = tarfile.TarInfo(top + name); e.size = len(data); e.mode = 0o755 if name == 'QuantumLeague-Revival' else 0o644; e.mtime = int(os.path.getmtime(src))
                t.addfile(e, io.BytesIO(data))
    print(out, os.path.getsize(out) // 1048576, 'MB')
