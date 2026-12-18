/* BubllIgor — appli principale : galerie, capture guidée, visionneuse, partage. */
(function () {
  'use strict';
  const { qmul, qaxis, qrot, deviceQuat, link } = PanoViewer.math;
  const $ = (id) => document.getElementById(id);
  const DEG = Math.PI / 180;
  const SHOT_LONG = 960;       // taille des photos gardées (grand côté, px)
  const PANO_W = 4096;         // largeur de l'image 360°
  const DEFAULT_FOV = 63;      // champ du grand côté, appareil principal d'un téléphone

  // ------------------------------------------------------------------ base locale
  const DB = {
    _db: null,
    open() {
      if (this._db) return Promise.resolve(this._db);
      return new Promise((res, rej) => {
        const r = indexedDB.open('bubli', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('bulles', { keyPath: 'id' });
        r.onsuccess = () => { this._db = r.result; res(r.result); };
        r.onerror = () => rej(r.error);
      });
    },
    async tx(mode, fn) {
      const db = await this.open();
      return new Promise((res, rej) => {
        const t = db.transaction('bulles', mode); const st = t.objectStore('bulles');
        const r = fn(st); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error);
      });
    },
    all() { return this.tx('readonly', (s) => s.getAll()); },
    get(id) { return this.tx('readonly', (s) => s.get(id)); },
    put(v) { return this.tx('readwrite', (s) => s.put(v)); },
    del(id) { return this.tx('readwrite', (s) => s.delete(id)); },
  };

  // ------------------------------------------------------------------ utilitaires
  function show(id) {
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('on', s.id === id));
  }
  function busy(text) { $('busy').classList.toggle('on', !!text); if (text) $('busyText').textContent = text; }
  let toastT = 0;
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600);
  }
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  function canvasBlob(c, q) { return new Promise((r) => c.toBlob(r, 'image/jpeg', q || 0.9)); }
  function fmtDate(t) {
    return new Date(t).toLocaleString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function download(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  function slug(s) {
    return (s || 'bulle').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'bulle';
  }
  function blobToDataURL(b) {
    return new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); });
  }
  async function makeThumb(canvasOrBitmap) {
    const c = document.createElement('canvas'); c.width = 640; c.height = 320;
    c.getContext('2d').drawImage(canvasOrBitmap, 0, 0, 640, 320);
    return canvasBlob(c, 0.8);
  }
  function screenAngle() { return (screen.orientation && screen.orientation.angle) || window.orientation || 0; }

  // ------------------------------------------------------------------ accueil
  async function renderHome() {
    show('home');
    const list = $('list');
    let items = [];
    try { items = await DB.all(); } catch (e) { console.warn(e); }
    items.sort((a, b) => b.created - a.created);
    list.innerHTML = '';
    if (!items.length) {
      list.innerHTML = '<div class="empty">Aucune bulle pour l\'instant. Ouvrez BubllIgor sur votre téléphone et touchez « Nouvelle bulle ».</div>';
      list.style.display = 'block';
      return;
    }
    list.style.display = '';
    for (const it of items) {
      const b = document.createElement('button'); b.className = 'card';
      const img = document.createElement('img'); img.alt = '';
      if (it.thumb) img.src = URL.createObjectURL(it.thumb);
      const m = document.createElement('div'); m.className = 'meta';
      const n = document.createElement('div'); n.className = 'name'; n.textContent = it.name;
      const d = document.createElement('div'); d.className = 'date';
      d.textContent = fmtDate(it.created) + (it.shots && it.shots.length ? ` · ${it.shots.length} photos` : '');
      m.append(n, d); b.append(img, m);
      b.onclick = () => { location.hash = '#/bulle/' + it.id; };
      list.appendChild(b);
    }
  }

  $('bNew').onclick = () => { location.hash = '#/capture'; };
  $('fImport').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    busy('Import…');
    try {
      const bmp = await createImageBitmap(f);
      if (Math.abs(bmp.width / bmp.height - 2) > 0.05) toast('Attention : une photo 360° fait 2 fois plus large que haute.');
      const id = 'b' + Date.now().toString(36);
      await DB.put({ id, name: f.name.replace(/\.[^.]+$/, ''), created: Date.now(), pano: f, thumb: await makeThumb(bmp), shots: [] });
      location.hash = '#/bulle/' + id;
    } catch (err) { toast('Impossible d\'ouvrir cette image.'); console.error(err); }
    busy(false);
  };

  // ------------------------------------------------------------------ capture
  const Cap = {
    stream: null, raf: 0, q: null, qFix: null, gotSensor: false,
    targets: [], shots: [], fov: +localStorage.getItem('bubli.fov') || DEFAULT_FOV,
    hold: 0, lastQ: null, lastT: 0, speed: 0, busy: false,
  };

  function makeTargets() {
    const t = [];
    const ring = (pitch, n, off) => { for (let i = 0; i < n; i++) t.push({ yaw: off + i * 360 / n, pitch }); };
    ring(0, 12, 0); ring(42, 8, 22.5); ring(-42, 8, 22.5);
    t.push({ yaw: 0, pitch: 88 }); t.push({ yaw: 0, pitch: -88 });
    return t.map((x) => ({ ...x, dir: dirOf(x.yaw, x.pitch), done: false }));
  }
  function dirOf(yaw, pitch) {
    return [Math.cos(pitch * DEG) * Math.sin(yaw * DEG), Math.cos(pitch * DEG) * Math.cos(yaw * DEG), Math.sin(pitch * DEG)];
  }
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const angBetween = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) / DEG;

  function onOrient(e) {
    if (e.alpha == null) return;
    Cap.gotSensor = true;
    const raw = deviceQuat(e.alpha, e.beta || 0, e.gamma || 0, screenAngle());
    if (!Cap.qFix) {
      const f = qrot(raw, [0, 0, -1]);
      Cap.qFix = qaxis(0, 0, 1, Math.atan2(f[0], f[1]));
    }
    let q = qmul(Cap.qFix, raw);
    if (Cap.q) {
      // lissage léger (évite les tremblements des capteurs)
      if (q[0] * Cap.q[0] + q[1] * Cap.q[1] + q[2] * Cap.q[2] + q[3] * Cap.q[3] < 0) q = q.map((v) => -v);
      const k = 0.35;
      q = Cap.q.map((v, i) => v + (q[i] - v) * k);
      const n = Math.hypot(...q); q = q.map((v) => v / n);
    }
    Cap.q = q;
  }

  async function startCapture() {
    show('capture');
    $('cIntro').style.display = 'flex'; $('cErr').textContent = '';
    Cap.targets = makeTargets(); Cap.shots.forEach((s) => s.tex && GLO.gl && GLO.gl.deleteTexture(s.tex));
    Cap.shots = []; Cap.q = null; Cap.qFix = null; Cap.gotSensor = false; Cap.hold = 0;
    updateCount();
  }

  $('cStart').onclick = async () => {
    $('cErr').textContent = '';
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) {
        try { Cap.perm = await DeviceOrientationEvent.requestPermission(); } catch (e) { Cap.perm = 'error'; }
      }
      window.addEventListener('deviceorientation', onOrient);
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Caméra indisponible : ouvrez BubllIgor en https dans Safari ou Chrome.');
      Cap.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
      });
      const v = $('video'); v.srcObject = Cap.stream; await v.play();
      await new Promise((r) => setTimeout(r, 1200));
      if (!Cap.gotSensor) throw new Error(Cap.perm && Cap.perm !== 'granted'
        ? 'BubllIgor a besoin du capteur de mouvement : autorisez « Mouvement et orientation », puis réessayez.'
        : 'Aucun gyroscope détecté sur cet appareil. Ouvrez BubllIgor sur votre téléphone pour créer une bulle.');
      $('cIntro').style.display = 'none';
      GLO.init();
      cancelAnimationFrame(Cap.raf);
      const loop = (t) => { captureFrame(t); Cap.raf = requestAnimationFrame(loop); };
      Cap.raf = requestAnimationFrame(loop);
    } catch (err) {
      console.error(err);
      stopCamera();
      $('cErr').textContent = err && err.name === 'NotAllowedError'
        ? 'L\'accès à la caméra a été refusé. Autorisez-le dans les réglages du navigateur.'
        : (err.message || String(err));
    }
  };

  function stopCamera() {
    cancelAnimationFrame(Cap.raf);
    window.removeEventListener('deviceorientation', onOrient);
    if (Cap.stream) Cap.stream.getTracks().forEach((t) => t.stop());
    Cap.stream = null;
  }

  function camGeom() {
    const v = $('video'), vw = v.videoWidth || 3, vh = v.videoHeight || 4;
    const tl = Math.tan(Cap.fov * DEG / 2);
    const tanW = vw >= vh ? tl : tl * vw / vh, tanH = vh >= vw ? tl : tl * vh / vw;
    const dw = v.clientWidth, dh = v.clientHeight;
    const scale = Math.max(dw / vw, dh / vh);
    const f = (vw / 2) / tanW * scale; // focale en px CSS à l'écran
    return { vw, vh, tanW, tanH, dw, dh, f };
  }

  // calque WebGL : les photos déjà prises, plaquées sur la sphère autour de l'utilisateur
  const GLO = {
    gl: null,
    init() {
      if (this.gl) return;
      const c = $('glOverlay');
      const gl = c.getContext('webgl2', { premultipliedAlpha: false, alpha: true });
      if (!gl) return;
      this.gl = gl;
      this.prog = link(gl, `#version 300 es
        in vec2 aC; uniform vec4 uS, uV; uniform vec2 uT, uP; out vec2 vUv;
        vec3 qr(vec4 q, vec3 v){ vec3 t = 2.0*cross(q.xyz, v); return v + q.w*t + cross(q.xyz, t); }
        void main(){
          vec3 w = qr(uS, vec3(aC.x*uT.x, aC.y*uT.y, -1.0));
          vec3 v = qr(uV, w);
          gl_Position = vec4(v.x*uP.x, v.y*uP.y, 0.0, -v.z);
          vUv = vec2(aC.x*0.5 + 0.5, 0.5 - aC.y*0.5);
        }`, `#version 300 es
        precision mediump float; uniform sampler2D uTex; in vec2 vUv; out vec4 o;
        void main(){
          vec2 e = min(vUv, 1.0 - vUv);
          float a = smoothstep(0.0, 0.06, min(e.x, e.y));
          o = vec4(texture(uTex, vUv).rgb, a*0.92);
        }`);
      const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      // quadrillage fin pour un découpage propre près des bords
      const pts = [], N = 8;
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const x0 = -1 + 2 * i / N, x1 = -1 + 2 * (i + 1) / N, y0 = -1 + 2 * j / N, y1 = -1 + 2 * (j + 1) / N;
        pts.push(x0, y0, x1, y0, x1, y1, x0, y0, x1, y1, x0, y1);
      }
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pts), gl.STATIC_DRAW); this.count = pts.length / 2;
      const loc = gl.getAttribLocation(this.prog, 'aC');
      gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      this.u = {}; ['uS', 'uV', 'uT', 'uP', 'uTex'].forEach((n) => this.u[n] = gl.getUniformLocation(this.prog, n));
    },
    texFrom(canvas) {
      const gl = this.gl; if (!gl) return null;
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    },
    draw(g) {
      const gl = this.gl; if (!gl) return;
      const c = gl.canvas, dpr = Math.min(devicePixelRatio || 1, 2);
      const w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      if (!Cap.q || !Cap.shots.length) return;
      gl.useProgram(this.prog);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      const vi = [-Cap.q[0], -Cap.q[1], -Cap.q[2], Cap.q[3]];
      gl.uniform4fv(this.u.uV, vi);
      gl.uniform2f(this.u.uT, g.tanW, g.tanH);
      gl.uniform2f(this.u.uP, g.f / (g.dw / 2), g.f / (g.dh / 2));
      gl.uniform1i(this.u.uTex, 0); gl.activeTexture(gl.TEXTURE0);
      for (const s of Cap.shots) {
        if (!s.tex) continue;
        gl.bindTexture(gl.TEXTURE_2D, s.tex);
        gl.uniform4fv(this.u.uS, s.q);
        gl.drawArrays(gl.TRIANGLES, 0, this.count);
      }
    },
  };

  function captureFrame(t) {
    const g = camGeom();
    GLO.draw(g);
    const c = $('overlay'), dpr = Math.min(devicePixelRatio || 1, 2);
    if (c.width !== Math.round(g.dw * dpr)) { c.width = Math.round(g.dw * dpr); c.height = Math.round(g.dh * dpr); }
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, g.dw, g.dh);
    const cx = g.dw / 2, cy = g.dh / 2;
    if (!Cap.q) return;

    // vitesse de rotation (°/s)
    if (Cap.lastQ) {
      const d = Math.abs(Cap.lastQ[0] * Cap.q[0] + Cap.lastQ[1] * Cap.q[1] + Cap.lastQ[2] * Cap.q[2] + Cap.lastQ[3] * Cap.q[3]);
      const a = 2 * Math.acos(Math.min(1, d)) / DEG, dt = Math.max(1, t - Cap.lastT) / 1000;
      Cap.speed = Cap.speed * 0.7 + (a / dt) * 0.3;
    }
    Cap.lastQ = Cap.q.slice(); Cap.lastT = t;

    const vi = [-Cap.q[0], -Cap.q[1], -Cap.q[2], Cap.q[3]];
    const fwd = qrot(Cap.q, [0, 0, -1]);
    let best = null, bestA = 1e9;
    for (const tg of Cap.targets) {
      if (tg.done) continue;
      const a = angBetween(fwd, tg.dir);
      if (a < bestA) { bestA = a; best = tg; }
    }
    // points
    for (const tg of Cap.targets) {
      const v = qrot(vi, tg.dir);
      if (v[2] > -0.1) continue;
      const x = cx + v[0] / -v[2] * g.f, y = cy - v[1] / -v[2] * g.f;
      ctx.beginPath(); ctx.arc(x, y, tg === best ? 13 : 9, 0, Math.PI * 2);
      if (tg.done) { ctx.fillStyle = 'rgba(126,224,212,.0)'; }
      else { ctx.fillStyle = tg === best ? '#ffd36b' : 'rgba(255,255,255,.85)'; ctx.fill(); }
      ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(0,0,0,.35)'; if (!tg.done) ctx.stroke();
    }
    // flèche vers le point suivant s'il est hors écran
    if (best) {
      const v = qrot(vi, best.dir);
      let x = v[0], y = -v[1];
      const off = v[2] > -0.1 || Math.abs(v[0] / -v[2] * g.f) > g.dw / 2 - 20 || Math.abs(v[1] / -v[2] * g.f) > g.dh / 2 - 20;
      if (off) {
        const ang = Math.atan2(y, x), r = Math.min(g.dw, g.dh) * 0.3;
        ctx.save(); ctx.translate(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r); ctx.rotate(ang);
        ctx.beginPath(); ctx.moveTo(22, 0); ctx.lineTo(-10, -16); ctx.lineTo(-4, 0); ctx.lineTo(-10, 16); ctx.closePath();
        ctx.fillStyle = '#ffd36b'; ctx.fill(); ctx.restore();
      }
    }
    // réticule + progression du maintien
    const aligned = best && bestA < 4 && Cap.speed < 8;
    if (aligned && !Cap.busy) Cap.hold += 1 / 60; else Cap.hold = Math.max(0, Cap.hold - 2 / 60);
    ctx.beginPath(); ctx.arc(cx, cy, 30, 0, Math.PI * 2);
    ctx.lineWidth = 3; ctx.strokeStyle = aligned ? '#7ee0d4' : 'rgba(255,255,255,.9)'; ctx.stroke();
    if (Cap.hold > 0) {
      ctx.beginPath(); ctx.arc(cx, cy, 30, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, Cap.hold / 0.5));
      ctx.lineWidth = 6; ctx.strokeStyle = '#7ee0d4'; ctx.stroke();
    }
    if (Cap.hold >= 0.5 && best) { Cap.hold = 0; takeShot(best); }

    const left = Cap.targets.filter((x) => !x.done).length;
    $('hint').textContent = !best ? 'Tout est photographié : touchez « Terminer »'
      : Cap.speed > 25 ? 'Plus doucement…'
      : bestA < 4 ? 'Ne bougez plus…'
      : best.pitch > 60 ? 'Visez le plafond' : best.pitch < -60 ? 'Visez le sol'
      : best.pitch > 20 ? 'Levez un peu le téléphone' : best.pitch < -20 ? 'Baissez un peu le téléphone'
      : left === Cap.targets.length ? 'Visez le point dans le cercle' : 'Tournez vers le point jaune';
  }

  async function takeShot(target) {
    if (Cap.busy || !Cap.q) return;
    Cap.busy = true;
    try {
      const v = $('video'), vw = v.videoWidth, vh = v.videoHeight;
      if (!vw) return;
      const k = SHOT_LONG / Math.max(vw, vh);
      const c = document.createElement('canvas'); c.width = Math.round(vw * k); c.height = Math.round(vh * k);
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
      const q = Cap.q.slice();
      const fl = $('flash'); fl.style.transition = 'none'; fl.style.opacity = '.7';
      requestAnimationFrame(() => { fl.style.transition = 'opacity .35s'; fl.style.opacity = '0'; });
      navigator.vibrate && navigator.vibrate(25);
      const small = document.createElement('canvas'); small.width = Math.round(c.width / 3); small.height = Math.round(c.height / 3);
      small.getContext('2d').drawImage(c, 0, 0, small.width, small.height);
      const shot = { q, canvas: c, tex: GLO.texFrom(small) };
      Cap.shots.push(shot);
      shot.blob = await canvasBlob(c, 0.9);
      // marque la cible visée et celles déjà couvertes de près
      const fwd = qrot(q, [0, 0, -1]);
      for (const tg of Cap.targets) if (tg === target || angBetween(fwd, tg.dir) < 10) tg.done = true;
      updateCount();
      if (Cap.shots.length >= BubliStitch.MAX) toast('Nombre maximum de photos atteint.');
    } finally { Cap.busy = false; }
  }

  function updateCount() {
    const done = Cap.targets.filter((x) => x.done).length;
    $('cCount').textContent = `${done} / ${Cap.targets.length}`;
  }

  $('cShoot').onclick = () => {
    if (!Cap.q) return;
    const fwd = qrot(Cap.q, [0, 0, -1]);
    let best = null, bestA = 1e9;
    for (const tg of Cap.targets) { const a = angBetween(fwd, tg.dir); if (!tg.done && a < bestA) { bestA = a; best = tg; } }
    takeShot(bestA < 12 ? best : null);
  };
  $('cClose').onclick = () => {
    if (Cap.shots.length && !confirm('Abandonner cette bulle ?')) return;
    stopCamera(); location.hash = '#/';
  };
  $('cDone').onclick = async () => {
    if (!Cap.shots.length) { toast('Prenez au moins une photo.'); return; }
    stopCamera();
    busy('Assemblage de la bulle…'); await nextFrame();
    try {
      // attendre les dernières compressions
      for (let i = 0; i < 50 && Cap.shots.some((s) => !s.blob); i++) await new Promise((r) => setTimeout(r, 50));
      const job = { fovLong: Cap.fov, shots: Cap.shots.map((s) => ({ q: s.q, img: s.canvas })) };
      const out = BubliStitch.stitch(job, PANO_W);
      const pano = await BubliStitch.addPanoXmp(await canvasBlob(out, 0.9), out.width, out.height);
      const id = 'b' + Date.now().toString(36);
      const name = 'Bulle du ' + fmtDate(Date.now());
      await DB.put({
        id, name, created: Date.now(), fov: Cap.fov, pano, thumb: await makeThumb(out),
        shots: Cap.shots.map((s) => ({ q: s.q, blob: s.blob })),
      });
      Cap.shots.forEach((s) => s.tex && GLO.gl.deleteTexture(s.tex));
      Cap.shots = [];
      busy(false);
      location.hash = '#/bulle/' + id;
    } catch (err) {
      console.error(err); busy(false);
      toast('L\'assemblage a échoué : ' + (err.message || err));
    }
  };

  // ------------------------------------------------------------------ visionneuse
  const View = { viewer: null, rec: null, bitmaps: null, remote: null };

  async function openViewer(rec, img) {
    show('viewer');
    View.rec = rec; View.bitmaps = null;
    if (View.viewer) View.viewer.destroy();
    const old = $('pano'), fresh = old.cloneNode(false); old.replaceWith(fresh);
    View.viewer = new PanoViewer(fresh, { fov: 80 });
    View.viewer.setImage(img);
    $('vName').textContent = rec.name;
    $('vAdjust').hidden = !!View.remote;
    $('shLink').hidden = !View.remote;
    $('shNative').hidden = !(navigator.canShare && navigator.canShare({ files: [new File([''], 'a.jpg', { type: 'image/jpeg' })] }));
    $('vGyro').hidden = !('ontouchstart' in window);
    $('vGyro').classList.remove('active'); $('vGyro').textContent = '📱 Mouvement';
    closeSheets();
  }

  async function openRecord(id) {
    busy('Ouverture…');
    try {
      const rec = await DB.get(id);
      if (!rec) { busy(false); location.hash = '#/'; return; }
      View.remote = null;
      const img = await createImageBitmap(rec.pano);
      await openViewer(rec, img);
    } catch (e) { console.error(e); toast('Impossible d\'ouvrir la bulle.'); }
    busy(false);
  }

  async function openRemote(src, name) {
    busy('Chargement de la bulle…');
    try {
      const r = await fetch(src); if (!r.ok) throw new Error(r.status);
      const blob = await r.blob();
      const img = await createImageBitmap(blob);
      View.remote = { src, blob };
      await openViewer({ name: name || 'Bulle', pano: blob }, img);
    } catch (e) { console.error(e); busy(false); toast('Bulle introuvable.'); renderHome(); return; }
    busy(false);
  }

  function closeSheets() { $('sAdjust').classList.remove('on'); $('sShare').classList.remove('on'); }
  $('vBack').onclick = () => { if (View.remote) { history.replaceState(null, '', location.pathname); renderHome(); } else location.hash = '#/'; };
  $('vFull').onclick = () => {
    const el = document.documentElement;
    if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else if (el.requestFullscreen) el.requestFullscreen(); else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  };
  $('pano').addEventListener('pointerdown', closeSheets);
  document.addEventListener('pointerdown', (e) => { if (e.target.id === 'pano') closeSheets(); });
  $('vAdjust').onclick = () => {
    const s = $('sAdjust'), on = !s.classList.contains('on'); closeSheets(); s.classList.toggle('on', on);
    const hasShots = View.rec && View.rec.shots && View.rec.shots.length;
    $('fovRange').parentElement && ($('fovRange').style.display = hasShots ? '' : 'none');
    $('fovRange').previousElementSibling.style.display = hasShots ? '' : 'none';
    $('sAdjust').querySelector('p').style.display = hasShots ? '' : 'none';
    if (hasShots) { $('fovRange').value = View.rec.fov || DEFAULT_FOV; $('fovVal').textContent = $('fovRange').value; }
  };
  $('vShare').onclick = () => { const s = $('sShare'), on = !s.classList.contains('on'); closeSheets(); s.classList.toggle('on', on); };
  $('vGyro').onclick = async () => {
    const b = $('vGyro'), on = !b.classList.contains('active');
    if (on && typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) {
      try { if (await DeviceOrientationEvent.requestPermission() !== 'granted') return; } catch (e) { return; }
    }
    b.classList.toggle('active', on); b.textContent = on ? '✋ Au doigt' : '📱 Mouvement';
    View.viewer.setGyro(on);
  };

  async function shotBitmaps() {
    if (!View.bitmaps) View.bitmaps = await Promise.all(View.rec.shots.map((s) => createImageBitmap(s.blob)));
    return View.bitmaps;
  }
  let restitchT = 0, restitching = false;
  async function restitch(final) {
    if (restitching) return; restitching = true;
    try {
      const bm = await shotBitmaps();
      const fov = +$('fovRange').value;
      const out = BubliStitch.stitch({ fovLong: fov, shots: View.rec.shots.map((s, i) => ({ q: s.q, img: bm[i] })) }, final ? PANO_W : 2048);
      View.viewer.setImage(out);
      if (final) {
        View.rec.fov = fov;
        View.rec.pano = await BubliStitch.addPanoXmp(await canvasBlob(out, 0.9), out.width, out.height);
        View.rec.thumb = await makeThumb(out);
        await DB.put(View.rec);
        localStorage.setItem('bubli.fov', fov); Cap.fov = fov;
      }
    } finally { restitching = false; }
  }
  $('fovRange').oninput = () => {
    $('fovVal').textContent = $('fovRange').value;
    clearTimeout(restitchT); restitchT = setTimeout(() => restitch(false), 60);
  };
  $('fovRange').onchange = () => { clearTimeout(restitchT); setTimeout(() => restitch(true), 120); };
  $('aRename').onclick = async () => {
    const n = prompt('Nom de la bulle', View.rec.name); if (!n) return;
    View.rec.name = n.trim(); $('vName').textContent = View.rec.name; await DB.put(View.rec);
  };
  $('aDelete').onclick = async () => {
    if (!confirm('Supprimer définitivement cette bulle ?')) return;
    await DB.del(View.rec.id); location.hash = '#/';
  };

  // ------------------------------------------------------------------ partage
  $('shJpg').onclick = () => download(View.rec.pano, slug(View.rec.name) + '-360.jpg');
  $('shNative').onclick = async () => {
    const f = new File([View.rec.pano], slug(View.rec.name) + '-360.jpg', { type: 'image/jpeg' });
    try { await navigator.share({ files: [f], title: View.rec.name }); } catch (e) { /* annulé */ }
  };
  $('shLink').onclick = async () => {
    try { await navigator.clipboard.writeText(location.href); toast('Lien copié'); } catch (e) { prompt('Lien de la bulle', location.href); }
  };
  $('shHtml').onclick = async () => {
    busy('Préparation de la page…');
    try {
      const js = await (await fetch('viewer.js')).text();
      const data = await blobToDataURL(View.rec.pano);
      download(new Blob([standaloneHtml(View.rec.name, data, js)], { type: 'text/html' }), slug(View.rec.name) + '.html');
    } catch (e) { console.error(e); toast('Échec de l\'export.'); }
    busy(false);
  };

  function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  function standaloneHtml(name, dataUrl, viewerJs) {
    return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
<title>${esc(name)} — bulle 360°</title>
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden;font:15px system-ui,sans-serif;color:#fff}
canvas{position:fixed;inset:0;width:100%;height:100%}
.t{position:fixed;left:14px;top:12px;background:#0009;padding:8px 14px;border-radius:999px;font-weight:600}
.h{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);background:#0009;padding:8px 14px;border-radius:999px;opacity:.85;transition:opacity 1s}
.b{position:fixed;right:14px;bottom:16px;color:#bfc6d6;font-size:13px;background:#0009;padding:6px 10px;border-radius:999px}</style>
</head><body><canvas id="c"></canvas><div class="t">${esc(name)}</div>
<div class="h" id="h">Faites glisser pour regarder autour · molette pour zoomer</div>
<div class="b">Bulle 360° · BubllIgor</div>
<script>${viewerJs.replace(/<\/script/gi, '<\\/script')}<\/script>
<script>
var v=new PanoViewer(document.getElementById('c'),{fov:80});
var i=new Image();i.onload=function(){v.setImage(i)};i.src=${JSON.stringify(dataUrl)};
document.getElementById('c').addEventListener('pointerdown',function(){document.getElementById('h').style.opacity=0});
<\/script></body></html>`;
  }

  // ------------------------------------------------------------------ navigation
  async function route() {
    const p = new URLSearchParams(location.search);
    const h = location.hash;
    if (h !== '#/capture') stopCamera();
    if (p.get('src') || p.get('b')) {
      const src = p.get('src') || ('bulles/' + p.get('b').replace(/[^a-z0-9_-]/gi, '') + '.jpg');
      return openRemote(src, p.get('n') || p.get('b'));
    }
    if (h === '#/capture') return startCapture();
    const m = h.match(/^#\/bulle\/(\w+)/);
    if (m) return openRecord(m[1]);
    if (View.viewer) { View.viewer.destroy(); View.viewer = null; }
    return renderHome();
  }
  window.addEventListener('hashchange', route);
  route();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  window.__bubli = { DB, Cap, View };
})();
