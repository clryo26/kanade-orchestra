(function (root) {
    'use strict';

    const api = () => root.portalBowingApi;
    const state = () => root.portalRuntimeContext.appState;
    const byId = (id) => document.getElementById(id);
    const blankFilters = () => ({ performance: '', piece: '', part: '' });

    let generation = 0;
    let lifetime = new AbortController();
    let listing;
    let listRequest;
    let listSequence = 0;
    let completedUpdatePending = false;
    let listedOpening;
    const opening = () => state().performanceSelections?.openings['member-bowing'] || 0;
    let filters = blankFilters();
    let expandFromNotification = false;
    const expanded = new Map();
    let ui;
    let batch = [];
    let change;
    let busy = false;
    let image;
    let saving;
    let observer;
    let thumbnailTargets = new Map();
    const thumbnails = new Map();
    const pendingThumbnails = new Map();
    let thumbnailQueue = [];
    let activeThumbnails = 0;

    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    }

    function button(text, action, className = 'btn btn-outline-secondary') {
        const node = element('button', className, text);
        node.type = 'button';
        node.addEventListener('click', action);
        return node;
    }

    function selectOptions(select, entries, selected, placeholder) {
        const options = placeholder == null ? [] : [['', placeholder]];
        select.replaceChildren(...options.concat(entries).map(([value, label]) => {
            const option = element('option', '', label);
            option.value = value;
            return option;
        }));
        if ([...select.options].some((option) => option.value === selected)) select.value = selected;
    }

    function label(text, control) {
        const node = element('label', 'bowing-field');
        node.append(element('span', '', text), control);
        return node;
    }

    function sortParts(parts, editableParts, currentPart) {
        const normalize = (value) => String(value ?? '').normalize('NFKC')
            .replace(/[\u200b-\u200d\u2060\ufeff\s]/g, '').toLowerCase().replace(/^\d+(st|nd|rd|th)/, '');
        const current = normalize(currentPart);
        const rank = (part) => {
            if (editableParts.includes(part)) return 0;
            return current && normalize(part) === current ? 1 : 2;
        };
        return [...parts].sort((a, b) => rank(a) - rank(b));
    }

    function groupByHeading(files) {
        return [...group([...files].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id),
            (file) => file.heading || '')].map(([heading, rows]) => ({ heading, files: rows }));
    }

    function group(values, keyFor) {
        const groups = new Map();
        for (const value of values) {
            const key = keyFor(value);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(value);
        }
        return groups;
    }

    const byName = (a, b) => a.localeCompare(b, 'ja');
    const performanceKey = (file) => file.performance_id == null ? 'deleted:' + file.performance_title : String(file.performance_id);
    const performance = (id) => state().performances.find((item) => String(item.id) === id);
    const fileUrl = (id) => '/api/bowings/' + id + '/file';
    const editable = (part) => listing?.editable_parts.includes(part);
    const unknownRow = () => [change, ...batch].find((row) => row?.status === 'unknown');
    const locked = () => busy || Boolean(unknownRow());
    const suppressed = (response) => ['account', 'aborted'].includes(response.kind);

    function orderedPerformances(groups) {
        const ids = [...groups.keys()];
        return [
            ...sortedSheetPerformanceIds(ids.filter((id) => !id.startsWith('deleted:'))),
            ...ids.filter((id) => id.startsWith('deleted:')).sort(byName),
        ];
    }

    function orderedPieces(files, perf) {
        const names = [...new Set(files.map((file) => file.piece))];
        const order = perf ? sheetPieceOptions(perf) : [];
        return [...order.filter((name) => names.includes(name)), ...names.filter((name) => !order.includes(name)).sort(byName)];
    }

    function initialize() {
        const host = byId('memberBowingInfo');
        if (!host) return false;
        if (ui && host.contains(ui.list)) return true;
        const status = element('div', 'bowing-status');
        status.setAttribute('aria-live', 'polite');
        const bar = element('div', 'bowing-actions');
        const filterFields = {};
        for (const [key, title, lower] of [
            ['performance', '演奏会', ['piece', 'part']], ['piece', '曲名', ['part']], ['part', 'パート', []],
        ]) {
            const select = element('select', 'form-select');
            select.addEventListener('change', () => {
                expandFromNotification = false;
                filters[key] = select.value;
                lower.forEach((item) => { filters[item] = ''; });
                rememberBowingFilters();
                renderList();
            });
            filterFields[key] = select;
            bar.append(label(title, select));
        }
        bar.append(button('解除', () => {
            expandFromNotification = false;
            filters = blankFilters();
            rememberBowingFilters();
            renderList();
        }));
        const editor = element('div', 'bowing-editor');
        const register = button('ボウイングを登録', showRegistration);
        register.dataset.bowingWrite = '';
        const results = element('div', 'bowing-results');
        results.setAttribute('aria-live', 'polite');
        const list = element('div', 'bowing-list');
        ui = { host, status, bar, filterFields, editor, register, results, list };
        host.replaceChildren(status, bar, register, editor, results, list);
        bar.hidden = register.hidden = true;
        return true;
    }

    function rememberBowingFilters() {
        storePerformanceSelection('member-bowing', 'bowingFilter', 'user', filters.performance);
    }

    function updateFilterPerformance() {
        if (!listing || listedOpening !== opening() || state().currentPortalTab?.tabName !== 'member-bowing') return false;
        const ids = orderedPerformances(group(listing.files, performanceKey));
        const candidates = ids.map((id) => (!id.startsWith('deleted:') && performance(id)) || { id });
        const wasUndecided = !performanceSelectionState('member-bowing', 'bowingFilter');
        const value = resolvePerformanceSelection('member-bowing', 'bowingFilter', filters.performance, candidates);
        if (value === filters.performance && (!wasUndecided || (!filters.piece && !filters.part))) return false;
        filters = { ...blankFilters(), performance: value };
        return true;
    }

    async function refresh(afterSuccess = false) {
        if (!state().portalAuthVerified || !initialize()) return;
        if (afterSuccess) completedUpdatePending = true;
        const requestedOpening = opening();
        const sequence = ++listSequence;
        listRequest?.abort();
        const controller = new AbortController();
        listRequest = controller;
        ui.status.textContent = '読み込み中…';
        const result = await api().list(controller.signal);
        if (sequence !== listSequence || suppressed(result)) return;
        listRequest = null;
        const data = result.data;
        if (result.status !== 200 || ![data?.files, data?.parts, data?.editable_parts].every(Array.isArray)) {
            const retry = button('再試行', () => refresh());
            const reason = completedUpdatePending ? '操作は完了しました。一覧を更新できませんでした'
                : api().message(result) + (listing ? ' 表示している一覧は最新でない可能性があります。' : '');
            ui.status.replaceChildren(element('p', '', reason), retry);
            return;
        }
        completedUpdatePending = false;
        ui.status.replaceChildren();
        listing = data;
        listedOpening = requestedOpening;
        if (expandFromNotification) {
            expandFromNotification = false;
            const matches = listing.files.filter((file) =>
                (!filters.performance || filters.performance === performanceKey(file))
                && (!filters.piece || filters.piece === file.piece)
                && (!filters.part || filters.part === file.part));
            if (!matches.length) filters = blankFilters();
            rememberBowingFilters();
            for (const file of matches) {
                const path = [performanceKey(file), file.piece, file.part];
                for (let depth = 1; depth <= path.length; depth += 1) {
                    expanded.set(JSON.stringify(path.slice(0, depth)), true);
                }
            }
        }
        pruneThumbnails();
        updateFilterPerformance();
        renderList();
        syncRegistrationPerformance();
        syncRegistrationParts();
        renderResults();
    }

    function open() {
        leave();
        const target = state().bowingNotificationFilters;
        delete state().bowingNotificationFilters;
        if (target && target.memberId === String(state().currentUserMemberId ?? '')) {
            filters = target.filters;
            expandFromNotification = Object.values(filters).some(Boolean);
            if (expandFromNotification) rememberBowingFilters();
        }
        const requestedOpening = opening();
        return refresh().finally(() => {
            if (requestedOpening === opening() && ui?.form?.opening !== requestedOpening) syncRegistrationPerformance();
        });
    }

    function details(keyParts, title, openByDefault) {
        const key = JSON.stringify(keyParts);
        const node = element('details', 'sheet-library-details bowing-details');
        node.open = expanded.get(key) ?? openByDefault;
        node.addEventListener('toggle', () => {
            if (node.isConnected) expanded.set(key, node.open);
        });
        node.append(element('summary', '', title));
        return node;
    }

    function renderList() {
        stopObserving();
        if (!listing) return;
        ui.bar.hidden = false;
        const groups = group(listing.files, performanceKey);
        const ids = orderedPerformances(groups);
        const title = (id) => performance(id)?.title || groups.get(id)[0].performance_title || '未設定の演奏会';
        const parts = sortParts(listing.parts, listing.editable_parts, state().currentUserPart);
        const entries = (values) => values.map((value) => [value, value]);
        if (filters.performance && !groups.has(filters.performance)) filters = blankFilters();
        const relevant = groups.get(filters.performance) || listing.files;
        const pieces = orderedPieces(relevant, performance(filters.performance));
        if (!pieces.includes(filters.piece)) filters.piece = '';
        if (!parts.includes(filters.part)) filters.part = '';
        selectOptions(ui.filterFields.performance, ids.map((id) => [id, title(id)]), filters.performance, 'すべて');
        selectOptions(ui.filterFields.piece, entries(pieces), filters.piece, 'すべて');
        selectOptions(ui.filterFields.part, entries(parts), filters.part, 'すべて');

        const nodes = [];
        for (const id of ids) {
            if (filters.performance && filters.performance !== id) continue;
            const rows = groups.get(id).filter((file) =>
                (!filters.piece || filters.piece === file.piece) && (!filters.part || filters.part === file.part));
            if (!rows.length) continue;
            const concert = details([id], title(id), nodes.length === 0);
            const byPiece = group(rows, (file) => file.piece);
            for (const piece of orderedPieces(rows, performance(id))) {
                const pieceNode = details([id, piece], piece, false);
                const byPart = group(byPiece.get(piece), (file) => file.part);
                for (const part of sortParts([...byPart.keys()].sort((a, b) => parts.indexOf(a) - parts.indexOf(b)),
                    listing.editable_parts, state().currentUserPart)) {
                    const partNode = details([id, piece, part], part, false);
                    for (const section of groupByHeading(byPart.get(part))) {
                        if (section.heading) partNode.append(element('h5', 'bowing-heading', section.heading));
                        const images = section.files.filter((file) => file.kind === 'image');
                        const pdfs = section.files.filter((file) => file.kind !== 'image');
                        if (images.length) {
                            const grid = element('div', 'bowing-grid');
                            grid.append(...images.map(fileCard));
                            partNode.append(grid);
                        }
                        if (pdfs.length) {
                            const pdfList = element('div', 'list-group my-2');
                            pdfList.append(...pdfs.map(pdfRow));
                            partNode.append(pdfList);
                        }
                    }
                    pieceNode.append(partNode);
                }
                concert.append(pieceNode);
            }
            nodes.push(concert);
        }
        ui.list.replaceChildren(...nodes);
        if (!nodes.length) ui.list.textContent = listing.files.length
            ? '条件に一致するボウイングはありません' : '登録されたボウイングはありません';
        observeThumbnails();
        updateControls();
    }

    function changeControls(file, replaceClass, removeClass) {
        const controls = [];
        if (editable(file.part)) {
            const input = element('input');
            input.type = 'file';
            input.accept = api().accept;
            input.hidden = true;
            const replace = button('差し替え', () => {
                if (!locked() && editable(file.part)) input.click();
            }, replaceClass);
            input.addEventListener('change', () => {
                const selected = input.files[0];
                input.value = '';
                if (selected) startChange(file, selected);
            });
            replace.dataset.bowingWrite = '';
            controls.push(input, replace);
        }
        if (file.can_delete === true) {
            const remove = button('削除', () => startChange(file), removeClass);
            remove.dataset.bowingWrite = '';
            controls.push(remove);
        }
        return controls;
    }

    function fileName(file, className = '') {
        const name = element('span', className, file.name);
        if (file.is_new === true) name.append(' ', element('span', 'badge text-bg-danger', 'NEW'));
        return name;
    }

    function fileCard(file) {
        const card = element('div', 'bowing-file');
        const preview = element('div', 'bowing-preview');
        const opener = button('', () => openImage(file, opener),
            'btn btn-outline-secondary bowing-preview-button');
        const frame = element('span', 'bowing-thumbnail', '画像');
        opener.append(frame, fileName(file, 'bowing-name'));
        preview.append(opener);
        card.append(preview);
        const actions = element('div', 'bowing-actions');
        actions.append(button('DL', (event) => download(file.id, event.currentTarget)), ...changeControls(file));
        card.append(actions);
        const key = thumbnailKey(file);
        thumbnailTargets.set(key, { preview, frame, file });
        if (thumbnails.has(key)) showThumbnail(key);
        return card;
    }

    function pdfRow(file) {
        const row = element('div', 'list-group-item d-flex flex-wrap justify-content-between align-items-center gap-2');
        const actions = element('span', 'd-flex flex-wrap justify-content-end gap-2 ms-auto');
        actions.append(
            button('表示', () => openPdf(file), 'btn btn-sm btn-outline-primary'),
            button('DL', (event) => download(file.id, event.currentTarget), 'btn btn-sm btn-primary'),
            ...changeControls(file, 'btn btn-sm btn-outline-secondary', 'btn btn-sm btn-outline-danger'),
        );
        row.append(fileName(file), actions);
        return row;
    }

    const thumbnailKey = (file) => file.id + ':' + file.revision;

    function stopObserving() {
        observer?.disconnect();
        observer = null;
        thumbnailQueue = [];
        thumbnailTargets = new Map();
    }

    function pruneThumbnails() {
        const keys = new Set(listing.files.filter((file) => file.kind === 'image').map(thumbnailKey));
        // A new revision has a separate URL. Release URLs for superseded rows.
        for (const [key, url] of thumbnails) {
            if (!keys.has(key)) {
                URL.revokeObjectURL(url);
                thumbnails.delete(key);
            }
        }
        for (const [key, controller] of pendingThumbnails) {
            if (!keys.has(key)) controller.abort();
        }
    }

    function showThumbnail(key) {
        const target = thumbnailTargets.get(key);
        if (!target) return;
        const img = element('img');
        img.alt = '';
        img.src = thumbnails.get(key);
        target.frame.replaceChildren(img);
        target.retry?.remove();
    }

    function observeThumbnails() {
        if (typeof IntersectionObserver !== 'function') return;
        const keys = new Map();
        const scan = new IntersectionObserver((entries) => {
            if (observer !== scan) return;
            for (const entry of entries) {
                const key = keys.get(entry.target);
                const target = thumbnailTargets.get(key);
                if (!target) continue;
                target.visible = entry.isIntersecting;
                if (target.visible && !target.retry && !thumbnailQueue.includes(key)) thumbnailQueue.push(key);
            }
            drainThumbnails();
        });
        observer = scan;
        for (const [key, target] of thumbnailTargets) {
            if (thumbnails.has(key)) continue;
            keys.set(target.frame, key);
            scan.observe(target.frame);
        }
    }

    function drainThumbnails() {
        while (activeThumbnails < 4 && thumbnailQueue.length) {
            const key = thumbnailQueue.shift();
            const target = thumbnailTargets.get(key);
            if (!target?.visible || !target.frame.isConnected || target.frame.closest('details:not([open]), [hidden]')
                || thumbnails.has(key) || pendingThumbnails.has(key)) continue;
            void fetchThumbnail(key, target.file);
        }
    }

    async function fetchThumbnail(key, file) {
        const token = generation;
        const controller = new AbortController();
        pendingThumbnails.set(key, controller);
        activeThumbnails += 1;
        try {
            const result = await api().thumbnail(file.id, controller.signal);
            if (token !== generation || suppressed(result)) return;
            if (result.blob) {
                thumbnails.set(key, URL.createObjectURL(result.blob));
                showThumbnail(key);
                return;
            }
            const target = thumbnailTargets.get(key);
            if (!target) return;
            target.frame.textContent = api().message(result);
            target.retry = button('再試行', () => {
                if (!target.visible || target.frame.closest('details:not([open]), [hidden]')) return;
                target.retry.remove();
                target.retry = null;
                target.frame.textContent = '画像';
                thumbnailQueue.push(key);
                drainThumbnails();
            });
            target.preview.append(target.retry);
        } finally {
            if (token === generation) {
                pendingThumbnails.delete(key);
                activeThumbnails -= 1;
                drainThumbnails();
            }
        }
    }


    function openPdf(file) {
        if (!state().portalAuthVerified) return;
        byId('sheetViewerTitle').textContent = displayNameWithoutExtension(file.name);
        state().sheetViewerContext = { kind: 'bowing', bowingId: file.id };
        state().sheetViewerReturn = null;
        byId('sheetViewerBackBtn').hidden = true;
        void switchTab('memberPanel', 'member-sheet-viewer', false);
        history.replaceState({ ...history.state, bowingViewer: true }, '');
        void renderPdfViewer(fileUrl(file.id));
    }

    function dismiss(which, restoreFocus = true) {
        const item = which === 'image' ? image : saving;
        if (!item) return;
        if (which === 'image') image = null;
        else saving = null;
        item.controller?.abort();
        detachDialog(item);
        if (item.url) URL.revokeObjectURL(item.url);
        if (restoreFocus && item.opener?.isConnected) item.opener.focus();
    }

    function detachDialog(item) {
        item.node?.remove();
        if (item.trap) document.removeEventListener('keydown', item.trap);
        item.node = item.dialog = item.trap = null;
    }

    function attachDialog(item, node, dialog, title, which) {
        item.node = node;
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', title);
        dialog.tabIndex = -1;
        item.trap = (event) => {
            if (which === 'image' && saving?.node) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                dismiss(which);
            } else if (event.key === 'Tab') {
                const controls = [...dialog.querySelectorAll('button:not(:disabled), [tabindex="0"]')].filter((control) => !control.hidden);
                if (!controls.length) return;
                const first = controls[0];
                const last = controls[controls.length - 1];
                const current = document.activeElement;
                if (!controls.includes(current) || current === (event.shiftKey ? first : last)) {
                    event.preventDefault();
                    (event.shiftKey ? last : first).focus();
                }
            }
        };
        document.addEventListener('keydown', item.trap);
        document.body.append(node);
        dialog.focus();
    }

    function openImage(file, opener) {
        if (!state().portalAuthVerified) return;
        dismiss('image', false);
        const dialog = element('div', 'bowing-overlay');
        const tools = element('div', 'bowing-actions');
        const viewport = element('div', 'bowing-image-viewport');
        viewport.tabIndex = 0;
        const img = element('img');
        img.alt = file.name;
        let zoom = 1;
        const scale = (value) => {
            zoom = Math.min(4, Math.max(1, value));
            img.style.width = (zoom * 100) + '%';
        };
        tools.append(
            button('縮小', () => scale(zoom - 0.5)),
            button('幅に合わせる', () => { scale(1); viewport.scrollLeft = 0; viewport.scrollTop = 0; }),
            button('拡大', () => scale(zoom + 0.5)),
            button('DL', (event) => download(file.id, event.currentTarget)),
            button('閉じる', () => dismiss('image')),
        );
        const status = element('div', 'bowing-status');
        status.setAttribute('aria-live', 'polite');
        dialog.append(tools, status, viewport);
        const item = { opener };
        image = item;
        attachDialog(item, dialog, dialog, file.name, 'image');
        async function load() {
            item.controller = new AbortController();
            status.textContent = '読み込み中…';
            const result = await api().file(file.id, item.controller.signal);
            if (image !== item || suppressed(result)) return;
            if (result.blob) {
                item.url = URL.createObjectURL(result.blob);
                img.src = item.url;
                viewport.append(img);
                status.replaceChildren();
                return;
            }
            status.replaceChildren(element('p', '', api().message(result)), button('再試行', load));
        }
        void load();
    }

    function dispositionName(headers) {
        const value = headers?.get('content-disposition') || '';
        const encoded = value.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
        if (encoded) {
            try { return decodeURIComponent(encoded); } catch { /* Use the fallback name. */ }
        }
        return value.match(/filename="?([^";]+)"?/i)?.[1] || 'ボウイング';
    }

    function saveLink(blob, name) {
        const url = URL.createObjectURL(blob);
        const link = element('a');
        link.href = url;
        link.download = name;
        link.dataset.downloadConfirm = 'off';
        document.body.append(link);
        link.click();
        link.remove();
        // Let the browser start the download before releasing the one-use URL.
        setTimeout(() => URL.revokeObjectURL(url), 0);
    }

    function saveDialog(item, content) {
        if (!item.dialog) {
            const backdrop = element('div', 'sheet-save-backdrop bowing-save');
            item.dialog = element('div', 'sheet-save-dialog');
            backdrop.append(item.dialog);
            attachDialog(item, backdrop, item.dialog, 'ボウイングの保存', 'save');
        }
        const actions = element('div', 'sheet-save-actions bowing-actions');
        actions.append(...content, button('閉じる', () => dismiss('save')));
        item.dialog.replaceChildren(actions);
        actions.querySelector('button')?.focus();
    }

    async function download(id, opener) {
        if (saving || !state().portalAuthVerified) return;
        const desktop = root.portalSheetSave.mode() === 'desktop';
        if (desktop && !root.confirm('ダウンロードしますか？')) return;
        const item = { opener, desktop };
        saving = item;
        async function load() {
            item.controller = new AbortController();
            if (item.dialog) saveDialog(item, [element('p', '', '読み込み中…')]);
            const result = await api().file(id, item.controller.signal, true);
            if (saving !== item) return;
            item.controller = null;
            if (suppressed(result)) {
                dismiss('save', false);
                return;
            }
            if (!result.blob) {
                saveDialog(item, [element('p', '', api().message(result)), button('再試行', load)]);
                return;
            }
            const name = listing?.files.find((file) => String(file.id) === String(id))?.name || dispositionName(result.headers);
            const save = () => saveLink(result.blob, name);
            if (desktop) {
                save();
                dismiss('save');
                return;
            }
            const filename = () => element('p', 'bowing-name', name);
            const fallback = () => saveDialog(item, [filename(), button('ダウンロード', save)]);
            if (!root.portalSheetSave.canShareType(result.blob.type, name)) {
                fallback();
                return;
            }
            const file = new File([result.blob], name, { type: result.blob.type });
            saveDialog(item, [filename(), button('保存先を選ぶ', async (event) => {
                const trigger = event.currentTarget;
                trigger.disabled = true;
                try {
                    await navigator.share({ files: [file] });
                    if (saving === item) dismiss('save');
                } catch (error) {
                    if (saving !== item) return;
                    if (error?.name === 'AbortError') {
                        trigger.disabled = false;
                        trigger.focus();
                        return;
                    }
                    fallback();
                }
            })]);
        }
        await load();
    }

    function showRegistration() {
        if (locked() || !listing?.editable_parts.length || !state().portalAuthVerified) return;
        if (ui.form) {
            ui.form.fields.performance.focus();
            return;
        }
        const form = element('form', 'bowing-form');
        const performanceSelect = element('select', 'form-select');
        const pieceSelect = element('select', 'form-select');
        const partSelect = element('select', 'form-select');
        const heading = element('input', 'form-control');
        heading.maxLength = 100;
        const files = element('input', 'form-control');
        files.type = 'file';
        files.multiple = true;
        files.accept = api().accept;
        const submit = element('button', 'btn btn-primary', '登録する');
        submit.type = 'submit';
        submit.dataset.bowingWrite = '';
        performanceSelect.addEventListener('change', () => {
            storePerformanceSelection('member-bowing', 'bowingRegistration', 'user', performanceSelect.value);
            updateRegistrationPieces(performanceSelect, pieceSelect, '');
        });
        for (const field of [performanceSelect, pieceSelect, partSelect, files]) field.required = true;
        form.append(label('演奏会', performanceSelect), label('曲', pieceSelect), label('パート', partSelect),
            label('見出し（任意）', heading), label('ファイル', files), submit);
        ui.form = { node: form, fields: { performance: performanceSelect, piece: pieceSelect, part: partSelect } };
        syncRegistrationPerformance();
        syncRegistrationParts(filters.part);
        form.addEventListener('submit', (event) => {
            event.preventDefault();
            const perf = performance(performanceSelect.value);
            const part = partSelect.value;
            if (locked() || !state().portalAuthVerified || !editable(part) || !perf
                || !sheetPieceOptions(perf).includes(pieceSelect.value) || !files.files.length) return;
            if (batch.some((row) => row.status !== 'success') && !root.confirm('現在の送信結果を消して、新しい登録を始めますか？')) return;
            const fields = { performance_id: perf.id, performance_title: perf.title, piece: pieceSelect.value, part };
            if (heading.value) fields.heading = heading.value;
            batch = Array.from(files.files, (file) => ({ file, name: file.name, fields, status: 'waiting' }));
            files.value = '';
            void runBatch(batch.slice());
        });
        ui.editor.append(form);
        performanceSelect.focus();
    }

    function updateRegistrationPieces(performanceSelect, pieceSelect, selected) {
        const perf = performance(performanceSelect.value);
        const options = perf ? sheetPieceOptions(perf) : [];
        selectOptions(pieceSelect, options.map((name) => [name, name]), selected, '選択してください');
    }

    function syncRegistrationPerformance() {
        if (!ui?.form || state().currentPortalTab?.tabName !== 'member-bowing') return;
        const form = ui.form;
        const { performance: select, piece } = form.fields;
        const previous = select.value;
        const newOpening = form.opening !== opening();
        const ids = sortedSheetPerformanceIds(state().performances.map((item) => String(item.id)));
        const candidates = ids.map(performance);
        const value = resolvePerformanceSelection('member-bowing', 'bowingRegistration', previous, candidates);
        selectOptions(select, candidates.map((item) => [String(item.id), item.title]), value, '選択してください');
        const selectedPiece = newOpening || value !== previous
            ? (value === filters.performance ? filters.piece : '') : piece.value;
        updateRegistrationPieces(select, piece, selectedPiece);
        form.opening = opening();
    }

    function settlePerformanceSelections() {
        const pending = (field) => {
            const status = performanceSelectionState('member-bowing', field)?.status;
            return !status || status === 'provisional';
        };
        if (pending('bowingFilter') && updateFilterPerformance()) renderList();
        if (pending('bowingRegistration')) syncRegistrationPerformance();
    }

    function syncRegistrationParts(selected) {
        if (!ui.form) return;
        const part = ui.form.fields.part;
        selectOptions(part, listing.editable_parts.map((name) => [name, name]), selected ?? part.value, '選択してください');
        ui.form.node.hidden = listing.editable_parts.length === 0;
    }

    const stateLabels = {
        waiting: '待機中', sending: '送信中', success: '成功', failure: '失敗',
        unknown: '結果を確認できません', unsent: '未送信',
    };

    function updateControls() {
        ui.register.hidden = !listing?.editable_parts.length;
        ui.host.querySelectorAll('[data-bowing-write]').forEach((node) => { node.disabled = locked(); });
    }

    function renderResults() {
        const results = [];
        for (const row of [...batch, change].filter(Boolean)) {
            const title = [row.action, row.name, stateLabels[row.status]].filter(Boolean).join(' — ');
            const item = element('li', '', title);
            if (row.message) item.append(element('p', '', row.message));
            if (row.code === 409) item.append(button('一覧を再読み込み', () => refresh()));
            results.push(item);
        }
        const actions = element('div', 'bowing-actions');
        const unknown = unknownRow();
        if (unknown) {
            const check = button('結果を確認', () => verify(unknown));
            const abandon = button('確認をやめる', () => abandonOperation(unknown));
            check.disabled = abandon.disabled = busy;
            actions.append(check, abandon);
        }
        const failures = batch.filter((row) => row.status === 'failure' && !row.oversized);
        const remaining = batch.filter((row) => row.status === 'unsent');
        if (failures.length) {
            const retry = button('失敗したものを再実行', () => runBatch(failures, true));
            retry.disabled = locked();
            actions.append(retry, element('p', '', '再実行したファイルは一覧の最後に入ります'));
        }
        if (remaining.length) {
            const send = button('残りを送信', () => runBatch(remaining));
            send.disabled = locked();
            actions.append(send);
        }
        const list = element('ul');
        list.append(...results);
        ui.results.replaceChildren();
        if (results.length) ui.results.append(list, actions);
        updateControls();
    }

    function oversized(row) {
        if (!row.file || row.file.size <= api().sizeLimit) return false;
        row.oversized = true;
        recordResult(row, { state: 'failure', status: 413, message: api().message({ status: 413 }) });
        return true;
    }

    function recordResult(row, result) {
        row.status = result.state === 'login' ? 'unsent' : result.state;
        row.message = result.message;
        row.code = result.status;
        if (result.state === 'success') {
            row.op = null;
            row.file = null;
            row.fields = null;
        }
    }

    async function runBatch(rows, retry = false) {
        if (locked() || !state().portalAuthVerified) return;
        busy = true;
        const token = generation;
        let success = false;
        let forbidden = false;
        for (const row of rows) {
            if (oversized(row)) continue;
            if (retry || !row.op) row.op = api().operation('POST', row.fields, { file: row.file });
            row.status = 'sending';
            row.message = '';
            renderResults();
            const result = await api().submit(row.op, lifetime.signal);
            if (token !== generation) return;
            if (result.state === 'discard') {
                reset();
                return;
            }
            recordResult(row, result);
            success ||= result.state === 'success';
            forbidden ||= result.status === 403;
            if (result.state === 'unknown' || result.state === 'login') break;
        }
        batch.filter((row) => row.status === 'waiting').forEach((row) => { row.status = 'unsent'; });
        busy = false;
        renderResults();
        if (success) void api().notify(lifetime.signal);
        if (success || forbidden) void refresh(success);
    }

    async function startChange(file, replacement) {
        if (locked() || !state().portalAuthVerified) return;
        if (replacement ? !editable(file.part) : file.can_delete !== true) return;
        const row = { file: replacement, name: file.name, action: replacement ? '差し替え' : '削除' };
        if (oversized(row)) {
            change = row;
            renderResults();
            return;
        }
        if (!root.confirm('「' + file.name + '」を' + row.action + 'しますか？')) return;
        row.op = api().operation(replacement ? 'PUT' : 'DELETE', { expected_revision: file.revision },
            { id: file.id, file: replacement });
        change = row;
        await sendChange(row, false);
    }

    async function verify(row) {
        if (busy || unknownRow() !== row || !state().portalAuthVerified) return;
        await sendChange(row, true);
    }

    async function sendChange(row, checking) {
        busy = true;
        const token = generation;
        const isDeletion = row.op.method === 'DELETE';
        row.status = 'sending';
        row.message = '';
        renderResults();
        let result = await api()[checking ? 'reconcile' : 'submit'](row.op, lifetime.signal);
        if (token !== generation) return;
        if (result.state === 'discard') {
            reset();
            return;
        }
        if (result.state === 'login') result = { ...result, state: 'failure' };
        recordResult(row, result);
        if (row === change && row.status === 'failure') {
            row.op = null;
            row.file = null;
        }
        busy = false;
        renderResults();
        if (result.state === 'success' && !isDeletion) void api().notify(lifetime.signal);
        if (result.state === 'success' || result.status === 403) void refresh(result.state === 'success');
    }

    function abandonOperation(row) {
        if (busy || unknownRow() !== row) return;
        if (!root.confirm('登録や変更が完了している可能性があります。一覧を確認してからやり直してください')) return;
        if (row === change) change = null;
        else batch = batch.filter((item) => item !== row);
        renderResults();
        void refresh();
    }

    function leave() {
        if (saving?.desktop && saving.controller) {
            detachDialog(saving);
        } else {
            dismiss('save', false);
        }
        dismiss('image', false);
    }

    function reset() {
        delete state().bowingNotificationFilters;
        generation += 1;
        listSequence += 1;
        lifetime.abort();
        lifetime = new AbortController();
        listRequest?.abort();
        listRequest = null;
        dismiss('save', false);
        dismiss('image', false);
        stopObserving();
        for (const controller of pendingThumbnails.values()) controller.abort();
        pendingThumbnails.clear();
        activeThumbnails = 0;
        for (const url of thumbnails.values()) URL.revokeObjectURL(url);
        thumbnails.clear();
        listing = null;
        listedOpening = undefined;
        completedUpdatePending = false;
        filters = blankFilters();
        expandFromNotification = false;
        expanded.clear();
        batch = [];
        change = null;
        busy = false;
        ui = null;
        byId('memberBowingInfo')?.replaceChildren();
        if (state().sheetViewerContext?.kind === 'bowing') {
            clearSheetViewer();
            const title = byId('sheetViewerTitle');
            if (title) title.textContent = '楽譜表示';
        }
    }

    root.PortalBowings = { open, leave, reset, download, sortParts, groupByHeading, settlePerformanceSelections };
})(window);
