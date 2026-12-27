import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

// The hero: three zones of three servers feed one screen. Switch a zone off and the screen keeps playing.
// This is how ourcloud stores video: 9 pieces, 3 per zone, any 5 rebuild it.
// The room is dark and the video is the main light: when the video stops, the room goes dark too.

const ZONE_COLORS = [0xffd21f, 0x2fe0d0, 0xff5a4d];
const DARK = new THREE.Color(0x26262a);
const PLASTIC = new THREE.Color(0xe4e4e0);

export type Scene = { setZones: (on: boolean[]) => void; dispose: () => void };

export function createScene(host: HTMLElement, onZoneClick: (zone: number) => void): Scene {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.domElement.setAttribute('aria-hidden', 'true');   // the buttons next to it do the same job
  host.append(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
  const world = new THREE.Group();
  scene.add(world);

  scene.background = new THREE.Color(0x000000);
  const fog = new THREE.Fog(0x000000, 1, 2);             // the floor fades into the black page
  scene.fog = fog;

  // A weak light, so the shapes stay readable in the dark
  const rim = new THREE.DirectionalLight(0xffffff, 0.55);
  rim.position.set(-6, 7, 5);
  scene.add(rim, new THREE.HemisphereLight(0xffffff, 0x000000, 0.22));

  // The light of the video itself, falling from the screen onto the servers and the floor
  const glow = new THREE.SpotLight(0xf1fff3, 0, 0, 1.25, 1, 1.4);
  glow.position.set(0, 6.4, 5.2);
  glow.target.position.set(0, 0, 0.4);
  glow.castShadow = true;
  glow.shadow.mapSize.set(2048, 2048);
  glow.shadow.radius = 5;
  glow.shadow.bias = -0.0006;
  glow.shadow.normalBias = 0.04;
  world.add(glow, glow.target);

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(120, 120), new THREE.MeshStandardMaterial({ color: 0x17171a, roughness: 0.85 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  world.add(floor);

  const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D) => {
    const m = new THREE.Mesh(geometry, material);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  };

  // ---------- The screen: a lecture, drawn on a canvas ----------
  const picture = document.createElement('canvas');
  picture.width = 1024;
  picture.height = 576;
  const pen = picture.getContext('2d')!;
  const texture = new THREE.CanvasTexture(picture);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;

  const screen = new THREE.Group();
  screen.position.set(0, 4.75, -0.5);
  screen.rotation.x = 0.06;
  world.add(screen);
  mesh(new RoundedBoxGeometry(5.5, 3.2, 0.28, 4, 0.1), new THREE.MeshStandardMaterial({ color: 0x3a3a3f, roughness: 0.5 }), 0, 0, 0, screen);
  const glass = mesh(new THREE.PlaneGeometry(5.2, 2.925), new THREE.MeshBasicMaterial({ map: texture }), 0, 0, 0.145, screen);
  glass.castShadow = false;
  glass.receiveShadow = false;

  function drawLecture(seconds: number) {
    pen.fillStyle = '#1d4637';
    pen.fillRect(0, 0, 1024, 576);
    pen.strokeStyle = '#eef3e6';
    pen.fillStyle = '#eef3e6';
    pen.lineWidth = 5;
    pen.lineCap = 'round';
    const angle = 0.55 * Math.cos(still ? 0 : seconds * 2.1);
    const [px, py, length] = [700, 78, 330];
    const [bx, by] = [px + Math.sin(angle) * length, py + Math.cos(angle) * length];
    pen.beginPath(); pen.moveTo(560, py); pen.lineTo(840, py); pen.stroke();
    pen.setLineDash([4, 16]);
    pen.beginPath(); pen.moveTo(px, py); pen.lineTo(px, py + length + 60); pen.stroke();
    pen.beginPath(); pen.arc(px, py, length, Math.PI / 2 - 0.55, Math.PI / 2 + 0.55); pen.stroke();
    pen.setLineDash([]);
    pen.beginPath(); pen.moveTo(px, py); pen.lineTo(bx, by); pen.stroke();
    pen.fillStyle = '#ffd21f';
    pen.beginPath(); pen.arc(bx, by, 34, 0, 7); pen.fill();
    pen.fillStyle = '#eef3e6';
    pen.font = '600 50px "Archivo Variable", sans-serif';
    pen.fillText('The pendulum', 64, 128);
    pen.font = 'italic 62px Georgia, serif';
    pen.fillText('T = 2π √(L / g)', 64, 262);
    // player bar: the clock is the proof that the video is still playing
    const time = Math.floor(seconds) + 754;
    pen.fillStyle = '#ffffff';
    pen.font = '600 32px "Archivo Variable", sans-serif';
    pen.fillText(`${Math.floor(time / 60)}:${String(time % 60).padStart(2, '0')}`, 64, 500);
    pen.fillStyle = 'rgba(255,255,255,.3)';
    pen.fillRect(64, 526, 896, 8);
    pen.fillStyle = '#ffffff';
    pen.fillRect(64, 526, 896 * Math.min(1, time / 1800), 8);
  }

  function drawNoSignal() {
    pen.fillStyle = '#060606';
    pen.fillRect(0, 0, 1024, 576);
    pen.fillStyle = '#8a8a8a';
    pen.textAlign = 'center';
    pen.font = '600 64px "Archivo Variable", sans-serif';
    pen.fillText('Not enough pieces', 512, 305);
    pen.textAlign = 'left';
  }

  // ---------- Three zones of three servers ----------
  const body = new RoundedBoxGeometry(2.2, 0.62, 1.7, 4, 0.09);
  const bay = new THREE.BoxGeometry(0.34, 0.4, 0.05);
  const post = new THREE.BoxGeometry(0.09, 2.45, 0.09);
  const light = new THREE.SphereGeometry(0.055, 16, 12);
  const packetShape = new RoundedBoxGeometry(0.2, 0.2, 0.2, 2, 0.04);

  const zones = ZONE_COLORS.map((color, z) => {
    const rack = new THREE.Group();
    rack.position.set((z - 1) * 2.95, 0, z === 1 ? 0.55 : 0.95);
    rack.rotation.y = (1 - z) * 0.2;
    world.add(rack);

    const plastic = new THREE.MeshStandardMaterial({ color: PLASTIC, roughness: 0.62 });
    const accent = new THREE.MeshStandardMaterial({ color, roughness: 0.5, emissive: color, emissiveIntensity: 0.35 });
    const lamp = new THREE.MeshBasicMaterial({ color: 0x2bff7a });
    const metal = new THREE.MeshStandardMaterial({ color: 0x55555b, roughness: 0.45 });
    for (const [x, d] of [[-1.17, 0.8], [1.17, 0.8], [-1.17, -0.8], [1.17, -0.8]]) mesh(post, metal, x, 1.22, d, rack);
    for (let i = 0; i < 3; i++) {
      const y = 0.42 + i * 0.75;
      mesh(body, plastic, 0, y, 0, rack);
      for (let b = 0; b < 4; b++) mesh(bay, accent, -0.8 + b * 0.42, y, 0.85, rack);
      mesh(light, lamp, 0.88, y, 0.86, rack).castShadow = false;
    }
    rack.traverse((o) => { o.userData.zone = z; });

    // Cable from the rack to the screen, with pieces travelling along it
    const from = rack.position.clone().add(new THREE.Vector3(0, 2.4, -0.4));
    const to = new THREE.Vector3((z - 1) * 1.5, 3.2, -0.5);
    const curve = new THREE.CatmullRomCurve3([from, from.clone().add(new THREE.Vector3(0, 0.45, -0.1)), to.clone().add(new THREE.Vector3(0, -0.35, 0)), to]);
    mesh(new THREE.TubeGeometry(curve, 40, 0.045, 10), metal, 0, 0, 0, world);
    const packets = [0, 1, 2].map(() => mesh(packetShape, accent, 0, 0, 0, world));
    return { rack, plastic, accent, lamp, color: new THREE.Color(color), curve, packets, on: true, level: 1 };
  });

  // ---------- Pointer: look around a little, and click a zone ----------
  const pointer = new THREE.Vector2(0, 0);
  const ray = new THREE.Raycaster();
  let hovered = -1;
  function zoneAt(event: PointerEvent | MouseEvent) {
    const box = renderer.domElement.getBoundingClientRect();
    pointer.set(((event.clientX - box.left) / box.width) * 2 - 1, -((event.clientY - box.top) / box.height) * 2 + 1);
    ray.setFromCamera(pointer, camera);
    const hit = ray.intersectObjects(zones.map((z) => z.rack), true)[0];
    return hit ? (hit.object.userData.zone as number) : -1;
  }
  const move = (event: PointerEvent) => {
    hovered = zoneAt(event);
    renderer.domElement.style.cursor = hovered >= 0 ? 'pointer' : '';
  };
  const leave = () => { hovered = -1; pointer.set(0, 0); };
  const click = (event: MouseEvent) => { const zone = zoneAt(event); if (zone >= 0) onZoneClick(zone); };
  renderer.domElement.addEventListener('pointermove', move);
  renderer.domElement.addEventListener('pointerleave', leave);
  renderer.domElement.addEventListener('click', click);

  // ---------- Size: always fit the whole scene ----------
  function resize() {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    // On wide pages the text sits on the left, so the scene is fitted into the right part
    const share = window.innerWidth > 900 ? 0.56 : 1;
    const half = Math.tan(THREE.MathUtils.degToRad(15));
    const distance = Math.max(8.4 / (2 * half), 9.6 / (2 * half * camera.aspect * share)) + 0.6;
    camera.position.set(-distance * 0.3, 3 + distance * 0.27, distance * 0.92);
    camera.lookAt(0.1, 2.95, 0);
    camera.setViewOffset(w, h, (-w * (1 - share)) / 2, 0, w, h);
    fog.near = distance * 1.02;
    fog.far = distance * 1.75;
    camera.updateProjectionMatrix();
  }
  const sizes = new ResizeObserver(resize);
  sizes.observe(host);
  resize();

  // ---------- Draw, only while visible ----------
  let last = performance.now();
  let playing = 0;                        // seconds of video shown; stands still when the video stops
  let travel = 0;
  function frame() {
    const now = performance.now();
    const dt = Math.min((now - last) / 1000, 0.05);   // capped, so time off screen is not counted
    last = now;
    const enough = zones.filter((z) => z.on).length >= 2;    // 6 or 9 pieces, 5 are needed
    if (enough) { playing += dt; drawLecture(playing); } else drawNoSignal();
    texture.needsUpdate = true;
    if (!still) travel += dt * 0.28;

    const ease = 1 - Math.exp(-dt * 9);
    const brightness = enough ? 62 + (still ? 0 : Math.sin(playing * 2.1) * 5) : 0;
    glow.intensity += (brightness - glow.intensity) * (still ? 1 : ease * 0.6);
    zones.forEach((z, i) => {
      z.level += ((z.on ? 1 : 0) - z.level) * (still ? 1 : ease);
      z.plastic.color.lerpColors(DARK, PLASTIC, z.level);
      z.accent.color.lerpColors(DARK, z.color, z.level);
      z.accent.emissiveIntensity = 0.35 * z.level;
      z.lamp.color.set(z.on ? 0x2bff7a : 0x3a0d0a);
      const lift = !still && hovered === i ? 0.1 : 0;
      z.rack.position.y += (lift - z.rack.position.y) * ease;
      z.packets.forEach((packet, n) => {
        const at = (travel + n / 3 + i * 0.11) % 1;
        packet.visible = z.on;
        packet.position.copy(z.curve.getPointAt(at));
        packet.rotation.set(at * 4, at * 5, 0);
      });
    });

    if (!still) {
      world.rotation.y += (pointer.x * 0.22 - world.rotation.y) * ease * 0.4;
      world.rotation.x += (-pointer.y * 0.05 - world.rotation.x) * ease * 0.4;
    }
    renderer.render(scene, camera);
  }
  const visible = new IntersectionObserver(([entry]) => {
    renderer.setAnimationLoop(entry.isIntersecting ? frame : null);
  });
  visible.observe(host);

  return {
    setZones: (on) => zones.forEach((z, i) => { z.on = on[i]; }),
    dispose: () => {
      renderer.setAnimationLoop(null);
      visible.disconnect();
      sizes.disconnect();
      scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        o.geometry.dispose();
        (o.material as THREE.Material).dispose();
      });
      texture.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
