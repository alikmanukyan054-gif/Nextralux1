'use strict';
/* ═══════════════════════════════════════════════════════════
   NEXTRALUX
   Changes:
   - [TOUCH] All touch events use pointerdown for instant response
   - [TOUCH] Passive listeners where possible, preventDefault only on canvas
   - [TOUCH] Removed all delays, double-tap zoom prevention
   - [SETTINGS] Fullscreen tabbed layout — no vertical scroll needed
   - [POWERUP] New: Double Jump (djump) — tap again in air for extra boost
   - [POWERUP] New: Ghost Mode — pass through one obstacle
   - [DAILY] Daily reward system with streak tracking
   - [EFFECTS] Screen shake on death, hit flash on near-miss, slow-mo vignette
   - [EFFECTS] Smoother particle trails, bigger death burst
   - [PERF] Particle pool, reduced BG complexity in perf mode
   - [PERF] requestAnimationFrame batching for DOM updates
   - [CODE] Modular bindBtn, unified input handler
═══════════════════════════════════════════════════════════ */


// ── PWA ──────────────────────────────────────────────
(function setupPWA() {
  const manifest = { name:"Nextralux",short_name:"Nextralux",start_url:"./",display:"fullscreen",orientation:"portrait",background_color:"#07080f",theme_color:"#07080f",icons:[{src:"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 192 192'%3E%3Crect width='192' height='192' fill='%2307080f'/%3E%3Crect x='56' y='56' width='80' height='80' rx='16' fill='%2300f5ff'/%3E%3C/svg%3E",sizes:"192x192",type:"image/svg+xml"}] };
  const blob = new Blob([JSON.stringify(manifest)],{type:'application/json'});
  document.getElementById('pwaManifest').href = URL.createObjectURL(blob);
  if ('serviceWorker' in navigator) {
    const swCode = `const C='neon-v4';self.addEventListener('install',e=>e.waitUntil(caches.open(C).then(c=>c.addAll(['./'])).then(()=>self.skipWaiting())));self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==C).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));self.addEventListener('fetch',e=>e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request)).catch(()=>caches.match('./'))));`;
    navigator.serviceWorker.register(URL.createObjectURL(new Blob([swCode],{type:'application/javascript'}))).catch(()=>{});
  }
})();
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); deferredInstall = e;
  setTimeout(() => document.getElementById('installBanner').classList.add('show'), 3000);
});
document.getElementById('installBtn').addEventListener('click', () => {
  if (deferredInstall) { deferredInstall.prompt(); deferredInstall.userChoice.then(()=>{ deferredInstall=null; document.getElementById('installBanner').classList.remove('show'); }); }
});
document.getElementById('installClose').addEventListener('click', () => document.getElementById('installBanner').classList.remove('show'));

// ── FULLSCREEN ───────────────────────────────────────

let _fsRequested = false;
document.addEventListener('pointerdown', () => {
  if (!_fsRequested && /Android|iPhone|iPad/i.test(navigator.userAgent)) {
    _fsRequested = true;
    const el = document.documentElement;
    (el.requestFullscreen||el.webkitRequestFullscreen||function(){}).call(el).catch(()=>{});
  }
}, { passive: true });

// ── DEVICE INFO ──────────────────────────────────────
const DeviceInfo = (() => {
  const ua = navigator.userAgent;
  const isMobile = /Android|iPhone|iPad|iPod/i.test(ua);
  const isLowEnd = isMobile && (navigator.hardwareConcurrency <= 4 || (navigator.deviceMemory && navigator.deviceMemory <= 2));
  const pixelRatio = Math.min(window.devicePixelRatio || 1, isLowEnd ? 1.5 : 2);
  return { isMobile, isLowEnd, pixelRatio };
})();

// ── SAVE ─────────────────────────────────────────────
const SAVE_KEY = 'neonDashUltra_v4';
let save = loadSave();
function defaultSave() {
  return {
    bestScore:0, coins:100, xp:0, level:1, gamesPlayed:0,
    // [DAILY] daily reward tracking
    lastDaily:0, dailyStreak:0, lastDailyDate:'',
    settings: { music:true, sfx:true, vol:70, diff:'normal', vibration:true, perfMode:DeviceInfo.isLowEnd, theme:'cyber', lang:'en', track:'synth', showFPS:false, resScale:100 },
    // [POWERUP] added djump and ghost to owned
    ownedPowerups: { shield:2, slow:2, x2:1, djump:2, ghost:1 },
    queuedPowerups: {},
    ownedSkins:['default'], activeSkin:'default',
    achievements:{}, upgrades:{ startSpeed:0, extraLife:0, coinMagnet:0 },
    firstTime:true, ratedUs:false,
  };
}
function loadSave() {
  try {
    const d = localStorage.getItem(SAVE_KEY);
    if (!d) return defaultSave();
    const parsed = JSON.parse(d);
    const def = defaultSave();
    // Deep merge settings so new default keys aren't lost
    return { ...def, ...parsed, settings: { ...def.settings, ...(parsed.settings || {}) } };
  } catch(e) { return defaultSave(); }
}
function writeSave() {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch(e) {}
}

// ── CONSTANTS ─────────────────────────────────────────
// Physics — balanced for mobile: snappy jump, readable arcs
const GRAVITY = 0.48;           // was 0.55 — slightly floatier
const JUMP_FORCE = -12.5;       // was -11.5 — more satisfying height
const DOUBLE_JUMP_FORCE = -11;  // was -10

// World
const PLAYER_SIZE = 28;
const GROUND_H = 60;
const OBSTACLE_W = 48;          // was 52 — slightly thinner pillars
const OBSTACLE_GAP = 210;       // was 185 — more room to breathe at start

// Speed — gentler ramp-up
const INITIAL_SPEED = 3.8;      // was 4.2 — less scary start
const SPEED_INC = 0.25;         // was 0.35 — slower acceleration
const DIFF_INTERVAL = 15000;    // was 12000 — longer between speed bumps

// Difficulty multipliers — rebalanced
const DIFF_MODS = {
  easy:   { speed:.75, gap:1.35, inc:.55 },  // was .80/1.25/.70
  normal: { speed:1.00, gap:1.10, inc:.85 }, // was 1.00/1.00/1.00 — gap bigger, slower inc
  hard:   { speed:1.20, gap:.90, inc:1.15 }, // was 1.25/.85/1.30
  insane: { speed:1.40, gap:.75, inc:1.40 }, // was 1.50/.70/1.60
};
const SKINS = [
  { id:'default',    name:'CYBER CUBE',   color:['#00f5ff','#0099ff','#7b00ff'], icon:'🟦', cost:0,    levelReq:0  },
  { id:'greenCube',  name:'GREEN CUBE',   color:['#39ff14','#00ff88','#00cc44'], icon:'🟩', cost:0,    levelReq:3  },
  { id:'fireCube',   name:'FIRE CUBE',    color:['#ff5500','#ff2200','#ff9900'], icon:'🔴', cost:0,    levelReq:5  },
  { id:'neonCube',   name:'NEON CUBE',    color:['#ff00ff','#ff44ff','#cc00ff'], icon:'🟣', cost:0,    levelReq:10 },
  { id:'fire',       name:'FIRE CUBE PRO',color:['#ff5500','#ff2200','#ff9900'], icon:'🟥', cost:200,  levelReq:0  },
  { id:'ghost',      name:'GHOST CUBE',   color:['#ffffff','#aaaaff','#4444ff'], icon:'⬜', cost:300,  levelReq:0  },
  { id:'toxic',      name:'TOXIC CUBE',   color:['#39ff14','#00ff88','#aaff00'], icon:'🟩', cost:400,  levelReq:0  },
  { id:'solar',      name:'SOLAR CUBE',   color:['#ffe600','#ff8800','#ff0044'], icon:'🟨', cost:500,  levelReq:0  },
  { id:'void',       name:'VOID CUBE',    color:['#bf00ff','#6600ff','#ff00ff'], icon:'⬛', cost:800,  levelReq:0  },
  { id:'purpleGlow', name:'PURPLE GLOW',  color:['#cc44ff','#9900ff','#ff44ff'], icon:'🔮', cost:600,  levelReq:0  },
];
const SKIN_ICONS = {default:'🟦',greenCube:'🟩',fireCube:'🔴',neonCube:'🟣',fire:'🟥',ghost:'⬜',toxic:'🟩',solar:'🟨',void:'⬛',purpleGlow:'🔮'};
// Level reward skins — given free at specific levels
const LEVEL_REWARDS = [
  { level:3,  skin:'greenCube' },
  { level:5,  skin:'fireCube'  },
  { level:10, skin:'neonCube'  },
];
// [POWERUP] Added djump and ghost to shop items (magnet removed)
const SHOP_ITEMS = [
  { id:'shield',  icon:'🛡️', name:'SHIELD',    desc:'One hit protection',    price:50  },
  { id:'slow',    icon:'⏳', name:'SLOW-MO',   desc:'Halve game speed',      price:80  },
  { id:'x2',      icon:'✖️', name:'DOUBLE XP', desc:'2x score for 30s',     price:100 },
  { id:'djump',   icon:'🦅', name:'DBL JUMP',  desc:'Jump again mid-air!',   price:70  },
  { id:'ghost',   icon:'👻', name:'GHOST',     desc:'Phase through obstacle', price:120 },
];
const UPGRADE_ITEMS = [
  { id:'startSpeed', icon:'⚡', name:'SPEED START', desc:'Begin faster',         price:150, maxLevel:3 },
  { id:'extraLife',  icon:'❤️', name:'EXTRA LIFE',  desc:'One revival per game', price:300, maxLevel:1 },
  { id:'coinMagnet', icon:'💰', name:'COIN MAGNET', desc:'Passive coin pull',    price:200, maxLevel:2 },
];
const ACHIEVEMENTS = [
  { id:'first_game', icon:'🎮', name:'FIRST FLIGHT',    desc:'Play your first game',    target:1,   key:'gamesPlayed' },
  { id:'score_10',   icon:'⭐', name:'DOUBLE DIGITS',    desc:'Reach score 10',          target:10,  key:'bestScore'   },
  { id:'score_25',   icon:'🌟', name:'QUARTER CENTURY',  desc:'Reach score 25',          target:25,  key:'bestScore'   },
  { id:'score_50',   icon:'💫', name:'HALF CENTURY',     desc:'Reach score 50',          target:50,  key:'bestScore'   },
  { id:'score_100',  icon:'🏆', name:'CENTURION',        desc:'Reach score 100',         target:100, key:'bestScore'   },
  { id:'coins_500',  icon:'🪙', name:'COIN HOARDER',     desc:'Collect 500 total coins', target:500, key:'coins'       },
  { id:'games_10',   icon:'🔥', name:'DEDICATED',        desc:'Play 10 games',           target:10,  key:'gamesPlayed' },
  { id:'games_50',   icon:'💎', name:'VETERAN',          desc:'Play 50 games',           target:50,  key:'gamesPlayed' },
  { id:'daily_3',    icon:'📅', name:'STREAK MASTER',    desc:'3-day login streak',      target:3,   key:'dailyStreak' },
];
const DAILY_REWARDS = [50,75,100,150,200,250,500];

// ── STATE ─────────────────────────────────────────────
let state = 'idle';
let score, frameCount, gameSpeed, lastDiffTime;
let player, obstacles, particles, floatingCoins;
let streak, streakTimer;
let activePowerups = {};
let shieldActive = false;
let sessionCoins = 0, hasRevive = false;
let bgStars = [], bgNebulas = [];
let W, H;
let lastTime = 0, rafId = null;

// [POWERUP] Double jump state
let djumpAvailable = false; // can use a mid-air jump
let djumpUsed = false;      // used this jump sequence

// Particle pool for performance
const ParticlePool = (() => {
  const pool = [];
  return {
    get() { return pool.pop() || {}; },
    release(p) { if (pool.length < 300) pool.push(p); },
  };
})();
const FPS = { frames:0, last:0, value:60 };

// ── CANVAS ────────────────────────────────────────────
const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d', { alpha:false });
const bgCanvas = document.getElementById('bgCanvas');
const bgCtx = bgCanvas.getContext('2d', { alpha:true });
let DPR = DeviceInfo.pixelRatio;
let resScale = (save.settings.resScale || 100) / 100;

function resize() {
  W = window.innerWidth; H = window.innerHeight;
  const scale = DPR * resScale;
  canvas.width = Math.round(W * scale); canvas.height = Math.round(H * scale);
  canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
  bgCanvas.width = Math.round(W * scale); bgCanvas.height = Math.round(H * scale);
  bgCanvas.style.width = W + 'px'; bgCanvas.style.height = H + 'px';
  ctx.setTransform(scale,0,0,scale,0,0);
  bgCtx.setTransform(scale,0,0,scale,0,0);
  if (state !== 'playing') drawBG();
}
resize();
window.addEventListener('resize', resize);

// ── AUDIO ─────────────────────────────────────────────
let audioCtx = null, musicInterval = null;
function ensureAudio() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
}
function playTone(freq, type, duration, gainVal, delay=0) {
  if (!save.settings.sfx) return;
  try {
    ensureAudio();
    const vol = save.settings.vol / 100;
    const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
    osc.connect(gain); gain.connect(audioCtx.destination);
    osc.type = type; osc.frequency.setValueAtTime(freq, audioCtx.currentTime + delay);
    gain.gain.setValueAtTime(gainVal * vol, audioCtx.currentTime + delay);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + delay + duration);
    osc.start(audioCtx.currentTime + delay); osc.stop(audioCtx.currentTime + delay + duration);
  } catch(e) {}
}
const sfxJump = () => { playTone(220,'square',.12,.18); playTone(330,'square',.08,.12,.06); };
// [NEW] different sound for double jump
const sfxDoubleJump = () => { playTone(440,'square',.12,.2); playTone(660,'sine',.1,.15,.08); playTone(880,'sine',.08,.1,.16); };
const sfxScore = () => { playTone(440,'sine',.1,.12); playTone(660,'sine',.1,.1,.1); };
const sfxCombo = () => { [523,659,784,1047].forEach((f,i)=>playTone(f,'sine',.12,.18,i*.06)); };
const sfxDie = () => { playTone(180,'sawtooth',.15,.3); playTone(100,'sawtooth',.4,.25,.12); playTone(60,'square',.5,.2,.3); };
const sfxCoin = () => { playTone(880,'sine',.08,.15); playTone(1100,'sine',.08,.1,.06); };
const sfxPowerup = () => { [440,550,660,880].forEach((f,i)=>playTone(f,'sine',.1,.2,i*.08)); };
// [NEW] ghost sound
const sfxGhost = () => { playTone(200,'sine',.3,.15); playTone(400,'sine',.2,.1,.1); };

function startMenuMusic() {
  if (!save.settings.music) return; stopMusic();
  try {
    ensureAudio();
    const vol = save.settings.vol / 100;
    const notes = [130,146,165,196,220,196,165,146];
    let ni = 0;
    musicInterval = setInterval(() => {
      if (!save.settings.music) { stopMusic(); return; }
      const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
      osc.connect(gain); gain.connect(audioCtx.destination);
      osc.type='triangle'; osc.frequency.setValueAtTime(notes[ni%notes.length],audioCtx.currentTime);
      gain.gain.setValueAtTime(.04*vol,audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001,audioCtx.currentTime+.45);
      osc.start(); osc.stop(audioCtx.currentTime+.5); ni++;
    }, 500);
  } catch(e) {}
}
function stopMusic() { if (musicInterval) { clearInterval(musicInterval); musicInterval = null; } }

// ── VIBRATION ─────────────────────────────────────────
// Mobile browsers require vibration to be triggered within a user gesture context.
// We use a dual approach:
//   1. Direct vibration when called from within a pointerdown handler (jump, button taps).
//   2. Queued vibration for game-loop events (collision, shield break, death) — fires on next user interaction.
let _pendingVibration = null;
let _lastGestureTime = 0;
const GESTURE_VIBRATION_WINDOW_MS = 600; // vibrate if gesture was recent enough

document.addEventListener('pointerdown', () => {
  _lastGestureTime = Date.now();
  if (_pendingVibration !== null) {
    _doVibrate(_pendingVibration);
    _pendingVibration = null;
  }
}, { passive: true, capture: true });

function _doVibrate(pattern) {
  if (!save.settings.vibration) return;
  if (!navigator.vibrate) return;
  try { navigator.vibrate(pattern); } catch(e) {}
}

function vibrate(pattern) {
  if (!save.settings.vibration) return;
  if (!navigator.vibrate) return;
  const now = Date.now();
  // If we are within a recent gesture window, fire immediately
  if (now - _lastGestureTime < GESTURE_VIBRATION_WINDOW_MS) {
    _doVibrate(pattern);
  } else {
    // Queue for next user gesture (game-loop events like death, shield break)
    _pendingVibration = pattern;
  }
}

// ── BG PARTICLES ──────────────────────────────────────
let bgParticles = [];
function initBGParticles() {
  bgParticles = [];
  const max = save.settings.perfMode ? 25 : Math.min(70, Math.floor(W * H / 8000));
  for (let i = 0; i < max; i++) bgParticles.push(mkBGP());
}
function mkBGP() {
  const hue = [185,320,260,60][Math.floor(Math.random()*4)];
  const RGB={185:'0,220,255',320:'255,80,200',260:'160,80,255',60:'220,200,0'};
  return { x:Math.random()*W, y:Math.random()*H, vx:(Math.random()-.5)*.3, vy:-(Math.random()*.5+.1), r:Math.random()*1.8+.5, a:Math.random(), rgb:RGB[hue]||'0,220,255', pulse:Math.random()*Math.PI*2 };
}
let bgT=0, bgRafId=null, bgLastTime=0;
function animateBGParticles(now) {
  bgRafId = requestAnimationFrame(animateBGParticles);
  const rawBgDelta = bgLastTime ? (now - bgLastTime) : 16.667;
  const dt = Math.min(rawBgDelta > 0 ? rawBgDelta : 16.667, 50) / 16.667;
  bgLastTime = now;
  bgT += .016*dt; bgCtx.clearRect(0,0,W,H);
  bgParticles.forEach(p => {
    p.x+=p.vx*dt; p.y+=p.vy*dt; p.pulse+=.02*dt;
    if (p.y<-10) p.y=H+10;
    if (p.x<-10) p.x=W+10; if (p.x>W+10) p.x=-10;
    const alpha = (Math.sin(p.pulse)*.3+.7)*p.a*.6;
    bgCtx.beginPath(); bgCtx.arc(p.x,p.y,p.r,0,Math.PI*2);
    bgCtx.fillStyle=`rgba(${p.rgb},${alpha})`; bgCtx.fill();
  });
}
initBGParticles(); animateBGParticles();

// ── GAME INIT ─────────────────────────────────────────
function initGame() {
  const dm = DIFF_MODS[save.settings.diff] || DIFF_MODS.normal;
  score=0; frameCount=0;
  // Apply startSpeed upgrade (each level adds 8% speed)
  const speedBonus = 1 + (save.upgrades.startSpeed || 0) * 0.08;
  gameSpeed = INITIAL_SPEED * dm.speed * speedBonus;
  lastDiffTime = performance.now();
  streak=0; streakTimer=null;
  activePowerups={}; sessionCoins=0;
  _lastHudScore=-1; _lastHudCoins=-1; // force HUD refresh
  shieldActive = false;
  deactivateShieldVisual();
  hasRevive = save.upgrades.extraLife > 0;
  // Apply queued powerups from pre-game selection
  if (save.queuedPowerups) {
    for (const id of Object.keys(save.queuedPowerups)) {
      if (save.queuedPowerups[id]) {
        const dur = 30000;
        if (id === 'shield') {
          shieldActive = true;
          activePowerups[id] = Infinity;
          activateShieldVisual();
        } else {
          activePowerups[id] = Date.now() + dur;
        }
        if (id==='djump') { djumpAvailable=true; djumpUsed=false; }
      }
    }
    save.queuedPowerups = {}; writeSave();
  }
  // [DJUMP] reset double jump state
  djumpAvailable = false; djumpUsed = false;
  coyoteFrames = 0; coyoteTime = 0;
  player = { x:W*.20, y:H/2, vy:0, w:PLAYER_SIZE, h:PLAYER_SIZE, rot:0, trail:[], dead:false, invincible:false, onGround:false };
  obstacles=[]; floatingCoins=[];
  for (const p of (particles||[])) ParticlePool.release(p);
  particles=[];
  generateBGStars(); updateHUD();
  document.getElementById('powerupBar').innerHTML='';
  // Apply slow from queue
  if (activePowerups.slow) {
    gameSpeed *= .5;
    document.getElementById('slowVignette').classList.add('active');
  }
  // [FX] reset overlays
  document.getElementById('slowVignette').classList.remove('active');
  document.getElementById('hitFlash').classList.remove('flash');
  document.getElementById('djumpIndicator').classList.remove('show');
}
function generateBGStars() {
  bgStars=[];
  const base = save.settings.perfMode ? 0.3 : 1;
  const n = Math.floor(W*H/4500*base);
  for (let i=0;i<n;i++) bgStars.push({x:Math.random()*W,y:Math.random()*H,r:Math.random()*1.5+.3,a:Math.random(),da:Math.random()*.008+.002});
  bgNebulas=[];
  for (let i=0;i<4;i++) bgNebulas.push({x:Math.random()*W,y:Math.random()*H*.7,rx:Math.random()*200+80,ry:Math.random()*100+40,hue:[185,320,260,30][i%4],a:.04+Math.random()*.06});
}

// ── LOADING ───────────────────────────────────────────
const LOAD_MSGS=['INITIALIZING SYSTEMS...','LOADING NEON GRID...','CALIBRATING PHYSICS...','SYNCING LEADERBOARDS...','CHARGING POWERUPS...','READY TO DASH!'];
function doLoad() {
  const bar=document.getElementById('loadBar'), txt=document.getElementById('loadText'); let step=0;
  const iv=setInterval(()=>{
    step++; bar.style.width=Math.min(step*17,100)+'%';
    txt.textContent=LOAD_MSGS[Math.min(step-1,LOAD_MSGS.length-1)];
    if (step*17>=100) {
      clearInterval(iv);
      setTimeout(()=>{
        showScreen('homeScreen'); updateHomeUI(); checkDailyReward();
        if (save.firstTime) { save.firstTime=false; writeSave(); setTimeout(showTutorial,600); }
        startMenuMusic();
        if (DeviceInfo.isLowEnd&&!save.settings.perfMode) { save.settings.perfMode=true; writeSave(); showToast('⚡ Performance Mode enabled for your device'); }
      },400);
    }
  },120);
}

// ── OBSTACLES ─────────────────────────────────────────
function spawnObstacle() {
  const dm = DIFF_MODS[save.settings.diff]||DIFF_MODS.normal;
  const gap = OBSTACLE_GAP*dm.gap;
  const minY=GROUND_H+60, maxY=H-GROUND_H-gap-60;
  const gapY=Math.random()*(maxY-minY)+minY;
  const moving = score > 20 && Math.random() < .20; // was score>10 && .28
  obstacles.push({x:W+OBSTACLE_W,gapY,gapH:gap,w:OBSTACLE_W,passed:false,moving,vy:moving?(Math.random()*2+1)*(Math.random()<.5?1:-1):0,hue:Math.random()<.5?185:320,hasCoin:true});
}
function spawnFloatingCoin(x,y) {
  // Spawn coin at player's current x so it's collectible
  const spawnX = player ? player.x + player.w / 2 : x;
  floatingCoins.push({x:spawnX, y, vy:-0.5, vx:0, life:1, r:8});
}
function updateObstacles(dt=1) {
  if (obstacles.length===0||obstacles[obstacles.length-1].x<W-getSpawnGap()) spawnObstacle();
  for (let i=obstacles.length-1;i>=0;i--) {
    const o=obstacles[i]; o.x-=gameSpeed*dt;
    if (o.moving) {
      o.gapY+=o.vy*dt;
      const min=GROUND_H+40,max=H-GROUND_H-o.gapH-40;
      if(o.gapY<min||o.gapY>max) o.vy*=-1;
    }
    if (!o.passed&&o.x+o.w<player.x) {
      o.passed=true; score++; updateHUD(); sfxScore();
      spawnScoreParticles(player.x,player.y); handleStreak();
      if (o.hasCoin) spawnFloatingCoin(o.x+o.w/2, o.gapY+o.gapH/2);
    }
    if (o.x+o.w<-20) obstacles.splice(i,1);
  }
}
function updateFloatingCoins(dt=1) {
  const magnetUpgrade = save.upgrades.coinMagnet > 0;
  const magnetRadius = magnetUpgrade ? 150 : 0;
  const magnetForce  = magnetUpgrade ? 0.6 : 0;
  for (let i=floatingCoins.length-1;i>=0;i--) {
    const c=floatingCoins[i];
    if (magnetRadius > 0) {
      const dx=player.x+player.w/2-c.x, dy=player.y+player.h/2-c.y;
      const d=Math.sqrt(dx*dx+dy*dy)||1;
      if (d < magnetRadius) { c.vx+=dx/d*magnetForce*dt; c.vy+=dy/d*magnetForce*dt; }
    }
    c.x+=c.vx*dt; c.y+=c.vy*dt; c.vy+=.05*dt; c.life-=.005*dt;
    const dx=c.x-player.x-player.w/2,dy=c.y-player.y-player.h/2;
    if (Math.sqrt(dx*dx+dy*dy)<player.w*1.8) { collectCoin(c); floatingCoins.splice(i,1); continue; }
    if (c.life<=0) floatingCoins.splice(i,1);
  }
}
function collectCoin(c) {
  const amt=activePowerups.x2&&activePowerups.x2>Date.now()?2:1;
  sessionCoins+=amt; save.coins+=amt; updateHUD(); sfxCoin(); spawnCoinParticles(c.x,c.y);
  vibrate(10);
  clearTimeout(collectCoin._t);
  collectCoin._t = setTimeout(writeSave, 1000);
}
function getSpawnGap() {
  // Starts wide, narrows slowly, but never below 280px (was 220)
  return Math.max(280, 500 - score * 4);
}

// ── PLAYER PHYSICS ────────────────────────────────────
// Coyote time: ms player can still jump after leaving ground edge
let coyoteFrames = 0;
const COYOTE_MAX = 6; // kept for reference
let coyoteTime = 0;       // ms remaining
const COYOTE_MS = 100;    // 100ms coyote window

function updatePlayer(dt=1) {
  const dtMs = dt * 16.667; // convert normalized dt back to ms for time-based checks
  player.vy += GRAVITY * dt;
  if (player.vy > 18) player.vy = 18;
  player.y += player.vy * dt;
  player.rot += (player.vy * 3 - player.rot) * .12 * dt;
  player.trail.push({x:player.x, y:player.y});
  if (player.trail.length > 14) player.trail.shift();

  const groundY = H - GROUND_H - player.h;
  player.onGround = false;

  if (player.y >= groundY) {
    player.y = groundY;
    player.vy = 0;
    player.onGround = true;
    coyoteTime = COYOTE_MS;
    coyoteFrames = COYOTE_MAX;
    if (!player.dead) {
      // Shield does NOT protect against hitting the ground — only obstacle hits
      triggerDeath();
    }
  } else if (coyoteTime > 0) {
    coyoteTime -= dtMs;
    coyoteFrames = coyoteTime > 0 ? 1 : 0;
    if (coyoteTime > 0) player.onGround = true;
  }

  if (player.y < 0) { player.y = 0; player.vy = Math.abs(player.vy) * .3; }
}

function jump() {
  if (state !== 'playing') return;
  const hasDJump = !!(activePowerups.djump && activePowerups.djump > Date.now());
  // Allow jump from ground OR while falling (not just going up) — much more forgiving
  const canJump = player.onGround || player.vy > 0;

  if (canJump) {
    // Normal jump
    player.vy = JUMP_FORCE;
    player.onGround = false;
    djumpAvailable = hasDJump;
    djumpUsed = false;
    sfxJump(); spawnJumpParticles();
    // Short vibration for jump — fired from within pointerdown gesture context
    _lastGestureTime = Date.now(); // ensure we're in gesture window
    vibrate(20);
    if (hasDJump && djumpAvailable) document.getElementById('djumpIndicator').classList.add('show');
  } else if (hasDJump && djumpAvailable && !djumpUsed) {
    // Double jump mid-air — consume the powerup entirely after use
    player.vy = DOUBLE_JUMP_FORCE;
    djumpUsed = true;
    djumpAvailable = false;
    delete activePowerups.djump;   // single-use: gone after the jump
    updatePowerupBar();
    sfxDoubleJump();
    spawnDoubleJumpParticles();
    vibrate([20,10,20]);
    document.getElementById('djumpIndicator').classList.remove('show');
  }
  // if neither — do nothing (no phantom nudge)
}

// ── COLLISION ─────────────────────────────────────────
function checkCollisions() {
  if (player.dead||player.invincible) return;
  const ghosted  = activePowerups.ghost&&activePowerups.ghost>Date.now();
  const px=player.x+6,py=player.y+6,pw=player.w-12,ph=player.h-12;

  // Ghost mode: completely skip obstacle collision — pass through everything
  if (ghosted) {
    if (player.y+player.h>=H-GROUND_H) triggerDeath();
    return;
  }

  for (const o of obstacles) {
    const hit=(rectsOverlap(px,py,pw,ph,o.x,0,o.w,o.gapY)||rectsOverlap(px,py,pw,ph,o.x,o.gapY+o.gapH,o.w,H-(o.gapY+o.gapH)));
    if (hit) {
      triggerHitFlash();
      if (shieldActive) {
        // Shield absorbs the hit — single use, destroyed immediately
        shieldActive = false;
        delete activePowerups.shield;
        updatePowerupBar();
        triggerShieldBreak();
        // Invincibility frames so physics doesn't re-trigger death
        // while player is still overlapping the obstacle geometry
        player.invincible = true;
        setTimeout(() => { if (player) player.invincible = false; }, 800);
        return; // player survives
      }
      // No shield — trigger death with strong vibration
      _pendingVibration = [50,30,50];
      triggerDeath();
      return;
    }
  }
}
function rectsOverlap(ax,ay,aw,ah,bx,by,bw,bh){return ax<bx+bw&&ax+aw>bx&&ay<by+bh&&ay+ah>by;}

// ── DEATH ─────────────────────────────────────────────
function triggerDeath() {
  if (player.dead) return;
  player.dead=true; state='dead';
  sfxDie(); triggerShake(); spawnDeathParticles();
  // Strong vibration on death — queued if not in gesture context
  vibrate([50,30,50]);
  // [FX] Big hit flash on death
  triggerHitFlash(true);
  if (score>save.bestScore) save.bestScore=score;
  save.gamesPlayed++; save.xp+=score*5+sessionCoins*2;
  checkLevelUp(); checkAchievements(); writeSave();
  setTimeout(showGameOver,950);
}

// [FX] Screen shake
function triggerShake() {
  document.body.classList.remove('shake');
  requestAnimationFrame(()=>{ document.body.classList.add('shake'); setTimeout(()=>document.body.classList.remove('shake'),420); });
}

// [FX] Hit flash overlay
function triggerHitFlash(big=false) {
  const el = document.getElementById('hitFlash');
  el.style.background = big ? 'rgba(255,45,120,.4)' : 'rgba(255,45,120,.18)';
  el.classList.add('flash');
  setTimeout(()=>{ el.classList.remove('flash'); el.style.background=''; },big?250:120);
}

// ── SHIELD SYSTEM (ONE-TIME PROTECTION) ──────────────
function activateShieldVisual() {
  document.getElementById('shieldAura').classList.add('active');
}
function deactivateShieldVisual() {
  document.getElementById('shieldAura').classList.remove('active');
}
function triggerShieldBreak() {
  deactivateShieldVisual();
  const el = document.getElementById('shieldBreakFlash');
  el.classList.remove('breaking');
  requestAnimationFrame(()=>{ el.classList.add('breaking'); });
  setTimeout(()=>el.classList.remove('breaking'), 600);
  // Spawn shield burst particles
  for (let i=0;i<28;i++) {
    const a=Math.random()*Math.PI*2, s=Math.random()*6+2;
    const p=ParticlePool.get();
    p.x=player.x+player.w/2; p.y=player.y+player.h/2;
    p.vx=Math.cos(a)*s; p.vy=Math.sin(a)*s;
    p.life=1; p.decay=0.03; p.r=Math.random()*7+3;
    p.color=Math.random()<.5?'#4af':'#adf';
    particles.push(p);
  }
  // Pattern vibration for shield break — queued if not in gesture context
  vibrate([30,20,30,20,80]);
  showToast('🛡️ SHIELD ABSORBED HIT!');
}
function checkLevelUp() {
  const xpForLevel=n=>100+n*80;
  while (save.xp>=xpForLevel(save.level)) {
    save.xp-=xpForLevel(save.level);
    save.level++;
    vibrate([100,50,100,50,200]);
    showToast('🎉 LEVEL UP!');
    checkLevelRewards(save.level);
  }
}

// ── LEVEL REWARD SYSTEM ───────────────────────────────
function checkLevelRewards(newLevel) {
  const reward = LEVEL_REWARDS.find(r => r.level === newLevel);
  if (!reward) return;
  // Check not already unlocked
  if (save.ownedSkins.includes(reward.skin)) return;
  // Unlock the skin
  save.ownedSkins.push(reward.skin);
  writeSave();
  // Show popup after short delay (let level-up toast clear)
  setTimeout(() => showLevelRewardPopup(reward.skin), 1200);
}

function showLevelRewardPopup(skinId) {
  const skin = SKINS.find(s => s.id === skinId);
  if (!skin) return;
  const popup = document.getElementById('levelRewardPopup');
  const preview = document.getElementById('rewardSkinPreview');
  const nameEl = document.getElementById('rewardSkinName');
  // Style preview with skin gradient
  preview.style.cssText = `background:linear-gradient(135deg,${skin.color[0]},${skin.color[2]});width:80px;height:80px;border-radius:18px;margin:0 auto 14px;display:flex;align-items:center;justify-content:center;font-size:2.5rem;box-shadow:0 0 30px ${skin.color[0]};animation:rewardSkinGlow 2s ease-in-out infinite;`;
  preview.textContent = skin.icon || '🟦';
  nameEl.textContent = skin.name;
  popup.classList.add('show');
  vibrate([50,30,50,30,100,50,200]);
}

document.getElementById('rewardClaimBtn').addEventListener('pointerdown', () => {
  // Equip the newly unlocked skin
  const nameEl = document.getElementById('rewardSkinName');
  const skin = SKINS.find(s => s.name === nameEl.textContent);
  if (skin) { save.activeSkin = skin.id; writeSave(); showToast(`🎨 ${skin.name} equipped!`); }
  document.getElementById('levelRewardPopup').classList.remove('show');
});
document.getElementById('rewardLaterBtn').addEventListener('pointerdown', () => {
  document.getElementById('levelRewardPopup').classList.remove('show');
});

// ── PARTICLES ─────────────────────────────────────────
function mkParticle(x,y,vx,vy,life,decay,r,color){const p=ParticlePool.get();p.x=x;p.y=y;p.vx=vx;p.vy=vy;p.life=life;p.decay=decay;p.r=r;p.color=color;return p;}
function spawnJumpParticles() {
  const n=save.settings.perfMode?4:8;
  for(let i=0;i<n;i++) particles.push(mkParticle(player.x+player.w/2,player.y+player.h,(Math.random()-.5)*3,Math.random()*2+1,1,.06,Math.random()*4+2,`hsl(185,100%,${50+Math.random()*30}%)`));
}
// [NEW] Double jump has cyan burst upward
function spawnDoubleJumpParticles() {
  const n=save.settings.perfMode?8:16;
  for(let i=0;i<n;i++) {
    const a=Math.random()*Math.PI-Math.PI; // upward arc
    particles.push(mkParticle(player.x+player.w/2,player.y+player.h/2,Math.cos(a)*(Math.random()*4+1),-Math.abs(Math.sin(a))*(Math.random()*4+2),1,.04,Math.random()*6+3,'#00f5ff'));
  }
  particles.push(mkParticle(player.x+player.w/2,player.y+player.h/2,0,-5,1,.03,12,'rgba(0,245,255,.3)'));
}
function spawnScoreParticles(x,y) {
  const n=save.settings.perfMode?5:10;
  for(let i=0;i<n;i++){const a=(Math.PI*2*i)/n;particles.push(mkParticle(x,y,Math.cos(a)*(Math.random()*3+1.5),Math.sin(a)*(Math.random()*3+1.5),1,.04,Math.random()*5+3,`hsl(${30+Math.random()*60},100%,65%)`));}
}
// [FX] Bigger death particle burst
function spawnDeathParticles() {
  const n=save.settings.perfMode?16:28;
  for(let i=0;i<n;i++){
    const a=Math.random()*Math.PI*2, s=Math.random()*9+2;
    particles.push(mkParticle(player.x+player.w/2,player.y+player.h/2,Math.cos(a)*s,Math.sin(a)*s,1,.018,Math.random()*10+3,`hsl(${Math.random()<.5?320:185},100%,65%)`));
  }
  // shockwave ring particle
  particles.push(mkParticle(player.x+player.w/2,player.y+player.h/2,0,0,.8,.025,40,'rgba(255,45,120,.3)'));
}
function spawnCoinParticles(x,y){for(let i=0;i<8;i++){const a=Math.random()*Math.PI*2;particles.push(mkParticle(x,y,Math.cos(a)*3,Math.sin(a)*3,1,.05,4,'#ffe600'));}}
function updateParticles(dt=1) {
  for(let i=particles.length-1;i>=0;i--){const p=particles[i];p.x+=p.vx*dt;p.y+=p.vy*dt;p.vy+=.08*dt;p.life-=p.decay*dt;if(p.life<=0){ParticlePool.release(p);particles.splice(i,1);}}
}

// ── POWERUPS ──────────────────────────────────────────
function activatePowerup(id) {
  if (!save.ownedPowerups[id]||save.ownedPowerups[id]<=0) {
    const t = window._t || LANG.en;
    showToast(`${t.outOf||'❌ Out of'} ${id.toUpperCase()}!`); return;
  }
  save.ownedPowerups[id]--;
  const dur=30000;
  if (id === 'shield') {
    shieldActive = true;
    activePowerups[id] = Infinity;
    activateShieldVisual();
  } else {
    activePowerups[id] = Date.now()+dur;
  }
  sfxPowerup(); updatePowerupBar(); setTimeout(writeSave, 0);
  const ICONS = {shield:'🛡️',slow:'⏳',x2:'✖️',djump:'🦅',ghost:'👻'};
  const icon = ICONS[id] || '⚡';
  showToast(`${icon} ${id.toUpperCase()} ${(window._t||LANG.en).activated||'ACTIVATED!'}`);
  if (id==='slow') {
    gameSpeed*=.5;
    document.getElementById('slowVignette').classList.add('active');
  }
  if (id==='ghost') { sfxGhost(); }
  if (id==='djump') { djumpAvailable=true; djumpUsed=false; }
  vibrate([50,30,50]);
}
function updatePowerups() {
  const now=Date.now(); let changed=false;
  for (const id of Object.keys(activePowerups)) {
    if (activePowerups[id]!==Infinity&&activePowerups[id]<now) {
      delete activePowerups[id]; changed=true;
      if (id==='slow') {
        gameSpeed=INITIAL_SPEED*(DIFF_MODS[save.settings.diff]||DIFF_MODS.normal).speed;
        document.getElementById('slowVignette').classList.remove('active');
      }
      if (id==='djump') { djumpAvailable=false; }
    }
  }
  // If shield powerup was manually removed (triggerShieldBreak), deactivate visual
  if (changed) updatePowerupBar();
}
let _lastPuBarKey = '';
function updatePowerupBar() {
  const now=Date.now();
  const key=Object.entries(activePowerups).map(([id,end])=>id+'='+(end===Infinity?'inf':Math.ceil((end-now)/1000))).join(',');
  if (key===_lastPuBarKey) return;
  _lastPuBarKey=key;
  const bar=document.getElementById('powerupBar'); bar.innerHTML='';
  const icons={shield:'🛡️',slow:'⏳',x2:'✖️',djump:'🦅',ghost:'👻'};
  for (const [id,end] of Object.entries(activePowerups)) {
    if (!end) continue;
    const d=document.createElement('div'); d.className=`pu-icon pu-${id}`; d.textContent=icons[id]||'⚡';
    if (end!==Infinity&&end>now) {
      const secsLeft=Math.ceil((end-now)/1000); d.title=`${id}: ${secsLeft}s`;
      const badge=document.createElement('span');
      badge.style.cssText='position:absolute;bottom:-2px;right:-2px;font-size:.5rem;font-family:var(--font-h);color:#fff;background:rgba(0,0,0,.7);border-radius:4px;padding:0 2px;pointer-events:none;';
      badge.textContent=secsLeft+'s'; d.style.position='relative'; d.appendChild(badge);
    }
    bar.appendChild(d);
  }
}

// ── STREAK ────────────────────────────────────────────
function handleStreak() {
  streak++; clearTimeout(streakTimer);
  if (streak>0&&streak%5===0) { sfxCombo(); showStreakBadge(`x${streak} COMBO! 🔥`); vibrate([30,20,30,20,80]); }
  streakTimer=setTimeout(()=>{streak=0;},3000);
}
function showStreakBadge(text) {
  const el=document.getElementById('streakBadge');
  el.querySelector('#streakText').textContent=text;
  el.classList.remove('hidden'); el.style.animation='none';
  requestAnimationFrame(()=>{el.style.animation='';});
  clearTimeout(el._t); el._t=setTimeout(()=>el.classList.add('hidden'),2000);
}

// ── DIFFICULTY ────────────────────────────────────────
function updateDifficulty(now) {
  if (now-lastDiffTime>DIFF_INTERVAL) {
    const dm=DIFF_MODS[save.settings.diff]||DIFF_MODS.normal;
    // Only increase if not in slow mode
    if (!(activePowerups.slow&&activePowerups.slow>Date.now())) gameSpeed+=SPEED_INC*dm.inc;
    lastDiffTime=now;
  }
}

// ── DRAWING ───────────────────────────────────────────
function drawBG() {
  const grad=ctx.createLinearGradient(0,0,0,H);
  grad.addColorStop(0,'#060818'); grad.addColorStop(.6,'#080c1a'); grad.addColorStop(1,'#0a0510');
  ctx.fillStyle=grad; ctx.fillRect(0,0,W,H);
  if (!save.settings.perfMode) {
    bgNebulas.forEach(n=>{
      const g=ctx.createRadialGradient(n.x,n.y,0,n.x,n.y,n.rx);
      g.addColorStop(0,`hsla(${n.hue},100%,50%,${n.a})`); g.addColorStop(1,'transparent');
      ctx.fillStyle=g; ctx.beginPath(); ctx.ellipse(n.x,n.y,n.rx,n.ry,0,0,Math.PI*2); ctx.fill();
    });
    bgStars.forEach(s=>{
      s.a+=s.da;
      if (s.a>1) s.da=-Math.abs(s.da);
      if (s.a<0) s.da=Math.abs(s.da);
      ctx.beginPath(); ctx.arc(s.x,s.y,s.r,0,Math.PI*2); ctx.fillStyle=`rgba(255,255,255,${s.a*.7})`; ctx.fill();
    });
  }
}
let _groundScroll = 0;
function drawGround() {
  ctx.save();
  const grad=ctx.createLinearGradient(0,H-GROUND_H,0,H);
  grad.addColorStop(0,'rgba(0,245,255,.2)'); grad.addColorStop(.3,'rgba(0,60,80,.5)'); grad.addColorStop(1,'#040608');
  ctx.fillStyle=grad; ctx.fillRect(0,H-GROUND_H,W,GROUND_H);
  if (!save.settings.perfMode) {
    ctx.strokeStyle='rgba(0,245,255,.12)'; ctx.lineWidth=1;
    const gW=60,off=_groundScroll%gW; ctx.beginPath();
    for(let gx=-gW+off;gx<W+gW;gx+=gW){ctx.moveTo(gx,H-GROUND_H);ctx.lineTo(gx-30,H);ctx.moveTo(gx,H-GROUND_H);ctx.lineTo(gx+30,H);}
    ctx.stroke();
  }
  ctx.strokeStyle='rgba(0,245,255,.55)'; ctx.lineWidth=1.5; ctx.beginPath(); ctx.moveTo(0,H-GROUND_H); ctx.lineTo(W,H-GROUND_H); ctx.stroke(); ctx.restore();
}
function drawObstacle(o) {
  const color1=`hsl(${o.hue},100%,55%)`,color2=`hsl(${o.hue},100%,75%)`;
  const drawPillar=(x,y,w,h)=>{
    const g=ctx.createLinearGradient(x,0,x+w,0);
    g.addColorStop(0,`hsla(${o.hue},100%,20%,.9)`); g.addColorStop(.35,color1); g.addColorStop(.65,color2); g.addColorStop(1,`hsla(${o.hue},100%,20%,.9)`);
    ctx.fillStyle=g; ctx.beginPath(); ctx.roundRect(x,y,w,h,[4]); ctx.fill();
    if(!save.settings.perfMode){ctx.strokeStyle=color1;ctx.lineWidth=1.5;ctx.shadowColor=color1;ctx.shadowBlur=12;ctx.stroke();ctx.shadowBlur=0;}
  };
  ctx.save(); drawPillar(o.x,0,o.w,o.gapY);
  const botY=o.gapY+o.gapH; drawPillar(o.x,botY,o.w,H-botY);
  ctx.fillStyle=`hsla(${o.hue},100%,75%,.7)`; ctx.fillRect(o.x,o.gapY-8,o.w,8); ctx.fillRect(o.x,botY,o.w,8);
  if(o.hasCoin&&!o.passed){ctx.save();if(!save.settings.perfMode){ctx.shadowColor='#ffe600';ctx.shadowBlur=10;}ctx.fillStyle='rgba(255,230,0,.6)';ctx.beginPath();ctx.arc(o.x+o.w/2,o.gapY+o.gapH/2,6,0,Math.PI*2);ctx.fill();ctx.restore();}
  ctx.restore();
}
function getActiveSkinColors(){
  const skin = SKINS.find(s=>s.id===save.activeSkin) || SKINS[0];
  return skin.color;
}
function drawPlayer() {
  if (player.dead) return;
  ctx.save();
  const [c1,c2,c3]=getActiveSkinColors();
  const ghosted=activePowerups.ghost&&activePowerups.ghost>Date.now();

  // ── GHOST MODE: translucent flicker + purple ghost trail ──
  if (ghosted) {
    const t = Date.now();
    const flicker = 0.18 + Math.abs(Math.sin(t * 0.008)) * 0.22; // 0.18–0.40 opacity

    // Ghost trail — wispy purple afterimages
    const trailLen = save.settings.perfMode ? 6 : 14;
    for (let i = 0; i < Math.min(player.trail.length, trailLen); i++) {
      const tr = player.trail[i];
      const a = (i / trailLen) * 0.45;
      const sz = player.w * (i / trailLen) * 0.85;
      ctx.globalAlpha = a;
      ctx.fillStyle = `rgba(180,80,255,0.6)`;
      ctx.beginPath();
      ctx.roundRect(tr.x + (player.w - sz) / 2, tr.y + (player.h - sz) / 2, sz, sz, [4]);
      ctx.fill();
    }

    // Ghost glow ring behind player
    ctx.globalAlpha = flicker * 0.6;
    ctx.beginPath();
    ctx.arc(player.x + player.w / 2, player.y + player.h / 2, player.w * 0.85, 0, Math.PI * 2);
    ctx.strokeStyle = '#bf00ff';
    ctx.lineWidth = 3;
    if (!save.settings.perfMode) { ctx.shadowColor = '#bf00ff'; ctx.shadowBlur = 20; }
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Player cube — very transparent, ghostly white-purple tint
    ctx.globalAlpha = flicker;
    const cx = player.x + player.w / 2, cy = player.y + player.h / 2;
    ctx.translate(cx, cy); ctx.rotate(player.rot * Math.PI / 180); ctx.translate(-player.w / 2, -player.h / 2);
    const g = ctx.createLinearGradient(0, 0, player.w, player.h);
    g.addColorStop(0, 'rgba(220,160,255,0.9)');
    g.addColorStop(0.5, 'rgba(255,255,255,0.95)');
    g.addColorStop(1, 'rgba(180,80,255,0.9)');
    ctx.fillStyle = g;
    if (!save.settings.perfMode) { ctx.shadowColor = '#bf00ff'; ctx.shadowBlur = 24; }
    ctx.beginPath(); ctx.roundRect(0, 0, player.w, player.h, [6]); ctx.fill();
    ctx.shadowBlur = 0;

    // Shimmer highlight
    ctx.globalAlpha = flicker * 0.5;
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.beginPath(); ctx.roundRect(4, 4, player.w - 8, 6, [3]); ctx.fill();

    ctx.restore();
    return;
  }

  // ── SHIELD visual ──
  if (shieldActive) {
    ctx.globalAlpha=.3+Math.sin(Date.now()*.005)*.2; ctx.beginPath();
    ctx.arc(player.x+player.w/2,player.y+player.h/2,player.w*.9,0,Math.PI*2);
    ctx.strokeStyle='#4af'; ctx.lineWidth=3; if(!save.settings.perfMode){ctx.shadowColor='#4af';ctx.shadowBlur=15;} ctx.stroke(); ctx.globalAlpha=1; ctx.shadowBlur=0;
  }

  // ── Normal trail ──
  const trailLen=save.settings.perfMode?6:14;
  for(let i=0;i<Math.min(player.trail.length,trailLen);i++){const tr=player.trail[i];ctx.globalAlpha=(i/trailLen)*.35;const sz=player.w*(i/trailLen)*.7;ctx.fillStyle=c1+'cc';ctx.fillRect(tr.x+(player.w-sz)/2,tr.y+(player.h-sz)/2,sz,sz);}
  ctx.globalAlpha=1;

  // ── Normal player cube ──
  const cx=player.x+player.w/2,cy=player.y+player.h/2;
  ctx.translate(cx,cy); ctx.rotate(player.rot*Math.PI/180); ctx.translate(-player.w/2,-player.h/2);
  if(!save.settings.perfMode){ctx.shadowColor=c1;ctx.shadowBlur=18;}
  const g=ctx.createLinearGradient(0,0,player.w,player.h); g.addColorStop(0,c1); g.addColorStop(.5,c2); g.addColorStop(1,c3);
  ctx.fillStyle=g; ctx.beginPath(); ctx.roundRect(0,0,player.w,player.h,[6]); ctx.fill(); ctx.shadowBlur=0;
  ctx.fillStyle='rgba(255,255,255,.25)'; ctx.beginPath(); ctx.roundRect(4,4,player.w-8,7,[3]); ctx.fill();
  ctx.fillStyle='rgba(255,255,255,.9)'; ctx.beginPath(); ctx.arc(player.w-9,10,4,0,Math.PI*2); ctx.fill();
  ctx.fillStyle='#0a0a1a'; ctx.beginPath(); ctx.arc(player.w-8,10,2,0,Math.PI*2); ctx.fill();
  ctx.restore();
}
function drawFloatingCoins() {
  floatingCoins.forEach(c=>{
    ctx.save(); ctx.globalAlpha=c.life; if(!save.settings.perfMode){ctx.shadowColor='#ffe600';ctx.shadowBlur=12;}
    ctx.fillStyle='#ffe600'; ctx.beginPath(); ctx.arc(c.x,c.y,c.r,0,Math.PI*2); ctx.fill();
    ctx.fillStyle='rgba(255,255,255,.5)'; ctx.beginPath(); ctx.arc(c.x-2,c.y-2,c.r*.4,0,Math.PI*2); ctx.fill(); ctx.restore();
  });
}
function drawParticles() {
  if (!particles.length) return;
  ctx.save();
  particles.forEach(p=>{
    ctx.globalAlpha=p.life;
    ctx.fillStyle=p.color;
    ctx.beginPath(); ctx.arc(p.x,p.y,p.r*p.life,0,Math.PI*2); ctx.fill();
  });
  ctx.globalAlpha=1;
  ctx.restore();
}
function drawSpeedBar() {
  const frac=Math.min((gameSpeed-INITIAL_SPEED)/(INITIAL_SPEED*2),1); if(frac<=0)return;
  ctx.save(); ctx.fillStyle=`rgba(255,230,0,${.5+frac*.4})`; ctx.fillRect(W/2-W*.2,4,frac*(W*.4),3); ctx.restore();
}

const _hudScore=document.getElementById('hudScore'),_hudBest=document.getElementById('hudBest'),_hudCoins=document.getElementById('hudCoins');
let _lastHudScore=-1, _lastHudCoins=-1;
function updateHUD() {
  if (score!==_lastHudScore) {
    _lastHudScore=score; _hudScore.textContent=score;
    _hudScore.classList.remove('pop'); requestAnimationFrame(()=>_hudScore.classList.add('pop'));
  }
  if (save.coins!==_lastHudCoins) {
    _lastHudCoins=save.coins;
    _hudBest.textContent=save.bestScore; _hudCoins.textContent=save.coins;
  }
}

// ── FPS ───────────────────────────────────────────────
function updateFPS(now) {
  FPS.frames++;
  if (now-FPS.last>=1000) {
    FPS.value=FPS.frames; FPS.frames=0; FPS.last=now;
    if (save.settings.showFPS) { const el=document.getElementById('perfIndicator'); el.style.display='block'; el.textContent=FPS.value+' FPS'; el.style.color=FPS.value>=50?'rgba(57,255,20,.6)':FPS.value>=30?'rgba(255,230,0,.6)':'rgba(255,45,120,.8)'; }
    if (FPS.value<30&&!save.settings.perfMode&&state==='playing') { save.settings.perfMode=true; writeSave(); showToast('⚡ Performance Mode auto-enabled'); }
  }
}

// ── GAME LOOP ─────────────────────────────────────────
function spawnGhostParticles() {
  if (save.settings.perfMode && Math.random() > 0.4) return;
  const n = save.settings.perfMode ? 1 : 2;
  for (let i = 0; i < n; i++) {
    const p = ParticlePool.get();
    p.x = player.x + Math.random() * player.w;
    p.y = player.y + Math.random() * player.h;
    p.vx = (Math.random() - 0.5) * 1.5;
    p.vy = -(Math.random() * 1.5 + 0.5);
    p.life = 0.8 + Math.random() * 0.4;
    p.decay = 0.025;
    p.r = Math.random() * 5 + 2;
    const hue = 270 + Math.random() * 40; // purple range
    p.color = `hsla(${hue},100%,75%,0.8)`;
    particles.push(p);
  }
}

function drawGhostTimer() {
  const ghostEnd = activePowerups.ghost;
  if (!ghostEnd || ghostEnd <= Date.now()) return;
  const remaining = Math.max(0, ghostEnd - Date.now()) / 30000;
  const barW = Math.min(W * 0.5, 200);
  const barX = W / 2 - barW / 2;
  const barY = H - GROUND_H - 18;
  ctx.save();
  ctx.globalAlpha = 0.7;
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.beginPath(); ctx.roundRect(barX, barY, barW, 6, [3]); ctx.fill();
  ctx.fillStyle = '#bf00ff';
  if (!save.settings.perfMode) { ctx.shadowColor = '#bf00ff'; ctx.shadowBlur = 10; }
  ctx.beginPath(); ctx.roundRect(barX, barY, barW * remaining, 6, [3]); ctx.fill();
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 0.6;
  ctx.fillStyle = '#fff';
  ctx.font = `bold 9px 'Orbitron', sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('👻 GHOST', W / 2, barY - 4);
  ctx.restore();
}

function loop(now) {
  if (state!=='playing') return;
  rafId=requestAnimationFrame(loop);
  // Delta time normalized to 60fps. Max clamp 50ms prevents tab-resume spike.
  const rawDelta = now - lastTime;
  const dt = Math.min(rawDelta > 0 ? rawDelta : 16.667, 50) / 16.667;
  lastTime=now; frameCount++;
  updateFPS(now); updateDifficulty(now); updatePowerups();
  _groundScroll += gameSpeed * dt * 0.5;
  updatePlayer(dt); updateObstacles(dt); updateFloatingCoins(dt); updateParticles(dt);
  // Ghost: emit purple particles every frame
  if (activePowerups.ghost && activePowerups.ghost > Date.now()) spawnGhostParticles();
  if (!player.dead) checkCollisions();
  drawBG(); obstacles.forEach(drawObstacle); drawGround(); drawFloatingCoins(); drawParticles(); drawPlayer(); drawSpeedBar(); drawGhostTimer();
}
function startLoop() { lastTime=performance.now(); rafId=requestAnimationFrame(t=>{ lastTime=t; rafId=requestAnimationFrame(loop); }); }
function stopLoop() { if(rafId){cancelAnimationFrame(rafId);rafId=null;} }

// ── SCREEN MANAGEMENT ─────────────────────────────────
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s=>s.classList.remove('active'));
  const el=document.getElementById(id); if(el) el.classList.add('active');
  // sync mobile controls
}
function startGame() {
  stopMusic();
  initGame();
  showScreen('gameScreen');
  document.getElementById('tutorialOverlay').classList.add('hidden');
  document.getElementById('perfIndicator').style.display=save.settings.showFPS?'block':'none';
  closePuDrawer();
  refreshPuDrawer();
  // 3-2-1 countdown before game starts
  state = 'countdown';
  const overlay = document.getElementById('countdownOverlay');
  const numEl = document.getElementById('countdownNum');
  overlay.classList.remove('hidden');
  let count = 3;
  numEl.textContent = count;
  numEl.style.animation = 'none';
  requestAnimationFrame(() => { numEl.style.animation = ''; });
  // Draw idle BG during countdown
  drawBG(); drawGround();
  const tick = setInterval(() => {
    count--;
    if (count <= 0) {
      clearInterval(tick);
      overlay.classList.add('hidden');
      state = 'playing';
      startLoop();
    } else {
      numEl.textContent = count;
      numEl.style.animation = 'none';
      requestAnimationFrame(() => { numEl.style.animation = ''; });
      // Play tick sound
      playTone(660, 'sine', .12, .25);
    }
  }, 900);
  playTone(440, 'sine', .12, .25);
}
function pauseGame() { if(state!=='playing')return; state='paused'; stopLoop(); document.getElementById('pauseOverlay').classList.remove('hidden');  }
function resumeGame() { if(state!=='paused')return; document.getElementById('pauseOverlay').classList.add('hidden'); state='playing'; lastTime=performance.now(); startLoop();  }
function showGameOver() {
  stopLoop();
  document.getElementById('overScore').textContent=score;
  document.getElementById('overBest').textContent=save.bestScore;
  document.getElementById('coinsEarned').textContent=`🪙 +${sessionCoins} COINS EARNED`;
  const nb=document.getElementById('newBestBadge'); nb.textContent='🏆 NEW RECORD!';
  nb.classList.toggle('hidden',score!==save.bestScore||score===0);
  showScreen('gameOverScreen');
  // Hide quick restart — game over card has Play Again button
  
  closePuDrawer(); refreshPuDrawer();
}
function showMenu() {
  stopLoop(); state='idle'; showScreen('homeScreen'); updateHomeUI(); startMenuMusic();
  document.getElementById('perfIndicator').style.display='none';
  closePuDrawer(); refreshPuDrawer();
  document.getElementById('slowVignette').classList.remove('active');
  deactivateShieldVisual();
}

// ── UI UPDATES ────────────────────────────────────────
function updateHomeUI() {
  document.getElementById('homeBest').textContent=save.bestScore;
  document.getElementById('homeLevel').textContent=save.level;
  document.getElementById('homeGames').textContent=save.gamesPlayed;
  document.getElementById('homeCoin').textContent=save.coins;
  const xpNeeded=100+save.level*80, pct=Math.min(save.xp/xpNeeded*100,100);
  document.getElementById('xpBarFill').style.width=pct+'%';
  document.getElementById('xpLevelLabel').textContent=`LEVEL ${save.level}`;
  document.getElementById('xpAmountLabel').textContent=`${save.xp} / ${xpNeeded} XP`;
}

// ── MODALS ────────────────────────────────────────────
function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

// ── SHOP ──────────────────────────────────────────────
function openShop() {
  const t = window._t || LANG.en;
  document.getElementById('shopCoin').textContent = save.coins;

  // ── POWERUPS GRID ──
  const grid = document.getElementById('shopGrid');
  grid.innerHTML = '';
  SHOP_ITEMS.forEach(item => {
    const owned = save.ownedPowerups[item.id] || 0;
    const canAfford = save.coins >= item.price;
    const isActive = !!(activePowerups[item.id] && (activePowerups[item.id] === Infinity || activePowerups[item.id] > Date.now()));

    const div = document.createElement('div');
    div.className = 'shop-item' + (canAfford ? ' affordable' : '') + (owned > 0 ? ' owned' : '');
    div.style.cssText = 'position:relative;overflow:hidden;';

    // Active glow ring
    const activeGlow = isActive ? 'box-shadow:0 0 18px rgba(0,245,255,.6),inset 0 0 12px rgba(0,245,255,.15);border-color:var(--c);' : '';
    if (activeGlow) div.style.cssText += activeGlow;

    // Stock badge
    const stockColor = owned > 0 ? 'rgba(57,255,20,.8)' : 'rgba(255,255,255,.25)';
    const stockText = owned > 0 ? `${t.stock || 'STOCK'}: ${owned}` : `${t.stock || 'STOCK'}: 0`;

    div.innerHTML = `
      <span class="shop-icon">${item.icon}</span>
      <div class="shop-name">${item.name}</div>
      <div style="font-size:.7rem;color:rgba(255,255,255,.35);margin-bottom:6px;">${item.desc}</div>
      <div class="shop-price" style="color:${canAfford?'var(--y)':'rgba(255,255,255,.3)'}">🪙 ${item.price}</div>
      <div style="font-size:.6rem;color:${stockColor};margin-top:4px;font-family:var(--font-h);letter-spacing:.1em;">${stockText}</div>
      ${isActive ? '<div style="position:absolute;top:6px;right:6px;font-size:.5rem;font-family:var(--font-h);color:var(--c);letter-spacing:.08em;background:rgba(0,245,255,.15);border-radius:6px;padding:2px 6px;">ACTIVE</div>' : ''}
      ${!canAfford ? '<div style="position:absolute;inset:0;background:rgba(0,0,0,.35);border-radius:inherit;pointer-events:none;"></div>' : ''}
    `;
    div.addEventListener('pointerdown', () => { buyItem(item); vibrate(30); });
    grid.appendChild(div);
  });

  // ── UPGRADES GRID ──
  const ugrid = document.getElementById('upgradeGrid');
  ugrid.innerHTML = '';
  UPGRADE_ITEMS.forEach(item => {
    const lvl = save.upgrades[item.id] || 0;
    const maxed = lvl >= item.maxLevel;
    const cost = item.price * (lvl + 1);
    const canAfford = !maxed && save.coins >= cost;

    const div = document.createElement('div');
    div.className = 'shop-item' + (maxed ? ' owned' : '') + (canAfford && !maxed ? ' affordable' : '');

    // Level stars visual
    let starsHtml = '';
    for (let i = 0; i < item.maxLevel; i++) {
      starsHtml += `<span style="color:${i<lvl?'var(--y)':'rgba(255,255,255,.18)'};font-size:.9rem;">★</span>`;
    }

    div.innerHTML = `
      <span class="shop-icon">${item.icon}</span>
      <div class="shop-name">${item.name}</div>
      <div style="font-size:.7rem;color:rgba(255,255,255,.35);margin-bottom:4px;">${item.desc}</div>
      <div style="margin-bottom:6px;">${starsHtml}</div>
      ${maxed
        ? `<div class="shop-owned-badge">${t.maxed || '✓ MAXED'}</div>`
        : `<div class="shop-price" style="color:${canAfford?'var(--y)':'rgba(255,255,255,.3)'}">🪙 ${cost}</div>
           <div style="font-size:.6rem;color:rgba(255,255,255,.3);margin-top:2px;">${t.lv||'LV'} ${lvl}/${item.maxLevel}</div>`
      }
    `;
    if (!maxed) div.addEventListener('pointerdown', () => { buyUpgrade(item); vibrate(30); });
    ugrid.appendChild(div);
  });

  openModal('shopModal');
  renderShopSkins();
}

// ── SHOP SKINS SECTION ────────────────────────────────
function renderShopSkins() {
  const container = document.getElementById('shopSkinsList');
  if (!container) return;
  container.innerHTML = '';
  SKINS.forEach(sk => {
    const owned = save.ownedSkins.includes(sk.id);
    const isActive = save.activeSkin === sk.id;
    const isLevelReward = sk.levelReq > 0 && sk.cost === 0;
    const levelUnlocked = save.level >= sk.levelReq;
    const canBuy = !owned && sk.cost > 0 && save.coins >= sk.cost;

    const div = document.createElement('div');
    div.className = 'shop-skin-item' + (isActive ? ' active-skin' : '') + (owned ? ' owned-skin' : '');

    // Preview
    const previewBg = owned
      ? `background:linear-gradient(135deg,${sk.color[0]},${sk.color[2]});box-shadow:0 0 12px ${sk.color[0]}55;`
      : 'background:rgba(255,255,255,.07);';

    // Tag
    let tag = '';
    if (isActive) tag = '<span class="shop-skin-tag tag-active">✓ EQUIPPED</span>';
    else if (isLevelReward && owned) tag = '<span class="shop-skin-tag tag-owned">FREE · OWNED</span>';
    else if (owned) tag = '<span class="shop-skin-tag tag-owned">OWNED</span>';
    else if (isLevelReward) tag = `<span class="shop-skin-tag tag-level">🔒 LV ${sk.levelReq}</span>`;
    else if (canBuy) tag = `<span class="shop-skin-tag tag-buy">🪙 ${sk.cost}</span>`;
    else if (sk.cost > 0) tag = `<span class="shop-skin-tag tag-buy" style="opacity:.5">🪙 ${sk.cost}</span>`;

    div.innerHTML = `
      <div class="shop-skin-preview-sm" style="${previewBg}">${owned ? (sk.icon||'🟦') : (isLevelReward ? '🔒' : '🔒')}</div>
      <div class="shop-skin-info">
        <div class="shop-skin-name-lbl">${sk.name}</div>
        <div>${tag}</div>
      </div>
      ${isActive ? '<span style="font-size:1.2rem;">✅</span>' : ''}
    `;

    div.addEventListener('pointerdown', () => {
      if (isActive) return;
      if (!owned) {
        if (isLevelReward) { showToast(`🔒 Reach Level ${sk.levelReq} to unlock!`); return; }
        if (save.coins < sk.cost) { showToast('❌ Not enough coins!'); return; }
        save.coins -= sk.cost;
        save.ownedSkins.push(sk.id);
        writeSave();
        showToast(`✅ ${sk.name} unlocked!`);
        vibrate([50,30,100]);
      }
      save.activeSkin = sk.id;
      writeSave();
      showToast(`🎨 ${sk.name} equipped!`);
      vibrate(30);
      openShop(); // re-render
    });
    container.appendChild(div);
  });
}

function buyItem(item) {
  const t = window._t || LANG.en;
  if (save.coins < item.price) { showToast(t.notEnoughCoins || '❌ Not enough coins!'); return; }
  save.coins -= item.price;
  vibrate(50);
  if (state === 'playing') {
    activatePowerup_direct(item.id);
    writeSave();
    showToast(`${item.icon} ${item.name} ${t.activated || 'activated!'}`);
    closeModal('shopModal');
    updateHomeUI();
  } else {
    save.ownedPowerups[item.id] = (save.ownedPowerups[item.id] || 0) + 1;
    writeSave();
    showToast(`${item.icon} ${item.name} ${t.purchased || 'purchased!'}`);
    refreshPuDrawer();
    openShop(); // re-render with updated state
  }
}

// Activate powerup directly (no stock deduction — already paid via coins)
function activatePowerup_direct(id) {
  const dur = 30000;
  if (id === 'shield') {
    shieldActive = true;
    activePowerups[id] = Infinity;
    activateShieldVisual();
  } else {
    activePowerups[id] = Date.now() + dur;
  }
  sfxPowerup(); updatePowerupBar();
  if (id === 'slow') {
    gameSpeed *= .5;
    document.getElementById('slowVignette').classList.add('active');
  }
  if (id === 'ghost') { sfxGhost(); }
  if (id === 'djump') { djumpAvailable = true; djumpUsed = false; }
  vibrate([50, 30, 50]);
}

function buyUpgrade(item) {
  const t = window._t || LANG.en;
  const lvl = save.upgrades[item.id] || 0, cost = item.price * (lvl + 1);
  if (save.coins < cost) { showToast(t.notEnoughCoins || '❌ Not enough coins!'); return; }
  save.coins -= cost; save.upgrades[item.id] = lvl + 1;
  writeSave();
  showToast(`${item.icon} ${item.name} ${t.upgraded || 'upgraded!'}`);
  vibrate([50, 30, 100]);
  openShop();
}


// ── ACHIEVEMENTS ──────────────────────────────────────
function openAchievements() {
  const list=document.getElementById('achList'); list.innerHTML='';
  ACHIEVEMENTS.forEach(a=>{
    const unlocked=!!save.achievements[a.id],cur=Math.min(save[a.key]||0,a.target),pct=cur/a.target*100;
    const div=document.createElement('div'); div.className='ach-item'+(unlocked?' unlocked':'');
    div.innerHTML=`<div class="ach-icon">${a.icon}</div><div class="ach-info"><div class="ach-name">${a.name}</div><div class="ach-desc">${a.desc}</div><div class="ach-prog"><div class="ach-prog-fill" style="width:${pct}%"></div></div></div><div style="font-family:var(--font-h);font-size:.6rem;color:${unlocked?'var(--y)':'rgba(255,255,255,.3)'};">${unlocked?'✓':cur+'/'+a.target}</div>`;
    list.appendChild(div);
  }); openModal('achModal');
}
function checkAchievements() {
  ACHIEVEMENTS.forEach(a=>{
    if(!save.achievements[a.id]&&(save[a.key]||0)>=a.target){save.achievements[a.id]=true;showToast(`🏆 Achievement: ${a.name}!`);vibrate([80,40,80,40,200]);}
  });
}

// ── LEADERBOARD ───────────────────────────────────────
function openLeaderboard() {
  const fakeNames=['NeonRacer','CyberPilot','GlitchKing','PixelDasher','NightRider','LaserBolt','GridRunner'];
  const fakeScores=[142,118,97,85,72,61,45];
  let entries=[...fakeScores.map((s,i)=>({name:fakeNames[i],score:s,me:false}))];
  entries.push({name:'YOU',score:save.bestScore,me:true});
  entries.sort((a,b)=>b.score-a.score);
  const list=document.getElementById('lbList'); list.innerHTML='';
  entries.slice(0,8).forEach((e,i)=>{
    const rankClass=i===0?'gold':i===1?'silver':i===2?'bronze':'';
    const div=document.createElement('div'); div.className='lb-item'+(e.me?' me':'');
    div.innerHTML=`<div class="lb-rank ${rankClass}">#${i+1}</div><div class="lb-avatar">${e.me?'⭐':'👤'}</div><div class="lb-name">${e.name}${e.me?' (You)':''}</div><div class="lb-score">${e.score}</div>`;
    list.appendChild(div);
  }); openModal('lbModal');
}

// ── SKIN SELECTOR ──────────────────────────────────────
function openSkinSelector() {
  const grid=document.getElementById('skinGrid'); grid.innerHTML='';
  SKINS.forEach(sk=>{
    const owned=save.ownedSkins.includes(sk.id),active=save.activeSkin===sk.id;
    const isLevelReward = sk.levelReq > 0 && sk.cost === 0;
    const div=document.createElement('div'); div.className='skin-card'+(active?' active':'')+(!owned?' locked':'');
    const previewBg=owned?`background:linear-gradient(135deg,${sk.color[0]},${sk.color[2]})`:'background:rgba(255,255,255,.05)';
    let costLabel = '';
    if (!owned) {
      if (isLevelReward) costLabel = `<div style="font-family:var(--font-h);font-size:.5rem;color:#bf7fff;margin-top:4px;">🔒 LV ${sk.levelReq}</div>`;
      else if (sk.cost > 0) costLabel = `<div style="font-family:var(--font-h);font-size:.5rem;color:var(--y);margin-top:4px;">🪙 ${sk.cost}</div>`;
    }
    div.innerHTML=`<div class="skin-preview" style="${previewBg}">${owned?(sk.icon||'🟦'):'🔒'}</div><div class="skin-name">${sk.name}</div>${costLabel}`;
    div.addEventListener('pointerdown',()=>{
      if(active)return;
      if(!owned){
        if(isLevelReward){showToast(`🔒 Reach Level ${sk.levelReq} to unlock!`);return;}
        if(save.coins<sk.cost){showToast('❌ Not enough coins!');return;}
        save.coins-=sk.cost; save.ownedSkins.push(sk.id); writeSave(); showToast(`✅ ${sk.name} unlocked!`); vibrate([50,30,100]);
      }
      save.activeSkin=sk.id; writeSave(); showToast(`🎨 ${sk.name} equipped!`); openSkinSelector();
    });
    grid.appendChild(div);
  }); openModal('skinModal');
}

// ── DAILY REWARD ──────────────────────────────────────
// [DAILY] Full daily reward with date-based checking (once per calendar day)
function getTodayStr() {
  const d=new Date(); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}
function checkDailyReward() {
  const today=getTodayStr();
  if (save.lastDailyDate===today) return; // already claimed today
  buildDailyUI(); openModal('dailyModal');
}
function buildDailyUI() {
  const today=save.dailyStreak%7, cont=document.getElementById('rewardDays');
  const icons=['🪙','💎','⭐','🏆','🔥','💫','👑']; cont.innerHTML='';
  for(let i=0;i<7;i++){
    const div=document.createElement('div'); div.className='reward-day'+(i===today?' today':i<today?' claimed':'');
    div.innerHTML=`<span class="day-num">${`DAY ${i+1}`}</span><span class="day-icon">${icons[i]}</span><span class="day-val">+${DAILY_REWARDS[i]}</span>`;
    cont.appendChild(div);
  }
}
document.getElementById('claimBtn').addEventListener('click',()=>{
  const today=getTodayStr();
  if (save.lastDailyDate===today) { closeModal('dailyModal'); showToast('Already claimed today!'); return; }
  const reward=DAILY_REWARDS[save.dailyStreak%7];
  save.coins+=reward; save.lastDailyDate=today; save.lastDaily=Date.now(); save.dailyStreak++;
  writeSave(); updateHomeUI(); closeModal('dailyModal');
  showToast(`🎁 Daily reward: +${reward} coins!`); vibrate([50,30,50,30,150]);
});
document.getElementById('openDailyBtn').addEventListener('click',()=>{ closeModal('settingsModal'); buildDailyUI(); openModal('dailyModal'); });

// ── TUTORIAL ─────────────────────────────────────────
function showTutorial() { document.getElementById('tutorialOverlay').classList.remove('hidden'); }
document.getElementById('tutorialOverlay').addEventListener('pointerdown',()=>{
  document.getElementById('tutorialOverlay').classList.add('hidden'); startGame();
});

// ── TOAST ─────────────────────────────────────────────
let toastTimer;
function showToast(msg) {
  const el=document.getElementById('toast'); el.textContent=msg; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>el.classList.remove('show'),2200);
}

// ── SETTINGS (TABBED) ─────────────────────────────────
// Tab switching
document.querySelectorAll('.tab-btn').forEach(btn=>{
  btn.addEventListener('pointerdown',()=>{
    document.querySelectorAll('.tab-btn').forEach(b=>b.classList.remove('active'));
    document.querySelectorAll('.settings-tab-content').forEach(c=>c.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('tab-'+btn.dataset.tab).classList.add('active');
  });
});

function applySettingsUI() {
  const s=save.settings;
  document.getElementById('setMusic').checked=s.music;
  document.getElementById('setSFX').checked=s.sfx;
  document.getElementById('setVol').value=s.vol;
  document.getElementById('setVolVal').textContent=s.vol;
  document.getElementById('setDiff').value=s.diff;
  document.getElementById('setVibration').checked=s.vibration;
  document.getElementById('setPerfMode').checked=s.perfMode;
  document.getElementById('setTheme').value=s.theme;
  document.getElementById('setTrack').value=s.track||'synth';
  document.getElementById('setShowFPS').checked=s.showFPS||false;
  const rs=document.getElementById('setResScale');
  if(rs){rs.value=s.resScale||100;document.getElementById('setResScaleVal').textContent=(s.resScale||100)+'%';}
  const langSel=document.getElementById('setLang'); if(langSel) langSel.value=s.lang||'en';
}
function bindSettings() {
  document.getElementById('setMusic').onchange=e=>{save.settings.music=e.target.checked;writeSave();if(!e.target.checked)stopMusic();else startMenuMusic();};
  document.getElementById('setSFX').onchange=e=>{save.settings.sfx=e.target.checked;writeSave();};
  document.getElementById('setVol').oninput=e=>{save.settings.vol=+e.target.value;document.getElementById('setVolVal').textContent=e.target.value;writeSave();};
  document.getElementById('setDiff').onchange=e=>{save.settings.diff=e.target.value;writeSave();};
  document.getElementById('setVibration').onchange=e=>{
    save.settings.vibration=e.target.checked;
    writeSave();
    // Test vibration immediately so user can feel if it works
    if (e.target.checked) {
      _lastGestureTime = Date.now();
      _doVibrate([50, 30, 50]);
    }
  };
  document.getElementById('setPerfMode').onchange=e=>{save.settings.perfMode=e.target.checked;writeSave();initBGParticles();};
  document.getElementById('setTheme').onchange=e=>{save.settings.theme=e.target.value;writeSave();};
  document.getElementById('setShowFPS').onchange=e=>{save.settings.showFPS=e.target.checked;writeSave();document.getElementById('perfIndicator').style.display=e.target.checked?'block':'none';};
  const rsSlider=document.getElementById('setResScale');
  if(rsSlider) rsSlider.oninput=e=>{save.settings.resScale=+e.target.value;document.getElementById('setResScaleVal').textContent=e.target.value+'%';writeSave();resScale=save.settings.resScale/100;resize();};
  // Language binding is handled in initLang/LANGUAGE SYSTEM section
  document.getElementById('resetBtn').addEventListener('pointerdown',()=>{
    if(confirm('Reset all progress? This cannot be undone.')){localStorage.removeItem(SAVE_KEY);location.reload();}
  });
}


// ── LANGUAGE SYSTEM ──────────────────────────────────
const LANG = {
  en: {
    play: 'PLAY',
    tapToPlay: 'TAP SCREEN TO PLAY',
    settings: 'SETTINGS',
    shop: 'SHOP',
    achievements: 'ACHIEVEMENTS',
    leaderboard: 'LEADERBOARD',
    gameOver: 'GAME OVER',
    score: 'SCORE',
    best: 'BEST',
    coins: 'COINS',
    level: 'LEVEL',
    games: 'GAMES',
    paused: 'PAUSED',
    resume: '▶ RESUME',
    mainMenu: '☰ MAIN MENU',
    playAgain: '↺ PLAY AGAIN',
    dailyReward: 'DAILY REWARD',
    skins: 'SKINS',
    language: 'Language',
    languageDesc: 'Interface language',
    close: 'CLOSE',
    done: 'DONE',
    powerups: 'POWERUPS',
    upgrades: 'UPGRADES',
    notEnoughCoins: '❌ Not enough coins!',
    purchased: '✅ purchased!',
    upgraded: '✅ upgraded!',
    activated: '⚡ activated!',
    outOf: '❌ Out of',
    stock: 'STOCK',
    maxed: '✓ MAXED',
    lv: 'LV',
    affordable: 'BUY',
    claimReward: "CLAIM TODAY'S REWARD",
    later: 'LATER',
    enjoyingGame: 'ENJOYING THE GAME?',
    howToPlay: 'HOW TO PLAY',
    tapToStart: 'TAP TO START →',
  },
  ru: {
    play: 'ИГРАТЬ',
    tapToPlay: 'НАЖМИТЕ ДЛЯ СТАРТА',
    settings: 'НАСТРОЙКИ',
    shop: 'МАГАЗИН',
    achievements: 'ДОСТИЖЕНИЯ',
    leaderboard: 'ТАБЛИЦА ЛИДЕРОВ',
    gameOver: 'ИГРА ОКОНЧЕНА',
    score: 'СЧЁТ',
    best: 'РЕКОРД',
    coins: 'МОНЕТЫ',
    level: 'УРОВЕНЬ',
    games: 'ИГР',
    paused: 'ПАУЗА',
    resume: '▶ ПРОДОЛЖИТЬ',
    mainMenu: '☰ ГЛАВНОЕ МЕНЮ',
    playAgain: '↺ ИГРАТЬ СНОВА',
    dailyReward: 'ЕЖЕДНЕВНАЯ НАГРАДА',
    skins: 'ОБЛИКИ',
    language: 'Язык',
    languageDesc: 'Язык интерфейса',
    close: 'ЗАКРЫТЬ',
    done: 'ГОТОВО',
    powerups: 'СПОСОБНОСТИ',
    upgrades: 'УЛУЧШЕНИЯ',
    notEnoughCoins: '❌ Недостаточно монет!',
    purchased: '✅ куплено!',
    upgraded: '✅ улучшено!',
    activated: '⚡ активировано!',
    outOf: '❌ Нет',
    stock: 'ЗАПАС',
    maxed: '✓ МАКС',
    lv: 'УР',
    affordable: 'КУПИТЬ',
    claimReward: 'ПОЛУЧИТЬ НАГРАДУ',
    later: 'ПОЗЖЕ',
    enjoyingGame: 'НРАВИТСЯ ИГРА?',
    howToPlay: 'КАК ИГРАТЬ',
    tapToStart: 'НАЖМИТЕ ДЛЯ СТАРТА →',
  },
  am: {
    play: 'ԽԱՂԱԼ',
    tapToPlay: 'ՀՊԵՔ ԷԿՐԱՆԻՆ',
    settings: 'ԿԱՐԳԱՎՈՐՈՒՄՆԵՐ',
    shop: 'ԽԱՆՈՒԹ',
    achievements: 'ՆՎԱՃՈՒՄՆԵՐ',
    leaderboard: 'ՎԱՐԿԱՆԻՇ',
    gameOver: 'ԽԱՂՆ ԱՎԱՐՏՎԵՑ',
    score: 'ՀԱՇԻՎ',
    best: 'ԼԱՎԱԳՈՒՅՆ',
    coins: 'ՄԵՏԱՂԱԴՐԱՄ',
    level: 'ՄԱԿԱՐԴԱԿ',
    games: 'ԽԱՂԵՐ',
    paused: 'ԴԱԴԱՐ',
    resume: '▶ ՇԱՐՈՒՆԱԿԵԼ',
    mainMenu: '☰ ԸՆՏՐԱՑԱՆԿ',
    playAgain: '↺ ԽԱղԱլ Կրկին',    dailyReward: 'ԱՄԵՆՕՐՅԱ ՄՐՑԱՆԱԿ',
    skins: 'ԱՐՏԱՔԻՆ ՏԵՍՔ',
    language: 'Լեզու',
    languageDesc: 'Ինտերֆեյսի լեզու',
    close: 'ՓԱԿԵԼ',
    done: 'ՊԱՏՐԱՍՏ',
    powerups: 'ՈՒԺԵՂԱՑՈՒՄՆԵՐ',
    upgrades: 'ԲԱՐԵԼԱՎՈՒՄՆԵՐ',
    notEnoughCoins: '❌ Մետաղադրամ չի բավականացնի!',
    purchased: '✅ գնված!',
    upgraded: '✅ բարելավված!',
    activated: '⚡ ակտիվացված!',
    outOf: '❌ Վերջացել է',
    stock: 'ՊԱՇԱՐ',
    maxed: '✓ ԱՌMAX',
    lv: 'ՄԿ',
    affordable: 'ԳՆԵԼ',
    claimReward: 'ՍՏԱՆԱԼ ՄՐՑԱՆԱԿ',
    later: 'ՀԵՏՈ',
    enjoyingGame: 'ՀԱՎԱՆՈ՞ՒՄ ԵՔ ԽԱՂԸ?',
    howToPlay: 'ԻՆՉՊԵՍ ԽԱՂԱԼ',
    tapToStart: 'ՀՊԵՔ ՍԿՍԵԼՈՒ ՀԱՄԱՐ →',
  },
};

function applyLanguage(lang) {
  const t = LANG[lang] || LANG.en;
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.getAttribute('data-i18n');
    if (t[key] !== undefined) el.textContent = t[key];
  });
  document.documentElement.lang = lang;
  // Dynamically translated toast messages — expose on window for use anywhere
  window._t = t;
}

function applyLang(code) { applyLanguage(code); }

function initLang() {
  const saved = save.settings.lang || localStorage.getItem('neonDash_lang') || 'en';
  save.settings.lang = saved;
  const sel = document.getElementById('setLang');
  if (sel) sel.value = saved;
  applyLanguage(saved);
}

// Bind language selector
document.getElementById('setLang').addEventListener('change', function(e) {
  const lang = e.target.value;
  save.settings.lang = lang;
  localStorage.setItem('neonDash_lang', lang);
  writeSave();
  applyLanguage(lang);
  showToast('🌐 Language updated!');
});


// Rate us
document.querySelectorAll('#rateStars .star').forEach(s=>{
  s.addEventListener('pointerdown',()=>{
    const v=+s.dataset.v;
    document.querySelectorAll('#rateStars .star').forEach((st,i)=>st.classList.toggle('lit',i<v));
  });
});
document.getElementById('rateSubmitBtn').addEventListener('pointerdown',()=>{showToast('⭐ Thank you for rating!');closeModal('rateModal');});
document.getElementById('rateNotNowBtn').addEventListener('pointerdown',()=>{closeModal('rateModal');});
document.getElementById('dailyLaterBtn').addEventListener('pointerdown',()=>{closeModal('dailyModal');});
document.getElementById('shopCloseBtn').addEventListener('pointerdown',()=>{
  closeModal('shopModal');
  if(state==='paused') resumeGame();
});
document.getElementById('achCloseBtn').addEventListener('pointerdown',()=>{closeModal('achModal');});
document.getElementById('lbCloseBtn').addEventListener('pointerdown',()=>{closeModal('lbModal');});
document.getElementById('skinDoneBtn').addEventListener('pointerdown',()=>{closeModal('skinModal');});

// ── POWERUP DRAWER (ALL STATES) ──────────────────────
const PU_ORDER = ['shield','ghost','djump','slow','x2'];
const PU_NAMES = { shield:'SHIELD', ghost:'GHOST', djump:'DBL JUMP', slow:'SLOW-MO', x2:'DOUBLE XP' };
const PU_ICONS = { shield:'🛡️', ghost:'👻', djump:'🦅', slow:'⏳', x2:'✖️' };
const PU_DESCS = { shield:'Absorb 1 hit', ghost:'Phase thru obstacle', djump:'Jump again mid-air', slow:'Halve game speed', x2:'2x score 30s' };
let puDrawerOpen = false;

function refreshPuDrawer() {
  const badge = document.getElementById('puBadge');
  const total = PU_ORDER.reduce((s,id)=>s+(save.ownedPowerups[id]||0),0);
  const queued = PU_ORDER.reduce((s,id)=>s+((save.queuedPowerups||{})[id]?1:0),0);
  const shown = total + queued;
  badge.textContent = shown > 9 ? '9+' : shown;
  badge.style.display = shown > 0 ? 'flex' : 'none';
  // Update toggle glow if queued items pending
  const toggle = document.getElementById('puDrawerToggle');
  toggle.style.borderColor = queued > 0 ? 'rgba(255,230,0,.8)' : 'rgba(0,245,255,.5)';
  toggle.style.boxShadow = queued > 0 ? '0 0 18px rgba(255,230,0,.5)' : '0 0 18px rgba(0,245,255,.4)';
  if (puDrawerOpen) openPuDrawer(); // refresh panel if open
}

function openPuDrawer() {
  puDrawerOpen = true;
  const panel = document.getElementById('puDrawerPanel');
  panel.innerHTML = '';
  const isPlaying = state === 'playing';
  const isIdle = state === 'idle' || state === 'dead';

  // Header label
  const header = document.createElement('div');
  header.style.cssText = 'font-family:var(--font-h);font-size:.5rem;letter-spacing:.18em;color:rgba(255,255,255,.3);text-align:right;padding-right:4px;margin-bottom:2px;';
  header.textContent = isPlaying ? 'USE NOW' : 'QUEUE FOR NEXT GAME';
  panel.appendChild(header);

  let anyShown = false;
  PU_ORDER.forEach(id => {
    const stock = save.ownedPowerups[id] || 0;
    const isActive = activePowerups[id] && (activePowerups[id]===Infinity || activePowerups[id]>Date.now());
    const isQueued = !!(save.queuedPowerups && save.queuedPowerups[id]);
    if (stock === 0 && !isActive && !isQueued) return; // hide if empty & not relevant
    anyShown = true;

    const btn = document.createElement('button');
    let stateClass = '';
    let stateLabel = '';
    if (isPlaying && isActive) { stateClass = ' pu-state-active'; stateLabel = '● ACTIVE'; }
    else if (!isPlaying && isQueued) { stateClass = ' pu-state-queued'; stateLabel = '✓ QUEUED'; }
    else if (stock === 0) { stateClass = ' empty'; }

    btn.className = 'pu-use-btn' + stateClass;
    btn.innerHTML = `
      <span class="pu-use-icon">${PU_ICONS[id]}</span>
      <div class="pu-use-info">
        <span class="pu-use-name">${PU_NAMES[id]}</span>
        <span class="pu-use-desc">${PU_DESCS[id]}</span>
      </div>
      <div class="pu-use-right">
        ${(isPlaying && isActive) ? `<span class="pu-state-tag active-tag">ACTIVE</span>` :
          (!isPlaying && isQueued) ? `<span class="pu-state-tag queued-tag" data-id="${id}">✓ QUEUED</span>` :
          stock > 0 ? `<span class="pu-stock-badge">×${stock}</span>` : ''}
      </div>`;

    if (isPlaying && !isActive && stock > 0) {
      // Use immediately during game
      btn.addEventListener('pointerdown', e => {
        e.stopPropagation();
        activatePowerup(id);
        refreshPuDrawer();
        vibrate(40);
      });
    } else if (!isPlaying && stock > 0 && !isQueued) {
      // Queue for next game
      btn.addEventListener('pointerdown', e => {
        e.stopPropagation();
        save.ownedPowerups[id]--;
        if (!save.queuedPowerups) save.queuedPowerups = {};
        save.queuedPowerups[id] = true;
        writeSave(); vibrate([30,15,30]);
        showToast(`${PU_ICONS[id]} ${PU_NAMES[id]} queued for next game!`);
        refreshPuDrawer();
      });
    } else if (!isPlaying && isQueued) {
      // Tap queued item to dequeue / cancel
      btn.addEventListener('pointerdown', e => {
        e.stopPropagation();
        delete save.queuedPowerups[id];
        save.ownedPowerups[id] = (save.ownedPowerups[id]||0) + 1;
        writeSave(); vibrate(20);
        showToast(`${PU_ICONS[id]} ${PU_NAMES[id]} unqueued`);
        refreshPuDrawer();
      });
    }
    panel.appendChild(btn);
  });

  if (!anyShown) {
    const empty = document.createElement('div');
    empty.style.cssText = 'font-family:var(--font-h);font-size:.6rem;color:rgba(255,255,255,.25);text-align:center;padding:12px 20px;';
    empty.textContent = 'No powerups — buy from Shop!';
    panel.appendChild(empty);
  }

  // Quick link to shop if not playing
  if (!isPlaying) {
    const shopLink = document.createElement('button');
    shopLink.className = 'pu-use-btn';
    shopLink.style.cssText += 'border-color:rgba(255,230,0,.25);margin-top:4px;justify-content:center;';
    shopLink.innerHTML = `<span style="font-family:var(--font-h);font-size:.6rem;letter-spacing:.1em;color:rgba(255,230,0,.7);">🛒 OPEN SHOP</span>`;
    shopLink.addEventListener('pointerdown', e => { e.stopPropagation(); closePuDrawer(); openShop(); });
    panel.appendChild(shopLink);
  }

  panel.classList.remove('hidden');
}

function closePuDrawer() {
  puDrawerOpen = false;
  const panel = document.getElementById('puDrawerPanel');
  if (panel) panel.classList.add('hidden');
}

document.getElementById('puDrawerToggle').addEventListener('pointerdown', e => {
  e.stopPropagation();
  if (state === 'playing') pauseGame();
  if (puDrawerOpen) closePuDrawer(); else openPuDrawer();
  vibrate(15);
});

// Close drawer on canvas tap during game
canvas.addEventListener('pointerdown', () => { if(puDrawerOpen) closePuDrawer(); }, { passive:true });

// ── IDLE BG LOOP ──────────────────────────────────────
function drawIdle(now) { if(state!=='idle')return; if(bgStars.length===0)generateBGStars(); drawBG();drawGround(); requestAnimationFrame(drawIdle); }
drawIdle(performance.now());

// ── INPUT — INSTANT TOUCH ─────────────────────────────
// [TOUCH] All buttons use pointerdown for zero-latency response
// [TOUCH] canvas touchmove/touchstart preventDefault to block scroll during play
// [TOUCH] passive listeners where safe, active only where preventDefault needed

let _lastTap = 0;

// Canvas: game input — tap starts game from idle, jumps during play
canvas.addEventListener('pointerdown', e=>{
  e.preventDefault(); // OK on game canvas
  _lastGestureTime = Date.now(); // track for vibration
  ensureAudio();
  if (state==='playing') jump();
  else if (state==='idle') startGame();
  // ignore during 'countdown' state
}, { passive:false });

// Prevent double-tap zoom on non-UI elements (passive-safe approach)
document.addEventListener('touchend', e=>{
  const now=Date.now();
  if (now-_lastTap<300 && !e.target.closest('button,a,input,select,label,.modal-panel')) {
    e.preventDefault();
  }
  _lastTap=now;
}, { passive:false });

// Block context menu
document.addEventListener('contextmenu', e=>e.preventDefault());

// Block scroll on game canvas only
canvas.addEventListener('touchmove', e=>{ e.preventDefault(); }, { passive:false });
canvas.addEventListener('touchstart', e=>{ if(e.cancelable) e.preventDefault(); }, { passive:false });

// Keyboard
document.addEventListener('keydown', e=>{
  if(e.code==='Space'||e.code==='ArrowUp'){
    e.preventDefault();
    if(state==='playing') jump();
    else if(state==='idle') startGame();
    else if(state==='paused') resumeGame();
  }
  if(e.code==='Escape'||e.code==='KeyP'){
    if(state==='playing') pauseGame();
    else if(state==='paused') resumeGame();
  }
});

// Unified fast-tap button binder: pointerdown = instant, click = fallback
function bindBtn(id, fn) {
  const el=document.getElementById(id); if(!el) return;
  let _fired=false;
  el.addEventListener('pointerdown', e=>{
    _fired=true; fn(); vibrate(15);
    setTimeout(()=>{_fired=false;},400);
  });
  el.addEventListener('click', e=>{
    if(_fired){_fired=false;return;} fn(); vibrate(15);
  });
}
bindBtn('pauseBtn', pauseGame);
bindBtn('resumeBtn', resumeGame);
bindBtn('pauseMenuBtn', ()=>{ document.getElementById('pauseOverlay').classList.add('hidden'); showMenu(); });
bindBtn('pauseShopBtn', ()=>{ openShop(); });
bindBtn('restartBtn', startGame);
bindBtn('menuBtn', showMenu);
bindBtn('navShop', openShop);
// Game Over Shop button
const govShopBtn = document.getElementById('gameOverShopBtn');
if(govShopBtn) { govShopBtn.addEventListener('pointerdown', ()=>{ openShop(); vibrate(20); }); }
bindBtn('navAch', openAchievements);
bindBtn('navLB', openLeaderboard);
bindBtn('navSettings', ()=>{ applySettingsUI(); openModal('settingsModal'); });
bindBtn('settingsDoneBtn', ()=>closeModal('settingsModal'));


document.getElementById('hudCoins').addEventListener('pointerdown', ()=>{ if(state!=='playing') openSkinSelector(); });

// Home screen background tap = start game (anywhere not a button/nav)
document.getElementById('homeScreen').addEventListener('pointerdown', e=>{
  if (state!=='idle') return;
  if (e.target.closest('button,a,input,select,label,.modal-panel,.nav-btn,.coin-display')) return;
  ensureAudio(); startGame(); vibrate(20);
}, { passive:true });

// Modal backdrop close (for non-settings modals)
document.querySelectorAll('.modal-overlay').forEach(el=>{
  el.addEventListener('pointerdown', e=>{ if(e.target===el) el.classList.add('hidden'); });
});

// ── VISIBILITY / FOCUS ────────────────────────────────
document.addEventListener('visibilitychange',()=>{ if(document.hidden&&state==='playing') pauseGame(); });
window.addEventListener('blur',()=>{ if(state==='playing') pauseGame(); });

// ── BOOT ──────────────────────────────────────────────
applySettingsUI();
bindSettings();
refreshPuDrawer();
initLang();

if (save.gamesPlayed>0&&save.gamesPlayed%5===0&&!save.ratedUs) setTimeout(()=>openModal('rateModal'),1500);

doLoad();

console.log('%c NEXTRALUX 🎮 ', 'background:linear-gradient(90deg,#00f5ff,#ff2d78);color:#000;font-weight:bold;font-size:14px;padding:4px 12px;border-radius:4px;');
console.log('%c Touch ✓ · Settings Tabs ✓ · Double Jump ✓ · Ghost ✓ · Daily Reward ✓ · Hit Effects ✓', 'color:#00f5ff;font-size:11px;');
