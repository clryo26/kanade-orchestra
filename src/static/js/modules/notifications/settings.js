// Notification settings use the same member tabs and request authentication as the portal.
(function (global) {
    'use strict';
    const state = () => global.portalRuntimeContext.appState;
    const byId = (id) => document.getElementById(id);
    let registrationPromise;
    let savedSettings = null;
    let renderVersion = 0;
    let renderIdentity = '';
    const pausedByLogoutKey = 'portalPushPausedByLogout';
    const subscriptionMemberKey = 'portalPushMemberId';
    let subscriptionQueue = Promise.resolve();
    let logoutStop = null;
    let stopSequence = 0;
    let stoppedByMember = null;
    let invalidatedSubscriptionMember = null;
    let subscriptionOwnerContext = null;
    let resumeRun = null;
    let resumeSettings = null;
    let resumeNoticeDismissed = false;
    const targets = new Set(['notice-history', 'member-schedule', 'member-practice-instruction', 'member-piece-info',
        'member-promotion', 'member-event', 'maintenance-history', 'system-improvement-suggestion', 'member-bowing', 'admin-member',
        // Already delivered notifications remain usable; the server no longer sends these categories.
        'member-recording', 'member-sheet']);

    const systemAdminTypes = new Set(['improvements', 'password_resets']);

    function capabilities() {
        const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
        const standalone = global.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone;
        if (ios && !standalone) return 'iPhone・iPadはiOS 16.4以降で、ホーム画面に追加したアプリから通知を許可してください。';
        if (!global.isSecureContext || !('serviceWorker' in navigator) || !('PushManager' in global) || !('Notification' in global)) return 'このブラウザではプッシュ通知を利用できません。HTTPSの対応ブラウザをご利用ください。';
        return '';
    }

    function registration() {
        if (!registrationPromise) {
            registrationPromise = navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
                .then(() => navigator.serviceWorker.ready)
                .catch((error) => { registrationPromise = null; throw error; });
        }
        return registrationPromise;
    }

    function ensurePanel() {
        if (byId('notificationSettingsTab')) return;
        byId('memberPanel')?.insertAdjacentHTML('beforeend', `
            <div id="notificationSettingsTab" class="tab-content" hidden>
                <div class="card"><div class="card-header">通知設定</div><div class="card-body">
                    <button class="btn btn-sm btn-outline-secondary mb-3" id="notificationBackBtn" type="button">ポータルメニューに戻る</button>
                    <p id="notificationStatus" role="status" aria-live="polite">通知設定を読み込み中...</p>
                    <div class="d-flex flex-wrap gap-2 mb-3">
                        <button class="btn btn-primary" id="notificationEnableBtn" type="button" disabled>この端末で通知を許可する</button>
                        <button class="btn btn-outline-secondary" id="notificationDisableBtn" type="button" disabled>この端末の通知を停止する</button>
                    </div>
                    <p class="small text-muted">通知の種類は団員ごとに保存されます。受信の許可・停止はこの端末だけに適用されます。</p>
                    <form id="notificationSettingsForm"><div id="notificationCategories"></div>
                        <button class="btn btn-success mt-3" type="submit" id="notificationSaveBtn" disabled>設定を保存する</button>
                    </form>
                </div></div>
            </div>`);
        byId('notificationBackBtn').onclick = () => showMemberTab('member-home');
        byId('notificationSettingsForm').onsubmit = save;
        byId('notificationEnableBtn').onclick = enable;
        byId('notificationDisableBtn').onclick = stopNotifications;
    }

    function showStatus(text) { if (byId('notificationStatus')) byId('notificationStatus').textContent = text; }

    async function render() {
        const memberId = state().currentUserMemberId;
        const identity = typeof global.portalCacheIdentity === 'function' ? global.portalCacheIdentity() : String(memberId || '');
        const wait = global.portalRetryWaitInfo?.('/api/notifications/settings', { _forceRevalidate: true });
        if (wait?.blocked && renderIdentity === identity && byId('notificationCategories')) {
            showAlert(wait.message, 'warning');
            return;
        }
        const version = ++renderVersion;
        renderIdentity = identity;
        ensurePanel();
        savedSettings = null;
        byId('notificationCategories').replaceChildren();
        for (const id of ['notificationSaveBtn', 'notificationEnableBtn', 'notificationDisableBtn']) byId(id).disabled = true;
        showStatus('通知設定を読み込み中...');
        if (!state().currentUserMemberId) { showStatus('通知設定には団員アカウントでログインしてください。'); return; }
        try {
            // Never render cached settings as a successful fresh DB read.
            const result = await request('/api/notifications/settings', { _forceRevalidate: true, _allowCacheFallback: false });
            if (version !== renderVersion || memberId !== state().currentUserMemberId) return;
            savedSettings = result;
            for (const [key, label] of Object.entries(result.categories)) {
                if (systemAdminTypes.has(key) && state().currentUserPermission !== 'システム管理者') continue;
                const row = document.createElement('div');
                row.className = 'form-check form-switch mb-3';
                const input = document.createElement('input');
                input.type = 'checkbox'; input.className = 'form-check-input'; input.id = `notification-${key}`;
                input.dataset.notificationKind = key; input.checked = result.preferences[key] === true;
                const labelElement = document.createElement('label');
                labelElement.className = 'form-check-label'; labelElement.htmlFor = input.id; labelElement.textContent = label;
                row.append(input, labelElement); byId('notificationCategories').append(row);
            }
            byId('notificationSaveBtn').disabled = false;
            const unsupported = capabilities();
            if (unsupported) { showStatus(unsupported); return; }
            if (!result.configured) { showStatus('プッシュ通知はまだ有効化されていません。通知の種類は保存できます。'); return; }
            if (Notification.permission === 'denied') { showStatus('ブラウザで通知が拒否されています。端末・ブラウザの設定から許可してください。'); return; }
            const reg = await registration();
            const sub = await reg.pushManager.getSubscription();
            const active = Notification.permission === 'granted' && !!sub && keyMatches(sub, result.public_key) && result.subscribed;
            showStatus(active ? 'この端末で通知を受信できます。' : 'この端末では通知を受信していません。「通知を許可する」を押してください。');
            byId('notificationEnableBtn').disabled = active;
            byId('notificationDisableBtn').disabled = !sub && !result.subscribed;
        } catch { showStatus('通知設定を取得できませんでした。もう一度この画面を開いてください。'); }
    }

    async function operate(action) {
        try { await action(); }
        catch { showStatus('処理に失敗しました。設定は保存済みとして扱われません。もう一度お試しください。'); }
    }

    async function save(event) {
        event.preventDefault();
        const preferences = {};
        byId('notificationCategories').querySelectorAll('[data-notification-kind]').forEach((input) => {
            preferences[input.dataset.notificationKind] = input.checked;
        });
        byId('notificationSaveBtn').disabled = true;
        try {
            const result = await request('/api/notifications/settings', jsonOptions('PUT', { preferences }));
            savedSettings.preferences = result.preferences;
            showStatus('通知の種類を保存しました。');
        } catch { showStatus('保存できませんでした。変更は保存されていません。もう一度保存してください。'); }
        finally { byId('notificationSaveBtn').disabled = false; }
    }

    function keyBytes(key) {
        const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - key.length % 4) % 4));
        return Uint8Array.from(raw, (character) => character.charCodeAt(0));
    }

    function keyMatches(subscription, key) {
        const expected = keyBytes(key);
        const actual = new Uint8Array(subscription.options?.applicationServerKey || []);
        return expected.length === actual.length && expected.every((value, index) => value === actual[index]);
    }

    function pausedMembers() {
        try {
            const items = JSON.parse(localStorage.getItem(pausedByLogoutKey) || 'null');
            if (items && typeof items === 'object' && !Array.isArray(items)) return items;
        } catch { /* An unreadable record cannot identify a paused member. */ }
        return {};
    }

    function setPausedMember(memberId, paused) {
        // A shared device can hold independent pause records for several members.
        const items = pausedMembers();
        if (paused) {
            localStorage.setItem(pausedByLogoutKey, JSON.stringify({ ...items, [memberId]: new Date().toISOString() }));
        } else if (Object.hasOwn(items, memberId)) {
            delete items[memberId];
            if (Object.keys(items).length) localStorage.setItem(pausedByLogoutKey, JSON.stringify(items));
            else localStorage.removeItem(pausedByLogoutKey);
        }
    }

    function subscriptionContext() {
        const runtime = global.portalRuntimeContext;
        return {
            memberId: String(state().currentUserMemberId ?? ''),
            transition: state().portalAuthTransition,
            deviceId: localStorage.getItem(runtime.PORTAL_DEVICE_ID_KEY) || '',
            authChanged: localStorage.getItem('portalAuthChanged'),
            stopSequence,
        };
    }

    function isCurrent(context, allowLogoutTransition = false) {
        // Check storage directly so a shared device switch is detected before its storage event.
        const current = subscriptionContext();
        return !!context.memberId && context.memberId === current.memberId
            && (allowLogoutTransition || context.transition === current.transition) && context.deviceId === current.deviceId
            && context.authChanged === current.authChanged && context.stopSequence === current.stopSequence
            && state().portalAuthVerified === true
            && localStorage.getItem(global.portalRuntimeContext.PORTAL_AUTH_KEY) === 'true';
    }

    function queueSubscriptionOperation(action) {
        const pending = subscriptionQueue.then(action);
        subscriptionQueue = pending.catch(() => {});
        return pending;
    }

    function removeResumeNotice() {
        byId('portalPushResumeNotice')?.remove();
    }

    function clearResumeNotice() {
        removeResumeNotice();
        resumeSettings = null;
        resumeNoticeDismissed = false;
        invalidatedSubscriptionMember = null;
    }

    async function discardSubscription(context, subscription) {
        const owner = localStorage.getItem(subscriptionMemberKey);
        const claimedByAnotherOperation = () => subscriptionOwnerContext && subscriptionOwnerContext !== context
            && isCurrent(subscriptionOwnerContext);
        if ((owner && owner !== context.memberId) || claimedByAnotherOperation()) return;
        try {
            if (subscription) await subscription.unsubscribe();
        } catch {
            console.warn('Inactive notification subscription could not be removed');
        }
        if (localStorage.getItem(subscriptionMemberKey) !== context.memberId || claimedByAnotherOperation()) return;
        // Logout may still be loading this module when the interrupted operation cleans up.
        if (context.stopSequence === stopSequence && !isCurrent(context)) {
            invalidatedSubscriptionMember = context.memberId;
        }
        localStorage.removeItem(subscriptionMemberKey);
    }

    async function subscribeNotifications(context, settings, fromSettings = false) {
        if (!isCurrent(context)) return false;
        const url = '/api/notifications/subscriptions';
        let subscription;
        try {
            const reg = await registration();
            if (!isCurrent(context)) return false;
            subscription = await reg.pushManager.getSubscription();
            if (isCurrent(context) && subscription && !keyMatches(subscription, settings.public_key)) {
                await subscription.unsubscribe();
                subscription = null;
            }
            if (!isCurrent(context)) {
                await discardSubscription(context, subscription);
                return false;
            }
            // Record ownership before subscribe so logout also stops a pending registration.
            localStorage.setItem(subscriptionMemberKey, context.memberId);
            subscriptionOwnerContext = context;
            if (!subscription) {
                try {
                    subscription = await reg.pushManager.subscribe({
                        userVisibleOnly: true,
                        applicationServerKey: keyBytes(settings.public_key),
                    });
                } catch (error) {
                    if (isCurrent(context) && localStorage.getItem(subscriptionMemberKey) === context.memberId) {
                        localStorage.removeItem(subscriptionMemberKey);
                    }
                    throw error;
                }
            }
            const options = jsonOptions('POST', { ...subscription.toJSON(), permission: 'granted' });
            if (!isCurrent(context) || localStorage.getItem(subscriptionMemberKey) !== context.memberId) {
                await discardSubscription(context, subscription);
                return false;
            }
            if (fromSettings) {
                await request(url, options);
            } else {
                // Resume is tied to this device and must not retry after an authentication change.
                const response = await fetchWithTimeout(url, {
                    ...options, headers: { ...options.headers, 'X-Device-Id': context.deviceId },
                }, PORTAL_TIMEOUT_MUTATION);
                if (!response.ok) throw new Error('Notification subscription registration failed');
            }
            if (!isCurrent(context) || localStorage.getItem(subscriptionMemberKey) !== context.memberId) {
                await discardSubscription(context, subscription);
                return false;
            }
            setPausedMember(context.memberId, false);
            clearResumeNotice();
            return true;
        } catch (error) {
            if (isCurrent(context)) throw error;
            await discardSubscription(context, subscription);
            return false;
        }
    }

    function permissionFromClick() {
        // iOS requires the permission request to run directly in the tap handler.
        return Notification.permission === 'default' ? Notification.requestPermission() : Notification.permission;
    }

    async function enable() {
        const settings = savedSettings;
        if (!settings?.configured || capabilities()) return;
        const context = subscriptionContext();
        const button = byId('notificationEnableBtn');
        button.disabled = true;
        let refreshed = false;
        await operate(async () => {
            const permission = await permissionFromClick();
            if (!isCurrent(context)) return;
            if (permission === 'granted') {
                const subscribed = await queueSubscriptionOperation(() => subscribeNotifications(context, settings, true));
                if (!subscribed || !isCurrent(context)) return;
            }
            await render();
            refreshed = true;
        });
        if (!refreshed && isCurrent(context)) button.disabled = false;
    }

    async function disable(context, owner, forLogout = false) {
        if (!forLogout && !isCurrent(context)) return;
        let serverError;
        if (isCurrent(context, forLogout)) {
            try { await request('/api/notifications/subscriptions', { method: 'DELETE' }); }
            catch (error) { serverError = error; }
        }

        // During logout, browser cleanup follows subscription ownership even if auth changes.
        const mayRemoveSubscription = () => {
            const currentOwner = localStorage.getItem(subscriptionMemberKey);
            return (forLogout || isCurrent(context)) && (!currentOwner || currentOwner === owner);
        };
        if (mayRemoveSubscription() && !capabilities()) {
            const reg = await navigator.serviceWorker.getRegistration('/');
            const sub = await reg?.pushManager.getSubscription();
            if (sub && mayRemoveSubscription() && !await sub.unsubscribe()) throw new Error('unsubscribe failed');
        }
        if (mayRemoveSubscription()) localStorage.removeItem(subscriptionMemberKey);
        if (serverError && (forLogout || isCurrent(context))) throw serverError;
    }

    async function stopNotifications() {
        stopSequence += 1;
        const context = subscriptionContext();
        const owner = localStorage.getItem(subscriptionMemberKey);
        stoppedByMember = context.memberId;
        setPausedMember(context.memberId, false);
        clearResumeNotice();
        try {
            await operate(() => queueSubscriptionOperation(async () => {
                await disable(context, owner);
                if (isCurrent(context)) await render();
            }));
        } finally {
            if (stopSequence === context.stopSequence) stoppedByMember = null;
        }
    }

    async function beforeLogout() {
        const memberId = localStorage.getItem(subscriptionMemberKey) || invalidatedSubscriptionMember;
        invalidatedSubscriptionMember = null;
        if (logoutStop && (!memberId || memberId === logoutStop.memberId)) return logoutStop.pending;
        if (!memberId) return;
        if (memberId !== stoppedByMember) setPausedMember(memberId, true);
        stoppedByMember = null;
        stopSequence += 1;
        const context = subscriptionContext();
        removeResumeNotice();

        let timer;
        const pending = Promise.race([subscriptionQueue, new Promise((resolve) => { timer = setTimeout(resolve, 5000); })]).then(() => {
            clearTimeout(timer);
            // A stuck browser operation cleans itself up after logout. Stop the server subscription now.
            return disable(context, memberId, true);
        }).catch(() => {
            showAlert('端末の通知停止を確認できませんでした。ブラウザの通知設定も確認してください。', 'warning');
        }).finally(() => {
            if (logoutStop?.pending === pending) logoutStop = null;
        });
        logoutStop = { memberId, pending };
        subscriptionQueue = pending.catch(() => {});
        return pending;
    }

    function loadResumeSettings() {
        return request('/api/notifications/settings', {
            _forceRevalidate: true, _allowCacheFallback: false,
            _suppressErrorAlert: true, _requestOrigin: 'automatic',
        });
    }

    async function resumeFromNotice(context, button) {
        if (!isCurrent(context)) return;
        button.disabled = true;
        try {
            const permission = await permissionFromClick();
            if (!isCurrent(context)) return;
            if (permission === 'denied') showResumeNotice(context, true);
            if (permission !== 'granted') return;
            const settings = resumeSettings || await loadResumeSettings();
            if (!isCurrent(context)) return;
            resumeSettings = settings;
            if (!settings.configured) {
                removeResumeNotice();
                return;
            }
            const subscribed = await queueSubscriptionOperation(() => subscribeNotifications(context, settings));
            if (subscribed && isCurrent(context)) showAlert('この端末の通知を再開しました', 'success');
        } catch {
            if (isCurrent(context)) showAlert('通知を再開できませんでした。もう一度お試しください。', 'warning');
        } finally {
            if (isCurrent(context)) button.disabled = false;
        }
    }

    function showResumeNotice(context, denied) {
        if (!isCurrent(context) || resumeNoticeDismissed || !Object.hasOwn(pausedMembers(), context.memberId)) return;
        const home = document.querySelector('#memberHomeTab .portal-home');
        if (!home) return;
        removeResumeNotice();
        const notice = document.createElement('section');
        notice.id = 'portalPushResumeNotice';
        notice.className = 'portal-push-resume-notice';
        notice.setAttribute('role', 'status');
        notice.setAttribute('aria-live', 'polite');
        const heading = document.createElement('h2');
        heading.textContent = 'この端末の通知は停止中です';
        const description = document.createElement('p');
        description.textContent = denied ? '端末の設定で通知が許可されていません。設定から許可してください。'
            : 'ログアウトしたため、通知が届かなくなっています。';
        const actions = document.createElement('div');
        actions.className = 'portal-push-resume-actions';
        if (!denied) {
            const resume = document.createElement('button');
            resume.type = 'button';
            resume.className = 'btn btn-primary';
            resume.textContent = '通知を再開する';
            resume.onclick = () => resumeFromNotice(context, resume);
            actions.append(resume);
        }
        const later = document.createElement('button');
        later.type = 'button';
        later.className = 'btn btn-outline-secondary';
        later.textContent = 'あとで';
        later.onclick = () => {
            if (!isCurrent(context)) return;
            resumeNoticeDismissed = true;
            removeResumeNotice();
        };
        actions.append(later);
        notice.append(heading, description, actions);
        home.prepend(notice);
    }

    async function resumeAfterLogin() {
        const context = subscriptionContext();
        if (!isCurrent(context) || !Object.hasOwn(pausedMembers(), context.memberId)
            || capabilities() || resumeNoticeDismissed) return;
        if (resumeRun && isCurrent(resumeRun.context)) return resumeRun.pending;

        const pending = Promise.resolve().then(async () => {
            if (!isCurrent(context)) return;
            try {
                const settings = await loadResumeSettings();
                if (!isCurrent(context)) return;
                resumeSettings = settings;
                if (!settings.configured) {
                    removeResumeNotice();
                    return;
                }
                if (Notification.permission === 'granted') {
                    const subscribed = await queueSubscriptionOperation(() => subscribeNotifications(context, settings));
                    if (subscribed || !isCurrent(context)) return;
                }
            } catch {
                if (!isCurrent(context)) return;
            }
            showResumeNotice(context, Notification.permission === 'denied');
        }).catch(() => console.warn('Notification resume could not be completed')).finally(() => {
            if (resumeRun?.pending === pending) resumeRun = null;
        });
        resumeRun = { context, pending };
        return pending;
    }

    async function restoreTarget() {
        const url = new URL(global.location.href);
        const target = url.searchParams.get('notification');
        if (!target || !state().portalAuthVerified || !targets.has(target)) return;
        // Recheck current account access; an external URL can never become a navigation target.
        if (target === 'member-event' && state().currentUserPermission === 'エキストラ') return;
        if (target === 'admin-member') {
            if (!['管理者', 'システム管理者'].includes(state().currentUserPermission)) return;
            const { portalAuthTransition, portalAuthGeneration } = state();
            await showAdminPanel();
            if (portalAuthTransition !== state().portalAuthTransition || portalAuthGeneration !== state().portalAuthGeneration
                || !state().portalAuthVerified || !['管理者', 'システム管理者'].includes(state().currentUserPermission)
                || document.getElementById('adminPanel')?.hidden !== false) return;
            await switchTab('adminPanel', 'member');
        } else if (target === 'system-improvement-suggestion') {
            if (state().currentUserPermission !== 'システム管理者') return;
            await showSystemPanel();
            const button = document.querySelector('[data-tab="system-improvement-suggestion"]');
            button?.click();
        } else if (target === 'notice-history') {
            await openPortalNoticeHistory({ fromNotification: true });
        } else if (target === 'maintenance-history') {
            openMaintenanceHistory();
        } else if (target === 'member-bowing') {
            const performance = url.searchParams.get('performance_id') || '';
            const piece = url.searchParams.get('piece') || '';
            const part = url.searchParams.get('part') || '';
            state().bowingNotificationFilters = {
                memberId: String(state().currentUserMemberId ?? ''),
                filters: {
                    performance: /^\d+$/.test(performance) ? performance : '',
                    piece: [...piece].length <= 200 ? piece : '',
                    part: ['1st Violin', '2nd Violin', 'Viola', 'Cello', 'Contrabass'].includes(part) ? part : '',
                },
            };
            await showMemberTab(target);
            for (const key of ['performance_id', 'piece', 'part']) url.searchParams.delete(key);
        } else {
            await showMemberTab(target);
        }
        url.searchParams.delete('notification');
        global.history.replaceState(global.history.state, '', url.href);
    }

    global.PortalNotifications = { render, capabilities, beforeLogout, restoreTarget, resumeAfterLogin, clearResumeNotice };
})(window);
