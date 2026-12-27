// Member render functions split from modules/members.js.
// Keep global names for compatibility with legacy non-module loading.

var appState = window.portalRuntimeContext.appState;
var $ = window.portalRuntimeContext.getById;

function joinedAtMonthLabel(value) {
    const match = String(value || '').trim().match(/^(\d{4})[-\/\.](\d{2})/);
    return match ? `${match[1]}年${match[2]}月` : '';
}

function renderMembers(options = {}) {
    const requests = typeof currentAdminPasswordResetRequests === 'function' ? currentAdminPasswordResetRequests() : [];
    const list = $('memberListItems');
    if (list) {
        list.innerHTML = emptyText(appState.members, '団員情報はまだありません');
        sortedMembersByPartAndKana(appState.members).forEach((member) => {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'list-group-item list-group-item-action';
            item.innerHTML = `
                <div class="d-flex flex-wrap justify-content-between align-items-center gap-2">
                    <strong>${escapeHtml(memberDisplayName(member))}</strong>
                    <span class="d-flex flex-wrap gap-2">
                        ${requests.some(row => String(row.member_id) === String(member.id)) ? '<span class="badge member-reset-badge">リセットの依頼あり</span>' : ''}
                        <span class="badge text-bg-secondary">${escapeHtml(member.permission || '一般')}</span>
                        ${member.permission === 'エキストラ' ? `<span class="badge text-bg-info">利用終了: ${escapeHtml(member.system_access_until || '未設定')}</span>` : ''}
                        <span class="badge ${member.password_set ? 'text-bg-success' : 'text-bg-warning'}">パスワード: ${member.password_set ? '設定済み' : '未設定'}</span>
                    </span>
                </div>
            `;
            item.addEventListener('click', () => void selectMember(member.id));
            list.appendChild(item);
        });
    }
    if (!appState.suppressDerivedRender && options.includeDerived !== false) {
        renderMemberExtraViews();
    }
}

function renderMemberIntros() {
    const container = $('memberIntroInfo');
    if (!container) return;
    const introMembers = appState.memberIntroRecords || [];
    if (!introMembers.length) {
        container.innerHTML = '<p class="text-muted mb-0">団員情報はまだありません</p>';
        return;
    }
    const grouped = groupBy(
        sortedMembersByPartAndKana(introMembers),
        'part',
    );
    const entries = Object.entries(grouped);
    const nav = `<div class="member-part-nav mb-3">${entries.map(([part]) => {
        const id = `intro-part-${cssSafeId(part || 'none')}`;
        return `<a class="btn btn-sm btn-outline-primary" href="#${escapeHtml(id)}">${escapeHtml(part || '未設定')}</a>`;
    }).join('')}</div>`;
    container.innerHTML = nav + entries.map(([part, members]) => {
        const sectionId = `intro-part-${cssSafeId(part || 'none')}`;
        return `
        <section class="mb-4" id="${escapeHtml(sectionId)}">
            <h5>${escapeHtml(part || '未設定')}</h5>
            <div class="row g-3">${members.map((member) => `
                <div class="col-md-6 col-xl-4"><div class="card h-100"><div class="card-body member-intro-card-body">
                    ${member.photo_url ? `<img src="${escapeHtml(member.photo_url)}" alt="${escapeHtml(memberDisplayName(member))}" class="member-photo member-intro-photo" loading="lazy" decoding="async">` : ''}
                    <div class="member-intro-text mt-2">
                        <h6 class="mb-1"><span data-portal-new-screen="member-intro" data-portal-new-row="${escapeHtml(String(member.id))}">${escapeHtml(memberDisplayName(member))}</span>${member.is_founder ? '<span class="member-founder-badge ms-2">創設メンバー</span>' : ''}</h6>
                        ${memberKanaName(member) ? `<div class="small text-muted">${escapeHtml(memberKanaName(member))}</div>` : ''}
                        <div class="small text-muted">${escapeHtml(member.part || '')}</div>
                        ${member.joined_at ? `<div class="small mt-2"><strong>入団:</strong> ${escapeHtml(joinedAtMonthLabel(member.joined_at) || member.joined_at)}</div>` : ''}
                        ${member.introducer ? `<div class="small"><strong>紹介者:</strong> ${escapeHtml(member.introducer)}</div>` : ''}
                        ${member.role ? `<div class="small"><strong>役割:</strong> ${escapeHtml(member.role)}</div>` : ''}
                        ${member.instrument_history ? `<div class="small mt-2 multiline-text"><strong>楽器歴:</strong><br>${escapeHtml(member.instrument_history)}</div>` : ''}
                        ${member.past_orchestras ? `<div class="small mt-2 multiline-text"><strong>過去所属オケ:</strong><br>${escapeHtml(member.past_orchestras)}</div>` : ''}
                        ${member.comment ? `<div class="small mt-2 multiline-text member-comment"><strong>コメント:</strong><br>${escapeHtml(member.comment)}</div>` : ''}
                    </div>
                    ${String(member.id || '') === String(appState.currentUserMemberId || '') ? `<div class="mt-3"><button class="btn btn-sm btn-outline-primary member-profile-edit-btn" type="button" data-member-id="${escapeHtml(String(member.id || ''))}">編集</button></div>` : ''}
                </div></div></div>`).join('')}</div>
        </section>`;
    }).join('');
    container.querySelectorAll('.member-intro-photo').forEach((image) => {
        image.addEventListener('error', () => { image.hidden = true; }, { once: true });
    });
    container.querySelectorAll('.member-profile-edit-btn').forEach((button) => {
        button.addEventListener('click', () => void showOwnProfileEditForm(button.dataset.memberId || ''));
    });
    if (typeof renderPortalNewRowBadges === 'function') renderPortalNewRowBadges(container);
}

async function showMemberIntroView() {
    const container = $('memberIntroInfo');
    if (!container) return;
    const wait = window.portalRetryWaitInfo?.('/api/member-introductions', { _forceRevalidate: true });
    if (wait?.blocked && appState.memberIntroIdentity && appState.memberIntroIdentity === memberIntroContext()) {
        showAlert(wait.message, 'warning');
        return;
    }
    container.innerHTML = '<p class="text-muted mb-0">読み込み中です...</p>';
    const pending = ensureMemberIntroDataLoaded();
    // Loading initializes the generation synchronously, before its first await.
    // Ignore failures from a load invalidated by editing or opening a new view.
    const generation = appState.memberIntroGeneration;
    try {
        if (await pending) renderMemberIntros();
    } catch (_error) {
        if (generation !== appState.memberIntroGeneration || appState.memberIntroIdentity !== memberIntroContext()) return;
        container.innerHTML = '<p class="text-muted">団員紹介を読み込めませんでした。</p><button type="button" class="btn btn-outline-primary member-intro-retry">再試行</button>';
        container.querySelector('.member-intro-retry')?.addEventListener('click', () => void showMemberIntroView());
    }
}

function renderMemberViews() {
    renderMemberPerformances();
    renderMemberSchedules();
    renderAnnouncements();
    renderPortalHome();
    renderMemberExtraViews({ includeHeavyLists: false });
}

function renderMemberPerformances() {
    const container = $('memberPerfInfo');
    const upcomingPerformances = appState.performances.filter((perf) => isUpcomingPerformanceDate(perf.date));
    if (typeof evaThemeActive === 'function' && evaThemeActive()) {
        container.innerHTML = '<section id="evaPerformanceCountdown" aria-label="本番まで"></section>'
            + upcomingPerformances.map(perf => {
                const rows = (perf.pieces || []).map((piece, index) =>
                    '<tr><th scope="row">' + String(index + 1).padStart(2, '0') + '</th><td>'
                    + escapeHtml(performancePieceFormalLabel(piece)) + '</td></tr>').join('');
                const flyer = perf.flyer_image ? '<img src="' + escapeHtml(perf.flyer_image)
                    + '" alt="チラシ画像" class="performance-flyer-preview" loading="lazy">' : '';
                return '<article class="info-block eva-performance"><h5>' + escapeHtml(perf.title || '演奏会')
                    + '</h5>' + evaPerformanceTiles(perf)
                    + '<table class="eva-piece-table"><thead><tr><th scope="col">番号</th>'
                    + '<th scope="col">作戦対象（曲目）</th></tr></thead><tbody>' + rows + '</tbody></table>'
                    + flyer + '</article>';
            }).join('');
        $('evaPerformanceCountdown').evaRenderDate = evaJstDate(new Date());
        syncEvaHomeClock();
        return;
    }
    if (!upcomingPerformances.length) {
        container.innerHTML = '<p class="text-muted mb-0">演奏会情報はまだありません</p>';
        return;
    }
    const nextPerf = nextPerformance() || [...upcomingPerformances].sort((a, b) => String(a.date).localeCompare(String(b.date)))[0];
    const countdown = nextPerf ? daysUntil(nextPerf.date) : null;
    const countdownLabel = countdown === 0
        ? '本番当日！頑張りましょう！！'
        : `本番まであと${countdown}日！`;
    container.innerHTML = `${nextPerf && countdown !== null ? `<div class="countdown-banner">${countdownLabel}</div>` : ''}` + upcomingPerformances.map((perf) => `
        <article class="info-block">
            <h5>${escapeHtml(perf.title)}</h5>
            <p>${escapeHtml(formatDateWithWeekday(perf.date))} ${escapeHtml(formatClockTime(perf.open_time))}開場 / ${escapeHtml(formatClockTime(perf.start_time))}開演</p>
            <p>${escapeHtml(perf.venue || '会場未定')} / 指揮: ${escapeHtml(perf.conductor || '未定')}</p>
            <div class="${perf.flyer_image ? 'mb-3' : 'mb-0'}">${(perf.pieces || []).map((piece) => `<div>${escapeHtml(performancePieceFormalLabel(piece))}</div>`).join('')}</div>
            ${perf.flyer_image ? `<div class="mb-0"><img src="${escapeHtml(perf.flyer_image)}" alt="チラシ画像" class="performance-flyer-preview" loading="lazy"></div>` : ''}
        </article>
    `).join('');
}

function renderMemberExtraViews(options = {}) {
    const includeHeavyLists = options.includeHeavyLists !== false;
    // Omitted collections keep the existing public full-render contract.
    const changed = options.collections == null ? null : new Set(options.collections);
    const needs = (...names) => !changed || names.some(name => changed.has(name));
    const parts = !!changed?.has('partSettings');
    if ((needs('absences') || parts) && typeof renderAbsenceView === 'function') renderAbsenceView();
    if (includeHeavyLists && (needs('sheets') || parts) && typeof renderSheetLibraryView === 'function' && typeof bindSheetLibraryFilters === 'function') renderSheetLibraryView();
    if ((needs('practiceInstructions', 'pieceInfos')) && typeof renderPracticeInstructionView === 'function') renderPracticeInstructionView();
    if ((needs('flyerDistributions', 'flyerDistributionAssignments') || parts) && typeof renderFlyerDistributionView === 'function') renderFlyerDistributionView();
    if ((needs('payments', 'castings', 'orgSettings') || parts) && typeof renderPaymentView === 'function') renderPaymentView();
    if ((needs('castings') || parts) && typeof renderCastingView === 'function') renderCastingView();
    if ((needs('eventResponses') || parts) && typeof renderMemberEventView === 'function') renderMemberEventView();
    if ((needs('performanceDayInfos') || parts) && typeof renderPerformanceDayInfoView === 'function') renderPerformanceDayInfoView();
    if ((needs('dateAdjustments', 'dateAdjustmentResponses') || parts) && typeof renderDateAdjustmentView === 'function') renderDateAdjustmentView();
    if ((needs('pieceInfos')) && typeof renderPieceInfoView === 'function') renderPieceInfoView();
    if ((needs('desiredPieces')) && typeof renderDesiredPieceView === 'function') renderDesiredPieceView();
    if ((needs('orgSettings')) && typeof renderManualView === 'function') renderManualView();
    if ((needs('promotions')) && typeof renderPromotionView === 'function') renderPromotionView();
    if (typeof renderAlbumView === 'function') {
        if (needs('albums')) renderAlbumView();
    }
    if ((needs('concertRecordVideos')) && typeof renderConcertRecordView === 'function') renderConcertRecordView();
    if ((needs('snsSettings')) && typeof renderSnsView === 'function') renderSnsView();
}

function renderCastingMembersList() {
    const list = $('castingMembersList');
    if (!list) return;

    const selectedIds = new Set((appState.castingEditingMembers || []).map((member) => String(member.member_id || '')).filter(Boolean));
    const sortedMembers = sortedMembersByPartAndKana(appState.members || []);
    if (!sortedMembers.length) {
        list.innerHTML = '<p class="text-muted mb-0">団員データがありません</p>';
        return;
    }

    list.innerHTML = `<div class="row g-2">${sortedMembers.map((member) => {
        const memberId = String(member.id || '');
        const isChecked = selectedIds.has(memberId);
        const part = member.part ? `（${member.part}）` : '';
        return `
            <div class="col-md-6 col-lg-4">
                <label class="form-check border rounded p-2 h-100">
                    <input class="form-check-input casting-member-checkbox" type="checkbox" value="${escapeHtml(memberId)}" ${isChecked ? 'checked' : ''}>
                    <span class="form-check-label">${escapeHtml(memberDisplayName(member) + part)}</span>
                </label>
            </div>
        `;
    }).join('')}</div>`;

    list.querySelectorAll('.casting-member-checkbox').forEach((checkbox) => {
        checkbox.addEventListener('change', () => {
            const checkedIds = Array.from(list.querySelectorAll('.casting-member-checkbox:checked')).map((input) => String(input.value || ''));
            appState.castingEditingMembers = checkedIds.map((memberId) => {
                const member = appState.members.find((item) => String(item.id || '') === memberId);
                return {
                    member_id: Number(memberId) || 0,
                    part: member?.part || '',
                };
            });
        });
    });
}
