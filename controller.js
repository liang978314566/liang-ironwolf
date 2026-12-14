// liang-ironwolf — original battle.training Armor controller.
// Strategy: BFS distance fields per objective for clean pathing on any map family,
// flank scouts cap early, MBTs take the heavy point, stop-to-shoot for accuracy,
// focus fire on the weakest visible enemy, kite with scouts, dodge artillery,
// respect friendly-fire lanes and MBT ammo.
const FP = 65536, FULL = 4096;
let R, M, SIDE, W, H, fields = [], spawnField = null, mySpawn = null, foeSpawn = null;
let memory = new Map(); // enemy id -> {x,y,tick,kind}
let tickNow = 0;

function d2(ax, ay, bx, by) { const dx = bx - ax, dy = by - ay; return dx * dx + dy * dy; }
function dist(ax, ay, bx, by) { return Math.sqrt(d2(ax, ay, bx, by)); }
function angTo(ax, ay, bx, by) { return Math.round(Math.atan2(by - ay, bx - ax) / (2 * Math.PI) * FULL) & (FULL - 1); }
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function tilePass(tx, ty) {
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return false;
  return (R.terrainSpeed[M.terrain[ty * W + tx]] ?? 0) > 0;
}
// BFS distance field (in tiles) from a tile, over passable ground.
function bfs(sx, sy) {
  const f = new Int32Array(W * H).fill(-1);
  // find nearest passable seed if needed
  let seed = null;
  outer: for (let r = 0; r < 12; r++) {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (tilePass(sx + dx, sy + dy)) { seed = [sx + dx, sy + dy]; break outer; }
    }
  }
  if (!seed) return f;
  const q = new Int32Array(W * H); let qh = 0, qt = 0;
  const si = seed[1] * W + seed[0]; f[si] = 0; q[qt++] = si;
  while (qh < qt) {
    const i = q[qh++], x = i % W, y = (i / W) | 0, d = f[i] + 1;
    if (x > 0 && f[i - 1] < 0 && tilePass(x - 1, y)) { f[i - 1] = d; q[qt++] = i - 1; }
    if (x < W - 1 && f[i + 1] < 0 && tilePass(x + 1, y)) { f[i + 1] = d; q[qt++] = i + 1; }
    if (y > 0 && f[i - W] < 0 && tilePass(x, y - 1)) { f[i - W] = d; q[qt++] = i - W; }
    if (y < H - 1 && f[i + W] < 0 && tilePass(x, y + 1)) { f[i + W] = d; q[qt++] = i + W; }
  }
  return f;
}
// next waypoint (fixed point) following field gradient from unit position
function waypoint(field, x, y, goalX, goalY) {
  const tx = Math.floor(x / FP), ty = Math.floor(y / FP);
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return [goalX, goalY];
  const cur = field[ty * W + tx];
  if (cur <= 2) return [goalX, goalY];
  let best = cur, bx = tx, by = ty;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    if (!dx && !dy) continue;
    const nx = tx + dx, ny = ty + dy;
    if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
    const v = field[ny * W + nx];
    if (v >= 0 && v < best - 0) { // strictly downhill
      // prefer diagonal progress but require passable corner
      if (dx && dy && (!tilePass(tx + dx, ty) || !tilePass(tx, ty + dy))) continue;
      best = v; bx = nx; by = ny;
    }
  }
  if (bx === tx && by === ty) return [goalX, goalY];
  return [bx * FP + FP / 2, by * FP + FP / 2];
}
function steerTo(order, u, spec, gx, gy, speedFrac) {
  const want = angTo(u.x, u.y, gx, gy);
  const d = angDiff(u.heading, want);
  order.steer = Math.max(-FP, Math.min(FP, Math.round(d / Math.max(1, spec.turnRate) * FP)));
  const ad = Math.abs(d);
  order.throttle = Math.round(FP * speedFrac * (ad > 1024 ? 0.15 : ad > 512 ? 0.45 : ad > 256 ? 0.8 : 1));
  if (u.blocked) { order.throttle = -FP; order.steer = FP; }
}

globalThis.controller = {
  draft(h) {
    const d = h.draft; if (!d) return undefined;
    const pick = ["mbt", "mbt", "scout", "scout"];
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && pick.every(k => d.roster.includes(k)) ? pick : undefined;
  },
  hello(h) {
    R = h.rules; M = h.map; SIDE = h.side; W = M.width; H = M.height;
    memory = new Map(); tickNow = 0;
    fields = (h.objectives || []).map(o => bfs(Math.floor(o.x / FP), Math.floor(o.y / FP)));
    mySpawn = M.spawns[SIDE]; foeSpawn = M.spawns[1 - SIDE];
    spawnField = bfs(mySpawn[0], mySpawn[1]);
  },
  tick(o) {
    tickNow = o.tick;
    const orders = [];
    const mine = o.units.filter(u => u.alive);
    // contact memory
    for (const c of o.contacts) memory.set(c.id, { x: c.x, y: c.y, tick: o.tick, kind: c.kind, hpFrac: c.hpFrac });
    for (const [id, m] of memory) if (o.tick - m.tick > 300) memory.delete(id);

    const objs = o.objectives || [];
    // objective assignment: scouts take flanks (light), MBTs the heaviest; re-evaluate by state
    const sorted = objs.map((ob, i) => ({ ob, i })).sort((a, b) => b.ob.weight - a.ob.weight);
    const scouts = mine.filter(u => u.kind === "scout");
    const mbts = mine.filter(u => u.kind !== "scout");

    function goalFor(u) {
      if (!objs.length) return { x: foeSpawn[0] * FP, y: foeSpawn[1] * FP, field: null, idx: -1 };
      const isScout = u.kind === "scout";
      // candidates: not already held by us alone; centre only after it opens (tick>=500 in s3, harmless in s2 to go early-ish)
      let best = null, bestScore = -1e18;
      for (let i = 0; i < objs.length; i++) {
        const ob = objs[i];
        const heldByUs = ob.owner === SIDE && ob.state === "held";
        const contested = ob.state === "contested";
        const dTiles = Math.max(1, dist(u.x, u.y, ob.x, ob.y) / FP);
        let s = ob.weight * 14 - dTiles * 0.55;
        if (heldByUs) s -= 26;                 // already ours: go take another
        if (contested) s += 10;                 // fight for contested points
        if (ob.owner !== null && ob.owner !== SIDE) s += 7; // steal theirs
        if (isScout && ob.weight >= 3) s -= 8;  // scouts avoid the heavy centre early
        if (!isScout && ob.weight >= 3) s += 8; // MBTs own the heavy point
        if (o.tick < 500 && ob.weight >= 3) s -= 6; // centre locked early (s3)
        // spread: penalise objectives many friendlies already heading to / sitting on
        let friendsNear = 0;
        for (const f of mine) if (f.id !== u.id && dist(f.x, f.y, ob.x, ob.y) < (ob.radius || 4 * FP) + 3 * FP) friendsNear++;
        s -= friendsNear * (isScout ? 9 : 4);
        if (s > bestScore) { bestScore = s; best = { x: ob.x, y: ob.y, field: fields[i], idx: i, ob }; }
      }
      return best;
    }

    for (const u of mine) {
      const spec = R.units[u.kind];
      const order = { id: u.id };
      const gun = spec.gun || {};
      const maxRange = gun.maxRange || 0;

      // pick target: weakest visible enemy in/near range, prefer armed & close
      let target = null, tScore = -1e18, tDist = 0;
      for (const c of o.contacts) {
        const d = dist(u.x, u.y, c.x, c.y);
        if (d > maxRange * 1.35) continue;
        let s = (1 - (c.hpFrac ?? FP) / FP) * 60 - d / FP * 1.2;
        if (c.kind === "mbt") s += 12; if (c.kind === "artillery" || c.kind === "missile") s += 16;
        if (c.kind === "drone") s -= 25;
        if (s > tScore) { tScore = s; target = c; tDist = d; }
      }
      // nearest threat for kiting / facing
      let threat = null, threatD = Infinity;
      for (const c of o.contacts) { const d = dist(u.x, u.y, c.x, c.y); if (d < threatD) { threatD = d; threat = c; } }

      // artillery dodge
      let dodge = null;
      for (const inc of o.incoming || []) {
        if (dist(u.x, u.y, inc.x, inc.y) < 4.5 * FP) { dodge = inc; break; }
      }

      const goal = goalFor(u);
      const atGoal = goal && dist(u.x, u.y, goal.x, goal.y) < ((goal.ob && goal.ob.radius) || 4 * FP) * 0.75;
      const lowAmmo = u.ammo >= 0 && u.ammo <= 2;
      const hurt = u.hp < u.maxHp * 0.3;

      if (dodge && o.canMove) {
        const a = angTo(dodge.x, dodge.y, u.x, u.y) + 1024; // perpendicular-ish escape
        const rad = a / FULL * 2 * Math.PI;
        steerTo(order, u, spec, u.x + Math.cos(rad) * 8 * FP, u.y + Math.sin(rad) * 8 * FP, 1);
      } else if (u.kind === "scout" && threat && threatD < 11 * FP && o.canMove) {
        // kite: run from threat, biased toward goal
        const ax = u.x * 2 - threat.x, ay = u.y * 2 - threat.y;
        steerTo(order, u, spec, (ax + (goal ? goal.x : ax)) / 2, (ay + (goal ? goal.y : ay)) / 2, 1);
      } else if (lowAmmo && !target && o.canMove) {
        const wp = waypoint(spawnField, u.x, u.y, mySpawn[0] * FP + FP / 2, mySpawn[1] * FP + FP / 2);
        steerTo(order, u, spec, wp[0], wp[1], 1);
      } else if (target && tDist <= maxRange && u.kind !== "scout") {
        // MBT in range: halt to shoot accurately, face threat for front armor; close distance while reloading if far
        if (u.reload === 0) {
          order.throttle = 0;
          const want = angTo(u.x, u.y, target.x, target.y);
          const d = angDiff(u.heading, want);
          order.steer = Math.max(-FP, Math.min(FP, Math.round(d / Math.max(1, spec.turnRate) * FP)));
        } else if (tDist > maxRange * 0.72 && o.canMove) {
          steerTo(order, u, spec, target.x, target.y, 0.9);
        } else {
          order.throttle = 0;
          const want = angTo(u.x, u.y, target.x, target.y);
          const d = angDiff(u.heading, want);
          order.steer = Math.max(-FP, Math.min(FP, Math.round(d / Math.max(1, spec.turnRate) * FP)));
        }
      } else if (goal && !atGoal && o.canMove) {
        const wp = goal.field ? waypoint(goal.field, u.x, u.y, goal.x, goal.y) : [goal.x, goal.y];
        steerTo(order, u, spec, wp[0], wp[1], 1);
      } else if (goal && atGoal && threat && threatD < 26 * FP) {
        // hold point, face threat
        order.throttle = 0;
        const want = angTo(u.x, u.y, threat.x, threat.y);
        const d = angDiff(u.heading, want);
        order.steer = Math.max(-FP, Math.min(FP, Math.round(d / Math.max(1, spec.turnRate) * FP)));
      } else if (!target && memory.size && o.tick > 900 && o.canMove) {
        // late game, nothing seen: hunt last known enemy position
        let mBest = null, mTick = -1;
        for (const m of memory.values()) if (m.tick > mTick) { mTick = m.tick; mBest = m; }
        if (mBest && dist(u.x, u.y, mBest.x, mBest.y) > 6 * FP) steerTo(order, u, spec, mBest.x, mBest.y, 0.9);
        else order.throttle = 0;
      } else {
        order.throttle = 0;
      }

      // weapons: lead the target
      if (target && gun.mode === "direct") {
        const shell = gun.shellSpeed || FP;
        const tof = tDist / Math.max(1, shell); // ticks
        const rad = (target.heading || 0) / FULL * 2 * Math.PI;
        const vx = Math.cos(rad) * (target.speed || 0), vy = Math.sin(rad) * (target.speed || 0);
        const px = Math.round(target.x + vx * tof), py = Math.round(target.y + vy * tof);
        order.aimAt = [px, py];
        const aimed = Math.abs(angDiff(u.turret, angTo(u.x, u.y, px, py))) <= (gun.aimTolerance || 100);
        // friendly-fire lane check (s3): no friendly hull near the shot line
        let laneClear = true;
        if (R.friendlyFire) {
          for (const f of mine) {
            if (f.id === u.id) continue;
            const t = Math.max(0, Math.min(1, ((f.x - u.x) * (px - u.x) + (f.y - u.y) * (py - u.y)) / Math.max(1, d2(u.x, u.y, px, py))));
            const lx = u.x + (px - u.x) * t, ly = u.y + (py - u.y) * t;
            if (t > 0.05 && t < 0.98 && dist(f.x, f.y, lx, ly) < 1.6 * FP) { laneClear = false; break; }
          }
        }
        const movingFast = Math.abs(u.speed || 0) > (spec.maxSpeed || FP) * 0.55;
        if (u.reload === 0 && u.ammo !== 0 && aimed && tDist <= maxRange && laneClear && !(u.kind === "mbt" && movingFast)) {
          order.fire = [px, py];
        }
      }
      if (!o.canMove) { delete order.throttle; delete order.steer; }
      orders.push(order);
    }
    return { units: orders };
  },
};
