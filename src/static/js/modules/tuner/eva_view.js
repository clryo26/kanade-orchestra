(function (globalObj) {
    'use strict';

    var TUNER_RELEASE_ID = 't-07aca8212def';
    var lib = globalObj.PortalTunerLib;
    var colors = { normal: '#82ff77', caution: '#ffc046', warning: '#ff505b', none: '#ffc046' };
    var reference = ['#5dc7ff', '#ff72bd', '#ff9c3e'];

    function readingModel(snapshot) {
        if (!snapshot || snapshot.state === 'none' || !Number.isFinite(snapshot.cents)) return null;
        var abs = Math.abs(snapshot.cents);
        return {
            note: snapshot.targetNote?.label || '—',
            hz: snapshot.frequency,
            cents: snapshot.cents,
            rate: Math.max(0, 100 - abs),
            judgment: abs <= 5 ? 'normal' : abs <= 20 ? 'caution' : 'warning',
            angle: snapshot.cents / 50 * 3,
            marker: Math.max(-50, Math.min(50, snapshot.cents)),
        };
    }

    function prepare(root) {
        root.dataset.evaTuner = '';
        root.querySelector('.tuner-readout').insertAdjacentHTML('beforebegin',
            '<section class="eva-tuner-reading" data-judgment="none"><p data-eva-alert>未測定</p>'
            + '<div><span>シンクロ率</span><strong data-eva-sync>—</strong></div>'
            + '<div><span>判定音</span><strong data-eva-note>—</strong></div>'
            + '<div><span>検出周波数</span><strong data-eva-hz>— Hz</strong></div>'
            + '<div><span>誤差</span><strong data-eva-cents>— cent</strong></div></section>'
            + '<canvas class="eva-tuner-wave" aria-label="音程誤差の波形"></canvas>');
        root.querySelector('.tuner-range').outerHTML = '<fieldset class="tuner-range eva-tuner-range">'
            + '<legend>解析方式</legend><label><input type="radio" name="eva-tuner-range" data-tuner-range="harmonics" checked>倍音重視</label>'
            + '<label><input type="radio" name="eva-tuner-range" data-tuner-range="full">全音域</label></fieldset>';
        var measurement = globalObj.document.createElement('div');
        var analysis = globalObj.document.createElement('div');
        measurement.className = analysis.className = 'eva-tuner-column';
        measurement.append(...['.tuner-judgment-settings', '.eva-tuner-reading', '.eva-tuner-wave']
            .map(function (selector) { return root.querySelector(selector); }));
        analysis.append(...['.tuner-level', '.tuner-graph', '.tuner-reference', '.tuner-reference-note']
            .map(function (selector) { return root.querySelector(selector); }));
        root.append(measurement, analysis);
    }

    function surface(canvas, fallbackHeight) {
        var ratio = globalObj.devicePixelRatio || 1;
        var width = canvas.clientWidth || 320;
        var height = canvas.clientHeight || fallbackHeight;
        var ctx = canvas.getContext('2d');
        if (!ctx) return null;
        var pixels = Math.round(width * ratio);
        var rows = Math.round(height * ratio);
        if (canvas.width !== pixels) canvas.width = pixels;
        if (canvas.height !== rows) canvas.height = rows;
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, width, height);
        return { ctx: ctx, width: width, height: height };
    }

    function waveY(x, width, shift, band, height) {
        return height * (0.23 + band * 0.19) + Math.sin(x / width * 4 * Math.PI + shift) * height * 0.09;
    }

    function drawWave(canvas, model, time) {
        var s = surface(canvas, 170);
        if (!s) return;
        var { ctx, width, height } = s;
        var phase = time / 900;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, width, height * 0.78);
        ctx.clip();
        function trace(shift, band, color, lineWidth) {
            ctx.strokeStyle = color;
            ctx.lineWidth = lineWidth;
            ctx.beginPath();
            for (var x = 0; x <= width; x += 1) {
                var y = waveY(x, width, shift, band, height);
                if (x === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            ctx.stroke();
        }
        reference.forEach(function (color, band) {
            trace(phase, band, '#6c2638', 5);
            if (model) {
                trace(phase + model.angle, band, '#6c2638', 5);
                ctx.strokeStyle = '#883744';
                ctx.lineWidth = 1;
                for (var x = 18; x < width; x += Math.max(22, width / 12)) {
                    var a = waveY(x, width, phase, band, height);
                    var b = waveY(x, width, phase + model.angle, band, height);
                    ctx.beginPath();
                    ctx.ellipse(x, (a + b) / 2, 7, Math.max(0.35, Math.abs(a - b) / 2), 0, 0, Math.PI * 2);
                    ctx.stroke();
                }
            }
            trace(phase, band, color, 1.5);
            if (model) {
                ctx.shadowColor = colors[model.judgment];
                ctx.shadowBlur = 7;
                trace(phase + model.angle, band, colors[model.judgment], 1.2);
                ctx.shadowBlur = 0;
            }
        });
        ctx.restore();
        ctx.font = '12px monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#ffc046';
        var left = 22;
        var span = width - 44;
        var baseline = height - 25;
        for (var tick = -50; tick <= 50; tick += 10) {
            var px = left + (tick + 50) / 100 * span;
            ctx.fillRect(px, baseline, 1, 5);
            if (tick % 50 === 0) ctx.fillText(tick > 0 ? '+50' : String(tick), px, height - 3);
        }
        ctx.fillText('cent', width - 50, height - 3);
        if (model) {
            var mark = left + (model.marker + 50) / 100 * span;
            ctx.fillStyle = colors[model.judgment];
            ctx.beginPath();
            ctx.moveTo(mark - 6, baseline - 10);
            ctx.lineTo(mark + 6, baseline - 10);
            ctx.lineTo(mark, baseline);
            ctx.fill();
        }
    }

    function spectrumPoints(data) {
        return Array.from(data.frequencies || [], function (f, i) {
            var db = data.values?.[i];
            if (!Number.isFinite(f) || f < 0 || f > Math.min(data.nyquist, 4000)
                || !Number.isFinite(db) || !Number.isFinite(data.source?.[i])) return null;
            return [f, Math.max(0, Math.min(100, 100 * (db - data.floor) / (data.ceiling - data.floor)))];
        });
    }

    function drawSpectrum(canvas, data) {
        var s = surface(canvas, 200);
        if (!s) return;
        var { ctx, width, height } = s;
        var x = function (hz) { return 35 + hz / 4000 * (width - 53); };
        var y = function (value) { return height - 23 - value / 100 * (height - 38); };
        ctx.font = '11px monospace';
        ctx.fillStyle = '#ffc046';
        ctx.strokeStyle = '#765124';
        for (var level = 0; level <= 100; level += 25) {
            ctx.fillText(String(level), 6, y(level) + 4);
            ctx.beginPath(); ctx.moveTo(x(0), y(level)); ctx.lineTo(x(4000), y(level)); ctx.stroke();
        }
        for (var hz = 0; hz <= 4000; hz += 1000) {
            ctx.textAlign = hz === 4000 ? 'right' : 'center';
            ctx.fillText(hz ? hz / 1000 + ' kHz' : '0', x(hz), height - 5);
            ctx.beginPath(); ctx.moveTo(x(hz), y(0)); ctx.lineTo(x(hz), y(100)); ctx.stroke();
        }
        ctx.textAlign = 'left';
        ctx.strokeStyle = '#ffc046';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x(0), y(100)); ctx.lineTo(x(0), y(0)); ctx.lineTo(x(4000), y(0)); ctx.stroke();
        ctx.lineWidth = 1;
        ctx.strokeStyle = '#82ff77';
        for (var column = 250; column < 4000; column += 500) {
            for (var row = 25; row <= 100; row += 25) {
                var a = x(column);
                var b = y(row);
                ctx.beginPath(); ctx.moveTo(a - 3, b); ctx.lineTo(a + 3, b);
                ctx.moveTo(a, b - 3); ctx.lineTo(a, b + 3); ctx.stroke();
            }
        }
        ctx.strokeStyle = '#ffc046';
        ctx.shadowColor = '#ff9c3e';
        ctx.shadowBlur = 8;
        ctx.beginPath();
        var continuous = false;
        spectrumPoints(data).forEach(function (point) {
            if (!point) { continuous = false; return; }
            if (continuous) ctx.lineTo(x(point[0]), y(point[1]));
            else ctx.moveTo(x(point[0]), y(point[1]));
            continuous = true;
        });
        ctx.stroke();
        ctx.shadowBlur = 0;
        var min = data.frequencies?.[0] ?? Infinity;
        if (data.target >= min && data.target <= Math.min(data.nyquist, 4000)) {
            var target = x(data.target);
            ctx.strokeStyle = ctx.fillStyle = '#82ff77';
            ctx.beginPath(); ctx.moveTo(target, y(100)); ctx.lineTo(target, y(0)); ctx.stroke();
            ctx.fillText('+', target - 3, y(100));
        }
    }

    function attach(root) {
        var card = root.querySelector('.eva-tuner-reading');
        var wave = root.querySelector('.eva-tuner-wave');
        var spectrum = root.querySelector('[data-tuner-canvas]');
        var reduced = globalObj.matchMedia('(prefers-reduced-motion: reduce)');
        var nodes = ['alert', 'sync', 'note', 'hz', 'cents'].map(function (key) {
            return card.querySelector('[data-eva-' + key + ']');
        });
        var model = null;
        var time = 0;
        return {
            reading: function (snapshot) {
                model = readingModel(snapshot);
                card.dataset.judgment = model?.judgment || 'none';
                var text = model ? [
                    { normal: '正常', caution: '注意', warning: '警告' }[model.judgment],
                    model.rate.toFixed(1) + '%', model.note, model.hz.toFixed(1) + ' Hz',
                    (model.cents >= 0 ? '+' : '') + model.cents.toFixed(1) + ' cent',
                ] : ['未測定', '—', '—', '— Hz', '— cent'];
                nodes.forEach(function (el, i) { if (el.textContent !== text[i]) el.textContent = text[i]; });
            },
            spectrum: function (data) {
                time = data.now || 0;
                drawSpectrum(spectrum, data);
                drawWave(wave, model, reduced.matches || !model ? 0 : time);
            },
        };
    }

    lib.evaView = { prepare: prepare, attach: attach, readingModel: readingModel, waveY: waveY, spectrumPoints: spectrumPoints };
    lib.releases.eva_view = TUNER_RELEASE_ID;
})(typeof window === 'undefined' ? globalThis : window);
