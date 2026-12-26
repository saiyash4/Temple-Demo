// A full-body 3D sage who stands beside the story while it plays.
// Built from simple shapes, so there is no model file to download.
export function createSage(app, pc) {
    const layer = new pc.Layer({ name: 'sage' });
    app.scene.layers.push(layer);
    const device = app.graphicsDevice;

    const colour = (r, g, b, glow = 0.18) => {
        const m = new pc.StandardMaterial();
        m.diffuse = new pc.Color(r, g, b);
        m.emissive = new pc.Color(r * glow, g * glow, b * glow);
        m.gloss = 0.25;
        m.update();
        return m;
    };
    const saffron = colour(0.91, 0.42, 0.06);
    const deep = colour(0.72, 0.2, 0.05);
    const skin = colour(0.74, 0.5, 0.33);
    const white = colour(0.93, 0.91, 0.86, 0.25);
    const hair = colour(0.3, 0.27, 0.25);
    const dark = colour(0.12, 0.06, 0.04);
    const red = colour(0.75, 0.05, 0.04, 0.4);
    const wood = colour(0.38, 0.22, 0.1);
    const gold = colour(0.95, 0.72, 0.2, 0.55);

    const ball = pc.Mesh.fromGeometry(device, new pc.SphereGeometry({ radius: 0.5, latitudeBands: 24, longitudeBands: 24 }));
    const tube = (base, peak, height) => pc.Mesh.fromGeometry(device,
        new pc.ConeGeometry({ baseRadius: base, peakRadius: peak, height, capSegments: 32 }));
    const pill = (radius, height) => pc.Mesh.fromGeometry(device,
        new pc.CapsuleGeometry({ radius, height, sides: 20 }));

    const group = (parent, position) => {
        const e = new pc.Entity();
        e.setLocalPosition(...position);
        parent.addChild(e);
        return e;
    };
    const part = (parent, mesh, material, position, scale = [1, 1, 1], angles = [0, 0, 0]) => {
        const e = group(parent, position);
        e.addComponent('render', { meshInstances: [new pc.MeshInstance(mesh, material)], layers: [layer.id] });
        e.setLocalScale(...scale);
        e.setLocalEulerAngles(...angles);
        return e;
    };

    const sage = group(app.root, [0, 0, 0]);
    // stand, feet, robe and body
    part(sage, tube(0.5, 0.46, 0.06), gold, [0, -0.03, 0]);
    for (const x of [-0.11, 0.11]) part(sage, ball, skin, [x, 0.035, 0.2], [0.11, 0.07, 0.22]);
    part(sage, tube(0.33, 0.19, 0.88), saffron, [0, 0.5, 0], [1, 1, 0.8]);
    part(sage, tube(0.335, 0.325, 0.05), deep, [0, 0.09, 0], [1, 1, 0.8]);
    part(sage, pill(0.2, 0.68), saffron, [0, 1.13, 0], [1, 1, 0.75]);
    part(sage, pill(0.055, 0.72), deep, [-0.01, 1.14, 0.12], [1, 1, 0.7], [0, 0, -38]);
    part(sage, tube(0.205, 0.2, 0.07), deep, [0, 0.91, 0], [1, 1, 0.78]);
    // prayer beads in a loop over the chest
    for (let i = 0; i <= 18; i++) {
        const a = Math.PI * i / 18;
        part(sage, ball, wood, [-Math.cos(a) * 0.14, 1.4 - Math.sin(a) * 0.32, 0.135 + Math.sin(a) * 0.04], [0.035, 0.035, 0.035]);
    }

    // head
    const head = group(sage, [0, 1.46, 0]);
    part(sage, tube(0.065, 0.06, 0.1), skin, [0, 1.46, 0]);
    part(head, ball, skin, [0, 0.16, 0], [0.29, 0.33, 0.28]);
    part(head, ball, hair, [0, 0.2, -0.04], [0.32, 0.31, 0.27]);
    part(head, ball, hair, [0, 0.38, -0.02], [0.16, 0.13, 0.16]);
    part(head, tube(0.085, 0.085, 0.025), wood, [0, 0.335, -0.02]);
    for (const x of [-0.052, 0.052]) {
        part(head, ball, dark, [x, 0.17, 0.133], [0.032, 0.024, 0.02]);
        part(head, pill(0.012, 0.075), white, [x, 0.205, 0.136], [1, 1, 1], [0, 0, x < 0 ? 82 : 98]);
    }
    for (const y of [0.235, 0.255, 0.275]) part(head, pill(0.005, 0.09), white, [0, y, 0.128 - (y - 0.235) * 0.45], [1, 1, 1], [0, 0, 90]);
    part(head, ball, red, [0, 0.245, 0.138], [0.028, 0.036, 0.016]);
    part(head, ball, skin, [0, 0.125, 0.145], [0.04, 0.07, 0.045]);
    part(head, tube(0.015, 0.125, 0.3), white, [0, -0.08, 0.1], [1, 1, 0.55]);
    part(head, ball, white, [0, 0.055, 0.09], [0.24, 0.13, 0.14]);
    for (const x of [-0.045, 0.045]) part(head, pill(0.018, 0.1), white, [x, 0.085, 0.155], [1, 1, 1], [0, 0, x < 0 ? 68 : 112]);
    const mouth = part(head, ball, dark, [0, 0.05, 0.18], [0.07, 0.015, 0.02]);
    part(head, tube(0.25, 0.25, 0.015), gold, [0, 0.18, -0.2], [1, 1, 1], [90, 0, 0]);

    // arms: one raised in blessing, one holding a staff
    const right = group(sage, [-0.23, 1.33, 0]);
    part(right, pill(0.07, 0.36), saffron, [-0.04, -0.13, 0.02], [1, 1, 1], [-8, 0, -18]);
    const forearm = group(right, [-0.085, -0.27, 0.04]);
    part(forearm, pill(0.048, 0.3), skin, [0, 0.07, 0.1], [1, 1, 1], [52, 0, 0]);
    part(forearm, ball, skin, [0, 0.19, 0.22], [0.09, 0.13, 0.045]);
    const left = group(sage, [0.23, 1.33, 0]);
    part(left, pill(0.07, 0.36), saffron, [0.05, -0.13, 0.01], [1, 1, 1], [0, 0, 20]);
    part(left, pill(0.048, 0.32), skin, [0.12, -0.33, 0.09], [1, 1, 1], [-42, 0, 8]);
    part(left, ball, skin, [0.14, -0.41, 0.19], [0.09, 0.09, 0.09]);
    part(sage, tube(0.022, 0.018, 1.72), wood, [0.37, 0.86, 0.19]);
    part(sage, ball, wood, [0.37, 1.74, 0.19], [0.08, 0.08, 0.08]);

    const camera = new pc.Entity('sageCamera');
    camera.addComponent('camera', {
        clearColorBuffer: false, // the temple stays visible behind the sage
        fov: 34, nearClip: 0.1, farClip: 20,
        layers: [layer.id], priority: 2
    });
    camera.setPosition(0, 0.9, 3.7);
    camera.enabled = false;
    app.root.addChild(camera);
    for (const [angles, intensity] of [[[50, 30, 0], 1.1], [[30, -55, 0], 0.55]]) {
        const light = new pc.Entity();
        light.addComponent('light', { type: 'directional', intensity, layers: [layer.id] });
        light.setEulerAngles(...angles);
        app.root.addChild(light);
    }

    let time = 0;
    let speaking = 0;
    function update(dt, talking, aspect = 0.6) {
        time += dt;
        // step back far enough that the whole figure fits, head to feet and staff
        const tan = Math.tan(17 * Math.PI / 180);
        camera.setPosition(0.03, 0.9, Math.max(1.08 / tan, 0.52 / (tan * aspect)) + 0.2);
        speaking += ((talking ? 1 : 0) - speaking) * Math.min(1, dt * 4);
        // lips follow an uneven rhythm, like speech
        const open = talking ? Math.abs(Math.sin(time * 11) * Math.sin(time * 4.3)) : 0;
        mouth.setLocalScale(0.07, 0.014 + open * 0.045, 0.02);
        head.setLocalEulerAngles(Math.sin(time * 2.6) * 3 * speaking, Math.sin(time * 0.8) * 7, 0);
        forearm.setLocalEulerAngles(Math.sin(time * 1.9) * 9 * speaking, 0, 0);
        sage.setLocalEulerAngles(0, Math.sin(time * 0.5) * 9, 0);
        sage.setLocalScale(1, 1 + Math.sin(time * 1.8) * 0.004, 1);
    }

    return { camera, update };
}
