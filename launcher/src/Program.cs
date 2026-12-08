using System.IO.Pipes;
using System.Text;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Controls.ApplicationLifetimes;
using Avalonia.Controls.Presenters;
using Avalonia.Data;
using Avalonia.Styling;
using Avalonia.Themes.Fluent;
using Avalonia.Threading;

namespace QLSelfHost;

internal static class Program
{
    public const string Version = "1.0.1";
    public const string Scheme = "quantumleague-selfhost";
    private static readonly string Pipe = "ql-selfhost-" + Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(Settings.Folder)))[..12];
    /// <summary>The address from an invite link the launcher was opened with ("" otherwise).</summary>
    public static string StartLink { get; private set; } = "";

    [STAThread]
    public static void Main(string[] args)
    {
        StartLink = args.Select(Backend.AddressFromLink).FirstOrDefault(a => a.Length > 0) ?? "";
        // One window at a time: a second start (or an invite link) goes to the open one.
        try { using var c = new NamedPipeClientStream(".", Pipe, PipeDirection.Out); c.Connect(300); c.Write(Encoding.UTF8.GetBytes(StartLink.Length > 0 ? StartLink : "show")); return; } catch { /* the first one */ }
        _ = Task.Run(Listen);
        try
        {
            if (OperatingSystem.IsLinux()) { if (Environment.GetEnvironmentVariable("QL_LAUNCHER_DATA") is null) Linux.Register(Scheme); }
            else
            {
            using var k = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(@"Software\Classes\" + Scheme);
            k.SetValue("", "URL:Quantum League Revival community link"); k.SetValue("URL Protocol", "");
            using var cmd = k.CreateSubKey(@"shell\open\command"); cmd.SetValue("", $"\"{Environment.ProcessPath}\" \"%1\"");
            }
        }
        catch (Exception ex) { Log.Write("link: " + ex.Message); }
        AppBuilder.Configure<App>().UsePlatformDetect().With(new X11PlatformOptions { WmClass = "QuantumLeague-SelfHost" }).WithInterFont().StartWithClassicDesktopLifetime(args);
    }

    private static async Task Listen()
    {
        while (true)
        {
            try
            {
                using var s = new NamedPipeServerStream(Pipe, PipeDirection.In, 1);
                await s.WaitForConnectionAsync();
                var buf = new byte[512];
                var msg = Encoding.UTF8.GetString(buf, 0, await s.ReadAsync(buf));
                Dispatcher.UIThread.Post(() => App.Window?.OnHandOff(msg));
            }
            catch { await Task.Delay(500); }
        }
    }
}

public sealed class App : Application
{
    public static MainWindow? Window { get; private set; }
    public override void Initialize() { Styles.Add(new FluentTheme()); RequestedThemeVariant = ThemeVariant.Dark;
        // buttons keep their own colours under the mouse (the theme turns them grey, which looks switched off)
        foreach (var state in new[] { ":pointerover", ":pressed" })
            Styles.Add(new Style(x => x.OfType<Button>().Class(state).Template().OfType<ContentPresenter>().Name("PART_ContentPresenter"))
            {
                Setters = { new Setter(ContentPresenter.BackgroundProperty, new TemplateBinding(Avalonia.Controls.Primitives.TemplatedControl.BackgroundProperty)), new Setter(Visual.OpacityProperty, state == ":pressed" ? .7 : .88) },
            });
    }
    public override void OnFrameworkInitializationCompleted()
    {
        AppDomain.CurrentDomain.UnhandledException += (_, e) => Log.Write("unhandled: " + e.ExceptionObject);
        TaskScheduler.UnobservedTaskException += (_, e) => { Log.Write("unobserved: " + e.Exception.Message); e.SetObserved(); };
        if (ApplicationLifetime is IClassicDesktopStyleApplicationLifetime d) d.MainWindow = Window = new MainWindow();
        base.OnFrameworkInitializationCompleted();
    }
}
