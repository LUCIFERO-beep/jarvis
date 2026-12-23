// J.A.R.V.I.S desktop launcher: starts the local server hidden if needed, then opens the app window (Edge --app).
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading;
using System.Drawing;
using System.Windows.Forms;

static class JarvisLauncher
{
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();

    delegate bool EnumProc(IntPtr h, IntPtr l);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
    [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
    [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);

    // One app window only: if a J.A.R.V.I.S app window already exists, restore and focus it.
    static bool FocusExisting()
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows((h, l) =>
        {
            var t = new System.Text.StringBuilder(128); GetWindowText(h, t, 128);
            var c = new System.Text.StringBuilder(64); GetClassName(h, c, 64);
            if (t.ToString() == "J.A.R.V.I.S" && c.ToString() == "Chrome_WidgetWin_1") { found = h; return false; }
            return true;
        }, IntPtr.Zero);
        if (found == IntPtr.Zero) return false;
        ShowWindow(found, 9); SetForegroundWindow(found);
        return true;
    }

    const string Url = "http://127.0.0.1:7700/";
    const string Health = "http://127.0.0.1:7700/api/health";

    static bool Healthy()
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create(Health);
            req.Timeout = 700; req.ReadWriteTimeout = 700; req.Proxy = null;
            using (var res = (HttpWebResponse)req.GetResponse())
                return res.StatusCode == HttpStatusCode.OK;
        }
        catch { return false; }
    }

    static string FindOnPath(string exe)
    {
        var path = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (var dir in path.Split(';'))
        {
            if (dir.Trim().Length == 0) continue;
            try { var p = Path.Combine(dir.Trim().Trim('"'), exe); if (File.Exists(p)) return p; } catch { }
        }
        return null;
    }

    static string FirstExisting(params string[] paths)
    {
        foreach (var p in paths) if (!string.IsNullOrEmpty(p) && File.Exists(p)) return p;
        return null;
    }

    [STAThread]
    static int Main(string[] args)
    {
        try { SetProcessDPIAware(); } catch { }
        var appDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        var dataDir = Environment.GetEnvironmentVariable("JARVIS_DATA_DIR");
        if (string.IsNullOrEmpty(dataDir)) dataDir = @"C:\JARVIS_DATA";

        if (!Healthy())
        {
            var node = FindOnPath("node.exe") ?? FirstExisting(
                @"C:\Program Files\nodejs\node.exe",
                @"C:\Program Files (x86)\nodejs\node.exe");
            if (node == null)
            {
                MessageBox.Show("Node.js 22.5 or newer is required: https://nodejs.org", "J.A.R.V.I.S", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
            var logs = Path.Combine(appDir, "logs");
            Directory.CreateDirectory(logs);
            var psi = new ProcessStartInfo(node, "src\\server.js")
            {
                WorkingDirectory = appDir, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardError = true,
            };
            psi.EnvironmentVariables["JARVIS_DATA_DIR"] = dataDir;
            psi.EnvironmentVariables["JARVIS_QUIET"] = "1";
            var srv = new Process { StartInfo = psi };
            var gate = new object();
            DataReceivedEventHandler sink = (s, e) =>
            {
                if (e.Data == null) return;
                lock (gate)
                {
                    try { File.AppendAllText(Path.Combine(logs, "desktop-server.log"), DateTime.Now.ToString("s") + " " + e.Data + Environment.NewLine); } catch { }
                }
            };
            srv.OutputDataReceived += sink; srv.ErrorDataReceived += sink;
            srv.Start(); srv.BeginOutputReadLine(); srv.BeginErrorReadLine();

            var ready = false;
            for (int i = 0; i < 60 && !ready; i++)
            {
                if (srv.HasExited) break;
                if (Healthy()) { ready = true; break; }
                Thread.Sleep(400);
            }
            if (!ready)
            {
                MessageBox.Show("The J.A.R.V.I.S server did not start. See logs\\desktop-server.log in the app folder.", "J.A.R.V.I.S", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 2;
            }
        }

        try { if (FocusExisting()) return 0; } catch { }
        var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"JARVIS\EdgeApp");
        Directory.CreateDirectory(profile);
        var edge = FirstExisting(
            @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            @"C:\Program Files\Microsoft\Edge\Application\msedge.exe");
        var electron = Path.Combine(appDir, @"node_modules\electron\dist\electron.exe");
        try
        {
            // Transparent desktop overlay host (Electron): real per-pixel transparency and
            // click-through, matching ITACHI's Spatial surface. Set JARVIS_WINDOW=edge to use
            // the older opaque Edge app window instead.
            var preferEdge = string.Equals(Environment.GetEnvironmentVariable("JARVIS_WINDOW"), "edge", StringComparison.OrdinalIgnoreCase);
            if (!preferEdge && File.Exists(electron))
            {
                try
                {
                    using (var key = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\DirectX\UserGpuPreferences"))
                        key.SetValue(electron, "GpuPreference=2;", Microsoft.Win32.RegistryValueKind.String);
                }
                catch { }
                var overlayApp = Path.Combine(appDir, @"desktop\electron");
                Process.Start(new ProcessStartInfo(electron, "\"" + overlayApp + "\"") { UseShellExecute = false, WorkingDirectory = appDir });
            }
            else if (edge != null)
            {
                // Fallback: borderless full-screen Edge app window (opaque).
                var a = "--app=" + Url + " --start-fullscreen --user-data-dir=\"" + profile + "\" --no-first-run --no-default-browser-check --disable-features=msEdgeSidebarV2";
                Process.Start(new ProcessStartInfo(edge, a) { UseShellExecute = false, WorkingDirectory = appDir });
            }
            else
            {
                Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true });
            }
        }
        catch (Exception ex)
        {
            MessageBox.Show("Could not open the app window: " + ex.Message + "\nOpen " + Url + " in your browser.", "J.A.R.V.I.S", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return 3;
        }
        return 0;
    }
}
