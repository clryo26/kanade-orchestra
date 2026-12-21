const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(sandbox, file) {
    const filename = path.resolve(__dirname, '../../src/static/js/modules', file);
    vm.runInContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
}

function deferred() {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
}

function raw(status, body) {
    const response = new Response(body, { status });
    return { response, status, headers: response.headers };
}

const json = (status, data) => raw(status, JSON.stringify(data));

function stalledBody(status = 200) {
    const started = deferred();
    const cancel = vi.fn();
    return {
        reply: raw(status, new ReadableStream({
            pull(controller) {
                controller.enqueue(new Uint8Array([123]));
                started.resolve();
                return new Promise(() => {});
            },
            cancel,
        }, { highWaterMark: 0 })),
        started: started.promise,
        cancel,
    };
}

function node(tag) {
    return {
        tag, children: [], dataset: {}, handlers: {}, textContent: '', value: '',
        append(...children) {
            for (const child of children) {
                const item = typeof child === 'string' ? { ...node('#text'), textContent: child } : child;
                item.parent = this;
                this.children.push(item);
            }
        },
        replaceChildren(...children) {
            this.children = [];
            this.textContent = '';
            this.append(...children);
            if (this.tag === 'select') this.value = children[0]?.value ?? '';
        },
        get options() { return this.children; },
        contains(target) { return descendants(this).includes(target); },
        addEventListener(type, handler) { this.handlers[type] = handler; },
        dispatch(type) { return this.handlers[type]?.({ preventDefault() {}, currentTarget: this }); },
        setAttribute: vi.fn(),
        focus: vi.fn(),
        querySelectorAll(selector) {
            if (selector !== '[data-bowing-write]') throw new Error(selector);
            return descendants(this).filter((item) => Object.hasOwn(item.dataset, 'bowingWrite'));
        },
    };
}

function descendants(root) {
    return root.children.flatMap((child) => [child, ...descendants(child)]);
}

function harness() {
    const appState = { portalAuthVerified: true, currentUserPart: 'Violin', performances: [{ id: 1, title: '定期演奏会' }] };
    const host = node('div');
    const app = { appState, today: () => '2026-12-21', getById: (id) => id === 'memberBowingInfo' ? host : null };
    let key = 0;
    const sheet = {
        accountKey: vi.fn(() => 'member-A'),
        newOperationId: vi.fn(() => 'operation-' + ++key),
        call: vi.fn(),
    };
    const sandbox = vm.createContext({
        AbortController, Blob, FormData, URL, setTimeout, clearTimeout, appState,
        document: { createElement: node, getElementById: app.getById },
        sortedSheetPerformanceIds: (ids) => ids,
        sheetPieceOptions: () => ['交響曲'],
        window: { portalRuntimeContext: app, portalSheetApi: sheet, confirm: vi.fn(() => true) },
    });
    load(sandbox, 'common_helpers/pure.js');
    load(sandbox, 'bowings/api.js');
    load(sandbox, 'bowings/view.js');
    return {
        sandbox, appState, host, sheet, api: sandbox.window.portalBowingApi, view: sandbox.window.PortalBowings,
        find: (tag, title) => descendants(host).find((item) => item.tag === tag && item.textContent === title),
    };
}

const parts = ['Cello', '2nd Violin', 'Viola', '1st Violin'];
const row = { id: 7, revision: 3, part: '1st Violin', piece: '交響曲', performance_id: 1,
    performance_title: '定期演奏会', sort_order: 0, name: '奏法.pdf', kind: 'pdf', can_delete: true, is_new: false };
const listing = (editableParts = ['1st Violin'], files = [row]) => json(200, { files, parts, editable_parts: editableParts });
const file = (name) => new File(['fixture'], name, { type: 'application/pdf' });
const hasClass = (item, className) => item?.className?.split(/\s+/).includes(className);
const keyOf = (options) => options.headers?.['Idempotency-Key'];

afterEach(() => vi.useRealTimers());

test.each([
    [['1st Violin', '2nd Violin'], 'Violin'],
    [[], ' Ｖｉｏ\u200bｌｉｎ '],
])('lists API parts with the two Violin options first (editable: %j)', async (editableParts, currentPart) => {
    const h = harness();
    h.appState.currentUserPart = currentPart;
    h.sheet.call.mockResolvedValueOnce(listing(editableParts));
    await h.view.open();
    const partSelect = descendants(h.host).filter((item) => item.tag === 'select')[2];
    expect(partSelect.options.map((option) => option.textContent)).toEqual(['すべて', '2nd Violin', '1st Violin', 'Cello', 'Viola']);
});

test.each([
    [[[0, 1, 'A'], [1, 2, 'B'], [2, 3, 'A']], [['A', [1, 3]], ['B', [2]]]],
    [[[0, 1, null], [1, 2, 'A'], [2, 3, '']], [['', [1, 3]], ['A', [2]]]],
    [[[0, 5, 'B'], [0, 4, 'A'], [1, 6, 'B']], [['A', [4]], ['B', [5, 6]]]],
])('groups headings by the first numeric sort_order/id pair: %j', (input, expected) => {
    const { view } = harness();
    const groups = view.groupByHeading(input.map(([sort_order, id, heading]) => ({ sort_order, id, heading })));
    expect(groups.map(({ heading, files }) => [heading, files.map(({ id }) => id)])).toEqual(expected);
});

test.each([
    ['一般', ['1st Violin'], false, 1, 0],
    ['一般', [], true, 0, 1],
    ['エキストラ', [], false, 0, 0],
    ['管理者', [], true, 0, 1],
])('uses independent replace and delete permissions for %s (%j)', async (permission, editableParts, canDelete,
    replaceCount, deleteCount) => {
    const h = harness();
    h.appState.currentUserPermission = permission;
    h.sheet.call.mockResolvedValueOnce(listing(editableParts, [{ ...row, can_delete: canDelete }]));
    await h.view.open();
    expect(h.find('button', 'ボウイングを登録').hidden).toBe(!replaceCount);
    for (const [action, count] of [['差し替え', replaceCount], ['削除', deleteCount]]) {
        expect(descendants(h.host).filter((item) => item.tag === 'button' && item.textContent === action))
            .toHaveLength(count);
    }
});

test('renders image tiles before PDF rows and limits PDF write controls to editable parts', async () => {
    const h = harness();
    const editablePdf = { ...row, heading: 'A' };
    const image = { ...editablePdf, id: 8, kind: 'image', name: '奏法.webp', sort_order: 1 };
    const readOnlyPdf = { ...row, id: 9, can_delete: false, part: '2nd Violin', name: '第2パート.pdf' };
    h.sheet.call.mockResolvedValueOnce(listing(['1st Violin'], [editablePdf, image, readOnlyPdf]));
    await h.view.open();

    const nodes = descendants(h.host);
    const pdfRows = nodes.filter((item) => hasClass(item, 'list-group-item'));
    expect(pdfRows).toHaveLength(2);
    for (const [pdf, buttons] of [
        [editablePdf, ['表示', 'DL', '差し替え', '削除']],
        [readOnlyPdf, ['表示', 'DL']],
    ]) {
        const matchingRows = pdfRows.filter((item) => item.children.some((child) => child.textContent === pdf.name));
        expect(matchingRows).toHaveLength(1);
        expect(descendants(matchingRows[0]).filter((item) => item.tag === 'button').map((item) => item.textContent))
            .toEqual(buttons);
    }
    expect(nodes.some((item) => item.textContent === 'PDF')).toBe(false);

    const part = h.find('summary', '1st Violin').parent;
    const headingIndex = part.children.indexOf(h.find('h5', editablePdf.heading));
    expect(headingIndex).toBeGreaterThanOrEqual(0);
    const [grid, pdfList] = part.children.slice(headingIndex + 1);
    expect(hasClass(grid, 'bowing-grid')).toBe(true);
    expect(hasClass(pdfList, 'list-group')).toBe(true);
    expect(pdfList.children.map((item) => item.children[0].textContent)).toEqual([editablePdf.name]);
    const tiles = nodes.filter((item) => hasClass(item, 'bowing-file'));
    expect(tiles).toHaveLength(1);
    expect(grid.children).toContain(tiles[0]);
    expect(descendants(tiles[0]).some((item) => item.textContent === image.name)).toBe(true);
    expect(descendants(tiles[0]).some((item) => hasClass(item, 'bowing-thumbnail'))).toBe(true);
});

test.each([
    [403, 'Part is read-only', 'このパートのボウイングは変更できません。自分のパートだけ変更できます。'],
    [403, 'Registered member required', '団員の登録を確認できないため、利用できません。'],
    [413, 'Image exceeds 60 megapixels', '画像が大きすぎます（6000万画素まで）。'],
    [413, 'Too large', 'ファイルが大きすぎます。1件30MBまでです。'],
    [415, 'Unreadable PDF', 'PDFとして読み取れません。ファイルを確認してください。'],
    [422, 'Unreadable image', '画像として読み取れません。写真またはPDFを選んでください。'],
    [422, 'Empty file', 'ファイルの中身が空です。'],
    [422, 'Invalid fields', '入力内容を確認してください。'],
    [503, 'Image converter busy', '画像の変換が混み合っています。少し待ってから再試行してください。'],
    [503, 'Internal storage', 'サーバーで処理できませんでした。少し待ってから再試行してください。'],
])('maps %i %s to Japanese', (status, detail, expected) => {
    expect(harness().api.message({ status, data: { detail, cleanup: 'internal' } })).toBe(expected);
});

test.each([404, 202])('resends unchanged content under the same key after status %i', async (status) => {
    const { sheet, api } = harness();
    const fields = { part: '1st Violin', heading: '固定' };
    const op = api.operation('PUT', fields, { id: 7, file: file('奏法.pdf') });
    fields.heading = '変更後';
    sheet.call.mockResolvedValueOnce(json(503, {})).mockResolvedValueOnce(json(status, {}))
        .mockResolvedValueOnce(json(200, { operation_id: op.key }));

    expect(await api.submit(op)).toMatchObject({ state: 'unknown' });
    expect(await api.reconcile(op)).toMatchObject({ state: 'success' });
    expect(sheet.call.mock.calls.map(([url]) => url)).toEqual([
        '/api/bowings/7', '/api/bowings/operations/' + op.key, '/api/bowings/7',
    ]);
    for (const index of [0, 2]) {
        const options = sheet.call.mock.calls[index][1];
        expect(keyOf(options)).toBe(op.key);
        expect([...options.body.keys()]).toEqual(['part', 'heading', 'file']);
        expect(options.body.get('heading')).toBe('固定');
        expect(options.body.get('file').name).toBe('奏法.pdf');
        expect(await options.body.get('file').text()).toBe('fixture');
    }
});

test('retains an uncertain operation when resend is forbidden until recorded rejection', async () => {
    const { sheet, api } = harness();
    const op = api.operation('DELETE', { expected_revision: 3 }, { id: 7 });
    sheet.call.mockResolvedValueOnce(json(503, {})).mockResolvedValueOnce(json(202, {}))
        .mockResolvedValueOnce(json(403, { detail: 'Part is read-only' })).mockResolvedValueOnce(json(404, {}))
        .mockResolvedValueOnce(json(200, { state: 'rejected', result_status: '403' }))
        .mockResolvedValueOnce(json(200, { state: 'rejected', result_status: 403, result_body: { detail: 'Part is read-only' } }));
    expect(await api.submit(op)).toMatchObject({ state: 'unknown' });
    expect(await api.reconcile(op)).toMatchObject({ state: 'unknown', status: 403, message: expect.stringContaining('自分のパート') });
    expect(await api.reconcile(op)).toMatchObject({ state: 'unknown' });
    expect(await api.reconcile(op)).toMatchObject({ state: 'failure', status: 403, message: expect.stringContaining('自分のパート') });
    expect(sheet.call.mock.calls.map(([, options]) => keyOf(options))).toEqual([op.key, undefined, op.key, undefined, undefined, undefined]);
    expect(sheet.call.mock.calls.filter(([, options]) => options.method === 'DELETE').map(([, options]) => options.json))
        .toEqual([{ expected_revision: 3 }, { expected_revision: 3 }]);
});

test('polls a 202 at intervals at most five times and checks success without resending', async () => {
    vi.useFakeTimers();
    const { sheet, api } = harness();
    const op = api.operation('DELETE', { expected_revision: 3 }, { id: 7 });
    sheet.call.mockImplementation(() => json(202, {}));
    const pending = api.submit(op);
    await vi.advanceTimersByTimeAsync(0);
    expect(sheet.call).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10000);
    expect(await pending).toMatchObject({ state: 'unknown' });
    expect(sheet.call).toHaveBeenCalledTimes(6);
    sheet.call.mockResolvedValueOnce(json(200, { state: 'succeeded' }));
    expect(await api.reconcile(op)).toMatchObject({ state: 'success' });
    expect(sheet.call.mock.calls.slice(1).map(([url]) => url)).toEqual(Array(6).fill('/api/bowings/operations/' + op.key));
});

test.each(['broken JSON', 'mismatched key', 'stalled body'])('keeps the key on a 200 with %s', async (mode) => {
    vi.useFakeTimers();
    const { sheet, api } = harness();
    const op = api.operation('POST', { part: '1st Violin' }, { file: file('奏法.pdf') });
    const respond = (payload) => mode === 'broken JSON' ? raw(200, '{') : json(200, payload);
    const submitBody = mode === 'stalled body' ? stalledBody() : null;
    const checkBody = mode === 'stalled body' ? stalledBody() : null;
    sheet.call.mockResolvedValueOnce(submitBody?.reply ?? respond({ operation_id: 'foreign' }))
        .mockResolvedValueOnce(checkBody?.reply ?? respond({ state: 'invalid' }))
        .mockResolvedValueOnce(json(200, { state: 'succeeded' }));
    const submit = api.submit(op);
    if (submitBody) {
        await submitBody.started;
        await vi.advanceTimersByTimeAsync(120000);
        expect(submitBody.cancel).toHaveBeenCalledOnce();
    }
    expect(await submit).toMatchObject({ state: 'unknown' });
    const check = api.reconcile(op);
    if (checkBody) {
        await checkBody.started;
        await vi.advanceTimersByTimeAsync(30000);
        expect(checkBody.cancel).toHaveBeenCalledOnce();
    }
    expect(await check).toMatchObject({ state: 'unknown' });
    expect(await api.reconcile(op)).toMatchObject({ state: 'success' });
    expect(sheet.call.mock.calls.map(([url]) => url)).toEqual([
        '/api/bowings', '/api/bowings/operations/' + op.key, '/api/bowings/operations/' + op.key,
    ]);
});

test.each([
    ['/api/bowings/7/thumbnail', 30000, (api) => api.thumbnail(7)],
    ['/api/bowings/7/file?download=1', 120000, (api) => api.file(7, undefined, true)],
])('cancels a stalled body and allows retry on %s', async (url, timeout, invoke) => {
    vi.useFakeTimers();
    const { sheet, api } = harness();
    const { reply, started, cancel } = stalledBody();
    sheet.call.mockResolvedValueOnce(reply).mockResolvedValueOnce(raw(200, 'image bytes'));
    const pending = invoke(api);
    await started;
    await vi.advanceTimersByTimeAsync(timeout - 1);
    expect(cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ kind: 'timeout', status: 200 });
    expect(cancel).toHaveBeenCalledOnce();
    expect((await invoke(api)).blob.size).toBe(11);
    expect(sheet.call.mock.calls.map(([path, options]) => [path, options.raw])).toEqual([[url, true], [url, true]]);
});

test.each(['503', 'network'])('retries an initial list failure (%s)', async (kind) => {
    const h = harness();
    if (kind === '503') h.sheet.call.mockResolvedValueOnce(json(503, { detail: 'Internal storage' }));
    else h.sheet.call.mockRejectedValueOnce(new Error('offline'));
    h.sheet.call.mockResolvedValueOnce(listing());
    await h.view.open();
    const message = kind === '503' ? 'サーバーで処理できませんでした。少し待ってから再試行してください。' : '通信できませんでした。';
    expect(h.find('p', message)).toBeDefined();
    expect(h.find('button', 'ボウイングを登録').hidden).toBe(true);
    await h.find('button', '再試行').dispatch('click');
    expect(h.find('button', 'ボウイングを登録').hidden).toBe(false);
    expect(h.sheet.call.mock.calls.map(([url]) => url)).toEqual(['/api/bowings', '/api/bowings']);
});

test.each(['PUT', 'DELETE'])('a %s conflict asks for a list reload without retrying the write', async (method) => {
    const h = harness();
    const writes = mockWrites(h, () => json(409, { detail: 'Revision changed' }));
    await h.view.open();
    if (method === 'PUT') {
        const input = descendants(h.host).find((item) => item.type === 'file');
        input.files = [file('replace.pdf')];
        input.dispatch('change');
    } else {
        h.find('button', '削除').dispatch('click');
    }
    await vi.waitFor(() => expect(h.find('button', '一覧を再読み込み')).toBeDefined());
    expect(h.find('p', 'ほかの人が先に更新しました。一覧を再読み込みして、内容を確認してからやり直してください。')).toBeDefined();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ method, url: '/api/bowings/7', key: expect.any(String) });
    if (method === 'PUT') expect(writes[0].fields.get('expected_revision')).toBe('3');
    else expect(writes[0].data).toEqual({ expected_revision: 3 });
    expect(h.sheet.call).toHaveBeenCalledTimes(2);
    await h.find('button', '一覧を再読み込み').dispatch('click');
    expect(h.sheet.call).toHaveBeenLastCalledWith('/api/bowings', expect.objectContaining({ raw: true }));
    expect(writes).toHaveLength(1);
});

function prepareRegistration(h, ...files) {
    h.find('button', 'ボウイングを登録').dispatch('click');
    const form = descendants(h.host).find((item) => item.tag === 'form');
    const [concert, piece, part] = descendants(form).filter((item) => item.tag === 'select');
    concert.value = '1';
    concert.dispatch('change');
    piece.value = '交響曲';
    part.value = '1st Violin';
    const input = descendants(form).find((item) => item.type === 'file');
    input.files = files;
    return { form, input };
}

function mockWrites(h, handler, notify = () => json(202, {})) {
    const writes = [];
    h.sheet.call.mockImplementation(async (url, options) => {
        if (url === '/api/bowings/notifications') return notify(options);
        if (options.method) {
            const write = { key: keyOf(options), method: options.method, url, data: options.json,
                fields: options.body, name: options.body?.get('file')?.name };
            writes.push(write);
            return handler(write);
        }
        if (url === '/api/bowings') return listing();
        if (url.includes('/operations/')) return json(200, { state: 'succeeded' });
        throw new Error('Unexpected request ' + url);
    });
    return writes;
}

const resultFor = (h, name) => descendants(h.host).find((item) => item.tag === 'li' && item.textContent.includes(name));

test('403 refreshes edit access while preserving the Japanese rejection reason', async () => {
    const h = harness();
    const writes = mockWrites(h, () => json(403, { detail: 'Deletion not permitted' }));
    await h.view.open();
    const respond = h.sheet.call.getMockImplementation();
    h.sheet.call.mockImplementation((url, options) =>
        options.method ? respond(url, options) : Promise.resolve(listing([], [{ ...row, can_delete: false }])));
    h.find('button', '削除').dispatch('click');
    await vi.waitFor(() => expect(h.find('button', 'ボウイングを登録').hidden).toBe(true));
    expect(writes).toHaveLength(1);
    expect(resultFor(h, row.name).children[0].textContent).toContain('登録した本人か管理者だけです。');
    expect(h.find('button', '削除')).toBeUndefined();
});

test('a failed refresh after success retries only the list', async () => {
    const h = harness();
    const writes = mockWrites(h, ({ key }) => json(200, { operation_id: key }));
    await h.view.open();
    const respond = h.sheet.call.getMockImplementation();
    h.sheet.call.mockImplementationOnce(respond).mockResolvedValueOnce(json(503, {}));
    h.find('button', '削除').dispatch('click');
    await vi.waitFor(() => expect(h.find('p', '操作は完了しました。一覧を更新できませんでした')).toBeDefined());
    expect(resultFor(h, row.name).textContent).toContain('成功');
    await h.find('button', '再試行').dispatch('click');
    expect(h.find('p', '操作は完了しました。一覧を更新できませんでした')).toBeUndefined();
    expect(writes).toHaveLength(1);
    expect(notificationCalls(h)).toHaveLength(0);
});

const notificationCalls = (h) => h.sheet.call.mock.calls.filter(([url]) => url === '/api/bowings/notifications');

test('mixed batch retries only the selected outcome, in original order and with the right key', async () => {
    const h = harness();
    const first = deferred();
    const writes = mockWrites(h, (write) => {
        if (writes.length === 1) return first.promise;
        if (writes.length <= 3) return json(422, { detail: 'Empty file' });
        if (writes.length === 4) return json(503, {});
        return json(200, { operation_id: write.key });
    });
    await h.view.open();
    const names = ['good.pdf', 'failure-a.pdf', 'failure-b.pdf', 'unknown.pdf', 'unsent-a.pdf', 'unsent-b.pdf'];
    const { form } = prepareRegistration(h, ...names.map(file));
    form.dispatch('submit');
    form.dispatch('submit');
    h.find('button', '削除').dispatch('click');
    expect(writes.map(({ name }) => name)).toEqual(['good.pdf']);
    expect(h.find('button', 'ボウイングを登録').disabled).toBe(true);
    expect(h.find('button', '削除').disabled).toBe(true);
    first.resolve(json(200, { operation_id: writes[0].key }));
    await vi.waitFor(() => expect(h.find('button', '結果を確認')).toBeDefined());
    const states = ['成功', '失敗', '失敗', '結果を確認できません', '未送信', '未送信'];
    names.forEach((name, index) => expect(resultFor(h, name).textContent).toContain(states[index]));
    expect(h.find('button', '失敗したものを再実行').disabled).toBe(true);
    expect(h.find('button', '残りを送信').disabled).toBe(true);

    h.find('button', '結果を確認').dispatch('click');
    await vi.waitFor(() => expect(resultFor(h, 'unknown.pdf').textContent).toContain('成功'));
    expect(h.sheet.call.mock.calls.some(([url]) => url === '/api/bowings/operations/' + writes[3].key)).toBe(true);
    expect(notificationCalls(h)).toHaveLength(2);
    expect(writes.map(({ name }) => name)).toEqual(names.slice(0, 4));
    expect(h.find('button', '失敗したものを再実行').disabled).toBe(false);
    h.find('button', '失敗したものを再実行').dispatch('click');
    await vi.waitFor(() => expect(resultFor(h, 'failure-b.pdf').textContent).toContain('成功'));
    h.find('button', '残りを送信').dispatch('click');
    await vi.waitFor(() => expect(resultFor(h, 'unsent-b.pdf').textContent).toContain('成功'));
    expect(writes.map(({ name }) => name)).toEqual([...names.slice(0, 4), ...names.slice(1, 3), ...names.slice(4)]);
    expect(new Set(writes.map(({ key }) => key)).size).toBe(8);
    expect(writes.every(({ fields }) => !fields.has('sort_order'))).toBe(true);
});

test('unresolved resend locks new writes until abandon is confirmed', async () => {
    const h = harness();
    const writes = mockWrites(h, ({ key }) => writes.length === 1 ? json(503, {})
        : writes.length <= 3 ? json(403, { detail: 'Part is read-only' }) : json(200, { operation_id: key }));
    const respond = h.sheet.call.getMockImplementation();
    h.sheet.call.mockImplementation((url, options) =>
        url.includes('/operations/') ? Promise.resolve(json(202, {})) : respond(url, options));
    await h.view.open();
    const { form, input } = prepareRegistration(h, file('unknown.pdf'), file('unsent.pdf'));
    form.dispatch('submit');
    await vi.waitFor(() => expect(h.find('button', '結果を確認')).toBeDefined());
    for (let attempt = 0; attempt < 2; attempt += 1) {
        h.find('button', '結果を確認').dispatch('click');
        await vi.waitFor(() => expect(h.find('button', '結果を確認')?.disabled).toBe(false));
        expect(resultFor(h, 'unknown.pdf').textContent).toContain('結果を確認できません');
    }
    expect(writes.map(({ key }) => key)).toEqual(Array(3).fill(writes[0].key));
    input.files = [file('new.pdf')];
    h.find('button', 'ボウイングを登録').dispatch('click');
    form.dispatch('submit');
    h.find('button', '削除').dispatch('click');
    expect(writes).toHaveLength(3);
    h.sandbox.window.confirm.mockReturnValueOnce(false);
    h.find('button', '確認をやめる').dispatch('click');
    expect(h.find('button', '結果を確認')).toBeDefined();
    h.find('button', '確認をやめる').dispatch('click');
    expect(resultFor(h, 'unsent.pdf').textContent).toContain('未送信');
    expect(h.find('button', 'ボウイングを登録').disabled).toBe(false);
    form.dispatch('submit');
    await vi.waitFor(() => expect(resultFor(h, 'new.pdf').textContent).toContain('成功'));
    expect(writes.map(({ name }) => name)).toEqual(['unknown.pdf', 'unknown.pdf', 'unknown.pdf', 'new.pdf']);
    expect(writes[3].key).not.toBe(writes[0].key);
});

test('sends exactly 30 MiB and rejects a file one byte larger locally', async () => {
    const h = harness();
    const writes = mockWrites(h, ({ key }) => json(200, { operation_id: key }));
    await h.view.open();
    const limit = 30 * 1024 * 1024;
    const buffers = new Uint8Array(limit + 1);
    const exact = new File([buffers.subarray(0, limit)], 'exact.pdf');
    const oversized = new File([buffers], 'oversized.pdf');
    const { form, input } = prepareRegistration(h, exact, oversized);
    expect(input.accept.split(',')).toEqual([
        'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/gif', 'image/bmp', 'image/tiff',
        '.heic', '.heif', '.tif', '.tiff', 'application/pdf', '.pdf',
    ]);
    form.dispatch('submit');
    await vi.waitFor(() => expect(resultFor(h, 'oversized.pdf')?.textContent).toContain('失敗'));
    expect(resultFor(h, 'oversized.pdf').children[0].textContent).toContain('30MB');
    expect(writes).toHaveLength(1);
    expect(writes[0].fields.get('file').size).toBe(limit);
});

test('reset cancels a registration body, clears UI and prevents the next queued file', async () => {
    const h = harness();
    const pending = stalledBody();
    const writes = mockWrites(h, () => pending.reply);
    await h.view.open();
    const { form } = prepareRegistration(h, file('old.pdf'), file('never.pdf'));
    form.dispatch('submit');
    await pending.started;
    h.sheet.accountKey.mockReturnValue('member-B');
    h.view.reset();
    expect(h.host.children).toEqual([]);
    expect(pending.cancel).toHaveBeenCalledOnce();
    h.sheet.call.mockResolvedValueOnce(listing([], []));
    await h.view.open();
    expect(h.find('button', 'ボウイングを登録').hidden).toBe(true);
    expect(resultFor(h, 'old.pdf')).toBeUndefined();
    expect(writes.map(({ name }) => name)).toEqual(['old.pdf']);
});

test('account reset cancels an already confirmed desktop download', async () => {
    const h = harness();
    h.sandbox.window.portalSheetSave = { mode: () => 'desktop' };
    const pending = stalledBody();
    h.sheet.call.mockResolvedValueOnce(pending.reply);
    const download = h.view.download(7);
    await pending.started;
    h.view.reset();
    await download;
    expect(h.sandbox.window.confirm).toHaveBeenCalledWith('ダウンロードしますか？');
    expect(pending.cancel).toHaveBeenCalledOnce();
    expect(h.sheet.call).toHaveBeenCalledOnce();
});

test('an account change after headers discards the old response even if its body completes', async () => {
    const h = harness();
    const gate = deferred();
    const started = deferred();
    const body = new ReadableStream({
        async pull(controller) {
            started.resolve();
            await gate.promise;
            controller.enqueue(new TextEncoder().encode(JSON.stringify({ files: [row], parts, editable_parts: parts })));
            controller.close();
        },
    });
    h.sheet.call.mockResolvedValueOnce(raw(200, body));
    const old = h.view.open();
    await started.promise;
    h.sheet.accountKey.mockReturnValue('member-B');
    gate.resolve();
    await old;
    expect(descendants(h.host).some((item) => item.textContent === row.name)).toBe(false);
    expect(h.find('button', 'ボウイングを登録').hidden).toBe(true);
});

function routeHarness() {
    const h = harness();
    const { sandbox } = h;
    const { window, document } = sandbox;
    const panel = { querySelector: () => null, querySelectorAll: () => [] };
    const getById = window.portalRuntimeContext.getById;
    window.portalRuntimeContext.getById = (id) => id === 'memberPanel' ? panel : getById(id);
    window.scrollTo = vi.fn();
    window.history = { replaceState: vi.fn(), pushState: vi.fn() };
    Object.assign(sandbox, {
        localStorage: { setItem: vi.fn(), getItem: () => null },
        updateManagerNavigationVisibility: vi.fn(),
        ensureDeferredTabDataLoaded: vi.fn(),
        renderPartInfoView: vi.fn(),
    });
    const scripts = [];
    document.head = { appendChild: (script) => scripts.push(script) };
    document.querySelector = (selector) => scripts.find((script) => !script.removed && selector.includes(script.src.split('?')[0])) ?? null;
    document.createElement = (tag) => Object.assign(node(tag), {
        remove() { this.removed = true; },
    });
    load(sandbox, 'navigation/helpers.js');
    load(sandbox, 'navigation/routes.js');
    return { ...h, scripts };
}

test('removes a failed lazy script and clicking retry loads it again in sheet/API/view order', async () => {
    const h = routeHarness();
    h.sandbox.memberFeatureScripts.sheet = ['/static/sheet.js'];
    h.sheet.call.mockResolvedValueOnce(listing());
    const opening = h.sandbox.switchTab('memberPanel', 'member-bowing');
    await vi.waitFor(() => expect(h.scripts).toHaveLength(1));
    h.scripts[0].dispatch('load');
    await vi.waitFor(() => expect(h.scripts).toHaveLength(2));
    h.scripts[1].dispatch('error');
    await opening;
    expect(h.scripts[1].removed).toBe(true);
    expect(h.find('p', 'ボウイング画面を読み込めませんでした')).toBeDefined();
    expect(h.sheet.call).not.toHaveBeenCalled();
    const retry = h.find('button', '再試行').dispatch('click');
    await vi.waitFor(() => expect(h.scripts).toHaveLength(3));
    expect(h.scripts[2].src).toBe(h.scripts[1].src);
    h.scripts[2].dispatch('load');
    await vi.waitFor(() => expect(h.scripts).toHaveLength(4));
    expect(h.scripts.map(({ src }) => src.split('?')[0])).toEqual([
        '/static/sheet.js', '/static/js/modules/bowings/api.js',
        '/static/js/modules/bowings/api.js', '/static/js/modules/bowings/view.js',
    ]);
    h.scripts[3].dispatch('load');
    await retry;
    expect(h.sheet.call).toHaveBeenCalledOnce();
});

test.each([
    ['screen', 'load'], ['account', 'load'], ['screen', 'error'], ['account', 'error'],
])('ignores stale lazy script completion after %s changes (%s)', async (change, event) => {
    const h = routeHarness();
    h.sandbox.memberFeatureScripts.sheet = [];
    const opening = h.sandbox.switchTab('memberPanel', 'member-bowing');
    await vi.waitFor(() => expect(h.scripts).toHaveLength(1));
    if (change === 'screen') await h.sandbox.switchTab('memberPanel', 'member-part-info');
    else h.appState.portalAuthTransition = 1;
    h.scripts[0].dispatch(event);
    if (event === 'load') {
        await vi.waitFor(() => expect(h.scripts).toHaveLength(2));
        h.scripts[1].dispatch('load');
    }
    await opening;
    expect(h.sheet.call).not.toHaveBeenCalled();
    expect(h.host.children).toEqual([]);
});

test.each([
    [true, 'member-bowing'], [undefined, 'member-sheet-viewer'],
])('restores a viewer history entry with bowing marker %s without adding history', async (marker, tab) => {
    const h = routeHarness();
    h.sandbox.memberFeatureScripts.sheet = [];
    h.sandbox.memberFeatureScripts.bowing = [];
    h.sheet.call.mockResolvedValueOnce(listing());
    await h.sandbox.restorePortalHistoryState({
        portalNavigation: true, panelId: 'memberPanel', tabName: 'member-sheet-viewer', bowingViewer: marker,
    });
    expect(h.appState.currentMemberTab).toBe(tab);
    expect(h.sheet.call).toHaveBeenCalledTimes(marker ? 1 : 0);
    expect(h.sandbox.window.history.pushState).not.toHaveBeenCalled();
    expect(h.sandbox.window.history.replaceState).not.toHaveBeenCalled();
});


test('shows the NEW badge inside image and PDF filenames', async () => {
    const h = harness();
    const image = { ...row, id: 8, kind: 'image', name: 'new.webp', is_new: true };
    const old = { ...row, id: 9, name: 'old.pdf' };
    h.sheet.call.mockImplementation(async (url) =>
        url === '/api/bowings' ? listing(['1st Violin'], [image, { ...row, is_new: true }, old]) : json(404, {}));
    await h.view.open();
    const badges = descendants(h.host).filter((item) => hasClass(item, 'badge'));
    expect(badges).toHaveLength(2);
    expect(badges.every((badge) => badge.textContent === 'NEW' && hasClass(badge, 'text-bg-danger'))).toBe(true);
    expect(badges.map((badge) => badge.parent.textContent).sort()).toEqual([image.name, row.name].sort());
    expect(h.find('span', old.name).children).toHaveLength(0);
});

test('notifies only after the last successful upload, without waiting for the notification response', async () => {
    const h = harness();
    const last = deferred();
    const notifying = deferred();
    const writes = mockWrites(h, ({ key }) => writes.length === 3 ? last.promise : json(200, { operation_id: key }),
        () => notifying.promise);
    await h.view.open();
    const { form } = prepareRegistration(h, ...['one.pdf', 'two.pdf', 'three.pdf'].map(file));
    form.dispatch('submit');
    await vi.waitFor(() => expect(writes).toHaveLength(3));
    expect(notificationCalls(h)).toHaveLength(0);
    last.resolve(json(200, { operation_id: writes[2].key }));
    await vi.waitFor(() => expect(notificationCalls(h)).toHaveLength(1));
    const [, options] = notificationCalls(h)[0];
    expect(options).toMatchObject({ method: 'POST', timeoutMs: 240000 });
    expect(h.find('button', 'ボウイングを登録').disabled).toBe(false);
    h.view.reset();
    expect(options.signal.aborted).toBe(true);
    notifying.resolve(json(503, {}));
});

test('successful replacement requests one notification', async () => {
    const h = harness();
    const writes = mockWrites(h, ({ key }) => json(200, { operation_id: key }));
    await h.view.open();
    const input = descendants(h.host).find((item) => item.type === 'file');
    input.files = [file('replace.pdf')];
    input.dispatch('change');
    await vi.waitFor(() => expect(notificationCalls(h)).toHaveLength(1));
    expect(writes.map(({ method }) => method)).toEqual(['PUT']);
});

test.each([true, false])('consumes notification filters once and expands matching groups (%s)', async (matches) => {
    const h = harness();
    h.appState.currentUserMemberId = 1;
    h.appState.bowingNotificationFilters = {
        memberId: '1', filters: { performance: '1', piece: '交響曲', part: matches ? '1st Violin' : 'Cello' },
    };
    const other = { ...row, id: 8, part: '2nd Violin', name: 'other.pdf' };
    h.sheet.call.mockImplementation(async () => listing(['1st Violin'], [row, other]));
    await h.view.open();
    expect(h.appState.bowingNotificationFilters).toBeUndefined();
    expect(h.find('span', row.name)).toBeDefined();
    if (matches) {
        expect(h.find('span', other.name)).toBeUndefined();
        const groups = descendants(h.host).filter((item) => item.tag === 'details');
        expect(groups).toHaveLength(3);
        expect(groups.every((item) => item.open)).toBe(true);
    } else {
        expect(h.find('span', other.name)).toBeDefined();
    }
    h.find('button', '解除').dispatch('click');
    await h.view.open();
    expect(h.find('span', other.name)).toBeDefined();
    h.appState.bowingNotificationFilters = { memberId: '1', filters: { performance: '1' } };
    h.view.reset();
    expect(h.appState.bowingNotificationFilters).toBeUndefined();
});

test('bowing defaults wait for the listing and keep registration separate from notification and list filters', async () => {
    const h = harness();
    const { appState } = h;
    Object.assign(appState, {
        currentUserMemberId: 1,
        currentPortalTab: { tabName: 'member-bowing' },
        essentialDataLoaded: true,
        performanceSelections: { fields: {}, openings: { 'member-bowing': 1 } },
        performances: [
            { id: 1, title: '過去', date: '2026-12-20' },
            { id: 2, title: '登録あり', date: '2026-12-23' },
            { id: 3, title: '次回', date: '2026-12-21' },
        ],
    });
    const selects = () => descendants(h.host).filter((item) => item.tag === 'select');
    const files = [row, { ...row, id: 8, performance_id: 2 },
        { ...row, id: 9, performance_id: null, performance_title: '削除済み' }];
    const request = deferred();
    h.sheet.call.mockReturnValueOnce(request.promise);
    const opening = h.view.open();
    expect(selects()[0].value).toBe('');
    request.resolve(listing(['1st Violin'], files));
    await opening;
    expect(selects().slice(0, 3).map(({ value }) => value)).toEqual(['2', '', '']);

    appState.bowingNotificationFilters = { memberId: '1', filters: { performance: '1', piece: row.piece, part: row.part } };
    h.sheet.call.mockResolvedValueOnce(listing(['1st Violin'], files));
    await h.view.open();
    expect(selects().slice(0, 3).map(({ value }) => value)).toEqual(['1', row.piece, row.part]);

    h.find('button', 'ボウイングを登録').dispatch('click');
    const [filter, , , registration, piece, part] = selects();
    expect([registration.value, piece.value, part.value]).toEqual(['3', '', row.part]);
    registration.value = '2';
    registration.dispatch('change');
    h.find('button', '解除').dispatch('click');
    h.sheet.call.mockResolvedValueOnce(listing(['1st Violin'], files));
    await h.view.open();
    expect(filter.value).toBe('');
    expect(selects()[3].value).toBe('2');

    appState.bowingNotificationFilters = { memberId: '1', filters: { performance: '404', piece: '', part: '' } };
    h.sheet.call.mockResolvedValueOnce(listing(['1st Violin'], files));
    await h.view.open();
    expect(selects().slice(0, 3).map(({ value }) => value)).toEqual(['', '', '']);
    expect(selects()[3].value).toBe('2');
});
