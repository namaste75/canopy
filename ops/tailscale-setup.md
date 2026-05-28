# Tailscale — accessing Canopy from your phone and desktop

You already have Tailscale installed on the MacBook (per setup context).
This doc covers the remaining pieces: getting your phone and desktop on
the same Tailnet, then reaching Canopy from either.

## 1. Verify the MacBook is on the Tailnet

In Terminal:

```bash
tailscale status
```

You should see the MacBook listed and one or more "online" peers. If not,
open the Tailscale menu bar app and log in.

Note the MacBook's Tailnet name. It looks something like:

```
dwight-macbook.your-tailnet.ts.net
```

(or just `dwight-macbook` if MagicDNS is on, which it is by default.)

## 2. Install Tailscale on phone + desktop

- **iPhone / iPad:** App Store → "Tailscale" → sign in with the same account.
- **Android:** Play Store → "Tailscale" → same account.
- **Other desktop:** download from tailscale.com/download → sign in.

Each device, once signed in, joins the same Tailnet automatically.

## 3. Reach Canopy

Once the backend is running on the MacBook and the other devices are
on the Tailnet, open in any browser:

```
http://dwight-macbook:3000
```

(replace `dwight-macbook` with whatever your MacBook is named in Tailscale —
see `tailscale status` output)

That's it. No port forwarding, no firewall changes, no DNS records.
Works from anywhere on the internet because Tailscale tunnels through.

## 4. Bookmark on home screen (iOS)

For a one-tap dashboard experience:

1. Open `http://dwight-macbook:3000` in Safari.
2. Share button → "Add to Home Screen".
3. Name it "Canopy" — gets a home screen icon that opens fullscreen.

## 5. Optional: cleaner URL with Caddy + HTTPS

Phase C2+ may add Caddy for clean URLs (`https://canopy.dwight.ts.net`)
and HTTPS via Tailscale's built-in certificate provisioning. Not needed
for C1 — direct `http://dwight-macbook:3000` works fine over the Tailnet,
which is itself encrypted.

## Troubleshooting

**Can't reach Canopy from phone:**

- Confirm both devices show "Connected" in their Tailscale app.
- Confirm the backend is running: `launchctl list | grep canopy` on the MacBook.
- Try the MacBook's Tailscale IP directly: `tailscale ip -4` on the MacBook gives you a `100.x.y.z` address — try `http://100.x.y.z:3000`.
- macOS firewall: System Settings → Network → Firewall. If it's on, ensure incoming connections to `node` are allowed.

**MagicDNS not resolving the MacBook name:**

- Tailscale admin console (login.tailscale.com) → DNS → toggle MagicDNS on.

**Want to reach it without launching the Tailscale app on the phone:**

- Tailscale on iOS/Android runs as a VPN profile — once enabled, it's always on in the background. The app doesn't need to be open.
