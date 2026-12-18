/* BubllIgor — visionneuse de photo 360° (équirectangulaire), WebGL2, sans dépendance.
   Utilisée dans l'appli et dans les pages autonomes exportées. */
(function (global) {
  'use strict';
  const VS = `#version 300 es
  in vec2 aPos; void main(){ gl_Position = vec4(aPos,0.0,1.0); }`;
  const FS = `#version 300 es
  precision highp float;
  uniform sampler2D uTex; uniform vec2 uRes; uniform float uYaw, uPitch, uTanHalf;
  out vec4 o;
  const float PI = 3.141592653589793;
  void main(){
    vec2 p = (gl_FragCoord.xy*2.0 - uRes)/uRes.y;
    vec3 d = normalize(vec3(p.x*uTanHalf, p.y*uTanHalf, -1.0));
    float cp = cos(uPitch), sp = sin(uPitch);
    d = vec3(d.x, d.y*cp - d.z*sp, d.y*sp + d.z*cp);
    vec3 w = vec3(d.x, -d.z, d.y);
    float cy = cos(uYaw), sy = sin(uYaw);
    w = vec3(w.x*cy + w.y*sy, -w.x*sy + w.y*cy, w.z);
    float lon = atan(w.x, w.y);
    float lat = asin(clamp(w.z, -1.0, 1.0));
    vec2 uv = vec2(lon/(2.0*PI) + 0.5, 0.5 - lat/PI);
    o = texture(uTex, uv);
  }`;

  function PanoViewer(canvas, opts) {
    opts = opts || {};
    this.canvas = canvas;
    this.yaw = opts.yaw || 0; this.pitch = opts.pitch || 0; this.fov = opts.fov || 80;
    this.minFov = 30; this.maxFov = 110;
    this.autoRotate = opts.autoRotate !== false;
    this.gyro = false; this._gyroQ = null;
    this._idleSince = performance.now();
    const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: !!opts.preserve });
    if (!gl) throw new Error('WebGL2 indisponible');
    this.gl = gl;
    const prog = link(gl, VS, FS); this.prog = prog;
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.u = {};
    ['uTex','uRes','uYaw','uPitch','uTanHalf'].forEach(n => this.u[n] = gl.getUniformLocation(prog, n));
    this.tex = gl.createTexture();
    this._bind();
    this._raf = 0; this._dirty = true; this._alive = true;
    const loop = (t) => { if (!this._alive) return; this._tick(t); this._raf = requestAnimationFrame(loop); };
    this._raf = requestAnimationFrame(loop);
  }

  PanoViewer.prototype.setImage = function (img) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    this.hasImage = true; this._dirty = true;
  };

  PanoViewer.prototype.destroy = function () {
    this._alive = false; cancelAnimationFrame(this._raf);
    this._unbind && this._unbind();
    const ext = this.gl.getExtension('WEBGL_lose_context'); ext && ext.loseContext();
  };

  PanoViewer.prototype.lookAt = function (yawDeg, pitchDeg, fov) {
    this.yaw = yawDeg; this.pitch = pitchDeg; if (fov) this.fov = fov; this._dirty = true;
  };

  PanoViewer.prototype.setGyro = function (on) {
    this.gyro = on; this._gyroQ = null; this._dirty = true;
  };

  PanoViewer.prototype._tick = function (t) {
    const dt = this._last ? Math.min(0.05, (t - this._last) / 1000) : 0; this._last = t;
    // inertie
    if (!this._dragging && (Math.abs(this._vx || 0) > 0.01 || Math.abs(this._vy || 0) > 0.01)) {
      this.yaw += this._vx * dt; this.pitch += this._vy * dt;
      const k = Math.pow(0.04, dt); this._vx *= k; this._vy *= k; this._dirty = true;
    }
    if (this.autoRotate && !this.gyro && !this._dragging && t - this._idleSince > 4000) {
      this.yaw += 4 * dt; this._dirty = true;
    }
    if (this.gyro && this._gyroQ) {
      const q = this._gyroQ;
      const f = qrot(q, [0, 0, -1]);
      this.yaw = Math.atan2(f[0], f[1]) * 180 / Math.PI;
      this.pitch = Math.asin(Math.max(-1, Math.min(1, f[2]))) * 180 / Math.PI;
      this._dirty = true;
    }
    this.pitch = Math.max(-89.9, Math.min(89.9, this.pitch));
    this.yaw = ((this.yaw % 360) + 540) % 360 - 180;
    this._resize();
    if (this._dirty && this.hasImage) { this._draw(); this._dirty = false; }
  };

  PanoViewer.prototype._resize = function () {
    const c = this.canvas, dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
    if (w && h && (c.width !== w || c.height !== h)) { c.width = w; c.height = h; this._dirty = true; }
  };

  PanoViewer.prototype._draw = function () {
    const gl = this.gl, u = this.u, c = this.canvas;
    gl.viewport(0, 0, c.width, c.height);
    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform1i(u.uTex, 0);
    gl.uniform2f(u.uRes, c.width, c.height);
    gl.uniform1f(u.uYaw, this.yaw * Math.PI / 180);
    gl.uniform1f(u.uPitch, this.pitch * Math.PI / 180);
    // fov = champ vertical
    gl.uniform1f(u.uTanHalf, Math.tan(this.fov * Math.PI / 360));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  PanoViewer.prototype._bind = function () {
    const c = this.canvas, self = this;
    const pointers = new Map();
    let lastX = 0, lastY = 0, lastT = 0, pinch0 = 0, fov0 = 0;
    const degPerPx = () => self.fov / c.clientHeight;
    function down(e) {
      c.setPointerCapture && c.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      self._dragging = true; self._idleSince = performance.now();
      self._vx = self._vy = 0;
      lastX = e.clientX; lastY = e.clientY; lastT = performance.now();
      if (pointers.size === 2) { const p = [...pointers.values()]; pinch0 = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y); fov0 = self.fov; }
      c.style.cursor = 'grabbing';
    }
    function move(e) {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const p = [...pointers.values()]; const d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
        if (pinch0) self.fov = Math.max(self.minFov, Math.min(self.maxFov, fov0 * pinch0 / d));
        self._dirty = true; return;
      }
      if (self.gyro) return;
      const now = performance.now(), dx = e.clientX - lastX, dy = e.clientY - lastY;
      const k = degPerPx();
      self.yaw -= dx * k; self.pitch += dy * k;
      const dtt = Math.max(1, now - lastT) / 1000;
      self._vx = -dx * k / dtt; self._vy = dy * k / dtt;
      lastX = e.clientX; lastY = e.clientY; lastT = now;
      self._idleSince = now; self._dirty = true;
    }
    function up(e) {
      pointers.delete(e.pointerId);
      if (pointers.size === 0) {
        self._dragging = false; self._idleSince = performance.now(); c.style.cursor = 'grab';
        if (performance.now() - lastT > 80) self._vx = self._vy = 0;
      }
      if (pointers.size < 2) pinch0 = 0;
    }
    function wheel(e) {
      e.preventDefault();
      self.fov = Math.max(self.minFov, Math.min(self.maxFov, self.fov * Math.exp(e.deltaY * 0.001)));
      self._idleSince = performance.now(); self._dirty = true;
    }
    function key(e) {
      const s = 5; let used = true;
      if (e.key === 'ArrowLeft') self.yaw -= s; else if (e.key === 'ArrowRight') self.yaw += s;
      else if (e.key === 'ArrowUp') self.pitch += s; else if (e.key === 'ArrowDown') self.pitch -= s;
      else if (e.key === '+' || e.key === '=') self.fov = Math.max(self.minFov, self.fov - 5);
      else if (e.key === '-') self.fov = Math.min(self.maxFov, self.fov + 5);
      else used = false;
      if (used) { e.preventDefault(); self._idleSince = performance.now(); self._dirty = true; }
    }
    function orient(e) {
      if (!self.gyro || e.alpha == null) return;
      const ang = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
      self._gyroQ = deviceQuat(e.alpha, e.beta, e.gamma, ang);
    }
    c.style.cursor = 'grab'; c.style.touchAction = 'none';
    c.addEventListener('pointerdown', down); c.addEventListener('pointermove', move);
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('keydown', key);
    window.addEventListener('deviceorientation', orient);
    this._unbind = () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('deviceorientation', orient);
    };
  };

  function qmul(a, b) {
    return [
      a[3]*b[0] + a[0]*b[3] + a[1]*b[2] - a[2]*b[1],
      a[3]*b[1] - a[0]*b[2] + a[1]*b[3] + a[2]*b[0],
      a[3]*b[2] + a[0]*b[1] - a[1]*b[0] + a[2]*b[3],
      a[3]*b[3] - a[0]*b[0] - a[1]*b[1] - a[2]*b[2]];
  }
  function qaxis(x, y, z, a) { const s = Math.sin(a / 2); return [x*s, y*s, z*s, Math.cos(a / 2)]; }
  function qrot(q, v) {
    const x = q[0], y = q[1], z = q[2], w = q[3];
    const tx = 2*(y*v[2] - z*v[1]), ty = 2*(z*v[0] - x*v[2]), tz = 2*(x*v[1] - y*v[0]);
    return [v[0] + w*tx + (y*tz - z*ty), v[1] + w*ty + (z*tx - x*tz), v[2] + w*tz + (x*ty - y*tx)];
  }
  function deviceQuat(alpha, beta, gamma, screenAngle) {
    const r = Math.PI / 180;
    let q = qmul(qmul(qaxis(0, 0, 1, alpha*r), qaxis(1, 0, 0, beta*r)), qaxis(0, 1, 0, gamma*r));
    return qmul(q, qaxis(0, 0, 1, -screenAngle*r));
  }
  function link(gl, vs, fs) {
    const p = gl.createProgram();
    [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].forEach(([t, src]) => {
      const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    });
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }

  PanoViewer.math = { qmul, qaxis, qrot, deviceQuat, link };
  global.PanoViewer = PanoViewer;
})(typeof window !== 'undefined' ? window : this);
