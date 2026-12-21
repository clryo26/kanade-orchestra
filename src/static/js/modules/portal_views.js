// Frontend split: extracted from main.js.
// Loaded after main.js; functions intentionally remain global for legacy handlers.

var appState = window.portalRuntimeContext.appState;
var $ = window.portalRuntimeContext.getById;

function joinedAtMonthInputValue(value) {
    const text = String(value || '').trim();
    const match = text.match(/^(\d{4})[-\/\.](\d{2})/);
    return match ? `${match[1]}-${match[2]}` : '';
}

function renderConcertRecordView() {
    const container = $('memberConcertRecordInfo');
    if (!container) return;
    // Build once per render; no cross-render cache or invalidation is needed.
    // Keep both performance order and each group's existing stable video sort.
    const videosByPerformance = new Map();
    for (const video of appState.concertRecordVideos || []) {
        const key = String(video.performance_id || '');
        if (!videosByPerformance.has(key)) videosByPerformance.set(key, []);
        videosByPerformance.get(key).push(video);
    }
    const performances = (appState.performances || []).filter((performance) =>
        videosByPerformance.has(String(performance.id || '')));
    if (!performances.length) {
        container.innerHTML = '<p class="text-muted mb-0">演奏会記録はまだ登録されていません</p>';
        return;
    }
    container.innerHTML = performances.map((performance) => {
        const videos = [...videosByPerformance.get(String(performance.id || ''))]
            .sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0) || Number(a.id || 0) - Number(b.id || 0));
        return `
            <section class="info-block">
                <h5 class="mb-1">${escapeHtml(performance.title || '演奏会')}</h5>
                <div class="small text-muted mb-3">${escapeHtml(formatDateWithWeekday(performance.date || ''))}</div>
                <div class="row g-3">
                    ${videos.map((video) => `
                        <div class="col-12 col-md-6 col-xl-4">
                            <div class="card h-100">
                                ${video.thumbnail_url
                                    ? `<img src="${escapeHtml(video.thumbnail_url)}" alt="${escapeHtml(video.title || performance.title || 'YouTube動画')}" class="card-img-top" loading="lazy">`
                                    : `<div class="bg-light border-bottom d-flex align-items-center justify-content-center text-muted" style="aspect-ratio: 16 / 9;">サムネイルなし</div>`
                                }
                                <div class="card-body d-flex flex-column">
                                    <h6 class="card-title">${escapeHtml(video.title || performance.title || 'YouTube動画')}</h6>
                                    <div class="mt-auto">
                                        <a class="btn btn-outline-primary btn-lg concert-record-link-button" href="${escapeHtml(video.youtube_url || '')}" target="_blank" rel="noopener noreferrer">視聴する</a>
                                    </div>
                                </div>
                            </div>
                        </div>
                    `).join('')}
                </div>
            </section>
        `;
    }).join('');
}

// renderMemberIntros moved to feature module.

async function showOwnProfileEditForm(memberId) {
    const member = memberDetailById(memberId) || memberSummaryById(memberId);
    const container = $('memberIntroInfo');
    if (!member || !container || String(member.id || '') !== String(appState.currentUserMemberId || '')) {
        showAlert('編集できるプロフィールが見つかりません', 'warning');
        return;
    }
    clearMemberIntroCache();
    await loadMemberDetail(memberId);
    const detail = memberDetailById(memberId) || member;
    const joinedAtMonth = joinedAtMonthInputValue(detail.joined_at);
    container.innerHTML = `
        <div class="card">
            <div class="card-header d-flex flex-wrap justify-content-between align-items-center gap-2">
                <span>プロフィール編集</span>
                <button class="btn btn-sm btn-outline-secondary" id="profileEditCancelBtn" type="button">戻る</button>
            </div>
            <div class="card-body">
                <div class="row g-3">
                    <div class="col-md-4">
                        <label class="form-label" for="profilePhotoFile">プロフィール写真</label>
                        <input type="file" class="form-control" id="profilePhotoFile" accept="image/*">
                    </div>
                    <div class="col-md-4">
                        <label class="form-label" for="profileJoinedAt">入団年月</label>
                        <input type="month" class="form-control" id="profileJoinedAt" value="${escapeHtml(joinedAtMonth)}">
                    </div>
                    <div class="col-md-4">
                        <label class="form-label" for="profileIntroducer">紹介者</label>
                        <input type="text" class="form-control" id="profileIntroducer" value="${escapeHtml(detail.introducer || '')}">
                    </div>
                    <div class="col-12">
                        <label class="form-label" for="profileRole">役割</label>
                        <input type="text" class="form-control" id="profileRole" value="${escapeHtml(detail.role || '')}">
                    </div>
                    <div class="col-md-6">
                        <label class="form-label" for="profileInstrumentHistory">楽器歴</label>
                        <textarea class="form-control" id="profileInstrumentHistory" rows="4">${escapeHtml(detail.instrument_history || '')}</textarea>
                    </div>
                    <div class="col-md-6">
                        <label class="form-label" for="profilePastOrchestras">過去所属オケ</label>
                        <textarea class="form-control" id="profilePastOrchestras" rows="4">${escapeHtml(detail.past_orchestras || '')}</textarea>
                    </div>
                    <div class="col-12">
                        <label class="form-label" for="profileComment">コメント</label>
                        <textarea class="form-control" id="profileComment" rows="4">${escapeHtml(detail.comment || '')}</textarea>
                    </div>
                </div>
                <div class="d-flex flex-wrap gap-2 mt-3">
                    <button class="btn btn-primary" id="profileSaveBtn" type="button">保存</button>
                    <button class="btn btn-outline-secondary" id="profileEditCancelBtnBottom" type="button">キャンセル</button>
                </div>
            </div>
        </div>
    `;
    $('profileSaveBtn')?.addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => saveOwnProfile(detail.id)));
    $('profileEditCancelBtn')?.addEventListener('click', () => void showMemberIntroView());
    $('profileEditCancelBtnBottom')?.addEventListener('click', () => void showMemberIntroView());
}

async function saveOwnProfile(memberId) {
    const current = memberDetailById(memberId) || memberSummaryById(memberId);
    if (!current || String(current.id || '') !== String(appState.currentUserMemberId || '')) {
        showAlert('編集できるプロフィールが見つかりません', 'warning');
        return;
    }
    const photoFile = $('profilePhotoFile')?.files?.[0];
    const photoUrl = current.photo_url || '';
    const payload = {
        photo_url: photoUrl,
        expected_updated_at: current.updated_at || '',
        joined_at: $('profileJoinedAt')?.value || '',
        introducer: $('profileIntroducer')?.value.trim() || '',
        role: $('profileRole')?.value.trim() || '',
        instrument_history: $('profileInstrumentHistory')?.value.trim() || '',
        past_orchestras: $('profilePastOrchestras')?.value.trim() || '',
        comment: $('profileComment')?.value.trim() || ''
    };
    const formData = new FormData();
    Object.entries(payload).forEach(([key, value]) => {
        formData.append(key, String(value ?? ''));
    });
    if (photoFile) {
        formData.append('photo_file', photoFile);
    }
    const updatedMember = await request(`/api/members/${encodeURIComponent(memberId)}/profile`, {
        _portalFileOperation: true,
        method: 'PUT',
        body: formData,
    });
    if (updatedMember) {
        upsertMemberSummary(updatedMember);
        storeMemberDetailRecord(updatedMember.id, updatedMember, 'loaded');
    }
    renderMembers();
    renderPaymentAdmin();
    clearMemberIntroCache();
    await showMemberIntroView();
    showAlert('プロフィールを保存しました', 'success');
}

// function renderEvents() moved to modules/events.js.

// function renderPerformances() moved to modules/performances.js.

// renderSchedules moved to feature module.

// renderMemberViews moved to feature module.

// The notice integration wraps setupPortalHome/renderPortalHome. This portal
// view is already loaded before navigation can render the home screen, so it
// is the narrowest place to load the optional integration without growing the
// static initial script bundle.
var portalNoticesModuleLoadPromise = null;

function ensurePortalNoticesModuleLoaded() {
    if (window.__KANADE_PORTAL_NOTICES_MODULE_LOADED__) {
        return Promise.resolve();
    }
    if (portalNoticesModuleLoadPromise) {
        return portalNoticesModuleLoadPromise;
    }

    portalNoticesModuleLoadPromise = new Promise(function (resolve, reject) {
        var script = document.createElement('script');
        script.src = '/static/js/modules/notices.js?v=20261218-eva-v7';
        script.async = true;
        script.addEventListener('load', function () {
            if (window.__KANADE_PORTAL_NOTICES_MODULE_LOADED__) {
                resolve();
                return;
            }
            portalNoticesModuleLoadPromise = null;
            reject(new Error('Portal notices module loaded but initialization hooks are unavailable'));
        }, { once: true });
        script.addEventListener('error', function () {
            portalNoticesModuleLoadPromise = null;
            reject(new Error('Portal notices module failed to load'));
        }, { once: true });
        document.head.appendChild(script);
    });
    return portalNoticesModuleLoadPromise;
}

function portalHomeMemoState() {
    if (!appState.portalHomeMemo || typeof appState.portalHomeMemo !== 'object') {
        appState.portalHomeMemo = {
            announcementsRef: null,
            performancesRef: null,
            today: '',
            topAnnouncements: [],
            nextPerformance: null,
        };
    }
    return appState.portalHomeMemo;
}

function portalHomeTopAnnouncements() {
    const memo = portalHomeMemoState();
    const source = appState.announcements || [];
    if (memo.announcementsRef === source && Array.isArray(memo.topAnnouncements)) {
        return memo.topAnnouncements;
    }
    memo.announcementsRef = source;
    memo.topAnnouncements = [...source]
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
        .slice(0, 5);
    return memo.topAnnouncements;
}


function evaThemeActive() {
    return typeof document !== 'undefined' && document.documentElement?.dataset?.portalTheme === 'eva';
}

function evaPerformanceAt(now) {
    const today = evaJstDate(now);
    const performances = appState.performances || [];
    const memo = portalHomeMemoState();
    if (memo.evaResult?.today === today && memo.evaPerformances === performances) return memo.evaResult;
    let performance = null;
    let hasUndatedPerformance = false;
    for (const item of performances) {
        const date = String(item.date || '');
        const midnight = new Date(date + 'T00:00:00Z');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+midnight)
            || midnight.toISOString().slice(0, 10) !== date) {
            hasUndatedPerformance = true;
        } else if (date >= today && (!performance || date < performance.date)) {
            performance = item;
        }
    }
    memo.evaPerformances = performances;
    memo.evaResult = { today, performance, hasUndatedPerformance };
    return memo.evaResult;
}

const evaDateFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' });

function evaJstDate(now) {
    return evaDateFormatter.format(now);
}

function evaNormalizedTime(value) {
    const match = String(value || '').trim().match(/^(\d{1,2}:\d{2})(:[0-5]\d)?$/);
    const time = normalizeClockText(match?.[1]);
    return time ? time + (match[2] || '') : '';
}

function evaClockTime(value) {
    return evaNormalizedTime(value).slice(0, 5) || '未定';
}

function evaPerformanceTiles(performance, home = false) {
    const values = [
        [home ? '日付' : 'DATE', formatDateWithWeekday(performance.date)],
        [home ? '開場' : 'OPEN', evaClockTime(performance.open_time)],
        [home ? '開演' : 'START', evaClockTime(performance.start_time)],
        [home ? '会場' : 'LOCATION', performance.venue || '未定'],
    ];
    const conductor = escapeHtml(performance.conductor || '未定');
    const conductorContent = home
        ? '<span>作戦総指揮:</span> <strong>' + conductor + '</strong>'
        : '作戦総指揮: ' + conductor;
    return '<dl class="eva-performance-details">' + values.map(([label, value]) =>
        '<div><dt>' + label + '</dt><dd>' + escapeHtml(value) + '</dd></div>').join('')
        + '</dl><p class="eva-conductor">' + conductorContent + '</p>';
}

function evaClockGlyphs(digits) {
    const shapes = [
        'M7 2H33L28 7H12Z', 'M35 4L39 8V26L33 29L31 24V10Z',
        'M33 32L39 35V53L35 57L31 51V37Z', 'M12 54H28L34 60H6Z',
        'M7 32L10 37V51L5 57L1 53V35Z', 'M5 4L10 10V24L7 29L1 26V8Z',
        'M11 27H29L33 30L29 33H11L7 30Z',
    ];
    let offset = 0;
    const glyphs = [...digits].map((digit) => {
        const x = offset;
        offset += digit === ':' || digit === '.' ? 17 : 45;
        const glyph = digit === ':' ? '<circle cx="5" cy="20" r="3"/><circle cx="5" cy="42" r="3"/>'
            : digit === '.' ? '<circle cx="5" cy="56" r="3"/>'
            : shapes.map((shape) => '<path d="' + shape + '"/>').join('');
        return '<g transform="translate(' + x + ' 0)">' + glyph + '</g>';
    });
    return '<svg class="eva-segments" role="img" viewBox="0 0 ' + offset + ' 62">' + glyphs.join('') + '</svg>';
}

function updateEvaClock(container, remaining) {
    const units = [Math.floor(remaining / 8640000), Math.floor(remaining / 360000) % 24,
        Math.floor(remaining / 6000) % 60, Math.floor(remaining / 100) % 60, remaining % 100];
    const formatted = units.map(value => String(value).padStart(2, '0'));
    const digits = formatted.slice(0, 4).join(':') + '.' + formatted[4];
    let svg = container.querySelector('.eva-segments');
    if (!svg || svg.dataset.digits?.length !== digits.length) {
        container.innerHTML = '<p class="eva-clock-units">日 / 時 / 分 / 秒</p>' + evaClockGlyphs(digits);
        svg = container.querySelector('.eva-segments');
    }
    if (svg.dataset.digits === digits) return;
    const lit = ['abcdef', 'bc', 'abdeg', 'abcdg', 'bcfg', 'acdfg', 'acdefg', 'abc', 'abcdefg', 'abcdfg'];
    [...svg.children].forEach((glyph, i) => {
        if (digits[i] === svg.dataset.digits?.[i]) return;
        [...glyph.children].forEach((segment, index) => {
            if (lit[digits[i]]) segment.setAttribute('class',
                lit[digits[i]].includes('abcdefg'[index]) ? 'eva-segment-lit' : 'eva-segment-off');
        });
    });
    svg.dataset.digits = digits;
    const label = units[0] + '日 ' + units[1] + '時間 ' + units[2] + '分 ' + units[3] + '秒';
    if (svg.getAttribute('aria-label') !== label) svg.setAttribute('aria-label', label);
}

function evaParticipantCount(performance) {
    if (!performance?.id) return '未設定';
    if (!evaCollectionReceived('castings')) return evaHomeCollectionLabel('castings');
    const participants = new Set();
    for (const row of appState.castings || []) {
        if (String(row.performance_id) !== String(performance.id)) continue;
        for (const member of row.members || []) {
            const id = String(member.member_id ?? '').trim();
            if (id && ['string', 'number'].includes(typeof member.member_id)) participants.add('id:' + id);
        }
        for (const extra of row.extras || []) {
            const name = String(extra.name || '').trim();
            if (name) participants.add(JSON.stringify([name, String(extra.part || '').trim()]));
        }
    }
    return participants.size ? participants.size + '名' : '未設定';
}

const evaAttendanceStates = new Map([
    ['present', ['出席', 'nominal', '出席で登録されています。']],
    ['late', ['遅刻', 'warning', '遅刻で登録されています。']],
    ['leave_early', ['早退', 'warning', '早退で登録されています。']],
]);

function evaPracticeLabel(english, japanese) {
    return '<div class="eva-practice-label"><span lang="en">' + english + '</span><span>'
        + japanese + '</span></div>';
}

function renderEvaAttendance(attendance, received, response) {
    const [label, tone, description] = response
        ? evaAttendanceStates.get(response.status) || ['欠席', 'warning', '欠席で登録されています。']
        : ['未登録', 'emergency', '出欠を登録してください'];
    const time = ['late', 'leave_early'].includes(response?.status) ? evaClockTime(response.planned_time) : '未定';
    const statusText = received ? description : evaHomeCollectionLabel('absences');
    const key = JSON.stringify([received, label, tone, time, statusText]);
    if (attendance.dataset.evaAttendanceKey === key) return;
    attendance.dataset.evaAttendanceKey = key;
    attendance.innerHTML = received
        ? evaPracticeLabel('STATUS', '作戦参加予定')
            + '<section class="eva-practice-value eva-attendance-alert" data-tone="' + tone + '" aria-labelledby="evaAttendanceStatus">'
            + '<span class="eva-attendance-band" aria-hidden="true"></span>'
            + '<div class="eva-attendance-body"><h3 id="evaAttendanceStatus" class="eva-practice-value-text">' + label + '</h3>'
            + '<div class="eva-attendance-title" lang="en">ATTENDANCE STATUS</div>'
            + '</div></section><p class="eva-attendance-note">'
            + (time === '未定' ? statusText : label + '予定時刻 <time>' + escapeHtml(time) + '</time>') + '</p>'
        : '作戦参加予定: ' + statusText;
}

function renderEvaHomeData(now = new Date(), target = evaPerformanceAt(now)) {
    if (!evaHomeVisible() || !$('evaStatus')) return;
    const { today, performance } = target;
    $('evaPerformanceTitle').textContent = performance?.title || '未定';
    $('evaToday').dateTime = today;
    $('evaToday').textContent = '本日 ' + formatDateWithWeekday(today);
    $('evaPieceCount').textContent = performance ? normalizePerformancePieces(performance.pieces || []).length + '曲'
        : (evaCollectionReceived('performances') ? '対象なし' : '未取得');
    $('evaParticipantCount').textContent = evaParticipantCount(performance);
    const startTime = schedule => {
        const time = evaNormalizedTime(schedule.start_time) || evaNormalizedTime(splitTimeRange(schedule.time).start);
        return time ? time.padEnd(8, ':00') : '24:00:00';
    };
    const schedulesReceived = evaCollectionReceived('schedules');
    const schedule = schedulesReceived ? (appState.schedules || [])
        .filter(item => isValidPerformanceDate(item.date) && item.date >= today)
        .sort((a, b) => a.date.localeCompare(b.date) || startTime(a).localeCompare(startTime(b)))[0] : null;
    const details = $('evaPracticeDetails');
    if (schedule) {
        const values = [
            ['DATE', '練習予定日', formatDateWithWeekday(schedule.date)],
            ['TIME', '時刻', scheduleTimeLabel(schedule) || '未定'],
            ['LOCATION', '練習場所', schedule.venue || '未定'],
        ];
        details.innerHTML = values.map(([english, japanese, value]) => '<div class="eva-practice-item">'
            + evaPracticeLabel(english, japanese)
            + '<div class="eva-practice-value"><strong class="eva-practice-value-text">'
            + escapeHtml(value) + '</strong></div></div>').join('');
    } else {
        details.textContent = schedulesReceived ? '予定なし' : evaHomeCollectionLabel('schedules');
    }
    const attendance = $('evaAttendance');
    if (!attendance.hasAttribute('aria-live')) {
        attendance.setAttribute('aria-live', 'polite');
        attendance.setAttribute('aria-atomic', 'true');
    }
    attendance.hidden = !schedule;
    if (schedule) {
        const received = evaCollectionReceived('absences');
        const responses = received ? (appState.absences || []).filter(item =>
            String(item.schedule_id) === String(schedule.id)) : [];
        const memberId = String(appState.currentUserMemberId || '');
        const name = currentUserMemberName();
        // Match absenceBelongsToCurrentUser even before absences.js is loaded.
        const response = responses.find(item => memberId
            ? String(item.member_id || '') === memberId
            : !item.member_id && name && item.name === name);
        renderEvaAttendance(attendance, received, response);
    } else if (attendance.dataset.evaAttendanceKey) {
        delete attendance.dataset.evaAttendanceKey;
        attendance.textContent = '';
    }
}

function renderEvaCountdown(now = new Date()) {
    const home = $('memberHomeTab')?.hidden === false;
    const container = $(home ? 'evaCountdown' : 'evaPerformanceCountdown');
    if (!container) return;
    const target = evaPerformanceAt(now);
    const { today, performance, hasUndatedPerformance } = target;
    if (container.evaTarget !== performance || container.evaDate !== today || !container.firstChild) {
        container.evaTarget = performance;
        container.evaDate = today;
        container.innerHTML = '<div><h2>本番まで</h2>'
            + (performance?.date === today ? '<strong>本番当日</strong>' : '')
            + '<div class="eva-clock-value"></div></div>' + (home && performance ? '<div>' + evaPerformanceTiles(performance, true) + '</div>' : '');
        if (home) renderEvaHomeData(now, target);
    }
    const clock = container.querySelector('.eva-clock-value');
    const startTime = evaNormalizedTime(performance?.start_time);
    const start = startTime ? Date.parse(performance.date + 'T' + startTime + '+09:00') : NaN;
    if (Number.isFinite(start)) {
        updateEvaClock(clock, Math.max(0, Math.floor((start - now) / 10)));
    } else {
        const label = performance
            ? (Date.parse(performance.date) - Date.parse(today)) / 86400000 + '日 / 開演時刻未定'
            : !evaCollectionReceived('performances') ? '演奏会情報を取得中'
                : hasUndatedPerformance ? '本番日未定' : '次回演奏会情報なし';
        if (clock.textContent !== label || clock.firstElementChild) clock.textContent = label;
    }
    return start;
}

function evaPaymentAlert() {
    if (!['members', 'performances', 'payments', 'castings'].every(evaCollectionReceived)
        || !paymentMemberForPayment()) return null;
    return paymentAlertInfo();
}

function renderEvaHomeStatus(groups) {
    if (!evaThemeActive() || !$('evaStatus')) return;
    const items = (groups || portalMenuGroups()).flatMap((group) => group.items);
    const payment = items.find((item) => item.key === 'member-payment');
    const alert = payment ? evaPaymentAlert() : null;
    const warning = $('evaPaymentWarning');
    const overdue = alert?.hasAlert;
    const types = [
        alert?.duesOverdue && '団費',
        alert?.overduePerformanceIds.size && '演奏会費',
    ].filter(Boolean);
    $('evaPaymentStatus').hidden = !payment;
    $('evaPaymentValue').textContent = alert ? (overdue ? types.join('・') + '未納' : '警告なし') : '判定待ち';
    renderEvaHomeData();
    warning.hidden = !overdue;
    warning.replaceChildren();
    if (overdue) {
        const title = document.createElement('strong');
        title.textContent = '警告　' + types.join('・') + 'の未納があります';
        warning.append(title, evaShortcut(payment.label, () => openPortalMenuTab(payment.tab)));
    }
    const shortcuts = ['member-schedule', 'member-practice-instruction', 'member-recording']
        .map((key) => items.find((item) => item.key === key))
        .filter(Boolean)
        .map((item) => evaShortcut(item.label, () => openPortalMenuTab(item.tab), item.tab));
    $('evaShortcuts').replaceChildren(...shortcuts);
    if (typeof renderPortalNewBadges === 'function') renderPortalNewBadges($('evaShortcuts'));
    const equipment = [['member-tuner', '音程測定'], ['member-metronome', '速度基準']]
        .filter(([tab]) => items.some(item => item.tab === tab))
        .map(([tab, label]) => evaShortcut(label, () => {
            if (evaThemeActive() && portalMenuGroups().some(group => group.items.some(item => item.tab === tab))) {
                openPortalMenuTab(tab);
            }
        }, tab, true));
    const section = $('evaEquipment');
    if (section) {
        $('evaEquipmentButtons').replaceChildren(...equipment);
        section.hidden = equipment.length === 0;
    }
}

function evaShortcut(label, action, tab, equipment) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-outline-primary';
    if (equipment) {
        button.classList.add('tool');
        const text = document.createElement('b');
        text.textContent = label;
        button.append(text);
    } else button.textContent = label;
    if (tab) button.dataset.evaShortcut = tab;
    button.addEventListener('click', action);
    return button;
}

let evaHomeTimer;
let evaVisibilityObserver;
let evaDesktop;

function syncEvaHomeClock() {
    clearTimeout(evaHomeTimer);
    evaHomeTimer = undefined;
    if (!evaThemeActive() || document.hidden || $('memberPanel')?.hidden !== false
        || ![$('memberHomeTab'), $('memberPerformanceTab')].some(tab => tab?.hidden === false)) return;
    const now = new Date();
    const today = evaJstDate(now);
    const performances = $('evaPerformanceCountdown');
    if (performances?.evaRenderDate && performances.evaRenderDate !== today) {
        renderMemberPerformances();
        return;
    }
    const start = renderEvaCountdown(now);
    const midnight = Date.parse(today + 'T00:00:00+09:00') + 86400000;
    const delay = start > now ? Math.min(10, midnight - now) : midnight - now;
    evaHomeTimer = setTimeout(syncEvaHomeClock, delay);
}

function syncEvaMemberVisibility() {
    if (!evaThemeActive()) return;
    mountEvaHome();
    const panel = $('memberPanel');
    const home = $('memberHomeTab');
    const memberVisible = panel?.hidden === false;
    if (!memberVisible) syncEvaMemberView(null);
    if ($('evaBrand')) $('evaBrand').hidden = !memberVisible;
    if ($('evaSidebar')) $('evaSidebar').hidden = !memberVisible || !evaDesktop?.matches;
    if ($('evaDashboard')) $('evaDashboard').hidden = false;
    if (memberVisible && evaDesktop?.matches && $('portalDrawer')?.hidden === false) closePortalDrawer();

    // Routes share the hidden attribute for tab, panel and history transitions.
    evaVisibilityObserver?.disconnect();
    evaVisibilityObserver ??= new MutationObserver(syncEvaMemberVisibility);
    for (const element of [panel, home, $('memberPerformanceTab')].filter(Boolean)) {
        evaVisibilityObserver.observe(element, { attributes: true, attributeFilter: ['hidden'] });
    }
    syncEvaHomeClock();
    if (typeof syncEvaHomeDataLoads === 'function') syncEvaHomeDataLoads();
}

function syncEvaDrawerWidth() {
    if ($('memberPanel')?.hidden === false) closePortalDrawer();
    syncEvaMemberVisibility();
}

const evaMemberViews = new Map([
    ['memberPracticeInstructionTab', 'TRAINING ORDERS'],
    ['memberPieceInfoTab', 'TARGET DATA'],
    ['memberPartInfoTab', 'SECTION DATA'],
    ['memberBowingTab', 'BOWING PROTOCOL'],
    ['memberFlyerDistributionTab', 'DISTRIBUTION'],
    ['memberPerformanceDayTab', 'DEPLOYMENT PLAN'],
    ['memberSheetTab', 'SCORE ARCHIVE'],
    ['memberSheetViewerTab', 'SCORE VIEWER'],
    ['memberCastingTab', 'CREW ASSIGNMENT'],
    ['memberIntroTab', 'PERSONNEL FILE'],
    ['memberPaymentTab', 'ACCOUNT STATUS'],
    ['memberEventTab', 'EVENT COORDINATION'],
    ['memberDateAdjustmentTab', 'SCHEDULE COORDINATION'],
    ['memberSnsTab', 'EXTERNAL LINK'],
    ['memberDesiredPieceTab', 'REQUEST LIST'],
    ['memberPromotionTab', 'PUBLICITY'],
    ['memberAlbumTab', 'VISUAL RECORD'],
    ['memberConcertRecordTab', 'OPERATION LOG'],
    ['notificationSettingsTab', 'ALERT SETTINGS'],
    ['themeSettingsTab', 'DISPLAY THEME'],
    ['memberManualTab', 'OPERATION MANUAL'],
]);

let evaMemberView;
let evaMemberViewObserver;
let evaRadioSequence = 0;
const evaViewDecorations = new Map();

function addEvaViewRadios(select, label) {
    const group = document.createElement('div');
    group.className = 'eva-view-radios';
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', label);
    const name = 'eva-view-choice-' + ++evaRadioSequence;
    const radios = Array.from(select.options, option => {
        const choice = document.createElement('label');
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = name;
        radio.value = option.value;
        choice.append(radio, option.label);
        group.append(choice);
        return radio;
    });
    const sync = () => {
        radios.forEach((radio, index) => {
            radio.checked = index === select.selectedIndex;
            radio.disabled = select.matches(':disabled') || select.options[index].disabled;
        });
    };
    const change = event => {
        const index = radios.indexOf(event.target);
        if (index === -1 || select.selectedIndex === index) return;
        const restoreFocus = select.id === 'desiredPieceGenreFilter' && document.activeElement === event.target;
        select.selectedIndex = index;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        // The genre filter replaces its own DOM synchronously. Restore focus
        // after decorating the replacement so arrow keys can keep navigating.
        if (restoreFocus && !select.isConnected) {
            decorateEvaMemberView();
            evaViewDecorations.get($(select.id))?.focusSelected();
        }
    };
    group.addEventListener('change', change);
    select.addEventListener('change', sync);
    sync();
    select.after(group);
    select.setAttribute('data-eva-radio-source', '');
    evaViewDecorations.set(select, {
        sync,
        focusSelected() {
            radios[select.selectedIndex]?.focus();
        },
        remove() {
            select.removeAttribute('data-eva-radio-source');
            select.removeEventListener('change', sync);
            group.removeEventListener('change', change);
            group.remove();
        },
    });
}

function addEvaViewDisclosure(panel, label, open, heading) {
    const button = document.createElement('button');
    button.className = 'eva-view-disclosure';
    button.type = 'button';
    button.textContent = label;
    button.setAttribute('aria-expanded', String(open));
    const toggle = () => button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') === 'false'));
    button.addEventListener('click', toggle);
    if (heading) heading.setAttribute('data-eva-disclosure-heading', '');
    panel.prepend(button);
    evaViewDecorations.set(panel, {
        remove() {
            heading?.removeAttribute('data-eva-disclosure-heading');
            button.removeEventListener('click', toggle);
            button.remove();
        },
    });
}

function evaViewEditClick(event) {
    const edit = event.target.closest('.promotion-edit-btn, .desired-piece-edit-btn');
    if (!edit) return;
    const promotion = edit.matches('.promotion-edit-btn');
    const id = $(promotion ? 'promotionId' : 'desiredPieceId');
    if (id?.value !== (promotion ? edit.dataset.promotionId : edit.dataset.desiredPieceId)) return;
    const title = $(promotion ? 'promotionTitle' : 'desiredPieceTitle');
    title?.closest('.info-block')?.querySelector('.eva-view-disclosure')?.setAttribute('aria-expanded', 'true');
    title?.focus();
}

function decorateEvaMemberView() {
    const view = evaMemberView;
    if (!view || !evaThemeActive() || view.hidden || $('memberPanel')?.hidden !== false) return;
    // Renderers replace their lists in place. Drop detached enhancements before
    // processing new nodes, without recreating existing form or media elements.
    for (const [element, decoration] of evaViewDecorations) {
        if (!view.contains(element)) {
            decoration.remove();
            evaViewDecorations.delete(element);
        }
    }
    const header = view.querySelector(':scope > .card > .card-header');
    if (header && !evaViewDecorations.has(header)) {
        const title = document.createElement('span');
        title.className = 'eva-view-subtitle';
        title.lang = 'en';
        title.textContent = evaMemberViews.get(view.id);
        header.append(title);
        evaViewDecorations.set(header, { remove: () => title.remove() });
    }
    const choices = {
        memberDateAdjustmentTab: '.date-adjustment-my-status',
        memberEventTab: '#eventResponseStatus',
        memberDesiredPieceTab: '#desiredPieceGenreFilter',
    }[view.id];
    if (choices) {
        for (const select of view.querySelectorAll(choices)) {
            const existing = evaViewDecorations.get(select);
            if (existing) {
                existing.sync();
                continue;
            }
            const label = select.labels[0] || select.closest('.col-12')?.querySelector('label')
                || select.previousElementSibling;
            addEvaViewRadios(select, label?.textContent.trim() || '回答');
        }
    }
    if (view.id === 'memberManualTab') {
        for (const [index, panel] of Array.from(view.querySelectorAll('#memberManualInfo > .info-block')).entries()) {
            const heading = panel.querySelector('h5, h6');
            if (heading && !evaViewDecorations.has(panel)) {
                addEvaViewDisclosure(panel, heading.textContent, index === 0, heading);
            }
        }
    }
    const form = view.id === 'memberPromotionTab' ? view.querySelector('.promotion-form')
        : view.id === 'memberDesiredPieceTab' ? view.querySelector('#desiredPieceId')?.closest('section') : null;
    if (form && !evaViewDecorations.has(form)) {
        const heading = form.querySelector('h5');
        const hasDraft = Array.from(form.querySelectorAll('input, textarea')).some(field =>
            field.type === 'checkbox' ? field.checked : field.value);
        addEvaViewDisclosure(form, heading?.textContent || '宣伝を登録', hasDraft, heading);
    }
    if (view.id === 'notificationSettingsTab') {
        const device = view.querySelector('#notificationEnableBtn')?.parentElement;
        const categories = view.querySelector('#notificationSettingsForm');
        for (const [region, label] of [[device, 'この端末'], [categories, '通知の種類']]) {
            if (!region || evaViewDecorations.has(region)) continue;
            const heading = document.createElement('h5');
            heading.className = 'eva-view-panel-heading';
            heading.textContent = label;
            region.prepend(heading);
            evaViewDecorations.set(region, { remove: () => heading.remove() });
        }
    }
    for (const region of view.querySelectorAll('.table-responsive, .sheet-viewer-body, #memberCastingInfo .info-block:has(.casting-table)')) {
        if (region.hasAttribute('tabindex') || evaViewDecorations.has(region)) continue;
        region.tabIndex = 0;
        evaViewDecorations.set(region, { remove: () => region.removeAttribute('tabindex') });
    }
    evaMemberViewObserver?.takeRecords();
}

function syncEvaMemberView(target) {
    const panel = $('memberPanel');
    const view = evaThemeActive() && panel?.hidden === false && target?.hidden === false
        && panel.contains(target) && evaMemberViews.has(target.id) ? target : null;
    if (view !== evaMemberView) {
        evaMemberViewObserver?.disconnect();
        evaMemberView?.removeEventListener('click', evaViewEditClick);
        evaViewDecorations.forEach(decoration => decoration.remove());
        evaViewDecorations.clear();
        evaMemberView = view;
        if (view) {
            view.addEventListener('click', evaViewEditClick);
            evaMemberViewObserver ??= new MutationObserver(decorateEvaMemberView);
            evaMemberViewObserver.observe(view, {
                childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'],
            });
        }
    }
    if (view) decorateEvaMemberView();
}

function syncEvaThemeAppearance(active, authReset = false) {
    clearTimeout(evaHomeTimer);
    if (typeof syncEvaRecordingAppearance === 'function') syncEvaRecordingAppearance(active, authReset);
    if (typeof renderMemberPerformances === 'function' && $('memberPerfInfo')) renderMemberPerformances();
    if ($('portalDrawer')?.hidden === false) closePortalDrawer();
    const currentView = appState.currentPortalTab?.panelId === 'memberPanel'
        ? $('memberPanel')?.querySelector('.tab-content:not([hidden])') : null;
    if (active) {
        evaDesktop ??= window.matchMedia('(min-width: 761px)');
        evaDesktop.addEventListener('change', syncEvaDrawerWidth);
        document.addEventListener('visibilitychange', syncEvaHomeClock);
        syncEvaMemberVisibility();
        syncEvaMemberView(currentView);
    } else {
        syncEvaMemberView(null);
        evaDesktop?.removeEventListener('change', syncEvaDrawerWidth);
        document.removeEventListener('visibilitychange', syncEvaHomeClock);
        evaVisibilityObserver?.disconnect();
        syncEvaHomeClock();
        if ($('evaBrand')) $('evaBrand').hidden = true;
        $('evaSidebar')?.remove();
        $('evaDashboard')?.remove();
        if (typeof resetEvaHomeDataView === 'function') resetEvaHomeDataView();
    }
    renderMenuGroups($('portalHomeMenu'));
    renderPortalDrawerMenu();
    if (typeof renderPortalNoticeHome === 'function' && $('portalHomeAnnouncements')) {
        renderPortalNoticeHome($('portalHomeAnnouncements'), undefined, false);
    }
}

function renderPortalHome() {
    if (!window.__KANADE_PORTAL_NOTICES_MODULE_LOADED__) {
        ensurePortalNoticesModuleLoaded()
            .then(function () {
                // notices.js replaces these functions only after its hooks exist.
                setupPortalHome();
                renderPortalHome();
            })
            .catch(function (error) {
                console.warn('[portal-notices] script load failed', error);
            });
        return;
    }
    const announceContainer = $('portalHomeAnnouncements');
    const countdownContainer = $('portalHomeCountdown');
    const menuContainer = $('portalHomeMenu');
    if (!announceContainer || !countdownContainer || !menuContainer) return;

    const announcements = portalHomeTopAnnouncements();
    announceContainer.innerHTML = announcements.length
        ? '<div class="list-group" id="portalHomeAnnouncementList"></div>'
        : '<p class="text-muted mb-0">お知らせはまだありません</p>';
    const announcementList = $('portalHomeAnnouncementList');
    if (announcementList) {
        announcements.forEach((ann) => {
            announcementList.appendChild(announcementItem(ann, false, { portalHomeOneLine: true }));
        });
    }

    const nextPerf = nextPerformance();
    const countdown = nextPerf ? daysUntil(nextPerf.date) : null;
    const countdownLabel = countdown === 0
        ? '本番当日！頑張りましょう！！'
        : `本番まであと${Math.max(0, countdown)}日！`;
    countdownContainer.innerHTML = nextPerf && countdown !== null
        ? `<section class="portal-countdown-card">
            <div class="portal-countdown-main">${countdownLabel}</div>
            <div class="portal-countdown-sub">${escapeHtml(nextPerf.title || '')} / ${escapeHtml(formatDateWithWeekday(nextPerf.date, ''))}</div>
        </section>`
        : `<section class="portal-countdown-card muted">
            <div class="portal-countdown-main">演奏会情報はまだありません</div>
            <div class="portal-countdown-sub">管理メニューから演奏会情報を登録してください</div>
        </section>`;

    renderMenuGroups(menuContainer);
    if (evaThemeActive()) {
        syncEvaHomeClock();
        if (typeof syncEvaHomeDataLoads === 'function') syncEvaHomeDataLoads();
    }
}

function sortedFlyerDistributionFacilities() {
    return [...(appState.flyerDistributions || [])].sort((a, b) =>
        String(a.facility_name || '').localeCompare(String(b.facility_name || ''), 'ja')
        || String(a.area_address || '').localeCompare(String(b.area_address || ''), 'ja')
    );
}

function sortedPerformancesForFlyerDistribution() {
    return [...(appState.performances || [])]
        .filter((perf) => isUpcomingPerformanceDate(perf.date))
        .sort((a, b) =>
            String(a.date || '').localeCompare(String(b.date || ''))
            || String(a.title || '').localeCompare(String(b.title || ''), 'ja')
        );
}

function flyerDistributionMemberOptionsHtml(selected = '') {
    const current = String(selected || '');
    return ['<option value="">選択してください</option>']
        .concat(sortedMembersByPartAndKana(appState.members || []).map((member) => {
            const id = String(member.id || '');
            const part = member.part ? `（${member.part}）` : '';
            return `<option value="${escapeHtml(id)}" ${id === current ? 'selected' : ''}>${escapeHtml(memberDisplayName(member) + part)}</option>`;
        }))
        .join('');
}

function flyerDistributionMemberName(memberId) {
    const member = (appState.members || []).find((item) => String(item.id || '') === String(memberId || ''));
    return member ? memberDisplayName(member) : '';
}

function findFlyerDistributionAssignment(performanceId, facilityId) {
    return (appState.flyerDistributionAssignments || []).find((item) =>
        String(item.performance_id || '') === String(performanceId || '')
        && String(item.flyer_distribution_id || '') === String(facilityId || '')
    ) || null;
}

function hasDuplicateFlyerDistributionAssignment(performanceId, facilityId, currentAssignmentId = '') {
    const currentId = String(currentAssignmentId || '');
    return (appState.flyerDistributionAssignments || []).some((item) =>
        String(item.performance_id || '') === String(performanceId || '')
        && String(item.flyer_distribution_id || '') === String(facilityId || '')
        && String(item.id || '') !== currentId
    );
}

function renderFlyerDistributionView() {
    const container = $('memberFlyerDistributionInfo');
    if (!container) return;

    const performances = sortedPerformancesForFlyerDistribution();
    const facilities = sortedFlyerDistributionFacilities();

    if (!performances.length) {
        container.innerHTML = '<p class="text-muted mb-0">演奏会情報はまだありません</p>';
        return;
    }
    if (!facilities.length) {
        container.innerHTML = '<p class="text-muted mb-0">チラシ配布先はまだ登録されていません</p>';
        return;
    }

    container.innerHTML = performances.map((performance) => {
        const performanceId = String(performance.id || '');
        return `
            <section class="info-block mb-3">
                <h5 class="mb-2">${escapeHtml(performance.title || '演奏会')}</h5>
                <div class="small text-muted mb-3">${escapeHtml(formatDateWithWeekday(performance.date || '', '日付未設定'))}</div>
                <div class="list-group">${facilities.map((facility) => {
                    const assignment = findFlyerDistributionAssignment(performance.id, facility.id);
                    const facilityId = String(facility.id || '');
                    const distributedMemberId = String(assignment?.distributed_member_id || '');
                    const assignmentNote = String(assignment?.note || '');
                    return `
                        <div class="list-group-item" data-flyer-assignment-row data-performance-id="${escapeHtml(performanceId)}" data-facility-id="${escapeHtml(facilityId)}">
                            <input type="hidden" class="flyer-assignment-id" value="${escapeHtml(String(assignment?.id || ''))}">
                            <div class="fw-bold mb-1">${escapeHtml(facility.facility_name || '')}</div>
                            <div class="small text-muted mb-2">${escapeHtml(facility.area_address || '')}</div>
                            <div class="row g-2 align-items-end">
                                <div class="col-md-6">
                                    <label class="form-label mb-1">配布者</label>
                                    <select class="form-select flyer-distributed-member-id">${flyerDistributionMemberOptionsHtml(distributedMemberId)}</select>
                                </div>
                                <div class="col-md-6">
                                    <label class="form-label mb-1">配布日</label>
                                    <input type="date" class="form-control flyer-distributed-date" value="${escapeHtml(String(assignment?.distributed_date || ''))}">
                                </div>
                                <div class="col-12">
                                    <label class="form-label mb-1">備考</label>
                                    <textarea class="form-control flyer-assignment-note multiline-text" rows="3" placeholder="配布登録の備考（任意）">${escapeHtml(assignmentNote)}</textarea>
                                </div>
                            </div>
                            ${String(assignmentNote).trim() ? `<div class="small text-muted mt-2 multiline-text">登録済み備考: ${escapeHtml(assignmentNote)}</div>` : ''}
                            <div class="d-flex flex-wrap gap-2 mt-2">
                                <button class="btn btn-sm btn-success flyer-assignment-save-btn" type="button">保存</button>
                                <button class="btn btn-sm btn-outline-danger flyer-assignment-delete-btn" type="button" ${assignment?.id ? '' : 'disabled'}>削除</button>
                            </div>
                        </div>
                    `;
                }).join('')}</div>
            </section>
        `;
    }).join('');

    container.querySelectorAll('.flyer-assignment-save-btn').forEach((button) => {
        button.addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => saveFlyerDistributionAssignment(event.currentTarget)));
    });
    container.querySelectorAll('.flyer-assignment-delete-btn').forEach((button) => {
        button.addEventListener('click', (event) => withButtonStatus(event.currentTarget, '削除中...', () => deleteFlyerDistributionAssignment(event.currentTarget)));
    });
}

async function saveFlyerDistributionAssignment(button) {
    const row = button?.closest('[data-flyer-assignment-row]');
    if (!row) return;

    const performanceId = String(row.dataset.performanceId || '');
    const facilityId = String(row.dataset.facilityId || '');
    if (!performanceId || !facilityId) {
        showAlert('配布情報の識別子が不正です', 'warning');
        return;
    }

    const assignmentId = row.querySelector('.flyer-assignment-id')?.value || '';
    const distributedMemberId = row.querySelector('.flyer-distributed-member-id')?.value || '';
    const distributedDate = row.querySelector('.flyer-distributed-date')?.value || '';
    const assignmentNote = row.querySelector('.flyer-assignment-note')?.value || '';

    const payload = {
        performance_id: Number(performanceId),
        flyer_distribution_id: Number(facilityId),
        distributed_member_id: distributedMemberId || '',
        distributed_member_name: flyerDistributionMemberName(distributedMemberId),
        distributed_date: distributedDate,
        note: assignmentNote,
    };

    if (hasDuplicateFlyerDistributionAssignment(performanceId, facilityId, assignmentId)) {
        showAlert('同じ演奏会・配布先の配布情報は1件のみ登録できます。画面を更新して再度お試しください。', 'warning');
        return;
    }

    if (assignmentId) {
        await request(`/api/extra/flyer_distribution_assignments/${encodeURIComponent(assignmentId)}`, jsonOptions('PUT', payload));
    } else {
        await saveExtra('flyer_distribution_assignments', payload);
    }
    await loadExtraData(['flyerDistributionAssignments']);
    renderFlyerDistributionView();
    showAlert('チラシ配布情報を保存しました', 'success');
}

async function deleteFlyerDistributionAssignment(button) {
    const row = button?.closest('[data-flyer-assignment-row]');
    if (!row) return;
    const assignmentId = row.querySelector('.flyer-assignment-id')?.value || '';
    if (!assignmentId) return;
    if (!confirmDelete()) return;
    await request(`/api/extra/flyer_distribution_assignments/${encodeURIComponent(assignmentId)}`, { method: 'DELETE' });
    await loadExtraData(['flyerDistributionAssignments']);
    renderFlyerDistributionView();
    showAlert('チラシ配布情報を削除しました', 'success');
}

function nextPerformance() {
    const memo = portalHomeMemoState();
    const source = appState.performances || [];
    const today = window.portalRuntimeContext.today();
    if (memo.performancesRef === source && memo.today === today) {
        return memo.nextPerformance || null;
    }
    memo.performancesRef = source;
    memo.today = today;
    const upcoming = [...source]
        .filter((perf) => perf.date && perf.date >= today)
        .sort((a, b) => String(a.date).localeCompare(String(b.date)));
    memo.nextPerformance = upcoming[0] || null;
    return memo.nextPerformance;
}

// renderMemberPerformances moved to feature module.

function renderManualView() {
    const container = $('memberManualInfo');
    if (!container) return;
    container.innerHTML = `
        <div class="info-block">
            <h5>${escapeHtml(portalTitleText())} の使い方</h5>
            <p class="mb-0">このポータルでは、練習・演奏会・連絡事項・団員向け機能をまとめて確認できます。困ったときはこのマニュアルを開いて基本操作を確認してください。</p>
        </div>
        <div class="info-block">
            <h6>1. メニューの開き方</h6>
            <ul class="mb-0">
                <li>画面左上のメニューボタンからポータルメニューを開きます。</li>
                <li>各カテゴリのボタンを押すと目的の画面に移動できます。</li>
                <li>メニュー下部の「更新」で最新情報を再読み込みできます。</li>
            </ul>
        </div>
        <div class="info-block">
            <h6>2. 日常的によく使う機能</h6>
            <ul class="mb-0">
                <li>練習予定: 次回以降の練習日、時間、場所、練習曲を確認します。</li>
                <li>練習予定: 練習日ごとに出席・欠席・遅刻・早退を登録します。</li>
                <li>出欠確認: 練習日ごとの出席・欠席・未登録者を確認します。</li>
                <li>録音部屋: 録音の再生やダウンロードを行います。</li>
                <li>パート情報（ボウイング）で、パートごとのボウイング指定を確認・保存できます。</li>
                <li>楽譜ライブラリ: 楽譜の表示やダウンロードを行います。</li>
                <li>支払状況: 団費や演奏会費の登録状況を確認します。</li>
            </ul>
        </div>
        <div class="info-block">
            <h6>3. 団員向けの登録機能</h6>
            <ul class="mb-0">
                <li>イベント調整: 出欠や回答内容を登録します。</li>
                <li>演奏希望曲: 希望曲の登録や投票ができます。</li>
                <li>宣伝: タイトル・概要・画像付きの宣伝内容を登録できます。</li>
            </ul>
        </div>
        <div class="info-block">
            <h6>4. 管理系の機能</h6>
            <ul class="mb-0">
                <li>管理者は管理者メニューから演奏会情報、練習予定、お知らせなどを登録できます。</li>
                <li>録音担当・楽譜担当には専用の管理ボタンが表示されます。</li>
                <li>システム管理者は接続先情報や端末管理などの設定を行えます。</li>
            </ul>
        </div>
        <div class="info-block">
            <h6>5. 困ったとき</h6>
            <ul class="mb-0">
                <li>表示が古い場合は、メニュー下部の「更新」を押してください。</li>
                <li>ログインできない場合は、名前・パート・パスワードを確認してください。</li>
                <li>権限が必要な操作は、管理者またはシステム管理者に依頼してください。</li>
            </ul>
        </div>
    `;
}

// scheduleOptions moved to feature module.

function renderPerformanceFlyerPreview(src) {
    // PERF-R23: the form owns this URL until replacement/clear; keep File intact.
    if (appState.performanceFlyerObjectUrl && appState.performanceFlyerObjectUrl !== src) {
        URL.revokeObjectURL(appState.performanceFlyerObjectUrl);
        appState.performanceFlyerObjectUrl = '';
    }
    const preview = $('perfFlyerPreview');
    if (!preview) return;
    preview.innerHTML = src ? `<img src="${escapeHtml(src)}" alt="チラシ画像" class="performance-flyer-preview" loading="lazy">` : '';
}

async function previewPerformanceFlyer(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;
    const objectUrl = URL.createObjectURL(file);
    if ($('perfFlyerImage')) $('perfFlyerImage').value = $('perfFlyerImage').value || '';
    renderPerformanceFlyerPreview(objectUrl);
    appState.performanceFlyerObjectUrl = objectUrl;
}
