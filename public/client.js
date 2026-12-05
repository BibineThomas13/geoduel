const socket = io();

// --- State ---
let myId = null;
let currentMode = 'duels'; // 'solo' | 'duels' | 'classic'
let currentRoomCode = null;
let playersList = [];
let currentTarget = null;
let selectedPin = null;
let hasLockedGuess = false;
let roundEndTime = null;
let timerInterval = null;

// Map instances
let satMap = null;
let satReticle = null;
let guessMap = null;
let guessMarker = null;
let resultMap = null;
let resultLayerGroup = null;

// Mapillary 360° Street View
let mapillaryToken = '';
let mapillaryViewer = null;

// --- DOM References ---
const lobbyScreen = document.getElementById('lobby-screen');
const waitingScreen = document.getElementById('waiting-screen');
const gameScreen = document.getElementById('game-screen');
const resultOverlay = document.getElementById('result-overlay');

const playerNameInput = document.getElementById('player-name');
const gameModeSelect = document.getElementById('game-mode');
const roundTimeSelect = document.getElementById('round-time');
const roomCodeInput = document.getElementById('room-code-input');
const lobbyError = document.getElementById('lobby-error');
const lobbyPb = document.getElementById('lobby-pb');

const waitingTitle = document.getElementById('waiting-title');
const waitingDesc = document.getElementById('waiting-desc');
const roomShareBox = document.getElementById('room-share-box');
const displayRoomCode = document.getElementById('display-room-code');

const gameHud = document.getElementById('game-hud');
const p2Hud = document.getElementById('p2-hud');
const guessPanel = document.getElementById('guess-panel');
const btnMobileMap = document.getElementById('btn-mobile-map');
const btnSubmitGuess = document.getElementById('btn-submit-guess');
const statusToast = document.getElementById('status-toast');
const timerDisplay = document.getElementById('timer-display');

// --- Initialization ---

function updateLobbyPersonalBest() {
  const best = Number(localStorage.getItem('geoduel_solo_pb') || 0);
  if (best > 0) {
    lobbyPb.textContent = `🏆 Solo Personal Best: ${best.toLocaleString()} / 25,000`;
    lobbyPb.classList.remove('hidden');
  } else {
    lobbyPb.classList.add('hidden');
  }
}

async function initConfig() {
  const params = new URLSearchParams(window.location.search);
  const invitedRoom = params.get('room');
  if (invitedRoom) roomCodeInput.value = invitedRoom.toUpperCase();

  const savedName = localStorage.getItem('geoduel_name');
  if (savedName) playerNameInput.value = savedName;

  updateLobbyPersonalBest();

  try {
    const res = await fetch('/api/config');
    const cfg = await res.json();
    mapillaryToken = cfg.mapillaryToken || '';
  } catch (e) {
    console.warn('Could not fetch config', e);
  }
}

function showScreen(screen) {
  [lobbyScreen, waitingScreen, gameScreen].forEach((s) => s.classList.remove('active'));
  screen.classList.add('active');
  if (screen === lobbyScreen) updateLobbyPersonalBest();
}

function showLobbyError(msg) {
  lobbyError.textContent = msg;
  lobbyError.classList.remove('hidden');
  setTimeout(() => lobbyError.classList.add('hidden'), 4000);
}

function showToast(msg, duration = 4000) {
  statusToast.textContent = msg;
  statusToast.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => statusToast.classList.add('hidden'), duration);
}

function openMobileMap() {
  guessPanel.classList.add('open');
  if (guessMap) {
    setTimeout(() => guessMap.invalidateSize(), 260);
  }
}

function closeMobileMap() {
  guessPanel.classList.remove('open');
}

function makePinIcon(className) {
  return L.divIcon({
    className: '',
    html: `<div class="custom-pin ${className}"></div>`,
    iconSize: [20, 20],
    iconAnchor: [10, 10]
  });
}

function getSoloRank(score) {
  if (score >= 22500) return '👑 World Champion';
  if (score >= 18000) return '🥇 Master Navigator';
  if (score >= 13000) return '🥈 Globe Trotter';
  if (score >= 8000) return '🥉 Adventurer';
  return '🧭 Explorer';
}

function initGameMaps() {
  if (!satMap) {
    satMap = L.map('satellite-view', {
      zoomControl: false,
      attributionControl: false,
      minZoom: 16,
      maxZoom: 19
    });

    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19 }
    ).addTo(satMap);
  }

  if (!guessMap) {
    const satTiles = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19, attribution: '&copy; Esri' }
    );

    const satLabels = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19 }
    );

    const hybridSat = L.layerGroup([
      L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        { maxZoom: 19, attribution: '&copy; Esri' }
      ),
      satLabels
    ]);

    const streetTiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    });

    guessMap = L.map('guess-map', {
      center: [20, 0],
      zoom: 2,
      minZoom: 1,
      worldCopyJump: true,
      layers: [hybridSat]
    });

    L.control.layers(
      {
        '🛰️ Satellite + Labels': hybridSat,
        '🛰️ Pure Satellite': satTiles,
        '🗺️ Street Map': streetTiles
      },
      null,
      { position: 'topright' }
    ).addTo(guessMap);

    guessMap.on('click', (e) => {
      if (hasLockedGuess) return;
      const { lat, lng } = e.latlng;
      selectedPin = { lat, lng };

      if (guessMarker) {
        guessMarker.setLatLng([lat, lng]);
      } else {
        guessMarker = L.marker([lat, lng], { icon: makePinIcon('pin-blue') }).addTo(guessMap);
      }

      btnSubmitGuess.disabled = false;
      btnSubmitGuess.textContent = 'Lock In Guess';
      btnMobileMap.textContent = '📍 Pin Set — Open Map';
      socket.emit('updatePin', { lat, lng });
    });

    const resizeObserver = new ResizeObserver(() => {
      guessMap.invalidateSize();
    });
    resizeObserver.observe(guessPanel);
  }
}

function loadLocationView(location) {
  const satDiv = document.getElementById('satellite-view');
  const mlyDiv = document.getElementById('mapillary-view');

  if (location.imageId && mapillaryToken && window.mapillary) {
    satDiv.classList.add('hidden');
    mlyDiv.classList.remove('hidden');

    if (!mapillaryViewer) {
      mapillaryViewer = new mapillary.Viewer({
        accessToken: mapillaryToken,
        container: 'mapillary-view',
        component: {
          cover: false,
          bearing: true,
          direction: true,
          sequence: true,
          zoom: true,
          attribution: true
        }
      });
    }

    mapillaryViewer.resize();
    mapillaryViewer.moveTo(location.imageId).catch((err) => {
      console.error('Mapillary moveTo failed:', err);
    });
    return;
  }

  // Fallback to Satellite Explore mode
  mlyDiv.classList.add('hidden');
  satDiv.classList.remove('hidden');

  const { lat, lng } = location;
  if (typeof lat !== 'number' || typeof lng !== 'number') return;

  const padLat = 0.0045;
  const padLng = 0.0055;
  const bounds = L.latLngBounds([lat - padLat, lng - padLng], [lat + padLat, lng + padLng]);

  satMap.setMaxBounds(null);
  satMap.setView([lat, lng], 18, { animate: false });
  satMap.setMaxBounds(bounds);

  if (satReticle) satMap.removeLayer(satReticle);
  satReticle = L.marker([lat, lng], {
    interactive: false,
    icon: L.divIcon({
      className: '',
      html: '<div class="target-reticle"></div>',
      iconSize: [24, 24],
      iconAnchor: [12, 12]
    })
  }).addTo(satMap);

  setTimeout(() => satMap.invalidateSize(), 120);
}

function updateHud(players) {
  playersList = players;
  const [p1, p2] = players;
  if (!p1) return;

  const isSolo = currentMode === 'solo';
  gameHud.classList.toggle('solo-mode', isSolo);
  p2Hud.classList.toggle('hidden', isSolo);

  if (isSolo) {
    document.getElementById('p1-name').textContent = p1.name;
    document.getElementById('p1-stat').textContent = `${p1.totalScore.toLocaleString()} / 25,000`;
    document.getElementById('p1-bar').style.width = `${Math.min(100, (p1.totalScore / 25000) * 100)}%`;
    return;
  }

  if (!p2) return;

  document.getElementById('p1-name').textContent = p1.name + (p1.id === myId ? ' (You)' : '');
  document.getElementById('p2-name').textContent = p2.name + (p2.id === myId ? ' (You)' : '');

  if (currentMode === 'duels') {
    document.getElementById('p1-stat').textContent = `${p1.hp} HP`;
    document.getElementById('p2-stat').textContent = `${p2.hp} HP`;
    document.getElementById('p1-bar').style.width = `${(p1.hp / 6000) * 100}%`;
    document.getElementById('p2-bar').style.width = `${(p2.hp / 6000) * 100}%`;
  } else {
    document.getElementById('p1-stat').textContent = `${p1.totalScore} pts`;
    document.getElementById('p2-stat').textContent = `${p2.totalScore} pts`;
    document.getElementById('p1-bar').style.width = `${Math.min(100, (p1.totalScore / 25000) * 100)}%`;
    document.getElementById('p2-bar').style.width = `${Math.min(100, (p2.totalScore / 25000) * 100)}%`;
  }
}

function startCountdown(endTimeMs) {
  roundEndTime = endTimeMs;
  clearInterval(timerInterval);

  if (!endTimeMs) {
    timerDisplay.textContent = '∞';
    timerDisplay.classList.remove('urgent');
    return;
  }

  const tick = () => {
    const remainingSec = Math.max(0, Math.ceil((roundEndTime - Date.now()) / 1000));
    const mins = String(Math.floor(remainingSec / 60)).padStart(2, '0');
    const secs = String(remainingSec % 60).padStart(2, '0');
    timerDisplay.textContent = `${mins}:${secs}`;
    timerDisplay.classList.toggle('urgent', remainingSec <= 15);
  };

  tick();
  timerInterval = setInterval(tick, 250);
}

function lockInGuess() {
  if (hasLockedGuess || !selectedPin) return;
  hasLockedGuess = true;
  btnSubmitGuess.disabled = true;
  btnSubmitGuess.textContent =
    currentMode === 'solo' ? '✓ Scoring...' : '✓ Guess Locked! Waiting...';
  btnMobileMap.textContent = '✓ Locked In';
  closeMobileMap();
  socket.emit('submitGuess', selectedPin);
}

function formatDistance(km) {
  if (km === null || km === undefined) return 'No guess';
  if (km < 1) return `${Math.round(km * 1000)} m away`;
  return `${km.toFixed(1)} km away`;
}

// --- UI Event Listeners ---

function getName() {
  const name = playerNameInput.value.trim() || 'Explorer';
  localStorage.setItem('geoduel_name', name);
  return name;
}

document.getElementById('btn-play-solo').addEventListener('click', () => {
  socket.emit('startSolo', {
    playerName: getName(),
    roundTime: Number(roundTimeSelect.value)
  });
});

document.getElementById('btn-create-room').addEventListener('click', () => {
  socket.emit('createRoom', {
    playerName: getName(),
    mode: gameModeSelect.value,
    roundTime: Number(roundTimeSelect.value)
  });
});

document.getElementById('btn-join-room').addEventListener('click', () => {
  const code = roomCodeInput.value.trim().toUpperCase();
  if (!code) return showLobbyError('Please enter a 6-character room code.');
  socket.emit('joinRoom', {
    roomCode: code,
    playerName: getName()
  });
});

document.getElementById('btn-quick-match').addEventListener('click', () => {
  socket.emit('quickMatch', {
    playerName: getName(),
    mode: gameModeSelect.value
  });
});

document.getElementById('btn-cancel-wait').addEventListener('click', () => {
  socket.emit('cancelQuickMatch');
  socket.emit('leaveRoom');
  showScreen(lobbyScreen);
});

document.getElementById('btn-copy-link').addEventListener('click', async () => {
  const url = `${window.location.origin}${window.location.pathname}?room=${currentRoomCode}`;
  await navigator.clipboard.writeText(url);
  const btn = document.getElementById('btn-copy-link');
  btn.textContent = '✅ Link Copied!';
  setTimeout(() => (btn.textContent = '📋 Copy Invite Link'), 2000);
});

document.getElementById('btn-pin-panel').addEventListener('click', () => {
  guessPanel.classList.toggle('pinned');
});

btnMobileMap.addEventListener('click', openMobileMap);
document.getElementById('btn-close-panel').addEventListener('click', closeMobileMap);

document.getElementById('btn-recenter').addEventListener('click', () => {
  if (currentTarget) {
    loadLocationView(currentTarget);
  }
});

document.getElementById('btn-leave-game').addEventListener('click', () => {
  clearInterval(timerInterval);
  closeMobileMap();
  socket.emit('leaveRoom');
  resultOverlay.classList.add('hidden');
  showScreen(lobbyScreen);
});

btnSubmitGuess.addEventListener('click', lockInGuess);

document.getElementById('btn-next-round').addEventListener('click', () => {
  const btn = document.getElementById('btn-next-round');
  btn.disabled = true;
  btn.textContent = currentMode === 'solo' ? 'Loading...' : 'Waiting for opponent...';
  socket.emit('nextRoundReady');
});

document.getElementById('btn-rematch').addEventListener('click', () => {
  const btn = document.getElementById('btn-rematch');
  btn.disabled = true;
  btn.textContent = currentMode === 'solo' ? 'Starting...' : 'Rematch Requested...';
  socket.emit('rematchRequest');
});

document.getElementById('btn-back-lobby').addEventListener('click', () => {
  socket.emit('leaveRoom');
  resultOverlay.classList.add('hidden');
  showScreen(lobbyScreen);
});

// Keep Mapillary responsive on orientation change / resize
window.addEventListener('resize', () => {
  if (mapillaryViewer) mapillaryViewer.resize();
  if (satMap) satMap.invalidateSize();
});

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  if (e.repeat || !gameScreen.classList.contains('active')) return;

  if (!resultOverlay.classList.contains('hidden')) {
    if (currentMode === 'solo' && (e.code === 'Space' || e.code === 'Enter')) {
      e.preventDefault();
      const btnNext = document.getElementById('btn-next-round');
      const btnRematch = document.getElementById('btn-rematch');
      if (!btnNext.classList.contains('hidden') && !btnNext.disabled) {
        btnNext.click();
      } else if (!btnRematch.classList.contains('hidden') && !btnRematch.disabled) {
        btnRematch.click();
      }
    }
    return;
  }

  if (e.code === 'Space' && selectedPin && !hasLockedGuess) {
    e.preventDefault();
    lockInGuess();
  } else if (e.key.toLowerCase() === 'r' && currentTarget) {
    loadLocationView(currentTarget);
  }
});

// --- Socket.IO Listeners ---

socket.on('connect', () => {
  myId = socket.id;
});

socket.on('errorMsg', ({ message }) => {
  showLobbyError(message);
});

socket.on('roomCreated', ({ roomCode, mode }) => {
  currentRoomCode = roomCode;
  currentMode = mode;
  displayRoomCode.textContent = roomCode;
  roomShareBox.classList.remove('hidden');
  waitingTitle.textContent = 'Room Created!';
  waitingDesc.textContent = 'Share this code or invite link with your opponent to start the 1v1.';
  showScreen(waitingScreen);
});

socket.on('queueJoined', ({ mode }) => {
  roomShareBox.classList.add('hidden');
  waitingTitle.textContent = 'Searching for 1v1 Opponent...';
  waitingDesc.textContent = `Mode: ${mode === 'duels' ? 'Duels (6000 HP)' : 'Classic 5-Round'}`;
  showScreen(waitingScreen);
});

socket.on('gameStart', ({ roomCode, mode, players }) => {
  currentRoomCode = roomCode;
  currentMode = mode;
  resultOverlay.classList.add('hidden');
  closeMobileMap();
  showScreen(gameScreen);
  initGameMaps();
  updateHud(players);
});

socket.on('roundStart', ({ round, maxRounds, mode, multiplier, location, roundEndTime: endMs, players }) => {
  currentMode = mode;
  currentTarget = location;
  selectedPin = null;
  hasLockedGuess = false;

  resultOverlay.classList.add('hidden');
  statusToast.classList.add('hidden');
  closeMobileMap();

  if (guessMarker) {
    guessMap.removeLayer(guessMarker);
    guessMarker = null;
  }
  guessMap.setView([20, 0], 2);
  btnSubmitGuess.disabled = true;
  btnSubmitGuess.textContent = 'Click map to drop pin';
  btnMobileMap.textContent = '🗺️ Open Map';

  document.getElementById('round-label').textContent =
    mode === 'duels' ? `ROUND ${round}` : `ROUND ${round}/${maxRounds}`;

  const multBadge = document.getElementById('multiplier-badge');
  if (mode === 'duels') {
    multBadge.classList.remove('hidden');
    multBadge.textContent = `${multiplier}x`;
  } else {
    multBadge.classList.add('hidden');
  }

  updateHud(players);
  loadLocationView(location);
  startCountdown(endMs);
});

socket.on('opponentGuessed', ({ playerId, newEndTime, countdownShortened }) => {
  if (playerId !== myId) {
    if (countdownShortened) {
      startCountdown(newEndTime);
      showToast('⚡ Opponent locked in! 15s left!', 5000);
    } else {
      showToast('Opponent locked in their guess!', 3000);
    }
  }
});

socket.on('roundResult', ({ round, actual, results, damage, multiplier, players, isGameOver, winnerId, history }) => {
  clearInterval(timerInterval);
  closeMobileMap();
  updateHud(players);
  resultOverlay.classList.remove('hidden');

  const isSolo = currentMode === 'solo';
  const resultCardsEl = document.getElementById('result-cards');
  const resP2El = document.getElementById('res-p2');
  const dmgEl = document.getElementById('damage-summary');
  const soloBreakdownEl = document.getElementById('solo-breakdown');

  resultCardsEl.classList.toggle('solo-mode', isSolo);
  resP2El.classList.toggle('hidden', isSolo);
  dmgEl.classList.add('hidden');
  soloBreakdownEl.classList.add('hidden');
  soloBreakdownEl.innerHTML = '';

  const [p1, p2] = players;
  const r1 = results[p1.id];

  // Satellite + Labels results map
  if (!resultMap) {
    resultMap = L.map('result-map');
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19, attribution: '&copy; Esri' }
    ).addTo(resultMap);
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19 }
    ).addTo(resultMap);
    resultLayerGroup = L.layerGroup().addTo(resultMap);
  }
  resultLayerGroup.clearLayers();

  const boundsPoints = [];

  if (isSolo) {
    if (isGameOver) {
      const prevBest = Number(localStorage.getItem('geoduel_solo_pb') || 0);
      const isNewPb = p1.totalScore > prevBest;
      if (isNewPb) {
        localStorage.setItem('geoduel_solo_pb', String(p1.totalScore));
      }

      document.getElementById('result-title').textContent = isNewPb
        ? `🎉 NEW BEST! ${p1.totalScore.toLocaleString()} / 25,000`
        : `Solo Complete — ${p1.totalScore.toLocaleString()} / 25,000`;
      document.getElementById('actual-location-label').textContent =
        `${getSoloRank(p1.totalScore)}  •  ${actual.name}, ${actual.country}`;

      document.getElementById('res-p1-name').textContent = `${p1.name} — Final Score`;
      document.getElementById('res-p1-dist').textContent = `Last round: ${formatDistance(r1.distanceKm)} (+${r1.score} pts)`;
      document.getElementById('res-p1-score').textContent = `${p1.totalScore.toLocaleString()} / 25,000 pts`;

      if (history && history.length > 0) {
        soloBreakdownEl.classList.remove('hidden');
        history.forEach((item) => {
          const hr = item.results[p1.id];
          const row = document.createElement('div');
          row.className = 'sb-row';
          row.innerHTML = `
            <span class="sb-loc">R${item.round}: ${item.actual.name}, ${item.actual.country}</span>
            <span class="sb-meta">
              <span>${formatDistance(hr.distanceKm)}</span>
              <span class="sb-pts">${hr.score.toLocaleString()} pts</span>
            </span>
          `;
          soloBreakdownEl.appendChild(row);

          boundsPoints.push([item.actual.lat, item.actual.lng]);
          L.marker([item.actual.lat, item.actual.lng], { icon: makePinIcon('pin-green') })
            .bindTooltip(`R${item.round} Actual: ${item.actual.name}`)
            .addTo(resultLayerGroup);

          if (hr.guess) {
            boundsPoints.push([hr.guess.lat, hr.guess.lng]);
            L.marker([hr.guess.lat, hr.guess.lng], { icon: makePinIcon('pin-blue') })
              .bindTooltip(`R${item.round} Guess (${hr.score} pts)`)
              .addTo(resultLayerGroup);
            L.polyline(
              [[item.actual.lat, item.actual.lng], [hr.guess.lat, hr.guess.lng]],
              { color: '#3b82f6', weight: 2.5, dashArray: '6, 6' }
            ).addTo(resultLayerGroup);
          }
        });
      }
    } else {
      document.getElementById('result-title').textContent = `Round ${round} / 5 Results`;
      document.getElementById('actual-location-label').textContent = `📍 ${actual.name}, ${actual.country}`;

      document.getElementById('res-p1-name').textContent = `${p1.name} (Total: ${p1.totalScore.toLocaleString()} pts)`;
      document.getElementById('res-p1-dist').textContent = formatDistance(r1.distanceKm);
      document.getElementById('res-p1-score').textContent = `+${r1.score.toLocaleString()} pts`;

      boundsPoints.push([actual.lat, actual.lng]);
      L.marker([actual.lat, actual.lng], { icon: makePinIcon('pin-green') })
        .bindTooltip(`Actual: ${actual.name}`)
        .addTo(resultLayerGroup);

      if (r1.guess) {
        boundsPoints.push([r1.guess.lat, r1.guess.lng]);
        L.marker([r1.guess.lat, r1.guess.lng], { icon: makePinIcon('pin-blue') })
          .bindTooltip('Your Guess')
          .addTo(resultLayerGroup);
        L.polyline([[actual.lat, actual.lng], [r1.guess.lat, r1.guess.lng]], {
          color: '#3b82f6',
          weight: 3,
          dashArray: '6, 6'
        }).addTo(resultLayerGroup);
      }
    }
  } else {
    const r2 = results[p2.id];

    if (isGameOver) {
      if (winnerId === 'draw') {
        document.getElementById('result-title').textContent = '🤝 Match Drawn!';
      } else if (winnerId === myId) {
        document.getElementById('result-title').textContent = '🏆 VICTORY! You Won!';
      } else {
        document.getElementById('result-title').textContent = '💀 DEFEAT! Better Luck Next Time';
      }
    } else {
      document.getElementById('result-title').textContent = `Round ${round} Results`;
    }

    document.getElementById('actual-location-label').textContent = `📍 ${actual.name}, ${actual.country}`;

    document.getElementById('res-p1-name').textContent = p1.name;
    document.getElementById('res-p1-dist').textContent = formatDistance(r1.distanceKm);
    document.getElementById('res-p1-score').textContent = `${r1.score} pts`;

    document.getElementById('res-p2-name').textContent = p2.name;
    document.getElementById('res-p2-dist').textContent = formatDistance(r2.distanceKm);
    document.getElementById('res-p2-score').textContent = `${r2.score} pts`;

    if (currentMode === 'duels') {
      dmgEl.classList.remove('hidden');
      if (damage.amount > 0) {
        const victim = players.find((p) => p.id === damage.targetId);
        dmgEl.textContent = `💥 -${damage.amount} HP to ${victim.name} (${multiplier}x)`;
      } else {
        dmgEl.textContent = '⚖️ Tie Round (0 Damage)';
      }
    }

    boundsPoints.push([actual.lat, actual.lng]);
    L.marker([actual.lat, actual.lng], { icon: makePinIcon('pin-green') })
      .bindTooltip(`Actual: ${actual.name}`)
      .addTo(resultLayerGroup);

    if (r1.guess) {
      boundsPoints.push([r1.guess.lat, r1.guess.lng]);
      L.marker([r1.guess.lat, r1.guess.lng], { icon: makePinIcon('pin-blue') })
        .bindTooltip(p1.name)
        .addTo(resultLayerGroup);
      L.polyline([[actual.lat, actual.lng], [r1.guess.lat, r1.guess.lng]], {
        color: '#3b82f6',
        weight: 3,
        dashArray: '6, 6'
      }).addTo(resultLayerGroup);
    }

    if (r2.guess) {
      boundsPoints.push([r2.guess.lat, r2.guess.lng]);
      L.marker([r2.guess.lat, r2.guess.lng], { icon: makePinIcon('pin-red') })
        .bindTooltip(p2.name)
        .addTo(resultLayerGroup);
      L.polyline([[actual.lat, actual.lng], [r2.guess.lat, r2.guess.lng]], {
        color: '#ef4444',
        weight: 3,
        dashArray: '6, 6'
      }).addTo(resultLayerGroup);
    }
  }

  // Footer Buttons
  const btnNext = document.getElementById('btn-next-round');
  const btnRematch = document.getElementById('btn-rematch');
  const btnLobby = document.getElementById('btn-back-lobby');
  document.getElementById('ready-status').textContent = '';

  if (isGameOver) {
    btnNext.classList.add('hidden');
    btnRematch.classList.remove('hidden');
    btnRematch.disabled = false;
    btnRematch.textContent = isSolo ? '🔄 Play Again' : '🔄 Rematch';
    btnLobby.classList.remove('hidden');
  } else {
    btnNext.classList.remove('hidden');
    btnNext.disabled = false;
    btnNext.textContent = 'Next Round →';
    btnRematch.classList.add('hidden');
    btnLobby.classList.add('hidden');
  }

  setTimeout(() => {
    resultMap.invalidateSize();
    if (boundsPoints.length > 1) {
      resultMap.fitBounds(boundsPoints, { padding: [40, 40], maxZoom: 12 });
    } else if (boundsPoints.length === 1) {
      resultMap.setView(boundsPoints[0], 5);
    }
  }, 120);
});

socket.on('playerReady', ({ playerId, readyCount }) => {
  if (playerId !== myId) {
    document.getElementById('ready-status').textContent = `Opponent is ready (${readyCount}/2)`;
  }
});

socket.on('rematchOffer', ({ playerId }) => {
  if (playerId !== myId) {
    document.getElementById('ready-status').textContent = 'Opponent wants a rematch!';
  }
});

socket.on('opponentDisconnected', ({ playerName }) => {
  clearInterval(timerInterval);
  closeMobileMap();
  resultOverlay.classList.add('hidden');
  showScreen(lobbyScreen);
  showLobbyError(`${playerName} disconnected from the match.`);
});

initConfig();