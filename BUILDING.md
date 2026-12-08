# Building

The server kit and the launcher from Releases are ready to use; build only to change them.

## QLClient.dll and QLStart.exe (`client/`)

Windows with the Visual Studio 2022 Build Tools (C++ workload): run `client\build.bat`. Output: `client\out\`.

`QLClient.dll` is loaded into the game by `QLStart.exe` (process started suspended, the DLL loaded first). It patches
the running game in memory only; the game's files are never changed. It does different things for:

- **players:** sign-in with the launcher's session, party, custom matches, names, match settings, the results screen;
- **match servers (`-QLServer`):** no local player and no screen, teams and accounts from `players.txt`, each player's
  own character, and commands from `cmd.txt`.

Every patch is tied to game build 6540531 and checks the bytes it replaces, so a different build is left alone and
logged.

## The launcher (`launcher/`)

.NET 8 SDK:

```
dotnet publish launcher -c Release -r win-x64 --self-contained -o dist/launcher
```

To pack the players' download (`dist/QuantumLeague-Revival-<version>.zip`): `python -I setup/make-launcher.py`.

It carries `client/out/QLClient.dll` and `QLStart.exe` in its `game` folder, so build `client/` first.

## The server kit

```
python -I setup/make-kit.py 2026.12.08
```

Packs `dist/QuantumLeague-SelfHost-Server-<version>.zip` from an explicit file list: backend, agent, `client/out`,
setup scripts, docs. No data, logs, keys or game files.

## Tests

```
node --test backend/test/backend.test.mjs
node test/e2e.mjs
```
