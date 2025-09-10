const express = require('express');
const http = require('http');
const path = require('path');
const cors = require('cors');
const { Server } = require('socket.io');

const app = express();
app.use(cors());
app.use(express.json());

// Serve static client
const publicDir = path.join(__dirname, 'public');
app.use(express.static(publicDir));

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
});

// Simple in-memory state
let roundNumber = 1;
let sceneNumber = 1;
let sceneName = 'Сцена 1';
const likesByKey = new Map();

// Predefined Round 1 scenes (5). Names can be edited.
let round1Scenes = [
  { number: 1, name: 'Сцена 1' },
  { number: 2, name: 'Сцена 2' },
  { number: 3, name: 'Сцена 3' },
  { number: 4, name: 'Сцена 4' },
  { number: 5, name: 'Сцена 5' },
];

// Round 2 scenes will be computed (top-3 from round 1)
let round2Scenes = [];
// Round 3 scenes will be computed (top-2 from round 2)
let round3Scenes = [];
// Final round (top-1 from round 3)
let finalScene = null; // { number: 1, name, sourceId }

// Viewer registration tracking (legacy unique registrations)
const registeredViewerIds = new Set();
// Active viewer tabs (by socket)
const viewerSocketIds = new Set();

// Votes for "next scene" per scene key
const votesByKey = new Map(); // key -> Set<socketId>
const thresholdEmittedKeys = new Set();

function broadcastActiveViewers() {
  io.emit('viewer:active_count', { count: viewerSocketIds.size });
  // Also update vote progress percentages when active changes
  emitVoteProgress();
}

function generateViewerId() {
  // 6-digit code as string
  return String(Math.floor(100000 + Math.random() * 900000));
}

function getSceneKey() {
  return `r${roundNumber}-s${sceneNumber}`;
}

function getLikes() {
  return likesByKey.get(getSceneKey()) || 0;
}

function ensureLikesEntry() {
  const key = getSceneKey();
  if (!likesByKey.has(key)) likesByKey.set(key, 0);
}

function getRoundPool(round) {
  return round === 1
    ? round1Scenes
    : round === 2
    ? round2Scenes
    : round === 3
    ? round3Scenes
    : finalScene
    ? [finalScene]
    : [];
}

function getRoundScenes(round) {
  const pool = getRoundPool(round);
  return pool.map((s) => ({ number: s.number, name: s.name }));
}

function resetVotesForCurrentScene() {
  votesByKey.set(getSceneKey(), new Set());
  thresholdEmittedKeys.delete(getSceneKey());
  emitVoteProgress();
}

function setScene(newSceneNumber, newSceneName) {
  sceneNumber = newSceneNumber;
  sceneName = newSceneName || `Сцена ${sceneNumber}`;
  ensureLikesEntry();
  resetVotesForCurrentScene();
}

function nextScene() {
  const pool = getRoundPool(roundNumber);
  if (pool.length === 0) return;
  const idx = pool.findIndex((s) => s.number === sceneNumber);
  if (idx === -1) return;
  if (idx + 1 >= pool.length) return; // do not advance past last scene
  const next = pool[idx + 1];
  setScene(next.number, next.name);
}

function listScenesWithLikes(round) {
  const scenes =
    round === 1
      ? round1Scenes
      : round === 2
      ? round2Scenes
      : round === 3
      ? round3Scenes
      : round === 4
      ? finalScene
        ? [finalScene]
        : []
      : [];
  return scenes.map((s) => {
    const key = `r${round}-s${s.number}`;
    const likes = likesByKey.get(key) || 0;
    return { round, number: s.number, name: s.name, likes };
  });
}

function computeRound2Top3() {
  // Gather likes for round 1 scenes
  const data = round1Scenes.map((s) => {
    const key = `r1-s${s.number}`;
    const likes = likesByKey.get(key) || 0;
    return { number: s.number, name: s.name, likes, sourceId: s.number };
  });
  data.sort((a, b) => b.likes - a.likes);
  const top3 = data.slice(0, 3);
  // Keep the same names; renumber scenes 1..3 for round 2
  round2Scenes = top3.map((s, idx) => ({ number: idx + 1, name: s.name, sourceId: s.sourceId }));
}

function computeRound3Top2() {
  const data = round2Scenes.map((s) => {
    const key = `r2-s${s.number}`;
    const likes = likesByKey.get(key) || 0;
    return { number: s.number, name: s.name, likes, sourceId: s.sourceId };
  });
  data.sort((a, b) => b.likes - a.likes);
  const top2 = data.slice(0, 2);
  round3Scenes = top2.map((s, idx) => ({ number: idx + 1, name: s.name, sourceId: s.sourceId }));
}

function computeFinalTop1() {
  const data = round3Scenes.map((s) => {
    const key = `r3-s${s.number}`;
    const likes = likesByKey.get(key) || 0;
    return { number: s.number, name: s.name, likes, sourceId: s.sourceId };
  });
  data.sort((a, b) => b.likes - a.likes);
  const top1 = data[0];
  finalScene = top1 ? { number: 1, name: top1.name, sourceId: top1.sourceId } : null;
}

function resetAll() {
  roundNumber = 1;
  sceneNumber = 1;
  sceneName = 'Сцена 1';
  likesByKey.clear();
  votesByKey.clear();
  thresholdEmittedKeys.clear();
  round1Scenes = [
    { number: 1, name: 'Сцена 1' },
    { number: 2, name: 'Сцена 2' },
    { number: 3, name: 'Сцена 3' },
    { number: 4, name: 'Сцена 4' },
    { number: 5, name: 'Сцена 5' },
  ];
  round2Scenes = [];
  round3Scenes = [];
  finalScene = null;
  ensureLikesEntry();
  resetVotesForCurrentScene();
}

function emitVoteProgress() {
  const key = getSceneKey();
  const set = votesByKey.get(key) || new Set();
  const count = set.size;
  const total = viewerSocketIds.size || 1; // avoid div by 0
  const percent = Math.round((count / total) * 100);
  io.emit('vote:progress', { round: roundNumber, sceneNumber, count, total, percent });
}

// API: register viewer and return viewerId and deep link
app.post('/api/register', (req, res) => {
  const id = generateViewerId();
  registeredViewerIds.add(id);
  io.emit('viewer:count_updated', { count: registeredViewerIds.size });
  res.json({ viewerId: id, url: `/viewer.html?viewerId=${encodeURIComponent(id)}` });
});

// API: get stats (for director initial state)
app.get('/api/stats', (req, res) => {
  res.json({ viewers: registeredViewerIds.size });
});

// API: get active viewers count
app.get('/api/active', (req, res) => {
  res.json({ active: viewerSocketIds.size });
});

io.on('connection', (socket) => {
  // Send initial state
  socket.emit('state:init', {
    round: roundNumber,
    sceneNumber,
    sceneName,
    likes: getLikes(),
  });
  socket.emit('round:scenes', { round: roundNumber, scenes: getRoundScenes(roundNumber) });
  emitVoteProgress();

  // Viewer joins with id, count unique
  socket.on('viewer:join', ({ viewerId }) => {
    if (!viewerId) return;
    const before = registeredViewerIds.size;
    registeredViewerIds.add(String(viewerId));
    if (registeredViewerIds.size !== before) {
      io.emit('viewer:count_updated', { count: registeredViewerIds.size });
    }
  });

  // Viewer marks this socket as an active viewer tab
  socket.on('viewer:online', () => {
    viewerSocketIds.add(socket.id);
    broadcastActiveViewers();
  });

  socket.on('disconnect', () => {
    if (viewerSocketIds.has(socket.id)) {
      viewerSocketIds.delete(socket.id);
      broadcastActiveViewers();
    }
  });

  // Viewer votes for next scene
  socket.on('vote:next', () => {
    const key = getSceneKey();
    if (!votesByKey.has(key)) votesByKey.set(key, new Set());
    const voters = votesByKey.get(key);
    voters.add(socket.id);
    emitVoteProgress();
    const total = viewerSocketIds.size || 1;
    const percent = voters.size / total;
    if (percent >= 0.8 && !thresholdEmittedKeys.has(key)) {
      thresholdEmittedKeys.add(key);
      io.emit('vote:threshold', { round: roundNumber, sceneNumber, percent: Math.round(percent * 100) });
    }
  });

  // Director subscribes to full state
  socket.on('director:get_state', () => {
    const round1 = listScenesWithLikes(1);
    const round2 = listScenesWithLikes(2);
    const round3 = listScenesWithLikes(3);
    const finalR = listScenesWithLikes(4);
    socket.emit('director:state', {
      round: roundNumber,
      current: { sceneNumber, sceneName, likes: getLikes() },
      round1,
      round2,
      round3,
      finalR,
    });
  });

  // Director computes round 2 top-3 and broadcasts
  socket.on('director:compute_round2', () => {
    computeRound2Top3();
    const round2 = listScenesWithLikes(2);
    io.emit('director:round2_ready', { round2 });
    io.emit('round:scenes', { round: 2, scenes: getRoundScenes(2) });
  });

  // Director computes round 3 (top-2 from round 2)
  socket.on('director:compute_round3', () => {
    computeRound3Top2();
    const round3 = listScenesWithLikes(3);
    io.emit('director:round3_ready', { round3 });
    io.emit('round:scenes', { round: 3, scenes: getRoundScenes(3) });
  });

  // Director computes final (top-1 from round 3)
  socket.on('director:compute_final', () => {
    computeFinalTop1();
    const finalR = listScenesWithLikes(4);
    io.emit('director:final_ready', { finalR });
    io.emit('round:scenes', { round: 4, scenes: getRoundScenes(4) });
  });

  // Director resets everything to initial state
  socket.on('director:reset_all', () => {
    resetAll();
    // Broadcast new scene and full director state
    io.emit('scene:updated', {
      round: roundNumber,
      sceneNumber,
      sceneName,
      likes: getLikes(),
    });
    io.emit('round:scenes', { round: roundNumber, scenes: getRoundScenes(roundNumber) });
    io.emit('director:state', {
      round: roundNumber,
      current: { sceneNumber, sceneName, likes: getLikes() },
      round1: listScenesWithLikes(1),
      round2: listScenesWithLikes(2),
      round3: listScenesWithLikes(3),
      finalR: listScenesWithLikes(4),
    });
  });

  // Director sets current round (1, 2, 3 or 4=final) and scene
  socket.on('director:set_round', (newRound) => {
    if (![1, 2, 3, 4].includes(newRound)) return;
    roundNumber = newRound;
    // Default to first scene of the round
    const pool =
      newRound === 1
        ? round1Scenes
        : newRound === 2
        ? round2Scenes
        : newRound === 3
        ? round3Scenes
        : finalScene
        ? [finalScene]
        : [];
    if (pool.length === 0) return;
    const first = pool[0];
    setScene(first.number, first.name);
    io.emit('scene:updated', {
      round: roundNumber,
      sceneNumber,
      sceneName,
      likes: getLikes(),
    });
    io.emit('round:scenes', { round: roundNumber, scenes: getRoundScenes(roundNumber) });
  });

  socket.on('director:set_scene', ({ round, scene }) => {
    if (![1, 2, 3, 4].includes(round)) return;
    const pool =
      round === 1
        ? round1Scenes
        : round === 2
        ? round2Scenes
        : round === 3
        ? round3Scenes
        : finalScene
        ? [finalScene]
        : [];
    const found = pool.find((s) => s.number === scene);
    if (!found) return;
    roundNumber = round;
    setScene(found.number, found.name);
    io.emit('scene:updated', {
      round: roundNumber,
      sceneNumber,
      sceneName,
      likes: getLikes(),
    });
  });

  // Director advances to next scene within the current round
  socket.on('director:advance_scene', () => {
    const before = `${roundNumber}-${sceneNumber}`;
    nextScene();
    const after = `${roundNumber}-${sceneNumber}`;
    if (before !== after) {
      io.emit('scene:updated', {
        round: roundNumber,
        sceneNumber,
        sceneName,
        likes: getLikes(),
      });
    }
  });

  // Director updates round 1 scene name (propagate forward where applicable)
  socket.on('director:update_scene_name', ({ scene, name }) => {
    if (!name || typeof name !== 'string') return;
    const s = round1Scenes.find((x) => x.number === scene);
    if (!s) return;
    s.name = name;
    // Update derived rounds where sourceId matches
    round2Scenes = round2Scenes.map((x) =>
      x.sourceId === scene ? { ...x, name } : x
    );
    round3Scenes = round3Scenes.map((x) =>
      x.sourceId === scene ? { ...x, name } : x
    );
    if (finalScene && finalScene.sourceId === scene) {
      finalScene = { ...finalScene, name };
    }
    // If current scene matches, update and broadcast
    if (roundNumber === 1 && sceneNumber === scene) {
      setScene(sceneNumber, name);
      io.emit('scene:updated', {
        round: roundNumber,
        sceneNumber,
        sceneName,
        likes: getLikes(),
      });
    }
    // Notify director to refresh tables
    io.emit('director:state', {
      round: roundNumber,
      current: { sceneNumber, sceneName, likes: getLikes() },
      round1: listScenesWithLikes(1),
      round2: listScenesWithLikes(2),
      round3: listScenesWithLikes(3),
      finalR: listScenesWithLikes(4),
    });
    // Update viewer round lists where applicable
    [1, 2, 3, 4].forEach((r) => {
      io.emit('round:scenes', { round: r, scenes: getRoundScenes(r) });
    });
  });

  // Anyone requests next scene (temporary for viewer prototype)
  socket.on('scene:next', () => {
    nextScene();
    io.emit('scene:updated', {
      round: roundNumber,
      sceneNumber,
      sceneName,
      likes: getLikes(),
    });
  });

  // Audience sends like
  socket.on('like:send', () => {
    const key = getSceneKey();
    const currentLikes = (likesByKey.get(key) || 0) + 1;
    likesByKey.set(key, currentLikes);
    io.emit('likes:updated', {
      round: roundNumber,
      sceneNumber,
      sceneName,
      likes: currentLikes,
    });
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`Server running on http://localhost:${PORT}`);
});


