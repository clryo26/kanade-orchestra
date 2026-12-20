(function (globalObj) {
    'use strict';

    var METRONOME_RELEASE_ID = 'm-951898afabf3';
    var lib = globalObj.PortalMetronomeLib;
    var doc = globalObj.document;

    function node(name, attrs) {
        var el = doc.createElementNS('http://www.w3.org/2000/svg', name);
        Object.entries(attrs).forEach(function ([key, value]) { el.setAttribute(key, value); });
        return el;
    }

    const amber = '#f08724';
    const red = '#e31c18';
    const black = '#060405';

    function buildD(radar, shape) {
        radar.replaceChildren();
        function mk(tag, attrs, parent = radar) {
            const el = node(tag, attrs);
            parent.append(el);
            return el;
        }
        const point = (angle, radius) => [radius * Math.sin(angle), -radius * Math.cos(angle)];
        function radialLine(angle, from, to, attrs, parent) {
            const [x1, y1] = point(angle, from);
            const [x2, y2] = point(angle, to);
            return mk('line', { x1, y1, x2, y2, ...attrs }, parent);
        }
        mk('circle', { r: 186, fill: 'none', stroke: amber, 'stroke-width': 3, class: 'radar-ring' });
        mk('circle', { r: 150, fill: 'none', stroke: 'rgba(240,135,36,.35)', 'stroke-width': 1.5, 'stroke-dasharray': '2 7' });
        for (let tick = 0; tick < 60; tick++) {
            radialLine(tick * Math.PI / 30, 186, tick % 5 ? 178 : 172, { stroke: amber, 'stroke-width': tick % 5 ? 1.2 : 2 });
        }
        const hand = mk('g', { class: 'eva-metronome-sweep' });
        for (let i = 0; i < 14; i++) {
            const [x1, y1] = point(-i * 2.6 * Math.PI / 180, 186);
            const [x2, y2] = point(-(i + 1) * 2.6 * Math.PI / 180, 186);
            mk('path', { d: `M0 0L${x1} ${y1}A186 186 0 0 0 ${x2} ${y2}Z`, fill: amber, opacity: (.3 - i * .02).toFixed(3) }, hand);
        }
        radialLine(0, 0, 186, { stroke: '#ffd39b', 'stroke-width': 3, class: 'radar-needle' }, hand);
        mk('circle', { r: 104, fill: black, stroke: 'rgba(240,135,36,.55)', 'stroke-width': 2 });
        const lights = shape.offsets.map((offset, index) => {
            const down = index === 0 && !shape.unaccented;
            const color = down ? red : amber;
            const angle = offset / shape.length * 2 * Math.PI;
            const [x, y] = point(angle, 150);
            const group = mk('g', { class: 'eva-metronome-light' + (down ? ' eva-downbeat' : '') });
            radialLine(angle, 186, 164, { stroke: color, 'stroke-width': 4 }, group);
            const circle = mk('circle', { cx: x, cy: y, r: 15, fill: black, stroke: color, 'stroke-width': 3 }, group);
            const label = mk('text', { x, y: y + 4, 'text-anchor': 'middle', class: 'radar-beat' }, group);
            label.textContent = index + 1;
            return { group, circle, label, color };
        });
        mk('text', { x: -60, y: -52, class: 'radar-reference' }).textContent = '♩ =';
        const center = mk('text', { x: 0, y: 44, 'text-anchor': 'middle', class: 'eva-metronome-center' });
        mk('text', { x: 0, y: 76, 'text-anchor': 'middle', class: 'radar-title' }).textContent = 'RHYTHM';
        return { hand, lights, center };
    }

    function renderA(canvas, shape, position) {
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const width = Math.max(200, canvas.clientWidth);
        const height = Math.max(120, canvas.clientHeight);
        const ratio = Math.min(globalObj.devicePixelRatio || 1, 2);
        const pixels = Math.round(width * ratio);
        const rows = Math.round(height * ratio);
        if (canvas.width !== pixels) canvas.width = pixels;
        if (canvas.height !== rows) canvas.height = rows;
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.fillStyle = black;
        ctx.fillRect(0, 0, width, height);
        const top = 24, bottom = height - 40, middle = (top + bottom) / 2;
        const pad = width * .03, span = width - pad * 2;
        ctx.strokeStyle = 'rgba(244,232,220,.5)';
        ctx.lineWidth = 1.2;
        for (let i = 1; i <= 7; i++) {
            const x = width * i / 8;
            for (const y of [top + 22, middle, bottom - 22]) {
                ctx.beginPath();
                ctx.moveTo(x - 5, y);
                ctx.lineTo(x + 5, y);
                ctx.moveTo(x, y - 5);
                ctx.lineTo(x, y + 5);
                ctx.stroke();
            }
        }
        ctx.fillStyle = '#f4e8dc';
        ctx.fillRect(0, top - 3, width, 3);
        ctx.fillRect(0, bottom, width, 3);
        const isAccent = index => index === 0 && !shape.unaccented;
        const pulse = Math.max(4, Math.min(14, span / shape.offsets.length * .05));
        const beatX = shape.offsets.map((offset, i) => {
            const next = shape.offsets[i + 1] ?? shape.length;
            return pad + (offset + (next - offset) * .22) / shape.length * span;
        });
        function trace() {
            ctx.beginPath();
            for (let x = pad; x <= pad + span; x += 2) {
                const value = beatX.reduce((sum, peak, index) => {
                    const d = x - peak;
                    const a = (bottom - top) * (isAccent(index) ? .44 : .30);
                    return sum + a * (Math.exp(-Math.pow(d / pulse, 2))
                        - .4 * Math.exp(-Math.pow((d - pulse * 2.4) / (pulse * 1.2), 2)));
                }, 0);
                if (x === pad) ctx.moveTo(x, middle - value);
                else ctx.lineTo(x, middle - value);
            }
            ctx.stroke();
        }
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = 'rgba(240,135,36,.3)';
        trace();
        if (position && !position.reduced) {
            const scan = pad + position.offset / shape.length * span;
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, 0, scan, height);
            ctx.clip();
            ctx.lineWidth = 2.4;
            ctx.strokeStyle = ctx.shadowColor = amber;
            ctx.shadowBlur = 9;
            trace();
            if (!shape.unaccented) {
                ctx.beginPath();
                ctx.rect(beatX[0] - pulse * 2, 0, pulse * 9, height);
                ctx.clip();
                ctx.strokeStyle = ctx.shadowColor = red;
                trace();
            }
            ctx.restore();
            ctx.strokeStyle = ctx.shadowColor = amber;
            ctx.lineWidth = 2;
            ctx.shadowBlur = 10;
            ctx.beginPath();
            ctx.moveTo(scan, top);
            ctx.lineTo(scan, bottom);
            ctx.stroke();
            ctx.shadowBlur = 0;
        }
        ctx.font = '800 15px "Barlow Condensed",sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        beatX.forEach((peak, index) => {
            const x = peak + pulse * 1.2;
            const color = isAccent(index) ? red : amber;
            ctx.strokeStyle = ctx.fillStyle = color;
            ctx.lineWidth = 1.6;
            if (position?.index === index) {
                ctx.shadowColor = color;
                ctx.shadowBlur = 12;
                ctx.fillRect(x - 13, bottom + 9, 26, 22);
                ctx.shadowBlur = 0;
                ctx.fillStyle = black;
            } else ctx.strokeRect(x - 13, bottom + 9, 26, 22);
            ctx.fillText(index + 1, x, bottom + 21);
        });
    }

    function mount(panel, bpm, visual, settings, meterShape) {
        panel.dataset.evaMetronome = '';
        visual.classList.add('eva-metronome-visual');
        const form = doc.createElement('fieldset');
        form.className = 'rg';
        form.innerHTML = '<legend>表示</legend>'
            + '<label class="rr"><input type="radio" name="eva-metronome-display" value="radar"><span>周回レーダー</span><small>RADAR</small></label>'
            + '<label class="rr"><input type="radio" name="eva-metronome-display" value="scope"><span>脈動スコープ</span><small>SCOPE</small></label>';
        settings.prepend(form);

        const radar = node('svg', { viewBox: '-200 -200 400 400', role: 'img', 'aria-label': '拍が一巡する円形の表示' });
        radar.classList.add('radar');
        const scope = doc.createElement('div');
        scope.className = 'scope';
        const canvas = doc.createElement('canvas');
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', '拍の脈動を示すスコープ');
        scope.append(canvas);
        visual.append(radar, scope);

        let position = null;
        let mode, geometry, drawing;
        function draw() {
            const shape = position || meterShape;
            // Expose the same beat state for either renderer, including canvas.
            visual.dataset.beats = shape.offsets.length;
            visual.dataset.currentBeat = position?.index ?? '';
            visual.dataset.downbeat = String(Boolean(position?.index === 0 && !shape.unaccented));
            visual.dataset.unaccented = String(shape.unaccented);
            visual.dataset.moving = String(Boolean(position && !position.reduced));
            if (mode === 'scope') {
                renderA(canvas, shape, position);
                return;
            }
            const key = [shape.length, shape.offsets.join(','), shape.unaccented].join(':');
            if (key !== geometry) {
                drawing = buildD(radar, shape);
                geometry = key;
            }
            const moving = position && !position.reduced;
            drawing.hand.style.display = moving ? '' : 'none';
            if (moving) drawing.hand.setAttribute('transform', `rotate(${position.offset / shape.length * 360})`);
            updateTempo();
            drawing.lights.forEach(({ group, circle, label, color }, index) => {
                const lit = position?.index === index;
                const past = moving && index < position.index;
                group.classList.toggle('eva-current', lit);
                circle.setAttribute('fill', lit ? color : black);
                circle.setAttribute('opacity', past ? .65 : 1);
                circle.style.filter = lit ? `drop-shadow(0 0 8px ${color})` : '';
                label.style.fill = lit ? black : color;
            });
        }
        function updateTempo() {
            if (!drawing) return;
            drawing.center.textContent = bpm.textContent;
            radar.setAttribute('aria-label', '拍が一巡する円形の表示。テンポ ' + bpm.textContent);
        }
        function sync() {
            const state = globalObj.portalRuntimeContext?.appState?.portalTheme;
            mode = (state?.pendingDisplay || state?.metronomeDisplay) === 'scope' ? 'scope' : 'radar';
            panel.dataset.display = mode;
            form.disabled = Boolean(state?.displaySaving);
            form.querySelectorAll('input').forEach(input => { input.checked = input.value === mode; });
            draw();
        }
        form.onchange = function (event) { void globalObj.savePortalMetronomeDisplay(event.target.value); sync(); };
        doc.addEventListener('portal-metronome-display', sync);
        const observer = new ResizeObserver(() => { if (mode === 'scope') draw(); });
        observer.observe(scope);
        sync();
        return {
            update(next) { position = next; draw(); },
            tempo: updateTempo,
            setMeterShape(next) { meterShape = next; if (!position) draw(); },
            destroy() {
                observer.disconnect();
                form.onchange = null;
                doc.removeEventListener('portal-metronome-display', sync);
            },
        };
    }

    lib.evaView = { mount };
    lib.releases.eva_view = METRONOME_RELEASE_ID;
})(typeof window === 'undefined' ? globalThis : window);
