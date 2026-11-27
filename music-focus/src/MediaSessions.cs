using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using Windows.Media.Control;

namespace MusicFocus
{
    /// <summary>A "now playing" entry from Windows media controls (the volume-flyout media card).</summary>
    internal sealed class MediaEntry
    {
        public string Aumid;
        public string Title;
        public string Artist;
        public string Status;
        public bool Playing;
        public bool IsCurrent;

        public override string ToString() =>
            $"{Aumid} status={Status}{(IsCurrent ? " current" : "")} title=\"{Title}\" artist=\"{Artist}\"";
    }

    internal static class MediaSessions
    {
        /// <summary>Must be called off the UI thread (it blocks on WinRT async calls with timeouts).</summary>
        public static List<MediaEntry> Get(List<string> errors = null)
        {
            var list = new List<MediaEntry>();
            try
            {
                var mgrTask = GlobalSystemMediaTransportControlsSessionManager.RequestAsync().AsTask();
                if (!mgrTask.Wait(TimeSpan.FromSeconds(3)))
                {
                    errors?.Add("media: session manager timed out");
                    return list;
                }
                var mgr = mgrTask.Result;
                string currentId = null;
                try { currentId = mgr.GetCurrentSession()?.SourceAppUserModelId; } catch { }

                foreach (var s in mgr.GetSessions())
                {
                    var e = new MediaEntry();
                    try { e.Aumid = s.SourceAppUserModelId; } catch { continue; }
                    e.IsCurrent = currentId != null && string.Equals(currentId, e.Aumid, StringComparison.OrdinalIgnoreCase);
                    try
                    {
                        var status = s.GetPlaybackInfo().PlaybackStatus;
                        e.Status = status.ToString();
                        e.Playing = status == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
                    }
                    catch { }
                    try
                    {
                        // Some apps never answer this; don't let them stall the button.
                        var t = s.TryGetMediaPropertiesAsync().AsTask();
                        if (t.Wait(TimeSpan.FromMilliseconds(800)) && t.Result != null)
                        {
                            e.Title = t.Result.Title;
                            e.Artist = t.Result.Artist;
                        }
                    }
                    catch { }
                    list.Add(e);
                }
            }
            catch (Exception ex)
            {
                errors?.Add("media: " + ex.GetType().Name + ": " + ex.Message);
            }
            return list;
        }

        public static Task<List<MediaEntry>> GetAsync(List<string> errors) => Task.Run(() => Get(errors));
    }
}
