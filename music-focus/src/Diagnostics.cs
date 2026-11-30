using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;

namespace MusicFocus
{
    /// <summary>"--report": a plain-text dump of everything the app can see, for troubleshooting.</summary>
    internal static class Diagnostics
    {
        static readonly HashSet<string> Browsers = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "chrome", "msedge", "brave", "firefox", "opera", "opera_gx", "vivaldi", "librewolf", "waterfox",
            "floorp", "zen", "arc", "thorium", "chromium", "yandex", "whale",
        };

        public static string Build()
        {
            var snap = SoundFinder.Take();
            var sb = new StringBuilder();
            sb.AppendLine($"Music Focus report — {DateTime.Now:yyyy-MM-dd HH:mm:ss}");
            sb.AppendLine($"Windows {Environment.OSVersion.Version} · {(Environment.Is64BitProcess ? "64" : "32")}-bit · CLR {Environment.Version}");
            sb.AppendLine($"Scan took {snap.ElapsedMs} ms");
            var fg = WindowTools.Foreground(snap.Procs);
            sb.AppendLine("Foreground: " + (fg == null ? "(none)" : $"{fg.Exe} | {fg.Title}"));

            sb.AppendLine().AppendLine("== Windows media sessions ==");
            if (snap.Media.Count == 0) sb.AppendLine("(none)");
            foreach (var m in snap.Media) sb.AppendLine("  " + m);

            sb.AppendLine().AppendLine("== Audio sessions (loudest first) ==");
            if (snap.Audio.Count == 0) sb.AppendLine("(none)");
            foreach (var a in snap.Audio.OrderByDescending(a => a.Peak)) sb.AppendLine("  " + a);

            sb.AppendLine().AppendLine("== Sound sources (priority order) ==");
            if (snap.Sources.Count == 0) sb.AppendLine("(none)");
            foreach (var s in snap.Sources) sb.AppendLine("  " + s);

            sb.AppendLine().AppendLine("== Jump targets (button cycles through these) ==");
            if (snap.Targets.Count == 0) sb.AppendLine("(none)");
            int i = 0;
            foreach (var t in snap.Targets) sb.AppendLine($"  {++i}. {t}");

            sb.AppendLine().AppendLine("== Windows of interest ==");
            var interesting = snap.Windows
                .Where(w => snap.Targets.Any(t => t.Window?.Hwnd == w.Hwnd)
                         || snap.Sources.Any(s => s.Pids.Contains(w.Pid) || s.Exes.Contains(w.Exe))
                         || (Browsers.Contains(w.Exe) && w.IsUsable))
                .ToList();
            if (interesting.Count == 0) sb.AppendLine("(none)");
            foreach (var w in interesting)
            {
                sb.AppendLine("  " + w);
                if (!w.IsUsable) continue;
                var tabs = snap.TabsOf(w);
                foreach (var t in tabs) sb.AppendLine("      tab " + t);
                if (tabs.Count == 0 && Matching.MayHaveTabs(w.ClassName))
                {
                    sb.AppendLine("      (no tabs found; accessibility tree outline:)");
                    foreach (var line in TabFinder.Outline(w.Hwnd)) sb.AppendLine("        " + line);
                }
            }

            sb.AppendLine().AppendLine("== Notes ==");
            if (snap.Errors.Count == 0) sb.AppendLine("(none)");
            foreach (var e in snap.Errors.Distinct()) sb.AppendLine("  " + e);
            return sb.ToString();
        }

        public static string Write(string path, bool open)
        {
            string text;
            try { text = Build(); }
            catch (Exception ex) { text = "Report failed: " + ex; }
            if (string.IsNullOrEmpty(path))
                path = Path.Combine(Path.GetTempPath(), $"MusicFocus-report-{DateTime.Now:yyyyMMdd-HHmmss}.txt");
            File.WriteAllText(path, text, new UTF8Encoding(true));
            if (open)
            {
                try { Process.Start(new ProcessStartInfo("notepad.exe", "\"" + path + "\"") { UseShellExecute = true }); }
                catch { }
            }
            return path;
        }
    }
}
