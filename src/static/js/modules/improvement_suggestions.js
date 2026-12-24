// Improvement suggestion UI for members and system administrators.
(function () {
    'use strict';

    var appState = window.portalRuntimeContext.appState;
    var $ = window.portalRuntimeContext.getById;
    var selectedId = null;
    var items = [];

    function escapeText(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function deviceHeaders(json) {
        var headers = {
            'X-Device-Id': localStorage.getItem(window.portalRuntimeContext.PORTAL_DEVICE_ID_KEY) || ''
        };
        if (json) headers['Content-Type'] = 'application/json';
        return headers;
    }

    async function api(path, options) {
        var requestOptions = Object.assign({ headers: deviceHeaders(Boolean(options && options.body)) }, options || {});
        var method = String(requestOptions.method || 'GET').toUpperCase();
        var response = await fetchWithTimeout(path, requestOptions, _resolveTimeoutMs(path, method));
        if (!response.ok) {
            var detail = '';
            try {
                var body = await response.json();
                detail = body.detail || '';
            } catch (_) {}
            throw new Error(detail || '処理に失敗しました');
        }
        if (response.status === 204) return null;
        return response.json();
    }

    function ensureMemberPanel() {
        if ($('improvementSuggestionPanel')) return;
        var main = document.querySelector('main.container-fluid');
        if (!main) return;
        main.insertAdjacentHTML('beforeend', `
            <section id="improvementSuggestionPanel" class="panel" hidden>
                <div class="d-flex align-items-center justify-content-between mb-3">
                    <h2 class="h4 mb-0">改善要望受付</h2>
                    <button class="btn btn-sm btn-outline-secondary" id="improvementSuggestionBackBtn" type="button">ポータルへ戻る</button>
                </div>
                <div class="card mb-4">
                    <div class="card-header">改善要望受付</div>
                    <div class="card-body">
                        <label class="form-label" for="improvementSuggestionText">改善案</label>
                        <textarea class="form-control" id="improvementSuggestionText" rows="4" maxlength="2000"></textarea>
                        <div class="mt-3">
                            <button class="btn btn-primary" id="improvementSuggestionRegisterBtn" type="button">登録</button>
                        </div>
                    </div>
                </div>
                <div class="row g-4">
                    <div class="col-12 col-xl-6">
                        <div class="card h-100">
                            <div class="card-header">未対応</div>
                            <div class="card-body" id="improvementSuggestionPendingList"></div>
                        </div>
                    </div>
                    <div class="col-12 col-xl-6">
                        <div class="card h-100">
                            <div class="card-header">対応済み</div>
                            <div class="card-body" id="improvementSuggestionCompletedList"></div>
                        </div>
                    </div>
                </div>
            </section>
        `);
        $('improvementSuggestionBackBtn').addEventListener('click', function () {
            $('improvementSuggestionPanel').hidden = true;
            if ($('memberPanel')) $('memberPanel').hidden = false;
            if (typeof switchTab === 'function') switchTab('memberPanel', 'member-home');
            window.scrollTo({ top: 0, behavior: 'auto' });
        });
        $('improvementSuggestionRegisterBtn').addEventListener('click', registerMemberSuggestion);
    }

    function ensureSystemPanel() {
        var panel = $('systemPanel');
        if (!panel || $('systemImprovementSuggestionTab')) return;
        var toolbar = panel.querySelector('.toolbar');
        if (toolbar && !toolbar.querySelector('[data-tab="system-improvement-suggestion"]')) {
            toolbar.insertAdjacentHTML('beforeend', '<button class="btn btn-sm btn-outline-primary" data-tab="system-improvement-suggestion" type="button">改善案管理</button>');
        }
        panel.insertAdjacentHTML('beforeend', `
            <div id="systemImprovementSuggestionTab" class="tab-content" hidden>
                <div class="card mb-4">
                    <div class="card-header">改善案管理</div>
                    <div class="card-body">
                        <input type="hidden" id="systemImprovementSuggestionId">
                        <div class="mb-3">
                            <label class="form-label" for="systemImprovementSuggestionText">改善案</label>
                            <textarea class="form-control" id="systemImprovementSuggestionText" rows="4" maxlength="2000"></textarea>
                        </div>
                        <div class="mb-3">
                            <label class="form-label" for="systemImprovementSuggestionResolution">修正内容</label>
                            <textarea class="form-control" id="systemImprovementSuggestionResolution" rows="4" maxlength="4000"></textarea>
                        </div>
                        <div class="row g-3 mb-3">
                            <div class="col-md-8">
                                <label class="form-label d-block">ステータス</label>
                                <div class="d-flex flex-wrap gap-3">
                                    <label class="form-check"><input class="form-check-input" type="radio" name="systemImprovementSuggestionStatus" value="未対応" checked><span class="form-check-label">未対応</span></label>
                                    <label class="form-check"><input class="form-check-input" type="radio" name="systemImprovementSuggestionStatus" value="修正中"><span class="form-check-label">修正中</span></label>
                                    <label class="form-check"><input class="form-check-input" type="radio" name="systemImprovementSuggestionStatus" value="対応済"><span class="form-check-label">対応済</span></label>
                                </div>
                            </div>
                            <div class="col-md-4">
                                <label class="form-label" for="systemImprovementSuggestionRespondedAt">対応日</label>
                                <input class="form-control" id="systemImprovementSuggestionRespondedAt" type="date">
                            </div>
                        </div>
                        <div class="d-flex flex-wrap gap-2">
                            <button class="btn btn-success" id="systemImprovementSuggestionRegisterBtn" type="button">登録</button>
                            <button class="btn btn-primary" id="systemImprovementSuggestionEditBtn" type="button" disabled>編集</button>
                            <button class="btn btn-danger" id="systemImprovementSuggestionDeleteBtn" type="button" disabled>削除</button>
                            <button class="btn btn-outline-secondary" id="systemImprovementSuggestionClearBtn" type="button">選択解除</button>
                        </div>
                    </div>
                </div>
                <div class="card">
                    <div class="card-header">改善案一覧</div>
                    <div class="card-body" id="systemImprovementSuggestionList"></div>
                </div>
            </div>
        `);
        $('systemImprovementSuggestionRegisterBtn').addEventListener('click', function () { saveAdminSuggestion(false); });
        $('systemImprovementSuggestionEditBtn').addEventListener('click', function () { saveAdminSuggestion(true); });
        $('systemImprovementSuggestionDeleteBtn').addEventListener('click', deleteAdminSuggestion);
        $('systemImprovementSuggestionClearBtn').addEventListener('click', clearAdminForm);
        panel.querySelector('[data-tab="system-improvement-suggestion"]').addEventListener('click', function () {
            if (typeof switchTab === 'function') switchTab('systemPanel', 'system-improvement-suggestion', false);
            loadSuggestions().catch(showError);
        });
    }

    function formatDateTime(value) {
        if (!value) return '';
        return window.formatDateTimeLabel(value);
    }

    function memberCard(item, completed) {
        var extra = completed
            ? '<div class="small mt-2"><strong>修正内容:</strong> ' + escapeText(item.resolution || '-') + '</div><div class="small"><strong>対応日:</strong> ' + escapeText(item.responded_at || '-') + '</div>'
            : '';
        return '<div class="border rounded p-3 mb-2">' +
            '<div class="d-flex justify-content-between gap-2"><strong>' + escapeText(item.suggestion) + '</strong><span class="badge text-bg-secondary">' + escapeText(item.status) + '</span></div>' +
            '<div class="text-muted small mt-1">' + escapeText(formatDateTime(item.created_at)) + '</div>' +
            extra + '</div>';
    }

    // Member and system lists share this split so 修正中 always stays on the pending side.
    function isPendingStatus(item) {
        return item.status === '未対応' || item.status === '修正中';
    }

    function isCompletedStatus(item) {
        return item.status === '対応済';
    }

    // Equal response dates retain API order through stable sort; undated items go last.
    function compareByRespondedAtDesc(a, b) {
        var aDate = String(a.responded_at || '');
        var bDate = String(b.responded_at || '');
        if (aDate !== bDate) {
            if (!aDate) return 1;
            if (!bDate) return -1;
            return aDate < bDate ? 1 : -1;
        }
        return 0;
    }

    function renderMemberLists() {
        var pending = items.filter(isPendingStatus);
        var completed = items.filter(isCompletedStatus);
        $('improvementSuggestionPendingList').innerHTML = pending.length ? pending.map(function (item) { return memberCard(item, false); }).join('') : '<p class="text-muted mb-0">未対応の改善案はありません。</p>';
        $('improvementSuggestionCompletedList').innerHTML = completed.length ? completed.map(function (item) { return memberCard(item, true); }).join('') : '<p class="text-muted mb-0">対応済みの改善案はありません。</p>';
    }

    function renderSystemList() {
        var target = $('systemImprovementSuggestionList');
        if (!target) return;
        // Unlike the member list, unknown statuses stay pending so administrators can see every item.
        var pending = items.filter(function (item) { return !isCompletedStatus(item); });
        var completed = items.filter(isCompletedStatus).sort(compareByRespondedAtDesc);
        target.innerHTML = '<div class="d-flex flex-column gap-4">' +
            systemSection('systemImprovementSuggestionPendingList', '未対応（未対応・修正中）', pending, '未対応の改善案はありません。') +
            systemSection('systemImprovementSuggestionCompletedList', '対応済み', completed, '対応済みの改善案はありません。') +
            '</div>';
        target.querySelectorAll('.improvement-suggestion-row').forEach(function (row) {
            row.addEventListener('click', function () { selectAdminSuggestion(Number(row.dataset.id)); });
        });
    }

    function systemSection(id, title, sectionItems, emptyText) {
        var body = sectionItems.length
            ? '<div class="table-responsive"><table class="table table-sm table-hover align-middle mb-0"><thead><tr><th>登録日</th><th>登録者</th><th>改善案</th><th>ステータス</th><th>修正内容</th><th>対応日</th></tr></thead><tbody>' +
                sectionItems.map(function (item) {
                    return '<tr class="improvement-suggestion-row" data-id="' + item.id + '" role="button"><td>' + escapeText(formatDateTime(item.created_at)) + '</td><td>' + escapeText(item.registered_by) + '</td><td>' + escapeText(item.suggestion) + '</td><td>' + escapeText(item.status) + '</td><td>' + escapeText(item.resolution || '') + '</td><td>' + escapeText(item.responded_at || '') + '</td></tr>';
                }).join('') + '</tbody></table></div>'
            : '<p class="text-muted mb-0">' + emptyText + '</p>';
        return '<section id="' + id + '">' +
            '<h3 class="h6 mb-2">' + title + ' <span class="badge text-bg-secondary">' + sectionItems.length + '件</span></h3>' +
            body + '</section>';
    }

    async function loadSuggestions() {
        items = await api('/api/improvement-suggestions');
        if ($('improvementSuggestionPanel')) renderMemberLists();
        if ($('systemImprovementSuggestionList')) renderSystemList();
    }

    async function registerMemberSuggestion() {
        var text = $('improvementSuggestionText').value.trim();
        if (!text) {
            showError(new Error('改善案を入力してください'));
            return;
        }
        await api('/api/improvement-suggestions', { method: 'POST', body: JSON.stringify({ suggestion: text }) });
        $('improvementSuggestionText').value = '';
        await loadSuggestions();
        if (typeof showAlert === 'function') showAlert('改善案を登録しました', 'success');
    }

    function adminPayload() {
        var selectedStatus = document.querySelector('input[name="systemImprovementSuggestionStatus"]:checked');
        return {
            suggestion: $('systemImprovementSuggestionText').value.trim(),
            resolution: $('systemImprovementSuggestionResolution').value.trim(),
            status: selectedStatus ? selectedStatus.value : '未対応',
            responded_at: $('systemImprovementSuggestionRespondedAt').value || null
        };
    }

    async function saveAdminSuggestion(editing) {
        var payload = adminPayload();
        if (!payload.suggestion) {
            showError(new Error('改善案を入力してください'));
            return;
        }
        if (editing) {
            if (!selectedId) return;
            await api('/api/system/improvement-suggestions/' + selectedId, { method: 'PUT', body: JSON.stringify(payload) });
        } else {
            await api('/api/system/improvement-suggestions', { method: 'POST', body: JSON.stringify(payload) });
        }
        clearAdminForm();
        await loadSuggestions();
        if (typeof showAlert === 'function') showAlert(editing ? '改善案を編集しました' : '改善案を登録しました', 'success');
    }

    async function deleteAdminSuggestion() {
        if (!selectedId) return;
        if (!window.confirm('選択した改善案を削除しますか？')) return;
        await api('/api/system/improvement-suggestions/' + selectedId, { method: 'DELETE' });
        clearAdminForm();
        await loadSuggestions();
        if (typeof showAlert === 'function') showAlert('改善案を削除しました', 'success');
    }

    function selectAdminSuggestion(id) {
        var item = items.find(function (candidate) { return Number(candidate.id) === Number(id); });
        if (!item) return;
        selectedId = Number(item.id);
        $('systemImprovementSuggestionId').value = String(item.id);
        $('systemImprovementSuggestionText').value = item.suggestion || '';
        $('systemImprovementSuggestionResolution').value = item.resolution || '';
        $('systemImprovementSuggestionRespondedAt').value = item.responded_at || '';
        var radio = document.querySelector('input[name="systemImprovementSuggestionStatus"][value="' + item.status + '"]');
        if (radio) radio.checked = true;
        $('systemImprovementSuggestionEditBtn').disabled = false;
        $('systemImprovementSuggestionDeleteBtn').disabled = false;
    }

    function clearAdminForm() {
        selectedId = null;
        if (!$('systemImprovementSuggestionText')) return;
        $('systemImprovementSuggestionId').value = '';
        $('systemImprovementSuggestionText').value = '';
        $('systemImprovementSuggestionResolution').value = '';
        $('systemImprovementSuggestionRespondedAt').value = '';
        var pending = document.querySelector('input[name="systemImprovementSuggestionStatus"][value="未対応"]');
        if (pending) pending.checked = true;
        $('systemImprovementSuggestionEditBtn').disabled = true;
        $('systemImprovementSuggestionDeleteBtn').disabled = true;
    }

    function showError(error) {
        console.warn('[改善案]', error);
        if (typeof showAlert === 'function') showAlert(error && error.message ? error.message : '処理に失敗しました', 'warning');
    }

    async function showImprovementSuggestions() {
        // This screen hides the panels directly, so release the tuner explicitly.
        leaveTuner('improvement-suggestions');
        ensureMemberPanel();
        if ($('adminPanel')) $('adminPanel').hidden = true;
        if ($('systemPanel')) $('systemPanel').hidden = true;
        if ($('memberPanel')) $('memberPanel').hidden = true;
        // This screen covers the member home without updating currentPortalTab.
        appState.portalHomeCovered = true;
        $('improvementSuggestionPanel').hidden = false;
        window.scrollTo({ top: 0, behavior: 'auto' });
        try {
            await loadSuggestions();
        } catch (error) {
            showError(error);
        }
    }


    function pdfEditorStatus(message) {
        var status = $('pdfEditorStatus');
        if (!status) return;
        status.hidden = false;
        status.textContent = String(message || '');
    }

    function formatPdfEditorFileSize(size) {
        var bytes = Number(size || 0);
        if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
        if (bytes < 1024) return Math.round(bytes) + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    }

    function pdfPartOptionsHtml() {
        if (typeof partSelectOptionsHtml === 'function') return partSelectOptionsHtml('');
        return '<option value="">選択してください</option>';
    }

    function renderPdfEditorList(files) {
        var target = $('pdfEditorList');
        if (!target) return;
        if (!Array.isArray(files) || !files.length) {
            target.innerHTML = '<p class="text-muted mb-0">登録済みPDFはありません。</p>';
            return;
        }
        target.innerHTML = '<div class="list-group">' + files.map(function (item) {
            return '<div class="list-group-item"><div class="d-flex flex-column flex-md-row align-items-md-center gap-2">' +
                '<div class="flex-grow-1"><div class="fw-semibold text-break">' + escapeText(item.name || 'PDF') + '</div>' +
                '<div class="text-muted small">' + escapeText(formatPdfEditorFileSize(item.size)) + '</div></div>' +
                '<div class="d-flex align-items-center gap-2 ms-md-auto">' +
                '<select class="form-select form-select-sm pdf-editor-part-select" aria-label="パート">' + pdfPartOptionsHtml() + '</select>' +
                '<button class="btn btn-sm btn-outline-primary pdf-editor-create-btn" type="button">作成</button>' +
                '</div></div></div>';
        }).join('') + '</div>';
    }

    async function pdfEditorApi(path, options) {
        var requestOptions = Object.assign({}, options || {});
        requestOptions.headers = Object.assign({}, deviceHeaders(false), requestOptions.headers || {});
        var method = String(requestOptions.method || 'GET').toUpperCase();
        var response = await fetchWithTimeout(path, requestOptions, _resolveTimeoutMs(path, method));
        if (!response.ok) {
            var detail = '';
            try {
                var body = await response.json();
                detail = body.detail || '';
            } catch (_) {}
            throw new Error(detail || 'PDF編集処理に失敗しました');
        }
        return response.json();
    }

    async function loadPdfEditorFiles() {
        pdfEditorStatus('登録済みPDFを読み込んでいます...');
        var result = await pdfEditorApi('/api/system/pdf-editor/files');
        var files = Array.isArray(result.files) ? result.files : [];
        renderPdfEditorList(files);
        pdfEditorStatus(files.length + '件のPDFを表示しています。');
    }

    async function registerPdfEditorFile() {
        var input = $('pdfEditorFileInput');
        var button = $('pdfEditorRegisterBtn');
        if (!input || !button) return;
        var selectedFiles = Array.from(input.files || []);
        if (selectedFiles.length !== 1) {
            if (typeof showAlert === 'function') showAlert('登録するPDFファイルを1件選択してください。', 'warning');
            return;
        }
        var file = selectedFiles[0];
        if (!String(file.name || '').toLowerCase().endsWith('.pdf')) {
            if (typeof showAlert === 'function') showAlert('PDFファイルを選択してください。', 'warning');
            return;
        }
        var originalText = button.textContent;
        button.disabled = true;
        button.textContent = '登録中...';
        try {
            var formData = new FormData();
            formData.append('file', file);
            await pdfEditorApi('/api/system/pdf-editor/files', { method: 'POST', body: formData });
            input.value = '';
            await loadPdfEditorFiles();
            if (typeof showAlert === 'function') showAlert('PDFを登録しました。', 'success');
        } finally {
            button.disabled = false;
            button.textContent = originalText;
        }
    }

    async function renderPdfEditor() {
        await loadPdfEditorFiles();
    }

    function showPdfEditorError(error) {
        console.warn('[PDF編集]', error);
        pdfEditorStatus(error && error.message ? error.message : 'PDF編集処理に失敗しました');
        if (typeof showAlert === 'function') showAlert(error && error.message ? error.message : 'PDF編集処理に失敗しました', 'warning');
    }

    // Tuner launcher (modules/tuner/launcher.js). It is loaded here, with the
    // laboratory, instead of from index.html so the page's initial scripts do
    // not grow. It must be present before the tuner button is tapped because
    // the tap creates the AudioContext synchronously (iOS Safari). The rev
    // value is maintained by scripts/generate_tuner_release.mjs.
    var TUNER_LAUNCHER_URL = '/static/js/modules/tuner/launcher.js?rev=t-bd2c55f842f6';
    var tunerLauncherPromise = null;

    function ensureTunerLauncherLoaded() {
        if (window.PortalTunerLauncher) return Promise.resolve(window.PortalTunerLauncher);
        if (!tunerLauncherPromise) {
            tunerLauncherPromise = new Promise(function (resolve, reject) {
                var script = document.createElement('script');
                script.src = TUNER_LAUNCHER_URL;
                script.async = true;
                script.addEventListener('load', function () {
                    if (window.PortalTunerLauncher) resolve(window.PortalTunerLauncher);
                    else reject(new Error('Tuner launcher loaded without its API'));
                }, { once: true });
                script.addEventListener('error', function () {
                    script.remove();
                    reject(new Error('Tuner launcher failed to load'));
                }, { once: true });
                document.head.appendChild(script);
            }).catch(function (error) {
                tunerLauncherPromise = null; // allow a retry on the next attempt
                throw error;
            });
        }
        return tunerLauncherPromise;
    }

    // Metronome launcher (modules/metronome/launcher.js), loaded like the
    // tuner launcher. Unlike the tuner, entering the metronome screen needs
    // no audio: its AudioContext is created by its own play button. The rev
    // value is maintained by scripts/generate_metronome_release.mjs.
    var METRONOME_LAUNCHER_URL = '/static/js/modules/metronome/launcher.js?rev=m-951898afabf3';
    var metronomeLauncherPromise = null;

    function ensureMetronomeLauncherLoaded() {
        if (window.PortalMetronomeLauncher) return Promise.resolve(window.PortalMetronomeLauncher);
        if (!metronomeLauncherPromise) {
            metronomeLauncherPromise = new Promise(function (resolve, reject) {
                var script = document.createElement('script');
                script.src = METRONOME_LAUNCHER_URL;
                script.async = true;
                script.addEventListener('load', function () {
                    if (window.PortalMetronomeLauncher) resolve(window.PortalMetronomeLauncher);
                    else reject(new Error('Metronome launcher loaded without its API'));
                }, { once: true });
                script.addEventListener('error', function () {
                    script.remove();
                    reject(new Error('Metronome launcher failed to load'));
                }, { once: true });
                document.head.appendChild(script);
            }).catch(function (error) {
                metronomeLauncherPromise = null; // allow a retry on the next attempt
                throw error;
            });
        }
        return metronomeLauncherPromise;
    }

    function leaveMetronome(reason) {
        try { window.cancelPortalMemberMetronomeRequest?.(); }
        catch (error) { console.warn('[メトロノーム] 開始要求の取消に失敗しました', error); }
        try { window.PortalMetronomeLauncher?.leave(reason); }
        catch (error) { console.warn('[メトロノーム] 停止に失敗しました', error); }
        try { window.PortalMemberMetronomeLauncher?.leave(reason); }
        catch (error) { console.warn('[メトロノーム] 団員用画面の停止に失敗しました', error); }
    }

    function enterMetronome() {
        var host = $('systemMetronomeHost');
        if (!host || !isSystemAdministrator()) return;
        ensureMetronomeLauncherLoaded().then(function (launcher) {
            // Only while the screen is still showing (a newer navigation may have left).
            var tab = $('system-metronomeTab');
            if (tab && !tab.hidden) void launcher.enter(host);
        }).catch(function (error) {
            console.warn('[メトロノーム] 起動処理の読込に失敗しました', error);
            if (typeof showAlert === 'function') showAlert('メトロノームを読み込めませんでした。再度開いてください。', 'warning');
        });
    }

    function isSystemAdministrator() {
        return appState.portalAuthVerified === true && appState.currentUserPermission === 'システム管理者';
    }

    // Minimal synchronous audio preparation for a tap that arrives before the
    // launcher has loaded (slow network / empty cache). iOS Safari only starts
    // an AudioContext inside the tap, so it is created and resumed here, in this
    // already-loaded module, and handed to the launcher once it arrives. No
    // microphone access happens here.
    var pendingTunerTap = null;
    // "The user asked for the tuner and has not left" while the launcher is
    // still loading. Kept apart from the AudioContext: going to the
    // background releases the context but keeps this request, so returning
    // can still start (without the tap's context, possibly asking for a tap).
    var tunerStartRequested = false;

    function closeAudioContextQuietly(ctx) {
        if (!ctx) return;
        try {
            if (ctx.state !== 'closed') {
                var closing = ctx.close();
                if (closing && typeof closing.catch === 'function') closing.catch(function () {});
            }
        } catch (_) { /* best effort */ }
    }

    function prepareTunerTap() {
        if (pendingTunerTap) return pendingTunerTap; // repeated tap while loading
        var Ctor = window.AudioContext || window.webkitAudioContext;
        var ctx = null;
        if (typeof Ctor === 'function') {
            try {
                ctx = new Ctor({ latencyHint: 'interactive' });
                var resumed = ctx.resume();
                if (resumed && typeof resumed.catch === 'function') resumed.catch(function () {});
            } catch (_) {
                ctx = null; // the tuner body reports "unsupported" with guidance
            }
        }
        pendingTunerTap = { ctx: ctx };
        return pendingTunerTap;
    }

    function cancelPendingTunerTap() {
        if (!pendingTunerTap) return;
        closeAudioContextQuietly(pendingTunerTap.ctx);
        pendingTunerTap = null;
    }

    // Visible including every parent panel, page visible, still an admin.
    function tunerScreenIsShowing() {
        var host = $('systemTunerHost');
        return Boolean(host) && host.isConnected && !host.closest('[hidden]') &&
            host.getClientRects().length > 0 && document.visibilityState === 'visible' &&
            isSystemAdministrator();
    }

    // Single exit used by every navigation/auth path: cancels a tap that is
    // still waiting for the launcher and releases a running tuner.
    function leaveTuner(reason) {
        tunerStartRequested = false;
        [
            cancelPendingTunerTap,
            // Also invalidates a tuner history restore that is still waiting (routes.js).
            () => window.invalidatePortalNavigation?.(),
            () => window.cancelPortalMemberTunerRequest?.(),
            () => window.PortalTunerLauncher?.leave(reason),
            () => window.PortalMemberTunerLauncher?.leave(reason),
        ].forEach((stop) => {
            try { stop(); }
            catch (error) { console.warn('[tuner] stop failed', error); }
        });
    }

    // Hand the waiting tap to the launcher, or start without a context after a
    // background trip. Only while the request stands and the screen is showing.
    function startRequestedTuner(launcher) {
        if (!tunerStartRequested) return;
        if (!tunerScreenIsShowing()) {
            // Hidden page: keep the request for the return; anything else that
            // hides the screen goes through leaveTuner() and clears it.
            cancelPendingTunerTap();
            return;
        }
        tunerStartRequested = false;
        var tap = pendingTunerTap;
        pendingTunerTap = null;
        launcher.adoptPrimed(tap ? tap.ctx : null);
        void launcher.enter($('systemTunerHost'));
    }

    // The launcher installs its own page-visibility handling once loaded; until
    // then a pending tap's AudioContext is released here on background/page hide.
    function handleTunerPageHidden() {
        if (window.PortalTunerLauncher) return;
        cancelPendingTunerTap();
    }

    function handleTunerPageVisible() {
        if (window.PortalTunerLauncher && tunerStartRequested) startRequestedTuner(window.PortalTunerLauncher);
    }

    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') handleTunerPageHidden();
        else handleTunerPageVisible();
    });
    window.addEventListener('pagehide', handleTunerPageHidden);

    function ensurePdfEditorPanel() {
        var panel = $('systemPanel');
        if (!panel) return;
        var toolbar = panel.querySelector('.toolbar');
        if (toolbar && !toolbar.querySelector('[data-tab="system-laboratory"]')) {
            toolbar.insertAdjacentHTML('beforeend', '<button class="btn btn-sm btn-outline-primary" data-tab="system-laboratory" type="button">実験室</button>');
        }
        if (!$('system-laboratoryTab')) {
            panel.insertAdjacentHTML('beforeend', `
                <div id="system-laboratoryTab" class="tab-content" hidden>
                    <div class="card">
                        <div class="card-header">実験室</div>
                        <div class="card-body d-flex flex-wrap gap-2">
                            <button class="btn btn-primary" data-tab="system-pdf-editor" type="button">PDF編集</button>
                            <button class="btn btn-primary" data-tab="system-tuner" type="button">チューナー</button>
                            <button class="btn btn-primary" data-tab="system-metronome" type="button">メトロノーム</button>
                        </div>
                    </div>
                </div>
            `);
        }
        var laboratoryBody = $('system-laboratoryTab') ? $('system-laboratoryTab').querySelector('.card-body') : null;
        if (laboratoryBody && !laboratoryBody.querySelector('[data-tab="system-tuner"]')) {
            laboratoryBody.insertAdjacentHTML('beforeend', '<button class="btn btn-primary" data-tab="system-tuner" type="button">チューナー</button>');
        }
        if (laboratoryBody && !laboratoryBody.querySelector('[data-tab="system-metronome"]')) {
            laboratoryBody.insertAdjacentHTML('beforeend', '<button class="btn btn-primary" data-tab="system-metronome" type="button">メトロノーム</button>');
        }
        if (!$('system-metronomeTab')) {
            // The metronome body renders into #systemMetronomeHost; this module
            // only provides the container and never touches its DOM or audio.
            panel.insertAdjacentHTML('beforeend', `
                <div id="system-metronomeTab" class="tab-content" hidden>
                    <div class="card">
                        <div class="card-header">メトロノーム</div>
                        <div class="card-body">
                            <div id="systemMetronomeHost"></div>
                        </div>
                    </div>
                </div>
            `);
        }
        if (!$('system-tunerTab')) {
            // The tuner body renders into #systemTunerHost; this module only
            // provides the container and never touches tuner DOM or audio.
            panel.insertAdjacentHTML('beforeend', `
                <div id="system-tunerTab" class="tab-content" hidden>
                    <div class="card">
                        <div class="card-header">チューナー</div>
                        <div class="card-body">
                            <div id="systemTunerHost"></div>
                        </div>
                    </div>
                </div>
            `);
        }
        if (!$('system-pdf-editorTab')) {
            panel.insertAdjacentHTML('beforeend', `
                <div id="system-pdf-editorTab" class="tab-content" hidden>
                    <div class="card">
                        <div class="card-header">PDF編集</div>
                        <div class="card-body">
                            <div class="row g-2 align-items-end mb-3">
                                <div class="col-md-8">
                                    <label class="form-label" for="pdfEditorFileInput">PDFファイル</label>
                                    <input class="form-control" id="pdfEditorFileInput" type="file" accept="application/pdf,.pdf">
                                </div>
                                <div class="col-md-4">
                                    <button class="btn btn-primary w-100" id="pdfEditorRegisterBtn" type="button">登録</button>
                                </div>
                            </div>
                            <div id="pdfEditorStatus" class="text-muted small mb-2" hidden></div>
                            <div id="pdfEditorList"></div>
                        </div>
                    </div>
                </div>
            `);
        }

        var laboratoryButton = toolbar ? toolbar.querySelector('[data-tab="system-laboratory"]') : null;
        if (laboratoryButton && laboratoryButton.dataset.pdfLaboratoryBound !== 'true') {
            laboratoryButton.dataset.pdfLaboratoryBound = 'true';
            laboratoryButton.addEventListener('click', function () {
                if (typeof switchTab === 'function') switchTab('systemPanel', 'system-laboratory', false);
            });
        }

        var laboratoryTab = $('system-laboratoryTab');
        var pdfEditorButton = laboratoryTab ? laboratoryTab.querySelector('[data-tab="system-pdf-editor"]') : null;
        if (pdfEditorButton && pdfEditorButton.dataset.pdfEditorBound !== 'true') {
            pdfEditorButton.dataset.pdfEditorBound = 'true';
            pdfEditorButton.addEventListener('click', function () {
                if (typeof switchTab === 'function') switchTab('systemPanel', 'system-pdf-editor', false);
                renderPdfEditor().catch(showPdfEditorError);
            });
        }

        var tunerButton = laboratoryTab ? laboratoryTab.querySelector('[data-tab="system-tuner"]') : null;
        if (tunerButton && tunerButton.dataset.tunerBound !== 'true') {
            tunerButton.dataset.tunerBound = 'true';
            tunerButton.addEventListener('click', function () {
                // iOS Safari: the AudioContext must be created and resumed inside
                // this tap, before any await, so prime() runs synchronously first.
                var launcherReady = Boolean(window.PortalTunerLauncher);
                if (launcherReady) window.PortalTunerLauncher.prime();
                else if (isSystemAdministrator()) prepareTunerTap();
                if (typeof switchTab === 'function') switchTab('systemPanel', 'system-tuner', false);
                // Set after switchTab: its own leave-on-switch must not clear this tap's request.
                if (!launcherReady && isSystemAdministrator()) tunerStartRequested = true;
                if (!launcherReady) {
                    ensureTunerLauncherLoaded().then(startRequestedTuner).catch(function (error) {
                        tunerStartRequested = false;
                        cancelPendingTunerTap();
                        console.warn('[チューナー] 起動処理の読込に失敗しました', error);
                        if (typeof showAlert === 'function') showAlert('チューナーを読み込めませんでした。再度開いてください。', 'warning');
                    });
                }
            });
        }

        var metronomeButton = laboratoryTab ? laboratoryTab.querySelector('[data-tab="system-metronome"]') : null;
        if (metronomeButton && metronomeButton.dataset.metronomeBound !== 'true') {
            metronomeButton.dataset.metronomeBound = 'true';
            metronomeButton.addEventListener('click', function () {
                // switchTab() enters the metronome once its tab is visible (routes.js).
                if (typeof switchTab === 'function') switchTab('systemPanel', 'system-metronome', false);
            });
        }

        var registerButton = $('pdfEditorRegisterBtn');
        if (registerButton && registerButton.dataset.pdfEditorRegisterBound !== 'true') {
            registerButton.dataset.pdfEditorRegisterBound = 'true';
            registerButton.addEventListener('click', function () {
                registerPdfEditorFile().catch(showPdfEditorError);
            });
        }
    }

    function init() {
        ensureMemberPanel();
        ensureSystemPanel();
        ensurePdfEditorPanel();
        if (isSystemAdministrator()) {
            ensureTunerLauncherLoaded().catch(function (error) {
                console.warn('[チューナー] 起動処理の読込に失敗しました', error);
            });
            ensureMetronomeLauncherLoaded().catch(function (error) {
                console.warn('[メトロノーム] 起動処理の読込に失敗しました', error);
            });
        }
        document.querySelectorAll('[data-improvement-suggestion-open]').forEach(function (button) {
            button.addEventListener('click', showImprovementSuggestions);
        });
    }

    window.showImprovementSuggestions = showImprovementSuggestions;
    window.ensurePortalTunerLauncherLoaded = ensureTunerLauncherLoaded;
    // portalTunerLeave is the exit of every navigation / auth path (logout,
    // session expiry, panel change). It releases the laboratory's audio
    // features: the tuner and the metronome.
    window.portalTunerLeave = function (reason) {
        try { leaveTuner(reason); }
        finally { leaveMetronome(reason); }
    };
    window.portalMetronomeLeave = leaveMetronome;
    window.portalMetronomeEnter = enterMetronome;
    window.ensurePortalMetronomeLauncherLoaded = ensureMetronomeLauncherLoaded;
    window.loadImprovementSuggestions = loadSuggestions;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
