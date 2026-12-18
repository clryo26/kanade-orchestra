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

}

function bindNavigation() {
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
