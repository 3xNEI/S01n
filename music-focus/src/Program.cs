using System;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace MusicFocus
{
    internal static class Program
    {
        /// <summary>
        ///   MusicFocus.exe                 open the one-button window
        ///   MusicFocus.exe --go            jump once and exit (for a pinned shortcut or a keyboard shortcut)
        ///   MusicFocus.exe --report [file] write a diagnostic report (opens it in Notepad if no file is given)
        /// Extra flags for --go: --quiet (no message boxes), --log file (write what happened).
        /// </summary>
        [STAThread]
        static int Main(string[] args)
        {
            bool Has(string flag) => args.Any(a => string.Equals(a, flag, StringComparison.OrdinalIgnoreCase));
            string After(string flag)
            {
                int i = Array.FindIndex(args, a => string.Equals(a, flag, StringComparison.OrdinalIgnoreCase));
                return i >= 0 && i + 1 < args.Length && !args[i + 1].StartsWith("--") ? args[i + 1] : null;
            }

            if (Has("--report"))
            {
                var path = After("--report");
                Task.Run(() => Diagnostics.Write(path, open: path == null)).GetAwaiter().GetResult();
                return 0;
            }

            if (Has("--go"))
            {
                JumpResult r;
                try { r = Task.Run(() => Jumper.Jump()).GetAwaiter().GetResult(); }
                catch (Exception ex) { r = new JumpResult { Message = "Something went wrong: " + ex.Message, Log = ex.ToString() }; }

                var log = After("--log");
                if (log != null)
                {
                    try { File.WriteAllText(log, (r.Ok ? "OK: " : "FAIL: ") + r.Message + Environment.NewLine + r.Log); } catch { }
                }

                if (!r.Ok && !Has("--quiet"))
                {
                    if (r.MuteCandidate != null)
                    {
                        var answer = MessageBox.Show(r.Message + "\n\nMute it?", "Music Focus",
                            MessageBoxButtons.YesNo, MessageBoxIcon.Question);
                        if (answer == DialogResult.Yes)
                            AudioSessions.SetMute(r.MuteCandidate.Pids, r.MuteCandidate.IsSystemSounds, true);
                    }
                    else
                    {
                        MessageBox.Show(r.Message, "Music Focus", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    }
                }
                return r.Ok ? 0 : 1;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
            return 0;
        }
    }
}
