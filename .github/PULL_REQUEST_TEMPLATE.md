## Summary

<!-- What does this change and why? One logical change per pull request.
     Link the issue it fixes: "Fixes #123". -->

## Testing

<!-- REQUIRED. How did you verify it? For example:
     - "node --test backend/test/backend.test.mjs passes"
     - "node test/e2e.mjs casual1 ranked2 passes"
     - "two launchers, party of two, 1v1 against each other on a Linux server machine"
     Pull requests without test evidence are not merged. -->

## Screenshots

<!-- For anything visible: launcher pages, the admin page, in-game UI. Delete if not relevant. -->

## AI disclosure

<!-- REQUIRED. Which AI model and version helped write this? Write "none" if none did. -->

**AI model used:**

## Checklist

- [ ] `node --test backend/test/backend.test.mjs` passes
- [ ] Builds clean (`client\build.bat`; `dotnet build launcher -c Release`)
- [ ] A real match was played with the change (match server, launcher or QLClient.dll changes)
- [ ] I compiled and ran this myself - no unchecked AI output
- [ ] Every commit is signed and shows **Verified** on GitHub ([CONTRIBUTING.md](https://github.com/techwhipped/quantumleague-selfhost/blob/master/CONTRIBUTING.md#signing-your-commits))
- [ ] No secrets, keys, game files, build output or local data (backend/data, agent/data, logs) in this pull request
- [ ] Docs updated if behaviour or setup changed
