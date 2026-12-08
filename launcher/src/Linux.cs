using System.Diagnostics;
using System.Formats.Tar;
using System.Security.Cryptography;

namespace QLSelfHost;

/// <summary>Linux: the Windows game runs through Proton. umu-launcher starts Proton and gets it (GE-Proton) the first time.</summary>
public static class Linux
{
    private const string UmuUrl = "https://github.com/Open-Wine-Components/umu-launcher/releases/download/1.4.4/umu-launcher-1.4.4-zipapp.tar";
    private const string UmuSha = "eb590691841f7fad3fc3ad8fd5db4ccb87849fe7948e62b28ece7a4ee48cc851";
    private static string Home => Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    private static string Data => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "QuantumLeague-SelfHost");
    private static Process? _game;

    /// <summary>The path as the game sees it.</summary>
    public static string GamePath(string p) => "Z:" + Path.GetFullPath(p).Replace('/', '\\');

    public static IEnumerable<string> SteamFolders() => new[] { ".steam/steam", ".local/share/Steam", ".steam/root", ".var/app/com.valvesoftware.Steam/.local/share/Steam", "snap/steam/common/.local/share/Steam" }
        .Select(x => Path.Combine(Home, x)).Where(Directory.Exists);

    public static bool Running => _game is { HasExited: false };

    private static async Task<string> UmuAsync()
    {
        var own = Path.Combine(Data, "umu", "umu-run");
        foreach (var d in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(':').Append(Path.GetDirectoryName(own)!))
            if (d.Length > 0 && File.Exists(Path.Combine(d, "umu-run"))) return Path.Combine(d, "umu-run");
        try
        {
            using var http = new HttpClient { Timeout = TimeSpan.FromMinutes(2) };
            var tar = await http.GetByteArrayAsync(UmuUrl);
            if (!Convert.ToHexString(SHA256.HashData(tar)).Equals(UmuSha, StringComparison.OrdinalIgnoreCase)) throw new IOException("the download is damaged");
            using var r = new TarReader(new MemoryStream(tar));
            while (r.GetNextEntry() is { } e)
            {
                if (e.EntryType is not (TarEntryType.RegularFile or TarEntryType.V7RegularFile) || Path.GetFileName(e.Name) != "umu-run") continue;
                Directory.CreateDirectory(Path.GetDirectoryName(own)!);
                e.ExtractToFile(own + ".tmp", true);
                File.SetUnixFileMode(own + ".tmp", (UnixFileMode)0b111_101_101);
                File.Move(own + ".tmp", own, true);
                return own;
            }
            throw new IOException("umu-run is not in the download");
        }
        catch (Exception ex) { Log.Write("umu: " + ex.Message); throw new Told("Proton's starter (umu-launcher) could not be downloaded. Check your connection, or install umu-launcher from your software store, then try again."); }
    }

    /// <summary>The game itself is open (not only Proton getting ready): its own process has this player's folder in its arguments.</summary>
    private static bool GameIsUp(string dir)
    {
        foreach (var p in Directory.EnumerateDirectories("/proc"))
        {
            if (!char.IsDigit(p[6])) continue;
            try
            {
                var a = File.ReadAllText(p + "/cmdline").Split('\0');
                if (a[0].EndsWith(Game.Exe, StringComparison.OrdinalIgnoreCase) && a.Contains("-UserDir=" + dir)) return true;
            }
            catch { /* gone, or not ours */ }
        }
        return false;
    }

    /// <summary>args: QLClient.dll, the game, then its arguments (as the game sees them); userDir the same.</summary>
    public static async Task StartAsync(string starter, List<string> args, string userDir, string gameExe)
    {
        var umu = await UmuAsync();
        var prefix = Path.Combine(Data, "wine");
        Directory.CreateDirectory(prefix);
        var log = Path.Combine(Settings.Folder, "game-start.log");
        // a log file instead of pipes, and its own session: the game stays open when the launcher closes
        var psi = new ProcessStartInfo("/bin/sh") { UseShellExecute = false };
        foreach (var a in new[] { "-c", "log=$1; shift; exec setsid \"$@\" >\"$log\" 2>&1 </dev/null", "sh", log, umu, starter }.Concat(args)) psi.ArgumentList.Add(a);
        var env = psi.Environment;
        env["WINEPREFIX"] = prefix; env["GAMEID"] = "umu-default"; env["STORE"] = "none"; env["QLSTART_WAIT"] = "1";
        if (!env.ContainsKey("PROTONPATH")) env["PROTONPATH"] = "GE-Proton";
        // Proton runs in a container that sees the home folder only: the game may be on another drive
        env["PRESSURE_VESSEL_FILESYSTEMS_RW"] = string.Join(':', new[] { env.TryGetValue("PRESSURE_VESSEL_FILESYSTEMS_RW", out var had) ? had : null, GameFolder(gameExe), AppContext.BaseDirectory.TrimEnd('/') }.Where(x => !string.IsNullOrEmpty(x)));
        try { _game = Process.Start(psi)!; } catch (Exception ex) { Log.Write("umu-run: " + ex.Message); throw new Told("The game could not be started through Proton."); }
        // the first start gets Proton (about 500 MB)
        for (var till = DateTime.UtcNow.AddMinutes(30); DateTime.UtcNow < till; await Task.Delay(500))
        {
            if (GameIsUp(userDir)) return;
            if (_game.HasExited) break;
        }
        var last = "";
        try { last = File.ReadLines(log).LastOrDefault(l => l.Trim().Length > 0) ?? ""; } catch { }
        Log.Write($"the game did not start (code {(_game.HasExited ? _game.ExitCode : -1)}): {last}");
        throw new Told($"The game did not start. What went wrong is in {log}" + (last.Length is > 0 and < 160 ? $" ({last.Trim()})" : ""));
    }

    private static string GameFolder(string exe) { var d = Path.GetDirectoryName(exe)!; for (var i = 0; i < 3 && Path.GetDirectoryName(d) is { Length: > 1 } up; i++) d = up; return d; }   // ...\TimeWatch\TimeWatch\Binaries\Win64

    /// <summary>The launcher in the app menu, and invite links open it.</summary>
    public static void Register(string scheme)
    {
        var apps = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "applications");
        Directory.CreateDirectory(apps); Directory.CreateDirectory(Data);
        var icon = Path.Combine(Data, "icon.png");
        using (var src = typeof(Linux).Assembly.GetManifestResourceStream("QLSelfHost.assets.mark.png")) using (var dst = File.Create(icon)) src!.CopyTo(dst);
        var file = Path.Combine(apps, scheme + ".desktop");
        var text = $"[Desktop Entry]\nType=Application\nName=Quantum League Revival\nExec=\"{Environment.ProcessPath}\" %u\nIcon={icon}\nCategories=Game;\nStartupWMClass=QuantumLeague-SelfHost\nMimeType=x-scheme-handler/{scheme};\n";
        if (File.Exists(file) && File.ReadAllText(file) == text) return;
        File.WriteAllText(file, text);
        try { Process.Start("xdg-mime", new[] { "default", scheme + ".desktop", "x-scheme-handler/" + scheme })?.Dispose(); } catch { /* links just do not open it */ }
    }
}
