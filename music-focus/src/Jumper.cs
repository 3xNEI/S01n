using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;

namespace MusicFocus
{
    internal sealed class JumpResult
    {
        public bool Ok;
        public string Message;
        /// <summary>Set when the sound could not be shown (no window / blocked): offer to mute it instead.</summary>
        public SoundSource MuteCandidate;
        public string Log = "";
    }

    /// <summary>The button's action: find what's making sound and bring it to the front.</summary>
    internal static class Jumper
    {
        public static JumpResult Jump()
        {
            var log = new StringBuilder();
            void L(string s) => log.AppendLine(s);

            var snap = SoundFinder.Take();
            L($"scan took {snap.ElapsedMs} ms");
            foreach (var s in snap.Sources) L("source: " + s);
            foreach (var t in snap.Targets) L("target: " + t);
            foreach (var e in snap.Errors) L("note: " + e);

            if (snap.Targets.Count == 0)
                return new JumpResult { Ok = false, Message = "Nothing is playing right now.", Log = log.ToString() };

            var keys = snap.Targets.Select(t => t.Key).ToList();
            var visited = CycleState.LoadVisited();
            int idx = Matching.PickNext(keys, visited);
            if (idx < 0) { visited.Clear(); idx = 0; }
            var target = snap.Targets[idx];
            visited.Add(target.Key);
            CycleState.Save(visited);
            L($"chose #{idx + 1}/{keys.Count}: {target}");

            var result = Focus(target, L);
            if (snap.Targets.Count > 1 && result.Ok)
                result.Message += $"\n{idx + 1} of {snap.Targets.Count} sounds · press again for the next";
            result.Log = log.ToString();
            return result;
        }

        static JumpResult Focus(Target t, Action<string> log)
        {
            var s = t.Source;
            if (t.Window == null)
            {
                string what = s.IsSystemSounds ? "Windows system sounds"
                    : s.Exes.Count > 0 ? $"{s.Name} ({string.Join(", ", s.Exes.Select(e => e + ".exe"))})" : s.Name;
                return new JumpResult
                {
                    Ok = false,
                    Message = $"The sound is coming from {what}, which has no window to show.",
                    MuteCandidate = s.Pids.Count > 0 || s.IsSystemSounds ? s : null,
                };
            }

            bool tabOk = true;
            if (t.Tab != null) tabOk = TabFinder.Select(t.Tab, log);   // switch tab first, so the old tab never flashes

            bool front = WindowTools.BringToFront(t.Window.Hwnd, log);

            if (t.Tab != null && !tabOk && front) tabOk = TabFinder.Click(t.Tab, log);

            string label = t.Tab != null ? $"{s.Name} — “{Shorten(Matching.StripMarkers(t.Tab.Name))}”"
                         : s.Tier == 3 ? $"{s.Name} (paused)"
                         : s.Name;

            if (!front)
            {
                return new JumpResult
                {
                    Ok = false,
                    Message = $"Found it: {label}, but Windows wouldn't let me bring it to the front.",
                    MuteCandidate = s.Pids.Count > 0 ? s : null,
                };
            }

            string msg = s.Tier == 3 ? "Nothing is playing; opened the last player: " + label : "→ " + label;
            if (t.Tab != null && !tabOk) msg += "\n(couldn't switch to the tab automatically)";
            return new JumpResult { Ok = true, Message = msg };
        }

        static string Shorten(string s, int max = 60) =>
            string.IsNullOrEmpty(s) || s.Length <= max ? s : s.Substring(0, max - 1) + "…";
    }

    /// <summary>Remembers recent jumps so repeated presses cycle through all sound sources.</summary>
    internal static class CycleState
    {
        static string FilePath => Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MusicFocus", "cycle.txt");

        public static List<string> LoadVisited()
        {
            try
            {
                var lines = File.ReadAllLines(FilePath);
                if (lines.Length > 0 && long.TryParse(lines[0], out long ticks))
                {
                    var age = DateTime.UtcNow - new DateTime(ticks, DateTimeKind.Utc);
                    if (age >= TimeSpan.Zero && age < Matching.CycleWindow)
                        return lines.Skip(1).Where(l => l.Length > 0).ToList();
                }
            }
            catch { }
            return new List<string>();
        }

        public static void Save(List<string> visited)
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(FilePath));
                var lines = new List<string> { DateTime.UtcNow.Ticks.ToString() };
                lines.AddRange(visited.Select(v => v.Replace("\r", " ").Replace("\n", " ")));
                File.WriteAllLines(FilePath, lines);
            }
            catch { }
        }
    }
}
