"use strict";
// Renderer for the floating icon: status display plus drag-to-move.
(() => {
    const icon = document.getElementById('icon');
    const label = document.getElementById('label');
    const status = document.getElementById('status');
    const pill = icon.querySelector('.pill');
    const bars = Array.from(icon.querySelectorAll('.g-bars rect'));
    const LABEL = {
        listening: 'Listening',
        processing: 'Finishing dictation…',
        done: 'Inserted',
        error: 'Something went wrong',
    };
    const STATES = ['idle', 'listening', 'processing', 'done', 'error', 'reminder'];
    const IDLE_FADE_MS = 5000;
    let state = 'idle';
    let fadeTimer;
    let activeSince = null;
    let elapsedTimer;
    let activeLabel = '';
    let doneLabel = null;
    const running = s => s === 'listening' || s === 'processing';
    const elapsedText = () => {
        const sec = Math.max(0, Math.floor((Date.now() - activeSince) / 1000));
        return sec < 60 ? sec + 's' : Math.floor(sec / 60) + 'm ' + (sec % 60) + 's';
    };
    const paintElapsed = () => {
        if (!running(state) || activeSince === null || !activeLabel || /no mic audio|mic is muted/i.test(activeLabel)) return;
        fitLabel(activeLabel + ' · ' + elapsedText(), false);
    };
    function scheduleFade() {
        clearTimeout(fadeTimer);
        if (state !== 'idle' || icon.matches(':hover') || document.activeElement === icon || start)
            return;
        fadeTimer = setTimeout(() => {
            if (state !== 'idle' || icon.matches(':hover') || document.activeElement === icon || start)
                return;
            icon.classList.add('faded');
        }, IDLE_FADE_MS);
    }
    // --- status ---
    const recent = bars.map(() => 0); // trailing loudness, newest last: the bars read as a waveform
    const paint = () => bars.forEach((b, i) => (b.style.transform = `scaleY(${(0.2 + 0.8 * recent[i]).toFixed(2)})`));
    const clearBarTransforms = () => bars.forEach((bar) => bar.style.removeProperty('transform'));
    const resetWaveform = () => {
        recent.fill(0);
        icon.classList.remove('has-audio', 'mic-silent');
        icon.style.removeProperty('--level');
        clearBarTransforms();
    };
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const motion = getComputedStyle(document.documentElement);
    const dotWidth = 40;
    // The label starts 37px in, after the glyph and gap, with 13px of space at the end.
    const labelClearance = 50;
    let pillWidth = dotWidth;
    let resize;
    function fitLabel(text, animateText = true) {
        if (label.textContent === text)
            return;
        if (!animateText && label.firstElementChild) label.firstElementChild.textContent = text;
        else {
            const value = document.createElement('span');
            value.className = 'label-in';
            value.textContent = text;
            label.replaceChildren(value);
        }
        icon.classList.toggle('open', text !== '');
        // Measure only when the message changes. Animate the rendered shell from its current size.
        const nextWidth = text ? label.offsetWidth + labelClearance : dotWidth;
        if (nextWidth === pillWidth)
            return;
        const transform = getComputedStyle(pill).transform;
        const previousWidth = pillWidth * (transform === 'none' ? 1 : new DOMMatrixReadOnly(transform).a);
        resize?.cancel();
        pillWidth = nextWidth;
        icon.style.setProperty('--pill-width', `${nextWidth}px`);
        flowApi.overlay.pill(nextWidth); // the part of the window that takes the mouse follows the pill
        icon.style.setProperty('--glyph-x', `${(dotWidth - nextWidth) / 2}px`);
        if (!reduced.matches) {
            resize = pill.animate([{ transform: `scaleX(${previousWidth / nextWidth})` }, { transform: 'none' }], {
                duration: parseFloat(motion.getPropertyValue('--motion-slow')),
                easing: motion.getPropertyValue('--ease-enter').trim(),
            });
        }
    }
    flowApi.overlay.onStatus((s) => {
        const previous = state;
        state = s.state === 'hidden' ? 'idle' : s.state;
        const stopAsk = s.quickAsk === true && running(state);
        icon.setAttribute('aria-label', stopAsk ? 'Stop Quick Ask; drag to move' : 'Open Flow settings; drag to move');
        icon.title = stopAsk ? 'Click to stop Quick Ask' : 'Open Flow settings';
        clearTimeout(fadeTimer);
        icon.classList.remove('faded');
        if (state !== previous) {
            icon.classList.remove(...STATES);
            icon.classList.add(state);
        }
        const text = state === 'idle' ? 'Flow settings' : (s.message ?? LABEL[state] ?? '');
        if (running(state)) {
            if (!running(previous) || activeSince === null) activeSince = Date.now();
            activeLabel = text;
            fitLabel(/no mic audio|mic is muted/i.test(text) ? text : text + ' · ' + elapsedText());
            if (!elapsedTimer) elapsedTimer = setInterval(paintElapsed, 1000);
        } else {
            clearInterval(elapsedTimer); elapsedTimer = undefined;
            const completed = state === 'done' && running(previous) && activeSince !== null;
            if (completed && text) doneLabel = { base:text, label:text + ' · ' + elapsedText() };
            else if (state !== 'done' || previous !== 'done' || doneLabel?.base !== text) doneLabel = null;
            fitLabel(doneLabel?.label ?? text);
            activeSince = null; activeLabel = '';
        }
        const announcement = state === 'idle' ? '' : state === 'reminder' ? (text ? `${text} reminders due` : 'One reminder due') : text;
        if (status.textContent !== announcement)
            status.textContent = announcement;
        if (previous === 'listening' && state !== 'listening')
            resetWaveform();
        if (state === 'listening') {
            const silent = s.message === 'No mic audio' || s.message === 'Mic is muted';
            icon.classList.toggle('mic-silent', silent);
        }
        scheduleFade();
    });
    flowApi.overlay.onWake(() => {
        icon.classList.remove('faded');
        scheduleFade();
    });
    flowApi.overlay.onLevel((v) => {
        if (state !== 'listening' || reduced.matches)
            return;
        recent.shift();
        recent.push(v);
        const hasAudio = recent.some((x) => x > 0.03);
        icon.classList.toggle('has-audio', hasAudio);
        if (hasAudio) {
            paint();
        }
        else {
            clearBarTransforms();
        }
        icon.style.setProperty('--level', v.toFixed(2)); // the ring around the pill swells with the voice
    });
    reduced.addEventListener('change', () => {
        resize?.cancel();
        resetWaveform();
    });
    // --- drag to move (the window is click-through everywhere except over the icon) ---
    let start = null;
    let moved = false;
    icon.addEventListener('pointerenter', () => {
        clearTimeout(fadeTimer);
    });
    icon.addEventListener('pointerleave', () => {
        scheduleFade();
    });
    icon.addEventListener('pointerdown', (e) => {
        if (e.button !== 0)
            return;
        clearTimeout(fadeTimer);
        icon.setPointerCapture(e.pointerId);
        start = { x: e.screenX, y: e.screenY };
        moved = false;
        flowApi.overlay.dragStart();
    });
    icon.addEventListener('pointermove', (e) => {
        if (!start)
            return;
        const dx = e.screenX - start.x;
        const dy = e.screenY - start.y;
        if (!moved && Math.hypot(dx, dy) < 4)
            return; // a click, not a drag
        moved = true;
        icon.classList.add('dragging');
        flowApi.overlay.drag(dx, dy);
    });
    const end = (event) => {
        if (!start)
            return;
        start = null;
        icon.classList.remove('dragging');
        if (moved || event.type !== 'pointerup')
            flowApi.overlay.dragEnd();
        else
            flowApi.overlay.click();
        scheduleFade();
    };
    icon.addEventListener('pointerup', end);
    icon.addEventListener('pointercancel', end);
    icon.addEventListener('focus', () => {
        clearTimeout(fadeTimer);
        icon.classList.remove('faded');
    });
    icon.addEventListener('blur', scheduleFade);
    icon.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ')
            return;
        event.preventDefault();
        if (!start && !event.repeat)
            flowApi.overlay.click();
    });
    // Capture lost without a release (focus taken, a window popped up): end the drag, and it is not a click.
    icon.addEventListener('lostpointercapture', end);
})();
//# sourceMappingURL=overlay.js.map
