// A phone or another computer on the Wi-Fi can only look; changes are made on the main computer.
if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) document.documentElement.classList.add('viewer');

addEventListener('DOMContentLoaded', () => {
    const nav = document.querySelector('#bar nav');
    if (!nav) return;
    // on small screens the top bar shows a Menu button that opens the other buttons (mobile.css)
    const menu = document.createElement('button');
    menu.type = 'button';
    menu.id = 'phoneMenu';
    menu.textContent = '\u2630 Menu';
    menu.setAttribute('aria-expanded', 'false');
    const show = (open) => {
        document.body.classList.toggle('phonemenu', open);
        menu.setAttribute('aria-expanded', String(open));
    };
    menu.onclick = () => show(!document.body.classList.contains('phonemenu'));
    nav.append(menu);
    // choosing something, or touching the temple, closes it; the openers of the lists keep it
    nav.addEventListener('click', (e) => {
        if (e.target.closest('button') && !e.target.closest('.opener, #phoneMenu, #sound, #musicBtn, #quality')) show(false);
    });
    document.getElementById('view').addEventListener('pointerdown', () => show(false));

    // touch words instead of mouse and keyboard words
    if (!matchMedia('(pointer: coarse)').matches) return;
    const tips = ['Drag with one finger', 'Pinch with two fingers', 'Tap an audio point', 'Double-tap an object'];
    document.querySelectorAll('#start .tips li').forEach((li, i) => { if (li.lastChild && tips[i]) li.lastChild.textContent = tips[i]; });
});
