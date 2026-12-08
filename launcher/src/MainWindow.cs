using System.Diagnostics;
using Avalonia;
using Avalonia.Animation;
using Avalonia.Controls;
using Avalonia.Controls.Primitives;
using Avalonia.Input;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.Media.Transformation;
using Avalonia.Platform.Storage;
using Avalonia.Threading;

namespace QLSelfHost;

/// <summary>
/// The launcher. Layout: the key art fades in behind everything; a top bar (logo, tabs, party and account); the page; a slim status bar.
/// The Play page is a hero (status, title, PLAY) with a social rail on the right (party, invites, friends, links).
/// </summary>
public sealed class MainWindow : Window
{
    private readonly Settings _s = Settings.Load();
    private readonly Backend _b;
    private readonly Border _top = new() { Height = 64, Padding = new Thickness(24, 0, 16, 0) };
    private readonly Border _status = new() { Background = Ui.B("#e60a0d12"), BorderBrush = Ui.Line, BorderThickness = new Thickness(0, 1, 0, 0), Height = 36, Padding = new Thickness(24, 0) };
    private readonly ContentControl _page = new() { Transitions = new Transitions { new DoubleTransition { Property = Visual.OpacityProperty, Duration = TimeSpan.FromMilliseconds(180) } } };
    private readonly ScrollViewer _scroll;
    private readonly Image _art = new() { Stretch = Stretch.UniformToFill, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top };
    private readonly Border _artBox = new() { Height = 520, Width = 900, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top, ClipToBounds = true };
    private readonly Border _artDim = new() { Background = Ui.Bg, Opacity = 0, Transitions = new Transitions { new DoubleTransition { Property = Visual.OpacityProperty, Duration = TimeSpan.FromMilliseconds(300) } } };
    private readonly Border _drawer = new()
    {
        Width = 340, HorizontalAlignment = HorizontalAlignment.Right, Background = Ui.B("#f70d1218"), BorderBrush = Ui.Line2, BorderThickness = new Thickness(1, 0, 0, 0),
        BoxShadow = BoxShadows.Parse("-16 0 40 0 #66000000"), RenderTransform = TransformOperations.Parse("translateX(380px)"),
        Transitions = new Transitions { new TransformOperationsTransition { Property = Visual.RenderTransformProperty, Duration = TimeSpan.FromMilliseconds(220), Easing = new Avalonia.Animation.Easings.CubicEaseOut() } },
    };
    private readonly StackPanel _toasts = new() { Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(24, 24, 24, 52) };
    private Me? _me;
    private string _current = "play", _drawn = "", _problem = "", _rankKind = "ranked", _backCode = "";
    private List<Rank>? _ranks;
    private bool _starting, _busy, _wasRunning, _signUp = true;
    private (string, string) _sentLook = ("", "");

    // the game's own queue numbers (ETWMatchQueueType)
    private static readonly (string Name, string Icon, int Queue, string About)[] Modes =
    {
        ("Casual Solos", Icons.User, 1, "One against one. Your casual rating decides who you meet."),
        ("Casual Duos", Icons.Users, 2, "Two against two, with three others close to your rating."),
        ("Ranked Solos", Icons.Trophy, 4, "One against one. Every win and loss moves your ranked rating."),
        ("Ranked Duos", Icons.Users, 5, "Two against two, for your ranked rating."),
    };
    private static readonly (string Key, string Label)[] Tabs = { ("play", "Play"), ("matchmaking", "Matchmaking"), ("ranks", "Leaderboard"), ("history", "History"), ("friends", "Friends") };

    public MainWindow()
    {
        Title = "Quantum League Revival"; Width = 1440; Height = 900; MinWidth = 720; MinHeight = 440;
        Background = Ui.Bg; WindowStartupLocation = WindowStartupLocation.CenterScreen;
        // QL_LAUNCHER_WINDOW=x,y,w,h opens the window at that place and size (used to record on a second screen)
        if (Environment.GetEnvironmentVariable("QL_LAUNCHER_WINDOW")?.Split(',') is { Length: 4 } wp
            && int.TryParse(wp[0], out var wx) && int.TryParse(wp[1], out var wy) && int.TryParse(wp[2], out var ww) && int.TryParse(wp[3], out var wh) && ww > 0 && wh > 0)
        {
            WindowStartupLocation = WindowStartupLocation.Manual; Position = new PixelPoint(wx, wy); Width = ww; Height = wh;
        }
        try { Icon = new WindowIcon(typeof(Ui).Assembly.GetManifestResourceStream("QLSelfHost.assets.mark.png")!); } catch { /* no icon */ }
        _b = new Backend(_s);

        // the backdrop: key art at the top right, fading into the page to the left and downwards
        _art.Source = Ui.Img("hero.png");   // the character side of the key art (the logo half is left out)
        var artLayers = new Grid();
        artLayers.Children.Add(_art);
        artLayers.Children.Add(new Border { Background = Ui.Fade("#0a0d12", 1, 0, false, .75) });
        artLayers.Children.Add(new Border { Height = 110, VerticalAlignment = VerticalAlignment.Top, Background = Ui.Fade("#0a0d12", .85, 0, true) });
        artLayers.Children.Add(new Border { Background = Ui.Fade("#0a0d12", 0, 1, true) });
        artLayers.Children.Add(_artDim);   // dims the art off the Play page (a layer: opacity on the whole box thins the fades and shows its edges)
        _artBox.Child = artLayers;

        _scroll = new ScrollViewer { Content = new Border { Padding = new Thickness(32, 8, 32, 28), Child = _page } };
        var shell = new Grid { RowDefinitions = new RowDefinitions("Auto,*,Auto") };
        Grid.SetRow(_scroll, 1); Grid.SetRow(_status, 2); Grid.SetRow(_drawer, 1);
        shell.Children.Add(_top); shell.Children.Add(_scroll); shell.Children.Add(_drawer); shell.Children.Add(_status);
        var root = new Grid();
        root.Children.Add(_artBox); root.Children.Add(shell); root.Children.Add(_toasts);
        // a window smaller than the layout shows all of it, smaller
        var fit = new LayoutTransformControl { Child = root };
        SizeChanged += (_, e) => { var k = Math.Min(1, Math.Min(e.NewSize.Width / 1160, e.NewSize.Height / 640)); fit.LayoutTransform = k < 1 ? new ScaleTransform(k, k) : null; };
        Content = fit;

        if (!File.Exists(_s.GameExe)) { _s.GameExe = Game.Find(); _s.Save(); }
        Render();
        if (Program.StartLink.Length > 0) _ = ConnectAsync(Program.StartLink);
        else if (_s.Address.Length == 0) _ = ConnectAsync("http://127.0.0.1:8090", quiet: true);   // a community running on this PC
        _ = RefreshAsync();
        DispatcherTimer.Run(() => { _ = RefreshAsync(); return true; }, TimeSpan.FromSeconds(4));
        DispatcherTimer.Run(() => { if (Game.Running != _wasRunning) { _wasRunning = !_wasRunning; Render(true); } _ = RoomTick(); return true; }, TimeSpan.FromSeconds(1));
    }

    public void OnHandOff(string msg)
    {
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        Activate();
        if (msg != "show") _ = ConnectAsync(msg);
    }

    // ================================================================ talking to the community

    private async Task ConnectAsync(string input, bool quiet = false)
    {
        try
        {
            var (address, name) = await Backend.FindAsync(input);
            if (!string.Equals(address, _s.Address, StringComparison.OrdinalIgnoreCase)) { _me = null; _ranks = null; _sentLook = ("", ""); _signUp = true; _backCode = ""; _s.SwitchTo(address, name); }
            else { _s.Community = name; _s.Save(); }
            _picking = false; _draftAddress = ""; _current = "play"; _problem = "";
        }
        catch (Told ex) { if (quiet) return; _problem = ex.Message; }
        Render(true);
        _ = RefreshAsync();
    }

    private async Task RefreshAsync()
    {
        if (_busy || _picking || _s.Address.Length == 0 || _s.Token.Length == 0) return;
        _busy = true;
        var asked = _s.Address;   // an answer that arrives after a switch to another community is not about this one
        try
        {
            var before = _me?.PartyInvites ?? new();
            var me = await _b.PostAsync<Me>("me");
            if (asked != _s.Address || _picking) return;
            _me = me; _problem = "";
            foreach (var f in _me.PartyInvites.Except(before)) { Toast($"{f} invited you to their party."); if (!_s.Social) { _s.Social = true; _s.Save(); } }
            if (_me.Community != _s.Community) { _s.Community = _me.Community; _s.Save(); }
        }
        catch (Told) when (asked != _s.Address || _picking) { return; }
        catch (Told ex) when (ex.Status == 401) { _s.Token = ""; _s.Save(); _me = null; _signUp = false; _problem = "You were signed out. Use a sign-in code to get back in."; }
        catch (Told ex) { _problem = ex.Message; }
        finally { _busy = false; }
        Render();
        // the character picked in the game goes to the backend, which hands it to match servers
        if (_me is not null && !_me.Banned && Game.ReadLook(_s.Name) is { Character.Length: > 0 } look && look != _sentLook)
        {
            try { await _b.PostAsync("look", new { character = look.Character, style = look.Style }); _sentLook = look; } catch (Told) { }
        }
    }

    private async Task Do(Func<Task> act) { try { await act(); } catch (Told ex) { Toast(ex.Message, true); } catch (Exception ex) { Log.Write(ex.ToString()); Toast("Something went wrong.", true); } }
    private Task Post(string what, object? body = null) => Do(async () => { await _b.PostAsync(what, body); await RefreshAsync(); Render(true); });

    /// <summary>Starts the game; with a queue, it searches that mode by itself once it is in the menu.</summary>
    private void StartGame(int queue = 0, string mode = "") => _ = Do(async () =>
    {
        if (_me?.Banned == true) { Toast("Your account is banned here.", true); return; }
        if (Game.Running) { Toast(mode.Length > 0 ? $"The game is open: pick {mode} in its Play menu." : "The game is already open."); return; }
        if (_starting) return;
        _starting = true; Render(true);
        try { await Game.StartAsync(_s, (await _b.PostAsync("session")).GetProperty("session").GetString()!, queue); _wasRunning = true; if (mode.Length > 0) Toast($"Starting the game. It searches {mode} by itself."); }
        finally { _starting = false; Render(true); }
    });

    private async void Toast(string text, bool bad = false)
    {
        var bar = new Border { Width = 3, Height = 18, Background = bad ? Ui.Crit : Ui.Accent, CornerRadius = new CornerRadius(2) };
        var t = new Border
        {
            Background = Ui.B("#f2141a22"), BorderBrush = Ui.Line2, BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(8), Padding = new Thickness(12, 11, 16, 11), MaxWidth = 420, Opacity = 0,
            Child = Ui.H(12, bar, Ui.T(text, 13.5)),
            Transitions = new Transitions { new DoubleTransition { Property = Visual.OpacityProperty, Duration = TimeSpan.FromMilliseconds(200) } },
        };
        _toasts.Children.Add(t);
        await Task.Delay(20); t.Opacity = 1;
        await Task.Delay(6000); t.Opacity = 0;
        await Task.Delay(250); _toasts.Children.Remove(t);
    }

    private static void Open(string url) { try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { } }

    // ================================================================ drawing

    private async void Go(string page)
    {
        if (page == _current) return;
        _current = page;
        if (page == "ranks") LoadRanks(_rankKind);
        _page.Opacity = 0;
        await Task.Delay(90);
        Render(true); _scroll.Offset = default;
        _page.Opacity = 1;
    }

    private bool _picking;                // choosing another community; the current one (and its sign-in) stays until a new one is joined
    private string _draftAddress = "";
    private bool SignedIn => !_picking && _s.Address.Length > 0 && _s.Token.Length > 0 && File.Exists(_s.GameExe);

    private void Render(bool force = false)
    {
        // redraw only when something changed, and never under someone typing
        var now = System.Text.Json.JsonSerializer.Serialize(new { _me, _problem, _current, _picking, _starting, r = Game.Running, _s.Address, t = _s.SignIn, _s.GameExe, n = _ranks?.Count, _signUp, _backCode });
        if (!force && (now == _drawn || FocusManager?.GetFocusedElement() is TextBox)) return;
        _drawn = now;
        Control page;
        if (_picking || _s.Address.Length == 0) page = Gate(ConnectPage());
        else if (_s.Token.Length == 0) page = Gate(AccountPage());
        else if (!File.Exists(_s.GameExe)) page = Gate(GamePage());
        else page = _current switch
        {
            "matchmaking" => MatchmakingPage(), "ranks" => RanksPage(), "history" => HistoryPage(), "friends" => FriendsPage(),
            "servers" => ServersPage(), "settings" => SettingsPage(), _ => PlayPage(),
        };
        _top.Child = TopBar();
        _status.IsVisible = SignedIn;
        if (SignedIn) _status.Child = StatusBar();
        _artDim.Opacity = !SignedIn || _current == "play" ? 0 : .72;   // the art leads on Play, steps back elsewhere
        _page.Content = page;
        _drawer.IsVisible = SignedIn;
        if (SignedIn) _drawer.Child = new ScrollViewer { Content = SocialRail() };
        ShowDrawer();
    }

    private void ShowDrawer()
    {
        var open = SignedIn && _s.Social;
        _drawer.RenderTransform = TransformOperations.Parse(open ? "translateX(0px)" : "translateX(380px)");
        _drawer.IsHitTestVisible = open;
    }
    private void ToggleSocial(bool? open = null) { _s.Social = open ?? !_s.Social; _s.Save(); ShowDrawer(); Render(true); }

    // ---- top bar: logo, tabs, party faces, settings, account ----
    private Control TopBar()
    {
        var g = new Grid { ColumnDefinitions = new ColumnDefinitions("Auto,*,Auto") };
        var logo = new Image { Source = Ui.Img("logo.png"), Height = 40, Stretch = Stretch.Uniform, VerticalAlignment = VerticalAlignment.Center };
        g.Children.Add(logo);
        if (!SignedIn) return g;
        var tabs = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, Margin = new Thickness(36, 0, 0, 0) };
        foreach (var (key, label) in Tabs)
        {
            var on = _current == key;
            var badge = key == "friends" ? (_me?.Requests.Count ?? 0) + (_me?.PartyInvites.Count ?? 0) : 0;
            var text = Ui.H(6, new TextBlock { Text = label.ToUpperInvariant(), FontSize = 12.5, FontWeight = FontWeight.Bold, LetterSpacing = 1.2, Foreground = on ? Ui.Text : Ui.Text3 });
            if (badge > 0) text.Children.Add(new Border { Background = Ui.Accent, CornerRadius = new CornerRadius(3), Padding = new Thickness(5, 0), Child = Ui.T(badge.ToString(), 11, Ui.AccentInk, FontWeight.Bold, false) });
            var under = new Border { Height = 2, Background = on ? Ui.Accent : Brushes.Transparent, VerticalAlignment = VerticalAlignment.Bottom, CornerRadius = new CornerRadius(1) };
            var cell = new Grid { Height = 64 }; text.VerticalAlignment = VerticalAlignment.Center; cell.Children.Add(text); cell.Children.Add(under);
            var b = new Button { Content = cell, Background = Brushes.Transparent, BorderThickness = new Thickness(0), Padding = new Thickness(12, 0), CornerRadius = new CornerRadius(0), Cursor = new Cursor(StandardCursorType.Hand) };
            var k = key; b.Click += (_, _) => Go(k);
            tabs.Children.Add(b);
        }
        Grid.SetColumn(tabs, 1); g.Children.Add(tabs);

        var right = Ui.H(10, SocialToggle());
        right.Children.Add(IconButton(Icons.Server, "Server browser", () => Go("servers")));
        right.Children.Add(IconButton(Icons.Gear, "Settings", () => Go("settings")));
        right.Children.Add(AccountChip());
        Grid.SetColumn(right, 2); g.Children.Add(right);
        return g;
    }

    private Button IconButton(string icon, string tip, Action act)
    {
        var b = new Button { Content = Icons.Of(icon, Ui.Text2, 19), Width = 38, Height = 38, Background = Brushes.Transparent, BorderThickness = new Thickness(0), CornerRadius = new CornerRadius(6), HorizontalContentAlignment = HorizontalAlignment.Center, VerticalContentAlignment = VerticalAlignment.Center, Cursor = new Cursor(StandardCursorType.Hand) };
        ToolTip.SetTip(b, tip);
        b.Click += (_, _) => act();
        return b;
    }

    private Control AccountChip()
    {
        var banned = _me?.Banned == true;
        var ok = _problem.Length == 0 && _me is not null;
        var line = banned ? Ui.T("Banned", 11.5, Ui.Crit, FontWeight.Bold, false) : ok ? Ui.T($"Level {_me!.Level}", 11.5, Ui.Text3, FontWeight.Medium, false) : Ui.T("Connecting", 11.5, Ui.Warn, FontWeight.Medium, false);
        var av = Ui.Avatar(_s.Name, 32);
        var dot = new Border { Width = 10, Height = 10, CornerRadius = new CornerRadius(5), Background = banned ? Ui.Crit : ok ? Ui.Good : Ui.Warn, BorderBrush = Ui.Bg, BorderThickness = new Thickness(2), HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(0, 0, -2, -2) };
        var face = new Grid { Children = { av, dot } };
        var b = new Button { Content = Ui.H(10, face, Ui.V(0, Ui.T(_s.Name, 13.5, null, FontWeight.Bold, false), line), Icons.Of(Icons.ChevronDown, Ui.Text3, 14, 2)), Background = Brushes.Transparent, BorderThickness = new Thickness(0), Padding = new Thickness(8, 4), CornerRadius = new CornerRadius(6), Cursor = new Cursor(StandardCursorType.Hand) };
        Button Row(string icon, string text, Action act, IBrush? color = null)
        {
            var r = new Button { Content = Ui.H(10, Icons.Of(icon, color ?? Ui.Text2, 16), Ui.T(text, 13.5, color ?? Ui.Text, FontWeight.Medium, false)), HorizontalAlignment = HorizontalAlignment.Stretch, Background = Brushes.Transparent, BorderThickness = new Thickness(0), Padding = new Thickness(10, 9) };
            r.Click += (_, _) => { b.Flyout?.Hide(); act(); };
            return r;
        }
        var head = Ui.Label(_s.Community); head.Margin = new Thickness(10, 6, 10, 4);
        b.Flyout = new Flyout
        {
            Placement = PlacementMode.BottomEdgeAlignedRight,
            Content = new Border { Width = 260, Padding = new Thickness(4), Child = Ui.V(2, head, Row(Icons.Gear, "Settings", () => Go("settings")), Row(Icons.Key, "Use this account on another PC", () => Go("settings")), Row(Icons.Server, "Server browser", () => Go("servers")), Ui.Divider(), Row(Icons.Logout, "Sign out", ConfirmSignOut, Ui.Crit)) },
        };
        return b;
    }

    private Control StatusBar()
    {
        var up = _me is not null && _problem.Length == 0 && _me.Servers.Count > 0;
        Control Fact(string k, string v, IBrush? c = null) => Ui.H(6, Ui.Label(k), Ui.T(v, 12.5, c ?? Ui.Text, FontWeight.Bold, false));
        Control Sep() => new Border { Width = 1, Height = 14, Background = Ui.Line2, Margin = new Thickness(18, 0) };
        var state = _me is null ? ("Connecting", Ui.Warn) : up ? ("Online", Ui.Good) : _problem.Length > 0 ? ("Offline", Ui.Crit) : ("No match server", Ui.Warn);
        var left = Ui.H(0, Ui.H(8, Ui.Dot(state.Item2, 7), Ui.Label("Servers"), Ui.T(state.Item1, 12.5, state.Item2, FontWeight.Bold, false)), Sep(), Fact("Online", $"{_me?.Online.Count ?? 0}"), Sep(), Fact("Matches", $"{_me?.ActiveMatches ?? 0}", Ui.Live), Sep(), Fact("Searching", $"{_me?.Queues.Sum(q => q.Searching) ?? 0}"));
        var right = Ui.H(12, Ui.T(_s.Community, 12, Ui.Text3, FontWeight.Normal, false), Ui.T($"v{Program.Version}", 12, Ui.Text3, FontWeight.Normal, false));
        return Ui.Row(left, right);
    }

    // ---- shared parts ----
    private static Control PageHead(string kicker, string title, string sub, Control? right = null)
    {
        var l = Ui.V(4, Ui.Label(kicker, Ui.AccentText), Ui.T(title, 34, null, FontWeight.Black), Ui.T(sub, 14.5, Ui.Text2));
        var c = right is null ? (Control)l : Ui.Row(l, right);
        c.Margin = new Thickness(0, 18, 0, 6);
        return c;
    }
    private Control Problem() => new Border { IsVisible = _problem.Length > 0, Background = Ui.WarnSoft, BorderBrush = Ui.Warn, BorderThickness = new Thickness(3, 0, 0, 0), CornerRadius = new CornerRadius(4), Padding = new Thickness(14, 10), Child = Ui.T(_problem, 13.5, Ui.Warn) };
    private static string MapName(string m) => System.Globalization.CultureInfo.InvariantCulture.TextInfo.ToTitleCase(m.Replace('-', ' '));
    private static Grid Cols(string def, params Control[] items)
    {
        var g = new Grid { ColumnDefinitions = new ColumnDefinitions(def) };
        for (int i = 0, col = 0; i < items.Length; i++, col += 2) { Grid.SetColumn(items[i], col); g.Children.Add(items[i]); }
        return g;
    }
    /// <summary>A row in a list: a hairline under it.</summary>
    private static Border ListRow(Control child, double pad = 12) => new() { Padding = new Thickness(4, pad), BorderBrush = Ui.Line, BorderThickness = new Thickness(0, 0, 0, 1), Child = child };

    private Control BanCard()
    {
        if (_me?.Banned != true) return new Border { IsVisible = false };
        var when = _me.BannedAt > 0 ? $" since {DateTimeOffset.FromUnixTimeMilliseconds(_me.BannedAt).ToLocalTime():MMMM d, yyyy}" : "";
        var text = Ui.V(4, Ui.T($"Your account is banned on {_s.Community}{when}", 17, Ui.Crit, FontWeight.Bold),
            Ui.T(_me.BanReason.Length > 0 ? "Reason: " + _me.BanReason : "No reason was given.", 14, Ui.Text),
            Ui.T("You can't play or join matches while it lasts. If you think this is a mistake, talk to the community's host.", 13, Ui.Text2));
        return new Border { Background = Ui.CritSoft, BorderBrush = Ui.Crit, BorderThickness = new Thickness(3, 0, 0, 0), CornerRadius = new CornerRadius(6), Padding = new Thickness(20, 16), Child = Ui.H(16, Icons.Of(Icons.Shield, Ui.Crit, 34, 2), text) };
    }

    // ================================================================ first steps

    /// <summary>Signed-out pages: a narrow column on the art.</summary>
    private static Control Gate(Control c) => new Border { Width = 480, HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 60, 0, 0), Child = c };

    private Control ConnectPage()
    {
        var box = Ui.Input("Address, like 203.0.113.10 or play.example.com", _draftAddress); var go = Ui.Btn("Connect", true, 44);
        box.TextChanged += (_, _) => _draftAddress = box.Text ?? "";
        void Act()
        {
            if ((box.Text ?? "").Trim().Length == 0) { box.Focus(); return; }
            go.IsEnabled = false; _ = ConnectAsync(box.Text ?? "");
        }
        void Leave() { _picking = false; _draftAddress = ""; _problem = ""; Render(true); _ = RefreshAsync(); }
        go.Click += (_, _) => Act(); box.KeyDown += (_, e) => { if (e.Key == Key.Enter) Act(); else if (e.Key == Key.Escape && _s.Address.Length > 0) Leave(); };
        var page = Ui.V(16);
        if (_s.Address.Length > 0)
        {
            var back = new Button { Content = Ui.H(8, new Border { Child = Icons.Of(Icons.Chevron, Ui.Text2, 16, 2.2), RenderTransform = new ScaleTransform(-1, 1) }, Ui.T($"Back to {_s.Community}", 14, Ui.Text2, FontWeight.SemiBold, false)), Background = Brushes.Transparent, BorderThickness = new Thickness(0), Padding = new Thickness(0, 4, 8, 4), Cursor = new Cursor(StandardCursorType.Hand) };
            back.Click += (_, _) => Leave();
            page.Children.Add(back);
        }
        page.Children.Add(Ui.Label("Quantum League Revival", Ui.AccentText));
        page.Children.Add(Ui.T("Join a community", 40, null, FontWeight.Black));
        page.Children.Add(Ui.T("Type the address your host gave you, or open their invite link.", 15, Ui.Text2));
        page.Children.Add(Problem()); page.Children.Add(box);
        var buttons = Ui.H(8, go);
        if (_s.Address.Length > 0) { var cancel = Ui.Btn("Back", false, 44); cancel.Click += (_, _) => Leave(); buttons.Children.Add(cancel); }
        page.Children.Add(buttons);

        // communities this launcher already has an account on: one click, still signed in
        var known = _s.Communities.Where(c => c.SignIn.Length > 0).ToList();
        if (known.Count > 0)
        {
            var list = Ui.V(0);
            foreach (var c in known)
            {
                var here = string.Equals(c.Address, _s.Address, StringComparison.OrdinalIgnoreCase);
                var open = Ui.Btn(here ? "Go back" : "Switch", !here, 34);
                var address = c.Address;
                open.Click += (_, _) => { if (here) Leave(); else { open.IsEnabled = false; _ = ConnectAsync(address); } };
                list.Children.Add(ListRow(Ui.Row(Ui.H(12, Ui.Avatar(c.Community, 34), Ui.V(0, Ui.H(8, Ui.T(c.Community, 15, null, FontWeight.SemiBold, false), here ? Ui.Label("Current", Ui.AccentText, 10) : new Border()), Ui.T($"as {c.Name}  ·  {(Uri.TryCreate(c.Address, UriKind.Absolute, out var u) ? u.Authority : c.Address)}", 12.5, Ui.Text3, FontWeight.Normal, false))), open)));
            }
            page.Children.Add(Ui.Gap(8)); page.Children.Add(Ui.Section("Your communities")); page.Children.Add(list);
        }
        return page;
    }

    private Control AccountPage()
    {
        var box = Ui.Input(_signUp ? "Player name" : "Sign-in code, like ABCD-2345", _signUp ? _s.Name : _backCode);
        var go = Ui.Btn(_signUp ? "Start playing" : "Sign in", true, 44); var swap = Ui.Ghost(_signUp ? "I have a sign-in code" : "Pick a new name", Ui.AccentText); var other = Ui.Ghost("Other community");
        var error = Ui.T("", 13.5, Ui.Crit); error.IsVisible = false;
        async void Act()
        {
            var text = (box.Text ?? "").Trim();
            go.IsEnabled = false;
            try { await _b.SignInAsync(_signUp ? "register" : "login", _signUp ? (object)new { name = text } : new { code = text }); _backCode = ""; _problem = ""; _current = "play"; Render(true); await RefreshAsync(); }
            catch (Told ex) { error.Text = ex.Message; error.IsVisible = true; go.IsEnabled = true; }
        }
        go.Click += (_, _) => Act(); box.KeyDown += (_, e) => { if (e.Key == Key.Enter) Act(); };
        swap.Click += (_, _) => { _signUp = !_signUp; _problem = ""; Render(true); };
        other.Click += (_, _) => PickCommunity();
        Control back = _backCode.Length > 0 && !_signUp
            ? new Border { Background = Ui.AccentSoft, BorderBrush = Ui.Accent, BorderThickness = new Thickness(3, 0, 0, 0), CornerRadius = new CornerRadius(4), Padding = new Thickness(14, 10), Child = Ui.V(2, Ui.T($"You signed out of {_s.Name}. Your code to sign back in:", 13.5, Ui.Text2), Ui.T(_backCode, 28, Ui.AccentText, FontWeight.Black), Ui.T("It works once, for 30 minutes.", 12.5, Ui.Text3)) }
            : new Border { IsVisible = false };
        go.HorizontalAlignment = HorizontalAlignment.Left;
        return Ui.V(16, Ui.Label(_s.Community, Ui.AccentText), Ui.T(_signUp ? "Pick your name" : "Welcome back", 40, null, FontWeight.Black),
            Ui.T(_signUp ? "No password needed: this PC stays signed in." : "Get a code in the launcher on your other PC (Settings), or from your host.", 15, Ui.Text2),
            back, Problem(), box, error, go, Ui.H(4, swap, other));
    }

    private Control GamePage()
    {
        var pick = Ui.Btn("Find it...", true, 44); pick.Click += (_, _) => PickGame();
        var again = Ui.Btn("Look again", false, 44); again.Click += (_, _) => { _s.GameExe = Game.Find(); _s.Save(); Render(true); if (_s.GameExe.Length == 0) Toast("Still not found in your Steam libraries.", true); };
        return Ui.V(16, Ui.Label("One more step", Ui.AccentText), Ui.T("Where is Quantum League?", 40, null, FontWeight.Black), Ui.T("The launcher uses your own copy from Steam, and it wasn't found. Install it in Steam, or pick its folder (TimeWatch).", 15, Ui.Text2), Ui.H(8, pick, again));
    }

    private async void PickGame()
    {
        var f = await StorageProvider.OpenFolderPickerAsync(new FolderPickerOpenOptions { Title = "The TimeWatch folder" });
        if (f.Count == 0) return;
        var exe = Game.From(f[0].Path.LocalPath);
        if (exe.Length == 0) { Toast("Quantum League isn't in that folder.", true); return; }
        _s.GameExe = exe; _s.Save(); Render(true);
    }

    private void ConfirmSignOut()
    {
        var yes = Ui.Btn("Sign out", true); var no = Ui.Btn("Cancel");
        var w = new Window { Title = "Sign out", Width = 440, SizeToContent = SizeToContent.Height, Background = Ui.Bg2, WindowStartupLocation = WindowStartupLocation.CenterOwner, CanResize = false };
        w.Content = new Border { Padding = new Thickness(24), Child = Ui.V(14, Ui.T($"Sign out of {_s.Name}?", 18, null, FontWeight.Bold), Ui.T("There is no password: you get a one-time code to sign back in. It works for 30 minutes.", 14, Ui.Text2), Ui.H(8, yes, no)) };
        yes.Click += (_, _) => { w.Close(); _ = Do(async () => { try { _backCode = (await _b.PostAsync("sign-out")).GetProperty("code").GetString() ?? ""; } catch (Told x) when (x.Status == 404) { try { _backCode = (await _b.PostAsync("code")).GetProperty("code").GetString() ?? ""; } catch (Told) { _backCode = ""; } } catch (Told) { _backCode = ""; } _s.Token = ""; _s.Save(); _me = null; _signUp = false; _problem = ""; Render(true); }); };
        no.Click += (_, _) => w.Close();
        w.ShowDialog(this);
    }

    // ================================================================ play

    private Control PlayPage()
    {
        var banned = _me?.Banned == true;
        var ready = _me is not null && _problem.Length == 0 && !banned;
        var m = _me?.Match;
        var servers = _me?.Servers.Count ?? 0;

        // ---- hero ----
        var kicker = Ui.H(8, Ui.Dot(servers > 0 ? Ui.Live : Ui.Warn, 7), Ui.Label(servers > 0 ? $"{_s.Community}  ·  {servers} match server{(servers == 1 ? "" : "s")} live" : $"{_s.Community}  ·  no match server running", servers > 0 ? Ui.Live : Ui.Warn));
        var title = Ui.T(Game.Running ? (m is not null ? $"{m.Mode} on {MapName(m.Map)}" : "You're in the game.") : "Step into the loop.", 56, null, FontWeight.Black);
        title.LineHeight = 62; title.MaxWidth = 720; title.HorizontalAlignment = HorizontalAlignment.Left;
        var sub = Ui.T(banned ? "Your account is banned on this community." : _starting ? "Starting Quantum League..." : Game.Running ? (m is not null ? (m.State == "playing" ? "Match in progress." : "Getting the match ready.") : "Pick a mode in the game's Play menu, or a Custom Match.") : "Every round you play, your past self plays again. Outthink yourself.", 16, Ui.Text2);
        sub.MaxWidth = 560; sub.HorizontalAlignment = HorizontalAlignment.Left;

        var playText = Ui.V(0, Ui.T(Game.Running ? "PLAYING" : _starting ? "STARTING" : "PLAY", 26, Ui.AccentInk, FontWeight.Black, false), Ui.T(banned ? "Account banned" : Game.Running ? "Quantum League is open" : "Opens the game", 12, Ui.B("#5a2b05"), FontWeight.SemiBold, false));
        var play = new Button
        {
            Content = Ui.H(16, Icons.Of(Icons.Play, Ui.AccentInk, 26, 0, true), playText), Width = 300, Height = 74, Padding = new Thickness(28, 0), CornerRadius = new CornerRadius(8),
            Background = Ui.Accent2, BorderThickness = new Thickness(0), IsEnabled = ready && !_starting && !Game.Running, Cursor = new Cursor(StandardCursorType.Hand), VerticalContentAlignment = VerticalAlignment.Center,
        };
        play.Click += (_, _) => StartGame();
        var mm = Ui.Btn("Choose a mode", false, 74); mm.Width = 170; mm.Click += (_, _) => Go("matchmaking");
        var hero = Ui.V(16, kicker, title, sub, Ui.Gap(4), Ui.H(12, play, mm));
        hero.Margin = new Thickness(0, 36, 0, 8);

        // ---- live: modes as lanes ----
        var lanes = new Grid { ColumnDefinitions = new ColumnDefinitions("*,*,*,*") };
        for (var i = 0; i < Modes.Length; i++)
        {
            var (name, icon, queue, _) = Modes[i];
            var q = _me?.Queues.FirstOrDefault(x => string.Equals(x.Name, name, StringComparison.OrdinalIgnoreCase));
            var n = q?.Searching ?? 0;
            var lane = new Button
            {
                HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch, Background = Brushes.Transparent, BorderBrush = Ui.Line, BorderThickness = new Thickness(i == 0 ? 0 : 1, 0, 0, 0),
                CornerRadius = new CornerRadius(0), Padding = new Thickness(i == 0 ? 0 : 20, 4, 16, 4), Cursor = new Cursor(StandardCursorType.Hand),
                Content = Ui.V(6, Ui.H(8, Icons.Of(icon, Ui.AccentText, 16, 2), Ui.T(name, 15, null, FontWeight.Bold, false)),
                    Ui.H(7, Ui.Dot(n > 0 ? Ui.Live : Ui.Text3, 6), Ui.T(n == 0 ? "Nobody searching" : $"{n} of {q!.Need} searching", 12.5, n > 0 ? Ui.Live : Ui.Text3, FontWeight.Medium, false))),
            };
            ToolTip.SetTip(lane, Game.Running ? $"Pick {name} in the game" : $"Start the game and search {name}");
            var (nm, qu) = (name, queue); lane.Click += (_, _) => StartGame(qu, nm);
            Grid.SetColumn(lane, i); lanes.Children.Add(lane);
        }

        // ---- latest update: an article row ----
        var changelog = _me?.Links.GetValueOrDefault("changelog") ?? "";
        var pic = new Border { Width = 250, Height = 140, CornerRadius = new CornerRadius(6), ClipToBounds = true, Child = new Image { Source = Ui.Img("update.png"), Stretch = Stretch.UniformToFill } };
        var notes = Ui.Ghost("Read the patch notes  →", Ui.AccentText); notes.IsVisible = changelog.Length > 0; notes.Click += (_, _) => Open(changelog); notes.Padding = new Thickness(0, 4);
        var article = Ui.V(8, Ui.Label("Latest update", Ui.Live), Ui.T(_me?.NewsTitle is { Length: > 0 } nt ? nt : "Quantum League Revival", 22, null, FontWeight.Bold),
            Ui.T(_me?.News is { Length: > 0 } nw ? nw : "Community-powered. Play, host, and create new matches in the time-loop arena.", 14.5, Ui.Text2), notes);
        article.VerticalAlignment = VerticalAlignment.Center;
        var update = Cols("Auto,24,*", pic, article);

        var left = Ui.V(28, hero, BanCard(), Ui.V(14, Ui.Section("Live now"), lanes), Ui.V(14, Ui.Section("News"), update));
        if (_problem.Length > 0) left.Children.Insert(1, Problem());
        return left;
    }

    // ---- the social rail: party, friends, online, links ----
    private Control SocialRail()
    {
        var rail = new Border { Padding = new Thickness(22, 18, 20, 16) };
        var close = IconButton(Icons.Close, "Close", () => ToggleSocial(false)); close.Width = close.Height = 30;
        var v = Ui.V(24, Ui.Row(Ui.T("Social", 18, null, FontWeight.Black, false), close), PartyInvites(), PartyBlock());
        var friends = Ui.V(2);
        foreach (var f in (_me?.Friends ?? new()).Take(8))
        {
            var state = f.Playing ? ("In a match", Ui.AccentText) : f.Online ? ("Online", Ui.Good) : ("Offline", Ui.Text3);
            var row = Ui.Row(Ui.H(10, Ui.Avatar(f.Name, 28), Ui.V(0, Ui.T(f.Name, 13.5, f.Online ? Ui.Text : Ui.Text3, FontWeight.SemiBold, false), Ui.T(state.Item1, 11.5, state.Item2, FontWeight.Medium, false))), PartyInviteButton(f));
            friends.Children.Add(new Border { Padding = new Thickness(0, 6), Child = row });
        }
        if (friends.Children.Count == 0) friends.Children.Add(Ui.T("No friends yet. Add people by name in Friends.", 13, Ui.Text3));
        var all = Ui.Ghost("All  →", Ui.Text2); all.Click += (_, _) => Go("friends"); all.Padding = new Thickness(0, 4);
        v.Children.Add(Ui.V(10, Ui.Section("Friends", all), friends));

        var on = _me?.Online ?? new();
        var online = new WrapPanel();
        foreach (var n in on.Take(18)) { var a = Ui.Avatar(n, 28); a.Margin = new Thickness(0, 0, 6, 6); ToolTip.SetTip(a, n); online.Children.Add(a); }
        v.Children.Add(Ui.V(10, Ui.Section($"Online · {on.Count}"), on.Count == 0 ? Ui.T("Nobody right now.", 13, Ui.Text3) : online));

        var links = Ui.V(2);
        foreach (var (key, icon, label) in new[] { ("source", Icons.Github, "Source & server kit"), ("guide", Icons.Book, "Setup guide"), ("changelog", Icons.File, "Changelog"), ("discord", Icons.Discord, "Community Discord") })
        {
            if (_me?.Links.GetValueOrDefault(key) is not { Length: > 0 } url) continue;
            var b = new Button { HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch, Background = Brushes.Transparent, BorderThickness = new Thickness(0), Padding = new Thickness(0, 7), Cursor = new Cursor(StandardCursorType.Hand),
                Content = Ui.Row(Ui.H(10, Icons.Of(icon, Ui.Text3, 16), Ui.T(label, 13.5, Ui.Text2, FontWeight.Medium, false)), Icons.Of(Icons.External, Ui.Text3, 13)) };
            b.Click += (_, _) => Open(url);
            links.Children.Add(b);
        }
        if (links.Children.Count > 0) v.Children.Add(Ui.V(6, Ui.Section("Links"), links));
        rail.Child = v;
        return rail;
    }

    /// <summary>Top bar: opens the drawer. Your party's faces, or friends online; a dot when something waits for you.</summary>
    private Control SocialToggle()
    {
        var waiting = (_me?.Requests.Count ?? 0) + (_me?.PartyInvites.Count ?? 0);
        var friendsOn = _me?.Friends.Count(f => f.Online) ?? 0;
        Control face;
        if (_me?.Party is { } party)
        {
            var faces = new StackPanel { Orientation = Orientation.Horizontal, Spacing = -6 };
            foreach (var m in party.Members.Take(4)) { var a = Ui.Avatar(m.Name, 26); a.BorderBrush = Ui.Bg; a.BorderThickness = new Thickness(2); faces.Children.Add(a); }
            face = Ui.H(8, faces, Ui.Label($"Party {party.Members.Count}/4", Ui.Text2));
        }
        else face = Ui.H(8, Icons.Of(Icons.Users, _s.Social ? Ui.Text : Ui.Text2, 19), Ui.Label(friendsOn > 0 ? $"{friendsOn} online" : "Friends", friendsOn > 0 ? Ui.Good : Ui.Text2));
        var g = new Grid { Children = { face } };
        if (waiting > 0) g.Children.Add(new Border { Width = 9, Height = 9, CornerRadius = new CornerRadius(5), Background = Ui.Accent, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(-4, -3, 0, 0) });
        var b = new Button { Content = g, Background = _s.Social ? Ui.Surface3 : Brushes.Transparent, BorderThickness = new Thickness(0), Padding = new Thickness(10, 7), CornerRadius = new CornerRadius(6), Cursor = new Cursor(StandardCursorType.Hand) };
        ToolTip.SetTip(b, _s.Social ? "Hide friends and party" : waiting > 0 ? $"{waiting} waiting for you" : "Friends and party");
        b.Click += (_, _) => ToggleSocial();
        return b;
    }

    private Control PartyInviteButton(Friend f)
    {
        var inParty = _me?.Party?.Members.Any(x => x.Name == f.Name) == true || _me?.Party?.Invited.Contains(f.Name) == true;
        var canInvite = _me?.Banned != true && !inParty && f.Online && (_me?.Party is null || _me.Party.Leader == _s.Name);
        if (inParty) return Ui.Label("In party", Ui.Text3, 10.5);
        if (!canInvite) return new Border();
        var b = IconButton(Icons.UserPlus, "Invite to party", () => _ = Do(async () => { await _b.PostAsync("party-invite", new { name = f.Name }); await RefreshAsync(); Render(true); Toast($"Party invite sent to {f.Name}."); }));
        b.Width = b.Height = 30;
        return b;
    }

    private Control PartyBlock()
    {
        var x = _me?.Party;
        if (x is null) return Ui.V(10, Ui.Section("Party"), Ui.T("Play together: invite online friends below. A party goes into matches together.", 13, Ui.Text3));
        var lead = x.Leader == _s.Name;
        var list = Ui.V(2);
        foreach (var mbr in x.Members)
        {
            var name = Ui.H(10, Ui.Avatar(mbr.Name, 28), Ui.V(0, Ui.H(6, Ui.T(mbr.Name, 13.5, null, FontWeight.SemiBold, false), mbr.Name == x.Leader ? Ui.Label("Leader", Ui.AccentText, 10) : new Border()), Ui.T(mbr.Searching ? "Pressed Play" : "In the menu", 11.5, mbr.Searching ? Ui.Live : Ui.Text3, FontWeight.Medium, false)));
            Control right = new Border();
            if (lead && mbr.Name != _s.Name) { var who = mbr.Name; var k = IconButton(Icons.Close, "Remove from party", () => _ = Post("party-kick", new { name = who })); k.Width = k.Height = 28; right = k; }
            list.Children.Add(new Border { Padding = new Thickness(0, 6), Child = Ui.Row(name, right) });
        }
        foreach (var inv in x.Invited) list.Children.Add(new Border { Padding = new Thickness(0, 6), Child = Ui.H(10, new Border { Width = 28, Height = 28, CornerRadius = new CornerRadius(7), BorderBrush = Ui.Line2, BorderThickness = new Thickness(1), Child = Icons.Of(Icons.Clock, Ui.Text3, 14) }, Ui.V(0, Ui.T(inv, 13.5, Ui.Text2, FontWeight.Medium, false), Ui.T("Invited", 11.5, Ui.Text3, FontWeight.Normal, false))) });
        var n = x.Members.Count;
        var how = n == 2 ? "Leader picks the mode in the game. 1v1: you play each other. 2v2: you're one team. Custom Match: you follow the leader's room."
                : n == 4 ? "Leader picks 2v2 and you four play each other, or a Custom Match."
                : n == 3 ? "Three can play a Custom Match together. One more for a 2v2 among yourselves." : "Waiting for your friends to join.";
        var leave = Ui.Ghost(lead ? "Close" : "Leave", Ui.Crit); leave.Click += (_, _) => _ = Post("party-leave"); leave.Padding = new Thickness(0, 4);
        return Ui.V(10, Ui.Section($"Party · {n}/4", leave), list, Ui.T(how, 12.5, Ui.Text3));
    }

    private Control PartyInvites()
    {
        var list = Ui.V(8);
        foreach (var from in _me?.PartyInvites ?? new())
        {
            var yes = Ui.Btn("Join party", true, 34); yes.Click += (_, _) => _ = Post("party-accept", new { name = from });
            var no = Ui.Btn("Decline", false, 34); no.Click += (_, _) => _ = Post("party-decline", new { name = from });
            list.Children.Add(new Border { Background = Ui.AccentSoft, BorderBrush = Ui.Accent, BorderThickness = new Thickness(3, 0, 0, 0), CornerRadius = new CornerRadius(6), Padding = new Thickness(16, 10),
                Child = Ui.Row(Ui.H(12, Ui.Avatar(from, 30), Ui.T($"{from} invited you to their party", 14.5, null, FontWeight.SemiBold, false)), Ui.H(8, yes, no)) });
        }
        list.IsVisible = list.Children.Count > 0;
        return list;
    }

    // ================================================================ other pages

    private Control MatchmakingPage()
    {
        var banned = _me?.Banned == true;
        var grid = new Grid { ColumnDefinitions = new ColumnDefinitions("*,16,*"), RowDefinitions = new RowDefinitions("Auto,16,Auto") };
        for (var i = 0; i < Modes.Length; i++)
        {
            var (name, icon, queue, about) = Modes[i];
            var q = _me?.Queues.FirstOrDefault(x => string.Equals(x.Name, name, StringComparison.OrdinalIgnoreCase));
            var n = q?.Searching ?? 0;
            var ranked = name.StartsWith("Ranked");
            var go = Ui.Btn(Game.Running ? "Pick it in the game" : $"Play {name}", true, 42); go.IsEnabled = !banned && !_starting && _me is not null && !Game.Running;
            go.Click += (_, _) => StartGame(queue, name);
            go.HorizontalAlignment = HorizontalAlignment.Left;
            var head = Ui.Row(Ui.H(12, new Border { Width = 44, Height = 44, CornerRadius = new CornerRadius(8), Background = ranked ? Ui.AccentSoft : Ui.LiveSoft, Child = Icons.Of(icon, ranked ? Ui.AccentText : Ui.Live, 22, 2) },
                Ui.V(0, Ui.Label(ranked ? "Rated" : "Casual", ranked ? Ui.AccentText : Ui.Live, 10.5), Ui.T(name, 22, null, FontWeight.Black, false))), Ui.H(7, Ui.Dot(n > 0 ? Ui.Live : Ui.Text3, 7), Ui.T(n == 0 ? "Nobody searching" : $"{n} / {q!.Need} searching", 12.5, n > 0 ? Ui.Live : Ui.Text3, FontWeight.SemiBold, false)));
            var panel = Ui.Card(Ui.V(16, head, Ui.T(about, 14, Ui.Text2), go), 22);
            Grid.SetColumn(panel, i % 2 * 2); Grid.SetRow(panel, i / 2 * 2); grid.Children.Add(panel);
        }
        return Ui.V(20, PageHead("Matchmaking", "Choose your arena", "Pick a mode: the game starts and searches for it by itself. With the game open, choose it in the game's Play menu."), BanCard(), grid,
            Ui.T("A match starts as soon as enough players search the same mode. Leaving a running match counts as a loss for your team. A party plays together: see Friends.", 13, Ui.Text3));
    }

    private string _roomSent = "", _friendsSent = "";
    private readonly HashSet<string> _invitesShown = new();
    private static string Take(string file) { if (!File.Exists(file)) return ""; var t = File.ReadAllText(file).Trim(); File.Delete(file); return t; }
    /// <summary>The game's own friend list and invites: friends who are online go to it (friends.txt, invited.txt), clicks come back (invite.txt, accept.txt).</summary>
    private void Friends(string dir)
    {
        if (Take(Path.Combine(dir, "invite.txt")) is { Length: > 0 } to) _ = Post("party-invite", new { name = to });
        if (Take(Path.Combine(dir, "kick.txt")) is { Length: > 0 } out1) { if (_me!.Party?.Leader == _me.Name) _ = Post("party-kick", new { name = out1 }); else Toast("Only the party leader can remove players.", true); }
        if (Take(Path.Combine(dir, "leave.txt")).Length > 0) _ = Do(async () => { await _b.PostAsync("party-leave"); await _b.PostAsync("room-leave"); await RefreshAsync(); });
        if (Take(Path.Combine(dir, "accept.txt")) is { Length: > 0 } from) _ = Post("party-accept", new { name = from });
        if (Take(Path.Combine(dir, "decline.txt")) is { Length: > 0 } no) _ = Post("party-decline", new { name = no });   // NO in the game's popup
        var friends = string.Concat(_me!.Friends.Where(f => f.Online).Select(f => $"{f.Id} {f.Name} {f.Face}\n"));
        if (friends.Length == 0) friends = "-";
        if (friends != _friendsSent) { var f = Path.Combine(dir, "friends.txt"); File.WriteAllText(f + ".new", friends); File.Move(f + ".new", f, true); _friendsSent = friends; }
        foreach (var name in _me.PartyInvites.Where(_invitesShown.Add).ToList()) File.WriteAllText(Path.Combine(dir, "invited.txt"), name);
        _invitesShown.IntersectWith(_me.PartyInvites);
    }

    /// <summary>The room's players to the game (room.txt), which shows them in its own party and Team 1 / Team 2; a seat switched there comes back (seat.txt).</summary>
    private void RoomToGame()
    {
        if (!Game.Running) { _roomSent = _friendsSent = ""; _invitesShown.Clear(); return; }
        var dir = Game.ProfileOf(_s.Name);
        try
        {
            var seat = Path.Combine(dir, "seat.txt");
            if (File.Exists(seat)) { var text = File.ReadAllText(seat).Trim(); File.Delete(seat); if (int.TryParse(text, out var team) && _me?.Lobby is not null) { _ = Post("room-seat", new { team }); return; } }
            Friends(dir);
            var mine = _me!.Lobby?.Seats.FirstOrDefault(x => x.Name == _me.Name);
            // in no room: the party, the leader's friend across from them
            var party = mine is null && _me.Party is { Members.Count: > 1 } pt ? string.Concat(pt.Members.Where(x => x.Name != _me.Name).Select((x, i) => $"{x.Id} {x.Name} {(i + 1) % 2} {x.Face}\n")) : "";
            var guest = _me.Lobby is { Mine: false } || (_me.Party is { Members.Count: > 1 } led && led.Leader != _me.Name);
            var now = $"guest {(guest ? 1 : 0)}\nfollow {(_me.Lobby is { Mine: false } ? 1 : 0)}\n" + (mine is null ? party : $"me {mine.Team}\n" + string.Concat(_me.Lobby!.Seats.Where(x => x != mine).Select(x => $"{x.Id} {x.Name} {x.Team} {x.Face}\n")));
            // the host's Custom Match settings, shown the same in this game
            if (_me.Lobby is { Mine: false, Rules: { Length: > 0 } rules }) now += string.Concat(rules.Split('\n').Select(x => $"rule {x}\n"));
            if (now == _roomSent) return;
            var f = Path.Combine(dir, "room.txt");
            File.WriteAllText(f + ".new", now); File.Move(f + ".new", f, true); _roomSent = now;
        }
        catch (Exception ex) { Log.Write("room.txt: " + ex.Message); }
    }

    private string _roomTold = "";
    private DateTime _asked;
    /// <summary>Every second: opening Custom Match in the game makes a room; when the host starts, the others' games press PLAY by themselves.</summary>
    private async Task RoomTick()
    {
        if (_me is null || _picking || _me.Banned) return;
        if (Game.Running)
        {
            var screen = "";
            try { screen = Take(Path.Combine(Game.ProfileOf(_s.Name), "screen.txt")); } catch (IOException) { }
            var leads = _me.Party is not { Members.Count: > 1 } pt || pt.Leader == _me.Name;
            if (screen == "custom" && leads && _me.Lobby is null && _me.Match is null) { try { await _b.PostAsync("room-open"); await RefreshAsync(); } catch (Told ex) { Log.Write("room: " + ex.Message); } }
            else if (screen == "menu" && _me?.Lobby is { Mine: true, Started: false }) await Post("room-leave");
            // the host's game wrote its Custom Match settings: the others' games show them too
            if (_me?.Lobby is { Mine: true } own)
            {
                var rules = "";
                try { rules = Take(Path.Combine(Game.ProfileOf(_s.Name), "rules.txt")); } catch (IOException) { }
                if (rules.Length > 0 && rules != own.Rules) { try { await _b.PostAsync("room-rules", new { rules }); await RefreshAsync(); } catch (Told ex) { Log.Write("rules: " + ex.Message); } }
            }
            // the party's leader searches: so does this game (the leader's mode counts); they stop: it stops
            if (_me is { Lobby: null, Match: null, Party: { Members.Count: > 1 } p } && p.Leader != _me.Name)
            {
                bool Searching(string n) => p.Members.Any(x => x.Name == n && x.Searching);
                var file = Searching(p.Leader) && !Searching(_me.Name) ? "play.txt" : !Searching(p.Leader) && Searching(_me.Name) ? "stop.txt" : "";
                if (file.Length > 0 && DateTime.UtcNow - _asked > TimeSpan.FromSeconds(8)) { _asked = DateTime.UtcNow; File.WriteAllText(Path.Combine(Game.ProfileOf(_s.Name), file), "go"); }
            }
        }
        RoomToGame();
        if (_me?.Lobby is not { } r) { _roomTold = ""; if (_me?.Party is { Members.Count: > 1 }) await RefreshAsync(); return; }
        if (r.Started && !r.Mine && r.State is "ready" or "playing" && _me.Room == r.Code)
        {
            if (Game.Running) { if (DateTime.UtcNow - _asked > TimeSpan.FromSeconds(8)) { _asked = DateTime.UtcNow; try { File.WriteAllText(Path.Combine(Game.ProfileOf(_s.Name), "play.txt"), "play"); } catch (Exception ex) { Log.Write("play.txt: " + ex.Message); } } }
            else if (_roomTold != r.Code) { _roomTold = r.Code; Toast($"{r.Owner} started the match: press PLAY."); }
        }
        await RefreshAsync();   // who sits where changes quickly
    }

    private async void LoadRanks(string kind)
    {
        _rankKind = kind;
        await Do(async () => { var r = await _b.PostAsync("leaderboard", new { kind }); _ranks = System.Text.Json.JsonSerializer.Deserialize<List<Rank>>(r.GetProperty("entries"), new System.Text.Json.JsonSerializerOptions(System.Text.Json.JsonSerializerDefaults.Web)); });
        Render(true);
    }

    private Control RanksPage()
    {
        var tabs = Ui.H(4);
        foreach (var k in new[] { "ranked", "casual" })
        {
            var on = k == _rankKind;
            var b = new Button { Content = Ui.Label(k == "ranked" ? "Ranked" : "Casual", on ? Ui.AccentInk : Ui.Text2, 12), Background = on ? Ui.Accent2 : Ui.Surface3, BorderThickness = new Thickness(0), CornerRadius = new CornerRadius(5), Padding = new Thickness(14, 8), Cursor = new Cursor(StandardCursorType.Hand) };
            b.Click += (_, _) => LoadRanks(k); tabs.Children.Add(b);
        }
        var list = _ranks ?? new();
        var podium = new Grid { ColumnDefinitions = new ColumnDefinitions("*,16,*,16,*") };
        string[] medals = { "#f5c542", "#c7d2dc", "#d88b4a" };
        for (var i = 0; i < Math.Min(3, list.Count); i++)
        {
            var x = list[i];
            var me = x.UserName == _s.Name;
            var p = Ui.Card(Ui.V(10, Ui.Row(Ui.Label($"#{x.Position}", Ui.B(medals[i]), 14), me ? Ui.Label("You", Ui.AccentText) : new Border()), Ui.H(12, Ui.Avatar(x.UserName, 44), Ui.V(0, Ui.T(x.UserName, 18, null, FontWeight.Bold, false), Ui.T($"{x.Wins} wins · {x.Losses} losses", 12.5, Ui.Text3, FontWeight.Normal, false))), Ui.H(6, Ui.T(x.Elo.ToString(), 34, null, FontWeight.Black, false), Ui.Label("rating"))), 20);
            p.BorderBrush = Ui.B(medals[i]); p.BorderThickness = new Thickness(0, 3, 0, 0);
            Grid.SetColumn(p, i * 2); podium.Children.Add(p);
        }
        var rows = Ui.V(0, ListRow(Line("#", "Player", "Rating", "Solo wins", "Solo losses", Ui.Text3, true), 8));
        foreach (var x in list.Skip(3))
            rows.Children.Add(ListRow(Line(x.Position.ToString(), x.UserName, x.Elo.ToString(), x.Wins.ToString(), x.Losses.ToString(), x.UserName == _s.Name ? Ui.AccentText : Ui.Text, false), 10));
        var body = Ui.V(20, PageHead("Leaderboard", _rankKind == "ranked" ? "Ranked standings" : "Casual standings", "Everyone in this community, by rating.", tabs));
        if (_ranks is null) body.Children.Add(Ui.T("Loading...", 14, Ui.Text3));
        else if (list.Count == 0) body.Children.Add(Ui.T("Nobody yet. Play a match to be the first.", 14, Ui.Text3));
        else { body.Children.Add(podium); if (list.Count > 3) body.Children.Add(rows); }
        return body;
    }

    private static Control Line(string a, string b, string c, string d, string e, IBrush color, bool head)
    {
        var g = new Grid { ColumnDefinitions = new ColumnDefinitions("60,*,120,130,130") };
        var i = 0;
        foreach (var t in new[] { a, b, c, d, e })
        {
            Control x = head ? Ui.Label(t) : i == 1 ? Ui.H(10, Ui.Avatar(t, 26), Ui.T(t, 14, color, FontWeight.SemiBold, false)) : Ui.T(t, 14, i == 2 ? color : Ui.Text2, i == 2 ? FontWeight.Bold : FontWeight.Medium, false);
            x.VerticalAlignment = VerticalAlignment.Center; Grid.SetColumn(x, i++); g.Children.Add(x);
        }
        return g;
    }

    private Control HistoryPage()
    {
        int S(string k) => _me?.Stat(k) ?? 0;
        var wins = S("rankedSingleWins") + S("rankedDoublesWins") + S("casualSingleWins") + S("casualDoublesWins");
        var losses = S("rankedSingleLosses") + S("rankedDoublesLosses") + S("casualSingleLosses") + S("casualDoublesLosses");
        Control Stat(string label, string value, IBrush? c = null) => Ui.V(2, Ui.T(value, 36, c ?? Ui.Text, FontWeight.Black, false), Ui.Label(label));
        var strip = new Grid { ColumnDefinitions = new ColumnDefinitions("*,*,*,*,*") };
        var stats = new[] { Stat("Ranked rating", S("rankedElo").ToString(), Ui.AccentText), Stat("Casual rating", S("casualElo").ToString()), Stat("Wins", wins.ToString(), Ui.Good), Stat("Losses", losses.ToString()), Stat("Win rate", wins + losses == 0 ? "–" : $"{100 * wins / (wins + losses)}%") };
        for (var i = 0; i < stats.Length; i++) { var c = new Border { BorderBrush = Ui.Line, BorderThickness = new Thickness(i == 0 ? 0 : 1, 0, 0, 0), Padding = new Thickness(i == 0 ? 0 : 20, 0, 0, 0), Child = stats[i] }; Grid.SetColumn(c, i); strip.Children.Add(c); }

        var list = Ui.V(0);
        foreach (var h in _me?.History ?? new())
        {
            var me = h.Players.FirstOrDefault(p => p.Name == _s.Name);
            if (me is null) continue;
            var change = me.After - me.Before;
            var others = string.Join(" + ", h.Players.Where(p => p.Team != me.Team).Select(p => p.Name));
            var mates = string.Join(" + ", h.Players.Where(p => p.Team == me.Team && p.Name != me.Name).Select(p => p.Name));
            var mark = new Border { Width = 4, Height = 40, CornerRadius = new CornerRadius(2), Background = me.Won ? Ui.Good : Ui.Crit };
            var left = Ui.H(16, mark, Ui.V(2, Ui.H(10, Ui.Label(me.Won ? "Victory" : "Defeat", me.Won ? Ui.Good : Ui.Crit, 11), Ui.T($"vs {others}{(mates.Length > 0 ? "  ·  with " + mates : "")}", 15, null, FontWeight.SemiBold, false)),
                Ui.T($"{h.Mode}  ·  {MapName(h.Map)}  ·  {DateTimeOffset.FromUnixTimeMilliseconds(h.At).ToLocalTime():MMM d, h:mm tt}{(h.Reason == "Forfeit" ? "  ·  forfeit" : "")}", 12.5, Ui.Text3)));
            var right = change == 0 ? (Control)new Border() : Ui.V(0, Ui.T($"{(change > 0 ? "+" : "")}{change}", 18, change > 0 ? Ui.Good : Ui.Crit, FontWeight.Black, false), Ui.T(me.After.ToString(), 11.5, Ui.Text3, FontWeight.Normal, false));
            list.Children.Add(ListRow(Ui.Row(left, right)));
        }
        if (list.Children.Count == 0) list.Children.Add(Ui.T("No matches yet. Your results show up here.", 14, Ui.Text3));
        return Ui.V(24, PageHead("History", "Your record", "Ratings, wins and your last matches here."), Ui.Card(strip, 24), Ui.V(6, Ui.Section("Recent matches"), list));
    }

    private Control FriendsPage()
    {
        var banned = _me?.Banned == true;
        var name = Ui.Input("Add a friend by player name"); name.Width = 300; var add = Ui.Btn("Send request", true, 40); add.IsEnabled = !banned;
        void Act() => _ = Do(async () => { var n = (name.Text ?? "").Trim(); await _b.PostAsync("friend-add", new { name = n }); name.Text = ""; await RefreshAsync(); Render(true); Toast($"Friend request sent to {n}."); });
        add.Click += (_, _) => Act(); name.KeyDown += (_, e) => { if (e.Key == Key.Enter && !banned) Act(); };
        Button Small(string text, bool primary, Action a) { var b = Ui.Btn(text, primary, 30); b.IsEnabled = !banned; b.Padding = new Thickness(12, 0); b.Click += (_, _) => a(); return b; }

        var friends = Ui.V(0);
        foreach (var f in _me?.Friends ?? new())
        {
            var state = f.Playing ? ("In a match", Ui.AccentText) : f.Online ? ("Online", Ui.Good) : ("Offline", Ui.Text3);
            var inParty = _me?.Party?.Members.Any(x => x.Name == f.Name) == true || _me?.Party?.Invited.Contains(f.Name) == true;
            var invite = Small(inParty ? "In party" : "Invite to party", !inParty, () => _ = Do(async () => { await _b.PostAsync("party-invite", new { name = f.Name }); await RefreshAsync(); Render(true); Toast($"Party invite sent to {f.Name}."); }));
            invite.IsEnabled = !banned && !inParty && f.Online && (_me?.Party is null || _me.Party.Leader == _s.Name);
            var remove = Ui.Ghost("Remove", Ui.Text3); remove.Click += (_, _) => _ = Post("friend-remove", new { name = f.Name });
            friends.Children.Add(ListRow(Ui.Row(Ui.H(12, Ui.Avatar(f.Name, 36), Ui.V(0, Ui.T(f.Name, 15, null, FontWeight.SemiBold, false), Ui.H(6, Ui.Dot(state.Item2, 6), Ui.T($"{state.Item1}  ·  Level {f.Level}", 12.5, Ui.Text3, FontWeight.Normal, false)))), Ui.H(8, invite, remove))));
        }
        if ((_me?.Friends.Count ?? 0) == 0) friends.Children.Add(Ui.T("No friends yet. Add someone by their player name above.", 14, Ui.Text3));

        var requests = Ui.V(0);
        foreach (var r in _me?.Requests ?? new()) requests.Children.Add(ListRow(Ui.Row(Ui.H(10, Ui.Avatar(r, 30), Ui.V(0, Ui.T(r, 14, null, FontWeight.SemiBold, false), Ui.T("Wants to be friends", 12, Ui.Text3, FontWeight.Normal, false))), Ui.H(6, Small("Accept", true, () => _ = Post("friend-accept", new { name = r })), Small("Decline", false, () => _ = Post("friend-remove", new { name = r }))))));
        foreach (var r in _me?.Sent ?? new()) requests.Children.Add(ListRow(Ui.Row(Ui.H(10, Ui.Avatar(r, 30), Ui.V(0, Ui.T(r, 14, Ui.Text2, FontWeight.Medium, false), Ui.T("Waiting for an answer", 12, Ui.Text3, FontWeight.Normal, false))), Small("Cancel", false, () => _ = Post("friend-remove", new { name = r })))));
        if (requests.Children.Count == 0) requests.Children.Add(Ui.T("Nothing waiting.", 13.5, Ui.Text3));

        var left = Ui.V(20, Ui.H(10, name, add), Ui.V(6, Ui.Section($"Friends · {_me?.Friends.Count ?? 0}"), friends));
        var right = Ui.V(26, PartyBlock(), Ui.V(6, Ui.Section("Requests"), requests));
        return Ui.V(20, PageHead("Friends", "Your people", "See who's online, and bring them into your party."), BanCard(), PartyInvites(), Cols("*,40,340", left, right));
    }

    private Control ServersPage()
    {
        var list = Ui.V(0, ListRow(Line("", "Machine", "Matches", "State", "", Ui.Text3, true), 8));
        foreach (var x in _me?.Servers ?? new())
            list.Children.Add(ListRow(Line("", x.Name, $"{x.Running} / {x.Capacity}", x.Paused ? "Paused" : x.Running >= x.Capacity ? "Full" : "Open", "", x.Paused ? Ui.Text3 : Ui.Text, false)));
        if ((_me?.Servers.Count ?? 0) == 0) list.Children.Add(Ui.T("No match server is running right now.", 14, Ui.Text3));
        var host = Uri.TryCreate(_s.Address, UriKind.Absolute, out var u) ? (u.IsDefaultPort ? u.Host : $"{u.Host}:{u.Port}") : _s.Address;
        var invite = $"{Program.Scheme}://connect/{(_s.Address.StartsWith("https") ? _s.Address : host)}";
        var copy = Ui.Btn("Copy invite link", true); copy.Click += async (_, _) => { if (Clipboard is { } cb) await cb.SetTextAsync(invite); Toast("Invite link copied"); };
        var other = Ui.Btn("Other community"); other.Click += (_, _) => ConfirmOther();
        var community = Ui.Card(Ui.Row(Ui.V(4, Ui.Label("Community"), Ui.T(_s.Community, 22, null, FontWeight.Bold, false), Ui.T($"{_s.Address}  ·  {_me?.Online.Count ?? 0} online  ·  {_me?.ActiveMatches ?? 0} matches", 13, Ui.Text3)), Ui.H(8, copy, other)), 24);
        return Ui.V(20, PageHead("Server browser", "Where matches run", "Matches go to whichever machine has room. Anyone can host a community with the Self-Host kit."), community, Ui.V(6, Ui.Section("Match servers"), list));
    }

    private void ConfirmOther() => PickCommunity();
    private void PickCommunity() { _picking = true; _draftAddress = ""; _problem = ""; Render(true); _scroll.Offset = default; }

    private Control SettingsPage()
    {
        var win = Ui.Switch(_s.Windowed); win.IsCheckedChanged += (_, _) => { _s.Windowed = win.IsChecked == true; _s.Save(); };
        var pick = Ui.Btn("Change"); pick.Click += (_, _) => PickGame();
        var other = Ui.Btn("Other community"); other.Click += (_, _) => ConfirmOther();
        var leave = Ui.Btn("Sign out"); leave.Click += (_, _) => ConfirmSignOut();
        var logs = Ui.Btn("Open folder"); logs.Click += (_, _) => Open(Settings.Folder);
        var codeText = Ui.T("", 34, Ui.AccentText, FontWeight.Black); codeText.IsVisible = false;
        var code = Ui.Btn("Get a code", true); code.Click += (_, _) => _ = Do(async () => { codeText.Text = (await _b.PostAsync("code")).GetProperty("code").GetString(); codeText.IsVisible = true; });
        Control Row(string a, string b, Control c) => ListRow(Ui.Row(Ui.V(2, Ui.T(a, 15, null, FontWeight.SemiBold), Ui.T(b, 12.5, Ui.Text3)), c), 16);
        return Ui.V(24, PageHead("Settings", "Settings", $"Quantum League Revival {Program.Version}"),
            Ui.V(4, Ui.Section("Game"), Row("Play in a window", "Off: the game's own video settings", win), Row("Quantum League", _s.GameExe, pick)),
            Ui.V(4, Ui.Section("Account"), Row(_s.Name, $"Signed in on {_s.Community}", leave), Row("Use your account on another PC", "There are no passwords. Type this one-time code into the launcher there (30 minutes).", code), codeText),
            Ui.V(4, Ui.Section("Community"), Row(_s.Community, _s.Address, other), Row("Launcher log", "For when something goes wrong", logs)));
    }
}
