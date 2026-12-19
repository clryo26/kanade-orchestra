(function (globalObj) {
    'use strict';

    var METRONOME_RELEASE_ID = 'm-baf1fac08fa9';
    var lib = globalObj.PortalMetronomeLib;
    var doc = globalObj.document;

    function node(name, attrs) {
        var el = doc.createElementNS('http://www.w3.org/2000/svg', name);
        Object.entries(attrs).forEach(function ([key, value]) { el.setAttribute(key, value); });
        return el;
    }

    function mount(panel, bpm, pendulum, beat) {
        panel.dataset.evaMetronome = '';
        pendulum.hidden = true;
        beat.hidden = true;
        var settings = doc.createElement('div');
        settings.className = 'eva-metronome-settings';
        var form = doc.createElement('fieldset');
        form.innerHTML = '<legend>表示</legend><label><input type="radio" name="eva-metronome-display" value="radar">周回レーダー</label>'
            + '<label><input type="radio" name="eva-metronome-display" value="scope">脈動スコープ</label>';
        settings.append(form);
        var controls = Array.from(panel.children).slice(3);
        settings.append(...controls);
        var visual = doc.createElement('div');
        visual.className = 'eva-metronome-visual';
        visual.setAttribute('aria-hidden', 'true');
        var svg = node('svg', {});
        var center = doc.createElement('span');
        center.className = 'eva-metronome-center';
        visual.append(svg, center);
        panel.append(visual, settings);

        var position = null;
        var mode;
        var geometry = '';
        var lights = [];
        var sweep;
        var trail;

        function rebuild(offsets, length) {
            var radar = mode === 'radar';
            svg.setAttribute('viewBox', radar ? '0 0 300 300' : '0 0 720 190');
            svg.replaceChildren();
            if (radar) {
                [43, 80, 116].forEach(function (r) {
                    svg.append(node('circle', { cx: 150, cy: 150, r: r, class: 'eva-metronome-grid' }));
                });
                trail = node('path', { d: 'M150 150 L95 46 A116 116 0 0 1 150 34 Z', class: 'eva-metronome-trail' });
                sweep = node('line', { x1: 150, y1: 150, x2: 150, y2: 34, class: 'eva-metronome-sweep' });
            } else {
                [40, 75, 110, 145].forEach(function (y) {
                    svg.append(node('path', { d: 'M24 ' + y + 'H696', class: 'eva-metronome-grid' }));
                });
                trail = node('rect', { x: 24, y: 15, height: 130, width: 0, class: 'eva-metronome-trail' });
                sweep = node('path', { d: 'M24 15V145', class: 'eva-metronome-sweep' });
            }
            svg.append(trail, sweep);
            lights = offsets.map(function (offset, index) {
                var down = index === 0 && !position.unaccented;
                var fraction = offset / length;
                var angle = fraction * 2 * Math.PI;
                var x = radar ? 150 + 116 * Math.sin(angle) : 24 + 672 * fraction;
                var y = radar ? 150 - 116 * Math.cos(angle) : 168;
                var group = node('g', { class: 'eva-metronome-light' + (down ? ' eva-downbeat' : '') });
                if (!radar) {
                    group.append(node('path', { d: 'M' + (x - 11) + ' 145 Q' + x + ' 145 ' + x + ' ' + (down ? 42 : 82)
                        + ' Q' + x + ' 145 ' + (x + 16) + ' 145', class: 'eva-metronome-peak' }));
                }
                var label = node('text', { x: x, y: y + 4 });
                label.textContent = index + 1;
                group.append(node('circle', { cx: x, cy: y, r: 13 }), label);
                svg.append(group);
                return group;
            });
        }

        function draw() {
            center.textContent = bpm.textContent;
            var offsets = position ? position.offsets : [];
            var length = position ? position.length : 1;
            var key = [mode, length, offsets.join(','), position?.unaccented].join(':');
            if (geometry !== key) {
                geometry = key;
                rebuild(offsets, length);
            }
            var moving = position && !position.reduced;
            visual.dataset.downbeat = String(Boolean(position && !position.unaccented && position.index === 0));
            sweep.style.display = trail.style.display = moving ? '' : 'none';
            lights.forEach(function (el, index) {
                el.classList.toggle('eva-lit', Boolean(position && (moving ? index <= position.index : index === position.index)));
                el.classList.toggle('eva-current', position?.index === index);
            });
            if (moving) {
                var phase = Math.max(0, Math.min(1, position.offset / length));
                if (mode === 'radar') {
                    var rotation = 'rotate(' + (phase * 360) + ' 150 150)';
                    sweep.setAttribute('transform', rotation);
                    trail.setAttribute('transform', rotation);
                } else {
                    sweep.setAttribute('transform', 'translate(' + (phase * 672) + ' 0)');
                    trail.setAttribute('width', phase * 672);
                }
            }
        }

        function sync() {
            var state = globalObj.portalRuntimeContext?.appState?.portalTheme;
            mode = (state?.pendingDisplay || state?.metronomeDisplay) === 'scope' ? 'scope' : 'radar';
            panel.dataset.display = mode;
            form.disabled = Boolean(state?.displaySaving);
            form.querySelectorAll('input').forEach(function (input) { input.checked = input.value === mode; });
            draw();
        }
        form.onchange = function (event) { void globalObj.savePortalMetronomeDisplay(event.target.value); sync(); };
        doc.addEventListener('portal-metronome-display', sync);
        sync();
        return {
            update: function (next) { position = next; draw(); },
            tempo: function () { center.textContent = bpm.textContent; },
            destroy: function () {
                form.onchange = null;
                doc.removeEventListener('portal-metronome-display', sync);
            },
        };
    }

    lib.evaView = { mount: mount };
    lib.releases.eva_view = METRONOME_RELEASE_ID;
})(typeof window === 'undefined' ? globalThis : window);
