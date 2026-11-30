# QC Approval Hub

A tiny local server that lets the engraving department submit a composite
snapshot for prepress to Approve or Deny, with a read-only dashboard for
management — all over your own local network, no internet required.

## Running it

Needs Node.js (same one Electron bundles is fine, or any system Node 14+).
No `npm install` needed — it only uses Node's built-in modules.

```bash
cd approval-hub
node server.js            # listens on port 4848
PORT=5000 node server.js  # or a custom port
```

Run this on **one PC that stays on** during work hours — that machine is
the hub. Find its local IP (e.g. `ipconfig` on Windows, `ifconfig`/`ip a`
on Mac/Linux — look for something like `192.168.1.50`), then:

- In **TIFF Plate Checker**, on the Composite Check screen, type that
  `IP:port` (e.g. `192.168.1.50:4848`) into the **Approval hub** field.
  It's remembered after that. "Submit for Approval" sends the current
  snapshot there; if the hub isn't reachable right now it queues locally
  and retries automatically.
- Prepress opens `http://192.168.1.50:4848/approve` in any browser on the
  same Wi-Fi/network (phone or computer) to see the pending queue and
  Approve/Deny each one. That page auto-refreshes every few seconds —
  **since this is offline/local-network only, there's no real push
  notification**, so it needs to be left open in a tab to actually notice
  new submissions, rather than alerting on its own.
- Management opens `http://192.168.1.50:4848/dashboard` for a read-only
  view of how much is pending/approved/denied, and by which operator.

## Data

Everything is stored in `approval-hub/data/` (created automatically) —
a `requests.json` file and one PNG per submission. No external database,
no cloud, nothing leaves the local network. Back this folder up like any
other important local file if you want history preserved.

## Configuring who can approve

Edit `approval-hub/config.json` (created automatically on first run) to
rename the approver/boss list shown in the "Deciding as" dropdown on the
Approve page:

```json
{
  "approverNames": ["Prepress 1", "Prepress 2", "Prepress 3"],
  "bossNames": ["Boss 1", "Boss 2"]
}
```

There's no password/login — this is meant for a small, trusted internal
team on your own network, not the public internet. Don't expose this
server's port to the internet (e.g. via port forwarding) as-is.

## Running it automatically

To avoid remembering to start this by hand, set it up to run at login/boot
on whichever PC you designate as the hub (e.g. Task Scheduler on Windows,
a Login Item on Mac, or a `systemd`/cron entry on Linux) — ask if you'd
like help setting that up for your specific OS.
