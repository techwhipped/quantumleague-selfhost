# Quantum League Revival launcher

The players' launcher (Windows and Linux; .NET 8, Avalonia). It connects to a community (and remembers the others you joined), keeps the player signed in, and starts
their own copy of Quantum League with `QLClient.dll` loaded.

## For players

1. Start **Quantum League Revival**. A community running on this PC is found by itself; otherwise type the address your
   host gave you, or open their `quantumleague-selfhost://connect/...` invite link.
2. Pick a player name. There is no password: this PC stays signed in. To use the account on another PC, get a one-time
   code under Settings.
3. The launcher finds Quantum League in your Steam libraries (or pick its TimeWatch folder). Press **PLAY**.

**Linux:** unpack it, start `QuantumLeague-Revival`, and press **PLAY**. The game runs through Proton, which the launcher
gets by itself (the first start downloads about 500 MB). Steam finds and installs Quantum League like any Windows game;
if you copied the game from a PC instead, pick its TimeWatch folder. If it says "not responding" while loading, pick Wait.

| Page | What's there |
|---|---|
| Play | The game's status and a big PLAY button; live searches per mode (click one to start the game in that mode); news |
| Matchmaking | Casual and ranked, solos and duos: start the game searching that mode |
| Custom matches | In the game: invite friends with the **+**, then open **Custom Match** |
| Leaderboard | Ranked and casual standings |
| History | Ratings, wins and losses, your last matches |
| Friends | Friends, requests, and your party |
| Social drawer (top bar) | Party, invites, friends online, who's online, links |
| Settings | Window mode, game folder, account, sign-in code, community |

**Parties:** invite online friends; the leader picks the mode in the game and everyone presses Play.

| Party | 1v1 | 2v2 | Custom Match |
|---|---|---|---|
| 2 players | You play each other | You're one team | Everyone gets a seat on Team 1 or Team 2 |
| 4 players | – | You play each other | Same |

Matches inside a party don't change ratings.

**Characters:** the one you set active in the game's Athletes menu (with its skin) is what others see in matches.

Settings and the log are in `%LOCALAPPDATA%\QuantumLeague-SelfHost`; the game's profile for each name is in
`C:\ProgramData\QuantumLeague-SelfHost\play\<name>`. On Linux both are in
`~/.local/share/QuantumLeague-SelfHost`. The game's files are never changed.

## Build

```
client\build.bat
dotnet publish launcher -c Release -r win-x64 --self-contained -o dist/launcher
dotnet publish launcher -c Release -r linux-x64 --self-contained -o dist/launcher-linux
python -I setup/make-launcher.py                      (the packages for both)
```

A second launcher on the same PC for testing (its own account): `QL_LAUNCHER_DATA=<another folder>`, or
`Player-2.bat` / `Player-3.bat` in a source checkout.
