// Shared helper for the 3D slides (three.js r128).
// - No THREE (offline) or no WebGL -> the inline SVG fallback (.fb) simply stays visible.
// - Drag to orbit (damped), wheel to zoom; the render loop runs only while the slide is active.
// - Labels: elements .lb[data-at="x,y,z"] are pinned to scene points every frame.
// - Look: physically based materials, soft studio environment, soft shadows, ACES tone mapping.
//   Scene code keeps writing plain sRGB hex colours; they are converted to linear once after build().
window.Deck3D = (function () {
  // probe once and hand the probe context back — one probe per tile used to leave ~30 live contexts and the
  // browser (limit ≈16) then killed the oldest, which could be the visible scene (seen on mobile)
  let glOK = null;
  let webGL;
  function hasWebGL() {
    if (webGL !== undefined) return webGL;
    try {
      const c = document.createElement('canvas'), gl = c.getContext('webgl');
      webGL = !!gl;
      if (gl) { const ext = gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext(); }
    } catch (_) { webGL = false; }
    return webGL;
  }

  // Scenes register by name; every .view3d[data-scene=name] in the deck gets its own renderer,
  // created when its slide becomes active and released (context returned) shortly after it leaves,
  // so the deck never holds more than a couple of WebGL contexts however many 3D slides it has.
  function register(name, opts) {
    document.querySelectorAll('.view3d[data-scene="' + name + '"]').forEach(box => {
      const sec = box.closest('section');
      if (!sec || !window.THREE || !hasWebGL()) return;
      let live = null, timer = null;
      const sync = () => {
        clearTimeout(timer);
        if (sec.classList.contains('active')) { if (!live && (!opts.asset || (window.MeetingAssets && MeetingAssets.has(opts.asset)))) live = mount(sec, box, opts); }
        else if (live) timer = setTimeout(() => {   // wait out the slide transition before tearing down
          if (!sec.classList.contains('active') && live) { live.destroy(); live = null; }
        }, 900);
      };
      new MutationObserver(sync).observe(sec, { attributes: true, attributeFilter: ['class'] });
      sync();
      if (opts.asset && window.MeetingAssets) MeetingAssets.ready.then(sync);
    });
  }

  // quality tier, decided once: 'lo' (phone/tablet = coarse pointer + small screen, WebGL1, ?lowfx, DECK3D_HQ.post === false)
  // renders directly with 2048 shadows; 'hi' adds screen-space ambient occlusion and 4096 shadows.
  let tierC = null;
  function tier(renderer) {
    if (tierC) return tierC;
    const HQ = window.DECK3D_HQ || {};
    const small = !!(window.matchMedia && matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 900);
    tierC = small || !renderer.capabilities.isWebGL2 || !THREE.SSAOShader || /[?&]lowfx\b/.test(location.search) || HQ.post === false ? 'lo' : 'hi';
    return tierC;
  }

  // soft "studio" environment: sky dome (warm top, cool floor bounce) + key/fill/rim soft boxes, prefiltered for PBR reflections/ambient
  // dark XR theme (window.DECK3D_THEME = 'dark'): night-blue dome, cyan rim strips, rim-weighted lights, glow grid floor
  const DARK = () => window.DECK3D_THEME === 'dark';
  function studioEnv(renderer) {
    const es = new THREE.Scene(), dk = DARK();
    const g = new THREE.SphereGeometry(100, 48, 24), cols = [];
    const top = new THREE.Color(dk ? 0x3a5274 : 0xfffdf8), mid = new THREE.Color(dk ? 0x142238 : 0xc2ccda), bot = new THREE.Color(dk ? 0x04070d : 0x7d8aa0);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) / 100;                       // -1 … 1
      const c = y > 0 ? mid.clone().lerp(top, Math.pow(y, 0.6)) : mid.clone().lerp(bot, Math.pow(-y, 0.5));
      cols.push(c.r, c.g, c.b);
    }
    g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    es.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
    const box = (w, h, x, y, z, k, tint) => {
      const c = new THREE.Color(tint || 0xffffff).multiplyScalar(k);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide }));
      m.position.set(x, y, z); m.lookAt(0, 0, 0); es.add(m);
    };
    if (dk) {
      box(60, 40, 30, 70, 40, 1.5, 0xe8f2ff);    // key: cool white, softer
      box(120, 8, -10, 40, -80, 2.4, 0x58d0ff);  // cyan rim strip behind
      box(8, 90, -85, 20, 10, 1.4, 0x3d8bff);    // blue side strip
      box(8, 90, 85, 20, -10, 1.0, 0x00b7ff);
    } else {
      box(60, 40, 30, 70, 40, 2.6, 0xfff3e2);      // key soft box, above-front (warm)
      box(50, 30, -70, 30, -30, 1.1, 0xe6eeff);    // fill, left (cool)
      box(120, 10, -10, 45, -80, 1.8);             // rim strip, behind — edge highlights on rounded parts
      box(30, 30, 0, 95, 0, 0.6);                  // overhead (weak: diffuse irradiance would wash out cast shadows)
    }
    const pm = new THREE.PMREMGenerator(renderer);
    const rt = pm.fromScene(es, 0.04);
    pm.dispose();
    es.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    return rt;
  }

  // sRGB hex -> linear, once per material (scene code keeps writing ordinary hex colours)
  function linearize(m) {
    if (m.userData.lin) return;
    m.userData.lin = true;
    if (m.color) m.color.convertSRGBToLinear();
    if (m.emissive) m.emissive.convertSRGBToLinear();
  }
  // runtime colour change in sRGB hex, e.g. D.col(lamp.color, 0x38a169)
  function col(c, hex) { return c.setHex(hex).convertSRGBToLinear(); }

  // Screen-space ambient occlusion (hi tier). Beauty pass -> MSAA target (sRGB, tone-mapped as on screen);
  // normal+depth pass of opaque meshes; SSAOShader + SSAOBlurShader (3d/post-r128.js); composite to the canvas.
  // The composite also writes alpha, so contact shading under the models lands on the transparent slide background.
  function makeAO(renderer, scene, camera, W, H, dist) {
    const pr = renderer.getPixelRatio(), w = Math.round(W * pr), h = Math.round(H * pr);
    const as = pr > 1.25 ? 0.5 : 1, aw = Math.max(1, Math.round(w * as)), ah = Math.max(1, Math.round(h * as));
    const beauty = new THREE.WebGLMultisampleRenderTarget(w, h, { format: THREE.RGBAFormat });
    beauty.samples = 4; beauty.texture.encoding = THREE.sRGBEncoding;
    const depthTex = new THREE.DepthTexture(aw, ah); depthTex.type = THREE.FloatType;
    const nrm = new THREE.WebGLRenderTarget(aw, ah, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, format: THREE.RGBAFormat, depthTexture: depthTex });
    const aoRT = new THREE.WebGLRenderTarget(aw, ah, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, format: THREE.RGBAFormat });
    const blurRT = aoRT.clone();
    const nMat = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide }), nFlat = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide, flatShading: true });
    // seeded so captures are repeatable
    let sd = 7; const rnd = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
    const kernel = [];
    for (let i = 0; i < 32; i++) {
      const s = new THREE.Vector3(rnd() * 2 - 1, rnd() * 2 - 1, 0.35 + 0.65 * rnd()).normalize(), k = i / 32;   // kept off the tangent plane
      kernel.push(s.multiplyScalar(THREE.MathUtils.lerp(0.1, 1, k * k) * (0.2 + 0.8 * rnd())));
    }
    const nd = new Float32Array(16 * 4);
    for (let i = 0; i < 16; i++) { const a = rnd() * Math.PI * 2; nd.set([Math.cos(a), Math.sin(a), 0, 1], i * 4); }
    const noise = new THREE.DataTexture(nd, 4, 4, THREE.RGBAFormat, THREE.FloatType);
    noise.wrapS = noise.wrapT = THREE.RepeatWrapping; noise.needsUpdate = true;
    const shader = (S, defines) => new THREE.ShaderMaterial({ defines: Object.assign({}, S.defines, defines), uniforms: THREE.UniformsUtils.clone(S.uniforms), vertexShader: S.vertexShader, fragmentShader: S.fragmentShader, depthTest: false, depthWrite: false });
    const ssao = shader(THREE.SSAOShader), u = ssao.uniforms;
    u.tNormal.value = nrm.texture; u.tDepth.value = depthTex; u.tNoise.value = noise; u.kernel.value = kernel;
    u.resolution.value.set(aw, ah);
    const blur = shader(THREE.SSAOBlurShader);
    blur.uniforms.tDiffuse.value = aoRT.texture; blur.uniforms.resolution.value.set(aw, ah);
    const comp = new THREE.ShaderMaterial({
      uniforms: { tBeauty: { value: beauty.texture }, tAO: { value: blurRT.texture }, tDepth: { value: depthTex }, tNrm: { value: nrm.texture }, strength: { value: 0.85 }, dbg: { value: 0 }, near: { value: 1 }, far: { value: 1 }, fade: { value: 1 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: [
        '#include <packing>',
        'uniform sampler2D tBeauty, tAO, tDepth, tNrm; uniform float strength, dbg, near, far, fade; varying vec2 vUv;',
        'void main(){',
        '  vec4 b = texture2D(tBeauty, vUv);',
        '  float z = -perspectiveDepthToViewZ(texture2D(tDepth, vUv).x, near, far);',   // fade out on far floor (grazing-angle noise)
        '  float o = (1.0 - texture2D(tAO, vUv).r) * strength * (1.0 - smoothstep(fade, fade * 1.6, z));',
        '  o *= smoothstep(0.12, 0.35, unpackRGBToNormal(texture2D(tNrm, vUv).rgb).z);',   // and on surfaces seen edge-on
        '  if (dbg > 2.5) o = 0.0;',
        '  gl_FragColor = vec4(b.rgb * (1.0 - o), b.a + (1.0 - b.a) * o);',   // premultiplied, like the canvas
        '  if (dbg > 0.5 && dbg < 2.5) gl_FragColor = dbg > 1.5 ? vec4(texture2D(tNrm, vUv).rgb, 1.0) : vec4(vec3(1.0 - o), 1.0);',
        '}'].join('\n'),
      depthTest: false, depthWrite: false, blending: THREE.NoBlending
    });
    const quad = new THREE.FullScreenQuad(null), cc = new THREE.Color(), hidden = [], swapped = [];
    return {
      // dist(): current orbit distance (cm) -> kernel radius and the far-floor fade
      render() {
        renderer.setRenderTarget(beauty); renderer.clear(); renderer.render(scene, camera);
        // the AO pass uses its own tight near/far around the orbit distance: scenes keep near 1 / far 20000,
        // whose depth precision turns large floors into uniform grey noise. Clipped content just gets no AO.
        const d = dist(), r = Math.max(1.5, Math.min(30, d * 0.014)), n0 = camera.near, f0 = camera.far;
        camera.near = Math.max(n0, d * 0.08); camera.far = Math.max(camera.near * 2, Math.min(f0, d * 4)); camera.updateProjectionMatrix();
        const span = camera.far - camera.near, cu = comp.uniforms;
        cu.dbg.value = window.DECK3D_AODBG || 0;
        cu.near.value = camera.near; cu.far.value = camera.far; cu.fade.value = d * 1.6;
        u.kernelRadius.value = r; u.minDistance.value = r * 0.06 / span; u.maxDistance.value = r * 1.6 / span;
        u.cameraNear.value = camera.near; u.cameraFar.value = camera.far;
        u.cameraProjectionMatrix.value.copy(camera.projectionMatrix);
        u.cameraInverseProjectionMatrix.value.copy(camera.projectionMatrixInverse);
        // normal/depth: opaque meshes + the contact-shadow ground; no lines, points, glass
        // (CAD meshes without a normal attribute get the flat-shaded variant)
        scene.traverseVisible(o => {
          if (!o.material) return;
          if (o.isMesh && (o.userData.aoKeep || ![].concat(o.material).some(m => m.transparent || !m.depthWrite || !m.visible))) {
            swapped.push(o, o.material); o.material = o.geometry.attributes.normal ? nMat : nFlat;
          } else hidden.push(o);
        });
        hidden.forEach(o => { o.visible = false; });
        const ca = renderer.getClearAlpha(), su = renderer.shadowMap.autoUpdate;
        renderer.getClearColor(cc); renderer.setClearColor(0x7777ff, 1); renderer.shadowMap.autoUpdate = false;
        renderer.setRenderTarget(nrm); renderer.clear(); renderer.render(scene, camera);
        camera.near = n0; camera.far = f0; camera.updateProjectionMatrix();
        renderer.shadowMap.autoUpdate = su; renderer.setClearColor(cc, ca);
        hidden.forEach(o => { o.visible = true; }); hidden.length = 0;
        for (let i = 0; i < swapped.length; i += 2) swapped[i].material = swapped[i + 1];
        swapped.length = 0;
        quad.material = ssao; renderer.setRenderTarget(aoRT); quad.render(renderer);
        quad.material = blur; renderer.setRenderTarget(blurRT); quad.render(renderer);
        quad.material = comp; renderer.setRenderTarget(null); renderer.clear(); quad.render(renderer);
      },
      dispose() { [beauty, nrm, aoRT, blurRT].forEach(t => t.dispose()); [depthTex, noise].forEach(t => t.dispose()); [nMat, nFlat, ssao, blur, comp].forEach(m => m.dispose()); quad.dispose(); }
    };
  }

  function isFlat(o) { return o.geometry && /Plane|Circle/.test(o.geometry.type); }
  function shown(o) { for (; o; o = o.parent) if (!o.visible) return false; return true; }

  function mount(sec, box, opts) {
    // per-box camera override, e.g. data-view='{"dist":900,"target":[0,0,0]}'
    if (box.dataset.view) opts = Object.assign({}, opts, JSON.parse(box.dataset.view));
    try {
      let W = box.clientWidth, H = box.clientHeight;
      const nativeAspect = W / H; let fitScale = 1;
      // render mode (tools/render3d.mjs): window.DECK3D_HQ = {pr, shadow} raises pixel ratio + shadow map;
      // window.DECK3D_CLOCK (seconds, number) freezes animation time so captures are deterministic.
      const HQ = window.DECK3D_HQ || null;
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      renderer.setPixelRatio(HQ && HQ.pr ? HQ.pr : Math.min(2, (window.devicePixelRatio || 1) * Math.max(1, window.innerWidth / 1600)));
      renderer.setSize(W, H, false);
      renderer.outputEncoding = THREE.sRGBEncoding;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = opts.exposure || 0.92;
      renderer.shadowMap.enabled = opts.shadows !== false;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.physicallyCorrectLights = false;
      const TIER = tier(renderer);

      const scene = new THREE.Scene();
      const envRT = studioEnv(renderer);
      scene.environment = envRT.texture;
      const camera = new THREE.PerspectiveCamera(opts.fov || 35, W / H, opts.near || 1, opts.far || 20000);
      if (opts.fog) scene.fog = new THREE.Fog(opts.fog[0], opts.fog[1], opts.fog[2]);
      const dk = DARK();
      scene.add(new THREE.HemisphereLight(dk ? 0x9fc8ff : 0xffffff, dk ? 0x05080f : 0x8f9db3, dk ? 0.18 : 0.08));
      const key = new THREE.DirectionalLight(dk ? 0xeaf3ff : 0xfff4e6, dk ? 1.2 : 1.45);
      const fill = new THREE.DirectionalLight(dk ? 0x6f9cff : 0xdfe9ff, dk ? 0.3 : 0.22);
      const rim = new THREE.DirectionalLight(dk ? 0x6fdcff : 0xffffff, dk ? 1.25 : 0.4);
      scene.add(key, key.target, fill, rim);

      const target = new THREE.Vector3().fromArray(opts.target || [0, 0, 0]), tgoal = target.clone();
      const dflt = (v, d) => (v === undefined ? d : v);
      const home = { yaw: dflt(opts.yaw, 0.8), pitch: dflt(opts.pitch, 0.45), dist: dflt(opts.dist, 600) };
      const goal = Object.assign({}, home), cur = Object.assign({}, home);
      // ctl.goTo({yaw, pitch, dist, target}) glides the camera there (scenes with mode tabs); it also becomes the double-click home
      // ---- panel fit: a world box [[x0,y0,z0],[x1,y1,z1]] (cm) is framed to fill the tile at a given yaw/pitch.
      // Distance and target are solved against the real tile aspect, and solved again on resize / expand,
      // so wide strips, tall tiles and the enlarged view all keep the subject large and uncut.
      const fitCam = new THREE.PerspectiveCamera();
      function fitView(fb, yaw, pitch, fill) {
        const B = new THREE.Box3(new THREE.Vector3().fromArray(fb[0]), new THREE.Vector3().fromArray(fb[1]));
        const P = [], v = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3();
        for (let i = 0; i < 8; i++) P.push(new THREE.Vector3(i & 1 ? B.max.x : B.min.x, i & 2 ? B.max.y : B.min.y, i & 4 ? B.max.z : B.min.z));
        fill = fill || (opts.fit && opts.fit.fill) || 0.9;
        const pad = (opts.fit && opts.fit.pad) || [0, 0, 0, 0];   // extra px reserved [top, right, bottom, left]
        const rd = box.querySelector('.readout');
        const bot = (rd ? 34 : 8) + pad[2], top = 8 + pad[0];
        const AX0 = (-1 + 2 * (8 + pad[3]) / W) * fill, AX1 = (1 - 2 * (8 + pad[1]) / W) * fill;
        const AY0 = (-1 + 2 * bot / H) * fill, AY1 = (1 - 2 * top / H) * fill;
        const tanV = Math.tan(camera.fov * Math.PI / 360), tanH = tanV * W / H;
        fitCam.fov = camera.fov; fitCam.aspect = W / H; fitCam.near = 0.01; fitCam.far = 1e7; fitCam.updateProjectionMatrix();
        const tg = B.getCenter(new THREE.Vector3());
        let d = B.getSize(new THREE.Vector3()).length() / Math.min(tanV, tanH);
        for (let it = 0; it < 10; it++) {
          fitCam.position.set(tg.x + d * Math.cos(pitch) * Math.sin(yaw), tg.y + d * Math.sin(pitch), tg.z + d * Math.cos(pitch) * Math.cos(yaw));
          fitCam.lookAt(tg); fitCam.updateMatrixWorld();
          let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
          P.forEach(p => { v.copy(p).project(fitCam); x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); });
          right.setFromMatrixColumn(fitCam.matrixWorld, 0); up.setFromMatrixColumn(fitCam.matrixWorld, 1);
          tg.addScaledVector(right, ((x0 + x1) / 2 - (AX0 + AX1) / 2) * tanH * d)
            .addScaledVector(up, ((y0 + y1) / 2 - (AY0 + AY1) / 2) * tanV * d);
          d *= Math.max((x1 - x0) / (AX1 - AX0), (y1 - y0) / (AY1 - AY0));
        }
        return { dist: d, target: tg };
      }
      let curFit = null;                                    // {box, yaw, pitch, fill} currently framed
      const applyFit = (snapNow) => {
        if (!curFit) return;
        const f = fitView(curFit.box, curFit.yaw, curFit.pitch, curFit.fill);
        home.yaw = goal.yaw = curFit.yaw; home.pitch = goal.pitch = curFit.pitch; home.dist = goal.dist = f.dist;
        tgoal.copy(f.target); homeTarget = f.target.clone();
        if (snapNow) { cur.yaw = goal.yaw; cur.pitch = goal.pitch; cur.dist = goal.dist; target.copy(tgoal); }
      };
      const ctl = {
        // goTo({yaw, pitch, dist, target}) or goTo({yaw, pitch, box, fill}) — glides there; it also becomes the home view
        goTo(v) {
          if (box.__lockCam) return;                       // promo drives the camera itself
          if (v.box) { curFit = { box: v.box, yaw: dflt(v.yaw, home.yaw), pitch: dflt(v.pitch, home.pitch), fill: v.fill }; applyFit(clock && clock.paused); return; }
          curFit = null;
          ['yaw', 'pitch', 'dist'].forEach(k => { if (v[k] !== undefined) home[k] = goal[k] = v[k] * (k === 'dist' ? fitScale : 1); });
          if (v.target) tgoal.fromArray(v.target);
          homeTarget = tgoal.clone();
        }
      };
      let homeTarget = target.clone();
      let clock = null;

      const api = opts.build(scene, THREE, box, camera, ctl) || {};
      if (!curFit && opts.fit && opts.fit.box) curFit = { box: opts.fit.box, yaw: home.yaw, pitch: home.pitch, fill: opts.fit.fill };
      applyFit(true);

      // after build: linear colours, shadow flags, light rig + contact-shadow ground fitted to the content
      const bb = new THREE.Box3(), tmp = new THREE.Box3(), envK = dflt(opts.env, 1);
      scene.traverse(o => {
        if (o.material) [].concat(o.material).forEach(m => {
          linearize(m);
          // env reflections/ambient up once per material (kit/GLB materials may be shared between scenes)
          if (m.envMapIntensity !== undefined && !m.userData.envK) { m.userData.envK = true; m.envMapIntensity *= envK; }
        });
        if (!o.isMesh) return;
        const opaque = [].concat(o.material).every(m => !m.transparent);
        o.castShadow = opaque && !isFlat(o) && !o.userData.noShadow;
        o.receiveShadow = !o.userData.noShadow;
        if (opaque && !isFlat(o)) { o.updateWorldMatrix(true, false); if (o.geometry) { o.geometry.computeBoundingBox(); tmp.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld); bb.union(tmp); } }
      });
      if (bb.isEmpty()) bb.set(new THREE.Vector3(-100, -100, -100), new THREE.Vector3(100, 100, 100));
      const c = bb.getCenter(new THREE.Vector3()), R = Math.max(40, bb.getSize(new THREE.Vector3()).length() / 2);
      const kd = new THREE.Vector3(0.45, 1, 0.55).normalize();
      key.position.copy(c).addScaledVector(kd, R * 2.2); key.target.position.copy(c);
      fill.position.copy(c).add(new THREE.Vector3(-1, 0.4, 0.3).multiplyScalar(R * 2));
      rim.position.copy(c).add(new THREE.Vector3(-0.2, 0.6, -1).multiplyScalar(R * 2));
      if (renderer.shadowMap.enabled) {
        key.castShadow = true;
        const sm = HQ && HQ.shadow ? HQ.shadow : (opts.shadowMap || (TIER === 'hi' ? 2048 : 1024));
        key.shadow.mapSize.set(Math.min(sm, renderer.capabilities.maxTextureSize), Math.min(sm, renderer.capabilities.maxTextureSize));
        const sc = key.shadow.camera;
        if (opts.shadowR) {                                         // shadowR: limit the shadow box on very large scenes
          const SR = opts.shadowR;
          sc.left = sc.bottom = -SR * 1.05; sc.right = sc.top = SR * 1.05; sc.near = R * 0.5; sc.far = R * 4;
          key.shadow.normalBias = R * 0.004;
        } else {
          // fit the content box as seen from the light (+ margin for parts that move during the loop)
          const lc = new THREE.OrthographicCamera(); lc.position.copy(key.position); lc.lookAt(c); lc.updateMatrixWorld();
          const lb = new THREE.Box3(), p = new THREE.Vector3(), m = R * 0.12;
          for (let i = 0; i < 8; i++) lb.expandByPoint(p.set(i & 1 ? bb.max.x : bb.min.x, i & 2 ? bb.max.y : bb.min.y, i & 4 ? bb.max.z : bb.min.z).applyMatrix4(lc.matrixWorldInverse));
          sc.left = lb.min.x - m; sc.right = lb.max.x + m; sc.bottom = lb.min.y - m; sc.top = lb.max.y + m;
          sc.near = Math.max(1, -lb.max.z - m); sc.far = -lb.min.z + m;
          key.shadow.normalBias = Math.max(sc.right - sc.left, sc.top - sc.bottom) / key.shadow.mapSize.x * 1.2;
        }
        sc.updateProjectionMatrix();
        key.shadow.bias = -0.0003; key.shadow.radius = 3;
      }
      if (opts.ground !== false && renderer.shadowMap.enabled) {
        const gr = new THREE.Mesh(new THREE.PlaneGeometry(R * 6, R * 6), new THREE.ShadowMaterial({ opacity: opts.groundShadow || 0.22 }));
        gr.rotation.x = -Math.PI / 2;
        gr.position.set(c.x, bb.min.y - 0.3, c.z);
        gr.receiveShadow = true; gr.userData.aoKeep = true;
        scene.add(gr);
      }
      if (dk && opts.grid !== false) {
        const gs = opts.gridStep || Math.pow(10, Math.round(Math.log10(R / 6)));
        const grid = new THREE.Mesh(new THREE.PlaneGeometry(R * 8, R * 8), glowGrid(gs, R * 3.2));
        grid.rotation.x = -Math.PI / 2;
        grid.position.set(c.x, bb.min.y - 0.6, c.z);
        grid.userData.noShadow = true; grid.renderOrder = -1;
        scene.add(grid);
      }
      let ao = null;
      if (TIER === 'hi' && opts.ao !== false) {
        try { ao = makeAO(renderer, scene, camera, W, H, () => cur.dist); }
        catch (e) { console.warn('3D AO disabled:', e); ao = null; }
      }
      const dropAO = () => { if (ao) { ao.dispose(); ao = null; renderer.setRenderTarget(null); } };

      let dragging = false, touched = false, px = 0, py = 0, vy = 0, vp = 0;

      const canvas = renderer.domElement;
      box.appendChild(canvas);
      box.classList.add('live');
      // Mouse/pen: drag = orbit. Touch: ONE finger is left to the deck (swipe = next/prev slide),
      // TWO fingers orbit (average movement) and pinch to zoom.
      const touches = new Map();
      let pinch0 = 0, dist0 = 0;
      const tAvg = () => { let x = 0, y = 0; touches.forEach(p => { x += p.x; y += p.y; }); return [x / touches.size, y / touches.size]; };
      const tSpan = () => { const a = [...touches.values()]; return a.length < 2 ? 0 : Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y); };
      const orbitBy = (x, y) => {
        vy = -(x - px) * 0.008; vp = (y - py) * 0.006;
        goal.yaw += vy;
        goal.pitch = Math.max(0.05, Math.min(1.45, goal.pitch + vp));
        px = x; py = y;
      };
      canvas.addEventListener('pointerdown', e => {
        if (e.pointerType === 'touch') {
          touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (touches.size === 2) { dragging = touched = userCam = true; vy = vp = 0; [px, py] = tAvg(); pinch0 = tSpan(); dist0 = goal.dist; }
          return;
        }
        dragging = touched = userCam = true; vy = vp = 0; px = e.clientX; py = e.clientY; canvas.setPointerCapture(e.pointerId);
      });
      const lift = e => { if (e.pointerType === 'touch') { touches.delete(e.pointerId); if (touches.size < 2) dragging = false; } else dragging = false; };
      canvas.addEventListener('pointerup', lift);
      canvas.addEventListener('pointercancel', lift);
      canvas.addEventListener('pointermove', e => {
        if (e.pointerType === 'touch') {
          if (!touches.has(e.pointerId)) return;
          touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (touches.size < 2 || !dragging) return;
          const [x, y] = tAvg(); orbitBy(x, y);
          const sp = tSpan(); if (pinch0 > 20 && sp > 0) goal.dist = Math.max(home.dist * 0.5, Math.min(home.dist * 1.8, dist0 * pinch0 / sp));
          return;
        }
        if (!dragging) return;
        orbitBy(e.clientX, e.clientY);
      });
      canvas.addEventListener('wheel', e => {
        e.preventDefault(); userCam = true;
        goal.dist = Math.max(home.dist * 0.5, Math.min(home.dist * 1.8, goal.dist * (e.deltaY > 0 ? 1.08 : 0.93)));
      }, { passive: false });
      canvas.addEventListener('dblclick', () => { Object.assign(goal, home); tgoal.copy(homeTarget); vy = vp = 0; touched = false; userCam = true; });

      // .lb[data-at="x,y,z"] pins to a scene point; .lb[data-obj="name"] follows api.anchors[name] (+ optional data-off="x,y,z")
      // order in the DOM list = priority (D.labels inserts in list order); data-ph="0 2" = shown only in those steps (box.dataset.ph)
      const anchors = api.anchors || {};
      const labels = [...box.querySelectorAll('.lb[data-at], .lb[data-obj]')].map(el => ({
        el, slot: -1,
        p: new THREE.Vector3().fromArray((el.dataset.at || el.dataset.off || '0,0,0').split(',').map(Number)),
        o: el.dataset.obj ? anchors[el.dataset.obj] : null,
        ph: el.dataset.ph ? el.dataset.ph.split(/\s+/) : null
      }));
      // leader lines + anchor dots (SVG under the labels)
      const SVGNS = 'http://www.w3.org/2000/svg', lead = document.createElementNS(SVGNS, 'svg');
      lead.setAttribute('class', 'lead3d'); box.appendChild(lead);
      labels.forEach(l => {
        const cls = (l.el.className.match(/\b(c|r|n|o|g)\b/) || ['', 'k'])[1];
        l.line = document.createElementNS(SVGNS, 'line'); l.dot = document.createElementNS(SVGNS, 'circle');
        l.line.setAttribute('class', 'ld ' + cls); l.dot.setAttribute('class', 'ld ' + cls); l.dot.setAttribute('r', '2.6');
        lead.appendChild(l.line); lead.appendChild(l.dot);
      });
      const v = new THREE.Vector3();
      let t0 = null, first = true, lastS = 0, ticked = false, userCam = false;
      clock = Deck3DLayout.clock();
      const disposeCallbacks = [];
      let raf = 0;

      // render hooks: box.__deck3d.preset(i) jumps (no glide) to opts.presets[i]; .orbit(dYaw) for turntables
      let snap = false;
      box.__deck3d = {
        presets: opts.presets || [],
        preset(i) {
          if (box.__lockCam) return false;                  // promo drives the camera (scenes' own flights call preset per frame)
          const p = (opts.presets || [])[i]; if (!p) return false;
          ['yaw', 'pitch', 'dist'].forEach(k => { if (p[k] !== undefined) goal[k] = cur[k] = p[k]; });
          if (p.target) { tgoal.fromArray(p.target); target.copy(tgoal); }
          touched = true; snap = true; return true;
        },
        orbit(dy) { goal.yaw = cur.yaw = cur.yaw + dy; touched = true; snap = true; },
        // promo/promo.html drives the camera frame by frame: snap to an exact view (no glide)
        set(v) {
          ['yaw', 'pitch', 'dist'].forEach(k => { if (v[k] !== undefined) goal[k] = cur[k] = v[k]; });
          if (v.target) { tgoal.fromArray(v.target); target.copy(tgoal); }
          if (v.fov && camera.fov !== v.fov) { camera.fov = v.fov; camera.updateProjectionMatrix(); }
          touched = true; snap = true;
        },
        home: Object.assign({}, home, { target: target.toArray(), fov: opts.fov || 35 }),
        renderer, scene, camera, tier: TIER,
        get post() { return !!ao; },
        get view() { return { yaw: cur.yaw, pitch: cur.pitch, dist: cur.dist, target: target.toArray() }; }
      };

      function draw(t) {
        const s = typeof box.__clock === 'number' ? box.__clock                      // per-tile clock (promo crossfades)
          : typeof window.DECK3D_CLOCK === 'number' ? window.DECK3D_CLOCK : Math.max(0, clock.time(t));   // rAF stamps can precede the start stamp
        lastS = s;
        if (snap) { first = true; snap = false; }
        // paused: scene time, auto sway, camera glides and inertia all hold; only the viewer's own input moves the view
        const hold = clock.paused && !userCam && !first;
        if (!hold) {
          if (opts.autoYaw && !touched) goal.yaw = home.yaw + opts.autoYaw * Math.sin(s * 0.25);
          if (!dragging && (vy || vp)) {          // inertia after release
            vy *= 0.9; vp *= 0.9;
            goal.yaw += vy; goal.pitch = Math.max(0.05, Math.min(1.45, goal.pitch + vp));
            if (Math.abs(vy) + Math.abs(vp) < 1e-4) vy = vp = 0;
          }
          const snapNow = first, k = snapNow ? 1 : 0.16;
          first = false;
          cur.yaw += (goal.yaw - cur.yaw) * k; cur.pitch += (goal.pitch - cur.pitch) * k; cur.dist += (goal.dist - cur.dist) * k;
          target.lerp(tgoal, snapNow ? 1 : k * 0.6);
        }
        HOLO_T.value = s;
        if (api.tick && (!clock.paused || !ticked)) { api.tick(s); ticked = true; }
        camera.position.set(
          target.x + cur.dist * Math.cos(cur.pitch) * Math.sin(cur.yaw),
          target.y + cur.dist * Math.sin(cur.pitch),
          target.z + cur.dist * Math.cos(cur.pitch) * Math.cos(cur.yaw));
        camera.lookAt(target);
        if (ao) { camera.updateMatrixWorld(); ao.render(); } else renderer.render(scene, camera);
        layoutLabels();
      }
      const obstacle = el => { if (!el || !el.offsetWidth || getComputedStyle(el).display === 'none') return null; return { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight }; };
      function layoutLabels() {
        if (!labels.length) return;
        const cand = [], vis = [], ph = box.dataset.ph;
        labels.forEach(l => {
          if (l.o) { l.o.updateWorldMatrix(true, false); v.copy(l.p).applyMatrix4(l.o.matrixWorld).project(camera); }
          else v.copy(l.p).project(camera);
          const phOn = !l.ph || (ph !== undefined && l.ph.includes(String(ph)));
          const on = phOn && v.z >= -1 && v.z <= 1 && Math.abs(v.x) < 1.02 && Math.abs(v.y) < 1.02 && (!l.o || shown(l.o)) && l.el.offsetWidth > 0;
          if (!on) { l.el.classList.add('off'); l.line.style.display = l.dot.style.display = 'none'; l.slot = -1; return; }
          cand.push({ ax: (v.x + 1) / 2 * W, ay: (1 - v.y) / 2 * H, w: l.el.offsetWidth, h: l.el.offsetHeight, prev: l.slot });
          vis.push(l);
        });
        const obs = [obstacle(box.querySelector('.readout')), obstacle(controls), obstacle(box.querySelector('.cap3')), obstacle(box.querySelector('.inset3d')), obstacle(box.querySelector('.mtools'))].filter(Boolean);
        Deck3DLayout.labels(cand, W, H, obs).forEach((p, i) => {
          const l = vis[i], el = l.el, a = cand[i];
          l.slot = p.slot;
          if (p.hidden) { el.classList.add('off'); l.line.style.display = l.dot.style.display = 'none'; return; }
          el.classList.remove('off');
          el.style.transform = 'none'; el.style.left = p.x + 'px'; el.style.top = p.y + 'px';
          const e = Deck3DLayout.edge(p, a.ax, a.ay), far = Math.hypot(e.x - a.ax, e.y - a.ay) > 3;
          l.line.style.display = far ? '' : 'none'; l.dot.style.display = '';
          if (far) { l.line.setAttribute('x1', a.ax); l.line.setAttribute('y1', a.ay); l.line.setAttribute('x2', e.x); l.line.setAttribute('y2', e.y); }
          l.dot.setAttribute('cx', a.ax); l.dot.setAttribute('cy', a.ay);
        });
      }

      // AO guard (interactive only): if the first ~2 s of visible frames average over 33 ms, fall back to direct rendering
      let alive = true, gT = 0, gN = 0, gLast = 0;
      function frame(t) {
        if (!alive) return;
        if (t0 === null) t0 = t;
        if (sec.classList.contains('active')) {
          draw(t);
          if (ao && !HQ && gN >= 0) {
            const dt = gLast ? t - gLast : 0; gLast = t;
            if (dt > 0 && dt < 500) { gT += dt; gN++; }
            if (gT > 2000) { if (gT / gN > 33) { dropAO(); console.info('3D AO off: ' + (gT / gN).toFixed(0) + ' ms/frame'); } gN = -1; }
          }
        } else gLast = 0;
        raf = requestAnimationFrame(frame);
      }
      // small icon controls (top-right): pause/play · reset view · enlarge/close
      const controls = document.createElement('div'); controls.className = 'view3d-controls';
      const ICON = {
        pause: '<svg viewBox="0 0 16 16"><rect x="4" y="3" width="3" height="10" rx="1"/><rect x="9" y="3" width="3" height="10" rx="1"/></svg>',
        play: '<svg viewBox="0 0 16 16"><path d="M5 3l8 5-8 5z"/></svg>',
        reset: '<svg viewBox="0 0 16 16" fill="none" stroke-width="1.8" stroke-linecap="round"><path d="M3.5 8a4.5 4.5 0 1 0 1.4-3.3"/><path d="M3.2 2.6v2.8h2.8"/></svg>',
        expand: '<svg viewBox="0 0 16 16" fill="none" stroke-width="1.8" stroke-linecap="round"><path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5l-4.5 4.5M2.5 13.5l4.5-4.5"/></svg>',
        close: '<svg viewBox="0 0 16 16" fill="none" stroke-width="2" stroke-linecap="round"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg>'
      };
      const addButton = (act, icon, title, handler) => {
        const b = document.createElement('button'); b.type = 'button'; b.dataset.act = act; b.title = title; b.setAttribute('aria-label', title);
        b.innerHTML = ICON[icon];
        b.addEventListener('click', e => { e.stopPropagation(); handler(b); });
        b.addEventListener('dblclick', e => e.stopPropagation());
        controls.appendChild(b); return b;
      };
      const pauseButton = addButton('pause', 'pause', '일시정지', b => {
        const t = performance.now();
        if (clock.paused) { clock.resume(t); userCam = false; b.innerHTML = ICON.pause; b.title = '일시정지'; }
        else { clock.pause(t); userCam = false; b.innerHTML = ICON.play; b.title = '재생'; }
        b.setAttribute('aria-label', b.title); b.setAttribute('aria-pressed', String(clock.paused)); box.classList.toggle('paused3d', clock.paused);
      });
      addButton('reset', 'reset', '시점 복귀', () => { Object.assign(goal, home); tgoal.copy(homeTarget); vy = vp = 0; touched = false; userCam = true; });
      let expanded = false, placeholder = null, expandButton;
      const resize = () => {
        if (!alive) return;
        W = box.clientWidth; H = box.clientHeight;
        if (W < 1 || H < 1) return;
        renderer.setSize(W, H, false); camera.aspect = W / H; camera.updateProjectionMatrix();
        if (curFit) applyFit(true);                         // re-solve the framing for the new tile shape
        else {                                              // keep the horizontal extent when the tile gets relatively taller
          const nextFit = Math.max(1, nativeAspect / (W / H)), ratio = nextFit / fitScale;
          home.dist *= ratio; goal.dist *= ratio; cur.dist *= ratio; fitScale = nextFit;
        }
        const had = !!ao; dropAO();
        if (had) { try { ao = makeAO(renderer, scene, camera, W, H, () => cur.dist); } catch (_) { ao = null; } }
        draw(performance.now());
      };
      const collapse = () => {
        if (!expanded) return; expanded = false; box.classList.remove('expanded3d');
        if (placeholder && placeholder.parentNode) placeholder.replaceWith(box); placeholder = null;
        expandButton.innerHTML = ICON.expand; expandButton.title = '크게 보기'; document.body.classList.remove('has-expanded3d'); resize();
      };
      expandButton = addButton('expand', 'expand', '크게 보기', () => {
        if (expanded) { collapse(); return; }
        placeholder = document.createComment('3d original position'); box.replaceWith(placeholder); document.body.appendChild(box);
        expanded = true; box.classList.add('expanded3d'); document.body.classList.add('has-expanded3d');
        expandButton.innerHTML = ICON.close; expandButton.title = '닫기'; resize();
      });
      const escape = e => { if (expanded && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); collapse(); } };
      document.addEventListener('keydown', escape, true); box.appendChild(controls);
      const ro = new ResizeObserver(resize); ro.observe(box);
      disposeCallbacks.push(() => { collapse(); ro.disconnect(); document.removeEventListener('keydown', escape, true); controls.remove(); lead.remove(); box.classList.remove('paused3d'); });
      // QA hooks: scene time, and whether the framed box is fully inside the view
      box.__deck3d.time = () => lastS;
      box.__deck3d.fitCheck = () => {
        if (!curFit) return null;
        const B = curFit.box, q = new THREE.Vector3(); let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
        for (let i = 0; i < 8; i++) { q.set(B[i & 1][0], B[(i >> 1) & 1][1], B[(i >> 2) & 1][2]).project(camera); x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
        return { x0: +x0.toFixed(3), x1: +x1.toFixed(3), y0: +y0.toFixed(3), y1: +y1.toFixed(3), inside: x0 >= -1.001 && x1 <= 1.001 && y0 >= -1.001 && y1 <= 1.001 };
      };
      clock.time(performance.now());
      draw(performance.now());
      raf = requestAnimationFrame(frame);
      return {
        destroy() {
          alive = false;
          cancelAnimationFrame(raf);
          disposeCallbacks.forEach(fn=>fn());
          delete box.__deck3d;
          if (api.dispose) api.dispose();
          scene.traverse(o => {
            if (o.geometry) o.geometry.dispose();
            if (o.material) [].concat(o.material).forEach(m => { Object.values(m).forEach(v=>{if(v && v.isTexture)v.dispose();}); m.dispose(); });
          });
          envRT.dispose();
          dropAO();
          renderer.dispose();
          renderer.forceContextLoss();
          canvas.remove();
          box.querySelectorAll('.lb[data-gen]').forEach(e => e.remove());
          box.classList.remove('live');
        }
      };
    } catch (err) {
      box.classList.remove('live');
      box.querySelectorAll('canvas').forEach(c => c.remove());
      console.warn('3D scene disabled:', err);
      return null;
    }
  }

  // --- shared props (units: cm, y up) --------------------------------
  // o: {opacity, emissive, side, rough, metal, flat}
  function mat(THREE, color, o) {
    o = o || {};
    const m = new THREE.MeshStandardMaterial({
      color: color, roughness: o.rough === undefined ? 0.55 : o.rough, metalness: o.metal === undefined ? 0.05 : o.metal,
      envMapIntensity: 0.45
    });
    if (o.opacity !== undefined) { m.transparent = true; m.opacity = o.opacity; m.depthWrite = false; }
    if (o.emissive) m.emissive = new THREE.Color(o.emissive);
    if (o.side) m.side = THREE.DoubleSide;
    return m;
  }
  function mesh(THREE, geo, m, x, y, z) {
    const o = new THREE.Mesh(geo, m);
    o.position.set(x || 0, y || 0, z || 0);
    return o;
  }

  // box with rounded edges (w × h × d, corner radius r), centred on the origin
  function rbox(THREE, w, h, d, r) {
    r = Math.min(r, w / 2 - 0.01, h / 2 - 0.01, d / 2 - 0.01);
    const b = r * 0.55, a = r - b;                 // part rounded in the profile, part by the bevel
    const x = w / 2 - b, y = h / 2 - b, sh = new THREE.Shape();
    sh.moveTo(-x + a, -y);
    sh.lineTo(x - a, -y); sh.quadraticCurveTo(x, -y, x, -y + a);
    sh.lineTo(x, y - a); sh.quadraticCurveTo(x, y, x - a, y);
    sh.lineTo(-x + a, y); sh.quadraticCurveTo(-x, y, -x, y - a);
    sh.lineTo(-x, -y + a); sh.quadraticCurveTo(-x, -y, -x + a, -y);
    const g = new THREE.ExtrudeGeometry(sh, { depth: Math.max(0.01, d - 2 * b), bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 4, curveSegments: 6 });
    g.translate(0, 0, -(d - 2 * b) / 2);
    g.computeVertexNormals();
    return g;
  }

  // thin dark outlines on every mesh under obj (technical-drawing look; keeps pale parts readable)
  function outline(THREE, obj, color) {
    const lm = new THREE.LineBasicMaterial({ color: color || 0x6b7a90, transparent: true, opacity: 0.4 });
    const ms = [];
    obj.traverse(o => { if (o.isMesh) ms.push(o); });
    ms.forEach(m => m.add(new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 30), lm)));
    return obj;
  }

  // LINAC with isocenter at origin; couch axis = z (patient head toward -z, the gantry).
  // Returns {root, gantry}; gantry rotates about z.
  function linac(THREE, floorY) {
    const root = new THREE.Group();
    const white = mat(THREE, 0xe4e9f0, { rough: 0.35 }), grey = mat(THREE, 0xa3afc0, { rough: 0.45 }),
      navy = mat(THREE, 0x1e3a8a, { rough: 0.4 }), dk = mat(THREE, 0x3d4756, { rough: 0.5, metal: 0.3 }),
      carbon = mat(THREE, 0x2d3440, { rough: 0.6 }), steel = mat(THREE, 0x9aa5b4, { rough: 0.3, metal: 0.6 });
    // stand (rounded housing) + base plinth
    const standH = 95 - floorY;
    root.add(mesh(THREE, rbox(THREE, 150, standH, 50, 10), white, 0, floorY + standH / 2, -175));
    root.add(mesh(THREE, rbox(THREE, 170, 8, 70, 3), grey, 0, floorY + 4, -175));
    // rotating drum face + trim ring
    const drum = mesh(THREE, new THREE.CylinderGeometry(78, 78, 26, 72), grey, 0, 0, -140);
    drum.rotation.x = Math.PI / 2;
    root.add(drum);
    const trim = mesh(THREE, new THREE.TorusGeometry(78, 2.2, 12, 96), navy, 0, 0, -127);
    root.add(trim);
    const gantry = new THREE.Group();
    gantry.add(mesh(THREE, rbox(THREE, 58, 26, 140, 9), white, 0, 108, -62));             // arm
    gantry.add(mesh(THREE, rbox(THREE, 62, 34, 54, 10), white, 0, 92, 0));                // head housing
    gantry.add(mesh(THREE, rbox(THREE, 64, 5, 56, 2.2), navy, 0, 110.5, 0));              // accent band
    gantry.add(mesh(THREE, new THREE.CylinderGeometry(15, 19, 14, 48), dk, 0, 70, 0));     // collimator
    gantry.add(mesh(THREE, new THREE.CylinderGeometry(11, 11, 1.2, 40), mat(THREE, 0x0b1220, { rough: 0.15, metal: 0.4 }), 0, 62.6, 0));
    // EPID panel opposite the head
    gantry.add(mesh(THREE, rbox(THREE, 44, 4, 44, 2), dk, 0, -78, 0));
    gantry.add(mesh(THREE, rbox(THREE, 8, 40, 8, 2), grey, 0, -60, -32));
    root.add(gantry);
    // couch: carbon top on a telescopic column and base
    root.add(mesh(THREE, rbox(THREE, 52, 6, 240, 3), carbon, 0, -21, 45));
    root.add(mesh(THREE, rbox(THREE, 54, 2, 242, 1), steel, 0, -24.5, 45));
    const colH = -24 - floorY;
    root.add(mesh(THREE, rbox(THREE, 34, colH, 46, 6), grey, 0, floorY + colH / 2, 105));
    root.add(mesh(THREE, rbox(THREE, 80, 6, 90, 3), grey, 0, floorY + 3, 105));
    outline(THREE, root, 0x8492a6);
    return { root, gantry };
  }

  // smooth limb/torso: lathe profile [[radius, length], ...] along +z, elliptical section (sx, sy)
  function body(THREE, prof, m) {
    const g = new THREE.LatheGeometry(prof.map(p => new THREE.Vector2(p[0], p[1])), 40);
    g.rotateX(Math.PI / 2);                         // lathe axis y -> z
    g.computeVertexNormals();
    return new THREE.Mesh(g, m);
  }

  // Patient lying supine on the couch, chest roughly at the isocenter. Returns group (+ .chest mesh).
  // .chest.scale.y = 12 is the rest thickness (scenes animate it for breathing).
  function patient(THREE, opacity) {
    const g = new THREE.Group();
    const skin = mat(THREE, 0xe7bf9f, Object.assign({ rough: 0.7 }, opacity === undefined ? {} : { opacity: opacity }));
    const gown = mat(THREE, 0xa9c7e8, Object.assign({ rough: 0.85 }, opacity === undefined ? {} : { opacity: opacity }));
    // torso: unit section, z = -36 (neck) .. 80 (hips)
    const torso = body(THREE, [[0.001, 0], [0.42, 1], [0.8, 5], [0.97, 14], [1, 30], [0.96, 52], [0.86, 70], [0.9, 88], [0.92, 102], [0.75, 112], [0.001, 116]], gown);
    torso.geometry.translate(0, 0, -58);
    torso.position.set(0, -6, 22);
    torso.scale.set(22, 12, 1);
    // legs (two), z = 76 .. 170
    const legP = [[0.001, 0], [0.85, 2], [1, 10], [0.9, 40], [0.62, 55], [0.66, 66], [0.5, 90], [0.001, 94]];
    const legs = [-1, 1].map(sx => { const l = body(THREE, legP, gown); l.position.set(sx * 9.5, -10, 76); l.scale.set(9, 7, 1); return l; });
    const feet = [-1, 1].map(sx => mesh(THREE, new THREE.SphereGeometry(1, 20, 14), skin, sx * 10, -2, 168));
    feet.forEach(f => f.scale.set(4.5, 8, 4));
    // arms along the sides, z = -28 .. 52
    const armP = [[0.001, 0], [0.9, 3], [1, 10], [0.8, 34], [0.7, 50], [0.6, 70], [0.001, 80]];
    const arms = [-1, 1].map(sx => { const a = body(THREE, armP, skin); a.position.set(sx * 27, -12, -28); a.scale.set(5.2, 5, 1); return a; });
    // neck + head
    const neck = mesh(THREE, new THREE.CylinderGeometry(5.5, 6.5, 12, 24), skin, 0, -8, -38);
    neck.rotation.x = Math.PI / 2;
    const head = mesh(THREE, new THREE.SphereGeometry(1, 36, 24), skin, 0, -6, -52);
    head.scale.set(9.5, 10, 11.5);
    g.add(torso, ...legs, ...feet, ...arms, neck, head);
    g.chest = torso;
    return g;
  }

  // arrow from `from` along unit `dir` (arrays), shaft + head, one material
  function arrow(THREE, from, dir, len, m, r) {
    r = r || 2;
    const g = new THREE.Group();
    const head = r * 4.5;
    g.add(mesh(THREE, new THREE.CylinderGeometry(r, r, len - head, 16), m, 0, (len - head) / 2, 0));
    g.add(mesh(THREE, new THREE.ConeGeometry(r * 2.6, head, 24), m, 0, len - head / 2, 0));
    g.position.fromArray(from);
    g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3().fromArray(dir).normalize());
    return g;
  }

  // vertical alpha ramp for view cones: opaque near the apex (uv.y = 1), fading toward the base
  let rampCanvas = null;
  function rampTex(THREE) {
    if (!rampCanvas) {
      rampCanvas = document.createElement('canvas');
      rampCanvas.width = 4; rampCanvas.height = 128;
      const x = rampCanvas.getContext('2d'), gr = x.createLinearGradient(0, 0, 0, 128);
      gr.addColorStop(0, '#fff'); gr.addColorStop(0.55, '#999'); gr.addColorStop(1, '#3a3a3a');
      x.fillStyle = gr; x.fillRect(0, 0, 4, 128);
    }
    return new THREE.CanvasTexture(rampCanvas);
  }

  // depth camera (housing, glass front, lens + IR emitter) + soft view cone aimed at `aim`
  function cam(THREE, pos, aim, coneColor, coneOpacity, spread) {
    const g = new THREE.Group();
    g.position.fromArray(pos);
    g.add(mesh(THREE, rbox(THREE, 26, 9, 12, 2.5), mat(THREE, 0x1a2b45, { rough: 0.35, metal: 0.3 })));
    g.add(mesh(THREE, rbox(THREE, 22, 6, 1, 0.4), mat(THREE, 0x05080f, { rough: 0.08, metal: 0.2 }), 0, 0, 6.2));
    const lens = mesh(THREE, new THREE.CylinderGeometry(2.6, 2.6, 2, 24), mat(THREE, 0x00b7ff, { emissive: 0x00648c, rough: 0.1 }), 4, 0, 6.8);
    lens.rotation.x = Math.PI / 2;
    const ir = mesh(THREE, new THREE.CylinderGeometry(1.4, 1.4, 1.6, 16), mat(THREE, 0x7a1f1f, { emissive: 0x3a0a0a, rough: 0.2 }), -6, 0, 6.8);
    ir.rotation.x = Math.PI / 2;
    g.add(lens, ir);
    const len = new THREE.Vector3().fromArray(aim).distanceTo(g.position) + 10;
    const cm = mat(THREE, coneColor, { opacity: Math.min(1, coneOpacity * 1.7), side: true, rough: 1 });
    cm.alphaMap = rampTex(THREE);
    cm.emissive = new THREE.Color(coneColor).multiplyScalar(0.35);
    const cone = mesh(THREE, new THREE.ConeGeometry(len * spread, len, 48, 1, true), cm, 0, 0, len / 2);
    cone.rotation.x = -Math.PI / 2;
    g.add(cone);
    // footprint ring at the far end
    const rp = [];
    for (let i = 0; i < 64; i++) { const a = i / 64 * Math.PI * 2; rp.push(new THREE.Vector3(Math.cos(a) * len * spread, Math.sin(a) * len * spread, len)); }
    const ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(rp),
      new THREE.LineBasicMaterial({ color: coneColor, transparent: true, opacity: Math.min(1, coneOpacity * 2.5) }));
    g.add(ring);
    g.lookAt(new THREE.Vector3().fromArray(aim));
    return g;
  }

  // ===== tracking, robot and anatomy props (units: cm, y up, "forward" = +z) =====

  const V3 = (THREE, a) => Array.isArray(a) ? new THREE.Vector3().fromArray(a) : a.clone();

  // RGB coordinate triad (x red, y green, z blue)
  function axes(THREE, len, r) {
    r = r || len * 0.035;
    const g = new THREE.Group();
    [[[1, 0, 0], 0xe5484d], [[0, 1, 0], 0x30a46c], [[0, 0, 1], 0x0091ff]].forEach(([d, c]) => {
      const a = arrow(THREE, [0, 0, 0], d, len, mat(THREE, c, { rough: 0.4 }), r);
      a.traverse(o => { o.userData.noShadow = true; });
      g.add(a);
    });
    return g;
  }

  // passive marker array: 4 retro-reflective spheres on a cross plate, in the local xy plane facing +z
  function marker4(THREE, s, plateColor) {
    s = s || 1;
    const g = new THREE.Group();
    const P = [[0, 0], [5.2, 1.6], [-3.6, 4.2], [1.2, -6]];
    const arm = mat(THREE, plateColor || 0x4a5568, { rough: 0.45, metal: 0.4 });
    const ball = mat(THREE, 0xf4f6f8, { rough: 0.22, metal: 0.05, emissive: 0x2a2a2a });
    g.add(mesh(THREE, new THREE.CylinderGeometry(1.1 * s, 1.1 * s, 0.8 * s, 20), arm).rotateX(Math.PI / 2));
    g.spheres = [];
    P.forEach(([x, y]) => {
      const L = Math.hypot(x, y) * s;
      if (L > 0) {
        const a = mesh(THREE, new THREE.CylinderGeometry(0.32 * s, 0.32 * s, L, 10), arm, x * s / 2, y * s / 2, 0);
        a.rotation.z = Math.atan2(y, x) - Math.PI / 2;
        g.add(a);
      }
      const b = mesh(THREE, new THREE.SphereGeometry(0.78 * s, 24, 16), ball, x * s, y * s, 0.6 * s);
      g.add(b); g.spheres.push(b);
    });
    return g;
  }

  // optical tracker bar: two lenses with IR LED rings (±21 cm), front = +z; optional floor stand at floorY
  function skadiCam(THREE, floorY, standX) {
    const root = new THREE.Group(), head = new THREE.Group();
    root.add(head);
    const body = mat(THREE, 0x2b313b, { rough: 0.4, metal: 0.35 }), glass = mat(THREE, 0x0a0f18, { rough: 0.08, metal: 0.3 });
    head.add(mesh(THREE, rbox(THREE, 54, 9, 11, 3), body));
    head.add(mesh(THREE, rbox(THREE, 12, 2.2, 0.6, 0.5), mat(THREE, 0x00b7ff, { emissive: 0x005577 }), 0, 0, 5.6));
    const lenses = [-21, 21].map(x => {
      const l = new THREE.Group(); l.position.set(x, 0, 5.6);
      l.add(mesh(THREE, new THREE.CylinderGeometry(2.6, 2.8, 2, 28), glass).rotateX(Math.PI / 2));
      const ring = mesh(THREE, new THREE.TorusGeometry(3.6, 0.55, 10, 36), mat(THREE, 0xc0392b, { emissive: 0x7a1010, rough: 0.3 }));
      l.add(ring);
      head.add(l);
      return l;
    });
    if (floorY !== undefined) {
      const steel = mat(THREE, 0x9aa5b4, { rough: 0.3, metal: 0.6 });
      const h = -floorY - 6;
      root.add(mesh(THREE, new THREE.CylinderGeometry(1.6, 1.6, h, 16), steel, standX || 0, -6 - h / 2, -2));
      for (let i = 0; i < 3; i++) {
        const a = i / 3 * Math.PI * 2, leg = mesh(THREE, new THREE.CylinderGeometry(1, 1, 40, 10), steel);
        leg.position.set((standX || 0) + Math.cos(a) * 14, floorY + 9, -2 + Math.sin(a) * 14);
        leg.rotation.set(Math.sin(a) * 0.75, 0, -Math.cos(a) * 0.75);
        root.add(leg);
      }
    }
    return { root, head, lenses };
  }

  // translucent view pyramid from the origin along +z (fov in degrees, vertical)
  function frustum(THREE, fov, aspect, len, color, opacity) {
    const t = Math.tan(fov * Math.PI / 360) * len, w = t * aspect;
    const P = [[0, 0, 0], [-w, -t, len], [w, -t, len], [w, t, len], [-w, t, len]].map(p => new THREE.Vector3().fromArray(p));
    const idx = [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1];
    const geo = new THREE.BufferGeometry().setFromPoints(idx.map(i => P[i]));
    geo.computeVertexNormals();
    const g = new THREE.Group();
    const fm = mat(THREE, color, { opacity: opacity === undefined ? 0.12 : opacity, side: true, rough: 1, emissive: color });
    g.add(new THREE.Mesh(geo, fm));
    const e = [0, 1, 0, 2, 0, 3, 0, 4, 1, 2, 2, 3, 3, 4, 4, 1].map(i => P[i]);
    g.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(e),
      new THREE.LineBasicMaterial({ color: color, transparent: true, opacity: Math.min(1, (opacity || 0.12) * 4) })));
    g.faceMat = fm;
    return g;
  }

  // dashed segment a→b; .set(a, b) moves it
  function dashLink(THREE, color, dash) {
    const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 1, 0)]);
    const l = new THREE.Line(geo, new THREE.LineDashedMaterial({ color: color, dashSize: dash || 3, gapSize: (dash || 3) * 0.7, transparent: true, opacity: 0.95 }));
    l.set = (a, b) => {
      const p = geo.attributes.position;
      p.setXYZ(0, a.x, a.y, a.z); p.setXYZ(1, b.x, b.y, b.z); p.needsUpdate = true;
      geo.computeBoundingSphere(); l.computeLineDistances();
    };
    l.frustumCulled = false;
    return l;
  }

  // n independent segments; .set(i, a, b)
  function segs(THREE, n, color, opacity) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3));
    const l = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: color, transparent: true, opacity: opacity === undefined ? 0.8 : opacity }));
    l.frustumCulled = false;
    l.set = (i, a, b) => { const p = geo.attributes.position; p.setXYZ(2 * i, a.x, a.y, a.z); p.setXYZ(2 * i + 1, b.x, b.y, b.z); p.needsUpdate = true; };
    return l;
  }

  // UR-style 6-axis arm on a base at the origin: yaw · pitch · pitch · pitch · pitch · roll.
  // .flange is the tool mount (tool axis = flange +y). .solve(points, iters) is damped least-squares CCD:
  // points = [{p: flange-local Vector3, t: world Vector3, w}] — two points on the tool axis pin position + direction.
  function arm6(THREE, o) {
    o = o || {};
    const white = mat(THREE, o.color || 0xdfe5ec, { rough: 0.35 }), cap = mat(THREE, o.cap || 0x5b6b82, { rough: 0.4, metal: 0.25 }),
      ring = mat(THREE, o.accent || 0x1e5aa8, { rough: 0.4 });
    const root = new THREE.Group();
    root.add(mesh(THREE, new THREE.CylinderGeometry(9, 10, 8, 40), cap, 0, 4, 0));
    const L = o.L || [9, 42, 39, 10, 9, 7];               // base→shoulder, upper, fore, w1, w2, w3
    const AX = [[0, 1, 0], [0, 0, 1], [0, 0, 1], [0, 0, 1], [1, 0, 0], [0, 1, 0]];
    const joints = [];
    let parent = root, y = 8;
    AX.forEach((ax, i) => {
      const j = new THREE.Group();
      j.position.set(0, i === 0 ? 8 : L[i - 1], 0);
      parent.add(j);
      const axis = new THREE.Vector3().fromArray(ax);
      // joint housing aligned with the axis
      const r = i < 3 ? 6.2 : 4.6, hous = mesh(THREE, new THREE.CylinderGeometry(r, r, r * 2.1, 32), white);
      if (ax[2]) hous.rotation.x = Math.PI / 2; else if (ax[0]) hous.rotation.z = Math.PI / 2;
      j.add(hous);
      const band = mesh(THREE, new THREE.CylinderGeometry(r * 1.01, r * 1.01, r * 0.35, 32), ring);
      band.rotation.copy(hous.rotation); j.add(band);
      // link to the next joint along +y
      if (L[i] > 0) j.add(mesh(THREE, new THREE.CylinderGeometry(i < 3 ? 4.3 : 3.4, i < 3 ? 4.3 : 3.4, L[i], 28), white, 0, L[i] / 2, 0));
      joints.push({ g: j, axis: axis, a: 0, min: -Math.PI * 1.9, max: Math.PI * 1.9 });
      parent = j;
    });
    const flange = new THREE.Group();
    flange.position.set(0, L[5], 0);
    flange.add(mesh(THREE, new THREE.CylinderGeometry(3.2, 3.2, 1.2, 28), cap, 0, 0.6, 0));
    parent.add(flange);

    function set(angles) {
      angles.forEach((a, i) => { joints[i].a = a; joints[i].g.quaternion.setFromAxisAngle(joints[i].axis, a); });
      root.updateMatrixWorld(true);
    }
    const o0 = new THREE.Vector3(), aw = new THREE.Vector3(), q = new THREE.Quaternion(), e = new THREE.Vector3(),
      u = new THREE.Vector3(), w = new THREE.Vector3(), c = new THREE.Vector3();
    // damped least squares on the stacked point errors: dq = Jᵀ (J Jᵀ + λ² I)⁻¹ e, column i = a_i × (p − o_i)
    const O = joints.map(() => new THREE.Vector3()), A = joints.map(() => new THREE.Vector3());
    function solve(pts, iters, damp) {
      const lam2 = Math.pow(damp === undefined ? 2 : damp * 2.5, 2), n = joints.length, m = pts.length * 3;
      for (let it = 0; it < (iters || 8); it++) {
        joints.forEach((J, i) => { J.g.getWorldPosition(O[i]); J.g.getWorldQuaternion(q); A[i].copy(J.axis).applyQuaternion(q).normalize(); });
        const Jm = [], E = [];
        pts.forEach(P => {
          const k = Math.sqrt(P.w === undefined ? 1 : P.w);
          e.copy(P.p); flange.localToWorld(e);
          w.copy(P.t).sub(e);
          E.push(w.x * k, w.y * k, w.z * k);
          const rows = [[], [], []];
          for (let i = 0; i < n; i++) { c.crossVectors(A[i], u.copy(e).sub(O[i])); rows[0].push(c.x * k); rows[1].push(c.y * k); rows[2].push(c.z * k); }
          Jm.push(...rows);
        });
        // M = J Jᵀ + λ² I  (m×m), solve M y = E by Gaussian elimination
        const M = [];
        for (let r = 0; r < m; r++) { M.push([]); for (let t = 0; t < m; t++) { let sum = r === t ? lam2 : 0; for (let i = 0; i < n; i++) sum += Jm[r][i] * Jm[t][i]; M[r].push(sum); } M[r].push(E[r]); }
        for (let col = 0; col < m; col++) {
          let piv = col; for (let r = col + 1; r < m; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
          const tmpRow = M[col]; M[col] = M[piv]; M[piv] = tmpRow;
          for (let r = 0; r < m; r++) { if (r === col) continue; const f = M[r][col] / M[col][col]; for (let t = col; t <= m; t++) M[r][t] -= f * M[col][t]; }
        }
        let big = 0;
        const dq = joints.map((J, i) => { let sum = 0; for (let r = 0; r < m; r++) sum += Jm[r][i] * M[r][m] / M[r][r]; big = Math.max(big, Math.abs(sum)); return sum; });
        const sc = big > 0.25 ? 0.25 / big : 1;            // limit the step so motion stays smooth
        joints.forEach((J, i) => { J.a = Math.max(J.min, Math.min(J.max, J.a + dq[i] * sc)); J.g.quaternion.setFromAxisAngle(J.axis, J.a); });
        root.updateMatrixWorld(true);
      }
    }
    // closed-form IK for this geometry: put the tool point `tipLen` along flange +y at world `T`, tool axis along world `d`.
    // yaw puts the wrist in the arm plane, a 2-link solve reaches the wrist, wrist pitch + out-of-plane tilt set the axis.
    // elbow: +1 / −1 picks the branch; returns false (and leaves the arm) if the point is out of reach.
    const iq = new THREE.Quaternion(), Tl = new THREE.Vector3(), dl = new THREE.Vector3(), W = new THREE.Vector3(),
      X = new THREE.Vector3(), Z = new THREE.Vector3(), U = new THREE.Vector3();
    function reach(T, d, tipLen, elbow) {
      root.updateMatrixWorld(true);
      Tl.copy(T); root.worldToLocal(Tl);
      root.getWorldQuaternion(iq); iq.invert();
      dl.copy(d).applyQuaternion(iq).normalize();
      W.copy(Tl).addScaledVector(dl, -((tipLen || 0) + L[5] + L[4]));          // j4 origin
      const r = Math.hypot(W.x, W.z);
      if (r < 1e-3) return false;
      const psi = Math.atan2(-W.z, W.x);
      X.set(Math.cos(psi), 0, -Math.sin(psi)); Z.set(Math.sin(psi), 0, Math.cos(psi));
      const sphi = Math.max(-1, Math.min(1, dl.dot(Z))), phi = Math.asin(sphi), cphi = Math.cos(phi);
      U.copy(dl).addScaledVector(Z, -sphi).divideScalar(Math.max(1e-6, cphi));   // in-plane wrist link direction
      const ux = U.dot(X), uy = U.y, Th3 = Math.atan2(-ux, uy);
      const px = W.dot(X) - ux * L[3], py = W.y - uy * L[3] - (8 + L[0]);       // j3 relative to the shoulder
      const l1 = L[1], l2 = L[2], D2 = px * px + py * py;
      const cz = (D2 - l1 * l1 - l2 * l2) / (2 * l1 * l2);
      if (cz > 1 || cz < -1) return false;
      const t2 = (elbow || 1) * Math.acos(cz);
      const t1 = Math.atan2(-px, py) - Math.atan2(l2 * Math.sin(t2), l1 + l2 * Math.cos(t2));
      set([psi, t1, t2, Th3 - t1 - t2, phi, joints[5].a]);
      return true;
    }
    set([0, 0, 0, 0, 0, 0]);
    return { root, joints, flange, set, solve, reach };
  }

  // stylised skull (≈18 cm long), face toward +z. .mandible pivots about x at the condyles (+angle opens the jaw)
  function skull(THREE, m) {
    m = m || {};
    const bone = m.bone || mat(THREE, 0xeee4cf, { rough: 0.6 }), dark = mat(THREE, 0x3a3f4a, { rough: 0.8 }),
      tooth = mat(THREE, 0xfbfaf4, { rough: 0.35 });
    const root = new THREE.Group();
    const cr = mesh(THREE, new THREE.SphereGeometry(1, 40, 28), bone, 0, 3, -1); cr.scale.set(7.3, 7.6, 9.3); root.add(cr);
    const face = mesh(THREE, new THREE.SphereGeometry(1, 32, 24), bone, 0, -2.6, 4.6); face.scale.set(5.4, 4.6, 4.4); root.add(face);
    [-1, 1].forEach(s => {
      const zy = mesh(THREE, new THREE.SphereGeometry(1, 20, 14), bone, s * 5.7, -1.6, 2.6); zy.scale.set(1.3, 1.2, 3.6); root.add(zy);
      const orb = mesh(THREE, new THREE.SphereGeometry(1, 20, 14), dark, s * 2.6, 0.3, 7.1); orb.scale.set(1.75, 1.45, 1.0); root.add(orb);
    });
    const nose = mesh(THREE, new THREE.SphereGeometry(1, 16, 12), dark, 0, -2.5, 8.6); nose.scale.set(0.9, 1.4, 0.45); root.add(nose);
    const arc = (y, zb, zf, xw) => new THREE.CatmullRomCurve3([[-xw, y, zb], [-xw * 0.85, y, (zb + zf) / 2], [-xw * 0.45, y, zf - 0.6], [0, y, zf], [xw * 0.45, y, zf - 0.6], [xw * 0.85, y, (zb + zf) / 2], [xw, y, zb]].map(p => new THREE.Vector3().fromArray(p)));
    root.add(new THREE.Mesh(new THREE.TubeGeometry(arc(-6.4, 2.2, 7.9, 3.7), 40, 0.6, 8), tooth));
    // mandible: rami + body as one tube, pivot at the condyles
    const mand = new THREE.Group(); mand.position.set(0, -3.2, -1.6); root.add(mand);
    const mp = [[-5.3, 0, 0], [-5.1, -3.8, 0.3], [-4.8, -6.4, 1.2], [-4.1, -7.5, 4.4], [-2.3, -8.1, 7.6], [0, -8.3, 8.7], [2.3, -8.1, 7.6], [4.1, -7.5, 4.4], [4.8, -6.4, 1.2], [5.1, -3.8, 0.3], [5.3, 0, 0]];
    mand.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(mp.map(p => new THREE.Vector3().fromArray(p))), 60, 1.0, 10), bone));
    [-1, 1].forEach(s => mand.add(mesh(THREE, new THREE.SphereGeometry(0.95, 16, 12), bone, s * 5.3, 0, 0)));
    const lt = arc(-3.0, 3.6, 9.3, 3.6); lt.points.forEach(p => { p.z -= 0.4; });
    mand.add(new THREE.Mesh(new THREE.TubeGeometry(lt, 40, 0.55, 8), tooth));
    return { root, mandible: mand };
  }

  // standing person (≈172 cm), feet at y=0, facing +z. gear: 'quest' | 'glasses' | 'hololens'
  function person(THREE, o) {
    o = o || {};
    const cloth = mat(THREE, o.color || 0x5f9ea0, { rough: 0.85 }), skin = mat(THREE, o.skin || 0xe7bf9f, { rough: 0.7 }),
      dk = mat(THREE, 0x2d3440, { rough: 0.5 });
    const root = new THREE.Group();
    [-1, 1].forEach(s => {
      root.add(mesh(THREE, new THREE.CylinderGeometry(6.2, 5.2, 80, 20), cloth, s * 8.5, 42, 0));
      root.add(mesh(THREE, rbox(THREE, 10, 6, 24, 2.5), dk, s * 8.5, 3, 4));
    });
    root.add(mesh(THREE, rbox(THREE, 36, 54, 22, 9), cloth, 0, 108, 0));
    root.add(mesh(THREE, new THREE.CylinderGeometry(5, 5.5, 10, 16), skin, 0, 139, 0));
    const head = new THREE.Group(); head.position.set(0, 155, 0); root.add(head);
    const hd = mesh(THREE, new THREE.SphereGeometry(10, 28, 20), skin); hd.scale.set(0.95, 1.12, 1.05); head.add(hd);
    if (o.cap !== false) { const c = mesh(THREE, new THREE.SphereGeometry(10.4, 24, 12, 0, Math.PI * 2, 0, Math.PI * 0.42), mat(THREE, o.capColor || o.color || 0x5f9ea0, { rough: 0.9 }), 0, 1.5, -0.5); c.scale.set(0.95, 1.12, 1.05); head.add(c); }
    const eye = new THREE.Object3D(); eye.position.set(0, 3, 10.5); head.add(eye);
    if (o.gear === 'quest') {
      head.add(mesh(THREE, rbox(THREE, 19, 10, 9, 3), mat(THREE, 0xf2f4f7, { rough: 0.4 }), 0, 2.5, 11.5));
      head.add(mesh(THREE, rbox(THREE, 17, 7, 0.6, 2), dk, 0, 2.5, 16.1));
      const st = mesh(THREE, new THREE.TorusGeometry(10.6, 0.9, 8, 40), dk, 0, 3, 0); st.rotation.x = Math.PI / 2; head.add(st);
    } else if (o.gear === 'glasses') {
      head.add(mesh(THREE, rbox(THREE, 16, 3.6, 1.4, 0.7), mat(THREE, 0x1b2230, { rough: 0.2, metal: 0.3 }), 0, 3, 11.2));
      [-1, 1].forEach(s => head.add(mesh(THREE, rbox(THREE, 0.8, 1.2, 11, 0.3), dk, s * 8, 3.3, 5.6)));
    } else if (o.gear === 'hololens') {
      head.add(mesh(THREE, rbox(THREE, 19, 7, 6, 2.5), mat(THREE, 0x1b2230, { rough: 0.1, metal: 0.4, opacity: 0.85 }), 0, 2.5, 11));
      const band = mesh(THREE, new THREE.TorusGeometry(10.8, 1.3, 8, 40), mat(THREE, 0x3d4756, { rough: 0.5 }), 0, 6.5, 0); band.rotation.x = Math.PI / 2 - 0.15; head.add(band);
    }
    function limb(x) {
      const sh = new THREE.Group(); sh.position.set(x, 131, 0);
      sh.add(mesh(THREE, new THREE.SphereGeometry(5.6, 16, 12), cloth));
      sh.add(mesh(THREE, new THREE.CylinderGeometry(4.8, 4.2, 28, 14), cloth, 0, -14, 0));
      const el = new THREE.Group(); el.position.set(0, -28, 0); sh.add(el);
      el.add(mesh(THREE, new THREE.CylinderGeometry(3.8, 3.2, 26, 14), skin, 0, -13, 0));
      const hand = new THREE.Object3D(); hand.position.set(0, -28, 0); el.add(hand);
      el.add(mesh(THREE, new THREE.SphereGeometry(3.6, 14, 10), skin, 0, -28, 0));
      root.add(sh);
      return { sh, el, hand };
    }
    return { root, head, eye, armL: limb(-22), armR: limb(22) };
  }

  // two-armed mobile humanoid (generic), facing +z. .cam = head stereo camera (+z), arms {sh, el, hand}
  function humanoid(THREE) {
    const wh = mat(THREE, 0xe9edf2, { rough: 0.35 }), dk = mat(THREE, 0x2d3440, { rough: 0.45, metal: 0.25 }),
      ac = mat(THREE, 0x1e5aa8, { rough: 0.4 }), glass = mat(THREE, 0x0a0f18, { rough: 0.08, metal: 0.3 });
    const root = new THREE.Group();
    root.add(mesh(THREE, rbox(THREE, 56, 22, 62, 8), wh, 0, 17, 0));
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sz]) => root.add(mesh(THREE, new THREE.CylinderGeometry(7, 7, 6, 24), dk, sx * 25, 7, sz * 20).rotateZ(Math.PI / 2)));
    root.add(mesh(THREE, rbox(THREE, 16, 58, 16, 4), dk, 0, 56, -4));
    root.add(mesh(THREE, rbox(THREE, 40, 42, 26, 7), wh, 0, 104, 0));
    root.add(mesh(THREE, rbox(THREE, 41, 4, 27, 1.5), ac, 0, 112, 0));
    const head = new THREE.Group(); head.position.set(0, 140, 2); root.add(head);
    head.add(mesh(THREE, new THREE.CylinderGeometry(3.5, 3.5, 10, 14), dk, 0, -9, 0));
    head.add(mesh(THREE, rbox(THREE, 24, 16, 18, 5), wh));
    head.add(mesh(THREE, rbox(THREE, 20, 7, 1, 2), glass, 0, 1, 9.1));
    [-5, 5].forEach(x => head.add(mesh(THREE, new THREE.CylinderGeometry(1.6, 1.6, 1, 16), mat(THREE, 0x00b7ff, { emissive: 0x00648c }), x, 1, 9.7).rotateX(Math.PI / 2)));
    const cam = new THREE.Object3D(); cam.position.set(0, 1, 10); head.add(cam);
    function limb(x) {
      const sh = new THREE.Group(); sh.position.set(x, 118, 0);
      sh.add(mesh(THREE, new THREE.SphereGeometry(6, 18, 12), dk));
      sh.add(mesh(THREE, new THREE.CylinderGeometry(4.2, 4.2, 28, 18), wh, 0, -14, 0));
      const el = new THREE.Group(); el.position.set(0, -28, 0); sh.add(el);
      el.add(mesh(THREE, new THREE.SphereGeometry(4.6, 16, 12), dk));
      el.add(mesh(THREE, new THREE.CylinderGeometry(3.6, 3.6, 24, 18), wh, 0, -12, 0));
      const hand = new THREE.Group(); hand.position.set(0, -26, 0); el.add(hand);
      hand.add(mesh(THREE, rbox(THREE, 7, 4, 5, 1.2), dk));
      [-1, 1].forEach(s => hand.add(mesh(THREE, rbox(THREE, 1.4, 7, 3, 0.5), dk, s * 2.6, -5, 0)));
      root.add(sh);
      return { sh, el, hand };
    }
    return { root, head, cam, armL: limb(-26), armR: limb(26) };
  }

  // operating table, top surface at y = topY (patient helper's couch level is topY - 3 below chest), length along z
  function orTable(THREE, floorY, topY, len) {
    len = len || 200;
    const g = new THREE.Group(), steel = mat(THREE, 0xa3afc0, { rough: 0.35, metal: 0.5 });
    g.add(mesh(THREE, rbox(THREE, 56, 8, 80, 3), steel, 0, floorY + 4, 0));
    const h = topY - 10 - floorY - 8;
    g.add(mesh(THREE, rbox(THREE, 26, h, 34, 4), steel, 0, floorY + 8 + h / 2, 0));
    g.add(mesh(THREE, rbox(THREE, 58, 4, len, 1.5), mat(THREE, 0x6b7a90, { rough: 0.4, metal: 0.3 }), 0, topY - 8, 0));
    g.add(mesh(THREE, rbox(THREE, 54, 6, len - 4, 2.5), mat(THREE, 0x2f4058, { rough: 0.8 }), 0, topY - 3, 0));
    return g;
  }

  // CT-like slice texture: dark field, bright bone ring, grey tissue
  function ctTex(THREE, kind) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const x = c.getContext('2d');
    x.fillStyle = '#05070a'; x.fillRect(0, 0, 128, 128);
    const ell = (cx, cy, rx, ry, fill, stroke, lw) => { x.beginPath(); x.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); if (fill) { x.fillStyle = fill; x.fill(); } if (stroke) { x.lineWidth = lw; x.strokeStyle = stroke; x.stroke(); } };
    if (kind === 'sag') { ell(60, 56, 44, 40, '#6b6f75', '#f2efe6', 5); ell(92, 92, 18, 14, '#7a7e84', '#f2efe6', 4); }
    else if (kind === 'cor') { ell(64, 58, 42, 44, '#6b6f75', '#f2efe6', 5); ell(46, 70, 9, 8, '#111', null); ell(82, 70, 9, 8, '#111', null); }
    else { ell(64, 64, 40, 48, '#6b6f75', '#f2efe6', 6); ell(64, 64, 22, 30, '#7d8187', null); }
    for (let i = 0; i < 600; i++) { x.fillStyle = 'rgba(255,255,255,' + (Math.random() * 0.06) + ')'; x.fillRect(Math.random() * 128, Math.random() * 128, 2, 2); }
    const t = new THREE.CanvasTexture(c);
    t.encoding = THREE.sRGBEncoding;
    return t;
  }

  // CT volume: cyan box edges + faint fill + three orthogonal slices (axial xz, coronal xy, sagittal yz)
  function ctVolume(THREE, w, h, d, opacity) {
    const g = new THREE.Group();
    g.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, d)), new THREE.LineBasicMaterial({ color: 0x00b7ff, transparent: true, opacity: 0.9 })));
    const fill = mesh(THREE, new THREE.BoxGeometry(w, h, d), mat(THREE, 0x00b7ff, { opacity: 0.06, rough: 1 }));
    g.add(fill);
    const op = opacity === undefined ? 0.8 : opacity;
    const sl = (geo, kind) => {
      const m = new THREE.MeshBasicMaterial({ map: ctTex(THREE, kind), transparent: true, opacity: op, side: THREE.DoubleSide, depthWrite: false });
      m.userData.lin = true;
      const p = new THREE.Mesh(geo, m); p.userData.noShadow = true; g.add(p); return p;
    };
    const ax = sl(new THREE.PlaneGeometry(w, d), 'ax'); ax.rotation.x = -Math.PI / 2;
    const co = sl(new THREE.PlaneGeometry(w, h), 'cor');
    const sa = sl(new THREE.PlaneGeometry(d, h), 'sag'); sa.rotation.y = Math.PI / 2;
    g.slices = [ax, co, sa];
    return g;
  }

  // point cloud from a Float32Array of xyz
  function cloud(THREE, pts, color, size) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    return new THREE.Points(geo, new THREE.PointsMaterial({ color: color, size: size || 1.5 }));
  }

  // set opacity of every material under obj (dimming); remembers the original
  // labels created from scene code (removed again when the scene is torn down):
  // list = [{t: 'html', c: 'c s', at: [x,y,z]} | {t, c, obj: 'anchorName', off: [x,y,z]}, mode: '1 3'?]
  function labels(box, list) {
    const gen = [];
    list.forEach(l => {
      const d = document.createElement('div');
      d.className = 'lb ' + (l.c || '');
      d.dataset.gen = '1';
      if (l.at) d.dataset.at = l.at.join(',');
      if (l.obj) d.dataset.obj = l.obj;
      if (l.off) d.dataset.off = l.off.join(',');
      if (l.mode) d.dataset.mode = l.mode;
      if (l.ph !== undefined) d.dataset.ph = String(l.ph);
      d.innerHTML = l.t;
      d.classList.add('off');
      gen.push(d);
    });
    // list order = layout priority: keep them in that order, before any hand-written labels
    gen.reverse().forEach(d => box.insertBefore(d, box.firstChild));
  }

  function fade(obj, k) {
    obj.traverse(o => {
      if (!o.material) return;
      [].concat(o.material).forEach(m => {
        if (m.userData.op0 === undefined) { m.userData.op0 = m.transparent ? m.opacity : 1; m.userData.tr0 = m.transparent; m.userData.dw0 = m.depthWrite; }
        const op = m.userData.op0 * k;
        m.transparent = m.userData.tr0 || k < 0.999;
        m.opacity = op;
        m.depthWrite = k < 0.999 ? false : m.userData.dw0;
      });
    });
  }

  // de-emphasise without transparency: colours drift toward a neutral grey and emissive dims (k = 1 normal, 0 fully muted).
  // Muted equipment stays solid, so it never stacks into washed-out ghosts; ghosts stay reserved for "concept" shapes.
  const MUTE_LT = { r: 0.56, g: 0.62, b: 0.7 };         // linear (≈ #c4cfdb)
  const MUTE_DK = { r: 0.035, g: 0.06, b: 0.1 };        // linear (≈ #344559), dark theme
  function mute(obj, k) {
    const MUTE = DARK() ? MUTE_DK : MUTE_LT;
    obj.traverse(o => {
      if (!o.material || o.isLine || o.isPoints) return;
      [].concat(o.material).forEach(m => {
        if (!m.color) return;
        if (!m.userData.c0) { m.userData.c0 = m.color.clone(); if (m.emissive) m.userData.e0 = m.emissive.clone(); }
        const c0 = m.userData.c0, u = 1 - k;
        m.color.setRGB(c0.r + (MUTE.r - c0.r) * u * 0.8, c0.g + (MUTE.g - c0.g) * u * 0.8, c0.b + (MUTE.b - c0.b) * u * 0.8);
        if (m.emissive && m.userData.e0) m.emissive.copy(m.userData.e0).multiplyScalar(k);
      });
    });
  }

  // floor grid that glows cyan and fades out radially (dark theme ground)
  function glowGrid(step, radius) {
    const m = new THREE.ShaderMaterial({
      uniforms: { gstep: { value: step }, rad: { value: radius }, col: { value: new THREE.Color(0x00b7ff).convertSRGBToLinear() } },
      vertexShader: 'varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: [
        'uniform float gstep, rad; uniform vec3 col; varying vec2 vP;',
        'float line(vec2 p, float s){ vec2 g = abs(fract(p / s - 0.5) - 0.5) / fwidth(p / s); return 1.0 - min(min(g.x, g.y), 1.0); }',
        'void main(){',
        '  float a = line(vP, gstep) * 0.22 + line(vP, gstep * 5.0) * 0.38;',
        '  a *= 1.0 - smoothstep(rad * 0.25, rad, length(vP));',
        '  gl_FragColor = vec4(col * a, a);',
        '}'].join('\n'),
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, extensions: { derivatives: true }
    });
    m.userData.lin = true;
    return m;
  }

  // hologram material: fresnel edge glow + drifting scanlines, additive. Shared time uniform follows the scene clock.
  // D.holo(THREE, 0x00b7ff, {opacity, scan, rim}) — use for planned/virtual overlays (AR content, concept shapes).
  const HOLO_T = { value: 0 };
  function holo(THREE, color, o) {
    o = o || {};
    const m = new THREE.ShaderMaterial({
      uniforms: { t: HOLO_T, col: { value: new THREE.Color(color === undefined ? 0x00b7ff : color).convertSRGBToLinear() },
        op: { value: o.opacity === undefined ? 0.85 : o.opacity }, scan: { value: o.scan === undefined ? 1 : o.scan }, rimP: { value: o.rim || 2.2 },
        base: { value: o.base === undefined ? 0.12 : o.base } },
      vertexShader: 'varying vec3 vN, vV, vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - w.xyz); gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: [
        'uniform float t, op, scan, rimP, base; uniform vec3 col; varying vec3 vN, vV, vW;',
        'void main(){',
        '  float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), rimP);',
        '  float s = scan * (0.5 + 0.5 * sin(vW.y * 1.6 - t * 3.0)) * 0.18;',
        '  float a = (base + f * 0.9 + s) * op;',
        '  gl_FragColor = vec4(col * a, a);',
        '}'].join('\n'),
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending
    });
    m.userData.lin = true;
    // fade()/opacity support: mirror .opacity into the uniform
    Object.defineProperty(m, 'opacity', { get() { return m.uniforms.op.value; }, set(v) { if (m.uniforms) m.uniforms.op.value = v; }, configurable: true });
    return m;
  }

  return {
    mute: mute, holo: holo, glowGrid: glowGrid, dark: DARK,
    register: register, arrow: arrow, cam: cam, mat: mat, mesh: mesh, rbox: rbox, outline: outline, linac: linac, patient: patient, col: col,
    V3: V3, axes: axes, marker4: marker4, skadiCam: skadiCam, frustum: frustum, dashLink: dashLink, segs: segs, arm6: arm6,
    skull: skull, person: person, humanoid: humanoid, orTable: orTable, ctTex: ctTex, ctVolume: ctVolume, cloud: cloud, fade: fade, labels: labels
  };
})();
