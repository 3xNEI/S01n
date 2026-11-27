using System;
using System.Drawing;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace MusicFocus
{
    internal sealed class MainForm : Form
    {
        static readonly Color Accent = Color.FromArgb(79, 70, 229);
        static readonly Color AccentHover = Color.FromArgb(67, 56, 202);

        readonly Button go;
        readonly Label status;
        readonly LinkLabel mute;
        SoundSource muteTarget;
        bool muted;

        public MainForm()
        {
            Text = "Music Focus";
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96f, 96f);
            Font = new Font("Segoe UI", 9f);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(320, 160);
            BackColor = Color.White;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            go = new Button
            {
                Text = "♪   Go to what's playing",
                Font = new Font("Segoe UI Semibold", 13f),
                Bounds = new Rectangle(16, 16, 288, 58),
                FlatStyle = FlatStyle.Flat,
                BackColor = Accent,
                ForeColor = Color.White,
                Cursor = Cursors.Hand,
                UseVisualStyleBackColor = false,
            };
            go.FlatAppearance.BorderSize = 0;
            go.FlatAppearance.MouseOverBackColor = AccentHover;
            go.FlatAppearance.MouseDownBackColor = AccentHover;
            go.Click += OnGo;

            status = new Label
            {
                Bounds = new Rectangle(16, 82, 288, 52),
                ForeColor = Color.FromArgb(90, 90, 100),
                Text = "Jumps to the app or browser tab that's making sound.",
                AutoEllipsis = true,
            };

            mute = new LinkLabel
            {
                Bounds = new Rectangle(16, 136, 288, 18),
                Text = "Mute it",
                Visible = false,
                LinkColor = Accent,
                ActiveLinkColor = AccentHover,
            };
            mute.LinkClicked += OnMute;

            var menu = new ContextMenuStrip();
            menu.Items.Add("Save diagnostic report…", null, async (s, e) =>
            {
                status.Text = "Writing report…";
                var path = await Task.Run(() => Diagnostics.Write(null, open: true));
                status.Text = "Report saved: " + path;
            });
            ContextMenuStrip = menu;
            go.ContextMenuStrip = menu;

            Controls.Add(go);
            Controls.Add(status);
            Controls.Add(mute);
            AcceptButton = go;
        }

        async void OnGo(object sender, EventArgs e)
        {
            go.Enabled = false;
            go.BackColor = AccentHover;
            mute.Visible = false;
            status.Text = "Listening…";
            JumpResult r;
            try
            {
                r = await Task.Run(() => Jumper.Jump());
            }
            catch (Exception ex)
            {
                r = new JumpResult { Message = "Something went wrong: " + ex.Message };
            }
            status.Text = r.Message;
            muteTarget = r.MuteCandidate;
            muted = false;
            mute.Text = "Mute it";
            mute.Visible = muteTarget != null;
            go.BackColor = Accent;
            go.Enabled = true;
        }

        async void OnMute(object sender, LinkLabelLinkClickedEventArgs e)
        {
            if (muteTarget == null) return;
            var target = muteTarget;
            bool want = !muted;
            int n = await Task.Run(() => AudioSessions.SetMute(target.Pids, target.IsSystemSounds, want));
            if (n == 0)
            {
                status.Text = "Couldn't find its audio anymore — it may have stopped.";
                mute.Visible = false;
                return;
            }
            muted = want;
            mute.Text = muted ? "Unmute it" : "Mute it";
            status.Text = muted
                ? $"Muted {target.Name}. (You can also unmute it in Windows' Volume mixer.)"
                : $"Unmuted {target.Name}.";
        }
    }
}
