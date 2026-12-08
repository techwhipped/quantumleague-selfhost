# Instructions for AI agents

Start with [`README.md`](README.md) (what is where) and [`SELF-HOSTING.md`](SELF-HOSTING.md) (the whole path).

## Rules

1. Never add game files or anything extracted from them to the repository or a package. Read them at runtime from the
   user's own game copy.
2. Never commit `backend/data`, `agent/data`, `client/out`, `dist`, logs or keys. Pack kits only with `setup/make-kit.py`.
3. Shell scripts keep LF line endings (`.gitattributes`); `.bat` and `.ps1` keep CRLF.
4. QLClient.dll patches are tied to game build 6540531: keep checking the bytes before patching, and log when they differ.

## Changing the code

| Part | Where | Check with |
|---|---|---|
| Backend | `backend/` | `node --test backend/test/backend.test.mjs` |
| Server machine | `agent/` | `node test/e2e.mjs casual1` (Windows), a match on a Linux box |
| Game mod | `client/` | `client\build.bat`, then `node test/e2e.mjs` |
| Launcher | `launcher/` | `dotnet build launcher -c Release` and a look at every page |
| Admin page | `backend/admin.html` | every page, signed in |
