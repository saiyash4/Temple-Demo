const TOUR = document.body.dataset.tour || 'tour.html';
// The front page: a showcase of the temple. The 3D itself opens with "Immersive".
const $ = (id) => document.getElementById(id);
const all = (selector) => document.querySelectorAll(selector);
const read = async () => (await fetch('tour.json', { cache: 'no-store' })).json();
let tour = await read();

// details and pictures belong to one scan, so another temple does not show them
const mine = (part) => (tour[part]?.model === tour.model ? tour[part] : {});
const siteName = () => (tour.title || 'Heritage site').replace(/_\d+$/, '');
const locations = () => tour.locations || [];
const sounds = () => [...locations().filter((l) => l.audio), ...(tour.points || [])];

function el(tag, text, attributes = {}) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
}
function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-' + name);
    svg.append(use);
    return svg;
}
const niceDate = (text) => (text ? new Date(text + 'T00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Not added yet');
const details = () => [
    ['Asset ID', mine('site').assetId || 'Not added yet'],
    ['Capture date', niceDate(mine('site').captured)],
    ['Locations', String(locations().length)],
    ['Audio guides', String(sounds().length)]
];

// ---------- the panel on the right ----------
let picked = -1; // -1 is the whole temple
function title(badge, name, under) {
    const head = el('div', '', { class: 'title' });
    const mark = el('span', typeof badge === 'string' ? badge : '', { class: 'badge' });
    if (typeof badge !== 'string') mark.append(badge);
    const text = el('div');
    text.append(el('h2', name), el('p', under));
    head.append(mark, text);
    return head;
}
const photo = (source, alt) => el('img', '', { class: 'photo', src: encodeURI(source), alt });

// the temple from above, with its numbers; each one can be pressed
function topView() {
    const plan = mine('plan');
    if (!plan.src) return [];
    const box = el('div', '', { class: 'plan' });
    const inner = el('div');
    const image = photo(plan.src, 'The temple from above');
    image.className = '';
    inner.append(image, ...(plan.pins || []).slice(0, locations().length).map(([x, y], i) => {
        const pin = el('button', String(i + 1), { type: 'button', title: locations()[i].name });
        pin.style.left = x * 100 + '%';
        pin.style.top = y * 100 + '%';
        pin.onclick = () => pick(i);
        return pin;
    }));
    box.append(inner);
    return [box];
}

function showDetail() {
    const l = locations()[picked];
    for (const [i, button] of [...all('#places button')].entries()) button.classList.toggle('on', i === picked + 1);
    for (const node of all('[data-spot]')) node.classList.toggle('on', Number(node.dataset.spot) === picked);
    $('enter').href = l ? `${TOUR}?loc=${picked}` : TOUR;
    $('enter').querySelector('span').textContent = l ? `Enter at ${l.name}` : 'Enter Immersive';
    if (!l) {
        const list = el('dl');
        list.append(...details().map(([name, value]) => {
            const row = el('div');
            row.append(el('dt', name), el('dd', value));
            return row;
        }));
        const edit = el('button', 'Edit details', { type: 'button', class: 'btn edit' });
        edit.onclick = openEditor;
        $('info').replaceChildren(title(icon('temple'), siteName(), mine('site').place || 'Temple complex'), ...topView(), list, edit);
        return;
    }
    const open = el('a', 'Open in Immersive', { class: 'btn gold', href: `${TOUR}?loc=${picked}` });
    $('info').replaceChildren(
        title(String(picked + 1).padStart(2, '0'), l.name, `${l.audio ? 'Audio guide' : 'No audio yet'} \u2022 ${siteName()}`),
        ...(l.photo ? [photo(l.photo, l.name)] : []),
        ...(l.info ? [el('p', l.info, { class: 'about' })] : []),
        ...(l.audio ? [el('audio', '', { controls: '', preload: 'none', src: encodeURI(l.audio) })] : []),
        open);
}
function pick(i) {
    picked = i;
    showDetail();
}

function show() {
    document.title = `${siteName()} - HeritageTwin 360`;
    for (const node of all('.siteName')) node.textContent = siteName();
    if (picked >= locations().length) picked = -1;

    const names = [['Overview', 'frame'], ...locations().map((l, i) => [l.name, i % 2 ? 'wall' : 'pillar'])];
    $('places').replaceChildren(...names.map(([name, symbol], n) => {
        const button = el('button', '', { type: 'button' });
        button.append(icon(symbol), el('span', name));
        button.onclick = () => pick(n - 1);
        return button;
    }));

    // the temple picture, with the names of the places standing on it
    const cover = mine('cover');
    const source = cover.src || locations().find((l) => l.photo)?.photo;
    $('coverImage').hidden = !source;
    if (source) $('coverImage').src = encodeURI(source);
    $('cover').classList.toggle('empty', !source);
    $('pins').replaceChildren(...(cover.pins || []).slice(0, locations().length).map(([x, y], i) => {
        const tag = el('button', '', { type: 'button', 'data-spot': i });
        tag.append(el('b', String(i + 1)), el('span', locations()[i].name));
        tag.style.left = x * 100 + '%';
        tag.style.top = y * 100 + '%';
        tag.onclick = () => pick(i);
        return tag;
    }));

    // the photos of the places, along the bottom of the picture
    $('scenes').hidden = !locations().length;
    $('scenes').replaceChildren(...locations().map((l, i) => {
        const scene = el('button', '', { type: 'button', class: 'scene', 'data-spot': i });
        if (l.photo) scene.append(el('img', '', { src: encodeURI(l.photo), alt: '' }));
        scene.append(el('b', `${i + 1}. ${l.name}`));
        scene.onclick = () => pick(i);
        return scene;
    }));
    showDetail();
}

// the picture's own shape, so it can be fitted without moving the numbers
$('coverImage').addEventListener('load', () => {
    const { naturalWidth: w, naturalHeight: h } = $('coverImage');
    if (w && h) $('cover').style.setProperty('--r', w / h);
    place();
});
// ---------- zoom on the big picture ----------
const START = 1.4; // opens a little closer than the whole picture
let z = START, x = 0, y = 0;
function place() {
    const screen = $('cover');
    z = Math.min(4, Math.max(1, z));
    screen.style.setProperty('--z', z);
    // never drag the picture off its frame
    const mx = Math.max(0, ($('pins').offsetWidth - screen.clientWidth) / 2);
    const my = Math.max(0, ($('pins').offsetHeight - screen.clientHeight) / 2);
    x = Math.min(mx, Math.max(-mx, x));
    y = Math.min(my, Math.max(-my, y));
    screen.style.setProperty('--x', x + 'px');
    screen.style.setProperty('--y', y + 'px');
}
// zooms about a point, counted from the middle of the frame
function zoomBy(factor, px = 0, py = 0) {
    const before = z;
    z = Math.min(4, Math.max(1, z * factor));
    x = px - (px - x) * z / before;
    y = py - (py - y) * z / before;
    place();
}
const fromMiddle = (cx, cy) => {
    const r = $('cover').getBoundingClientRect();
    return [cx - r.left - r.width / 2, cy - r.top - r.height / 2];
};
$('zoomIn').onclick = () => zoomBy(1.35);
$('zoomOut').onclick = () => zoomBy(1 / 1.35);
$('zoomAll').onclick = () => { z = 1; x = y = 0; place(); };
$('cover').addEventListener('wheel', (e) => {
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, ...fromMiddle(e.clientX, e.clientY));
}, { passive: false });
const fingers = new Map();
$('cover').addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    $('cover').setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, [e.clientX, e.clientY]);
});
$('cover').addEventListener('pointermove', (e) => {
    const was = fingers.get(e.pointerId);
    if (!was) return;
    const other = [...fingers].find(([id]) => id !== e.pointerId)?.[1];
    fingers.set(e.pointerId, [e.clientX, e.clientY]);
    if (other) { // two fingers pinch
        const old = Math.hypot(was[0] - other[0], was[1] - other[1]);
        if (old) zoomBy(Math.hypot(e.clientX - other[0], e.clientY - other[1]) / old, ...fromMiddle((e.clientX + other[0]) / 2, (e.clientY + other[1]) / 2));
    } else {
        x += e.clientX - was[0];
        y += e.clientY - was[1];
        place();
    }
});
for (const type of ['pointerup', 'pointercancel']) $('cover').addEventListener(type, (e) => fingers.delete(e.pointerId));
new ResizeObserver(place).observe($('cover'));

$('big').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen());

// ---------- editing ----------
function openEditor() {
    const form = $('editForm').elements;
    for (const key of ['place', 'assetId', 'captured']) form[key].value = mine('site')[key] || '';
    $('saveError').textContent = '';
    $('editor').showModal();
}
$('editCancel').onclick = () => $('editor').close();
$('editForm').onsubmit = async (event) => {
    event.preventDefault();
    const form = $('editForm').elements;
    try {
        tour = await read(); // keep what the 3D page saved in the meantime
        tour.site = {
            ...mine('site'),
            model: tour.model,
            place: form.place.value.trim(),
            assetId: form.assetId.value.trim(),
            captured: form.captured.value
        };
        const saved = await fetch('/api/tour', { method: 'POST', body: JSON.stringify(tour) });
        if (!saved.ok) throw new Error();
        $('editor').close();
        show();
    } catch (e) {
        $('saveError').textContent = 'Could not save. Check that the server is running.';
    }
};

show();
// coming back to this page shows what was changed in Immersive
async function refresh() {
    if (document.querySelector('dialog[open]')) return;
    const now = await read().catch(() => null);
    // nothing new: leave the page as it is, so a playing guide is not cut off
    if (!now || JSON.stringify(now) === JSON.stringify(tour)) return;
    tour = now;
    show();
}
window.addEventListener('pageshow', (e) => { if (e.persisted) refresh(); });
window.addEventListener('focus', refresh);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
