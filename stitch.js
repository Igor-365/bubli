/* BubllIgor — assemblage des photos en une image 360° équirectangulaire (WebGL2).
   Chaque photo est connue par son orientation (quaternion monde, X est, Y nord, Z haut)
   et le champ de vision de l'appareil. On projette toutes les photos sur la sphère
   et on les fond entre elles avec un poids qui favorise le centre de chaque photo. */
(function (global) {
  'use strict';
  const MAX = 64;
  const VS = `#version 300 es
  in vec2 aPos; void main(){ gl_Position = vec4(aPos,0.0,1.0); }`;
  const FS = `#version 300 es
  precision highp float;
  precision highp sampler2DArray;
  uniform sampler2DArray uShots;
  uniform vec4 uQ[${MAX}];
  uniform int uN;
  uniform vec2 uTan;      // tan(demi-champ) horizontal, vertical
  uniform vec2 uOut;      // taille de sortie
  out vec4 o;
  const float PI = 3.141592653589793;
  vec3 qrot(vec4 q, vec3 v){ vec3 t = 2.0*cross(q.xyz, v); return v + q.w*t + cross(q.xyz, t); }
  void main(){
    vec2 uv = vec2(gl_FragCoord.x/uOut.x, 1.0 - gl_FragCoord.y/uOut.y);
    float lon = (uv.x - 0.5)*2.0*PI, lat = (0.5 - uv.y)*PI;
    vec3 w = vec3(cos(lat)*sin(lon), cos(lat)*cos(lon), sin(lat));
    vec3 acc = vec3(0.0); float sum = 0.0;
    for (int i = 0; i < ${MAX}; i++) {
      if (i >= uN) break;
      vec4 q = uQ[i];
      vec3 c = qrot(vec4(-q.xyz, q.w), w);
      if (c.z > -0.05) continue;
      vec2 p = vec2(c.x, c.y)/(-c.z)/uTan;
      vec2 e = 1.0 - abs(p);
      if (e.x <= 0.0 || e.y <= 0.0) continue;
      float wt = min(e.x, e.y);
      wt = wt*wt*wt + 1e-6;
      vec3 col = texture(uShots, vec3(p.x*0.5 + 0.5, 0.5 - p.y*0.5, float(i))).rgb;
      acc += col*wt; sum += wt;
    }
    if (sum > 0.0) { o = vec4(acc/sum, 1.0); return; }
    // zone non photographiée : dégradé doux
    float t = uv.y;
    vec3 sky = vec3(0.09, 0.11, 0.16), floorc = vec3(0.05, 0.05, 0.07);
    o = vec4(mix(sky, floorc, smoothstep(0.35, 0.75, t)), 1.0);
  }`;

  /**
   * @param {object} job { shots:[{q:[x,y,z,w], img: ImageBitmap|HTMLImageElement|Canvas}], fovLong (deg) }
   * @param {number} outW largeur de sortie (hauteur = outW/2)
   * @returns {HTMLCanvasElement}
   */
  function stitch(job, outW) {
    outW = outW || 4096;
    const outH = outW / 2;
    const shots = job.shots.slice(0, MAX);
    if (!shots.length) throw new Error('Aucune photo');
    const sw = shots[0].img.width, sh = shots[0].img.height;
    const tl = Math.tan(job.fovLong * Math.PI / 360);
    const tanW = sw >= sh ? tl : tl * sw / sh;
    const tanH = sh >= sw ? tl : tl * sh / sw;

    const canvas = document.createElement('canvas');
    canvas.width = outW; canvas.height = outH;
    const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false });
    if (!gl) throw new Error('WebGL2 indisponible');
    const prog = PanoViewer.math.link(gl, VS, FS);
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, sw, sh, shots.length);
    shots.forEach((s, i) => {
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, sw, sh, 1, gl.RGBA, gl.UNSIGNED_BYTE, s.img);
    });
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const q = new Float32Array(MAX * 4);
    shots.forEach((s, i) => q.set(s.q, i * 4));
    gl.uniform4fv(gl.getUniformLocation(prog, 'uQ'), q);
    gl.uniform1i(gl.getUniformLocation(prog, 'uN'), shots.length);
    gl.uniform2f(gl.getUniformLocation(prog, 'uTan'), tanW, tanH);
    gl.uniform2f(gl.getUniformLocation(prog, 'uOut'), outW, outH);
    gl.uniform1i(gl.getUniformLocation(prog, 'uShots'), 0);

    // rendu par bandes pour ne pas bloquer les GPU de téléphone
    gl.enable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, outW, outH);
    const band = 256;
    for (let y = 0; y < outH; y += band) {
      gl.scissor(0, y, outW, band);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.flush();
    }
    gl.finish();
    gl.deleteTexture(tex);
    return canvas;
  }

  /** Ajoute les métadonnées « photo sphérique » (XMP GPano) à un JPEG, reconnues par
   *  Facebook, Google Photos, etc. */
  async function addPanoXmp(blob, w, h) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    const xmp = '<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
      '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
      '<rdf:Description rdf:about="" xmlns:GPano="http://ns.google.com/photos/1.0/panorama/" ' +
      'GPano:ProjectionType="equirectangular" GPano:UsePanoramaViewer="True" ' +
      `GPano:CroppedAreaImageWidthPixels="${w}" GPano:CroppedAreaImageHeightPixels="${h}" ` +
      `GPano:FullPanoWidthPixels="${w}" GPano:FullPanoHeightPixels="${h}" ` +
      'GPano:CroppedAreaLeftPixels="0" GPano:CroppedAreaTopPixels="0"/>' +
      '</rdf:RDF></x:xmpmeta><?xpacket end="w"?>';
    const head = new TextEncoder().encode('http://ns.adobe.com/xap/1.0/\0');
    const body = new TextEncoder().encode(xmp);
    const len = 2 + head.length + body.length;
    const seg = new Uint8Array(2 + len);
    seg[0] = 0xFF; seg[1] = 0xE1; seg[2] = len >> 8; seg[3] = len & 255;
    seg.set(head, 4); seg.set(body, 4 + head.length);
    // insérer après SOI et l'éventuel segment APP0 (JFIF)
    let pos = 2;
    if (buf[2] === 0xFF && buf[3] === 0xE0) pos = 4 + ((buf[4] << 8) | buf[5]);
    const out = new Uint8Array(buf.length + seg.length);
    out.set(buf.subarray(0, pos), 0); out.set(seg, pos); out.set(buf.subarray(pos), pos + seg.length);
    return new Blob([out], { type: 'image/jpeg' });
  }

  global.BubliStitch = { stitch, addPanoXmp, MAX };
})(window);
