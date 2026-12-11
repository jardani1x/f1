// Broadcast-style HUD: timing tower, lap timer + delta + sectors, rev lights / gear / speed, minimap, messages.
const $ = (id) => document.getElementById(id);

export function fmtTime(t, sign = false) {
  if (t == null || !isFinite(t)) return '—';
  const s = sign ? (t >= 0 ? '+' : '−') : '';
  t = Math.abs(t);
  const m = Math.floor(t / 60), sec = t - m * 60;
  return s + (m > 0 ? `${m}:${sec.toFixed(3).padStart(6, '0')}` : sec.toFixed(3));
}

export class Hud {
  constructor(trackData) {
    this.t = trackData;
    this.el = {
      hud: $('hud'), tower: $('tower'), lapLabel: $('lapLabel'), posLabel: $('posLabel'), lapTime: $('lapTime'),
      delta: $('delta'), sectors: $('sectors').children, best: $('bestLine'), revs: $('revs'), gear: $('gear'),
      speed: $('speed'), ers: $('ers').firstElementChild, drs: $('drsInd'), tc: $('tcInd'), abs: $('absInd'),
      msg: $('msg'), lights: $('lights'), debug: $('debug'), minimap: $('minimap'),
      btnDrs: $('btnDrs'), btnErs: $('btnErs'),
    };
    for (let i = 0; i < 15; i++) { const d = document.createElement('i'); d.className = i < 5 ? 'g' : i < 10 ? 'r' : 'b'; this.el.revs.appendChild(d); }
    this.revLeds = [...this.el.revs.children];
    this.msgTimer = 0; this.acc = 0;
    this.buildMinimap();
  }

  buildMinimap() {
    const T = this.t, c = this.el.minimap, ctx = c.getContext('2d');
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < T.count; i++) { minX = Math.min(minX, T.x[i]); maxX = Math.max(maxX, T.x[i]); minZ = Math.min(minZ, T.z[i]); maxZ = Math.max(maxZ, T.z[i]); }
    const pad = 14, W = c.width;
    const sc = (W - 2 * pad) / Math.max(maxX - minX, maxZ - minZ);
    const ox = pad + ((W - 2 * pad) - (maxX - minX) * sc) / 2, oz = pad + ((W - 2 * pad) - (maxZ - minZ) * sc) / 2;
    this.map = (x, z) => [ox + (x - minX) * sc, oz + (z - minZ) * sc];
    const bg = document.createElement('canvas'); bg.width = bg.height = W;
    const b = bg.getContext('2d');
    b.lineJoin = 'round'; b.lineCap = 'round';
    const path = () => { b.beginPath(); for (let i = 0; i <= T.count; i += 3) { const [x, y] = this.map(T.x[i % T.count], T.z[i % T.count]); i ? b.lineTo(x, y) : b.moveTo(x, y); } b.closePath(); };
    path(); b.strokeStyle = 'rgba(0,0,0,0.65)'; b.lineWidth = 11; b.stroke();
    path(); b.strokeStyle = 'rgba(255,255,255,0.85)'; b.lineWidth = 5; b.stroke();
    const [sx, sy] = this.map(T.x[0], T.z[0]);
    b.fillStyle = '#e10600'; b.fillRect(sx - 2, sy - 7, 4, 14);
    this.mapBg = bg; this.mapCtx = ctx;
  }

  show(on) { this.el.hud.classList.toggle('hidden', !on); }

  message(html, cls = '', dur = 2.2) {
    const m = this.el.msg; m.className = 'show ' + cls; m.innerHTML = html; this.msgTimer = dur;
  }

  setLights(n, show) {
    this.el.lights.classList.toggle('show', show);
    [...this.el.lights.children].forEach((l, i) => l.classList.toggle('on', i < n));
  }

  update(dt, g) {
    const { world, player, teams, names, ghostDelta, bestRef, assists, debug } = g;
    const car = player.car, el = this.el;
    if (this.msgTimer > 0) { this.msgTimer -= dt; if (this.msgTimer <= 0) el.msg.classList.remove('show'); }
    // fast elements every frame
    const kmh = Math.round(car.speed * 3.6);
    el.speed.firstChild.nodeValue = kmh;
    el.gear.textContent = car.reverse ? 'R' : car.speed < 0.5 && car.throttle < 0.05 && world.state !== 'racing' ? 'N' : car.gear;
    const S = car.spec, frac = (car.rpm - 9000) / (S.shiftUpRpm - 9000);
    const lit = Math.max(0, Math.min(15, Math.floor(frac * 15) + 1));
    const flash = car.rpm > S.shiftUpRpm - 150 && !car.autoGear;
    el.revs.classList.toggle('flash', flash && Math.floor(performance.now() / 60) % 2 === 0);
    this.revLeds.forEach((d, i) => d.classList.toggle('on', i < lit));
    el.ers.style.width = (car.ersEnergy * 100).toFixed(1) + '%';
    el.drs.className = car.drsOpen ? 'open' : player.drsAvail ? 'avail' : '';
    el.btnDrs.className = 'tbtn small ' + (car.drsOpen ? 'open' : player.drsAvail ? 'avail' : '');
    el.btnErs.className = 'tbtn small ' + (car.ersOn ? 'on' : '');
    el.tc.classList.toggle('on', !!car.tcActive && car.throttle > 0.3);
    el.abs.classList.toggle('on', !!car.absActive && car.brake > 0.3);

    // lap timer
    const running = player.crossings >= 1 && world.state !== 'grid' && world.state !== 'lights';
    const lapT = running ? world.raceTime - player.lapStart : 0;
    el.lapTime.textContent = fmtTime(lapT);
    el.lapTime.style.color = player.lapValid ? '' : '#ff6060';
    if (ghostDelta != null && running) {
      el.delta.textContent = fmtTime(ghostDelta, true);
      el.delta.className = ghostDelta > 0 ? 'up' : 'down';
    } else { el.delta.textContent = ''; }

    this.acc += dt;
    if (this.acc > 0.12) {
      this.acc = 0;
      if (world.mode === 'race') {
        el.lapLabel.textContent = `LAP ${Math.max(1, Math.min(world.laps, player.crossings))}/${world.laps}`;
        el.posLabel.textContent = `P${player.position}/${world.entries.length}`;
      } else {
        el.lapLabel.textContent = `TIME TRIAL · LAP ${Math.max(1, player.crossings)}`;
        el.posLabel.textContent = '';
      }
      el.best.textContent = 'BEST ' + fmtTime(bestRef) + (player.lastLap ? '   LAST ' + fmtTime(player.lastLap.time) + (player.lastLap.valid ? '' : '*') : '');
      // sectors
      const secs = player.curSectors;
      for (let i = 0; i < 3; i++) {
        const sEl = el.sectors[i];
        if (i < secs.length) sEl.className = g.sectorClass(i, secs[i]);
        else sEl.className = '';
      }
      this.updateTower(world, player, teams, names);
      if (debug) {
        el.debug.textContent = `${g.fps.toFixed(0)} fps  ${g.tierName} x${g.dynScale.toFixed(2)}\n` +
          `slipF ${car.slipF.toFixed(2)} slipR ${car.slipR.toFixed(2)}  latG ${(car.ay / 9.81).toFixed(2)} lonG ${(car.ax / 9.81).toFixed(2)}\n` +
          `FzF ${(car.FzF / 1000).toFixed(1)}kN FzR ${(car.FzR / 1000).toFixed(1)}kN  steer ${car.steer.toFixed(2)}`;
      } else el.debug.textContent = '';
    }
    this.drawMinimap(world, player, teams);
  }

  updateTower(world, player, teams, names) {
    const el = this.el.tower;
    if (world.mode !== 'race') { el.style.display = 'none'; return; }
    el.style.display = '';
    const order = world.order || world.entries;
    const compact = innerHeight < 430;
    const maxRows = compact ? 5 : 10;
    let start = 0;
    if (order.length > maxRows) start = Math.max(0, Math.min(order.length - maxRows, player.position - 1 - Math.floor(maxRows / 2)));
    let html = '';
    for (let i = start; i < Math.min(order.length, start + maxRows); i++) {
      const e = order[i];
      const team = teams[e.id];
      let gap = '';
      if (e.finished) gap = i === 0 ? 'FIN' : '+' + (e.finishTime - order[0].finishTime).toFixed(1);
      else if (i === 0) gap = world.state === 'racing' ? 'LEAD' : '';
      else gap = '+' + e.gapAhead.toFixed(1);
      html += `<div class="tr${e === player ? ' me' : ''}"><span class="pos">${i + 1}</span><span class="bar" style="background:${team.primary}"></span><span class="nm">${names[e.id]}</span><span class="gap">${gap}</span></div>`;
    }
    el.innerHTML = html;
  }

  drawMinimap(world, player, teams) {
    const ctx = this.mapCtx, W = this.el.minimap.width;
    ctx.clearRect(0, 0, W, W);
    ctx.drawImage(this.mapBg, 0, 0);
    for (const e of world.entries) {
      if (e === player) continue;
      const [x, y] = this.map(e.car.x, e.car.z);
      ctx.fillStyle = teams[e.id].primary; ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    const [x, y] = this.map(player.car.x, player.car.z);
    ctx.fillStyle = '#ffd21f'; ctx.strokeStyle = '#000'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
}
