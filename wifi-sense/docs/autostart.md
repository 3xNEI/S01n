# Start the hub automatically (Raspberry Pi / Linux)

These steps run the hub as a systemd service that starts at boot and restarts
if it crashes. They assume the project is in `/home/pi/S01n` and you created
the virtual environment as described in the main README; adjust the paths and
user name to match your system.

1. Let your user read the gateway's serial port, then log out and back in:

   ```bash
   sudo usermod -aG dialout pi
   ```

2. Create `/etc/systemd/system/wifisense.service`:

   ```ini
   [Unit]
   Description=WiFi Sense hub
   After=network-online.target
   Wants=network-online.target

   [Service]
   User=pi
   WorkingDirectory=/home/pi/S01n/wifi-sense/hub
   ExecStart=/home/pi/S01n/wifi-sense/hub/.venv/bin/wifisense
   Restart=on-failure
   RestartSec=5

   [Install]
   WantedBy=multi-user.target
   ```

3. Enable and start it:

   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable --now wifisense
   journalctl -u wifisense -f        # follow the log; Ctrl+C to stop following
   ```

The service reads `config.yaml` from its working directory and keeps
calibration, head-count samples and the event log in `data/` next to it.

## Stable port name

If you have several USB-serial devices, `auto` may pick the wrong one. Use the
stable name under `/dev/serial/by-id/` instead:

```bash
ls -l /dev/serial/by-id/
```

and set it in `config.yaml`:

```yaml
serial:
  port: /dev/serial/by-id/usb-Silicon_Labs_CP2102N_USB_to_UART_Bridge_Controller_xxxx-if00-port0
```
