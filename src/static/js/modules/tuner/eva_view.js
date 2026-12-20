(function (globalObj) {
    'use strict';

    var TUNER_RELEASE_ID = 't-bd2c55f842f6';
    var lib = globalObj.PortalTunerLib;
    const NS = 'http://www.w3.org/2000/svg';
    const amber = '#ffa31a';
    const mint = '#5cf2b4';
    const colors = { normal: '#5ee39b', caution: '#f08724', warning: '#e31c18' };
    const reference = ['rgba(72,124,255,.9)', 'rgba(216,78,180,.9)', 'rgba(248,96,36,.92)'];

    function readingModel(snapshot) {
        if (!snapshot || snapshot.state === 'none' || !Number.isFinite(snapshot.cents)) return null;
        var abs = Math.abs(snapshot.cents);
        return {
            note: (snapshot.targetNote || snapshot.note)?.label || '—',
            hz: snapshot.frequency,
            cents: snapshot.cents,
            rate: Math.max(0, 100 - abs),
            judgment: abs <= 5 ? 'normal' : abs <= 20 ? 'caution' : 'warning',
            angle: snapshot.cents / 50 * 3,
            marker: Math.max(-50, Math.min(50, snapshot.cents)),
        };
    }

    function prepare(root) {
        const q = selector => root.querySelector(selector);
        root.dataset.evaTuner = '';
        root.insertAdjacentHTML('afterbegin', `
            <header class="sh"><h1>チューナー</h1><span>PITCH ANALYZER</span></header>
            <div class="tbar"></div>
            <div class="tgrid">
                <div class="col"><section class="pnl"><header><span>判定する音</span></header><div class="pb eva-tuner-reading" data-judgment="none">
                    <div class="syncrow"><div class="note-big" data-eva-note>—</div>
                        <div class="sync"><i>シンクロ率<small>SYNC RATE</small></i><b><span data-eva-sync>—</span><small hidden>%</small></b></div>
                    </div>
                    <div class="al" role="status"><span class="rail" aria-hidden="true"></span>
                        <div class="bd"><b class="jp" data-eva-alert>未測定</b><span class="en" data-eva-alert-en></span></div>
                    </div>
                    <div class="rd"><span><i>検出音</i><b data-eva-hz>—</b> Hz</span><span><i>誤差</i><b data-eva-cents>—</b> cent</span></div>
                    <div class="twave"><canvas class="eva-tuner-wave" role="img" aria-label="音程のずれを示す波形"></canvas></div>
                </div></section></div>
                <div class="col eva-analysis">
                    <section class="pnl"><header id="memberTunerLevelLabel"><span>入力の大きさ</span></header><div class="pb"></div></section>
                    <section class="pnl"><header><span>スペクトラム</span></header><div class="pb">
                        <div class="spx"><svg data-tuner-canvas role="img" aria-label="スペクトラム" viewBox="0 0 420 200"></svg></div>
                        <fieldset class="rg"><legend>解析の方式</legend>
                            <label class="rr"><input type="radio" name="eva-tuner-range" data-tuner-range="harmonics" checked><span>倍音重視</span><small>HARMONIC</small></label>
                            <label class="rr"><input type="radio" name="eva-tuner-range" data-tuner-range="full"><span>全音域</span><small>FULL RANGE</small></label>
                        </fieldset>
                    </div></section>
                    <section class="pnl"><header><span>基準周波数</span></header><div class="pb"></div></section>
                </div>
            </div>`);
        q('.tbar').append(q('[data-tuner-pause]'), q('.tuner-statusbar'));
        q('.tbar').after(q('[data-tuner-status]'));
        for (const selector of ['.tuner-readout', '.tuner-meter', '[data-tuner-maximize]', '[data-tuner-legend]']) q(selector).hidden = true;
        q('.tgrid .pnl > header').append(q('.tuner-judgment-settings'));
        q('.spx').after(root.querySelector('.tuner-graph [data-tuner-legend]'));
        const level = q('[data-tuner-level-bar]');
        level.className = 'lvl';
        level.insertAdjacentHTML('beforeend', '<i aria-hidden="true"></i>'.repeat(24));
        q('.eva-analysis .pb').append(level);
        q('.tuner-level').remove();
        root.querySelector('.tuner-graph').remove();
        const referencePanel = q('.eva-analysis .pnl:last-child .pb');
        const reference = q('.tuner-reference');
        reference.classList.add('a4');
        reference.querySelectorAll('button').forEach(button => button.classList.add('btn'));
        referencePanel.append(reference, q('[data-tuner-reference-note]'));
    }

    function paint(canvas, model, time) {
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const width = Math.max(120, canvas.clientWidth || 320);
        const height = Math.max(80, canvas.clientHeight || 190);
        const ratio = Math.min(globalObj.devicePixelRatio || 1, 2);
        const pixels = Math.round(width * ratio);
        const rows = Math.round(height * ratio);
        if (canvas.width !== pixels) canvas.width = pixels;
        if (canvas.height !== rows) canvas.height = rows;
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.fillStyle = '#060405';
        ctx.fillRect(0, 0, width, height);
        const top = 24;
        const bottom = height - 30;
        const middle = (top + bottom) / 2;
        const amplitude = (bottom - top) * .34;
        const angle = u => u * Math.PI * 2 * 1.25 - time * 1.55;
        const y = phase => middle + Math.sin(phase) * amplitude;
        const drift = model?.angle || 0;
        ctx.strokeStyle = 'rgba(244,232,220,.55)';
        ctx.lineWidth = 1.2;
        for (let column = 1; column <= 4; column++) {
            const x = width * column / 5;
            for (const row of [top + 20, middle, bottom - 20]) {
                ctx.beginPath();
                ctx.moveTo(x - 6, row);
                ctx.lineTo(x + 6, row);
                ctx.moveTo(x, row - 6);
                ctx.lineTo(x, row + 6);
                ctx.stroke();
            }
        }
        function tube(offset, palette, lineWidth) {
            palette.forEach((color, strand) => {
                ctx.beginPath();
                for (let i = 0; i <= 96; i++) {
                    const u = i / 96;
                    const point = y(angle(u) + offset + strand * .275);
                    if (i === 0) ctx.moveTo(u * width, point);
                    else ctx.lineTo(u * width, point);
                }
                ctx.strokeStyle = color;
                ctx.lineWidth = lineWidth;
                ctx.stroke();
            });
        }
        const background = Array(3).fill('rgba(175,22,16,.42)');
        tube(1.9, background, 1.5);
        if (Math.abs(drift) > .001) tube(1.9 + drift, background, 1.5);
        tube(0, reference, 1.8);
        for (let i = 0; i <= 96; i += 5) {
            const u = i / 96;
            const phase = angle(u);
            const a = y(phase + .275);
            const b = y(phase + drift + .275);
            const radius = Math.max(Math.abs(a - b) / 2, Math.abs(y(phase + .55) - y(phase)) / 2 + 3);
            ctx.strokeStyle = reference[1];
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.ellipse(u * width, (a + b) / 2, 6, radius, 0, 0, Math.PI * 2);
            ctx.stroke();
        }
        if (model) tube(drift, Array(3).fill(colors[model.judgment]), 2.4);
        ctx.strokeStyle = ctx.fillStyle = '#f4e8dc';
        ctx.fillRect(0, top - 2, width, 3);
        ctx.fillRect(0, bottom - 1, width, 3);
        ctx.font = '700 11px "Barlow Condensed",sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const scale = cents => width * (.06 + (cents + 50) / 100 * .88);
        for (let tick = -50; tick <= 50; tick += 10) {
            const x = scale(tick);
            ctx.lineWidth = tick === 0 ? 2 : 1.2;
            ctx.beginPath();
            ctx.moveTo(x, bottom + 2);
            ctx.lineTo(x, bottom + (tick === 0 ? 10 : 6));
            ctx.stroke();
            ctx.fillText(tick > 0 ? '+' + tick : String(tick), x, bottom + 11);
        }
        if (model) {
            const x = scale(model.marker);
            ctx.fillStyle = colors[model.judgment];
            ctx.beginPath();
            ctx.moveTo(x, bottom - 3);
            ctx.lineTo(x - 6, bottom - 14);
            ctx.lineTo(x + 6, bottom - 14);
            ctx.closePath();
            ctx.fill();
        }
    }

    function spectrumPoints(data) {
        return Array.from(data.frequencies || [], (hz, index) => {
            const db = data.values?.[index];
            if (!Number.isFinite(hz) || hz < data.range.min || hz > Math.min(data.range.max, data.nyquist)
                || !Number.isFinite(db) || !Number.isFinite(data.source?.[index])) return null;
            return [hz, Math.max(0, Math.min(100, 100 * (db - data.floor) / (data.ceiling - data.floor)))];
        });
    }

    function buildSpec(svg, range, width) {
        svg.replaceChildren();
        function mk(tag, attrs) {
            const el = svg.ownerDocument.createElementNS(NS, tag);
            for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
            svg.append(el);
            return el;
        }
        const left = 46, right = 410, top = 10, base = 166;
        const x = hz => left + (right - left) * Math.log(hz / range.min) / Math.log(range.max / range.min);
        const y = level => base - level / 100 * (base - top);
        const ticks = lib.graph.visibleTicks(range, hz => x(hz) * width / 420);
        let labelX = -Infinity;
        for (const tick of ticks) {
            const hz = tick.frequency;
            const px = x(hz);
            mk('line', { x1: px, x2: px, y1: 4, y2: base, stroke: mint, 'stroke-width': 1.6, opacity: .85, class: 'spectrum-grid' });
            const first = hz === range.min, last = hz === range.max;
            if (first || last || (tick.x - labelX >= 38 && (right - px) * width / 420 >= 38)) {
                mk('text', { x: px, y: 194, 'text-anchor': first ? 'start' : last ? 'end' : 'middle', 'data-frequency': hz })
                    .textContent = hz < 1000 ? hz + ' Hz' : hz / 1000 + ' kHz';
                labelX = tick.x;
            }
        }
        for (let column = 0; column < 8; column++) {
            const px = left + (column + .5) * (right - left) / 8;
            for (let level = 25; level <= 100; level += 25) {
                const py = y(level);
                mk('path', { d: `M${px - 4},${py}H${px + 4}M${px},${py - 4}V${py + 4}`, fill: 'none', stroke: mint, 'stroke-width': 1.4, opacity: .85 });
            }
        }
        mk('path', { d: `M38 4V${base}H${right}`, fill: 'none', stroke: amber, 'stroke-width': 2, class: 'spectrum-ruler' });
        for (let i = 0; i <= 16; i++) {
            const py = y(i * 6.25);
            mk('path', { d: `M34 ${py}H38`, stroke: amber, 'stroke-width': 1.5 });
            if (i % 4 === 0) mk('text', { x: 32, y: py, 'text-anchor': 'end', 'dominant-baseline': 'central', class: 'spectrum-level' }).textContent = i * 6.25;
        }
        const target = mk('line', { stroke: mint, y1: top, y2: base, visibility: 'hidden' });
        const trace = mk('path', { fill: 'none', stroke: amber, 'stroke-width': 2.2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', class: 'spectrum-trace' });
        return { x, y, target, trace };
    }

    function drawSpec(graph, data) {
        let connected = false;
        let path = '';
        if (!data.cleared) for (const point of spectrumPoints(data)) {
            if (!point) { connected = false; continue; }
            path += (connected ? 'L' : 'M') + graph.x(point[0]).toFixed(1) + ' ' + graph.y(point[1]).toFixed(1);
            connected = true;
        }
        graph.trace.setAttribute('d', path);
        const target = data.target;
        const visible = target >= data.range.min && target <= Math.min(data.nyquist, data.range.max);
        graph.target.setAttribute('visibility', visible ? 'visible' : 'hidden');
        if (visible) {
            graph.target.setAttribute('x1', graph.x(target));
            graph.target.setAttribute('x2', graph.x(target));
        }
    }

    function attach(root) {
        const q = selector => root.querySelector(selector);
        const card = q('.eva-tuner-reading');
        const wave = q('.eva-tuner-wave');
        const svg = q('[data-tuner-canvas]');
        const reduced = globalObj.matchMedia('(prefers-reduced-motion: reduce)');
        const level = Array.from(q('.lvl').querySelectorAll('i'));
        const nodes = ['alert', 'alert-en', 'sync', 'note', 'hz', 'cents'].map(key => q('[data-eva-' + key + ']'));
        let model = null, time = 0, graph, axisKey;
        return {
            level: fraction => level.forEach((segment, i) => {
                segment.className = i < Math.round(fraction * 24) ? 'on' + (i > 19 ? ' r' : i > 15 ? ' w' : '') : '';
            }),
            reading(snapshot) {
                model = readingModel(snapshot);
                card.dataset.judgment = model?.judgment || 'none';
                const state = {
                    normal: ['正常', 'PITCH SYNCHRONIZED'],
                    caution: ['注意', 'PITCH DEVIATION - CAUTION'],
                    warning: ['警告', 'PITCH DEVIATION - WARNING'],
                };
                const text = model ? [
                    ...state[model.judgment], model.rate.toFixed(1), model.note,
                    model.hz.toFixed(1), (model.cents >= 0 ? '+' : '') + model.cents.toFixed(1),
                ] : ['未測定', '', '—', '—', '—', '—'];
                nodes.forEach((node, i) => { if (node.textContent !== text[i]) node.textContent = text[i]; });
                nodes[2].nextElementSibling.hidden = !model;
            },
            spectrum(data) {
                if (data.now) time = data.now / 1000;
                const width = svg.clientWidth || 320;
                const key = data.range.id + ':' + width;
                if (axisKey !== key) {
                    graph = buildSpec(svg, data.range, width);
                    axisKey = key;
                }
                drawSpec(graph, data);
                paint(wave, model, reduced.matches || !model ? 0 : time);
            },
        };
    }

    lib.evaView = { prepare, attach, readingModel, spectrumPoints };
    lib.releases.eva_view = TUNER_RELEASE_ID;
})(typeof window === 'undefined' ? globalThis : window);
