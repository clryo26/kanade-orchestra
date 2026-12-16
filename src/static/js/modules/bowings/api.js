(function (root) {
    'use strict';

    const base = '/api/bowings';
    const shortTimeout = 30000;
    const longTimeout = 120000;
    const sizeLimit = 30 * 1024 * 1024;
    const accept = 'image/jpeg,image/png,image/webp,image/heic,image/heif,image/gif,image/bmp,image/tiff,.heic,.heif,.tif,.tiff,application/pdf,.pdf';

    function message({ status, data, kind } = {}) {
        const detail = typeof data?.detail === 'string' ? data.detail : '';
        if (kind === 'timeout') return '応答がありませんでした。再試行してください。';
        if (kind === 'network') return '通信できませんでした。';
        switch (status) {
        case 401: return 'ログインの状態を確認できません。ログインし直してください。';
        case 403:
            if (detail === 'Part is read-only') return 'このパートのボウイングは変更できません。自分のパートだけ変更できます。';
            if (detail === 'Deletion not permitted') return 'このボウイングを削除できるのは、登録した本人か管理者だけです。';
            if (detail === 'Registered member required') return '団員の登録を確認できないため、利用できません。';
            break;
        case 404:
            if (detail === 'Performance not found') return '演奏会が見つかりません。画面を更新して、選び直してください。';
            if (detail === 'File not found') return 'ファイルが見つかりません。削除された可能性があります。一覧を再読み込みしてください。';
            break;
        case 409:
            if (detail === 'Revision changed') return 'ほかの人が先に更新しました。一覧を再読み込みして、内容を確認してからやり直してください。';
            return '操作を確認できませんでした。一覧を再読み込みして、やり直してください。';
        case 428: return '操作を確認できませんでした。一覧を再読み込みして、やり直してください。';
        case 413:
            return detail === 'Image exceeds 60 megapixels' ? '画像が大きすぎます（6000万画素まで）。' : 'ファイルが大きすぎます。1件30MBまでです。';
        case 415: return 'PDFとして読み取れません。ファイルを確認してください。';
        case 422:
            if (detail === 'Unreadable image') return '画像として読み取れません。写真またはPDFを選んでください。';
            if (detail === 'Empty file') return 'ファイルの中身が空です。';
            return '入力内容を確認してください。';
        case 503:
            if (detail === 'Image converter busy') return '画像の変換が混み合っています。少し待ってから再試行してください。';
            break;
        }
        if (status >= 500) return 'サーバーで処理できませんでした。少し待ってから再試行してください。';
        return 'ボウイングの処理を完了できませんでした。再試行してください。';
    }

    async function request(path, { signal, timeoutMs = shortTimeout, binary = false, ...options } = {}) {
        const api = root.portalSheetApi;
        const account = api.accountKey();
        const controller = new AbortController();
        let kind;
        let status;
        let reader;
        let finishStop;
        const stopped = new Promise((resolve) => { finishStop = resolve; });

        // The shared fetch timeout ends at the headers. Cancel the reader too.
        function stop(reason) {
            if (kind) return;
            kind = reason;
            controller.abort();
            if (reader) void reader.cancel().catch(() => {});
            finishStop({ status, kind, bodyFailed: true });
        }

        const abort = () => stop('aborted');
        signal?.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(() => stop('timeout'), timeoutMs);

        async function receive() {
            try {
                const { response, status: code, headers } = await api.call(base + path, {
                    ...options, raw: true, signal: controller.signal, timeoutMs,
                });
                status = code;
                if (kind) {
                    if (response.body) void response.body.cancel().catch(() => {});
                    return { status, kind, bodyFailed: true };
                }
                const chunks = [];
                reader = response.body?.getReader();
                if (reader) {
                    while (!kind) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        chunks.push(value);
                    }
                }
                if (kind) return { status, kind, bodyFailed: true };
                const blob = new Blob(chunks, { type: headers.get('content-type') || '' });
                if (binary && status === 200) return { status, blob, headers };
                try {
                    return { status, data: JSON.parse(await blob.text()), headers };
                } catch {
                    return { status, bodyFailed: true, headers };
                }
            } catch (error) {
                return { status, kind: kind || error?.kind || 'network', bodyFailed: true };
            } finally {
                reader?.releaseLock();
                reader = null;
            }
        }

        try {
            if (signal?.aborted) abort();
            const result = kind ? await stopped : await Promise.race([receive(), stopped]);
            return api.accountKey() === account ? result : { kind: 'account' };
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
        }
    }

    function operation(method, fields, { id, file } = {}) {
        // Retain the same file and metadata for every attempt under this key.
        return Object.freeze({
            key: root.portalSheetApi.newOperationId(), method, id, file,
            name: file?.name, fields: Object.freeze({ ...fields }),
        });
    }

    function send(op, signal) {
        const options = { method: op.method, signal, headers: { 'Idempotency-Key': op.key } };
        if (op.method === 'DELETE') {
            options.json = op.fields;
        } else {
            options.timeoutMs = longTimeout;
            options.body = new FormData();
            Object.entries(op.fields).forEach(([key, value]) => options.body.append(key, value));
            options.body.append('file', op.file, op.name);
        }
        return request(op.id == null ? '' : '/' + op.id, options);
    }

    const stoppedResult = (result) => result.kind === 'account' || result.kind === 'aborted';
    const clientError = (status) => status >= 400 && status <= 499;
    const succeeded = (result, op) => result.status === 200 && result.data?.operation_id === op.key;

    function outcome(state, result = {}) {
        return { state, status: result.status, message: state === 'success' ? '' : message(result) };
    }

    async function check(op, signal) {
        const result = await request('/operations/' + op.key, { signal });
        if (stoppedResult(result)) return outcome('discard');
        if (result.status === 200 && result.data?.state === 'succeeded') return outcome('success');
        if (result.status === 200 && result.data?.state === 'rejected') {
            const status = result.data.result_status;
            if (Number.isInteger(status) && clientError(status)) {
                return outcome('failure', { status, data: result.data.result_body });
            }
        }
        return outcome('unknown', result);
    }

    function waitToCheck(signal) {
        return new Promise((resolve) => {
            function done() {
                clearTimeout(timer);
                signal?.removeEventListener('abort', done);
                resolve();
            }
            const timer = setTimeout(done, 1000);
            signal?.addEventListener('abort', done, { once: true });
            if (signal?.aborted) done();
        });
    }

    async function submit(op, signal) {
        const result = await send(op, signal);
        if (stoppedResult(result)) return outcome('discard');
        if (succeeded(result, op)) return outcome('success');
        if (result.status === 401) return outcome('login', { status: 401 });
        if (clientError(result.status) && result.status !== 408 && result.status !== 429) {
            return outcome('failure', { ...result, kind: undefined });
        }
        if (result.status !== 202) return outcome('unknown', result);
        for (let count = 0; count < 5; count += 1) {
            await waitToCheck(signal);
            const current = await check(op, signal);
            if (current.state !== 'unknown' || current.status !== 202) return current;
        }
        return outcome('unknown');
    }

    async function reconcile(op, signal) {
        const current = await check(op, signal);
        if (current.state !== 'unknown' || ![404, 202].includes(current.status)) return current;
        const result = await send(op, signal);
        if (stoppedResult(result)) return outcome('discard');
        if (succeeded(result, op)) return outcome('success');
        if (clientError(result.status)) {
            // A retry can be refused before the server looks up the original operation.
            const verified = await check(op, signal);
            if (verified.state !== 'unknown') return verified;
            return outcome('unknown', { ...result, kind: undefined });
        }
        return outcome('unknown', result);
    }

    root.portalBowingApi = {
        list: (signal) => request('', { signal }),
        notify: (signal) => request('/notifications', {
            method: 'POST', signal, timeoutMs: 240000, noRecovery: true,
        }).catch(() => {}),
        thumbnail: (id, signal) => request('/' + id + '/thumbnail', { signal, binary: true }),
        file: (id, signal, download = false) => request('/' + id + '/file' + (download ? '?download=1' : ''), {
            signal, binary: true, timeoutMs: longTimeout,
        }),
        operation, submit, reconcile, message, accept, sizeLimit,
    };
})(window);
