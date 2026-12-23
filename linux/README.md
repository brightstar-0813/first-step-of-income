# Linux VPS (later)

Same agent, no RDP: Chrome runs on a virtual display (Xvfb), the agent dials out to the hub.

1. `python3 -m pip install --user -r requirements.txt`
2. Copy `fsoi-xvfb.service`, `fsoi-chrome.service`, `fsoi-agent.service` to `~/.config/systemd/user/`,
   adjust paths (repo dir, Chrome binary, profile, bot folder), then:
   `systemctl --user daemon-reload && systemctl --user enable --now fsoi-xvfb fsoi-chrome fsoi-agent`
   and `loginctl enable-linger $USER` so they run without a login.
3. `~/.local/share/FirstStepOfIncome/agent.toml` (set `FSOI_HOME` to change it): same format as on Windows;
   `scripts_dir`, `bot_path` and the `[[capture]]` dirs point at Linux paths; `cmd = ["node", "src/capture.js"]`,
   `csv = "download/jobs_latest.csv"`.
