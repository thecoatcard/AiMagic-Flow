"use strict";
(() => {
    const api = flowApi.settings;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const $ = (id) => document.getElementById(id);
    const on = (id, ev, fn) => $(id).addEventListener(ev, fn);
    const say = (el, text, err = false) => {
        el.textContent = text;
        el.classList.toggle('err', err);
    };
    // Wait for this element's CSS motion, including when it is cancelled by navigation.
    const afterMotion = async (el) => {
        await Promise.allSettled(el.getAnimations().map((animation) => animation.finished));
    };
    const failure = (text) => () => toast(text, 'err');
    window.showFlowError = (text) => toast(text, 'err');
    // ---------- toasts ----------
    const CHECK = '<svg aria-hidden="true" viewBox="0 0 20 20"><path d="M4 10.5l4 4 8-9"/></svg>';
    const WARN = '<svg aria-hidden="true" viewBox="0 0 20 20"><path d="M10 4v7M10 15.5v.5"/></svg>';
    function toast(text, kind = 'ok') {
        const host = $('toasts');
        while (host.children.length >= 3)
            host.firstElementChild?.remove();
        const t = document.createElement('div');
        t.className = `toast ${kind}`;
        t.innerHTML = kind === 'ok' ? CHECK : WARN; // static markup only; the message is added as text
        t.append(document.createTextNode(text));
        host.append(t);
        setTimeout(() => {
            t.classList.add('leaving');
            void afterMotion(t).then(() => t.remove());
        }, kind === 'err' ? 4200 : 2200);
    }
    const busy = (btn, v) => {
        btn.classList.toggle('busy', v);
        btn.disabled = v;
        btn.setAttribute('aria-busy', String(v));
    };
    // ---------- navigation ----------
    const nav = $('nav');
    const navButtons = Array.from(nav.querySelectorAll('button[data-page]'));
    const indicator = nav.querySelector('.nav-ind');
    const pageHooks = {};
    const main = $('settings-main');
    const exitLayer = $('page-exit');
    const motion = getComputedStyle(document.documentElement);
    let activePage = $('page-chat');
    const primaryPages = new Set(['chat', 'chat-history', 'tasks', 'skills', 'settings']);
    let finishExit;
    let stopRecordingShortcut;
    // Keep navigation motion inside the pane so dialogs and toasts can animate independently.
    function showPage(section) {
        if (activePage === section)
            return;
        finishExit?.();
        const previous = activePage;
        const scroll = main.scrollTop;
        exitLayer.hidden = false;
        exitLayer.append(previous);
        exitLayer.scrollTop = scroll;
        section.hidden = false;
        activePage = section;
        const fade = exitLayer.animate([{ opacity: 1 }, { opacity: 0 }], {
            duration: parseFloat(motion.getPropertyValue('--motion-fast')),
            easing: motion.getPropertyValue('--ease-exit').trim(),
            fill: 'forwards',
        });
        const finish = () => {
            if (finishExit !== finish)
                return;
            finishExit = undefined;
            exitLayer.hidden = true;
            previous.hidden = true;
            main.append(previous);
            fade.cancel();
        };
        finishExit = finish;
        void fade.finished.then(finish, finish);
    }
    const shell = document.querySelector('.shell');
    const subnav = $('settings-subnav');
    const subnavItems = Array.from(subnav.querySelectorAll('[data-nav-item]'));
    let lastSettingsPage = 'account';
    function go(page, focusContent = false, anchor) {
        // The old settings hub is gone: "settings" opens the last section used.
        if (page === 'settings')
            page = lastSettingsPage;
        const section = $('page-' + page);
        if (!section)
            return;
        stopRecordingShortcut?.();
        if (keyTestActive) {
            endKeyTest();
            say(keyTestMsg, '');
        }
        const navPage = primaryPages.has(page) ? page : 'settings';
        const inSettings = navPage === 'settings';
        if (inSettings)
            lastSettingsPage = page;
        shell.classList.toggle('in-settings', inSettings);
        subnav.hidden = !inSettings;
        const currentAnchor = anchor === 'app-shortcuts-title' ? anchor : undefined;
        subnavItems.forEach((item) => {
            const here = inSettings && item.dataset.settingsPage === page && item.dataset.settingsAnchor === currentAnchor;
            if (here)
                item.setAttribute('aria-current', 'page');
            else
                item.removeAttribute('aria-current');
        });
        const primaryNavButtons = navButtons.filter((button) => button.dataset.page !== 'settings');
        navButtons.forEach((button) => {
            if (button.dataset.page === navPage) {
                button.setAttribute('aria-current', 'page');
            }
            else
                button.removeAttribute('aria-current');
        });
        indicator.style.visibility = navPage === 'settings' ? 'hidden' : 'visible';
        if (navPage !== 'settings')
            indicator.style.setProperty('--nav-index', String(primaryNavButtons.findIndex((button) => button.dataset.page === navPage)));
        showPage(section);
        document.dispatchEvent(new CustomEvent('flow-page-change', { detail: { page } }));
        if (page === 'chat') paintDictation();
        main.scrollTop = 0;
        if (focusContent) {
            const target = (anchor && section.contains($(anchor)) && $(anchor)) || section.querySelector('h1') || section;
            target.tabIndex = -1;
            target.focus({ preventScroll: true });
            if (anchor)
                target.scrollIntoView({ block: 'start' });
        }
        pageHooks[page]?.();
    }
    window.navigateFlowPage = go;
    navButtons.forEach((b) => b.addEventListener('click', (e) => go(b.dataset.page, e.detail === 0)));
    document.querySelectorAll('[data-settings-page]').forEach((button) => button.addEventListener('click', () => go(button.dataset.settingsPage, true, button.dataset.settingsAnchor)));
    on('subnav-back', 'click', () => go('chat', true));
    // Filter the sidebar as the user types, hiding groups that end up empty.
    on('subnav-search', 'input', () => {
        const q = $('subnav-search').value.trim().toLowerCase();
        let shown = 0;
        subnavItems.forEach((item) => {
            const hit = !q || `${item.textContent} ${item.title}`.toLowerCase().includes(q);
            item.hidden = !hit;
            if (hit)
                shown++;
        });
        subnav.querySelectorAll('.subnav-group').forEach((g) => { g.hidden = !g.querySelector('[data-nav-item]:not([hidden])'); });
        subnav.querySelector('.subnav-empty').hidden = shown > 0;
    });
    // ---------- segmented controls ----------
    function seg(id, pick) {
        const el = $(id);
        const buttons = Array.from(el.querySelectorAll('button'));
        el.style.setProperty('--count', String(buttons.length));
        const paint = (value) => {
            const selected = buttons.findIndex((b) => b.dataset.v === value);
            buttons.forEach((b, index) => {
                b.setAttribute('aria-checked', String(index === selected));
                b.tabIndex = index === Math.max(0, selected) ? 0 : -1;
            });
            el.toggleAttribute('data-ready', selected >= 0);
            el.style.setProperty('--selected', String(Math.max(0, selected)));
        };
        const choose = (button) => {
            if (button.disabled || button.getAttribute('aria-checked') === 'true')
                return;
            const value = button.dataset.v;
            paint(value);
            pick(value);
        };
        buttons.forEach((button, index) => {
            button.addEventListener('click', () => choose(button));
            button.addEventListener('keydown', (event) => {
                const previous = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
                if (!previous && event.key !== 'ArrowRight' && event.key !== 'ArrowDown')
                    return;
                event.preventDefault();
                const next = buttons[(index + (previous ? -1 : 1) + buttons.length) % buttons.length];
                next.focus();
                choose(next);
            });
        });
        paint('');
        return paint;
    }
    // ---------- settings ----------
    const hotkey = $('hotkey');
    const mic = $('mic');
    const autostart = $('autostart');
    const save = (patch, message = 'Saved') => {
        if ((patch.hotkey && patch.hotkey === latest?.app.askHotkey) ||
            (patch.askHotkey && patch.askHotkey === latest?.app.hotkey)) {
            hotkey.value = latest.app.hotkey;
            toast('Dictation and Quick Ask need different shortcuts. Choose another combination.', 'err');
            return;
        }
        if (patch.hotkey && keyTestActive) { endKeyTest(); say(keyTestMsg, ''); }
        void api.set(patch).then((s) => {
            apply(s);
            toast(message);
        }).catch(() => {
            if (latest) apply(latest);
            toast('Could not save this setting. Try again.', 'err');
        });
    };
    const setMode = seg('mode', (v) => save({ mode: v }));
    const setOverlay = seg('overlay', (v) => save({ overlay: v }));
    function selectMic(id) {
        if (id && !Array.from(mic.options).some((o) => o.value === id))
            mic.add(new Option('Saved microphone (not found right now)', id));
        mic.value = id;
    }
    let signedIn;
    let sessionEmail;
    let micCheckVersion = 0;
    let status;
    let statusVersion = 0;
    let doneTimer;
    function paintDictation() {
        if (!latest) return;
        const { app, hotkeys } = latest;
        const key = hotkeys.find((h) => h.id === app.hotkey)?.label ?? app.hotkey;
        const tap = app.mode === 'toggle' || app.hotkey === 'F23';
        const shortcut = `${tap ? 'Tap' : 'Hold'} ${key} to dictate`;
        const directions = tap
            ? `Tap ${key} to start, then tap again to stop.`
            : `Hold ${key} while speaking, then release to insert your words.`;
        $('dictation-instructions').textContent = `Place your cursor in a text field. ${directions}`;
        if ($('welcome-dictation')) $('welcome-dictation').textContent = directions;
        const state = status?.state;
        const active = state === 'listening' || state === 'processing';
        const retry = status?.canRetry === true && !active;
        const labels = { listening: 'Listening', processing: 'Finishing dictation…', done: status?.canCopy ? 'Transcription ready to copy' : 'Inserted', error: 'Dictation failed' };
        const message = status?.message || labels[state] || '';
        $('dictation-feedback').hidden = !message;
        $('dictation-feedback').classList.toggle('err', state === 'error');
        $('dictation-status').textContent = message;
        $('retry-last').hidden = $('discard-retry').hidden = $('dictation-retry-note').hidden = !retry;
        $('copy-last').hidden = !status?.canCopy || active;
        $('dismiss-dictation').hidden = active || retry;
        $('raildot').className = `dot ${latest.signedIn && state !== 'error' ? 'ok' : 'warn'}`;
        $('railtext').textContent = !latest.signedIn ? 'Sign in to dictate'
            : retry || status?.canCopy ? 'Recover dictation'
            : state === 'error' ? 'Check dictation'
            : message || shortcut;
    }
    function receiveStatus(next) {
        statusVersion++;
        clearTimeout(doneTimer);
        status = next?.state === 'hidden' || signedIn === false ? undefined : next;
        paintDictation();
        if (status?.state === 'done') {
            if (!guide.hidden && activePage === $('page-dictation')) refreshGuide();
            if (!status.canCopy && !status.canRetry) doneTimer = setTimeout(() => receiveStatus(null), 3000);
        }
    }
    api.onStatus?.(receiveStatus);
    on('dismiss-dictation', 'click', () => receiveStatus(null));
    async function recoverRecording(retry) {
        if (!status?.canRetry) return;
        const version = statusVersion;
        const btn = $(retry ? 'retry-last' : 'discard-retry');
        $('retry-last').disabled = $('discard-retry').disabled = true;
        busy(btn, true);
        try {
            if (retry) {
                const result = await api.retryLast();
                if (!result?.ok && version === statusVersion) toast(result?.error || 'Could not retry transcription.', 'err');
            } else {
                await api.discardRetry();
                if (version === statusVersion) receiveStatus(null);
            }
        } catch {
            if (version === statusVersion) toast(retry ? 'Could not retry transcription.' : 'Could not discard recording.', 'err');
        } finally {
            busy(btn, false);
            $('retry-last').disabled = $('discard-retry').disabled = false;
        }
    }
    on('retry-last', 'click', () => void recoverRecording(true));
    on('discard-retry', 'click', () => void recoverRecording(false));
    on('copy-last', 'click', async () => {
        if (!status?.canCopy) return;
        const btn = $('copy-last');
        busy(btn, true);
        try {
            if (await api.copyLast()) toast('Dictation copied. Paste it with Ctrl+V.');
            else toast('This dictation is no longer available.', 'err');
        } catch { toast('Could not copy. Try again.', 'err'); }
        finally { busy(btn, false); }
    });
    let privateUiEpoch=0,privateSessionKey=null;
    function syncSession(session) {
        signedIn=!!session?.authenticated;
        const nextPrivateKey=signedIn?JSON.stringify([session?.baseUrl??'',session?.user?.accountId??session?.email??'',session?.privateStorageRevision??null]):null;
        if(nextPrivateKey!==privateSessionKey){
            privateSessionKey=nextPrivateKey;privateUiEpoch++;
            personal=undefined;personalWrites=Promise.resolve();fresh='';historyRequest++;
            for(const id of ['dict','snips','apptones','recent','remlist','notelist','histlist','histlearn','u-chart'])$(id)?.replaceChildren();
            for(const id of ['term','hint','trigger','expansion','appname','style','samples','histq','outputLanguage'])if($(id))$(id).value='';
            for(const id of ['u-dict','u-min','u-cost','u-stt','u-cleanup','u-detail','usagesub','stylemsg','memory-status','history-status','usage-status'])if($(id))$(id).textContent='';
            if($('usage-summary'))$('usage-summary').hidden=true;
            $('toasts')?.replaceChildren();
            latest=undefined;
            const epoch=privateUiEpoch;
            void api.get().then(s=>{if(epoch===privateUiEpoch)apply(s);}).catch(()=>{});
        }

        if (!signedIn || (sessionEmail && sessionEmail !== session.email)) {
            receiveStatus(null);
            if (keyTestActive) endKeyTest();
            say(keyTestMsg, '');
            micCheckVersion++;
            say($('recresult'), '');
        }
        sessionEmail = session?.email;
        if (latest) apply(latest);
    }
    window.api.onSessionChanged(syncSession);
    window.api.onRevoked(() => syncSession(null));
    function apply(s) {
        if (signedIn !== undefined) s = { ...s, signedIn };
        const custom = !s.hotkeys.some((h) => h.id === s.app.hotkey);
        hotkey.replaceChildren(...s.hotkeys.map((h) => new Option(h.label, h.id, false, h.id === s.app.hotkey)), ...(custom ? [new Option(`Custom: ${s.app.hotkey}`, s.app.hotkey, false, true)] : []));
        const tapOnly = s.app.hotkey === 'F23';
        setMode(tapOnly ? 'toggle' : s.app.mode);
        $('mode').querySelector('[data-v="hold"]').disabled = tapOnly;
        $('listening-help').textContent = tapOnly ? 'The Copilot key only supports tap to start and stop. Choose another shortcut to hold to talk.'
            : s.app.mode === 'toggle' ? 'Press once to start recording and again to insert your words.'
            : 'Release to finish. A quick tap keeps recording until you tap again.';
        setOverlay(s.app.overlay);
        autostart.setAttribute('aria-checked', String(s.app.autostart));
        autostart.disabled = !s.packaged;
        $('keephistory').setAttribute('aria-checked', String(s.app.keepHistory));
        $('askusesnotes').setAttribute('aria-checked', String(s.app.askUsesNotes));
        latest = s;
        if(s.privateStorage?.available===false){for(const id of ['memory-status','history-status','usage-status'])say($(id),s.privateStorage.reason,true);}
        $('aimagic-key-banner').hidden = s.signedIn;
        renderGuide();
        $('editselection').setAttribute('aria-checked', String(s.app.editSelection !== false));
        $('usecontext').setAttribute('aria-checked', String(s.app.useWindowContext));
        $('askkey').textContent = s.app.askHotkey || 'Off';
        if ($('sc-val-quickAsk')) $('sc-val-quickAsk').textContent = s.app.askHotkey || 'Off';
        if ($('sc-off-quickAsk')) $('sc-off-quickAsk').hidden = !s.app.askHotkey;
        if (!s.app.askHotkey && document.activeElement === $('askoff'))
            $('recask').focus();
        if (!s.app.askHotkey && document.activeElement === $('sc-off-quickAsk'))
            $('sc-rec-quickAsk')?.focus();
        $('askoff').style.display = s.app.askHotkey ? '' : 'none';
        $('soundcues').setAttribute('aria-checked', String(s.app.soundCues));
        $('mutewhile').setAttribute('aria-checked', String(s.app.muteWhileDictating));
        $('autonote').textContent = s.packaged
            ? 'Launch Flow quietly in the tray when you sign in.'
            : 'Works in the built app only, not in development runs.';
        selectMic(s.app.micDeviceId);
        $('rate').value = String(s.app.sttUsdPerHour);
        paintDictation();
    }
    hotkey.addEventListener('change', () => save({ hotkey: hotkey.value }, 'Hotkey saved'));
    // Test my key: some keys (a laptop Copilot key) report press and release together and cannot be held.
    const keyTestBtn = $('keytestbtn');
    const keyTestMsg = $('keytestmsg');
    let keyTestActive = false;
    let keyDownAt = 0;
    let keyRepeats = 0;
    let keyTestTimer;
    let keyTestRun = 0;
    const endKeyTest = () => {
        keyTestActive = false;
        void Promise.resolve(api.stopKeyTest?.()).catch(failure('Could not stop the key test.'));
        clearTimeout(keyTestTimer);
        keyTestBtn.textContent = 'Test my key';
    };
    api.onKeyTest((e) => {
        if (!keyTestActive)
            return;
        if (e.type === 'down') {
            if (keyDownAt)
                keyRepeats++; // the system repeats a key that is really being held
            else
                keyDownAt = e.at;
            say(keyTestMsg, 'Holding…');
            return;
        }
        if (!keyDownAt)
            return;
        const ms = e.at - keyDownAt;
        endKeyTest();
        if (latest?.app.hotkey === 'F23' || latest?.app.mode === 'toggle')
            say(keyTestMsg, 'Shortcut detected. Tap once to start and again to stop.');
        else if (ms < 150 && keyRepeats === 0)
            say(keyTestMsg, `Only ${ms} ms detected. Hold for two seconds and try again. If this key only sends taps, choose “Press to start and stop”.`, true);
        else
            say(keyTestMsg, `Held for ${(ms / 1000).toFixed(1)} seconds. This key works for hold-to-talk.`);
    });
    keyTestBtn.addEventListener('click', () => {
        if (keyTestActive) {
            endKeyTest();
            say(keyTestMsg, '');
            return;
        }
        stopRecordingShortcut?.();
        keyTestActive = true;
        keyDownAt = 0;
        keyRepeats = 0;
        keyTestBtn.textContent = 'Cancel test';
        say(keyTestMsg, latest?.app.hotkey === 'F23' || latest?.app.mode === 'toggle'
            ? 'Tap your dictation shortcut once.' : 'Hold your shortcut for two seconds, then let go.');
        const run = ++keyTestRun;
        void api.startKeyTest().catch(() => {
            if (run === keyTestRun && keyTestActive) {
                endKeyTest();
                say(keyTestMsg, 'Could not start the key test. Try again.', true);
            }
        });
        keyTestTimer = setTimeout(() => {
            endKeyTest();
            say(keyTestMsg, 'No key press was seen. Check that the right hotkey is selected.', true);
        }, 20_000);
    });
    // Record a combination: hold modifiers, press a key. Esc cancels.
    const keyName = (code) => {
        const m = /^Key([A-Z])$/.exec(code) ?? /^Digit(\d)$/.exec(code);
        if (m)
            return m[1];
        if (/^F([1-9]|1\d|2[0-4])$/.test(code))
            return code;
        const named = new Set([
            'Space',
            'Enter',
            'Tab',
            'Backspace',
            'Delete',
            'Insert',
            'Home',
            'End',
            'PageUp',
            'PageDown',
            'ArrowUp',
            'ArrowDown',
            'ArrowLeft',
            'ArrowRight',
        ]);
        return named.has(code) ? code : undefined;
    };
    /** Wires a "Record shortcut" button to a setting that holds a combination like Ctrl+Alt+D. */
    function shortcutRecorder(button, field) {
        const idle = 'Record shortcut';
        const stop = () => {
            stopRecordingShortcut = undefined;
            button.textContent = idle;
            window.removeEventListener('keydown', onKey, true);
        };
        function onKey(e) {
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'Escape')
                return stop();
            if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key))
                return; // wait for the real key
            const mods = [
                e.ctrlKey && 'Ctrl',
                e.altKey && 'Alt',
                e.shiftKey && 'Shift',
                e.metaKey && 'Win',
            ];
            const name = keyName(e.code);
            if (!name)
                return toast('That key cannot be used in a shortcut', 'err');
            if (!mods.some(Boolean))
                return toast('Hold Ctrl, Alt or Shift with the key', 'err');
            stop();
            const combo = [...mods.filter(Boolean), name].join('+');
            save({ [field]: combo }, 'Shortcut saved');
        }
        button.addEventListener('click', () => {
            if (button.textContent !== idle)
                return stop();
            stopRecordingShortcut?.();
            if (keyTestActive) { endKeyTest(); say(keyTestMsg, ''); }
            stopRecordingShortcut = stop;
            button.textContent = 'Press your shortcut… (Esc to cancel)';
            window.addEventListener('keydown', onKey, true);
        });
    }
    shortcutRecorder($('rechotkey'), 'hotkey');
    shortcutRecorder($('recask'), 'askHotkey');
    on('askoff', 'click', () => save({ askHotkey: '' }, 'Quick Ask is off'));
    if ($('sc-rec-quickAsk')) shortcutRecorder($('sc-rec-quickAsk'), 'askHotkey');
    if ($('sc-off-quickAsk')) on('sc-off-quickAsk', 'click', () => save({ askHotkey: '' }, 'Quick Ask is off'));
    mic.addEventListener('change', () => {
        say($('recresult'), '');
        say($('mic-check-state'), 'Ready when you are.');
        $('rec').textContent = 'Start check';
        levels.fill(0);
        kick();
        save({ micDeviceId: mic.value, micChecked: false }, 'Microphone saved');
    });
    autostart.addEventListener('click', () => save({ autostart: autostart.getAttribute('aria-checked') !== 'true' }));
    on('resetpos', 'click', () => save({ overlayPos: null }, 'Icon moved back'));
    on('refreshmics', 'click', () => {
        const btn = $('refreshmics');
        busy(btn, true);
        $('rec').disabled = true;
        void api
            .listMics()
            .then((list) => {
            const keep = mic.value;
            mic.replaceChildren(new Option('System default', ''), ...list.map((d) => new Option(d.label, d.id)));
            selectMic(keep);
            toast(list.length
                ? `Found ${list.length} microphone${list.length === 1 ? '' : 's'}`
                : 'No microphones found', list.length ? 'ok' : 'err');
        })
            .catch(failure('Could not find microphones. Try again.'))
            .finally(() => { busy(btn, false); $('rec').disabled = false; });
    });
    // ---------- microphone check: a live trace of the real mic level ----------
    const BARS = 64;
    const levels = new Array(BARS).fill(0);
    let lastPush = -Infinity;
    let recording = false;
    let sampleTimer;
    let frame = 0;
    const canvas = $('wave');
    const scope = $('scope');
    const g = canvas.getContext('2d');
    function draw() {
        frame = 0;
        if (activePage !== $('page-dictation'))
            return;
        const dpr = window.devicePixelRatio || 1;
        const w = canvas.clientWidth;
        const h = canvas.clientHeight;
        if (canvas.width !== Math.round(w * dpr)) {
            canvas.width = Math.round(w * dpr);
            canvas.height = Math.round(h * dpr);
        }
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, w, h);
        const css = getComputedStyle(document.documentElement);
        g.fillStyle = css.getPropertyValue(recording ? '--rec' : '--accent-color').trim() || '#3b82f6';
        const step = w / BARS;
        const slide = reducedMotion.matches ? 0 : Math.min(1, (performance.now() - lastPush) / 100); // glide between 100 ms samples
        for (let i = 0; i < BARS; i++) {
            const bh = Math.max(2, levels[i] * h * 0.92);
            g.globalAlpha = 0.25 + 0.75 * (i / BARS);
            g.beginPath();
            g.roundRect((i - slide) * step + step * 0.2, (h - bh) / 2, step * 0.6, bh, step * 0.3);
            g.fill();
        }
        g.globalAlpha = 1;
        // Once the latest sample has slid into place there is nothing left to animate.
        if (recording && !reducedMotion.matches && slide < 1)
            frame = requestAnimationFrame(draw);
    }
    const kick = () => {
        if (!frame && activePage === $('page-dictation'))
            frame = requestAnimationFrame(draw);
    };
    api.onLevel((v) => {
        if (!recording) return;
        // Start the five-second countdown on actual input, not during device startup.
        if (!sampleTimer) {
            scope.classList.add('live');
            sampleTimer = setTimeout(() => {
                recording = false;
                scope.classList.remove('live');
                say($('mic-check-state'), 'Transcribing sample…');
                kick();
            }, 5000);
        }
        levels.push(Math.max(0, Math.min(1, Number(v) || 0)));
        levels.shift();
        lastPush = performance.now();
        kick();
    });
    window.addEventListener('resize', kick);
    on('rec', 'click', () => {
        const btn = $('rec');
        stopRecordingShortcut?.();
        if (keyTestActive) { endKeyTest(); say(keyTestMsg, ''); }
        const version = ++micCheckVersion;
        let complete = false;
        say($('recresult'), '');
        say($('mic-check-state'), 'Starting microphone…');
        btn.textContent = 'Checking…';
        busy(btn, true);
        mic.disabled = $('refreshmics').disabled = true;
        levels.fill(0);
        recording = true;
        kick();
        void api.recordDebug(5).then((r) => {
            if (version !== micCheckVersion) return;
            const box = document.createElement('div');
            box.className = `result${r.ok && r.text?.trim() ? '' : ' err'}`;
            if (!r.ok) {
                box.textContent = r.error === 'Busy' ? 'Finish your current recording or dictation, then check again.' : r.error || 'The check failed.';
            }
            else if (!r.text?.trim()) {
                box.textContent = 'No speech heard. Check your microphone selection and Windows microphone permissions.';
            }
            else {
                complete = true;
                box.textContent = r.text;
                void api.set({ micChecked: true }).then(apply).catch(failure('Could not save the microphone check result.'));
                const small = document.createElement('small');
                small.textContent = r.timedOut ? 'Partial transcript. The final result took too long.'
                    : Number.isFinite(r.finalizeMs) ? `Ready ${Math.round(r.finalizeMs)} ms after recording stopped.` : 'Microphone check complete.';
                box.append(small);
            }
            $('recresult').replaceChildren(box);
        }).catch(() => {
            if (version === micCheckVersion) say($('recresult'), 'Could not complete the microphone check. Try again.', true);
        })
          .finally(() => {
            recording = false;
            clearTimeout(sampleTimer);
            sampleTimer = undefined;
            scope.classList.remove('live');
            say($('mic-check-state'), complete && version === micCheckVersion ? 'Check complete.' : 'Ready when you are.');
            busy(btn, false);
            mic.disabled = $('refreshmics').disabled = false;
            btn.textContent = 'Check again';
            kick();
        });
    });
    // ---------- words and tone ----------
    const TONES = ['casual', 'professional', 'literal', 'code'];
    const toneSelect = (sel, value) => sel.replaceChildren(...TONES.map((t) => new Option(t[0].toUpperCase() + t.slice(1), t, false, t === value)));
    let personal;
    const cleanupHelp = {
        none: 'Paste the raw transcript. Spoken line breaks and saved snippets still work.',
        auto: 'Leave clean speech alone; use Light for small fixes and Medium only when wording is tangled.',
        light: 'Remove fillers, accidental repeats and clear false starts; fix grammar with minimal rewriting.',
        medium: 'Also reword tangled phrases for clarity and concision while keeping your meaning.',
    };
    const setCleanupLevel = seg('cleanupLevel', (value) => {
        $('cleanupHelp').textContent = cleanupHelp[value];
        savePersonal({ cleanupLevel: value }, '', 'Cleanup level saved');
    });
    const hindiHelp = {
        hinglish: 'Hindi speech is typed in English letters, like “main kal office jaunga”.',
        devanagari: 'Hindi speech is typed in Devanagari, like “मैं कल ऑफिस जाऊँगा”.',
    };
    const setHindiOutput = seg('hindiOutput', (value) => {
        $('hindiHelp').textContent = hindiHelp[value];
        savePersonal({ hindiOutput: value }, '', 'Hindi style saved');
    });
    on('smartformat', 'click', () => savePersonal({ smartFormatting: $('smartformat').getAttribute('aria-checked') !== 'true' }, '', 'Formatting saved'));
    $('outputLanguage').addEventListener('change', (e) => savePersonal({ outputLanguage: e.target.value }, '', 'Writing language saved'));
    let fresh = ''; // key of the row the user just added, so only that row animates in
    function listRow(key, name, note, onRemove, extra) {
        const li = document.createElement('li');
        li.dataset.key = key;
        if (key === fresh)
            li.classList.add('in');
        const d = document.createElement('div');
        const n = document.createElement('span');
        n.className = 'name';
        n.textContent = name;
        if (note) {
            const s = document.createElement('small');
            s.textContent = note;
            n.append(s);
        }
        d.append(n);
        if (extra)
            d.append(extra);
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'btn quiet';
        rm.textContent = 'Remove';
        rm.setAttribute('aria-label', `Remove ${name}`);
        rm.addEventListener('click', () => removeRow(li, onRemove));
        d.append(rm);
        li.append(d);
        return li;
    }
    const emptyRow = (text) => {
        const li = document.createElement('li');
        li.className = 'empty';
        li.textContent = text;
        return li;
    };
    const listFallback = {
        apptones: 'appname',
        dict: 'term',
        snips: 'trigger',
        histlist: 'histq',
        remlist: 'page-memory',
        notelist: 'page-memory',
    };
    const focusListFallback = (list) => {
        const target = $(listFallback[list.id]);
        if (!target)
            return;
        if (target.tagName === 'SECTION')
            target.tabIndex = -1;
        target.focus({ preventScroll: true });
    };
    const replaceRows = (list, ...rows) => {
        const active = document.activeElement;
        const row = active?.closest('li');
        const index = row?.parentElement === list ? Array.from(list.children).indexOf(row) : -1;
        const controlType = 'button, select, textarea';
        const control = row && active ? Array.from(row.querySelectorAll(controlType)).indexOf(active) : -1;
        list.replaceChildren(...rows);
        if (index < 0)
            return;
        const replacement = rows.find((item) => row?.dataset.key && item.dataset.key === row.dataset.key) ??
            rows[Math.min(index, rows.length - 1)];
        const options = replacement?.querySelectorAll(controlType);
        const next = options?.[control] ?? options?.[0];
        if (next)
            next.focus({ preventScroll: true });
        else
            focusListFallback(list);
    };
    async function removeRow(li, remove) {
        if (li.inert)
            return;
        const list = li.parentElement;
        if (li.contains(document.activeElement)) {
            const next = (li.nextElementSibling ?? li.previousElementSibling)?.querySelector('button');
            if (next)
                next.focus({ preventScroll: true });
            else
                focusListFallback(list);
        }
        li.inert = true;
        li.classList.add('out');
        await afterMotion(li);
        try {
            await remove();
        }
        catch {
            li.inert = false;
            li.classList.remove('out');
            toast('Could not remove this item. Try again.', 'err');
        }
    }
    async function confirmRemoveRow(li, label, remove) {
        if (li.inert || li.dataset.confirming === 'true')
            return;
        li.dataset.confirming = 'true';
        const epoch=privateUiEpoch;
        const accepted = await confirmDialog(`Delete ${label}?`, 'This cannot be undone.', 'Delete');
        delete li.dataset.confirming;
        if (accepted&&epoch===privateUiEpoch&&li.isConnected)
            await removeRow(li, remove);
    }
    let personalWrites = Promise.resolve();
    function storePersonal(patch, key = '', message = '') {
        const epoch=privateUiEpoch;
        const write = personalWrites.then(async () => {
            if(epoch!==privateUiEpoch)throw Error('Account changed.');
            const state=personal??await api.getPersonal();
            if(epoch!==privateUiEpoch)throw Error('Account changed.');
            const p=await api.setPersonal(typeof patch==='function'?patch(state):patch);
            if(epoch!==privateUiEpoch)throw Error('Account changed.');
            fresh = key;
            showPersonal(p);
            fresh = '';
            if (message)
                toast(message);
        });
        // Recover the queue after a failure, while the caller handles the rejected write.
        personalWrites = write.catch(() => {
            if (epoch===privateUiEpoch&&personal)
                showPersonal(personal);
        });
        return write;
    }
    const savePersonal = (patch, key = '', message = '') => void storePersonal(patch, key, message).catch(failure('Could not save your changes. Try again.'));
    function showPersonal(p) {
        const previous = personal;
        personal = p;
        setCleanupLevel(p.cleanupLevel);
        $('cleanupHelp').textContent = cleanupHelp[p.cleanupLevel];
        setHindiOutput(p.hindiOutput);
        $('hindiHelp').textContent = hindiHelp[p.hindiOutput];
        $('outputLanguage').value = p.outputLanguage;
        $('smartformat').setAttribute('aria-checked', String(p.smartFormatting));
        toneSelect($('deftone'), p.defaultTone);
        if (!previous)
            toneSelect($('apptone'), 'professional');
        $('recent').replaceChildren(...p.recentApps.map((a) => new Option(a, a)));
        if ($('style').value === (previous?.style ?? ''))
            $('style').value = p.style;
        const apps = Object.entries(p.appTones);
        replaceRows($('apptones'), ...(apps.length
            ? apps.map(([app, tone]) => {
                const sel = document.createElement('select');
                toneSelect(sel, tone);
                sel.setAttribute('aria-label', `Tone for ${app}`);
                sel.addEventListener('change', () => savePersonal((state) => ({ appTones: { ...state.appTones, [app]: sel.value } }), '', 'Tone saved'));
                return listRow(`app:${app}`, app, undefined, () => storePersonal((state) => {
                    const next = { ...state.appTones };
                    delete next[app];
                    return { appTones: next };
                }), sel);
            })
            : [emptyRow('No app has its own tone yet.')]));
        replaceRows($('dict'), ...(p.dictionary.length
            ? p.dictionary.map((d) => listRow(`term:${d.term}`, d.term, d.hint, () => storePersonal((state) => ({ dictionary: state.dictionary.filter((item) => item.term !== d.term) }))))
            : [emptyRow('No terms yet.')]));
        replaceRows($('snips'), ...(p.snippets.length
            ? p.snippets.map((s) => listRow(`snip:${s.trigger}`, `“${s.trigger}”`, `types ${s.expansion}`, () => storePersonal((state) => ({ snippets: state.snippets.filter((item) => item.trigger !== s.trigger) }))))
            : [emptyRow('No snippets yet.')]));
    }
    const field = (id) => $(id);
    const adder = (inputs, button, run) => {
        const submit = async () => {
            const btn = $(button);
            if (btn.disabled)
                return;
            const draft = inputs.map((id) => $(id).value);
            const saved = run();
            if (!saved)
                return;
            busy(btn, true);
            try {
                await saved;
                if (inputs.every((id, i) => $(id).value === draft[i]))
                    inputs.forEach((id) => { $(id).value = ''; });
            }
            catch {
                toast('Could not save your changes. Try again.', 'err');
            }
            finally {
                busy(btn, false);
            }
        };
        on(button, 'click', submit);
        for (const id of inputs)
            on(id, 'keydown', (e) => {
                if (e.key === 'Enter' && !e.isComposing)
                    void submit();
            });
    };
    const appKey = (s) => s
        .trim()
        .toLowerCase()
        .replace(/\.exe$/, '');
    on('deftone', 'change', () => savePersonal({ defaultTone: $('deftone').value }, '', 'Tone saved'));
    adder(['appname'], 'addapp', () => {
        const app = appKey(field('appname').value);
        if (!app)
            return field('appname').focus();
        const tone = $('apptone').value;
        return storePersonal((state) => ({ appTones: { ...state.appTones, [app]: tone } }), `app:${app}`);
    });
    adder(['term', 'hint'], 'addterm', () => {
        const term = field('term').value.trim();
        if (!term)
            return field('term').focus();
        const hint = field('hint').value.trim();
        return storePersonal((state) => ({ dictionary: [...state.dictionary, { term, hint }] }), `term:${term}`);
    });
    adder(['trigger', 'expansion'], 'addsnip', () => {
        const trigger = field('trigger').value.trim();
        const expansion = field('expansion').value;
        if (!trigger)
            return field('trigger').focus();
        if (!expansion)
            return field('expansion').focus();
        return storePersonal((state) => ({ snippets: [...state.snippets, { trigger, expansion }] }), `snip:${trigger}`);
    });
    // ---------- writing style ----------
    on('savestyle', 'click', () => savePersonal({ style: $('style').value }, '', 'Style saved'));
    on('learn', 'click', () => {
        const btn = $('learn');
        const samples = $('samples')
            .value.split(/\n\s*\n/)
            .map((s) => s.trim())
            .filter(Boolean);
        if (!samples.length)
            return say($('stylemsg'), 'Paste at least one piece of your writing first.', true);
        busy(btn, true);
        say($('stylemsg'), '');
        void api
            .learnStyle(samples)
            .then((r) => {
            if (!r.ok)
                return say($('stylemsg'), r.error ?? 'Could not draft a style.', true);
            $('style').value = r.style ?? '';
            $('samples').value = ''; // never kept
            say($('stylemsg'), 'Drafted in the box above. Edit it if you like, then save.');
            $('style').scrollIntoView({ block: 'center' });
            $('style').focus({ preventScroll: true });
        })
            .catch(() => say($('stylemsg'), 'Could not draft a style. Try again.', true))
            .finally(() => busy(btn, false));
    });
    // ---------- usage ----------
    const usd = (n) => `$${n.toFixed(n < 1 ? 3 : 2)}`;
    function renderUsage() {
        const summary = $('usage-summary');
        const status = $('usage-status');
        if (summary.hidden)
            say(status, 'Loading usage…');
        void api
            .usage()
            .then((u) => {
            const [y, m] = u.month.split('-').map(Number);
            $('usagesub').textContent = new Date(y, m - 1, 1).toLocaleDateString(undefined, {
                month: 'long',
                year: 'numeric',
            });
            $('u-dict').textContent = String(u.totals.dictations);
            $('u-min').textContent = (u.totals.audioSeconds / 60).toFixed(1);
            $('u-cost').textContent = usd(u.cost.total);
            $('u-stt').textContent = `Speech ${usd(u.cost.stt)}`;
            $('u-cleanup').textContent = `Cleanup ${usd(u.cost.cleanup)}`;
            const total = u.cost.stt + u.cost.cleanup;
            const bars = [u.cost.stt, u.cost.cleanup].map((cost) => {
                const bar = document.createElement('i');
                bar.style.width = total > 0 ? `${(cost / total) * 100}%` : '0%';
                return bar;
            });
            $('u-chart').replaceChildren(...bars);
            summary.hidden = false;
            summary.classList.add('usage-ready');
            say(status,total>0?'Local device activity (estimate). Not authoritative billing.':'No local estimated costs this month.');
            $('u-detail').textContent =
                `${u.totals.inputTokens} tokens in and ${u.totals.outputTokens} out. ` +
                    'Cleanup uses Google’s list price of $0.30 / $2.50 per million tokens.';
        })
            .catch(() => say(status, 'Could not load usage. Try opening this page again.', true));
    }
    pageHooks['usage'] = renderUsage;
    on('saverate', 'click', () => {
        const input = $('rate');
        const rate = input.valueAsNumber;
        if (!Number.isFinite(rate) || !input.validity.valid) {
            input.focus();
            return toast('Enter a nonnegative price in increments of 0.01', 'err');
        }
        void api
            .set({ sttUsdPerHour: rate })
            .then((s) => {
            apply(s);
            renderUsage();
            toast('Price saved');
        })
            .catch(failure('Could not save the price.'));
    });
    // ---------- permissions ----------
    const STATUS = { ok: 'Allowed', missing: 'Not allowed', manual: 'Cannot be checked' };
    function renderPermissions() {
        const status = $('permissions-status');
        say(status, 'Checking permissions…');
        void api
            .permissions()
            .then((rows) => {
            say(status, rows.length ? 'Permissions checked.' : 'There are no permissions to check.');
            $('perms').replaceChildren(...rows.map((r) => {
                const row = document.createElement('div');
                row.className = 'row perm';
                const left = document.createElement('div');
                const t = document.createElement('div');
                t.className = 't';
                const dot = document.createElement('span');
                dot.className = `dot ${r.status === 'ok' ? 'ok' : 'warn'}`;
                t.append(dot, `${r.name}: ${STATUS[r.status]}`);
                const d = document.createElement('div');
                d.className = 'd';
                d.textContent = r.help;
                left.append(t, d);
                const ctl = document.createElement('div');
                ctl.className = 'ctl';
                if (r.status !== 'ok') {
                    const b = document.createElement('button');
                    b.className = 'btn';
                    b.textContent = 'Open system settings';
                    b.addEventListener('click', () => {
                        busy(b, true);
                        void api.openPermission(r.name)
                            .catch(failure('Could not open system settings. Try again.'))
                            .finally(() => busy(b, false));
                    });
                    ctl.append(b);
                }
                row.append(left, ctl);
                return row;
            }));
        })
            .catch(() => say(status, 'Could not check permissions. Try again.', true));
    }
    pageHooks['access'] = renderPermissions;
    on('recheck', 'click', renderPermissions);
    // ---------- backup ----------
    on('export', 'click', () => void api
        .exportPersonal()
        .then((r) => {
        if (r.ok)
            toast('Backup exported');
    })
        .catch(failure('Could not export your backup.')));
    on('import', 'click', () => void api
        .importPersonal()
        .then((r) => {
        if (r.ok && r.personal) {
            showPersonal(r.personal);
            toast('Imported');
        }
        else if (r.error)
            toast(r.error, 'err');
    })
        .catch(failure('Could not import your backup.')));
    on('playcue', 'click', () => void api.testCue());
    on('editselection', 'click', () => save({ editSelection: $('editselection').getAttribute('aria-checked') !== 'true' }));
    on('usecontext', 'click', () => save({ useWindowContext: $('usecontext').getAttribute('aria-checked') !== 'true' }));
    on('soundcues', 'click', () => save({ soundCues: $('soundcues').getAttribute('aria-checked') !== 'true' }));
    on('mutewhile', 'click', () => save({ muteWhileDictating: $('mutewhile').getAttribute('aria-checked') !== 'true' }));
    // ---------- first-run guide ----------
    let latest;
    let dictations = 0;
    let showTips = false;
    const guide = $('guide');
    const guideSteps = $('guidesteps');
    function renderGuide() {
        const s = latest;
        const banner = $('flow-setup-banner');
        if (banner) banner.hidden = !s?.signedIn || s.app.guideDismissed === true;
        if (!s || s.app.guideDismissed) {
            guide.hidden = true;
            return;
        }
        guide.hidden = false;
        const key = s.hotkeys.find((h) => h.id === s.app.hotkey)?.label ?? s.app.hotkey;
        const steps = [
            {
                title: 'Sign in to AiMagic',
                desc: 'Use your AiMagic account for dictation.',
                done: s.signedIn,
                action: { label: 'Account', run: () => go('account', true) },
            },
            {
                title: 'Check your microphone',
                desc: 'Speak for five seconds and your words should appear.',
                done: s.app.micChecked,
                action: {
                    label: 'Start the check',
                    run: () => {
                        $('rec').scrollIntoView({ block: 'center' });
                        $('rec').click();
                    },
                },
            },
            {
                title: 'Dictate once',
                desc: s.app.mode === 'toggle' || s.app.hotkey === 'F23'
                    ? `In a text box, tap ${key}, say “Hello Flow”, then tap again.`
                    : `In a text box, hold ${key}, say “Hello Flow”, then let go.`,
                done: dictations > 0,
            },
            {
                title: 'Try Ask and dictation',
                desc: 'Ask a question, set a reminder or dictate over selected text.',
                done: s.app.tipsSeen,
                action: {
                    label: showTips ? 'Got it' : 'Show tips',
                    run: () => {
                        if (showTips) {
                            showTips = false;
                            void api
                                .set({ tipsSeen: true })
                                .then(apply)
                                .catch(failure('Could not save your setup progress.'));
                        }
                        else {
                            showTips = true;
                            renderGuide();
                        }
                    },
                },
            },
        ];
        const finished = steps.filter((x) => x.done).length;
        const nextStep = steps.findIndex((x) => !x.done);
        if (banner && nextStep < 0) banner.hidden = true;
        $('guidesub').textContent =
            finished === steps.length
                ? "You're all set."
                : `${finished} of ${steps.length} setup steps complete`;
        $('guidehide').textContent = finished === steps.length ? 'Done' : 'Skip for now';
        const focusedStep = Array.from(guideSteps.children).findIndex((li) => li.contains(document.activeElement));
        guideSteps.replaceChildren(...steps.map((st, i) => {
            const li = document.createElement('li');
            li.classList.toggle('done', st.done);
            if (i === nextStep) li.setAttribute('aria-current', 'step');
            const tick = document.createElement('span');
            tick.className = 'tick';
            if (st.done)
                tick.innerHTML = CHECK;
            else
                tick.textContent = String(i + 1);
            tick.setAttribute('aria-label', st.done ? 'Complete' : 'Incomplete');
            tick.setAttribute('role', 'img');
            const body = document.createElement('div');
            body.className = 'body';
            const t = document.createElement('div');
            t.className = 't';
            t.textContent = st.title;
            const d = document.createElement('div');
            d.className = 'd';
            d.textContent = st.desc;
            body.append(t, d);
            if (i === steps.length - 1 && showTips) {
                const tips = document.createElement('ul');
                tips.className = 'tips';
                for (const text of [
                    s.app.askHotkey
                        ? `Hold ${s.app.askHotkey} to ask a question or say “Remind me to call Sam at four”.`
                        : 'Record an Ask shortcut below to ask questions or set reminders.',
                    'When the bell appears, hover over the floating icon, then choose Snooze or Done.',
                    s.app.editSelection === false
                        ? `Select text and use ${key} to dictate the replacement.`
                        : `Select text, use ${key}, then say “Make this shorter”.`,
                ]) {
                    const item = document.createElement('li');
                    item.textContent = text;
                    tips.append(item);
                }
                body.append(tips);
            }
            li.append(tick, body);
            if (st.action && !st.done) {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'btn';
                b.textContent = st.action.label;
                b.disabled = !!st.action.disabled;
                b.addEventListener('click', st.action.run);
                li.append(b);
            }
            return li;
        }));
        if (focusedStep >= 0) {
            const actions = Array.from(guideSteps.children).slice(focusedStep);
            const next = actions
                .map((li) => li.querySelector('button:not(:disabled)'))
                .find(Boolean);
            (next ?? $('guidehide')).focus({ preventScroll: true });
        }
    }
    const refreshGuide = () => void api
        .usage()
        .then((u) => {
        dictations = u.totals.dictations;
        renderGuide();
    })
        .catch(() => {
        /* Setup can still be used if the usage summary is unavailable. */
    });
    const setupSkip = $('flow-setup-skip');
    if (setupSkip) setupSkip.addEventListener('click', () => $('guidehide').click());
    on('guidehide', 'click', () => void api
        .set({ guideDismissed: true })
        .then((state) => {
        const returnFocus = guide.contains(document.activeElement);
        apply(state);
        if (returnFocus) {
            const heading = $('page-dictation').querySelector('h1');
            heading.tabIndex = -1;
            heading.focus();
        }
    })
        .catch(failure('Could not hide the setup guide.')));
    on('guideshow', 'click', () => void api
        .set({ guideDismissed: false })
        .then((state) => {
        apply(state);
        refreshGuide();
        $('guidehide').focus();
    })
        .catch(failure('Could not open the setup guide.')));
    pageHooks['dictation'] = () => {
        kick();
        if (!guide.hidden) refreshGuide();
    };
    /** Asks before something destructive. Cancel has focus, Esc cancels, Tab stays inside the dialog. */
    function confirmDialog(title, message, okLabel, danger = true) {
        const dlg = $('dialog');
        if (!dlg.hidden) return Promise.resolve(false);
        const ok = $('dlgok');
        const cancel = $('dlgcancel');
        $('dlgtitle').textContent = title;
        $('dlgbody').textContent = message;
        ok.textContent = okLabel;
        ok.className = `btn ${danger ? 'danger' : 'primary'}`;
        const before = document.activeElement;
        const shell = document.querySelector('.aimagic-frame');
        shell.inert = true;
        dlg.hidden = false;
        cancel.focus();
        return new Promise((resolve) => {
            const close = async (answer) => {
                dlg.classList.add('closing');
                ok.removeEventListener('click', onOk);
                cancel.removeEventListener('click', onCancel);
                dlg.removeEventListener('mousedown', onBackdrop);
                window.removeEventListener('keydown', onKey, true);
                await afterMotion(dlg);
                dlg.hidden = true;
                dlg.classList.remove('closing');
                shell.inert = false;
                before?.focus({ preventScroll: true });
                resolve(answer);
            };
            const onOk = () => close(true);
            const onCancel = () => close(false);
            const onBackdrop = (e) => {
                if (e.target === dlg)
                    close(false);
            };
            const onKey = (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    close(false);
                }
                else if (e.key === 'Tab') {
                    e.preventDefault();
                    (document.activeElement === cancel ? ok : cancel).focus();
                }
            };
            ok.addEventListener('click', onOk);
            cancel.addEventListener('click', onCancel);
            dlg.addEventListener('mousedown', onBackdrop);
            window.addEventListener('keydown', onKey, true);
        });
    }
    window.confirmFlowAction = confirmDialog;
    // ---------- notes and reminders ----------
    const whenText = (iso) => new Date(iso).toLocaleString(undefined, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: 'numeric',
        minute: '2-digit',
    });
    function memoryRow(id, text, note, onRemove) {
        const li = document.createElement('li');
        li.dataset.key = id;
        const d = document.createElement('div');
        const n = document.createElement('span');
        n.className = 'name';
        n.textContent = text;
        const small = document.createElement('small');
        small.textContent = note;
        n.append(small);
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'btn quiet';
        rm.textContent = 'Delete';
        rm.setAttribute('aria-label', `Delete ${text}`);
        rm.addEventListener('click', () => void confirmRemoveRow(li, 'this item', onRemove));
        d.append(n, rm);
        li.append(d);
        return li;
    }
    function showMemory(m) {
        const now = Date.now();
        const rems = [...m.reminders].sort((a, b) => Date.parse(a.snoozedUntil ?? a.due) - Date.parse(b.snoozedUntil ?? b.due));
        replaceRows($('remlist'), ...(rems.length
            ? rems.map((r) => {
                const at = r.snoozedUntil ?? r.due;
                const repeat = r.repeat === 'none' ? '' : r.repeat === 'daily' ? ' · every day' : ' · every week';
                const state = Date.parse(at) <= now ? 'Due now' : whenText(at);
                return memoryRow(r.id, r.text, `${state}${repeat}`, () => api.removeReminder(r.id).then(showMemory));
            })
            : [emptyRow('No reminders. Ask Flow to remind you of something.')]));
        replaceRows($('notelist'), ...(m.notes.length
            ? m.notes.map((n) => memoryRow(n.id, n.text, whenText(n.at), () => api.removeNote(n.id).then(showMemory)))
            : [emptyRow('No notes. Ask Flow to remember something.')]));
    }
    const renderMemory = () => {
        const status = $('memory-status');
        if (!$('remlist').childElementCount)
            say(status, 'Loading notes and reminders…');
        void api
            .getMemory()
            .then((memory) => {
            showMemory(memory);
            say(status, '');
        })
            .catch(() => say(status, 'Could not load notes and reminders. Try opening this page again.', true));
    };
    pageHooks['memory'] = renderMemory;
    on('askusesnotes', 'click', () => save({ askUsesNotes: $('askusesnotes').getAttribute('aria-checked') !== 'true' }));
    // ---------- history ----------
    const histq = $('histq');
    const histlist = $('histlist');
    const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    const animateHistoryResults = () => {
        const animation = histlist.getAnimations()[0];
        if (animation) {
            animation.currentTime = 0;
            animation.play();
        }
    };
    let historyRequest = 0;
    function renderHistory() {
        const query = histq.value;
        const request = ++historyRequest;
        const status = $('history-status');
        if (!histlist.childElementCount)
            say(status, 'Loading history…');
        histlist.setAttribute('aria-busy', 'true');
        void api
            .listHistory(query)
            .then((items) => {
            if (request !== historyRequest)
                return;
            histlist.setAttribute('aria-busy', 'false');
            say(status, query && items.length ? `${items.length} results` : '');
            histlist.classList.toggle('history-results', document.activeElement === histq);
            if (!items.length) {
                replaceRows(histlist, emptyRow(query ? 'No matching dictations.' : 'Your dictations will appear here.'));
                animateHistoryResults();
                return;
            }
            replaceRows(histlist, ...items.map((e) => {
                const li = document.createElement('li');
                li.dataset.key = e.id;
                const d = document.createElement('div');
                const n = document.createElement('span');
                n.className = 'name';
                n.textContent = e.text;
                const small = document.createElement('small');
                small.textContent = e.app ? `${when(e.at)} · ${e.app}` : when(e.at);
                n.append(small);
                const copy = document.createElement('button');
                copy.type = 'button';
                copy.className = 'btn quiet';
                copy.textContent = 'Copy';
                copy.addEventListener('click', () => void api
                    .copyHistory(e.id)
                    .then((copied) => {
                    if (copied)
                        toast('Dictation copied');
                    else
                        toast('This dictation is no longer available.', 'err');
                })
                    .catch(failure('Could not copy the dictation.')));
                const rm = document.createElement('button');
                rm.type = 'button';
                rm.className = 'btn quiet';
                rm.textContent = 'Delete';
                rm.addEventListener('click', () => void confirmRemoveRow(li, 'this dictation', () => api.removeHistory(e.id).then(renderHistory)));
                const edit = document.createElement('button');
                edit.type = 'button';
                edit.className = 'btn quiet';
                edit.textContent = 'Fix';
                edit.addEventListener('click', () => beginFix(li, e));
                d.append(n, copy, edit, rm);
                li.append(d);
                return li;
            }));
            animateHistoryResults();
        })
            .catch(() => {
            if (request !== historyRequest)
                return;
            histlist.setAttribute('aria-busy', 'false');
            say(status, 'Could not load history. Try again.', true);
        });
    }
    /** Edit an entry in place; the words the fix adds are offered for the dictionary. */
    function beginFix(li, e) {
        const box = document.createElement('div');
        box.style.cssText = 'display:block;width:100%';
        const ta = document.createElement('textarea');
        ta.rows = 3;
        ta.value = e.text;
        ta.setAttribute('aria-label', 'Corrected text');
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:8px;margin-top:8px';
        const ok = document.createElement('button');
        ok.type = 'button';
        ok.className = 'btn primary';
        ok.textContent = 'Save fix';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'btn quiet';
        cancel.textContent = 'Cancel';
        cancel.addEventListener('click', () => {
            ta.focus({ preventScroll: true });
            renderHistory();
        });
        ok.addEventListener('click', () => {
            busy(ok, true);
            cancel.disabled = true;
            ta.readOnly = true;
            void api.correctHistory(e.id, ta.value)
            .then((terms) => {
            renderHistory();
            toast('Correction saved');
            offerTerms(terms);
        })
            .catch(failure('Could not save the correction.'))
            .finally(() => {
                busy(ok, false);
                cancel.disabled = false;
                ta.readOnly = false;
            });
        });
        row.append(ok, cancel);
        box.append(ta, row);
        li.replaceChildren(box);
        ta.focus();
    }
    const histlearn = $('histlearn');
    function offerTerms(terms) {
        histlearn.replaceChildren();
        if (!terms.length)
            return;
        histlearn.append(document.createTextNode('Add to your dictionary: '));
        for (const term of terms) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'btn';
            b.style.marginRight = '6px';
            b.textContent = term;
            b.addEventListener('click', async () => {
                busy(b, true);
                try {
                    await storePersonal((state) => ({ dictionary: [...state.dictionary, { term }] }), '', `Added ${term}`);
                    b.remove();
                    if (!histlearn.querySelector('button'))
                        histlearn.replaceChildren();
                }
                catch {
                    busy(b, false);
                    toast('Could not add the term. Try again.', 'err');
                }
            });
            histlearn.append(b);
        }
    }
    pageHooks['history'] = renderHistory;
    histq.addEventListener('input', renderHistory);
    on('keephistory', 'click', () => save({ keepHistory: $('keephistory').getAttribute('aria-checked') !== 'true' }));
    on('histclear','click',()=>{const epoch=privateUiEpoch;void confirmDialog('Clear your dictation history?', 'This deletes saved dictation history for your signed-in account on this PC. It cannot be undone.', 'Delete all').then((yes)=>{
        if (!yes||epoch!==privateUiEpoch)
            return;
        void api
            .clearHistory()
            .then(() => {
            renderHistory();
            toast('History cleared');
        })
            .catch(failure('Could not clear history.'));
    });});
    // ---------- updates ----------
    const fmtBytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
    const fmtWhen = (ms) => {
        if (!ms)
            return 'Not yet';
        const mins = Math.round((Date.now() - ms) / 60000);
        if (mins < 1)
            return 'Just now';
        if (mins < 60)
            return `${mins} min ago`;
        return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    };
    const releaseUrl = (u) => `https://github.com/thecoatcard/AiMagic-Flow/releases/tag/v${u.state === 'ready' || u.state === 'downloading' ? (u.latest ?? u.version) : u.version}`;
    let lastUpdate = null;
    const paintUpdate = (u) => {
        lastUpdate = u;
        $('upd-version').textContent = u.version;
        const build = u.build;
        const commit = typeof build?.commit === 'string' && /^[a-f0-9]{40}$/.test(build.commit) ? build.commit : null;
        const label = typeof build?.label === 'string' && /^Test[1-9][0-9]{0,5}$/.test(build.label) ? build.label : null;
        const timestamp = typeof build?.builtAt === 'string' && Number.isFinite(Date.parse(build.builtAt)) ? build.builtAt : null;
        const buildName = [label, commit?.slice(0,12), build?.dirty === true ? 'Modified source' : null].filter(Boolean).join(' · ');
        $('upd-build').textContent = build && timestamp ? buildName || 'Source commit unknown' : 'Unavailable';
        $('upd-build').title = commit || '';
        $('upd-build-time').textContent = build && timestamp ? 'Built ' + timestamp.slice(0,19).replace('T',' ') + ' UTC' : 'Build metadata is not available.';

        const check = $('upd-check');
        const install = $('upd-install');
        install.style.display = u.state === 'ready' ? '' : 'none';
        check.style.display = u.state === 'ready' ? 'none' : '';
        busy(check, u.state === 'checking' || u.state === 'downloading');
        check.disabled = check.disabled || u.state === 'unavailable';
        const downloading = u.state === 'downloading';
        const sized = downloading && u.total ? ` (${fmtBytes(u.transferred ?? 0)} of ${fmtBytes(u.total)})` : '';
        const title = {
            idle: 'Flow is installed',
            checking: 'Checking for updates...',
            downloading: `Downloading version ${u.latest ?? ''}`,
            ready: `Version ${u.latest ?? ''} is ready`,
            uptodate: 'You are up to date',
            error: 'Could not check for updates',
            unavailable: 'Updates are off here',
        };
        const detail = {
            idle: `You have version ${u.version}.`,
            checking: 'Looking for a newer version.',
            downloading: `${u.percent === undefined ? '' : `${u.percent}% done`}${sized}`,
            ready: 'It installs when you quit Flow, or restart now.',
            uptodate: `You have the latest version, ${u.version}.`,
            error: 'Check your connection and try again.',
            unavailable: 'Updates work in the installed Windows app.',
        };
        $('upd-title').textContent = title[u.state];
        $('upd-detail').textContent = detail[u.state];
        $('upd-hero').dataset.state = u.state;
        $('upd-bar').hidden = !downloading;
        $('upd-bar-fill').style.setProperty('--p', String(Math.min(1, Math.max(0, (u.percent ?? 0) / 100))));
        $('upd-latest').textContent = u.latest ?? '-';
        $('upd-checked').textContent = fmtWhen(u.checkedAt);
        $('upd-date-row').hidden = !u.releaseDate;
        if (u.releaseDate)
            $('upd-date').textContent = new Date(u.releaseDate).toLocaleDateString(undefined, { dateStyle: 'medium' });
        $('upd-size-row').hidden = !u.size;
        if (u.size)
            $('upd-size').textContent = fmtBytes(u.size);
        const hasNotes = !!u.notes;
        $('upd-notes-title').textContent = u.latest && u.latest !== u.version ? `What is new in ${u.latest}` : 'What changed';
        $('upd-notes').textContent = hasNotes ? u.notes : 'Release notes are on the release page.';
        $('upd-notes').classList.toggle('empty', !hasNotes);
        say($('upd-msg'), u.state === 'error' || u.state === 'unavailable' ? (u.message ?? '') : '', u.state === 'error');
    };
    on('upd-release-link', 'click', () => lastUpdate && void window.api.openExternal(releaseUrl(lastUpdate)));
    on('upd-check', 'click', () => void api.checkUpdate().catch(failure('Could not check for updates.')));
    on('upd-install', 'click', () => void api.installUpdate());
    api.onUpdate(paintUpdate);
    window.api.onStartupChanged((enabled) => autostart.setAttribute('aria-checked', String(enabled)));
    api.onPage((page) => go(page));
    pageHooks['updates'] = () => void api
        .getUpdate()
        .then(paintUpdate)
        .catch(() => say($('upd-msg'), 'Could not load update status.', true));
    // ---------- boot ----------
    const initialStatusVersion = statusVersion;
    void api.getStatus?.().then((s) => {
        if (initialStatusVersion === statusVersion) receiveStatus(s);
    }).catch(() => { /* Future status updates arrive through the listener. */ });
    void api
        .get()
        .then(apply)
        .catch(() => {
        $('railtext').textContent = 'Settings unavailable';
        toast('Could not load settings. Close and reopen this window.', 'err');
    });
    function loadPersonalPage() {
        if (personal) return;
        const epoch=privateUiEpoch;
        const read=personalWrites.then(async()=>{
            if(epoch!==privateUiEpoch)return;
            if(!personal){const p=await api.getPersonal();if(epoch===privateUiEpoch)showPersonal(p);}
        });
        personalWrites = read.catch(failure('Could not load words and style.'));
    }
    pageHooks.style = loadPersonalPage;
    pageHooks.words = loadPersonalPage;
})();
//# sourceMappingURL=settings.js.map
