// JavVault.exe: JavVault as an icon next to the clock instead of a window. Optional; it does the
// same as "Open library.cmd". Built by build.cmd with the C# compiler that is part of Windows,
// which only knows C# 5.
//
//   JavVault.exe           opens JavVault; started again, it does what Open does
//   JavVault.exe --wait    only sits next to the clock until Open is chosen
//   JavVault.exe --exit    does what Exit does in the one that is running
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("JavVault")]
[assembly: AssemblyProduct("JavVault")]
[assembly: AssemblyVersion("1.0.0.0")]

static class Program {
  [STAThread]
  static void Main(string[] args) {
    string home = AppDomain.CurrentDomain.BaseDirectory;
    bool wait = Array.IndexOf(args, "--wait") >= 0;
    bool exit = Array.IndexOf(args, "--exit") >= 0;
    // One per folder and user.
    string name = "JavVault-" + BitConverter.ToString(SHA1.Create().ComputeHash(
      Encoding.UTF8.GetBytes(home.ToLowerInvariant()))).Replace("-", "").Substring(0, 16);
    bool first;
    using (new Mutex(true, name, out first))
    using (var openSignal = new EventWaitHandle(false, EventResetMode.AutoReset, name + "-open"))
    using (var exitSignal = new EventWaitHandle(false, EventResetMode.AutoReset, name + "-exit")) {
      if (!first) {
        (exit ? exitSignal : openSignal).Set();
        return;
      }
      if (exit) return;
      Application.EnableVisualStyles();
      Application.SetCompatibleTextRenderingDefault(false);
      using (var tray = new Tray(home)) {
        tray.Listen(openSignal, tray.Open);
        tray.Listen(exitSignal, tray.Exit);
        if (wait) tray.Say("JavVault is here, next to the clock. Right-click it and choose Open.");
        else tray.Open();
        Application.Run(tray);
      }
    }
  }
}

class Tray : ApplicationContext {
  enum State { Off, Building, Starting, Running, Closing }

  // The server finishes the title or preview it is busy with; after this it has had its chance.
  const int CloseMs = 60000;

  readonly string home;
  readonly NotifyIcon icon;
  readonly ContextMenuStrip menu = new ContextMenuStrip();
  readonly ToolStripMenuItem openItem;
  readonly ToolStripMenuItem exitItem;
  readonly Queue<string> output = new Queue<string>();
  readonly System.Windows.Forms.Timer patience = new System.Windows.Forms.Timer();
  State state;
  Process process;
  string url;

  public Tray(string home) {
    this.home = home;
    openItem = new ToolStripMenuItem("Open", null, delegate { Open(); });
    openItem.Font = new Font(openItem.Font, FontStyle.Bold); // also what a double-click does
    exitItem = new ToolStripMenuItem("Exit", null, delegate { Exit(); });
    menu.Items.Add(openItem);
    menu.Items.Add(exitItem);
    IntPtr made = menu.Handle; // so other threads can hand work to this one
    icon = new NotifyIcon();
    using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("JavVault.ico"))
      icon.Icon = new Icon(s, SystemInformation.SmallIconSize);
    icon.ContextMenuStrip = menu;
    icon.MouseDoubleClick += delegate(object o, MouseEventArgs e) {
      if (e.Button == MouseButtons.Left) Open();
    };
    patience.Interval = CloseMs;
    patience.Tick += delegate { patience.Stop(); Kill(); };
    Become(State.Off);
    icon.Visible = true;
  }

  public void Listen(WaitHandle signal, Action what) {
    ThreadPool.RegisterWaitForSingleObject(signal, delegate { Later(what); }, null, -1, false);
  }

  public void Say(string text) { icon.ShowBalloonTip(5000, "JavVault", text, ToolTipIcon.None); }

  public void Open() {
    if (state == State.Running) Browse();
    if (state != State.Off) return;
    url = null;
    output.Clear();
    Become(State.Building);
    Say(Directory.Exists(Path.Combine(home, "node_modules"))
      ? "Starting. Your browser opens when it is ready. To stop, right-click this icon."
      : "Installing what JavVault needs. This takes a few minutes, only the first time. Then your browser opens.");
    // cmd, because corepack is a .cmd file. The install is done in a second when nothing changed.
    Run("cmd.exe", "/d /c \"corepack pnpm install --frozen-lockfile --config.confirmModulesPurge=false"
      + " && corepack pnpm build\"", home, delegate(int code) {
      if (code == 0) Serve();
      else Failed("JavVault couldn’t be prepared. Is Node.js 22 or 24 installed, and is there an internet connection?");
    });
  }

  void Serve() {
    Become(State.Starting);
    Run("node.exe", "--import tsx src/cli/serve.ts --stop-with-input", Path.Combine(home, "server"),
      delegate(int code) {
        // Another one was open already, in a window: that one keeps running.
        if (code == 0) Become(State.Off);
        else Failed("JavVault stopped.");
      });
  }

  public void Exit() {
    if (state == State.Closing) return;
    if (process == null) {
      Quit();
      return;
    }
    State was = state;
    Become(State.Closing);
    // Nothing to finish while building. A server stops by itself when its input closes.
    if (was == State.Building) {
      Kill();
      return;
    }
    patience.Start();
    try { process.StandardInput.Close(); } catch (IOException) { }
  }

  void Quit() {
    icon.Visible = false;
    ExitThread();
  }

  void Browse() {
    if (url == null || Environment.GetEnvironmentVariable("JAVVR_NO_BROWSER") == "1") return;
    try { Process.Start(url); }
    catch (Win32Exception) { Say("Open " + url + " in your browser."); }
  }

  void Become(State next) {
    state = next;
    openItem.Enabled = next == State.Off || next == State.Running;
    exitItem.Enabled = next != State.Closing;
    icon.Text = "JavVault: " + (next == State.Off ? "not started"
      : next == State.Running ? "running"
      : next == State.Closing ? "closing…" : "starting…");
  }

  void Failed(string what) {
    Become(State.Off);
    MessageBox.Show(what + "\n\n" + string.Join("\n", output), "JavVault",
      MessageBoxButtons.OK, MessageBoxIcon.Warning);
  }

  void Run(string file, string args, string folder, Action<int> done) {
    var p = new Process();
    p.StartInfo = new ProcessStartInfo(file, args) {
      WorkingDirectory = folder,
      UseShellExecute = false,
      CreateNoWindow = true,
      RedirectStandardInput = true,
      RedirectStandardOutput = true,
      RedirectStandardError = true,
      StandardOutputEncoding = Encoding.UTF8,
      StandardErrorEncoding = Encoding.UTF8,
    };
    // Nobody can answer a question here.
    p.StartInfo.EnvironmentVariables["COREPACK_ENABLE_DOWNLOAD_PROMPT"] = "0";
    p.StartInfo.EnvironmentVariables["NO_COLOR"] = "1";
    DataReceivedEventHandler heard = delegate(object o, DataReceivedEventArgs e) {
      string line = e.Data;
      if (!string.IsNullOrEmpty(line)) Later(delegate { Heard(line); });
    };
    p.OutputDataReceived += heard;
    p.ErrorDataReceived += heard;
    p.EnableRaisingEvents = true;
    p.Exited += delegate {
      Later(delegate {
        int code = p.ExitCode;
        p.Dispose();
        process = null;
        patience.Stop();
        if (state == State.Closing) Quit();
        else done(code);
      });
    };
    try { p.Start(); }
    catch (Win32Exception) {
      Failed("Node.js wasn’t found. JavVault needs it: install it from nodejs.org.");
      return;
    }
    process = p;
    p.BeginOutputReadLine();
    p.BeginErrorReadLine();
  }

  void Heard(string line) {
    output.Enqueue(line);
    while (output.Count > 12) output.Dequeue();
    if (state != State.Starting) return;
    Match m = Regex.Match(line, @"^(Library app:|Already running at) (http://127\.0\.0\.1:\d+)$");
    if (!m.Success) return;
    url = m.Groups[2].Value;
    if (m.Groups[1].Value == "Library app:") Become(State.Running);
    else Say("JavVault is already open in another window. Close that window to stop it.");
    Browse();
  }

  /** With everything it started: the build runs in programs of its own. Not for a server that was
      asked nicely first, because the video player belongs to it. */
  void Kill() {
    Process p = process;
    if (p == null) return;
    try {
      if (state == State.Closing && url == null) {
        var kill = new ProcessStartInfo("taskkill.exe", "/T /F /PID " + p.Id) {
          UseShellExecute = false,
          CreateNoWindow = true,
        };
        using (Process.Start(kill)) { }
      } else p.Kill();
    }
    catch (InvalidOperationException) { } // gone already
    catch (Win32Exception) { }
  }

  void Later(Action what) {
    try { menu.BeginInvoke(what); }
    catch (InvalidOperationException) { } // closing
  }

  protected override void Dispose(bool disposing) {
    if (disposing) {
      icon.Dispose();
      menu.Dispose();
      patience.Dispose();
    }
    base.Dispose(disposing);
  }
}
