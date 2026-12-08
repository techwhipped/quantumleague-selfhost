using Avalonia;
using Avalonia.Animation;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Layout;
using Avalonia.Media;

namespace QLSelfHost;

/// <summary>
/// Quantum League Revival's design system, shared with the admin page (backend/admin.html uses the same tokens):
/// near-black slate, the key art as a faded backdrop, one orange accent (actions only), cyan for "live" signals, uppercase spaced labels,
/// thin dividers rather than boxes. Spacing steps: 4, 8, 12, 16, 24, 32.
/// </summary>
public static class Ui
{
    public static readonly IBrush
        Bg = B("#0a0d12"), Bg2 = B("#0e131a"),
        Surface = B("#d9121821"), Surface2 = B("#e6171f2a"), Surface3 = B("#1d2733"), Hover = B("#14ffffff"),
        Line = B("#1f2a36"), Line2 = B("#2b3846"),
        Text = B("#eef2f6"), Text2 = B("#a9b6c4"), Text3 = B("#6c7a89"),
        Accent = B("#ff8a1f"), AccentInk = B("#140a02"), AccentSoft = B("#26ff8a1f"), AccentText = B("#ffa552"),
        Live = B("#4cc9f0"), LiveSoft = B("#224cc9f0"),
        Good = B("#38d27a"), GoodSoft = B("#2238d27a"), Warn = B("#f5c542"), WarnSoft = B("#26f5c542"), Crit = B("#ff5d5d"), CritSoft = B("#26ff5d5d");
    /// <summary>The one gradient: primary actions (PLAY).</summary>
    public static readonly IBrush Accent2 = Grad("#ffa13a", "#ff7a12");
    // older names, kept so every page reads the same tokens
    public static IBrush Cyan => Live;
    public static IBrush Glow => Line2;

    public static IBrush Grad(string a, string b, bool vertical = false) => new LinearGradientBrush
    {
        StartPoint = new RelativePoint(0, 0, RelativeUnit.Relative), EndPoint = new RelativePoint(vertical ? 0 : 1, 1, RelativeUnit.Relative),
        GradientStops = { new GradientStop(Color.Parse(a), 0), new GradientStop(Color.Parse(b), 1) },
    };
    public static IBrush Fade(string color, double fromAlpha, double toAlpha, bool vertical, double end = 1)
    {
        var c = Color.Parse(color);
        return new LinearGradientBrush
        {
            StartPoint = new RelativePoint(0, 0, RelativeUnit.Relative), EndPoint = new RelativePoint(vertical ? 0 : 1, vertical ? 1 : 0, RelativeUnit.Relative),
            GradientStops = { new GradientStop(Color.FromArgb((byte)(fromAlpha * 255), c.R, c.G, c.B), 0), new GradientStop(Color.FromArgb((byte)(toAlpha * 255), c.R, c.G, c.B), end) },
        };
    }
    public static IBrush B(string hex) => new SolidColorBrush(Color.Parse(hex));

    public static TextBlock T(string text, double size = 14, IBrush? color = null, FontWeight weight = FontWeight.Normal, bool wrap = true) => new()
    {
        Text = text, FontSize = size, Foreground = color ?? Text, FontWeight = weight,
        TextWrapping = wrap ? TextWrapping.Wrap : TextWrapping.NoWrap, TextTrimming = wrap ? TextTrimming.None : TextTrimming.CharacterEllipsis,
    };

    /// <summary>A small uppercase label (sections, column heads, kickers).</summary>
    public static TextBlock Label(string text, IBrush? color = null, double size = 11.5) => new()
    {
        Text = text.ToUpperInvariant(), FontSize = size, Foreground = color ?? Text3, FontWeight = FontWeight.Bold, LetterSpacing = 1.4, TextTrimming = TextTrimming.CharacterEllipsis,
    };

    /// <summary>A section heading: label, a hairline, an optional thing on the right.</summary>
    public static Control Section(string title, Control? right = null)
    {
        var g = new Grid { ColumnDefinitions = new ColumnDefinitions("Auto,*,Auto"), Margin = new Thickness(0, 0, 0, 4) };
        var l = Label(title); l.VerticalAlignment = VerticalAlignment.Center; g.Children.Add(l);
        var line = new Border { Height = 1, Background = Line, Margin = new Thickness(14, 0), VerticalAlignment = VerticalAlignment.Center }; Grid.SetColumn(line, 1); g.Children.Add(line);
        if (right is not null) { right.VerticalAlignment = VerticalAlignment.Center; Grid.SetColumn(right, 2); g.Children.Add(right); }
        return g;
    }

    /// <summary>A quiet panel: barely lighter than the page, a hairline edge.</summary>
    public static Border Card(Control child, double pad = 20) => new()
    {
        Background = Surface, BorderBrush = Line, BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(10), Padding = new Thickness(pad), Child = child,
    };
    public static Border GlowCard(Control child, double pad = 20) => Card(child, pad);

    public static StackPanel V(double spacing, params Control[] children) { var p = new StackPanel { Spacing = spacing }; foreach (var c in children) p.Children.Add(c); return p; }
    public static StackPanel H(double spacing, params Control[] children)
    {
        var p = new StackPanel { Orientation = Orientation.Horizontal, Spacing = spacing };
        foreach (var c in children) { c.VerticalAlignment = VerticalAlignment.Center; p.Children.Add(c); }
        return p;
    }

    private static readonly Transitions Soft = new() { new BrushTransition { Property = Border.BackgroundProperty, Duration = TimeSpan.FromMilliseconds(140) } };

    public static Button Btn(string text, bool primary = false, double height = 38)
    {
        var b = new Button
        {
            Content = new TextBlock { Text = text, FontWeight = FontWeight.SemiBold, FontSize = 13.5, VerticalAlignment = VerticalAlignment.Center },
            Height = height, Padding = new Thickness(16, 0), CornerRadius = new CornerRadius(6),
            Background = primary ? Accent2 : Surface3, Foreground = primary ? AccentInk : Text,
            BorderThickness = new Thickness(primary ? 0 : 1), BorderBrush = Line2,
            VerticalContentAlignment = VerticalAlignment.Center, Cursor = new Cursor(StandardCursorType.Hand),
        };
        return b;
    }
    /// <summary>Text-only button (links, quiet actions).</summary>
    public static Button Ghost(string text, IBrush? color = null, double size = 13)
    {
        return new Button
        {
            Content = new TextBlock { Text = text, FontSize = size, FontWeight = FontWeight.SemiBold, Foreground = color ?? Text2 }, Background = Brushes.Transparent, BorderThickness = new Thickness(0),
            Padding = new Thickness(6, 4), CornerRadius = new CornerRadius(5), Cursor = new Cursor(StandardCursorType.Hand),
        };
    }

    public static TextBox Input(string watermark, string text = "") => new()
    {
        Watermark = watermark, Text = text, Height = 40, FontSize = 14, Background = B("#0d1218"), BorderBrush = Line2,
        CornerRadius = new CornerRadius(6), Padding = new Thickness(12, 9), VerticalContentAlignment = VerticalAlignment.Center,
    };

    /// <summary>A status: a dot plus a word, never colour alone.</summary>
    public static Control Pill(string text, IBrush fg, IBrush bg) => new Border
    {
        Background = bg, CornerRadius = new CornerRadius(4), Padding = new Thickness(8, 3, 9, 3), VerticalAlignment = VerticalAlignment.Center,
        Child = H(6, Dot(fg, 6), new TextBlock { Text = text, Foreground = fg, FontSize = 11.5, FontWeight = FontWeight.Bold }),
    };
    public static Border Dot(IBrush color, double size = 8) => new() { Width = size, Height = size, CornerRadius = new CornerRadius(size), Background = color, VerticalAlignment = VerticalAlignment.Center };

    public static Border Avatar(string name, double size = 34)
    {
        var initials = string.Concat((name ?? "?").Where(char.IsLetterOrDigit).Take(2)).ToUpperInvariant();
        if (initials.Length == 0) initials = "?";
        var hue = (int)((uint)(name ?? "").Aggregate(17, (h, c) => h * 31 + c) % 360);
        return new Border
        {
            Width = size, Height = size, CornerRadius = new CornerRadius(size / 4), Background = new SolidColorBrush(HsvColor.FromHsv(hue, .55, .38).ToRgb()),
            Child = new TextBlock { Text = initials, Foreground = Brushes.White, FontWeight = FontWeight.Bold, FontSize = size * 0.36, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center },
        };
    }

    /// <summary>A picture shipped inside the launcher (assets/).</summary>
    public static Avalonia.Media.Imaging.Bitmap Img(string name) => new(typeof(Ui).Assembly.GetManifestResourceStream("QLSelfHost.assets." + name)!);

    public static Control Gap(double h) => new Border { Height = h };
    public static ToggleSwitch Switch(bool on) => new() { IsChecked = on, OnContent = "", OffContent = "", MinWidth = 0 };

    public static Grid Row(Control left, Control right)
    {
        var g = new Grid { ColumnDefinitions = new ColumnDefinitions("*,Auto") };
        left.VerticalAlignment = VerticalAlignment.Center;
        g.Children.Add(left);
        Grid.SetColumn(right, 1);
        right.VerticalAlignment = VerticalAlignment.Center;
        g.Children.Add(right);
        return g;
    }

    public static Border Divider() => new() { Height = 1, Background = Line, Margin = new Thickness(0, 2) };
}

/// <summary>A filled circle (status dots).</summary>
public sealed class Ellipse : Border
{
    public IBrush? Fill { get => Background; set => Background = value; }
    public Ellipse() { CornerRadius = new CornerRadius(999); }
}
