const socket = io();

// --- State ---
let myId = null;
let currentMode = 'duels';
let currentRoomCode = null;
let playersList = [];
let currentTarget = null;
let selectedPin = null;
let hasLockedGuess = false;
let roundEndTime = 0;
let timerInterval = null;

// Map instances
let satMap = null;
let satReticle = null;
let guessMap = null;
let guessMarker = null;
let resultMap = null;
let resultLayerGroup = null;

// Optional Google Street View
let googleStreetViewReady = false;
let streetViewPanorama = null;
let streetViewService = null;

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

const waitingTitle = document.getElementById('waiting-title');
const waitingDesc = document.getElementById('waiting-desc');
const roomShareBox = document.getElementById('room-share-box');
const displayRoomCode = document.getElementById('display-room-code');

const guessPanel = document.getElementById('guess-panel');
const btnSubmitGuess = document.getElementById('btn-submit-guess');
const statusToast = document.getElementById('status-toast');
const timerDisplay = document.getElementById('timer-display');

// --- Initialization ---

async function initConfig() {
  // Check URL invite parameter (?room=XXXXXX)
  const params = new URLSearchParams(window.location.search);
  const invitedRoom = params.get('room');
  if (invitedRoom) {
    roomCodeInput.value = invitedRoom.toUpperCase();
  }

  // Load saved display name
  const savedName = localStorage.getItem('geoduel_name');
  if (savedName) playerNameInput.value = savedName;

  // Check if server has a Google Street View API key configured
  try {
    const res = await fetch('/api/config');
    const cfg = await res.json();
    if (cfg.googleMapsApiKey) {
      loadGoogleMapsScript(cfg.googleMapsApiKey);
    }
  } catch (e) {
    console.warn('Could not fetch config', e);
  }
}

function loadGoogleMapsScript(apiKey) {
  window.onGoogleMapsLoaded = () => {
    googleStreetViewReady = true;
    streetViewService = new google.maps.StreetViewService();
  };
  const script = document.createElement('script');
  script.src = `https://maps.googleapis.com/maps/api/js?key=${apiKey}&callback=onGoogleMapsLoaded`;
  script.async = true;
  document.head.appendChild(script);
}

function showScreen(screen) {
  [lobbyScreen, waitingScreen, gameScreen].forEach((s) => s.classList.remove('active'));
  screen.classList.add('active');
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

function makePinIcon(className) {
  return L.divIcon({
    className: '',
    html: `<div class="custom-pin ${className}"></div>`,
    iconSize: [20, 20],
    iconAnchor: [10, 10]
  });
}

function initGameMaps() {
  if (!satMap) {
    satMap = L.map('satellite-view', {
      zoomControl: true,
      attributionControl: false,
      minZoom: 16,
      maxZoom: 19
    });

    // High-res Esri World Imagery (no labels!)
    L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19 }
    ).addTo(satMap);
  }

  if (!guessMap) {
    guessMap = L.map('guess-map', {
      center: [20, 0],
      zoom: 2,
      minZoom: 1,
      worldCopyJump: true,
      attributionControl: false
    });

    L.tileLayer(
      'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
      { maxZoom: 19 }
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
      btnSubmitGuess.textContent = 'Lock In Guess (Space)';
      socket.emit('updatePin', { lat, lng });
    });

    // Keep Leaflet tiles crisp when mini-map expands/collapses
    const resizeObserver = new ResizeObserver(() => {
      guessMap.invalidateSize();
    });
    resizeObserver.observe(guessPanel);
  }
}

function loadLocationView(lat, lng) {
  const satDiv = document.getElementById('satellite-view');
  const svDiv = document.getElementById('streetview-canvas');

  const showSatellite = () => {
    svDiv.classList.add('hidden');
    satDiv.classList.remove('hidden');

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
  };

  // Use Google Street View if API key is active and panorama exists nearby
  if (googleStreetViewReady && streetViewService) {
    streetViewService.getPanorama(
      { location: { lat, lng }, radius: 500 },
      (data, status) => {
        if (status === 'OK' && data && data.location) {
          satDiv.classList.add('hidden');
          svDiv.classList.remove('hidden');

          if (!streetViewPanorama) {
            streetViewPanorama = new google.maps.StreetViewPanorama(svDiv, {
              addressControl: false,
              showRoadLabels: false,
              fullscreenControl: false,
              motionTracking: false,
              linksControl: true
            });
          }
          streetViewPanorama.setPano(data.location.pano);
          streetViewPanorama.setPov({ heading: Math.random() * 360, pitch: 0 });
        } else {
          showSatellite();
        }
      }
    );
  } else {
    showSatellite();
  }
}

function updateHud(players) {
  playersList = players;
  const [p1, p2] = players;
  if (!p1 || !p2) return;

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
  btnSubmitGuess.textContent = '✓ Guess Locked! Waiting...';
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

document.getElementById('btn-recenter').addEventListener('click', () => {
  if (currentTarget) {
    loadLocationView(currentTarget.lat, currentTarget.lng);
  }
});

document.getElementById('btn-leave-game').addEventListener('click', () => {
  clearInterval(timerInterval);
  socket.emit('leaveRoom');
  resultOverlay.classList.add('hidden');
  showScreen(lobbyScreen);
});

btnSubmitGuess.addEventListener('click', lockInGuess);

document.getElementById('btn-next-round').addEventListener('click', () => {
  const btn = document.getElementById('btn-next-round');
  btn.disabled = true;
  btn.textContent = 'Waiting for opponent...';
  socket.emit('nextRoundReady');
});

document.getElementById('btn-rematch').addEventListener('click', () => {
  const btn = document.getElementById('btn-rematch');
  btn.disabled = true;
  btn.textContent = 'Rematch Requested...';
  socket.emit('rematchRequest');
});

document.getElementById('btn-back-lobby').addEventListener('click', () => {
  socket.emit('leaveRoom');
  resultOverlay.classList.add('hidden');
  showScreen(lobbyScreen);
});

// Keyboard shortcuts: Space to lock guess, R to recenter
window.addEventListener('keydown', (e) => {
  if (!gameScreen.classList.contains('active')) return;
  if (!resultOverlay.classList.contains('hidden')) return;

  if (e.code === 'Space' && selectedPin && !hasLockedGuess) {
    e.preventDefault();
    lockInGuess();
  } else if (e.key.toLowerCase() === 'r' && currentTarget) {
    loadLocationView(currentTarget.lat, currentTarget.lng);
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

  if (guessMarker) {
    guessMap.removeLayer(guessMarker);
    guessMarker = null;
  }
  guessMap.setView([20, 0], 2);
  btnSubmitGuess.disabled = true;
  btnSubmitGuess.textContent = 'Click map to drop pin';

  document.getElementById('round-label').textContent =
    mode === 'classic' ? `ROUND ${round}/${maxRounds}` : `ROUND ${round}`;

  const multBadge = document.getElementById('multiplier-badge');
  if (mode === 'duels') {
    multBadge.classList.remove('hidden');
    multBadge.textContent = `${multiplier}x`;
  } else {
    multBadge.classList.add('hidden');
  }

  updateHud(players);
  loadLocationView(location.lat, location.lng);
  startCountdown(endMs);
});

socket.on('opponentGuessed', ({ playerId, newEndTime, countdownShortened }) => {
  if (playerId !== myId) {
    if (countdownShortened) {
      startCountdown(newEndTime);
      showToast('⚡ Opponent locked in! You have 15 seconds left!', 5000);
    } else {
      showToast('Opponent has locked in their guess!', 3000);
    }
  }
});

socket.on('roundResult', ({ round, actual, results, damage, multiplier, players, isGameOver, winnerId }) => {
  clearInterval(timerInterval);
  updateHud(players);
  resultOverlay.classList.remove('hidden');

  const [p1, p2] = players;
  const r1 = results[p1.id];
  const r2 = results[p2.id];

  // Title & Location
  if (isGameOver) {
    if (winnerId === 'draw') {
      document.getElementById('result-title').textContent = '🤝 Match Drawn!';
    } else if (winnerId === myId) {
      document.getElementById('result-title').textContent = '🏆 VICTORY! You Won the 1v1!';
    } else {
      document.getElementById('result-title').textContent = '💀 DEFEAT! Better Luck Next Time';
    }
  } else {
    document.getElementById('result-title').textContent = `Round ${round} Results`;
  }

  document.getElementById('actual-location-label').textContent = `📍 ${actual.name}, ${actual.country}`;

  // Cards
  document.getElementById('res-p1-name').textContent = p1.name;
  document.getElementById('res-p1-dist').textContent = formatDistance(r1.distanceKm);
  document.getElementById('res-p1-score').textContent = `${r1.score} pts`;

  document.getElementById('res-p2-name').textContent = p2.name;
  document.getElementById('res-p2-dist').textContent = formatDistance(r2.distanceKm);
  document.getElementById('res-p2-score').textContent = `${r2.score} pts`;

  const dmgEl = document.getElementById('damage-summary');
  if (currentMode === 'duels') {
    if (damage.amount > 0) {
      const victim = players.find((p) => p.id === damage.targetId);
      dmgEl.textContent = `💥 -${damage.amount} HP to ${victim.name} (${multiplier}x)`;
    } else {
      dmgEl.textContent = '⚖️ Tie Round (0 DMG)';
    }
  } else {
    dmgEl.textContent = 'VS';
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
    btnRematch.textContent = '🔄 Rematch';
    btnLobby.classList.remove('hidden');
  } else {
    btnNext.classList.remove('hidden');
    btnNext.disabled = false;
    btnNext.textContent = 'Next Round →';
    btnRematch.classList.add('hidden');
    btnLobby.classList.add('hidden');
  }

  // Render Result Map
  if (!resultMap) {
    resultMap = L.map('result-map', { attributionControl: false });
    L.tileLayer(
      'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
      { maxZoom: 19 }
    ).addTo(resultMap);
    resultLayerGroup = L.layerGroup().addTo(resultMap);
  }
  resultLayerGroup.clearLayers();

  const boundsPoints = [[actual.lat, actual.lng]];

  L.marker([actual.lat, actual.lng], { icon: makePinIcon('pin-green') })
    .bindTooltip(`Actual: ${actual.name}`, { permanent: false })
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

  setTimeout(() => {
    resultMap.invalidateSize();
    if (boundsPoints.length > 1) {
      resultMap.fitBounds(boundsPoints, { padding: [45, 45], maxZoom: 12 });
    } else {
      resultMap.setView([actual.lat, actual.lng], 5);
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
  resultOverlay.classList.add('hidden');
  showScreen(lobbyScreen);
  showLobbyError(`${playerName} disconnected from the match.`);
});

initConfig();