using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;

namespace MusicFocus
{
    /// <summary>One app's audio stream on one output device, as seen by the Windows volume mixer.</summary>
    internal sealed class AudioEntry
    {
        public int Pid;
        public bool IsSystemSounds;
        public float Peak;
        public int State;          // 0 inactive, 1 active, 2 expired
        public string DisplayName;
        public string Exe = "";

        public bool Audible => Peak >= Matching.AudibleThreshold;

        public override string ToString() =>
            $"pid={Pid} {(IsSystemSounds ? "[system sounds]" : Exe)} peak={Peak:0.0000} state={State}" +
            (string.IsNullOrEmpty(DisplayName) ? "" : $" name=\"{DisplayName}\"");
    }

    /// <summary>Reads per-app audio levels via the Core Audio API (works for any app, media-aware or not).</summary>
    internal static class AudioSessions
    {
        sealed class Live
        {
            public AudioEntry Entry;
            public IAudioMeterInformation Meter;
        }

        public static List<AudioEntry> Sample(int samples = 8, int intervalMs = 30, List<string> errors = null)
        {
            var live = new List<Live>();
            var toRelease = new List<object>();
            try
            {
                foreach (var ctl in EnumerateSessions(toRelease, errors))
                {
                    try
                    {
                        var ctl2 = (IAudioSessionControl2)ctl;
                        var entry = new AudioEntry();
                        ctl2.GetProcessId(out uint pid);
                        entry.Pid = (int)pid;
                        entry.IsSystemSounds = ctl2.IsSystemSoundsSession() == 0;
                        ctl.GetState(out entry.State);
                        try { ctl.GetDisplayName(out entry.DisplayName); } catch { }
                        live.Add(new Live { Entry = entry, Meter = ctl as IAudioMeterInformation });
                    }
                    catch (Exception ex) { errors?.Add("audio session: " + ex.Message); }
                }

                // Music has quiet moments; take the loudest of several quick readings.
                for (int i = 0; i < samples; i++)
                {
                    foreach (var l in live)
                    {
                        if (l.Meter == null) continue;
                        try
                        {
                            l.Meter.GetPeakValue(out float p);
                            if (p > l.Entry.Peak) l.Entry.Peak = p;
                        }
                        catch { }
                    }
                    if (i < samples - 1) Thread.Sleep(intervalMs);
                }
            }
            finally
            {
                foreach (var o in toRelease) { try { Marshal.ReleaseComObject(o); } catch { } }
            }
            return live.Select(l => l.Entry).ToList();
        }

        /// <summary>Mutes or unmutes every audio stream belonging to the given processes (or Windows system sounds).</summary>
        public static int SetMute(ICollection<int> pids, bool systemSounds, bool mute)
        {
            int count = 0;
            var toRelease = new List<object>();
            try
            {
                foreach (var ctl in EnumerateSessions(toRelease, null))
                {
                    try
                    {
                        var ctl2 = (IAudioSessionControl2)ctl;
                        ctl2.GetProcessId(out uint pid);
                        bool isSys = ctl2.IsSystemSoundsSession() == 0;
                        if (!(isSys ? systemSounds : pids.Contains((int)pid))) continue;
                        if (ctl is ISimpleAudioVolume vol)
                        {
                            var ctx = Guid.Empty;
                            vol.SetMute(mute, ref ctx);
                            count++;
                        }
                    }
                    catch { }
                }
            }
            finally
            {
                foreach (var o in toRelease) { try { Marshal.ReleaseComObject(o); } catch { } }
            }
            return count;
        }

        static IEnumerable<IAudioSessionControl> EnumerateSessions(List<object> toRelease, List<string> errors)
        {
            var result = new List<IAudioSessionControl>();
            IMMDeviceEnumerator enumerator;
            try
            {
                enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
                toRelease.Add(enumerator);
            }
            catch (Exception ex)
            {
                errors?.Add("audio: cannot create device enumerator: " + ex.Message);
                return result;
            }

            IMMDeviceCollection devices;
            uint count;
            try
            {
                enumerator.EnumAudioEndpoints(EDataFlow.eRender, DEVICE_STATE_ACTIVE, out devices);
                toRelease.Add(devices);
                devices.GetCount(out count);
            }
            catch (Exception ex)
            {
                errors?.Add("audio: cannot list output devices: " + ex.Message);
                return result;
            }
            if (count == 0) errors?.Add("audio: no active output devices");

            for (uint d = 0; d < count; d++)
            {
                try
                {
                    devices.Item(d, out IMMDevice device);
                    toRelease.Add(device);
                    var iid = typeof(IAudioSessionManager2).GUID;
                    device.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out object o);
                    toRelease.Add(o);
                    var manager = (IAudioSessionManager2)o;
                    manager.GetSessionEnumerator(out IAudioSessionEnumerator sessions);
                    toRelease.Add(sessions);
                    sessions.GetCount(out int n);
                    for (int i = 0; i < n; i++)
                    {
                        try
                        {
                            sessions.GetSession(i, out IAudioSessionControl ctl);
                            if (ctl == null) continue;
                            toRelease.Add(ctl);
                            result.Add(ctl);
                        }
                        catch { }
                    }
                }
                catch (Exception ex) { errors?.Add($"audio: device {d}: {ex.Message}"); }
            }
            return result;
        }

        const uint DEVICE_STATE_ACTIVE = 0x1;
        const uint CLSCTX_ALL = 0x17;

        enum EDataFlow { eRender = 0, eCapture = 1, eAll = 2 }

        [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
        class MMDeviceEnumeratorComObject { }

        [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDeviceEnumerator
        {
            void EnumAudioEndpoints(EDataFlow dataFlow, uint stateMask, out IMMDeviceCollection devices);
            void GetDefaultAudioEndpoint(EDataFlow dataFlow, int role, out IMMDevice device);
            void GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
            void RegisterEndpointNotificationCallback(IntPtr client);
            void UnregisterEndpointNotificationCallback(IntPtr client);
        }

        [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDeviceCollection
        {
            void GetCount(out uint count);
            void Item(uint index, out IMMDevice device);
        }

        [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDevice
        {
            void Activate(ref Guid iid, uint clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
            void OpenPropertyStore(uint access, out IntPtr properties);
            void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
            void GetState(out uint state);
        }

        [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioSessionManager2
        {
            // IAudioSessionManager
            void GetAudioSessionControl(IntPtr sessionGuid, uint flags, out IntPtr sessionControl);
            void GetSimpleAudioVolume(IntPtr sessionGuid, uint flags, out IntPtr audioVolume);
            // IAudioSessionManager2
            void GetSessionEnumerator(out IAudioSessionEnumerator sessionEnum);
            void RegisterSessionNotification(IntPtr notification);
            void UnregisterSessionNotification(IntPtr notification);
            void RegisterDuckNotification([MarshalAs(UnmanagedType.LPWStr)] string sessionId, IntPtr duckNotification);
            void UnregisterDuckNotification(IntPtr duckNotification);
        }

        [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioSessionEnumerator
        {
            void GetCount(out int count);
            void GetSession(int index, out IAudioSessionControl session);
        }
    }

    [ComImport, Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionControl
    {
        void GetState(out int state);
        void GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        void SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string value, ref Guid eventContext);
        void GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string path);
        void SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string value, ref Guid eventContext);
        void GetGroupingParam(out Guid groupingParam);
        void SetGroupingParam(ref Guid overrideValue, ref Guid eventContext);
        void RegisterAudioSessionNotification(IntPtr newNotifications);
        void UnregisterAudioSessionNotification(IntPtr newNotifications);
    }

    [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionControl2
    {
        // IAudioSessionControl
        void GetState(out int state);
        void GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        void SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string value, ref Guid eventContext);
        void GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string path);
        void SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string value, ref Guid eventContext);
        void GetGroupingParam(out Guid groupingParam);
        void SetGroupingParam(ref Guid overrideValue, ref Guid eventContext);
        void RegisterAudioSessionNotification(IntPtr newNotifications);
        void UnregisterAudioSessionNotification(IntPtr newNotifications);
        // IAudioSessionControl2
        void GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
        void GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
        void GetProcessId(out uint pid);
        [PreserveSig] int IsSystemSoundsSession();
        void SetDuckingPreference([MarshalAs(UnmanagedType.Bool)] bool optOut);
    }

    [ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioMeterInformation
    {
        void GetPeakValue(out float peak);
        void GetMeteringChannelCount(out int channelCount);
        void GetChannelsPeakValues(int channelCount, [Out, MarshalAs(UnmanagedType.LPArray)] float[] peakValues);
        void QueryHardwareSupport(out int hardwareSupportMask);
    }

    [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ISimpleAudioVolume
    {
        void SetMasterVolume(float level, ref Guid eventContext);
        void GetMasterVolume(out float level);
        void SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid eventContext);
        void GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
    }
}
