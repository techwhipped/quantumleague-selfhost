# Not included

| What | Why | What to do instead |
|---|---|---|
| Game files (executables, paks, art) | They belong to the game's owner. | Every player and every server machine uses **their own copy** from Steam. Never commit or ship them. The list of athletes, outfits and weapons is read from the host's copy at install (`backend/make-catalog.mjs`). |
| Steam features (the game's friend list, Steam invites, Steam sign-in) | Players run the game without Steam so several accounts and servers can run on one machine. | Friends, parties and sign-in are in the launcher. |
| Anti-cheat | Publishing it would make it useless. | Add your own server-side checks; ban from the admin page. |
| Keys and secrets | Every community makes its own: the admin account, the server machine key and players' sessions are created on first run. | Never commit `backend/data` or `agent/data`. |
