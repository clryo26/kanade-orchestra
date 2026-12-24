// Navigation events split from modules/navigation.js.
// Keep global names for compatibility with legacy non-module loading.

var appState = window.portalRuntimeContext.appState;
var $ = window.portalRuntimeContext.getById;

// ===== Album lazy loading state =====
var lastSelectedMemberTab = null;
var isAlbumsLoadingForMemberTab = false;

function openPortalDrawer() {
    renderPortalDrawerMenu();
    const drawer = $('portalDrawer');
    const backdrop = $('portalDrawerBackdrop');
    if (drawer) drawer.hidden = false;
    if (backdrop) backdrop.hidden = false;
    if ($('portalDrawerToggle')) $('portalDrawerToggle').setAttribute('aria-expanded', 'true');
}

function closePortalDrawer() {
    const drawer = $('portalDrawer');
    const backdrop = $('portalDrawerBackdrop');
    if (drawer) drawer.hidden = true;
    if (backdrop) backdrop.hidden = true;
    if ($('portalDrawerToggle')) $('portalDrawerToggle').setAttribute('aria-expanded', 'false');
}

function ensureAttendanceFollowupLoaded() {
    if (typeof attendanceOverviewSchedules === 'function') return Promise.resolve();
    if (!window.portalRuntimeContext.attendanceFollowupLoadPromise) {
        window.portalRuntimeContext.attendanceFollowupLoadPromise = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = '/static/js/modules/attendance_followup.js?v=20260819-1';
            script.addEventListener('load', resolve, { once: true });
            script.addEventListener('error', () => {
                window.portalRuntimeContext.attendanceFollowupLoadPromise = null;
                reject(new Error('出欠画面の追加機能を読み込めませんでした'));
            }, { once: true });
            document.head.appendChild(script);
        });
    }
    return window.portalRuntimeContext.attendanceFollowupLoadPromise;
}

async function loadAttendanceReminderAfterStartup() {
    const generation = typeof currentDeferredPortalDataGeneration === 'function'
        ? currentDeferredPortalDataGeneration() : null;
    const evaLoads = appState.evaHomeDataView?.loads;
    try {
        await ensureMemberFeatureLoaded('absence');
        await Promise.all([
            ensureAttendanceFollowupLoaded(),
            evaLoads?.get('absences')?.promise || loadExtraData(['absences'], { _requestOrigin: 'automatic' }),
            ...(isDeferredPortalDataLoaded('schedules')
                ? [] : [evaLoads?.get('schedules')?.promise || loadSchedules({ _requestOrigin: 'automatic' })]),
        ]);
        // Extra loads can resolve after failure; only applied data in this generation is safe.
        const absencesLoaded = isDeferredPortalDataLoaded('absences');
        const schedulesLoaded = isDeferredPortalDataLoaded('schedules');
        const sameGeneration = typeof currentDeferredPortalDataGeneration === 'function'
            && generation === currentDeferredPortalDataGeneration();
        if (!absencesLoaded || !schedulesLoaded || !sameGeneration) {
            console.warn('Attendance reminder suppressed: data incomplete or generation changed',
                { absencesLoaded, schedulesLoaded, sameGeneration });
            return;
        }
        if (typeof renderMemberSchedules === 'function') renderMemberSchedules();
        if (typeof showUpcomingAttendanceReminder === 'function') showUpcomingAttendanceReminder();
    } catch (error) {
        console.warn('Attendance reminder data load failed; reminder suppressed', error);
    }
}

// The payment overdue alert on the home menu is judged from castings, which
// bootstrap-lite does not return. Fetch them once after the first paint so the
// alert does not depend on the casting tab having been opened; the menus are
// redrawn by renderAppliedExtraCollections when castings are applied.
async function loadPaymentAlertAfterStartup() {
    if (!appState.currentUserMemberId) return;
    if (typeof isExtraRestrictedMemberTab === 'function' && isExtraRestrictedMemberTab('member-payment')) return;
    if (typeof isPortalMenuVisible === 'function' && !isPortalMenuVisible('member-payment')) return;
    if (typeof isDeferredPortalDataLoaded === 'function' && isDeferredPortalDataLoaded('castings')) return;
    try {
        await (appState.evaHomeDataView?.loads.get('castings')?.promise
            || loadExtraData(['castings'], { _requestOrigin: 'automatic' }));
    } catch (error) {
        console.warn('Payment alert data load failed; alert stays unjudged', error);
    }
}

// loadEssentialData完亁E��で征E��し、完亁E��に起動画面を非表示にする
async function enterPortal(options = {}) {
    const startedTransition = appState.portalAuthTransition || 0;
    if (typeof portalThemeState === 'function') {
        const state = portalThemeState();
        if (!state.published && state.saved === 'eva' && !state.temporaryNormal) {
            const fonts = await prepareEvaTheme(state);
            if (appState.portalTheme !== state) {
                if ((appState.portalAuthTransition || 0) !== startedTransition) {
                    window.portalStartup?.ready();
                } else if (appState.portalAuthVerified) {
                    await enterPortal(options);
                }
                return;
            }
            if (!fonts && state.saved === 'eva') {
                const resume = async (temporaryNormal) => {
                    if (appState.portalTheme !== state) return;
                    state.temporaryNormal = temporaryNormal;
                    try {
                        await enterPortal({ ...options, themeRetried: true });
                    } catch (error) {
                        if (appState.portalTheme !== state) return;
                        window.portalStartup?.showRetry({ message: error.message, retry: () => resume(temporaryNormal) });
                    }
                };
                window.portalStartup?.showThemeRetry?.(
                    () => resume(false), options.themeRetried ? () => resume(true) : null,
                );
                return;
            }
            if (fonts && state.saved === 'eva') applyPortalTheme(state, 'eva', fonts);
        }
        window.portalStartup?.clearThemeRetry?.(true);
        state.published = true;
    }
    if ($('portalLoginPanel')) $('portalLoginPanel').hidden = true;
    await showMemberPanel(false);
    // A newer login/logout owns the display and startup flags after each await.
    if ((appState.portalAuthTransition || 0) !== startedTransition) {
        window.portalStartup?.ready();
        return;
    }
    renderPortalHome();
    renderLoadingPlaceholders();
    setLoadingBar('読み込み中...');

    if (!appState.essentialDataLoaded) {
        try {
            await loadEssentialData({ useCachedPreview: true, _requestOrigin: options._requestOrigin });
            if ((appState.portalAuthTransition || 0) !== startedTransition) {
                window.portalStartup?.ready();
                return;
            }
            appState.essentialDataLoaded = true;
            settleVisiblePerformanceSelections();
        } catch (error) {
            if ((appState.portalAuthTransition || 0) !== startedTransition) {
                window.portalStartup?.ready();
                return;
            }
            clearLoadingBar();
            showAlert(error.message || 'データの読み込みに失敗しました', 'danger');
            throw error; // 呼出允E_runAuthAndStart筁Eへ伝播
        }
    } else {
        renderEssentialViews();
    }

    // 正常起動完亁E 起動画面を非表示にする
    if (window.portalStartup) window.portalStartup.ready();
    if (typeof loadPortalNewBadges === 'function') void loadPortalNewBadges();

    if (typeof scheduleLikelyMemberFeaturePreload === 'function') {
        scheduleLikelyMemberFeaturePreload();
    }

    // 出欠追加機能と最新の出欠データは初回表示後に取得し、
    // 両方の取得成功後だけ督促判定する。
    if (typeof syncEvaHomeDataLoads === 'function') {
        appState.evaHomeReadyAuth = portalExtraAuthContext();
        syncEvaHomeDataLoads();
    }
    void loadAttendanceReminderAfterStartup();
    void loadPaymentAlertAfterStartup();
    if (new URL(window.location.href).searchParams.has('notification') || localStorage.getItem('portalPushMemberId')) {
        try {
            await ensureNotificationsLoaded();
            await window.PortalNotifications.restoreTarget();
        }
        catch { showAlert('通知の対象画面を開けませんでした。メニューから開いてください。', 'warning'); }
    }

    if ((appState.portalAuthTransition || 0) === startedTransition) {
        try {
            const paused = JSON.parse(localStorage.getItem('portalPushPausedByLogout') || 'null');
            const memberId = appState.currentUserMemberId;
            if (memberId && paused && typeof paused === 'object' && !Array.isArray(paused)
                && Object.hasOwn(paused, String(memberId))) {
                void ensureNotificationsLoaded().then(() => {
                    if ((appState.portalAuthTransition || 0) === startedTransition) {
                        return window.PortalNotifications.resumeAfterLogin();
                    }
                }).catch(() => console.warn('Notification resume module could not be loaded'));
            }
        } catch {
            console.warn('Notification pause record could not be read');
        }
        await openEventDirectLink();
    }
}

function settleVisiblePerformanceSelections() {
    if (typeof performanceSelectionState !== 'function') return;
    const tab = appState.currentPortalTab?.tabName;
    const needsDefault = (field) => {
        const status = performanceSelectionState(tab, field)?.status;
        return !status || status === 'provisional';
    };
    if (tab === 'upload' && needsDefault('uploadPerformance') && typeof renderUploadPerformanceOptions === 'function') {
        renderUploadPerformanceOptions();
    }
    if (tab === 'schedule' && needsDefault('schedPerformance') && !$('schedId')?.value
        && typeof renderSchedulePerformanceOptions === 'function') {
        renderSchedulePerformanceOptions();
        updateSchedulePieceOptions();
    }
    if (tab === 'concert-record-admin' && needsDefault('concertRecordPerformance') && !$('concertRecordVideoId')?.value
        && typeof renderConcertRecordAdminView === 'function') renderConcertRecordAdminView();
    if (tab === 'performance-day-admin' && needsDefault('performanceDayInfoPerformance') && !$('performanceDayInfoId')?.value
        && typeof renderPerformanceDayInfoAdmin === 'function') renderPerformanceDayInfoAdmin();
    if (tab === 'sheet-admin' && needsDefault('sheetPerformanceSelect')
        && typeof renderSheetAdmin === 'function') renderSheetAdmin();
    if (tab === 'member-sheet' && needsDefault('memberSheetPerformanceFilter')
        && typeof updateSheetLibraryPerformanceFilter === 'function'
        && updateSheetLibraryPerformanceFilter()) renderSheetLibraryView();
    if (tab === 'casting-admin' && needsDefault('castingPerformanceSelect')
        && typeof settleCastingPerformanceSelection === 'function') settleCastingPerformanceSelection();
    if (tab === 'member-bowing') window.PortalBowings?.settlePerformanceSelections?.();
}

var eventDirectLinkSequence = 0;
var pendingEventDirectLink = null;

function clearEventDirectLinkHash(fallbackState) {
    const history = window.history;
    // Preserve the home entry on startup. Hash navigation creates its own entry.
    history.replaceState(history.state?.portalNavigation ? history.state : fallbackState,
        '', window.location.pathname + window.location.search);
}

async function openEventDirectLink() {
    const prefix = '#/event/';
    const hash = window.location.hash || '';
    const fromUrl = hash.startsWith(prefix);
    if (!fromUrl && !pendingEventDirectLink?.retryAfterLogin) return;
    const id = fromUrl ? eventRegistrationId(hash.slice(prefix.length)) : pendingEventDirectLink.id;
    const sequence = ++eventDirectLinkSequence;
    const pending = { id, retryAfterLogin: false };
    pendingEventDirectLink = pending;
    const auth = appState.portalAuthTransition;
    // Claim a ticket now so an older link waiting for tab authentication cannot switch later.
    const navigation = nextPortalNavigation();
    const sameRequest = () => sequence === eventDirectLinkSequence && auth === appState.portalAuthTransition
        && !window.location.hash.startsWith(prefix);
    const stillHere = () => sameRequest() && isLatestPortalNavigation(navigation);
    try {
        const restricted = isExtraRestrictedMemberTab('member-event');
        if (fromUrl) clearEventDirectLinkHash(makePortalHistoryState('memberPanel', restricted ? 'member-home' : 'member-event'));
        if (restricted) {
            showAlert('イベント調整は利用できません', 'warning');
            await showMemberPanel();
            return;
        }

        let eventExists = false;
        let failed = false;
        if (id !== null) {
            try {
                const options = { _forceRevalidate: true, _allowCacheFallback: false };
                let applied = await loadEvents(options);
                if (!stillHere()) return;
                if (applied === false) applied = await loadEvents(options);
                failed = applied !== true;
                eventExists = !failed && appState.events.some((event) => String(event.id) === String(id));
            } catch {
                failed = true;
            }
            if (!stillHere()) return;
            if (!isDeferredPortalDataLoaded('eventResponses')) {
                try { await loadExtraData(['eventResponses']); } catch { if (eventExists) failed = true; }
            }
        }
        if (!stillHere()) return;

        // The tab switch claims a new navigation ticket. Check it after rendering.
        try {
            const opened = await showMemberTab('member-event', true, { waitForTab: true, eventListChecked: id !== null });
            if (opened == null || !sameRequest() || !isLatestPortalNavigation(opened)) return;
        } catch {
            if (!sameRequest() || appState.currentPortalTab?.panelId !== 'memberPanel'
                || appState.currentPortalTab?.tabName !== 'member-event') return;
            if (eventExists) failed = true;
        }
        if (!failed && eventExists && !isDeferredPortalDataLoaded('eventResponses')) failed = true;
        if (!failed && eventExists) {
            renderMemberEventDetail(id);
        } else {
            renderMemberEventView();
            showAlert(failed ? 'イベントを読み込めませんでした。もう一度リンクを開いてください'
                : 'このイベントは見つかりません', 'warning');
        }
    } catch (error) {
        console.warn('イベントの直リンクを処理できませんでした', error);
    } finally {
        if (pendingEventDirectLink === pending) {
            // Explicit logout invalidates this request in the capture listener.
            if (auth !== appState.portalAuthTransition && appState.portalAuthVerified === false) {
                pending.retryAfterLogin = true;
            } else {
                pendingEventDirectLink = null;
            }
        }
    }
}

function bindNavigation() {
    if (typeof window.addEventListener === 'function') {
        window.addEventListener('hashchange', () => {
            if (window.location.hash.startsWith('#/event/')
                && appState.portalAuthVerified === true && appState.essentialDataLoaded === true) {
                void openEventDirectLink();
            }
        });
    }
    document.addEventListener?.('click', (event) => {
        if (!event.target.closest?.('#portalLogoutBtn, [data-drawer-action="logout"]')) return;
        // Auth replaces the legacy logout function after navigation is loaded.
        eventDirectLinkSequence += 1;
        pendingEventDirectLink = null;
        if (window.location.hash.startsWith('#/event/')) {
            clearEventDirectLinkHash(makePortalHistoryState('memberPanel', 'member-home'));
        }
    }, true);
    const brand = document.querySelector('.navbar-brand');
    if (brand) brand.addEventListener('click', (event) => {
        event.preventDefault();
        showMemberPanel();
    });
    if ($('portalDrawerToggle')) $('portalDrawerToggle').addEventListener('click', openPortalDrawer);
    if ($('portalDrawerClose')) $('portalDrawerClose').addEventListener('click', closePortalDrawer);
    if ($('portalDrawerBackdrop')) $('portalDrawerBackdrop').addEventListener('click', closePortalDrawer);
    if ($('sheetViewerBackBtn')) $('sheetViewerBackBtn').addEventListener('click', () => {
        // Opened from the management list: return there.
        const returnTo = appState.sheetViewerReturn;
        clearSheetViewer();
        appState.sheetViewerReturn = null;
        if (returnTo?.panel && returnTo?.tab) switchTab(returnTo.panel, returnTo.tab);
        else showMemberTab('member-sheet');
    });
    if ($('sheetViewerDownload')) $('sheetViewerDownload').addEventListener('click', (event) => {
        const context = appState.sheetViewerContext;
        if (!context) return;
        const opener = event?.currentTarget || $('sheetViewerDownload');
        if (context.kind === 'bowing') {
            window.PortalBowings?.download(context.bowingId, opener);
            return;
        }
        if (typeof openSheetSave !== 'function') return;
        if (context.kind === 'sheet') openSheetFileSave(context.sheetId, opener);
        else openSheetSave({ kind: 'url', url: context.url, name: context.name }, opener);
    });
    if ($('sheetViewerMenuBtn')) $('sheetViewerMenuBtn').addEventListener('click', () => {
        clearSheetViewer();
        showMemberTab(appState.previousMemberTab || 'member-home');
    });
    if ($('sheetViewerZoomOut')) $('sheetViewerZoomOut').addEventListener('click', () => zoomSheetViewer(-0.15));
    if ($('sheetViewerZoomIn')) $('sheetViewerZoomIn').addEventListener('click', () => zoomSheetViewer(0.15));
    if ($('sheetViewerFitWidth')) $('sheetViewerFitWidth').addEventListener('click', () => fitSheetViewerWidth());
    if ($('portalManualBtn')) $('portalManualBtn').addEventListener('click', () => {
        closePortalDrawer();
        showMemberTab('member-manual');
    });
    if ($('portalLogoutBtn')) $('portalLogoutBtn').addEventListener('click', logoutPortal);
    if ($('portalReloadBtn')) $('portalReloadBtn').addEventListener('click', () => {
        setLoadingBar('更新中...');
        void refreshPortalWithRevisionCheck();
    });

    const drawerMenu = $('portalDrawerMenu');
    if (drawerMenu) {
        drawerMenu.addEventListener('click', (event) => {
            const button = event.target.closest('[data-drawer-action]');
            if (!button) return;
            const action = button.dataset.drawerAction;
            if (action === 'manual') {
                closePortalDrawer();
                showMemberTab('member-manual');
                return;
            }
            if (action === 'logout') {
                logoutPortal();
                return;
            }
            if (action === 'reload') {
                setLoadingBar('更新中...');
                void refreshPortalWithRevisionCheck();
            }
        });
    }

    document.querySelectorAll('#adminPanel [data-tab]').forEach((button) => {
        button.addEventListener('click', () => switchTab('adminPanel', button.dataset.tab));
    });
    // Member panel tabs: special handling for member-album lazy loading
    document.querySelectorAll('#memberPanel [data-tab]').forEach((button) => {
        button.addEventListener('click', () => {
            const tabName = button.dataset.tab;
            lastSelectedMemberTab = tabName;

            if (tabName !== 'member-album') {
                switchTab('memberPanel', tabName);
                return;
            }

            if (isAlbumsLoadingForMemberTab) {
                return;
            }

            isAlbumsLoadingForMemberTab = true;
            ensureAlbumsLoaded()
                .then(function () {
                    if (lastSelectedMemberTab !== 'member-album') {
                        return;
                    }
                    return switchTab('memberPanel', 'member-album');
                })
                .catch(function (err) {
                    console.warn('[Album] Failed to load:', err);
                    showAlert('アルバム機能を読み込めませんでした。もう一度お試しください。', 'warning');
                })
                .finally(function () {
                    isAlbumsLoadingForMemberTab = false;
                });
        });
    });
    document.querySelectorAll('#systemPanel [data-tab]').forEach((button) => {
        button.addEventListener('click', () => switchTab('systemPanel', button.dataset.tab));
    });
}

async function logoutPortal() {
    advancePortalAuthTransition();
    // Release the microphone before awaiting the notification shutdown below.
    if (typeof window.portalTunerLeave === 'function') window.portalTunerLeave('logout');
    if (localStorage.getItem('portalPushMemberId')) {
        try {
            await ensureNotificationsLoaded();
            await window.PortalNotifications.beforeLogout();
        } catch { showAlert('通知停止を確認できませんでした。ブラウザの設定を確認してください。', 'warning'); }
    }
    // Remove this member's preview before clearing identity on a shared device.
    // Re-login changes the auth generation, so startup speed is barely affected.
    if (window.portalRuntimeContext?.dbCache) {
        window.portalRuntimeContext.dbCache.delete('/api/bootstrap-lite').catch(() => {});
    }
    localStorage.removeItem(window.portalRuntimeContext.PORTAL_AUTH_KEY);
    localStorage.removeItem('userRole');
    appState.portalAuthVerified = false;
    appState.lastPortalSessionVerifiedAt = 0;
    appState.lastEssentialDataLoadedAt = 0;
    appState.currentUserMemberId = null;
    appState.currentUserName = '';
    appState.currentUserPermission = '';
    appState.currentUserPart = '';
    appState.currentUserHiddenUser = false;
    appState.currentUserIsRecordingManager = false;
    appState.currentUserIsSheetManager = false;
    closePortalDrawer();
    if (typeof resetPortalDataForAccountChange === 'function') resetPortalDataForAccountChange();
    showPortalLogin();
}
