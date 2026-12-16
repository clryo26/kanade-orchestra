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
        script.src = '/static/js/modules/notices.js?v=20261216-eva-home1';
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
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(now);
    let performance = null;
    let hasUndatedPerformance = false;
    for (const item of appState.performances || []) {
        const date = String(item.date || '');
        const midnight = new Date(date + 'T00:00:00Z');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+midnight)
            || midnight.toISOString().slice(0, 10) !== date) {
            hasUndatedPerformance = true;
        } else if (date >= today && (!performance || date < performance.date)) {
            performance = item;
        }
    }
    return { today, performance, hasUndatedPerformance };
}

function evaSevenSegment(days, hours, minutes) {
    const digits = [days, hours, minutes].map((value) => String(value).padStart(2, '0')).join(':');
    const litSegments = ['abcdef', 'bc', 'abdeg', 'abcdg', 'bcfg', 'acdfg', 'acdefg', 'abc', 'abcdefg', 'abcdfg'];
    const shapes = [
        'M7 2H33L28 7H12Z', 'M35 4L39 8V26L33 29L31 24V10Z',
        'M33 32L39 35V53L35 57L31 51V37Z', 'M12 54H28L34 60H6Z',
        'M7 32L10 37V51L5 57L1 53V35Z', 'M5 4L10 10V24L7 29L1 26V8Z',
        'M11 27H29L33 30L29 33H11L7 30Z',
    ];
    let offset = 0;
    const glyphs = [...digits].map((digit) => {
        const x = offset;
        offset += digit === ':' ? 17 : 45;
        const glyph = digit === ':'
            ? '<circle cx="5" cy="20" r="3"/><circle cx="5" cy="42" r="3"/>'
            : shapes.map((shape, index) => {
                const lit = litSegments[Number(digit)].includes('abcdefg'[index]);
                return '<path class="' + (lit ? 'eva-segment-lit' : 'eva-segment-off') + '" d="' + shape + '"/>';
            }).join('');
        return '<g transform="translate(' + x + ' 0)">' + glyph + '</g>';
    });
    return '<svg class="eva-segments" role="img" aria-label="' + days + '日 ' + hours + '時間 ' + minutes
        + '分" viewBox="0 0 ' + offset + ' 62">' + glyphs.join('') + '</svg>';
}

function renderEvaCountdown(now = new Date()) {
    const container = $('evaCountdown');
    if (!container) return;
    const { today, performance, hasUndatedPerformance } = evaPerformanceAt(now);
    $('evaPerformanceTitle').textContent = performance?.title || '';
    $('evaToday').dateTime = today;
    $('evaToday').textContent = '本日 ' + formatDateWithWeekday(today);
    $('evaPieceCount').textContent = performance
        ? normalizePerformancePieces(performance.pieces || []).length + '曲'
        : (evaCollectionReceived('performances') ? '対象なし' : '未取得');

    if (!performance) {
        container.textContent = !evaCollectionReceived('performances') ? '演奏会情報を取得中'
            : hasUndatedPerformance ? '本番日未定' : '次回演奏会情報なし';
        return;
    }
    const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
    const time = performance.start_time || '';
    const start = validTime.test(time) ? Date.parse(performance.date + 'T' + time + '+09:00') : NaN;
    const minutes = Math.max(0, Math.ceil((start - now) / 60000));
    const days = (Date.parse(performance.date) - Date.parse(today)) / 86400000;
    const remaining = Number.isFinite(start)
        ? '<p class="eva-clock-units">日 / 時 / 分</p>' + evaSevenSegment(
            Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60)
        : '<p>' + days + '日 / 開演時刻未定</p>';
    const details = [
        performance.venue && '会場 ' + performance.venue,
        validTime.test(performance.open_time || '') && '開場 ' + performance.open_time,
        Number.isFinite(start) && '開演 ' + time,
    ].filter(Boolean);
    container.innerHTML = '<div><h2>本番まで</h2>' + (days === 0 ? '<strong>本番当日</strong>' : '')
        + remaining + '</div><div class="eva-performance-details"><strong>'
        + escapeHtml(formatDateWithWeekday(performance.date)) + '</strong>'
        + details.map((line) => '<div>' + escapeHtml(line) + '</div>').join('') + '</div>';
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
    $('evaMemberCount').textContent = evaCollectionReceived('members') ? appState.members.length + '件' : '未取得';
    warning.hidden = !overdue;
    warning.replaceChildren();
    if (overdue) {
        const title = document.createElement('strong');
        title.textContent = '警告　' + types.join('・') + 'の未納があります';
        warning.append(title, evaShortcut(payment.label, () => openPortalMenuTab(payment.tab)));
    }
    const shortcuts = ['member-schedule', 'member-sheet']
        .map((key) => items.find((item) => item.key === key))
        .filter(Boolean)
        .map((item) => evaShortcut(item.label, () => openPortalMenuTab(item.tab), item.tab));
    $('evaShortcuts').replaceChildren(...shortcuts, evaShortcut('更新', reloadPortalFromMenu));
}

function evaShortcut(label, action, tab) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-outline-primary';
    button.textContent = label;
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
    if (!evaThemeActive() || document.hidden || $('memberPanel')?.hidden !== false || $('memberHomeTab')?.hidden !== false) return;
    const now = new Date();
    const start = renderEvaCountdown(now);
    const delay = start > now ? (start - now) % 60000 || 60000 : 60000 - now % 60000;
    // Align the display with the saved performance start, including seconds.
    evaHomeTimer = setTimeout(syncEvaHomeClock, delay);
}

function syncEvaMemberVisibility() {
    if (!evaThemeActive()) return;
    const panel = $('memberPanel');
    const home = $('memberHomeTab');
    const memberVisible = panel?.hidden === false;
    if ($('evaBrand')) $('evaBrand').hidden = !memberVisible;
    if ($('evaSidebar')) $('evaSidebar').hidden = !memberVisible || !evaDesktop?.matches;
    if ($('evaDashboard')) $('evaDashboard').hidden = false;
    if (memberVisible && evaDesktop?.matches && $('portalDrawer')?.hidden === false) closePortalDrawer();

    // Routes share the hidden attribute for tab, panel and history transitions.
    evaVisibilityObserver?.disconnect();
    evaVisibilityObserver ??= new MutationObserver(syncEvaMemberVisibility);
    for (const element of [panel, home].filter(Boolean)) {
        evaVisibilityObserver.observe(element, { attributes: true, attributeFilter: ['hidden'] });
    }
    syncEvaHomeClock();
}

function syncEvaDrawerWidth() {
    if ($('memberPanel')?.hidden === false) closePortalDrawer();
    syncEvaMemberVisibility();
}

function syncEvaThemeAppearance(active) {
    if ($('portalDrawer')?.hidden === false) closePortalDrawer();
    if (active) {
        evaDesktop ??= window.matchMedia('(min-width: 761px)');
        evaDesktop.addEventListener('change', syncEvaDrawerWidth);
        document.addEventListener('visibilitychange', syncEvaHomeClock);
        syncEvaMemberVisibility();
    } else {
        evaDesktop?.removeEventListener('change', syncEvaDrawerWidth);
        document.removeEventListener('visibilitychange', syncEvaHomeClock);
        evaVisibilityObserver?.disconnect();
        syncEvaHomeClock();
        for (const id of ['evaBrand', 'evaSidebar', 'evaDashboard']) {
            if ($(id)) $(id).hidden = true;
        }
        $('evaSidebar')?.replaceChildren();
        $('evaShortcuts')?.replaceChildren();
        $('evaPaymentWarning')?.replaceChildren();
        $('evaCountdown')?.replaceChildren();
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
    if (evaThemeActive()) syncEvaHomeClock();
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
