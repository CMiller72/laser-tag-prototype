# Laser Tag gameplay prototype (Phase 1)

A test app for the Phase 1 gate in the design document: does marker tagging feel fair at real distances while people move?

It is a phone web app, so it runs on iPhone (Safari) and Android (Chrome) at the same time, and both play in the same match. Nothing needs installing.

## Why a web app first, not Unity

The production plan in the design document (Unity + AR Foundation) still stands. For this prototype, a web page is quicker to build and change, and it ships to every phone at once without app stores or TestFlight. That lets you test the riskiest question first: whether detection range, motion blur and the reticle feel fair. Unity work starts after that gate passes.

## What's in it

| Feature | Design document step |
|---|---|
| **Print marker sheets**: AprilTag 36h11 codes, sheet #1–30, chest and back copies, 3.5 / 5 / 7.1 in sizes | 1. Get a marker |
| **Host / Join** with a 4-letter code; pick sheet #, gun and team. The host phone is both referee and a player | 2. Join a match |
| **Camera view with a reticle.** A shot counts if a marker's center is inside the reticle at any point within ±120 ms of the trigger (adjustable "hit window") | 3. Aim and fire |
| **Host validates every shot**: fire rate, ammo, reload, range (from estimated marker distance), teammates, respawn protection. It then updates health and score | 4. Score the hit |
| Hit phone **flashes red, plays a sound and vibrates** (vibration works on Android only, because iPhone browsers don't support it). Respawn countdown, kill feed | 5. Feedback |
| **Guns**: Blaster, Scatter, Longshot (2.5x zoom), Pulse (hits every marker in the reticle). The host can **edit every stat live in the lobby** | Guns and progression |
| **Modes**: Free-for-all and Team deathmatch, with a time limit and a tag-out limit | Game modes |
| **Range test (solo)**: set 10/25/50/75 ft, standing/moving, indoor/outdoor, then fire at a sheet. It logs hit %, whether the marker was decoded at all, and estimated distance. Download as CSV. Includes distance calibration | Phase 1 next steps |
| **"Unfair!" button** during matches, plus an end-of-match breakdown of why shots didn't count and a downloadable match log | "Note what feels unfair" |

Not included yet: Capture the flag, the Flash gun (it needs Bluetooth), accounts, purchases, and the smart blaster.

## How to run it

The camera only works on an **https** page, so `index.html` needs to be hosted. Any static host works: GitHub Pages, Netlify, or Cloudflare Pages. Then:

1. Open the link on every phone. Each player enters a name.
2. Tap **Print marker sheets** and print one sheet number per player (chest and back) at **100% scale**.
3. One phone taps **Host a match**; everyone else taps **Join** and types the code.
4. Each player picks the sheet number they're wearing. The host sets the mode and taps **Start**.

Matchmaking uses the free public PeerJS server to connect phones. After that, phones talk directly over WebRTC, so they need internet (Wi-Fi or mobile data) to find each other. A fully offline Wi-Fi or Bluetooth mode is a job for the native Unity app. To use your own signaling server, add `?peer=yourhost:443` to the URL.

## Suggested Phase 1 test plan

1. **Calibrate.** In Range test, stand exactly 10 ft from a sheet, put it in the reticle, and tap *Calibrate distance here*.
2. **Range.** Take 20 shots at each of 10, 25 and 50 ft, standing and then moving, indoors and outdoors. Use *Results table* and then *Download CSV*.
3. **Match.** Play 3–4 people for 5 minutes in free-for-all, then team deathmatch. Tap *Unfair!* whenever a shot felt wrong. Afterwards, download the match log from the host phone.
4. **Tune and repeat.** Change the reticle size, range and hit window in the lobby, and see whether "unfair" reports drop.

## Results from automated tests (simulated cameras in headless Chrome)

- Markers decode reliably down to about **20 px on a side**. With the default calibration and a 7.1 in marker on 1080p video, that is roughly **45 ft**. Below about 16 px they stop reading. Real cameras add blur, so expect less range. That is exactly what the range test is for.
- A 3-phone match ran start to finish: hits, a tag-out, the respawn timer, an out-of-range rejection, an "Unfair!" report, a win at the tag-out limit, and everyone back to the lobby.

## Files

- `index.html`: the whole app in one file, ready to host
- `src/`: app source (`app.js`) and page (`shell.html`). Rebuild with `python3 build.py`
- `vendor/`: js-aruco2 (MIT), AprilTag 36h11 codes (BSD, University of Michigan), PeerJS (MIT)
- `test/`: Playwright scripts for detection and multiplayer, with simulated cameras
