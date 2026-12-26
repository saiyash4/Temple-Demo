import * as pc from 'https://cdn.jsdelivr.net/npm/playcanvas@2.25.0/+esm';

import { createSage } from './avatar.js';
import { createVr } from './vr.js';


const $ = (id) => document.getElementById(id);
const canvas = $('view');
const tour = await (await fetch('tour.json', { cache: 'no-store' })).json();

// ---------- 3D scene ----------
const app = new pc.Application(canvas, { graphicsDeviceOptions: { antialias: false } });
app.setCanvasFillMode(pc.FILLMODE_FILL_WINDOW);
app.setCanvasResolution(pc.RESOLUTION_AUTO);
// phones have very dense screens: drawing every pixel is too heavy for them
const phone = /Android|iPhone|iPad/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && matchMedia('(pointer: coarse)').matches);
const viewer = document.documentElement.classList.contains('viewer');
app.graphicsDevice.maxPixelRatio = phone ? Math.min(window.devicePixelRatio, 1.5) : window.devicePixelRatio;
window.addEventListener('resize', () => app.resizeCanvas());

const camera = new pc.Entity('camera');
camera.addComponent('camera', { clearColor: new pc.Color(0.07, 0.08, 0.1), fov: 65, nearClip: 0.05, farClip: 500 });
app.root.addChild(camera);
const model = new pc.Entity('model');
app.root.addChild(model);
app.maxDeltaTime = 0.5; // keep turning at the chosen speed on slow computers
app.start();

// splats drawn at once: more is sharper, fewer is smoother
// splats drawn while moving (keeps it smooth) and once you stop (sharper)
const LEVELS = [{ name: 'Extreme', move: 8e6, still: 20e6 }, { name: 'Max', move: 3e6, still: 6e6 },
    { name: 'High', move: 1.5e6, still: 3e6 }, { name: 'Fast', move: 0.7e6, still: 1.5e6 }];
// phones start light; strong graphics cards start with the most detail
const gpu = app.graphicsDevice.unmaskedRenderer || '';
const strongGpu = /RTX\s*([3-9]0[6-9]0|[4-6]000|A[4-6]000)|RX\s*(6[7-9]|7[7-9]|90)\d0/i.test(gpu);
let level = phone ? 3 : strongGpu ? 0 : 1;
app.scene.gsplat.splatBudget = LEVELS[level].still;
app.scene.gsplat.minPixelSize = 0.5; // keep the tiny splats that carry fine carving
app.scene.gsplat.enableIds = true; // lets clicks find the surface
let loaded = false;

// status line with a bar on the start card; no percent hides the bar
function progress(text, percent) {
    $('status').textContent = text;
    $('loadBar').hidden = percent === undefined;
    if (percent !== undefined) $('loadBar').value = percent;
}
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

// goes back to the model that was open before
function showCancel() {
    const back = tour.previous;
    if (!back || back === tour.model || !$('cancel').hidden) return;
    $('cancel').hidden = false;
    $('cancel').onclick = async () => {
        const stopping = tour.model;
        switchModel(back, back.split('/').pop());
        await post('api/tour', JSON.stringify(tour));
        await post('api/cancel?path=' + encodeURIComponent(stopping), '');
        location.reload();
    };
}

// the server converts big files; wait for it, then load
async function prepareModel() {
    for (;;) {
        const res = await fetch('api/model?path=' + encodeURIComponent(tour.model), { cache: 'no-store' });
        if (!res.ok) return tour.model;
        const status = await res.json();
        if (status.state === 'ready') return status.url;
        if (status.state === 'error') throw new Error(status.message);
        showCancel();
        progress(`Step 2 of 3, converting: ${status.message} (about ${status.percent}%, ${clock(status.seconds)} so far)`, status.percent);
        await new Promise((resolve) => setTimeout(resolve, 1000));
    }
}

// where the splats are, ignoring stray ones far away
let modelInfo = null;
async function percentiles(fractions) {
    const { url, asset } = modelInfo;
    const points = [];
    if (url.endsWith('lod-meta.json')) {
        const visit = (node) => {
            if (node.children) return node.children.forEach(visit);
            const count = node.lods?.['0']?.count || 1;
            points.push({ at: [0, 1, 2].map((i) => (node.bound.min[i] + node.bound.max[i]) / 2), count });
        };
        visit((await (await fetch(url)).json()).tree);
    } else {
        const c = asset.resource.centers;
        for (let i = 0; i < c.length; i += 3 * 37) points.push({ at: [c[i], c[i + 1], c[i + 2]], count: 1 });
    }
    const total = points.reduce((sum, p) => sum + p.count, 0);
    return fractions.map((fraction) => [0, 1, 2].map((axis) => {
        let seen = 0;
        return points.sort((a, b) => a.at[axis] - b.at[axis]).find((p) => (seen += p.count) >= total * fraction).at[axis];
    }));
}
const toWorld = (p) => {
    const w = model.getWorldTransform().transformPoint(new pc.Vec3(...p));
    return [w.x, w.y, w.z];
};

async function loadModel() {
    const url = await prepareModel();
    progress('Loading model…');
    const asset = new pc.Asset('model', 'gsplat', { url });
    await new Promise((resolve, reject) => {
        asset.on('progress', (got, total) => {
            if (total) progress(`Loading model… ${Math.round(got / total * 100)}%`, got / total * 100);
        });
        asset.on('error', (err) => reject(new Error(err)));
        asset.ready(resolve);
        app.assets.add(asset);
        app.assets.load(asset);
    });
    model.addComponent('gsplat', { asset });
    model.gsplat.lodBaseDistance = 30; // keep full detail further away
    model.setEulerAngles(tour.rotation[0], tour.rotation[1], tour.rotation[2]);
    setupCut();
    modelInfo = { url, asset };
    loaded = true;
    await standUpright();
    progress('Ready');
    $('go').disabled = false;
    makePlan().catch((err) => console.warn('No top view for the map:', err));
    keepPictures();
    restorePictures();
    if (!viewer) frontPictures().catch((err) => console.warn('No pictures for the front page:', err));
    if (!tour.home.auto) return;
    tour.home = { eye: toWorld((await percentiles([0.5]))[0]), yaw: 0, pitch: 0 };
    flyTo(tour.home);
    saveTour();
}
// Some exports (XGrids PLY) have Z pointing up, others (SOG) have Y pointing down.
// A temple is much wider than it is tall, so a clearly flat Z means Z is up.
// Checked once per model, and never after audio or locations were placed on it.
async function standUpright() {
    if (tour.upright || tour.points?.length || tour.locations.length) return;
    const [lo, hi] = await percentiles([0.02, 0.98]);
    const [x, y, z] = hi.map((v, i) => v - lo[i]);
    if (z < 0.6 * x && z < 0.6 * y) {
        tour.rotation = [-90, 0, 0];
        model.setEulerAngles(...tour.rotation);
        tour.home = { ...tour.home, auto: true };
    }
    tour.upright = true;
    if (!tour.home.auto) saveTour();
}

// ---------- the front page pictures: each temple keeps its own ----------
const PARTS = ['cover', 'plan', 'site'];
function keepPictures() {
    for (const part of PARTS) {
        const kept = tour[part];
        if (!kept?.model) continue;
        tour.pictures = tour.pictures || {};
        tour.pictures[kept.model] = { ...tour.pictures[kept.model], [part]: kept };
    }
}
function restorePictures() {
    for (const part of PARTS) {
        const kept = tour.pictures?.[tour.model]?.[part];
        if (kept && tour[part]?.model !== tour.model) tour[part] = kept;
    }
}
// where a place falls on a picture taken by this camera, as a share across and down
function onPicture({ matrix, half, aspect, flat }, point) {
    const m = new pc.Mat4();
    m.data.set(matrix);
    const p = m.invert().transformPoint(new pc.Vec3(...point));
    const h = flat ? half : half * -p.z;
    return [(p.x / (h * aspect) + 1) / 2, (1 - p.y / h) / 2].map((v) => Number(clamp(v, 0.03, 0.97).toFixed(3)));
}
// the numbers on the pictures follow the locations
function setPins() {
    if (!loaded) return;
    for (const part of ['cover', 'plan']) {
        const shot = tour[part];
        if (shot?.model === tour.model && shot.cam) shot.pins = tour.locations.map((l) => onPicture(shot.cam, spot(l)));
    }
}
// photographs a temple that has no pictures yet: one from the side and above, one straight down
async function frontPictures() {
    // an older, smaller cover is taken again so that it stays sharp when zoomed in
    const parts = ['cover', 'plan'].filter((part) => tour[part]?.model !== tour.model || (part === 'cover' && tour.cover.cam && tour.cover.width !== 2400));
    if (!parts.length) return;
    const [a, b] = (await percentiles([0.08, 0.92])).map(toWorld);
    const lo = a.map((v, i) => Math.min(v, b[i]));
    const hi = a.map((v, i) => Math.max(v, b[i]));
    const middle = new pc.Vec3(...lo.map((v, i) => (v + hi[i]) / 2));
    const yaw = tour.home.yaw;
    const s = Math.abs(Math.sin(rad(yaw)));
    const c = Math.abs(Math.cos(rad(yaw)));
    const wide = (c * (hi[0] - lo[0]) + s * (hi[2] - lo[2])) * 1.15;
    const deep = (s * (hi[0] - lo[0]) + c * (hi[2] - lo[2])) * 1.15;
    const shots = parts.map((part) => {
        const flat = part === 'plan';
        const width = flat ? Math.round(wide >= deep ? 1000 : 1000 * wide / deep) : 2400;
        const height = flat ? Math.round(deep >= wide ? 1000 : 1000 * deep / wide) : 1424;
        const texture = new pc.Texture(app.graphicsDevice, { width, height, format: pc.PIXELFORMAT_RGBA8, mipmaps: false });
        const target = new pc.RenderTarget({ colorBuffer: texture, depth: true });
        const camera = new pc.Entity('pictureCamera');
        const radius = Math.hypot(hi[0] - lo[0], hi[2] - lo[2]) / 2;
        const distance = radius / Math.tan(rad(22.5)) * 0.95;
        camera.addComponent('camera', {
            ...(flat ? { projection: pc.PROJECTION_ORTHOGRAPHIC, orthoHeight: deep / 2 } : { fov: 45 }),
            clearColor: new pc.Color(0, 0, 0, 0), nearClip: 0.1, farClip: hi[1] - lo[1] + distance * 4 + 60, priority: -1
        });
        camera.camera.renderTarget = target;
        app.root.addChild(camera);
        if (flat) {
            camera.setPosition(middle.x, hi[1] + 20, middle.z);
            camera.setEulerAngles(-90, yaw, 0);
        } else {
            const f = forwardOf({ yaw: yaw + 30, pitch: -34 });
            camera.setPosition(middle.x - f[0] * distance, middle.y - f[1] * distance, middle.z - f[2] * distance);
            camera.lookAt(middle);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        return { part, flat, width, height, texture, target, camera, canvas, covered: 0, taken: false };
    });
    // the detail streams in, so the last good picture is the sharpest one
    for (const wait of [1500, 1500, 2500, 3500, 4000]) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        while (section || objectView || document.hidden) await new Promise((resolve) => setTimeout(resolve, 1000));
        for (const shot of shots) {
            const { width, height } = shot;
            const data = await shot.texture.read(0, 0, width, height, { renderTarget: shot.target, immediate: true });
            let filled = 0;
            for (let i = 3; i < data.length; i += 4 * 97) if (data[i] > 128) filled++;
            if (filled < shot.covered * 0.97 || filled < data.length / (4 * 97) * 0.1) continue;
            shot.covered = filled;
            const raw = document.createElement('canvas');
            raw.width = width;
            raw.height = height;
            const image = raw.getContext('2d').createImageData(width, height);
            // the graphics card hands over the rows bottom first
            for (let y = 0; y < height; y++) image.data.set(data.subarray((height - 1 - y) * width * 4, (height - y) * width * 4), y * width * 4);
            raw.getContext('2d').putImageData(image, 0, 0);
            const paint = shot.canvas.getContext('2d');
            paint.fillStyle = '#cfe6f5';
            paint.fillRect(0, 0, width, height);
            paint.drawImage(raw, 0, 0);
            shot.taken = true;
        }
    }
    for (const shot of shots) {
        if (shot.taken) {
            const blob = await new Promise((resolve) => shot.canvas.toBlob(resolve, 'image/jpeg', 0.9));
            const name = tour.model.split('/').pop().replace(/\.\w+$/, '') + ' ' + shot.part + '.jpg';
            const src = await upload('photo', new File([blob], name));
            tour[shot.part] = {
                model: tour.model, src, width: shot.width,
                cam: {
                    matrix: Array.from(shot.camera.getWorldTransform().data), flat: shot.flat,
                    half: shot.flat ? deep / 2 : Math.tan(rad(22.5)), aspect: shot.width / shot.height
                }
            };
        }
        shot.camera.destroy();
        shot.target.destroy();
        shot.texture.destroy();
    }
    keepPictures();
    await saveTour();
}

// ---------- camera ----------
// A view is where you stand (eye) and which way you face (yaw, pitch).
// Look mode turns your head. Orbit mode circles a point in front of you.
let PIVOT = 1.5;
const clonePose = (p) => ({ eye: [...p.eye], yaw: p.yaw, pitch: p.pitch });
const cur = clonePose(tour.home);
let goal = clonePose(tour.home);
let tool = 'look'; // look, pan, zoom or orbit
let section = null; // set while looking at Top, Front or Side
let spinLeft = 0; // degrees still to turn
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const rad = (d) => d * Math.PI / 180;

function forwardOf(p) {
    return [-Math.sin(rad(p.yaw)) * Math.cos(rad(p.pitch)), Math.sin(rad(p.pitch)), -Math.cos(rad(p.yaw)) * Math.cos(rad(p.pitch))];
}
const pivotOf = (p) => forwardOf(p).map((f, i) => p.eye[i] + f * PIVOT);

function turn(dYaw, dPitch) {
    const pivot = pivotOf(goal);
    goal.yaw += dYaw;
    goal.pitch = clamp(goal.pitch + dPitch, section ? -89.9 : -85, 85);
    if (tool === 'orbit' || section || objectView) goal.eye = forwardOf(goal).map((f, i) => pivot[i] - f * PIVOT);
}
// walk left/right and forward/back, staying level
function move(right, ahead) {
    if (objectView) {
        // in object view, walking only zooms
        const pivot = pivotOf(goal);
        PIVOT = clamp(PIVOT - ahead, 0.3, 8);
        goal.eye = forwardOf(goal).map((f, i) => pivot[i] - f * PIVOT);
        return;
    }
    if (section) {
        // from outside, forward means towards what you are looking at
        const f = forwardOf(goal);
        const y = rad(goal.yaw);
        goal.eye = [goal.eye[0] + Math.cos(y) * right + f[0] * ahead * 3, goal.eye[1] + f[1] * ahead * 3, goal.eye[2] - Math.sin(y) * right + f[2] * ahead * 3];
        return;
    }
    const a = rad(goal.yaw);
    goal.eye[0] += Math.cos(a) * right - Math.sin(a) * ahead;
    goal.eye[2] += -Math.sin(a) * right - Math.cos(a) * ahead;
}

// slide the view sideways and up or down, as seen on screen
function pan(dx, dy) {
    const y = rad(goal.yaw);
    const p = rad(goal.pitch);
    const right = [Math.cos(y), 0, -Math.sin(y)];
    const up = [Math.sin(y) * Math.sin(p), Math.cos(p), Math.cos(y) * Math.sin(p)];
    const scale = (section ? section.distance : 3) * 0.0016;
    goal.eye = goal.eye.map((v, i) => v + (-dx * right[i] + dy * up[i]) * scale);
}

function flyTo(pose) {
    goal = clonePose(pose);
    // turn the short way round
    goal.yaw = cur.yaw + ((((pose.yaw - cur.yaw) % 360) + 540) % 360 - 180);
}

// how fast everything moves: dragging, walking and turning; chosen with the Speed slider
let speedScale = Number(localStorage.getItem('speed')) || 0.3;
const LENS = 65; // normal field of view; smaller looks closer
// zoom moves you forward and back, so you can go through the temple
const pace = () => speedScale / 0.3; // 1 at the normal Speed setting
// from outside (Top, Front, Side) the steps grow with the distance
const zoom = (metres) => move(0, metres * pace() * (section ? section.distance / 12 : 1));

const pointers = new Map();
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button });
    stopTour();
    stopSpin();
});
const release = (e) => pointers.delete(e.pointerId);
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);
canvas.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (pointers.size === 2) {
        const other = [...pointers.values()].find((o) => o !== p);
        const before = Math.hypot(p.x - other.x, p.y - other.y);
        const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
        move(0, (after - before) * 0.01);
        // both fingers sliding together pan; each finger reports for itself, so half each
        if (!objectView) pan(dx / 2 * speedScale, dy / 2 * speedScale);
    } else if (!objectView && (p.button === 2 || e.shiftKey || tool === 'pan')) {
        pan(dx * speedScale, dy * speedScale);
    } else if (tool === 'zoom' && !objectView) {
        zoom(-dy * 0.01);
    } else {
        const speed = tool === 'orbit' || section || objectView ? -0.3 : 0.2;
        // a zoomed-in lens turns more gently
        const gentle = speedScale * camera.camera.fov / LENS;
        turn(speed * dx * gentle, speed * dy * gentle);
    }
    p.x = e.clientX;
    p.y = e.clientY;
});
canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    stopTour();
    zoom(-e.deltaY * 0.002);
}, { passive: false });

const keys = new Set();
window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || document.querySelector('dialog[open]')) return;
    keys.add(e.code);
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

// ---------- audio ----------
const player = new Audio();
let muted = false;

function playAudio(src) {
    player.pause();
    if (!src || muted) return;
    player.src = src;
    player.play().catch(() => {});
}

// ---------- locations ----------
let active = null;
let started = false;
const markers = [];

function showCaption(loc) {
    $('caption').hidden = !loc;
    $('captionText').textContent = loc ? loc.info || loc.name : '';
    $('watch').hidden = !(loc && loc.video);
}

function setActive(loc) {
    if (loc === active) return;
    active = loc;
    $('now').textContent = loc ? loc.name : 'Exploring';
    showCaption(loc);
    if (loc && loc.audio) {
        playing = null;
        playAudio(loc.audio);
    } else if (!playing) {
        player.pause();
    }
    markers.forEach((m, i) => m.classList.toggle('on', tour.locations[i] === loc));
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
// orbiting moves the eye, so the point being circled counts too
const gap = (loc) => Math.min(dist(loc.view.eye, cur.eye), tool === 'orbit' ? dist(pivotOf(loc.view), pivotOf(cur)) : Infinity);
const isAt = (loc, slack) => gap(loc) <= loc.radius * slack;
// floor point under a location, where its marker is drawn
const spot = (loc) => loc.pin || [loc.view.eye[0], loc.view.eye[1] - 0.8, loc.view.eye[2]];

function checkLocation() {
    if (!started || objectView || section || spotView || touring) return;
    const near = tour.locations.filter((l) => isAt(l, 1)).sort((a, b) => gap(a) - gap(b))[0];
    if (active && isAt(active, 1.25) && (!near || gap(active) - gap(near) < 0.3)) return;
    setActive(near || null);
}

function goTo(loc) {
    stopSpin();
    leaveSection();
    visiting = true;
    document.body.classList.remove('menu');
    // already standing there: just turn to the view
    if (dist(cur.eye, loc.view.eye) < 0.4) {
        gentleFor = 2.5;
        return flyTo(loc.view);
    }
    travelTo(loc, () => {
        goal = clonePose(loc.view);
        Object.assign(cur, clonePose(loc.view));
        setActive(loc);
    });
}

// ---------- travelling between places ----------
let visiting = false; // the bottom buttons show once you have gone to a location
let trip = null;
// The popup is a live look at the place, turning once from left to right.
// A location that was given its own photo shows that instead.
const SWAY = 24; // degrees the sweep starts to the left of the final view
const SHOWN = 3.6; // seconds before the popup closes by itself
let fading = 0; // timer of a popup that is fading away
function travelTo(loc, arrive) {
    cancelTrip();
    // a headset cannot see the page, so it goes straight there
    if (app.xr?.active) return arrive();
    const photo = loc.ownPhoto && loc.photo ? encodeURI(loc.photo) : '';
    $('travelPhoto').hidden = !photo;
    if (photo) $('travelPhoto').src = photo;
    $('travelName').textContent = loc.name;
    $('travel').classList.toggle('live', !photo);
    $('travel').classList.add('show');
    document.body.classList.add('travel');
    trip = { loc, arrive, since: performance.now(), moved: false, live: !photo };
    if (photo) return;
    spotCamera.camera.fov = 70;
    spotCamera.setPosition(...loc.view.eye);
    spotCamera.setEulerAngles(loc.view.pitch, loc.view.yaw, 0);
    // like the 360 popup: a still picture behind, so only the popup is drawn
    const here = trip;
    app.once('postrender', () => {
        if (trip !== here) return;
        $('frozen').src = canvas.toDataURL('image/jpeg', 0.9);
        $('frozen').hidden = false;
        $('frozen').classList.add('dim');
        camera.enabled = false;
        spotCamera.enabled = true;
    });
}
// put everything back as it is without a popup
function clearPopup() {
    clearTimeout(fading);
    $('frozen').hidden = true;
    $('frozen').classList.remove('dim', 'going');
    $('frozen').style.clipPath = '';
    $('travel').classList.remove('live');
}
// stop at once: a click, or something else was chosen
function cancelTrip() {
    if (trip?.live) {
        spotCamera.enabled = false;
        camera.enabled = true;
    }
    if (trip?.live || $('frozen').classList.contains('going')) clearPopup();
    trip = null;
    $('travel').classList.remove('show');
    document.body.classList.remove('travel');
}
// The end of the popup: keep its last picture in the card, then let it all fade
// away over the main view, which is already drawn at the location.
function fadeAway(here) {
    here.closing = true;
    app.once('postrender', () => {
        if (trip !== here) return;
        const r = $('travelFrame').getBoundingClientRect();
        const k = canvas.width / canvas.clientWidth;
        const still = document.createElement('canvas');
        still.width = Math.round(r.width * k);
        still.height = Math.round(r.height * k);
        still.getContext('2d').drawImage(canvas, r.left * k, r.top * k, r.width * k, r.height * k, 0, 0, still.width, still.height);
        $('travelPhoto').src = still.toDataURL('image/jpeg', 0.92);
        $('travelPhoto').decode().catch(() => {}).then(() => {
            if (trip !== here) return;
            $('travelPhoto').hidden = false;
            spotCamera.enabled = false;
            trip = null;
            $('frozen').style.clipPath = '';
            $('frozen').classList.add('going');
            $('travel').classList.remove('show');
            document.body.classList.remove('travel');
            fading = setTimeout(clearPopup, 1000);
        });
    });
}
function runTrip() {
    if (!trip) return;
    const time = (performance.now() - trip.since) / 1000; // by the clock, however slow the frames
    if (!trip.moved && time >= 0.6) {
        trip.moved = true;
        trip.arrive();
    }
    if (trip.closing) return;
    if (trip.live && spotCamera.enabled) {
        const { eye, yaw, pitch } = trip.loc.view;
        // one sweep from the left to the right, ending on the view you will get
        const part = clamp((time - 0.5) / (SHOWN - 1.2), 0, 1);
        // the main view starts drawing early, still hidden, so it is ready and sharp
        if (time > SHOWN - 1) camera.enabled = true;
        spotCamera.setPosition(...eye);
        spotCamera.setEulerAngles(pitch, yaw + SWAY * (1 - soft(part)), 0);
        const frame = $('travelFrame');
        fitCamera(spotCamera, frame);
        // cut a window in the still picture, where the live view shows through
        const r = frame.getBoundingClientRect();
        const [x1, y1, x2, y2] = [r.left, r.top, r.right, r.bottom].map((v) => v + 'px');
        $('frozen').style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x1} ${y1}, ${x2} ${y1}, ${x2} ${y2}, ${x1} ${y2}, ${x1} ${y1})`;
    }
    if (time < SHOWN) return;
    if (trip.live && camera.enabled && spotCamera.enabled) fadeAway(trip);
    else cancelTrip();
}
// a click skips it
$('travel').onclick = () => {
    if (trip && !trip.moved) trip.arrive();
    cancelTrip();
};

function rebuild() {
    $('list').replaceChildren();
    $('markers').replaceChildren();
    markers.length = 0;
    rebuildSounds();
    if (!$('picker').hidden) fillPicker();
    tour.locations.forEach((loc, i) => {
        $('list').append(listRow(`${i + 1}. ${loc.name}`,
            () => { stopTour(); goTo(loc); },
            () => askPin(`Click the exact spot for "${loc.name}". Press Esc to cancel.`, (pos) => {
                loc.pin = pos;
                rebuild();
                saveTour();
            }),
            () => {
                if (!confirm(`Delete "${loc.name}"${loc.audio ? ' and its audio' : ''}?`)) return;
                tour.locations.splice(i, 1);
                if (active === loc) {
                    player.pause();
                    setActive(null);
                }
                rebuild();
                saveTour();
            }));

        const marker = document.createElement('button');
        marker.className = 'marker';
        marker.textContent = i + 1;
        marker.title = loc.name;
        marker.onclick = () => { stopTour(); goTo(loc); };
        marker.classList.toggle('on', loc === active);
        $('markers').append(marker);
        markers.push(marker);
    });
}

// one line in the side panel: the name, a button to move its pin and one to delete
function listRow(label, open, move, remove) {
    const item = document.createElement('li');
    for (const [text, title, action] of [[label, label, open], ['\u{1F4CD}', 'Move the pin', move], ['\u2715', 'Delete', remove]]) {
        const button = document.createElement('button');
        button.textContent = text;
        button.title = title;
        button.setAttribute('aria-label', title);
        button.onclick = action;
        item.append(button);
    }
    return item;
}
function removePoint(point) {
    if (!confirm(`Delete audio "${point.name}"?`)) return;
    tour.points.splice(tour.points.indexOf(point), 1);
    if (playing === point) stopAudio();
    rebuild();
    saveTour();
}

// ---------- sound points: click one to hear it ----------
let soundMarkers = [];
let playing = null;
let placing = false;

function playPoint(point) {
    const stop = playing === point && !player.paused;
    playing = stop ? null : point;
    playAudio(stop ? '' : point.audio);
    $('caption').hidden = stop;
    $('watch').hidden = true;
    $('captionText').textContent = muted ? 'Sound is off. Press "Sound off" to turn it on.' : point.name;
}

const audible = () => !player.paused && !player.ended;
function stopAudio() {
    playing = null;
    player.pause();
    showCaption(active);
}
$('stopAudio').onclick = stopAudio;

function rebuildSounds() {
    $('soundList').replaceChildren(...(tour.points || []).map((point) => listRow(point.name,
        () => { stopTour(); document.body.classList.remove('menu'); showSpot(point); },
        () => askPin(`Click the exact spot for "${point.name}". Press Esc to cancel.`, (pos) => {
            point.pos = pos;
            point.stand = [...goal.eye];
            inside.add(point);
            rebuild();
            saveTour();
        }),
        () => removePoint(point))));
    soundMarkers = (tour.points || []).map((point) => {
        const marker = document.createElement('button');
        marker.className = 'marker sound';
        marker.textContent = '🔊';
        marker.title = point.name;
        marker.setAttribute('aria-label', 'Play ' + point.name);
        marker.oncontextmenu = (e) => {
            e.preventDefault();
            removePoint(point);
        };
        marker.onclick = () => {
            if ($('setup').hidden) {
                stopTour();
                // clicking the point that is speaking only silences it
                return playing === point && audible() ? stopAudio() : showSpot(point);
            }
            removePoint(point);
        };
        $('markers').append(marker);
        return { marker, point };
    });
}

// "Add audio": click a spot, then choose the file
const HINT = $('hint').textContent;
let pinDone = null; // set while choosing the spot for a pin
function askPin(text, done) {
    closeAudioForm();
    setMeasuring(false);
    stopTour();
    document.body.classList.remove('menu');
    setPlacing(true);
    pinDone = done;
    $('hint').textContent = text;
}
function setPlacing(value) {
    placing = value;
    pinDone = null;
    $('hint').textContent = HINT;
    document.body.classList.toggle('placing', value);
    $('hint').hidden = !value;
    $('addSound').classList.toggle('on', value);
}
let spotPicked = null;
function closeAudioForm() {
    spotPicked = null;
    $('audioForm').reset();
    $('audioForm').hidden = true;
    setPlacing(false);
}
$('addSound').onclick = () => {
    const open = placing || !$('audioForm').hidden;
    closeAudioForm();
    if (!open) { stopTour(); setPlacing(true); }
};
$('soundCancel').onclick = closeAudioForm;
window.addEventListener('keydown', (e) => { if (e.code === 'Escape') closeAudioForm(); });

let downAt = [0, 0];
canvas.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
canvas.addEventListener('pointerup', async (e) => {
    // a drag turns the view; only a still click chooses the spot
    if (!placing || e.button !== 0 || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
    const hit = await pick(e.clientX, e.clientY);
    if (!hit || !placing) return;
    const done = pinDone;
    setPlacing(false);
    if (done) return done([hit.x, hit.y, hit.z]);
    spotPicked = [hit.x, hit.y, hit.z];
    $('audioForm').hidden = false;
});

$('audioForm').onsubmit = async (e) => {
    e.preventDefault();
    const file = $('soundFile').files[0];
    const pos = spotPicked;
    if (!file || !pos) return;
    const name = $('soundName').value.trim() || file.name.replace(/\.\w+$/, '');
    const auto = $('soundAuto').checked;
    try {
        const audio = await upload('audio', file);
        tour.points = tour.points || [];
        // "inside" starts true so it does not play the moment you save it
        tour.points.push({ name, audio, pos, auto, stand: [...goal.eye] });
        inside.add(tour.points[tour.points.length - 1]);
        closeAudioForm();
        rebuild();
        saveTour();
    } catch (err) {
        alert('Could not upload audio: ' + err.message);
    }
};

// points marked "automatic" play each time you walk up to them
const inside = new Set();
function checkPoints() {
    if (!started || objectView || section || spotView || measuring || placing || !$('audioForm').hidden) return;
    (tour.points || []).forEach((point) => {
        if (!point.auto) return;
        const flat = (p) => Math.hypot(p[0] - cur.eye[0], p[2] - cur.eye[2]);
        const away = Math.min(flat(point.pos), point.stand ? flat(point.stand) + 1 : Infinity);
        // wait until you have arrived and any voice has finished
        const busy = !player.paused && !player.ended;
        if (away < 2.5 && !inside.has(point)) {
            if (busy || dist(cur.eye, goal.eye) > 0.6) return;
            inside.add(point);
            playPoint(point);
        } else if (away > 3) {
            inside.delete(point);
        }
    });
}
const world = new pc.Vec3();
const screen = new pc.Vec3();
function placeMarkers() {
    const forward = camera.forward;
    const eye = camera.getPosition();
    tour.locations.forEach((loc, i) => {
        world.set(...spot(loc));
        const inFront = (world.x - eye.x) * forward.x + (world.y - eye.y) * forward.y + (world.z - eye.z) * forward.z > 0;
        camera.camera.worldToScreen(world, screen);
        // hide the marker for the spot you are already standing on
        markers[i].hidden = !inFront || (loc === active && !loc.pin);
        markers[i].style.left = `${screen.x}px`;
        markers[i].style.top = `${screen.y}px`;
    });
    soundMarkers.forEach(({ marker, point }) => {
        world.set(...point.pos);
        const inFront = (world.x - eye.x) * forward.x + (world.y - eye.y) * forward.y + (world.z - eye.z) * forward.z > 0;
        camera.camera.worldToScreen(world, screen);
        marker.hidden = !inFront || Boolean(section);
        marker.classList.toggle('on', playing === point && !player.paused);
        marker.style.left = `${screen.x}px`;
        marker.style.top = `${screen.y}px`;
    });
}

// ---------- top-down map: the temple seen from above ----------
const map = $('map');
const ctx = map.getContext('2d');
let plan = null; // the picture from above and the ground it covers
let toMap = () => [150, 150];

// The picture is kept in the browser, so from the second time it shows at once.
const planKey = () => 'plan ' + JSON.stringify([tour.model, tour.rotation, tour.home.yaw]);
function savedPlan() {
    let kept;
    try { kept = JSON.parse(localStorage.getItem(planKey())); } catch { return false; }
    if (!kept) return false;
    const picture = new Image();
    picture.onload = () => {
        plan = { ...kept, picture };
        map.width = picture.width / 2;
        map.height = picture.height / 2;
    };
    picture.src = kept.picture;
    return true;
}
function keepPlan() {
    try {
        // one picture is enough: drop those of other scans
        Object.keys(localStorage).filter((k) => k.startsWith('plan ')).forEach((k) => localStorage.removeItem(k));
        localStorage.setItem(planKey(), JSON.stringify({ ...plan, picture: plan.picture.toDataURL('image/webp', 0.9) }));
    } catch {} // storage full or switched off: it is simply taken again next time
}

// photograph the scan from straight above, roof and all
async function makePlan() {
    if (savedPlan()) return;
    const [a, b] = (await percentiles([0.01, 0.99])).map(toWorld);
    const lo = a.map((v, i) => Math.min(v, b[i]));
    const hi = a.map((v, i) => Math.max(v, b[i]));
    // turned the same way as the Top view
    const yaw = tour.home.yaw;
    const s = Math.abs(Math.sin(rad(yaw)));
    const c = Math.abs(Math.cos(rad(yaw)));
    const wide = (c * (hi[0] - lo[0]) + s * (hi[2] - lo[2])) * 1.08;
    const deep = (s * (hi[0] - lo[0]) + c * (hi[2] - lo[2])) * 1.08;
    const width = Math.round(wide >= deep ? 600 : 600 * wide / deep);
    const height = Math.round(deep >= wide ? 600 : 600 * deep / wide);
    const texture = new pc.Texture(app.graphicsDevice, { width, height, format: pc.PIXELFORMAT_RGBA8, mipmaps: false });
    const target = new pc.RenderTarget({ colorBuffer: texture, depth: true });
    const above = new pc.Entity('planCamera');
    above.addComponent('camera', {
        projection: pc.PROJECTION_ORTHOGRAPHIC, orthoHeight: deep / 2, clearColor: new pc.Color(0, 0, 0, 0),
        nearClip: 0.1, farClip: hi[1] - lo[1] + 60, priority: -1
    });
    above.camera.renderTarget = target;
    above.setPosition((lo[0] + hi[0]) / 2, hi[1] + 20, (lo[2] + hi[2]) / 2);
    above.setEulerAngles(-90, yaw, 0);
    app.root.addChild(above);
    const picture = document.createElement('canvas');
    picture.width = width;
    picture.height = height;
    const paint = picture.getContext('2d');
    // the detail streams in: show a first picture quickly, then sharpen it
    let covered = 0;
    for (const wait of [700, 1000, 1500, 2500, 4000, 6000]) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        while (section || objectView || document.hidden) await new Promise((resolve) => setTimeout(resolve, 1000));
        const data = await texture.read(0, 0, width, height, { renderTarget: target, immediate: true });
        let filled = 0;
        for (let i = 3; i < data.length; i += 4 * 97) if (data[i] > 128) filled++;
        // skip a picture that is still mostly empty
        if (filled < covered * 0.97 || filled < data.length / (4 * 97) * 0.1) continue;
        covered = filled;
        const image = paint.createImageData(width, height);
        for (let y = 0; y < height; y++) {
            // the graphics card hands over the rows bottom first
            image.data.set(data.subarray((height - 1 - y) * width * 4, (height - y) * width * 4), y * width * 4);
        }
        paint.putImageData(image, 0, 0);
        plan = { picture, cx: (lo[0] + hi[0]) / 2, cz: (lo[2] + hi[2]) / 2, wide, yaw };
        map.width = width / 2;
        map.height = height / 2;
    }
    if (plan) keepPlan();
    above.destroy();
    target.destroy();
    texture.destroy();
}

function disc(x, y, radius, fill) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, 7);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
}

// how big a number is drawn, in the map's own pixels: larger on a larger map
function markSize() {
    const shown = map.offsetWidth || map.width;
    return clamp(shown * 0.055, 10, 17) * map.width / shown;
}
// where each number is drawn: on its pin, pushed apart when two would cover each other
// numbers are drawn smaller than the arrow
const dotSize = () => markSize() * 0.72;
function mapDots() {
    const r = dotSize();
    const dots = tour.locations.map((loc) => {
        const at = toMap(spot(loc));
        return { loc, at: [...at], true: at };
    });
    for (let round = 0; round < 12; round++) {
        for (const a of dots) {
            for (const b of dots) {
                if (a === b) continue;
                let dx = b.at[0] - a.at[0];
                const dy = b.at[1] - a.at[1];
                if (!dx && !dy) dx = 1;
                const gapNow = Math.hypot(dx, dy);
                if (gapNow >= 2.4 * r) continue;
                const push = (2.4 * r - gapNow) / 2 / gapNow;
                a.at = [a.at[0] - dx * push, a.at[1] - dy * push];
                b.at = [b.at[0] + dx * push, b.at[1] + dy * push];
            }
        }
    }
    for (const d of dots) d.at = [clamp(d.at[0], r + 2, map.width - r - 2), clamp(d.at[1], r + 2, map.height - r - 2)];
    return dots;
}

function drawMap() {
    let cx;
    let cz;
    let scale;
    if (plan) {
        ({ cx, cz } = plan);
        scale = map.width / plan.wide;
    } else {
        // until the picture is ready, fit the points
        const points = [cur.eye, ...tour.locations.map((l) => l.view.eye)];
        const xs = points.map((p) => p[0]);
        const zs = points.map((p) => p[2]);
        cx = (Math.min(...xs) + Math.max(...xs)) / 2;
        cz = (Math.min(...zs) + Math.max(...zs)) / 2;
        scale = 230 / Math.max(4, Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
    }
    // a step on the ground, as right and down on the map
    const turnBy = rad(plan ? plan.yaw : 0);
    const flat = (dx, dz) => [dx * Math.cos(turnBy) - dz * Math.sin(turnBy), dx * Math.sin(turnBy) + dz * Math.cos(turnBy)];
    toMap = (p) => {
        const [u, v] = flat(p[0] - cx, p[2] - cz);
        return [map.width / 2 + u * scale, map.height / 2 + v * scale];
    };
    ctx.clearRect(0, 0, map.width, map.height);
    if (plan) {
        ctx.drawImage(plan.picture, 0, 0, map.width, map.height);
    } else {
        ctx.fillStyle = '#55737a';
        ctx.font = '600 15px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Loading top view\u2026', map.width / 2, 24);
    }

    // you are here: the arrow points where you are going, or where you face when still
    let [x, y] = toMap(cur.eye);
    x = clamp(x, 8, map.width - 8);
    y = clamp(y, 8, map.height - 8);
    const dx = goal.eye[0] - cur.eye[0];
    const dz = goal.eye[2] - cur.eye[2];
    const moving = Math.hypot(dx, dz) > 0.15;
    const [hu, hv] = moving ? flat(dx, dz) : flat(-Math.sin(rad(cur.yaw)), -Math.cos(rad(cur.yaw)));
    const heading = Math.atan2(hv, hu);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(heading);
    const big = markSize() / 12;
    ctx.scale(big, big);
    ctx.beginPath();
    for (const [px, py] of [[0, -4], [18, -4], [18, -11], [36, 0], [18, 11], [18, 4], [0, 4]]) ctx.lineTo(px, py);
    ctx.closePath();
    ctx.fillStyle = '#ff8a00';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    disc(x, y, 0.5 * markSize(), '#ff8a00');

    mapDots().forEach(({ loc, at: [px, py], true: [tx, ty] }, i) => {
        if (Math.hypot(px - tx, py - ty) > 8) {
            // a short line back to the exact place
            ctx.strokeStyle = '#fff';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(px, py);
            ctx.lineTo(tx, ty);
            ctx.stroke();
        }
        const r = dotSize();
        disc(px, py, r, loc === active ? '#2563eb' : '#0d9488');
        ctx.fillStyle = '#fff';
        ctx.font = `bold ${Math.round(r * 1.15)}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(i + 1, px, py + 0.5);
    });
}

// the number under the mouse on the map, with its place on the screen
function onMap(e) {
    const box = map.getBoundingClientRect();
    const unit = box.width / map.offsetWidth; // 1 unless the page is zoomed
    const border = map.clientLeft * unit;
    const sx = (box.width - 2 * border) / map.width;
    const sy = (box.height - 2 * border) / map.height;
    const x = (e.clientX - box.left - border) / sx;
    const y = (e.clientY - box.top - border) / sy;
    const near = mapDots()
        .map((n) => ({ ...n, far: Math.hypot(n.at[0] - x, n.at[1] - y) }))
        .filter((n) => n.far < dotSize() * 1.4)
        .sort((a, b) => a.far - b.far)[0];
    return near && [near.loc, box.left + border + near.at[0] * sx, box.top + border + near.at[1] * sy];
}
// a number on the map takes you there
map.onpointermove = (e) => {
    const hit = onMap(e);
    map.style.cursor = hit ? 'pointer' : 'default';
    map.title = hit ? 'Go to ' + hit[0].name : '';
};
map.onclick = (e) => {
    const hit = onMap(e);
    if (!hit || !started) return;
    stopTour();
    goTo(hit[0]);
};

// ---------- guided tour ----------
let touring = false;
let step = 0;
let wait = 0;

let leg = null; // the stop being shown
const soft = (t) => t * t * (3 - 2 * t);

// whether the detail for what the main camera sees has arrived
let detail = { ready: true, loading: 0 };
app.systems.gsplat.on('frame:ready', (seenBy, layer, ready, loading) => {
    if (seenBy === camera.camera || seenBy === camera.camera.camera) detail = { ready, loading };
});
const behind = app.scene.gsplat.lodBehindPenalty;

// go straight to the location and zoom in on it
function headTo(index) {
    step = index;
    const loc = tour.locations[index];
    stopSpin();
    leg = null;
    travelTo(loc, () => {
        Object.assign(cur, clonePose(loc.view));
        goal = clonePose(loc.view);
        camera.camera.fov = LENS;
        setActive(loc);
        leg = { loc, part: 0, done: 0, from: LENS, held: 0, calm: 0 };
        // the view does not turn during a stop, so spend the detail on what is in front
        app.scene.gsplat.lodBehindPenalty = 5;
    });
    $('now').textContent = `Tour ${index + 1} of ${tour.locations.length}: ${loc.name}`;
}
function startTour(from = 0, chosen = false) {
    if (!tour.locations.length) return;
    if (!chosen) closePicker();
    leaveSection();
    setActive(null);
    playing = null;
    player.pause();
    touring = true;
    if (!chosen) {
        $('play').textContent = 'Stop Auto Tour';
        $('play').classList.add('on');
    }
    document.body.classList.remove('menu');
    headTo(from);
}
function stopTour() {
    cancelTrip();
    if (!touring) return;
    touring = false;
    leg = null;
    app.scene.gsplat.lodBehindPenalty = behind;
    camera.camera.fov = LENS;
    $('play').textContent = 'Immersive Auto Tour';
    $('now').textContent = active ? active.name : 'Exploring';
    $('play').classList.remove('on');
}
// at each location the view stays still for a moment: [field of view, seconds]
const ZOOMS = [[LENS, 4]];
// stay, then the next one; the audio's length makes no difference
function runTour(dt) {
    if (!touring || !leg) return;
    // the wait starts once the place is sharp (never wait more than 12 seconds)
    if (leg.part === 0 && leg.done === 0) {
        leg.held += dt;
        leg.calm = detail.ready && !detail.loading ? leg.calm + dt : 0;
        const waiting = leg.held < 12 && (leg.held < 2 || leg.calm < 0.8);
        const label = `Tour ${step + 1} of ${tour.locations.length}: ${leg.loc.name}`;
        const text = waiting && leg.held > 2 ? `${label} (loading detail\u2026)` : label;
        if ($('now').textContent !== text) $('now').textContent = text;
        if (waiting) return;
    }
    const [to, seconds] = ZOOMS[leg.part];
    leg.done = Math.min(1, leg.done + dt * pace() / seconds);
    camera.camera.fov = leg.from + (to - leg.from) * soft(leg.done);
    if (leg.done < 1) return;
    leg = { ...leg, part: leg.part + 1, done: 0, from: to };
    if (leg.part < ZOOMS.length) return;
    if (step + 1 >= tour.locations.length) return stopTour();
    headTo(step + 1);
}

// ---------- the direction arrows along the bottom ----------
// 0 is straight ahead, then 90 right, 180 back and 270 left, counted from where you
// are facing. Normally they turn you and take a step; with Orbit on they circle
// round what is in front of you.
let gentleFor = 0; // seconds left of slow, easy turning
const STEP = 0.4; // metres for one click, at the normal speed
let swing = null; // the circle being followed while orbiting
let pressed = null; // the arrow just used, so the big arrow points the same way
const poseKey = () => [...goal.eye, goal.yaw].map((v) => v.toFixed(3)).join();
for (const degrees of [0, 90, 180, 270]) {
    $('dir' + degrees).onclick = () => {
        stopTour();
        stopSpin();
        gentleFor = 2;
        const right = degrees === 270 ? -90 : degrees; // degrees turned towards the right
        if (tool === 'orbit' && right) {
            const pivot = pivotOf(goal);
            // going right round a point means turning towards the left
            goal.yaw += right;
            goal.eye = forwardOf(goal).map((f, i) => pivot[i] - f * PIVOT);
            swing = { pivot, radius: PIVOT, key: poseKey() };
        } else {
            goal.yaw -= right;
            move(0, STEP * pace());
        }
        pressed = { angle: right, left: 3 }; // long enough for the slow turn to finish
    };
}
// the round dial of arrows stays above the Orbit button, wherever the bar puts it
const placeDial = () => { $('pad').style.left = $('toolOrbit').offsetLeft + $('toolOrbit').offsetWidth / 2 + 'px'; };
new ResizeObserver(placeDial).observe($('dock'));
$('toolOrbit').addEventListener('click', placeDial);
$('dockSound').onclick = () => $('sound').click();
$('navOrbit').onclick = () => $('toolOrbit').click();
$('navTurn').onclick = () => $('rotate').click();

// ---------- the view cube at the top right ----------
function cubeMove(action) {
    stopTour();
    stopSpin();
    gentleFor = 2;
    action();
}
const cube = document.querySelector('#viewCube .cube');
for (const part of cube.querySelectorAll('[data-turn]')) {
    part.onclick = () => cubeMove(() => {
        pressed = null;
        // Top only looks up
        if (part.dataset.up) return void (goal.pitch = 35);
        // count from where the drag ended: the side you face goes straight ahead
        const side = 90 * Math.round((goal.yaw - tour.home.yaw) / 90);
        const by = ((((Number(part.dataset.turn) - side) % 360) + 540) % 360) - 180;
        goal.yaw += by;
        if (!by) pressed = { angle: 0, left: 3 };
        move(0, STEP * pace());
    });
}
// hold the cube and drag: look around from the same spot
let cubeDrag = null;
let cubeDragged = false;
cube.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    cubeDrag = { x: e.clientX, y: e.clientY, far: 0 };
    cubeDragged = false;
});
addEventListener('pointermove', (e) => {
    if (!cubeDrag) return;
    const dx = e.clientX - cubeDrag.x;
    const dy = e.clientY - cubeDrag.y;
    cubeDrag.far += Math.hypot(dx, dy);
    cubeDrag.x = e.clientX;
    cubeDrag.y = e.clientY;
    if (cubeDrag.far < 6) return; // still a click
    cubeDragged = true;
    pressed = null;
    cubeMove(() => {
        goal.yaw += dx * 0.5 * pace();
        goal.pitch = clamp(goal.pitch - dy * 0.35 * pace(), -60, 60);
    });
});
const endCubeDrag = () => { cubeDrag = null; };
addEventListener('pointerup', endCubeDrag);
addEventListener('pointercancel', endCubeDrag);
// letting go after a drag must not also press a face
cube.addEventListener('click', (e) => {
    if (cubeDragged) e.stopPropagation();
    cubeDragged = false;
}, true);
// the cube shows which way you are looking
function runCube() {
    const turned = cur.yaw - tour.home.yaw;
    const tip = Math.min(cur.pitch - 34, -16);
    const transform = `rotateX(${Math.max(tip, -75).toFixed(1)}deg) rotateY(${turned.toFixed(1)}deg)`;
    if (cube.style.transform !== transform) cube.style.transform = transform;
    const facing = quarter(tour.home.yaw - goal.yaw);
    cube.querySelectorAll('.face:not(.top)').forEach((f) => f.classList.toggle('now', quarter(-Number(f.dataset.turn)) === facing));
}
// looking around by hand takes the arrow over again
$('view').addEventListener('pointerdown', () => { pressed = null; });

// ---------- About and Help ----------
for (const [button, box] of [['aboutBtn', 'about'], ['helpBtn', 'help']]) {
    $(button).onclick = () => {
        keys.clear();
        $(box).showModal();
    };
    // the close button, or a click beside the box
    $(box).onclick = (e) => { if (e.target === $(box) || e.target.closest('.shut')) $(box).close(); };
}

// ---------- the arrow on the picture: it speaks the same directions as the buttons ----------
const NAMES = ['Front', 'Right', 'Back', 'Left']; // clockwise from the way the tour starts
const quarter = (degrees) => ((Math.round(degrees / 90) % 4) + 4) % 4;
let arrowFor = 0; // stays a moment after you stop, so short steps can be seen
function showArrow(angle, name) {
    arrowFor = 1.2;
    $('heading3d').style.setProperty('--turn', `${angle.toFixed(0)}deg`);
    if ($('headingName').textContent !== name) $('headingName').textContent = name;
}
function runArrow(dt) {
    arrowFor = Math.max(0, arrowFor - dt);
    if (pressed && (pressed.left -= dt) <= 0) pressed = null;
    const away = !started || section || objectView || spotView || touring;
    if (!away) {
        const dx = goal.eye[0] - cur.eye[0];
        const dz = goal.eye[2] - cur.eye[2];
        const turning = Math.abs(goal.yaw - cur.yaw) > 2 || Math.abs(goal.pitch - cur.pitch) > 2 || Boolean(cubeDrag);
        if (pressed) {
            showArrow(pressed.angle, NAMES[quarter(pressed.angle)]);
        } else if (turning) {
            // turned left of the start means the arrow points left, as on the cube
            const angle = tour.home.yaw - goal.yaw;
            const up = goal.pitch - cur.pitch > 2 && Math.abs(goal.yaw - cur.yaw) <= 2;
            showArrow(up ? 0 : angle, up ? 'Up' : NAMES[quarter(angle)]);
        } else if (Math.hypot(dx, dz) > 0.08) {
            const a = rad(cur.yaw);
            const angle = Math.atan2(dx * Math.cos(a) - dz * Math.sin(a), -dx * Math.sin(a) - dz * Math.cos(a)) * 180 / Math.PI;
            showArrow(angle, NAMES[quarter(angle)]);
        }
    }
    const shown = arrowFor > 0 && !spotView;
    $('heading3d').classList.toggle('show', shown);
    $('headingName').classList.toggle('show', shown);
}

// ---------- main loop ----------
app.on('update', (dt) => {
    // hold Shift to cross large sites quickly
    const speed = (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 8 : 1.8) * dt * speedScale * 2;
    const right = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    const ahead = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
    const up = (keys.has('KeyE') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0);
    if (!spotView && (right || ahead || up)) {
        stopTour();
        move(right * speed, ahead * speed);
        goal.eye[1] += up * speed;
    }
    if (spinLeft > 0) {
        const part = Math.min(spinLeft, 40 * speedScale * dt); // 30 seconds a turn at the normal speed
        turn(part, 0);
        spinLeft -= part;
        if (spinLeft <= 0) stopSpin();
    }

    if (app.xr?.active) {
        Object.assign(cur, clonePose(goal));
        vr.update(dt);
    } else {
        gentleFor = Math.max(0, gentleFor - dt);
        const k = 1 - Math.exp((gentleFor ? -1.8 : -4) * dt);
        cur.eye = cur.eye.map((v, i) => v + (goal.eye[i] - v) * k);
        cur.yaw += (goal.yaw - cur.yaw) * k;
        cur.pitch += (goal.pitch - cur.pitch) * k;
        // while orbiting, stay on the circle instead of cutting across it
        if (swing && swing.key !== poseKey()) swing = null;
        if (swing) cur.eye = forwardOf(cur).map((f, i) => swing.pivot[i] - f * swing.radius);
        camera.setPosition(...cur.eye);
        camera.setEulerAngles(cur.pitch, cur.yaw, 0);
    }

    runMusic(dt);
    checkLocation();
    checkPoints();
    runTour(dt);
    placeMarkers();
    drawMeasures();
    drawMap();
    runSpot(dt);
    runAudioBar();
    runSage(dt);
    runArrow(dt);
    runCube();
    runTrip();
    $('viewCube').hidden = !started || Boolean(section || objectView || spotView);
    // the bottom buttons: at a location and in the interactive tour
    const interactive = !$('picker').hidden;
    $('dock').hidden = !started || Boolean(objectView || spotView) || !(interactive || (visiting && !touring));
    $('extras').hidden = !started || Boolean(objectView || spotView);
    document.body.classList.toggle('dock', !$('dock').hidden);
    // while the bottom bar is there, the name card sits inside it, before Orbit
    const card = $('caption');
    if ($('dock').hidden === (card.parentElement === $('dock'))) {
        if ($('dock').hidden) document.body.insertBefore(card, $('spotShade'));
        else $('dock').prepend(card);
    }
    $('pad').hidden = Boolean(section);
    $('interactive').classList.toggle('on', !$('picker').hidden);
    [...$('pickerList').children].forEach((b, i) => b.classList.toggle('on', tour.locations[i] === active));
});

// ---------- music while moving ----------
const music = new Audio(tour.music || 'assets/audio/music.wav');
music.loop = true;
music.volume = 0;
let musicOn = false; // background music stays off until the visitor asks for it
$('musicBtn').onclick = () => {
    musicOn = !musicOn;
    $('musicBtn').textContent = musicOn ? 'Music: On' : 'Music: Off';
    $('musicBtn').classList.toggle('on', musicOn);
    if (!musicOn) return music.pause();
    music.volume = 0;
    music.play().catch(() => {});
};
function runMusic(dt) {
    if (!musicOn) return;
    // only your own walking and dragging count, not auto rotate or the spin in object view
    const moving = started && (keys.size > 0 || pointers.size > 0);
    const talking = !player.paused && !player.ended;
    // quieter while someone is speaking, silent while a video plays
    const want = !$('video').hidden ? 0 : moving ? (talking ? 0.12 : 0.5) : 0;
    music.volume = clamp(music.volume + (want - music.volume) * Math.min(1, dt * 3), 0, 1);
}
// a hidden page cannot fade sound out, so stop it outright
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        music.pause();
        player.pause();
    } else if (musicOn) {
        music.volume = 0;
        music.play().catch(() => {});
    }
});
// ---------- video ----------
$('watch').onclick = () => {
    stopTour();
    player.pause();
    $('videoPlayer').src = active.video;
    $('video').hidden = false;
    $('videoPlayer').play().catch(() => {});
};
$('closeVideo').onclick = () => {
    $('videoPlayer').pause();
    $('video').hidden = true;
};

// ---------- the bar under a playing audio, and the popup's camera ----------
let captionOpened = false;
// the saint who stands in the 360 popup
const sage = createSage(app, pc);
function runSage(dt) {
    sage.camera.enabled = Boolean(spotView);
    if (!spotView) return;
    const box = $('sageBox');
    fitCamera(sage.camera, box);
    sage.update(dt, audible(), box.clientWidth / box.clientHeight);
}
// draw a camera exactly inside a box of the page
function fitCamera(entity, box) {
    const r = box.getBoundingClientRect();
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const rect = new pc.Vec4(r.left / w, 1 - r.bottom / h, r.width / w, r.height / h);
    entity.camera.rect = rect;
    entity.camera.scissorRect = rect;
}
function runAudioBar() {
    const talking = !player.paused && !player.ended;
    $('stopAudio').hidden = !talking;
    // an audio point playing by itself gets a bar with its name
    if (talking && playing && !spotView && !objectView && $('caption').hidden) {
        $('captionText').textContent = playing.name;
        $('caption').hidden = false;
        $('watch').hidden = true;
        captionOpened = true;
    } else if (!talking && captionOpened) {
        captionOpened = false;
        showCaption(active);
    }
}

// ---------- popup: a 360 view of an audio point ----------
// it has its own camera, so the main view does not move
let spotView = null;
const spotCamera = new pc.Entity('spotCamera');
spotCamera.addComponent('camera', { clearColor: new pc.Color(0.07, 0.08, 0.1), fov: 70, nearClip: 0.05, farClip: 500, priority: 1 });
spotCamera.enabled = false;
app.root.addChild(spotCamera);

function showSpot(point) {
    if (!started || !loaded) return;
    if (app.xr?.active) return playPoint(point);
    // stand where the audio was added from, facing the point
    const eye = [...(point.stand || cur.eye)];
    const d = point.pos.map((v, i) => v - eye[i]);
    inside.add(point); // heard here, so it does not start again on closing
    openSpot({
        title: point.name, eye, point,
        yaw: Math.atan2(-d[0], -d[2]) * 180 / Math.PI,
        pitch: clamp(Math.atan2(d[1], Math.hypot(d[0], d[2])) * 180 / Math.PI, -40, 40)
    });
    playing = point;
    playAudio(point.audio);
}
function openSpot(view) {
    if (app.xr?.active) return;
    spotView = { ...view, left: 360 };
    spotCamera.camera.fov = 70;
    spotCamera.enabled = true;
    $('spotName').textContent = view.title;
    $('spot').hidden = $('spotShade').hidden = false;
    $('caption').hidden = true;
    document.body.classList.add('spot');
    keys.clear();
    // Show a still picture of the main view behind the popup and stop drawing it,
    // so the popup gets all of the graphics card and full detail.
    app.once('postrender', () => {
        if (!spotView) return;
        $('frozen').src = canvas.toDataURL('image/jpeg', 0.92);
        $('frozen').hidden = false;
        camera.enabled = false;
    });
}
function closeSpot() {
    if (!spotView) return;
    if (spotView.point) {
        playing = null;
        player.pause();
    }
    spotView = null;
    spotCamera.enabled = false;
    camera.enabled = true;
    $('frozen').hidden = true;
    $('spot').hidden = $('spotShade').hidden = true;
    document.body.classList.remove('spot');
    showCaption(active);
}
function runSpot(dt) {
    if (!spotView) return;
    const part = Math.min(spotView.left, 40 * speedScale * dt); // one full turn, then it rests
    spotView.yaw += part;
    spotView.left -= part;
    $('spotTurn').textContent = spotView.left > 0 ? 'Stop turning' : 'Turn 360\u00b0';
    $('spotSound').hidden = !spotView.point;
    $('spotSound').textContent = audible() ? 'Stop audio' : 'Play audio';
    const { around } = spotView;
    if (around) {
        const f = forwardOf(spotView);
        spotView.eye = around.centre.map((v, i) => v - f[i] * around.distance);
    }
    spotCamera.setPosition(...spotView.eye);
    spotCamera.setEulerAngles(spotView.pitch, spotView.yaw, 0);
    fitCamera(spotCamera, $('spotView'));
    // cut a window in the still picture, where the popup's live view shows through
    const r = $('spotView').getBoundingClientRect();
    const [x1, y1, x2, y2] = [r.left, r.top, r.right, r.bottom].map((v) => v + 'px');
    $('frozen').style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x1} ${y1}, ${x2} ${y1}, ${x2} ${y2}, ${x1} ${y2}, ${x1} ${y1})`;
}
$('spotTurn').onclick = () => { spotView.left = spotView.left > 0 ? 0 : 360; };
$('spotClose').onclick = closeSpot;
// stopping the voice also stops the view from turning
$('spotSound').onclick = () => {
    if (!audible()) return playAudio(spotView.point.audio);
    player.pause();
    spotView.left = 0;
};
$('spotShade').onclick = closeSpot;
window.addEventListener('keydown', (e) => { if (e.code === 'Escape') closeSpot(); });
let dragFrom = null;
$('spotView').onpointerdown = (e) => {
    $('spotView').setPointerCapture(e.pointerId);
    dragFrom = [e.clientX, e.clientY];
    spotView.left = 0;
};
$('spotView').onpointerup = $('spotView').onpointercancel = () => { dragFrom = null; };
$('spotView').onpointermove = (e) => {
    if (!dragFrom || !spotView) return;
    spotView.yaw += (e.clientX - dragFrom[0]) * 0.25 * speedScale;
    spotView.pitch = clamp(spotView.pitch + (e.clientY - dragFrom[1]) * 0.25 * speedScale, -89.9, 80);
    dragFrom = [e.clientX, e.clientY];
};
$('spotView').addEventListener('wheel', (e) => {
    e.preventDefault();
    if (!spotView) return;
    const step = -e.deltaY * 0.002 * pace();
    const { around, eye, yaw } = spotView;
    if (around) {
        spotView.around = { ...around, distance: Math.max(0.5, around.distance * (1 - step / 4)) };
    } else {
        spotView.eye = [eye[0] - Math.sin(rad(yaw)) * step, eye[1], eye[2] - Math.cos(rad(yaw)) * step];
    }
}, { passive: false });

// ---------- Top, Front and Side ----------
async function showSection(kind, turned = 45) {
    if (!loaded) return;
    closeObject();
    stopTour();
    stopSpin();
    visiting = false;
    gentleFor = 2.5;
    camera.camera.fov = LENS;
    const [a, b] = (await percentiles([0.02, 0.98])).map(toWorld);
    const lo = a.map((v, i) => Math.min(v, b[i]));
    const hi = a.map((v, i) => Math.max(v, b[i]));
    // Front and Side show the temple alone, once its outline is marked
    const box = (kind === 'front' || kind === 'side') && tour.box;
    if (box) {
        const corners = boxCorners(box);
        for (const [i, axis] of [[0, 0], [2, 1]]) {
            lo[i] = Math.min(...corners.map((c) => c[axis]));
            hi[i] = Math.max(...corners.map((c) => c[axis]));
        }
    }
    setBox(box || null);
    const centre = lo.map((v, i) => (v + hi[i]) / 2);
    const half = lo.map((v, i) => (hi[i] - v) / 2);
    // a cube corner looks down on the whole temple from that corner
    const yaw = tour.home.yaw + (kind === 'side' ? 90 : kind === 'persp' ? turned : 0);
    const pose = { yaw, pitch: kind === 'top' ? -89.9 : kind === 'persp' ? -32 : 0 };
    const s = Math.abs(Math.sin(rad(yaw)));
    const c = Math.abs(Math.cos(rad(yaw)));
    const wide = c * half[0] + s * half[2];
    const deep = s * half[0] + c * half[2];
    const tall = kind === 'top' ? deep : half[1];
    const tan = Math.tan(rad(camera.camera.fov / 2));
    const distance = kind === 'persp' ? Math.hypot(...half) / Math.sin(rad(camera.camera.fov / 2)) * 0.85
        : Math.max(tall / tan, wide / (tan * canvas.clientWidth / canvas.clientHeight)) * 1.1 + (kind === 'top' ? half[1] : deep);
    const forward = forwardOf(pose);
    section = { kind, lo, hi, centre, deep, distance };
    PIVOT = distance;
    flyTo({ eye: centre.map((v, i) => v - forward[i] * distance), ...pose });
    // every view shows the whole temple; the slider cuts it away when wanted
    $('slice').value = 1;
    $('sliceRow').hidden = kind === 'persp';
    if (kind === 'persp') setClip([0, 0, 0], 0);
    else applySlice();
    markViews();
}
// only when asked with the slider: cut the roof for Top, the near wall for Front and Side
function applySlice() {
    const keep = Number($('slice').value);
    const { kind, lo, hi, centre, deep } = section;
    if (keep >= 1) return setClip([0, 0, 0], 0); // nothing cut
    if (kind === 'top') return setClip([0, 1, 0], lo[1] + keep * (hi[1] - lo[1]));
    const yaw = tour.home.yaw + (kind === 'side' ? 90 : 0);
    const near = forwardOf({ yaw, pitch: 0 }).map((v) => -v);
    setClip(near, centre.reduce((sum, v, i) => sum + v * near[i], 0) - deep + keep * 2 * deep);
}
function leaveSection() {
    if (!section) return;
    section = null;
    PIVOT = 1.5;
    setClip([0, 0, 0], 0);
    setBox(null);
    $('sliceRow').hidden = true;
    markViews();
}
function markViews() {
    for (const [id, kind] of [['viewTop', 'top'], ['viewFront', 'front'], ['viewSide', 'side']]) {
        $(id).classList.toggle('on', section?.kind === kind);
    }
}
$('viewTop').onclick = () => showSection('top');
$('viewFront').onclick = () => showSection('front');
$('viewSide').onclick = () => showSection('side');
for (const corner of document.querySelectorAll('#walkPad .corner')) {
    corner.onclick = () => showSection('persp', Number(corner.dataset.turn));
}
$('slice').oninput = applySlice;

// ---------- navigation tools ----------
function setTool(next) {
    tool = tool === next ? 'look' : next;
    for (const [id, name] of [['toolPan', 'pan'], ['toolZoom', 'zoom'], ['toolOrbit', 'orbit']]) {
        $(id).classList.toggle('on', tool === name);
    }
    $('panPad').hidden = tool !== 'pan';
    $('zoomPad').hidden = tool !== 'zoom';
    $('toolHint').textContent = tool === 'pan' ? 'Drag the picture, or use the arrows.'
        : tool === 'zoom' ? 'Drag up or down, scroll, or use + and \u2212.'
        : tool === 'orbit' ? 'Drag to circle the point ahead.' : '';
}
$('panLeft').onclick = () => pan(120 * speedScale, 0);
$('panRight').onclick = () => pan(-120 * speedScale, 0);
$('panUp').onclick = () => pan(0, 120 * speedScale);
$('panDown').onclick = () => pan(0, -120 * speedScale);
$('zoomIn').onclick = () => zoom(0.4);
$('zoomOut').onclick = () => zoom(-0.4);
const sliders = document.querySelectorAll('.speed');
sliders.forEach((slider) => {
    slider.value = speedScale;
    slider.oninput = () => {
        speedScale = Number(slider.value);
        sliders.forEach((other) => { other.value = speedScale; });
        localStorage.setItem('speed', speedScale);
    };
});
$('toolPan').onclick = () => setTool('pan');
$('toolZoom').onclick = () => setTool('zoom');
$('toolOrbit').onclick = () => setTool('orbit');

// one full turn: all round where you stand, or round the model or object you are viewing
function stopSpin() {
    spinLeft = 0;
    $('rotate').classList.remove('on');
    $('spin').textContent = 'Turn 360°';
}
function startSpin() {
    spinLeft = 360;
    $('rotate').classList.add('on');
    $('spin').textContent = 'Stop';
}
// the 360 button opens the popup, turning once from where you are
$('rotate').onclick = () => {
    if (!started || !loaded) return;
    stopTour();
    openSpot({
        title: active ? active.name : '360\u00b0 view', point: active?.audio ? active : null, yaw: cur.yaw, pitch: cur.pitch, eye: [...cur.eye],
        // from Top, Front or Side the camera circles the site
        around: section ? { centre: section.centre, distance: section.distance } : null
    });
};

// ---------- measuring ----------
let measuring = false;
let firstPoint = null;
const measures = [];
const length = (d) => (d < 1 ? `${(d * 100).toFixed(1)} cm` : `${d.toFixed(2)} m`);
// Clear is there while measuring, and while any length is still drawn
const showClear = () => { $('measureClear').hidden = !(measuring || measures.length); };
function setMeasuring(value) {
    measuring = value;
    firstPoint = null;
    $('measureBtn').classList.toggle('on', value);
    document.body.classList.toggle('placing', value || placing);
    $('measureValue').textContent = value ? 'Click the first point.' : '';
    showClear();
}
$('measureBtn').onclick = () => { closeAudioForm(); setMeasuring(!measuring); };
$('measureClear').onclick = () => { measures.length = 0; setMeasuring(measuring); };
window.addEventListener('keydown', (e) => { if (e.code === 'Escape' && measuring) setMeasuring(false); });
canvas.addEventListener('pointerup', async (e) => {
    if (!measuring || e.button !== 0 || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
    const hit = await pick(e.clientX, e.clientY);
    if (!hit || !measuring) return;
    const point = [hit.x, hit.y, hit.z];
    if (!firstPoint) {
        firstPoint = point;
        $('measureValue').textContent = 'Now click the second point.';
        return;
    }
    measures.push({ a: firstPoint, b: point });
    $('measureValue').textContent = 'Distance: ' + length(dist(firstPoint, point));
    firstPoint = null;
});
// lines and lengths follow the model as you move
let drawn = '';
function drawMeasures() {
    const eye = camera.getPosition();
    const forward = camera.forward;
    const onScreen = (p) => {
        if ((p[0] - eye.x) * forward.x + (p[1] - eye.y) * forward.y + (p[2] - eye.z) * forward.z <= 0) return null;
        camera.camera.worldToScreen(world.set(...p), screen);
        return [screen.x.toFixed(1), screen.y.toFixed(1)];
    };
    const dot = (p) => (p ? `<circle cx="${p[0]}" cy="${p[1]}" r="5"/>` : '');
    let out = dot(firstPoint && onScreen(firstPoint));
    for (const m of measures) {
        const a = onScreen(m.a);
        const b = onScreen(m.b);
        if (!a || !b) continue;
        out += `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/>${dot(a)}${dot(b)}` +
            `<text x="${(+a[0] + +b[0]) / 2}" y="${(+a[1] + +b[1]) / 2 - 8}">${length(dist(m.a, m.b))}</text>`;
    }
    if (out !== drawn) $('measures').innerHTML = drawn = out;
}

// ---------- 360 object view ----------
let objectView = null;

// hide every splat farther than uCut.w from the picked point
const CUT_GLSL = `
uniform vec4 uCut;
uniform vec4 uClip;
uniform vec4 uBox;
uniform vec3 uBoxTurn;
void modifySplatCenter(inout vec3 center) {}
void modifySplatRotationScale(vec3 originalCenter, vec3 modifiedCenter, inout vec4 rotation, inout vec3 scale) {}
void modifySplatColor(vec3 center, inout vec4 color) {
    if (dot(uClip.xyz, uClip.xyz) > 0.0 && dot(center, uClip.xyz) > uClip.w) color.a = 0.0;
    if (uBoxTurn.z > 0.0) {
        float across = center.x * uBoxTurn.y - center.z * uBoxTurn.x;
        float along = -center.x * uBoxTurn.x - center.z * uBoxTurn.y;
        if (across < uBox.x || across > uBox.y || along < uBox.z || along > uBox.w) color.a = 0.0;
    }
    if (uCut.w > 0.0) color.a *= 1.0 - smoothstep(uCut.w * 0.9, uCut.w, distance(center, uCut.xyz));
}
`;
function setupCut() {
    const material = app.scene.gsplat.material;
    material.getShaderChunks('glsl').set('gsplatModifyVS', CUT_GLSL);
    setCut([0, 0, 0], 0);
    setClip([0, 0, 0], 0);
    setBox(null);
}
// hide everything outside the temple's outline: trees, walls and houses around it
function setBox(box) {
    const material = app.scene.gsplat.material;
    const y = rad(box ? box.yaw : 0);
    const flat = (p) => [p[0] * Math.cos(y) - p[2] * Math.sin(y), -p[0] * Math.sin(y) - p[2] * Math.cos(y)];
    const [a, b] = box ? [flat(box.a), flat(box.b)] : [[0, 0], [0, 0]];
    material.setParameter('uBox', [Math.min(a[0], b[0]), Math.max(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[1], b[1])]);
    material.setParameter('uBoxTurn', [Math.sin(y), Math.cos(y), box ? 1 : 0]);
    material.update();
}
// the four corners of the outline, for framing the views
function boxCorners({ yaw, a, b }) {
    const y = rad(yaw);
    const right = [Math.cos(y), -Math.sin(y)];
    const ahead = [-Math.sin(y), -Math.cos(y)];
    const along = (p, axis) => p[0] * axis[0] + p[2] * axis[1];
    return [a, b].flatMap((p) => [a, b].map((q) => [0, 1].map((i) => right[i] * along(p, right) + ahead[i] * along(q, ahead))));
}
// two clicks in the Top view mark the outline
function markTemple() {
    showSection('top').then(() => askPin('Click one corner just outside the temple. Press Esc to cancel.', (a) => {
        askPin('Now click the opposite corner.', (b) => {
            tour.box = { yaw: tour.home.yaw, a, b };
            saveTour();
            showSection('front');
        });
    }));
}
$('markTemple').onclick = markTemple;
function setClip(normal, limit) {
    const material = app.scene.gsplat.material;
    material.setParameter('uClip', [...normal, limit]);
    material.update();
}
function setCut(point, radius) {
    const material = app.scene.gsplat.material;
    material.setParameter('uCut', [...point, radius]);
    material.update();
}

// the surface under the mouse, found by the graphics card
let picker = null;
async function pick(x, y) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    picker = picker || new pc.Picker(app, w, h, true);
    picker.resize(w, h);
    picker.prepare(camera.camera, app.scene);
    return picker.getWorldPointAsync(x, y);
}

async function openObject(x, y) {
    if (!started || !loaded || placing || measuring) return;
    const hit = await pick(x, y);
    if (!hit) return;
    stopTour();
    player.pause();
    leaveSection();
    openView([hit.x, hit.y, hit.z], 0.8, goal.yaw, goal.pitch);
}
function openView(point, radius, yaw, pitch) {
    if (!objectView) objectView = { pose: clonePose(goal), pivot: PIVOT };
    $('cut').value = radius;
    PIVOT = radius * 2;
    const forward = forwardOf({ yaw, pitch });
    flyTo({ eye: point.map((v, i) => v - forward[i] * PIVOT), yaw, pitch });
    objectView.point = point;
    setCut(point, radius);
    startSpin();
    $('object').hidden = false;
    document.body.classList.add('object');
}
function closeObject() {
    if (!objectView) return;
    PIVOT = objectView.pivot;
    flyTo(objectView.pose);
    objectView = null;
    stopSpin();
    player.pause();
    $('caption').hidden = true;
    showCaption(active);
    setCut([0, 0, 0], 0);
    $('object').hidden = true;
    document.body.classList.remove('object');
}

canvas.addEventListener('dblclick', (e) => openObject(e.clientX, e.clientY));
window.addEventListener('keydown', (e) => { if (e.code === 'Escape') closeObject(); });
$('back').onclick = closeObject;
$('cut').oninput = () => setCut(objectView.point, Number($('cut').value));
$('spin').onclick = () => (spinLeft > 0 ? stopSpin() : startSpin());

// ---------- headset ----------
let visited = -1; // the location the triggers are on
const vr = createVr(app, pc, camera, {
    ready: () => loaded,
    pose: () => ({ cur, goal }),
    pace,
    stopTour,
    places: () => tour.locations.map(spot),
    sounds: () => (tour.points || []).map((p) => p.pos),
    // put the normal screen's tools away first
    enter() {
        if (!started) $('go').click();
        closeSpot();
        closeAudioForm();
        setPlacing(false);
        setMeasuring(false);
        if (objectView) closeObject();
        stopSpin();
        if (section) {
            leaveSection();
            goal = clonePose(tour.home);
        }
        goal.pitch = 0;
        visited = -1;
    },
    next(by) {
        const count = tour.locations.length;
        if (!count) return;
        stopTour();
        visited = visited < 0 ? (by > 0 ? 0 : count - 1) : (visited + by + count) % count;
        goal = clonePose(tour.locations[visited].view);
        setActive(tour.locations[visited]);
    },
    // stop what is playing, or play the closest audio
    audio() {
        if (audible()) return stopAudio();
        const near = [...(tour.points || [])].sort((a, b) => dist(a.pos, cur.eye) - dist(b.pos, cur.eye))[0];
        if (!near) return playAudio(active?.audio);
        inside.add(near);
        playPoint(near);
    },
    autoTour: () => (touring ? stopTour() : startTour()),
    home() {
        stopTour();
        goal = clonePose(tour.home);
    }
});

// ---------- picture quality ----------
function setLevel(next) {
    level = next;
    app.scene.gsplat.splatBudget = LEVELS[level].still;
    app.graphicsDevice.maxPixelRatio = level === LEVELS.length - 1 ? Math.min(window.devicePixelRatio, 1) : window.devicePixelRatio;
    app.resizeCanvas();
    $('quality').textContent = 'Quality: ' + LEVELS[level].name;
}
setLevel(level);
// shows which card the browser really uses (laptops often pick the weak one)
$('setup').insertAdjacentHTML('beforeend', '<p id="gpu"></p>');
$('gpu').textContent = 'Graphics card in use: ' + (gpu || 'unknown');
$('quality').onclick = () => {
    setLevel((level + 1) % LEVELS.length);
};
// fewer splats while the view is changing, all of them once it rests
let restFor = 0;
app.on('update', (dt) => {
    const changing = keys.size > 0 || pointers.size > 0 || spinLeft > 0 || spotView?.left > 0 || Boolean(dragFrom) ||
        dist(cur.eye, goal.eye) > 0.05 || Math.abs(goal.yaw - cur.yaw) > 1 || Math.abs(goal.pitch - cur.pitch) > 1;
    restFor = changing ? 0 : restFor + dt;
    const budget = app.xr?.active ? (strongGpu ? 2e6 : 0.8e6) : restFor > 0.5 && !touring ? LEVELS[level].still : touring ? LEVELS[level].move * 1.5 : LEVELS[level].move;
    if (app.scene.gsplat.splatBudget !== budget) app.scene.gsplat.splatBudget = budget;
});

// ---------- buttons ----------
async function post(url, body) {
    if (viewer) return ''; // view only: nothing is saved or sent
    const res = await fetch(url, { method: 'POST', body }).catch(() => {
        throw new Error('the tour program has stopped. Close this window and start the tour again.');
    });
    if (!res.ok) throw new Error(await res.text());
    return res.text();
}
const saveTour = () => {
    setPins();
    return post('api/tour', JSON.stringify(tour)).catch((e) => alert('Could not save: ' + e.message));
};

const uploadUrl = (kind, file) => `api/upload?kind=${kind}&name=${encodeURIComponent(file.name)}`;
const upload = (kind, file) => post(uploadUrl(kind, file), file);
// same, but reports how much has been copied (fetch cannot do that)
const uploadModel = (file) => new Promise((resolve, reject) => {
    const size = (bytes) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${Math.round(bytes / 1e6)} MB`;
    const request = new XMLHttpRequest();
    request.open('POST', uploadUrl('model', file));
    request.upload.onprogress = (e) => {
        const percent = e.loaded / e.total * 100;
        progress(`Step 1 of 3, copying ${file.name}: ${Math.floor(percent)}% (${size(e.loaded)} of ${size(e.total)})`, percent);
    };
    request.onload = () => (request.status === 200 ? resolve(request.responseText) : reject(new Error(request.responseText)));
    request.onerror = () => reject(new Error('the tour program has stopped. Close this window and start the tour again.'));
    request.send(file);
});

// the same file is often in the model folder already: then nothing has to be copied
async function alreadyStored(file) {
    const url = 'assets/model/' + file.name.replace(/[^\w.\- ]/g, '_');
    const piece = 1 << 20;
    for (const at of [0, Math.max(0, Math.floor(file.size / 2) - piece / 2), Math.max(0, file.size - piece)]) {
        const res = await fetch(encodeURI(url), { headers: { Range: `bytes=${at}-${at + piece - 1}` }, cache: 'no-store' });
        if (res.status !== 206 || Number(res.headers.get('Content-Range')?.split('/')[1]) !== file.size) {
            res.body?.cancel();
            return null;
        }
        const there = new Uint8Array(await res.arrayBuffer());
        const here = new Uint8Array(await file.slice(at, at + piece).arrayBuffer());
        if (there.length !== here.length || there.some((byte, i) => byte !== here[i])) return null;
    }
    return url;
}
// temples opened before are kept, converted, in the model folder: one click opens them
function listSaved() {
    const base = (m) => m.split('/').pop().replace(/\.\w+$/, '');
    const byName = new Map();
    const models = Object.keys(tour.saved || {}).sort((a, b) => /\.ply$/i.test(a) - /\.ply$/i.test(b));
    for (const m of models) byName.set(base(m), m);
    byName.delete(base(tour.model));
    if (!byName.size) return;
    const list = $('savedModels');
    list.replaceChildren(new Option('Open a saved temple\u2026', ''), ...[...byName].map(([name, m]) => new Option(name.replace(/_\d+$/, ''), m)));
    list.hidden = false;
    list.onchange = async () => {
        if (!list.value) return;
        switchModel(list.value, list.value.split('/').pop());
        await post('api/tour', JSON.stringify(tour));
        location.reload();
    };
}
listSaved();

document.querySelectorAll('.openModel').forEach((b) => { b.onclick = () => $('modelFile').click(); });
$('modelFile').onchange = async () => {
    const file = $('modelFile').files[0];
    if (!file) return;
    $('start').hidden = false;
    $('go').disabled = true;
    progress(`Step 1 of 3, copying ${file.name}…`, 0);
    try {
        if (/\.ply$/i.test(file.name)) {
            // a splat PLY names its splat fields in the text header; a mesh or point cloud does not
            const header = (await file.slice(0, 65536).text()).split('end_header')[0];
            if (!/\b(scale_0|packed_position)\b/.test(header)) {
                throw new Error('this PLY is a mesh or point cloud, not a Gaussian splat');
            }
        }
        const url = await alreadyStored(file) || await uploadModel(file);
        if (url !== tour.model) switchModel(url, file.name);
        await post('api/tour', JSON.stringify(tour));
        location.reload();
    } catch (err) {
        progress('Could not open the file: ' + err.message);
        $('go').disabled = !loaded;
        $('modelFile').value = '';
    }
};
// each model keeps its own locations, so opening another file loses nothing
function switchModel(url, name) {
    const keys = ['title', 'rotation', 'credit', 'welcomeAudio', 'home', 'locations', 'points', 'upright'];
    keepPictures();
    tour.saved = tour.saved || {};
    tour.saved[tour.model] = Object.fromEntries(keys.map((k) => [k, tour[k]]));
    const next = tour.saved[url] || {
        title: name.replace(/\.\w+$/, ''), rotation: [0, 0, 180], credit: '', welcomeAudio: '',
        home: { eye: [0, 0, 0], yaw: 0, pitch: 0, auto: true }, locations: [], points: [], upright: false
    };
    Object.assign(tour, next, { previous: tour.model, model: url });
    restorePictures();
}

$('go').onclick = () => {
    $('start').hidden = true;
    started = true;
    $('now').textContent = 'Overview';
    playAudio(tour.welcomeAudio);
    fromDashboard();
};
// the landing page can ask for a place or a tool; it happens after "Start tour"
function fromDashboard() {
    const asked = new URLSearchParams(window.location.search);
    if (!asked.size) return;
    window.history.replaceState(null, '', window.location.pathname);
    const loc = tour.locations[Number(asked.get('loc') ?? -1)];
    if (loc) return goTo(loc);
    const button = { orbit: 'toolOrbit', measure: 'measureBtn', top: 'viewTop', auto: 'play' }[asked.get('do')];
    if (button) $(button).click();
}
$('home').onclick = () => {
    const outside = Boolean(section);
    visiting = false;
    gentleFor = 2.5;
    stopTour();
    stopSpin();
    leaveSection();
    setMeasuring(false);
    if (tool !== 'look') setTool(tool);
    PIVOT = 1.5;
    camera.camera.fov = LENS;
    flyTo(tour.home);
    if (outside) Object.assign(cur, clonePose(goal));
};
$('play').onclick = () => {
    if (touring && $('picker').hidden) return stopTour();
    stopTour();
    startTour();
};

// interactive tour: choose a number, and it carries on from that location
function closePicker() {
    $('picker').hidden = true;
}
function fillPicker() {
    $('pickerText').textContent = tour.locations.length ? 'Choose where to start' : 'Add locations first: More, then Setup';
    $('pickerList').replaceChildren(...tour.locations.map((loc, i) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = i + 1;
        button.title = loc.name;
        button.setAttribute('aria-label', `Start at ${i + 1}, ${loc.name}`);
        button.onclick = () => {
            stopTour();
            stopSpin();
            closeObject();
            startTour(i, true);
        };
        return button;
    }));
}
$('interactive').onclick = () => {
    if (!$('picker').hidden) return closePicker();
    stopTour();
    fillPicker();
    $('picker').hidden = false;
};
$('pickerClose').onclick = () => {
    stopTour();
    closePicker();
};
addEventListener('keydown', (e) => { if (e.code === 'Escape' && !$('picker').hidden) $('pickerClose').click(); });

// the menus of the top bar: one open at a time
const drops = [...document.querySelectorAll('#bar .menu')];
function closeMenus(keep) {
    for (const item of drops) {
        if (item === keep) continue;
        item.querySelector('.drop').hidden = true;
        item.querySelector('.opener').classList.remove('open');
    }
}
for (const item of drops) {
    const opener = item.querySelector('.opener');
    const drop = item.querySelector('.drop');
    opener.onclick = () => {
        closeMenus(item);
        drop.hidden = !drop.hidden;
        opener.classList.toggle('open', !drop.hidden);
    };
    // choosing something closes the menu, except switches you may want to see change
    drop.addEventListener('click', (e) => {
        if (e.target.closest('button:not(#sound, #musicBtn, #quality)')) closeMenus();
    });
}
addEventListener('pointerdown', (e) => { if (!e.target.closest?.('#bar .menu')) closeMenus(); });
$('sound').onclick = () => {
    muted = !muted;
    $('sound').textContent = muted ? 'Sound off' : 'Sound on';
    $('dockSound').textContent = muted ? 'Sound on' : 'Sound off';
    music.muted = muted;
    if (muted) player.pause();
    else playAudio(active ? active.audio : tour.welcomeAudio);
};
$('panelToggle').onclick = () => document.body.classList.toggle('menu');
$('full').onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen();
};
$('edit').onclick = () => {
    $('setup').hidden = !$('setup').hidden;
    $('edit').classList.toggle('on', !$('setup').hidden);
    rebuild();
};
$('radius').oninput = () => { $('radiusOut').textContent = Number($('radius').value).toFixed(1); };
$('flip').onclick = () => {
    // turn it upside down; Z-up models are stood up with the first angle
    if (tour.rotation[0]) tour.rotation[0] = -tour.rotation[0];
    else tour.rotation[2] = (tour.rotation[2] + 180) % 360;
    model.setEulerAngles(...tour.rotation);
    // turned over: its pictures are taken again
    for (const part of ['cover', 'plan']) if (tour[part]?.cam) delete tour[part].model;
    delete tour.pictures?.[tour.model];
    frontPictures().catch((err) => console.warn('No pictures for the front page:', err));
    saveTour();
    plan = null;
    makePlan().catch((err) => console.warn('No top view for the map:', err));
};
// remember where you are now as the view that Reset goes back to
function saveStartView(button) {
    const label = button.dataset.label || (button.dataset.label = button.textContent);
    // Top, Front and Side look from outside, which is no place to start from
    if (section || objectView) {
        button.textContent = 'Press Reset first';
    } else {
        tour.home = clonePose(goal);
        saveTour();
        button.textContent = 'Saved \u2713';
    }
    setTimeout(() => { button.textContent = label; }, 2000);
}
$('setHome').onclick = (e) => saveStartView(e.currentTarget);
$('saveView').onclick = (e) => saveStartView(e.currentTarget);
$('setup').onsubmit = async (e) => {
    e.preventDefault();
    const file = $('file').files[0];
    const clip = $('videoFile').files[0];
    const image = $('photoFile').files[0];
    let photo = '';
    let audio = '';
    let video = '';
    try {
        if (file) audio = await upload('audio', file);
        if (clip) video = await upload('video', clip);
        if (image) photo = await upload('photo', image);
    } catch (err) {
        return alert('Could not upload: ' + err.message);
    }
    const loc = {
        name: $('name').value.trim() || `Location ${tour.locations.length + 1}`,
        info: $('info').value.trim(),
        audio,
        video,
        photo,
        ownPhoto: Boolean(photo),
        radius: Number($('radius').value),
        view: clonePose(goal)
    };
    tour.locations.push(loc);
    $('setup').reset();
    $('radiusOut').textContent = '1.0';
    rebuild();
    saveTour();
    askPin(`Saved. Now click the exact spot for "${loc.name}".`, (pos) => {
        loc.pin = pos;
        rebuild();
        saveTour();
    });
};

document.title = tour.title;
$('title').textContent = $('startTitle').textContent = tour.title;
$('credit').textContent = tour.credit || '';
rebuild();

loadModel().catch((err) => progress('Could not load the model: ' + err.message));

// the other controls are placed under the top bar, however tall it becomes on this screen
new ResizeObserver(() => document.body.style.setProperty('--bar-h', Math.round($('bar').getBoundingClientRect().bottom) + 'px')).observe($('bar'));
