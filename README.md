# GeoDuel — Real-Time 1v1 GeoGuessr

A real-time **1v1 multiplayer geography guessing game** built with **Node.js, Socket.IO, Leaflet, and MapillaryJS**. Challenge friends via private room codes or jump straight into Quick Match duels—powered by **100% free 360° street-level panoramas** (with automatic satellite fallback).

---

## Features

- **Real-Time 1v1 Multiplayer**
  - **Private Rooms:** Generate a 6-character room code and copyable invite link (`?room=XXXXXX`).
  - **Quick Match:** Automatic matchmaking queue pairs you with another waiting player.
  - **Instant Rematches:** Vote for a rematch right from the match summary screen.
- **Two Game Modes**
  - **Duels Mode:** Both players start with **6,000 HP**. Round damage scales with escalating multipliers (`1x`, `1.5x`, `2x`, `2.5x`, `3x+`).
  - **Classic Mode:** 5 rounds, highest total score wins.
- **15-Second Rush Timer:** As soon as the first player locks in their guess, the opponent's remaining clock drops to **15 seconds**.
- **Free 360° Street View + Zero-Config Fallback:**
  - Uses **MapillaryJS** for interactive 360° street-level panoramas, compass bearing, and street movement with **no credit card required**.
  - Automatically falls back to **Satellite Explore Mode** (no-label Esri World Imagery) if no Mapillary token is set or if a location lacks street coverage.
- **Anti-Cheat & Fair Play:** All rounds, timers, panorama lookups, Haversine distance calculations, and scores are validated server-side. Exact coordinates are never sent to clients during Mapillary rounds.
- **Quality-of-Life UX:** Expandable/pinnable guessing mini-map, auto-submit of your last placed pin on timeout, and keyboard shortcuts.

---

## Tech Stack

- **Backend:** Node.js (v18+), Express, Socket.IO
- **Frontend:** Vanilla HTML/CSS/JavaScript
- **Street View:** [MapillaryJS v4](https://mapillary.github.io/mapillary-js/) & Mapillary Graph API
- **Maps & Tiles:** [Leaflet](https://leafletjs.com/), CartoDB Voyager (guessing map), Esri World Imagery (satellite fallback)

---

## Getting Started

### Prerequisites
- [Node.js](https://nodejs.org/) **v18 or higher**

### 1. Clone & Install

```bash
git clone https://github.com/YOUR_USERNAME/geoduel-1v1.git
cd geoduel-1v1
npm install
```

### 2. Run Locally

**Option A — Satellite Mode (Zero Setup):**
```bash
npm start
```

**Option B — 360° Street View Mode (Recommended, 100% Free):**
1. Create a free account at [mapillary.com](https://www.mapillary.com/app/).
2. Open the [Mapillary Developer Dashboard](https://www.mapillary.com/dashboard/developers) and click **Register Application**.
3. Enable the **`READ`** scope, register the app, and copy your **Client Token** (`MLY|...`).
4. Start the server with your token:

```bash
# macOS / Linux
MAPILLARY_TOKEN="MLY|your_client_token_here" npm start

# Windows PowerShell
$env:MAPILLARY_TOKEN="MLY|your_client_token_here"; npm start
```

### 3. Test 1v1 Locally
Open `http://localhost:3000` in **two separate browser tabs**, then either:
- Click **Quick Match 1v1** in both tabs, or
- Click **Create Private Room** in Tab 1 and join with the room code in Tab 2.

---

## Controls & Scoring

| Action | Control |
| :--- | :--- |
| Place guess pin | Click on the mini-map |
| Lock in guess | Click **Lock In Guess** or press `Space` |
| Return to start point | Click **Return to Start** or press `R` |
| Keep mini-map expanded | Click `⤢` in the mini-map header |

- **Scoring:** Up to **5,000 points** per round based on Haversine distance (`5000 * e^(-distanceKm / 2000)`, with 5,000 pts awarded within 50m).
- **Duels Damage:** `(Winner Round Score - Loser Round Score) × Round Multiplier`.

---

## Project Structure

```text
geoduel-1v1/
├── locations.js       # Curated global coordinates across 6 continents
├── server.js          # Express + Socket.IO server, matchmaking, timers & scoring
├── package.json
└── public/
    ├── index.html     # Lobby, HUD, viewport, mini-map & round summary modal
    ├── style.css      # Responsive dark UI styling
    └── client.js      # Socket.IO client, MapillaryJS & Leaflet integration
```

---

## Deploying Online

Because GeoDuel uses WebSockets (`Socket.IO`), deploy it to a platform with persistent Node.js support such as **Render**, **Railway**, or **Fly.io**:

1. Connect your GitHub repository to your hosting provider.
2. Set the start command to `npm start`.
3. Add `MAPILLARY_TOKEN` as an environment variable in your host's dashboard.
4. Share your live URL with friends and start dueling!

---

## License

This project is open source and available under the [MIT License](LICENSE).