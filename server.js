const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const locations = require('./locations');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const MAPILLARY_TOKEN = process.env.MAPILLARY_TOKEN || '';

app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/config', (req, res) => {
  res.json({
    mapillaryToken: MAPILLARY_TOKEN
  });
});

// In-memory state
const rooms = new Map();
const quickMatchQueue = {
  duels: [],
  classic: []
};

// --- Helper Functions ---

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function normalizeLng(lng) {
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(normalizeLng(lng2) - normalizeLng(lng1));
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function calculateScore(distanceKm) {
  if (distanceKm === null || distanceKm === undefined) return 0;
  if (distanceKm < 0.05) return 5000;
  return Math.max(0, Math.round(5000 * Math.exp(-distanceKm / 2000)));
}

function getDuelsMultiplier(round) {
  if (round <= 3) return 1;
  if (round === 4) return 1.5;
  if (round === 5) return 2;
  if (round === 6) return 2.5;
  return 3 + (round - 7) * 0.5;
}

async function findMapillaryPano(lat, lng) {
  if (!MAPILLARY_TOKEN) return null;

  const delta = 0.004;
  const bbox = `${lng - delta},${lat - delta},${lng + delta},${lat + delta}`;

  const query = async (panoOnly) => {
    const url =
      `https://graph.mapillary.com/images?access_token=${encodeURIComponent(MAPILLARY_TOKEN)}` +
      `&fields=id,geometry,is_pano&bbox=${bbox}&limit=10` +
      (panoOnly ? '&is_pano=true' : '');

    const res = await fetch(url);
    if (!res.ok) return null;
    const json = await res.json();
    if (!json.data || json.data.length === 0) return null;

    const img = json.data[Math.floor(Math.random() * json.data.length)];
    const [imgLng, imgLat] = img.geometry.coordinates;
    return { imageId: img.id, lat: imgLat, lng: imgLng };
  };

  try {
    return (await query(true)) || (await query(false));
  } catch (err) {
    console.error('Mapillary lookup failed:', err.message);
    return null;
  }
}

function sanitizePlayers(room) {
  return room.players.map((p) => ({
    id: p.id,
    name: p.name,
    hp: p.hp,
    totalScore: p.totalScore,
    hasGuessed: Boolean(room.guesses[p.id])
  }));
}

function createRoomObject(code, mode, roundTime) {
  const safeMode = mode === 'solo' ? 'solo' : mode === 'classic' ? 'classic' : 'duels';
  const parsedTime = Number(roundTime);
  // Allow unlimited timer (0) in Solo mode only; clamp 1v1 timers between 20s and 180s
  const safeRoundTime =
    safeMode === 'solo' && parsedTime === 0
      ? 0
      : Math.min(Math.max(parsedTime || 60, 20), 180);

  return {
    code,
    mode: safeMode,
    roundTime: safeRoundTime,
    maxRounds: safeMode === 'duels' ? 99 : 5,
    state: 'waiting',
    round: 0,
    deck: shuffleArray(locations),
    currentLocation: null,
    history: [],
    players: [],
    guesses: {},
    pendingPins: {},
    readyForNext: new Set(),
    rematchVotes: new Set(),
    timer: null,
    roundEndTime: null
  };
}

function clearRoomTimer(room) {
  if (room.timer) {
    clearTimeout(room.timer);
    room.timer = null;
  }
}

async function startRound(room) {
  clearRoomTimer(room);
  room.round += 1;
  room.state = 'playing';
  room.guesses = {};
  room.pendingPins = {};
  room.readyForNext.clear();

  if (room.deck.length === 0) {
    room.deck = shuffleArray(locations);
  }
  const baseLoc = { ...room.deck.pop() };

  const pano = await findMapillaryPano(baseLoc.lat, baseLoc.lng);
  if (pano) {
    baseLoc.lat = pano.lat;
    baseLoc.lng = pano.lng;
    baseLoc.imageId = pano.imageId;
  } else {
    baseLoc.imageId = null;
  }

  room.currentLocation = baseLoc;

  if (room.roundTime > 0) {
    const durationMs = room.roundTime * 1000;
    room.roundEndTime = Date.now() + durationMs;
    room.timer = setTimeout(() => {
      finishRound(room);
    }, durationMs);
  } else {
    room.roundEndTime = null; // Unlimited time (Solo)
  }

  io.to(room.code).emit('roundStart', {
    round: room.round,
    maxRounds: room.maxRounds,
    mode: room.mode,
    multiplier: room.mode === 'duels' ? getDuelsMultiplier(room.round) : 1,
    location: pano
      ? { imageId: pano.imageId }
      : { lat: baseLoc.lat, lng: baseLoc.lng, imageId: null },
    roundEndTime: room.roundEndTime,
    players: sanitizePlayers(room)
  });
}

function finishRound(room) {
  if (room.state !== 'playing') return;
  clearRoomTimer(room);
  room.state = 'round_end';

  const actual = room.currentLocation;
  const multiplier = room.mode === 'duels' ? getDuelsMultiplier(room.round) : 1;

  for (const player of room.players) {
    if (!room.guesses[player.id] && room.pendingPins[player.id]) {
      room.guesses[player.id] = room.pendingPins[player.id];
    }
  }

  const results = {};
  for (const player of room.players) {
    const guess = room.guesses[player.id] || null;
    let distanceKm = null;
    let score = 0;

    if (guess) {
      distanceKm = haversineKm(actual.lat, actual.lng, guess.lat, guess.lng);
      score = calculateScore(distanceKm);
    }

    player.totalScore += score;
    results[player.id] = {
      name: player.name,
      guess,
      distanceKm,
      score
    };
  }

  room.history.push({
    round: room.round,
    actual,
    results
  });

  const [p1, p2] = room.players;
  let damage = { targetId: null, amount: 0 };

  if (room.mode === 'duels' && p1 && p2) {
    const s1 = results[p1.id].score;
    const s2 = results[p2.id].score;
    const diff = Math.round(Math.abs(s1 - s2) * multiplier);

    if (s1 > s2) {
      p2.hp = Math.max(0, p2.hp - diff);
      damage = { targetId: p2.id, amount: diff };
    } else if (s2 > s1) {
      p1.hp = Math.max(0, p1.hp - diff);
      damage = { targetId: p1.id, amount: diff };
    }
  }

  let isGameOver = false;
  let winnerId = null;

  if (room.mode === 'solo' && p1) {
    if (room.round >= room.maxRounds) {
      isGameOver = true;
      winnerId = p1.id;
    }
  } else if (p1 && p2) {
    if (room.mode === 'duels') {
      if (p1.hp <= 0 || p2.hp <= 0) {
        isGameOver = true;
        if (p1.hp > p2.hp) winnerId = p1.id;
        else if (p2.hp > p1.hp) winnerId = p2.id;
        else winnerId = 'draw';
      }
    } else if (room.round >= room.maxRounds) {
      isGameOver = true;
      if (p1.totalScore > p2.totalScore) winnerId = p1.id;
      else if (p2.totalScore > p1.totalScore) winnerId = p2.id;
      else winnerId = 'draw';
    }
  }

  if (isGameOver) {
    room.state = 'game_over';
  }

  io.to(room.code).emit('roundResult', {
    round: room.round,
    actual,
    results,
    damage,
    multiplier,
    players: sanitizePlayers(room),
    isGameOver,
    winnerId,
    history: isGameOver ? room.history : null
  });
}

function resetRoomForRematch(room) {
  clearRoomTimer(room);
  room.round = 0;
  room.state = 'playing';
  room.deck = shuffleArray(locations);
  room.history = [];
  room.rematchVotes.clear();
  for (const p of room.players) {
    p.hp = 6000;
    p.totalScore = 0;
  }
  io.to(room.code).emit('gameStart', {
    roomCode: room.code,
    mode: room.mode,
    players: sanitizePlayers(room)
  });
  startRound(room);
}

function removeFromQueues(socketId) {
  for (const mode of ['duels', 'classic']) {
    const idx = quickMatchQueue[mode].findIndex((item) => item.socket.id === socketId);
    if (idx !== -1) quickMatchQueue[mode].splice(idx, 1);
  }
}

function leaveCurrentRoom(socket) {
  const roomCode = socket.data.roomCode;
  if (!roomCode) return;
  const room = rooms.get(roomCode);
  socket.leave(roomCode);
  socket.data.roomCode = null;

  if (!room) return;
  const leavingPlayer = room.players.find((p) => p.id === socket.id);
  room.players = room.players.filter((p) => p.id !== socket.id);

  if (room.players.length === 0) {
    clearRoomTimer(room);
    rooms.delete(roomCode);
  } else {
    clearRoomTimer(room);
    room.state = 'waiting';
    io.to(roomCode).emit('opponentDisconnected', {
      playerName: leavingPlayer ? leavingPlayer.name : 'Opponent'
    });
  }
}

// --- Socket.IO Events ---

io.on('connection', (socket) => {
  socket.on('startSolo', ({ playerName, roundTime }) => {
    removeFromQueues(socket.id);
    leaveCurrentRoom(socket);

    const name = (playerName || 'Explorer').trim().slice(0, 18) || 'Explorer';
    const code = generateRoomCode();
    const room = createRoomObject(code, 'solo', roundTime);

    room.players.push({
      id: socket.id,
      name,
      hp: 6000,
      totalScore: 0
    });

    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;

    socket.emit('gameStart', {
      roomCode: code,
      mode: 'solo',
      players: sanitizePlayers(room)
    });

    startRound(room);
  });

  socket.on('createRoom', ({ playerName, mode, roundTime }) => {
    removeFromQueues(socket.id);
    leaveCurrentRoom(socket);

    const name = (playerName || 'Player 1').trim().slice(0, 18) || 'Player 1';
    const code = generateRoomCode();
    const room = createRoomObject(code, mode === 'classic' ? 'classic' : 'duels', roundTime);

    room.players.push({
      id: socket.id,
      name,
      hp: 6000,
      totalScore: 0
    });

    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;

    socket.emit('roomCreated', {
      roomCode: code,
      mode: room.mode,
      roundTime: room.roundTime
    });
  });

  socket.on('joinRoom', ({ roomCode, playerName }) => {
    removeFromQueues(socket.id);
    leaveCurrentRoom(socket);

    const code = (roomCode || '').trim().toUpperCase();
    const room = rooms.get(code);

    if (!room) {
      return socket.emit('errorMsg', { message: `Room "${code}" not found.` });
    }
    if (room.mode === 'solo' || room.players.length >= 2) {
      return socket.emit('errorMsg', { message: 'This room is already full.' });
    }

    const name = (playerName || 'Player 2').trim().slice(0, 18) || 'Player 2';
    room.players.push({
      id: socket.id,
      name,
      hp: 6000,
      totalScore: 0
    });

    socket.join(code);
    socket.data.roomCode = code;

    io.to(code).emit('gameStart', {
      roomCode: code,
      mode: room.mode,
      players: sanitizePlayers(room)
    });

    startRound(room);
  });

  socket.on('quickMatch', ({ playerName, mode }) => {
    removeFromQueues(socket.id);
    leaveCurrentRoom(socket);

    const safeMode = mode === 'classic' ? 'classic' : 'duels';
    const name = (playerName || 'Explorer').trim().slice(0, 18) || 'Explorer';
    const queue = quickMatchQueue[safeMode];

    if (queue.length > 0) {
      const opponent = queue.shift();
      const code = generateRoomCode();
      const room = createRoomObject(code, safeMode, 60);

      room.players.push(
        { id: opponent.socket.id, name: opponent.name, hp: 6000, totalScore: 0 },
        { id: socket.id, name, hp: 6000, totalScore: 0 }
      );

      rooms.set(code, room);
      opponent.socket.join(code);
      opponent.socket.data.roomCode = code;
      socket.join(code);
      socket.data.roomCode = code;

      io.to(code).emit('gameStart', {
        roomCode: code,
        mode: room.mode,
        players: sanitizePlayers(room)
      });

      startRound(room);
    } else {
      queue.push({ socket, name });
      socket.emit('queueJoined', { mode: safeMode });
    }
  });

  socket.on('cancelQuickMatch', () => {
    removeFromQueues(socket.id);
  });

  socket.on('updatePin', ({ lat, lng }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.state !== 'playing') return;
    if (typeof lat !== 'number' || typeof lng !== 'number') return;

    room.pendingPins[socket.id] = {
      lat,
      lng: normalizeLng(lng)
    };
  });

  socket.on('submitGuess', ({ lat, lng }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.state !== 'playing') return;
    if (room.guesses[socket.id]) return;
    if (typeof lat !== 'number' || typeof lng !== 'number') return;

    room.guesses[socket.id] = {
      lat,
      lng: normalizeLng(lng)
    };

    const allGuessed = room.players.every((p) => Boolean(room.guesses[p.id]));

    if (allGuessed) {
      finishRound(room);
    } else if (room.roundEndTime) {
      const remainingMs = room.roundEndTime - Date.now();
      const rushMs = 15000;
      let countdownShortened = false;

      if (remainingMs > rushMs) {
        clearRoomTimer(room);
        room.roundEndTime = Date.now() + rushMs;
        countdownShortened = true;
        room.timer = setTimeout(() => {
          finishRound(room);
        }, rushMs);
      }

      io.to(room.code).emit('opponentGuessed', {
        playerId: socket.id,
        newEndTime: room.roundEndTime,
        countdownShortened
      });
    }
  });

  socket.on('nextRoundReady', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.state !== 'round_end') return;

    room.readyForNext.add(socket.id);
    io.to(room.code).emit('playerReady', {
      playerId: socket.id,
      readyCount: room.readyForNext.size
    });

    if (room.readyForNext.size >= room.players.length) {
      startRound(room);
    }
  });

  socket.on('rematchRequest', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.state !== 'game_over') return;

    const neededPlayers = room.mode === 'solo' ? 1 : 2;
    if (room.players.length < neededPlayers) return;

    room.rematchVotes.add(socket.id);
    io.to(room.code).emit('rematchOffer', {
      playerId: socket.id,
      votes: room.rematchVotes.size
    });

    if (room.rematchVotes.size >= neededPlayers) {
      resetRoomForRematch(room);
    }
  });

  socket.on('leaveRoom', () => {
    removeFromQueues(socket.id);
    leaveCurrentRoom(socket);
  });

  socket.on('disconnect', () => {
    removeFromQueues(socket.id);
    leaveCurrentRoom(socket);
  });
});

server.listen(PORT, () => {
  console.log(`GeoDuel running at http://localhost:${PORT}`);
  if (MAPILLARY_TOKEN) {
    console.log('Mapillary token detected -> 360° Street View mode enabled!');
  } else {
    console.log('No MAPILLARY_TOKEN set -> Running in Zero-Config Satellite Explore mode.');
  }
});