// Headset viewing with WebXR. The tour still runs on this computer; the headset is the screen.
// The headset moves the camera by itself, so the app moves a "rig" that carries the camera.
export function createVr(app, pc, camera, hooks) {
    const rig = new pc.Entity('rig');
    app.root.addChild(rig);
    rig.addChild(camera); // at rest the rig is at zero, so nothing changes on the normal screen

    const buttons = [...document.querySelectorAll('.vrButton')];
    const held = new Map(); // what each controller had pressed on the last frame
    let pins = [];

    // ---------- the button ----------
    function show() {
        const there = Boolean(app.xr?.isAvailable(pc.XRTYPE_VR));
        for (const b of buttons) {
            b.disabled = !there;
            b.textContent = app.xr?.active ? 'Exit VR' : there ? 'View in VR' : 'VR headset not found';
            b.title = there ? 'See the temple in your headset'
                : 'Connect the headset to this computer, start its VR software, then open this page in Chrome or Edge';
        }
    }
    function toggle() {
        if (app.xr.active) return app.xr.end();
        if (!hooks.ready()) return alert('Please wait until the temple has loaded.');
        // the browser only allows this straight from a click
        app.xr.start(camera.camera, pc.XRTYPE_VR, pc.XRSPACE_LOCAL, {
            framebufferScaleFactor: 0.8, // a little less sharp, much smoother
            callback: (err) => { if (err) alert('Could not start VR: ' + err.message); }
        });
    }
    for (const b of buttons) b.onclick = toggle;

    // ---------- pins: the page's buttons cannot be seen inside a headset ----------
    function pin(position, r, g, b) {
        const material = new pc.StandardMaterial();
        material.useLighting = false;
        material.emissive = new pc.Color(r, g, b);
        material.update();
        const e = new pc.Entity('vrPin');
        e.addComponent('render', { type: 'sphere', material });
        e.setLocalScale(0.12, 0.12, 0.12);
        e.setPosition(...position);
        app.root.addChild(e);
        return e;
    }

    if (app.xr) {
        app.xr.on('available:' + pc.XRTYPE_VR, show);
        app.xr.on('start', () => {
            hooks.enter();
            held.clear();
            // from here the headset sets these, measured from the rig
            camera.setLocalPosition(0, 0, 0);
            camera.setLocalEulerAngles(0, 0, 0);
            pins = [...hooks.places().map((p) => pin(p, 0.95, 0.65, 0.2)), ...hooks.sounds().map((p) => pin(p, 0.1, 0.75, 0.4))];
            show();
        });
        app.xr.on('end', () => {
            pins.forEach((p) => p.destroy());
            pins = [];
            rig.setPosition(0, 0, 0);
            rig.setEulerAngles(0, 0, 0);
            show();
        });
    }
    show();

    // ---------- controllers ----------
    const stick = (v) => (Math.abs(v || 0) < 0.2 ? 0 : v);
    const ahead = new pc.Vec3();
    const side = new pc.Vec3();
    const tip = new pc.Vec3();
    const gold = new pc.Color(1, 0.8, 0.3);
    let turned = false; // one snap turn for each push of the stick

    // turn about the head, not about the middle of the room
    function snap(degrees) {
        const { cur, goal } = hooks.pose();
        const head = camera.getPosition();
        const dx = head.x - cur.eye[0];
        const dz = head.z - cur.eye[2];
        const a = degrees * Math.PI / 180;
        const x = head.x - (dx * Math.cos(a) + dz * Math.sin(a));
        const z = head.z - (-dx * Math.sin(a) + dz * Math.cos(a));
        for (const p of [cur, goal]) {
            p.eye[0] = x;
            p.eye[2] = z;
            p.yaw += degrees;
        }
    }
    function walk(right, forward, up) {
        hooks.stopTour();
        ahead.copy(camera.forward);
        ahead.y = 0;
        ahead.normalize();
        side.copy(camera.right);
        side.y = 0;
        side.normalize();
        const { cur, goal } = hooks.pose();
        for (const p of [cur, goal]) {
            p.eye[0] += ahead.x * forward + side.x * right;
            p.eye[1] += up;
            p.eye[2] += ahead.z * forward + side.z * right;
        }
    }

    function controllers(dt) {
        for (const source of app.xr.input.inputSources) {
            const pad = source.gamepad;
            if (!pad) continue;
            // a short beam shows where each controller is
            const origin = source.getOrigin();
            const direction = source.getDirection();
            if (origin && direction) app.drawLine(origin, tip.copy(direction).mulScalar(0.6).add(origin), gold);

            const x = stick(pad.axes[2]);
            const y = stick(pad.axes[3]);
            if (source.handedness === 'left') {
                const step = 1.4 * hooks.pace() * dt;
                if (x || y) walk(x * step, -y * step, 0);
            } else {
                if (y && Math.abs(y) > Math.abs(x)) walk(0, 0, -y * hooks.pace() * dt);
                if (Math.abs(x) > 0.7 && !turned) {
                    turned = true;
                    snap(x > 0 ? -30 : 30);
                } else if (Math.abs(x) < 0.3) {
                    turned = false;
                }
            }

            const now = pad.buttons.map((b) => b.pressed);
            const before = held.get(source) || [];
            const pressed = (i) => now[i] && !before[i];
            if (pressed(0)) hooks.next(source.handedness === 'left' ? -1 : 1); // trigger
            if (pressed(1)) hooks.home(); // grip
            if (pressed(4)) hooks.audio(); // A or X
            if (pressed(5)) hooks.autoTour(); // B or Y
            held.set(source, now);
        }
    }

    // called every frame while the headset is on
    function update(dt) {
        controllers(dt);
        const { cur } = hooks.pose();
        rig.setPosition(...cur.eye);
        rig.setEulerAngles(0, cur.yaw, 0); // looking up and down is left to your head
    }

    return { update };
}
