using System.Diagnostics;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace QLSelfHost;

/// <summary>The launcher's own settings. The sign-in is encrypted for this Windows user; on Linux only this user can read the file.</summary>
public sealed class Settings
{
    public string Address { get; set; } = "";
    public string Community { get; set; } = "";
    public string Name { get; set; } = "";
    public string SignIn { get; set; } = "";
    public string GameExe { get; set; } = "";
    public bool Windowed { get; set; }
    /// <summary>The friends and party drawer is open.</summary>
    public bool Social { get; set; }

    /// <summary>A second folder (QL_LAUNCHER_DATA) = a second player on the same PC, for testing.</summary>
    public static string Folder => Environment.GetEnvironmentVariable("QL_LAUNCHER_DATA") is { Length: > 0 } x ? x
        : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "QuantumLeague-SelfHost");
    private static string FilePath => Path.Combine(Folder, "settings.json");

    public static Settings Load()
    {
        try { if (File.Exists(FilePath)) return JsonSerializer.Deserialize<Settings>(File.ReadAllText(FilePath)) ?? new(); }
        catch (Exception ex) { Log.Write("settings unreadable, starting fresh: " + ex.Message); }
        return new();
    }
    /// <summary>Every community this launcher has signed in to, so going to another one never loses an account (there are no passwords).</summary>
    public List<SavedCommunity> Communities { get; set; } = new();

    private void Remember()
    {
        if (Address.Length == 0) return;
        var known = Communities.FirstOrDefault(c => string.Equals(c.Address, Address, StringComparison.OrdinalIgnoreCase));
        if (SignIn.Length == 0) { if (known is not null) known.SignIn = ""; return; }
        if (known is null) Communities.Add(known = new SavedCommunity { Address = Address });
        known.Community = Community; known.Name = Name; known.SignIn = SignIn;
    }

    /// <summary>Goes to a community: with the account this launcher already has there, or signed out.</summary>
    public void SwitchTo(string address, string community)
    {
        Remember();
        var known = Communities.FirstOrDefault(c => string.Equals(c.Address, address, StringComparison.OrdinalIgnoreCase));
        Address = address; Community = community; Name = known?.Name ?? ""; SignIn = known?.SignIn ?? "";
        Save();
    }

    public void Save()
    {
        try { Remember(); if (OperatingSystem.IsWindows()) Directory.CreateDirectory(Folder); else Directory.CreateDirectory(Folder, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute); 
              using (var f = new FileStream(FilePath + ".tmp", OperatingSystem.IsWindows() ? new FileStreamOptions { Mode = FileMode.Create, Access = FileAccess.Write } : new FileStreamOptions { Mode = FileMode.Create, Access = FileAccess.Write, UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite }))
                  f.Write(JsonSerializer.SerializeToUtf8Bytes(this));
              File.Move(FilePath + ".tmp", FilePath, true); }
        catch (Exception ex) { Log.Write("saving settings failed: " + ex.Message); }
    }
    [JsonIgnore] public string Token
    {
        get { try { return SignIn.Length == 0 ? "" : Encoding.UTF8.GetString(OperatingSystem.IsWindows() ? ProtectedData.Unprotect(Convert.FromBase64String(SignIn), null, DataProtectionScope.CurrentUser) : Convert.FromBase64String(SignIn)); } catch { return ""; } }
        set => SignIn = value.Length == 0 ? "" : Convert.ToBase64String(OperatingSystem.IsWindows() ? ProtectedData.Protect(Encoding.UTF8.GetBytes(value), null, DataProtectionScope.CurrentUser) : Encoding.UTF8.GetBytes(value));
    }
}

public sealed class SavedCommunity
{
    public string Address { get; set; } = "";
    public string Community { get; set; } = "";
    public string Name { get; set; } = "";
    public string SignIn { get; set; } = "";
}

public static class Log
{
    private static readonly object Sync = new();
    public static void Write(string msg)
    {
        try { lock (Sync) { Directory.CreateDirectory(Settings.Folder); var f = Path.Combine(Settings.Folder, "launcher.log"); if (new FileInfo(f) is { Exists: true, Length: > 1_000_000 }) File.Move(f, f + ".old", true); File.AppendAllText(f, $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] {msg}{Environment.NewLine}"); } }
        catch { /* logging never stops the launcher */ }
    }
}

// ---- what the backend answers (camelCase JSON) ----
public sealed record Queue(string Name, int Need, int Searching);
public sealed record Box(string Name, int Running, int Capacity, bool Paused);
public sealed record Seat(string Name, int Team, bool Joined, bool Left);
public sealed record Match(string Id, string Mode, string Map, string State, string Room, List<Seat> Players);
public sealed record Past(string Name, int Team, bool Won, int Before, int After, double Damage);
public sealed record Played(string Id, long At, string Mode, string Map, string Reason, List<Past> Players);
public sealed record Rank(string UserName, int Position, int Elo, int Wins, int Losses);
public sealed record PartyMember(string Id, string? Face, string Name, bool Searching);
public sealed record Party(string Leader, List<PartyMember> Members, List<string> Invited);
public sealed record LobbySeat(string Id, string Face, string Name, int Team, bool Host, bool Joined);
public sealed record Lobby(string Code, string Owner, bool Mine, bool Started, string State, int PerTeam, List<LobbySeat> Seats, string? Rules = null);
public sealed record Friend(string Id, string Face, string Name, bool Online, bool Playing, int Level);
public sealed class Me
{
    public bool Banned { get; set; } public string BanReason { get; set; } = ""; public long BannedAt { get; set; }
    public string NewsTitle { get; set; } = ""; public Dictionary<string, string> Links { get; set; } = new(); public int ActiveMatches { get; set; }
    public Party? Party { get; set; } public List<string> PartyInvites { get; set; } = new();
    public List<Friend> Friends { get; set; } = new(); public List<string> Requests { get; set; } = new(); public List<string> Sent { get; set; } = new();
    public string Community { get; set; } = ""; public string News { get; set; } = ""; public string Name { get; set; } = "";
    public int Level { get; set; } public long Xp { get; set; } public long Coins { get; set; }
    public Dictionary<string, int> Stats { get; set; } = new();
    public string Room { get; set; } = ""; public Lobby? Lobby { get; set; } public Match? Match { get; set; }
    public List<string> Online { get; set; } = new(); public List<Box> Servers { get; set; } = new(); public List<Queue> Queues { get; set; } = new(); public List<Played> History { get; set; } = new();
    public int Stat(string k) => Stats.TryGetValue(k, out var v) ? v : 0;
}

/// <summary>What the player can be told as it is.</summary>
public sealed class Told(string message, int status = 0) : Exception(message) { public int Status => status; }

public sealed class Backend(Settings s)
{
    // No redirects: a sign-in is never carried to another address, or from https to http. Certificates are checked as Windows/Linux check them.
    private static readonly HttpClient Http = new(new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(8) };

    /// <summary>This PC, or a home or VPN network (private IPv4, Tailscale's 100.64/10, IPv6 local): plain HTTP there is the host's own network.</summary>
    public static bool IsPrivateHost(string host)
    {
        host = host.Trim('[', ']');
        if (host.Equals("localhost", StringComparison.OrdinalIgnoreCase)) return true;
        if (!System.Net.IPAddress.TryParse(host, out var ip)) return false;
        if (System.Net.IPAddress.IsLoopback(ip)) return true;
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (ip.AddressFamily == System.Net.Sockets.AddressFamily.InterNetworkV6) return ip.IsIPv6LinkLocal || ip.IsIPv6UniqueLocal;
        var b = ip.GetAddressBytes();
        return b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) || (b[0] == 192 && b[1] == 168) || (b[0] == 100 && b[1] >= 64 && b[1] <= 127) || (b[0] == 169 && b[1] == 254);
    }
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static string AddressFromLink(string? arg)
    {
        const string prefix = "quantumleague-selfhost://connect/";
        var x = (arg ?? "").Trim().Trim('"');
        if (!x.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return "";
        x = Uri.UnescapeDataString(x[prefix.Length..]).TrimEnd('/');
        return Regex.IsMatch(x, @"^(https?://)?[A-Za-z0-9.\-\[\]:]{1,200}$") ? x : "";
    }

    /// <summary>Finds a community: an address with or without https:// and port. Plain HTTP is tried by itself only on this PC or a home/VPN
    /// network; for an internet address the player types http:// on purpose (the host then has no https, and sign-ins travel unprotected).</summary>
    public static async Task<(string Address, string Name)> FindAsync(string input)
    {
        input = AddressFromLink(input) is { Length: > 0 } l ? l : (input ?? "").Trim().TrimEnd('/');
        if (!Regex.IsMatch(input, @"^(https?://)?[A-Za-z0-9.\-\[\]:]{1,200}$")) throw new Told("Type the address your host gave you, like 203.0.113.10 or play.example.com.");
        var full = Regex.IsMatch(input, "^https?://", RegexOptions.IgnoreCase);
        var port = Regex.IsMatch(input, @":\d{1,5}$");
        var host = Regex.Replace(input, @"^https?://", "", RegexOptions.IgnoreCase);
        host = host.StartsWith('[') ? host[..(host.IndexOf(']') + 1)] : Regex.Replace(host, @":\d{1,5}$", "");
        var near = IsPrivateHost(host);
        var tries = full ? new[] { input } : port ? (near ? new[] { "http://" + input, "https://" + input } : new[] { "https://" + input }) : (near ? new[] { "https://" + input, $"http://{input}:8090" } : new[] { "https://" + input });
        foreach (var a in tries)
        {
            try
            {
                using var cts = new CancellationTokenSource(5000);
                using var doc = JsonDocument.Parse(await Http.GetStringAsync(a + "/ql.json", cts.Token));
                if (doc.RootElement.GetProperty("app").GetString() == "quantumleague-selfhost") return (a, doc.RootElement.GetProperty("name").GetString() ?? "Quantum League");
            }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or OperationCanceledException or JsonException or KeyNotFoundException or InvalidOperationException) { }
        }
        if (!full && !near) throw new Told($"No Quantum League community answers at https://{input}. If your host has no https, type http://{input}{(port ? "" : ":8090")} (sign-ins then travel unprotected).");
        throw new Told($"No Quantum League community answers at {input}. Check the address, and that your host's PC is on.");
    }

    public async Task<JsonElement> PostAsync(string what, object? body = null)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, s.Address + "/api/" + what) { Content = JsonContent.Create(body ?? new { }) };
        if (s.Token is { Length: > 0 } t) req.Headers.TryAddWithoutValidation("Authorization", "Bearer " + t);
        try
        {
            using var r = await Http.SendAsync(req);
            using var doc = JsonDocument.Parse(await r.Content.ReadAsStringAsync());
            var root = doc.RootElement.Clone();
            if (!r.IsSuccessStatusCode) throw new Told(root.TryGetProperty("error", out var e) ? e.GetString() ?? "" : "Something went wrong.", (int)r.StatusCode);
            return root;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException) { throw new Told("The server does not answer. Trying again..."); }
    }
    public async Task<T> PostAsync<T>(string what, object? body = null) => (await PostAsync(what, body)).Deserialize<T>(Json)!;

    public async Task SignInAsync(string what, object body)
    {
        var r = await PostAsync(what, body);
        s.Token = r.GetProperty("token").GetString() ?? ""; s.Name = r.GetProperty("name").GetString() ?? ""; s.Save();
    }
}

/// <summary>The player's own copy of Quantum League: finding it and starting it. Its files are never changed.</summary>
public static class Game
{
    public const string Exe = "TimeWatch-Win64-Shipping.exe";
    private static int _pid;

    public static string Find()
    {
        try
        {
            var libs = new List<string>();
            if (OperatingSystem.IsLinux()) libs.AddRange(Linux.SteamFolders());
            else if ((Microsoft.Win32.Registry.GetValue(@"HKEY_CURRENT_USER\Software\Valve\Steam", "SteamPath", null) as string)?.Replace('/', '\\') is { } steam) libs.Add(steam);
            foreach (var vdf in libs.Select(l => Path.Combine(l, "steamapps", "libraryfolders.vdf")).Where(File.Exists).ToList()) libs.AddRange(Regex.Matches(File.ReadAllText(vdf), "\"path\"\\s+\"([^\"]+)\"").Select(m => m.Groups[1].Value.Replace(@"\\", @"\")));
            var near = new[] { Path.Combine(AppContext.BaseDirectory, ".."), Path.Combine(AppContext.BaseDirectory, "..", ".."), Path.GetPathRoot(Environment.SystemDirectory) + "Games" };   // a copy from the USB stick: unpacked beside the launcher, or in C:\Games
            return libs.Select(l => Path.Combine(l, "steamapps", "common")).Concat(near).Select(l => Path.GetFullPath(Path.Combine(l, "TimeWatch", "TimeWatch", "Binaries", "Win64", Exe))).FirstOrDefault(File.Exists) ?? "";
        }
        catch { return ""; }
    }

    /// <summary>The game from a file or folder the player picked.</summary>
    public static string From(string path)
    {
        if (File.Exists(path)) path = Path.GetDirectoryName(path)!;
        return new[] { "", "Binaries/Win64", "TimeWatch/Binaries/Win64", "TimeWatch/TimeWatch/Binaries/Win64" }.Select(x => Path.Combine(path, x.Replace('/', Path.DirectorySeparatorChar), Exe)).FirstOrDefault(File.Exists) ?? "";
    }

    public static string ProfileOf(string name) => Path.Combine(Environment.GetFolderPath(OperatingSystem.IsWindows() ? Environment.SpecialFolder.CommonApplicationData : Environment.SpecialFolder.LocalApplicationData), "QuantumLeague-SelfHost", "play", name);

    /// <summary>The character and style the player picked in the game (its own settings file), or ("", "").</summary>
    public static (string Character, string Style) ReadLook(string name)
    {
        try
        {
            var f = Path.Combine(ProfileOf(name), "Saved", "Config", "WindowsNoEditor", "Game.ini");
            if (!File.Exists(f)) return ("", "");
            string text;
            using (var fs = new FileStream(f, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) using (var r = new StreamReader(fs)) text = r.ReadToEnd();
            var ch = Regex.Match(text, @"^ActiveCharacterSKU=(timewatch\.items\.char\.[a-z0-9_]+)\s*$", RegexOptions.Multiline).Groups[1].Value;
            if (ch.Length == 0) return ("", "");
            var st = Regex.Match(text, @"\(CharacterSKU=""" + Regex.Escape(ch) + @""",StyleSKU=""(timewatch\.items\.style\.[a-z0-9_.]+)""\)").Groups[1].Value;
            return (ch, st);
        }
        catch { return ("", ""); }
    }

    public static int Pid => _pid;
    public static bool Running { get { if (OperatingSystem.IsLinux()) return Linux.Running; if (_pid == 0) return false; try { using var p = Process.GetProcessById(_pid); return !p.HasExited && p.ProcessName.StartsWith("TimeWatch", StringComparison.OrdinalIgnoreCase); } catch { return false; } } }

    public static async Task StartAsync(Settings s, string session, int queue = 0)
    {
        // parts of Windows the game needs; Steam usually adds them
        if (OperatingSystem.IsWindows())
        {
        var sys = Environment.GetFolderPath(Environment.SpecialFolder.System);
        bool Has(params string[] dlls) => dlls.All(d => File.Exists(Path.Combine(sys, d)));
        var missing = new[] { Has("msvcp140.dll", "vcruntime140.dll") ? "" : "Visual C++", Has("XINPUT1_3.dll", "X3DAudio1_7.dll", "XAPOFX1_5.dll") ? "" : "DirectX" }.Where(x => x.Length > 0).ToList();
        if (missing.Count > 0) throw new Told($"This PC is missing {string.Join(" and ", missing)}, which the game needs. Start Quantum League once from Steam (it installs them), or get them from Microsoft, then try again.");
        }
        var dir = ProfileOf(s.Name);   // no spaces: the game cannot take them
        var ini = Path.Combine(dir, "Saved", "Config", "WindowsNoEditor", "Engine.ini");
        Directory.CreateDirectory(Path.GetDirectoryName(ini)!);
        var text = File.Exists(ini) ? File.ReadAllText(ini) : "";
        if (!text.Contains("DefaultPlatformService=Null")) text += "\r\n[OnlineSubsystem]\r\nDefaultPlatformService=Null\r\n\r\n[OnlineSubsystemSteam]\r\nbEnabled=false\r\n";
        // no character-select screen in a match: the character picked in Athletes is sent by the launcher and set by the match server
        if (!text.Contains("SkipCharSelection=")) text += "\r\n[SystemSettings]\r\nSkipCharSelection=1\r\n";
        text = Regex.Replace(text, @"SkipCharSelection=\d", "SkipCharSelection=1");
        File.WriteAllText(ini, text);
        var here = Path.Combine(AppContext.BaseDirectory, "game");
        string P(string p) => OperatingSystem.IsLinux() ? Linux.GamePath(p) : p;   // as the game sees it
        var psi = new ProcessStartInfo(Path.Combine(here, "QLStart.exe")) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
        var args = new List<string> { P(Path.Combine(here, "QLClient.dll")), P(s.GameExe), "-UserDir=" + P(dir), $"-BackendURL={s.Address}/p/{session}", "-QLUser=" + s.Name, "-QLPass=x", "-QLLog=" + P(dir), "-AUTH_LOGIN=" + s.Name, "-AUTH_PASSWORD=ql", "-AUTH_TYPE=null",
            $"-port={7780 + Math.Abs(s.Name.GetHashCode() % 100)}", "-NoSteam", "-NoEAC", "-testing", "-skipfirstuserexperiencesteps=1", "-skiptutorialsontesting=1" };
        if (ReadLook(s.Name).Character is { Length: > 0 } face) args.Add("-QLFace=" + face.Split('.')[^1]);   // the avatar in the menu
        if (queue > 0) args.Add("-QLAutoPlay=" + queue);   // the game queues by itself once it is in the menu
        // QL_GAME_WINDOW=x,y,width,height: several players on one PC, each game in its own part of the screen (testing)
        var at = (Environment.GetEnvironmentVariable("QL_GAME_WINDOW") ?? "").Split(',');
        if (at.Length == 4 && at.All(v => int.TryParse(v, out _))) args.AddRange(new[] { "-windowed", "-WinX=" + at[0], "-WinY=" + at[1], "-ResX=" + at[2], "-ResY=" + at[3] });
        else if (s.Windowed) args.AddRange(new[] { "-windowed", "-ResX=1280", "-ResY=720" });
        if (OperatingSystem.IsLinux()) { await Linux.StartAsync(psi.FileName, args, P(dir), s.GameExe); Log.Write($"game started as {s.Name}"); return; }
        foreach (var a in args) psi.ArgumentList.Add(a);
        Process p;
        try { p = Process.Start(psi)!; }
        catch (Exception ex) { Log.Write("QLStart: " + ex.Message); throw new Told("Windows did not let the launcher start the game. If your antivirus removed QLStart.exe, put it back and try again."); }
        using (p)
        {
            var o = await p.StandardOutput.ReadToEndAsync(); var e = await p.StandardError.ReadToEndAsync();
            await p.WaitForExitAsync();
            if (p.ExitCode != 0 || !int.TryParse(o.Trim(), out _pid)) { Log.Write($"QLStart {p.ExitCode}: {e}"); throw new Told("The game did not start: " + e.Trim()); }
        }
        Log.Write($"game started ({_pid}) as {s.Name}");
    }
}
