// 録音一覧、再生、削除の機能を app.js から分離したモジュール。

var appState = window.portalRuntimeContext.appState;
var $ = window.portalRuntimeContext.getById;

function renderRecordings() {
    renderRecordingList('songTreeAdmin', true);
    renderRecordingList('songTreeMember', false);
}

function renderRecordingList(containerId, canDelete) {
    const container = $(containerId);
    if (!canDelete && evaRecordingSession && container.contains(evaRecordingSession)) {
        endEvaRecordingSession(evaRecordingSession);
    }
    if (!appState.recordings.length) {
        container.innerHTML = '<p class="text-muted mb-0">録音ファイルはまだありません</p>';
        return;
    }

    const filesForRender = canDelete ? appState.recordings : filteredMemberRecordings(appState.recordings);
    if (!canDelete && !filesForRender.length) {
        container.innerHTML = `${recordingFilterHtml()}<p class="text-muted mb-0 mt-2">条件に一致する録音はありません</p>`;
        bindRecordingFilters();
        return;
    }

    const grouped = groupRecordingsByDateAndPiece(filesForRender);
    const latestDate = grouped[0]?.date || '';
    container.innerHTML = '';
    if (!canDelete) {
        const controls = document.createElement('div');
        controls.className = 'recording-controls';
        controls.innerHTML = `
            ${recordingFilterHtml()}
            <label class="form-check recording-continuous-check">
                <input class="form-check-input" id="continuousPlaybackCheck" type="checkbox" ${appState.continuousPlayback ? 'checked' : ''}>
                <span class="form-check-label">連続再生</span>
            </label>
        `;
        bindRecordingFilters(controls);
        controls.querySelector('#continuousPlaybackCheck').addEventListener('change', (event) => {
            appState.continuousPlayback = event.currentTarget.checked;
        });
        container.appendChild(controls);
    }
    grouped.forEach((dateGroup) => {
        const dateOpen = canDelete || dateGroup.date === latestDate;
        const dateDetails = document.createElement('details');
        dateDetails.className = 'mb-3 sheet-library-details recording-date-group';
        dateDetails.open = dateOpen;
        dateDetails.innerHTML = `
                <summary class="d-flex flex-wrap justify-content-between align-items-center gap-2 recording-date-summary">
                    <strong class="sheet-library-heading">${escapeHtml(formatDateWithWeekday(dateGroup.date, '未分類'))}</strong>
                    ${canDelete ? '<button class="btn btn-sm btn-outline-danger recording-bulk-delete-btn" type="button">練習日を一括削除</button>' : `<a class="btn btn-sm btn-primary recording-bulk-download-btn" href="${escapeHtml(recordingZipUrl(dateGroup.date, ''))}">練習日一括DL</a>`}
                </summary>
            `;
        if (canDelete) {
            dateDetails.querySelector('.recording-bulk-delete-btn').addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                withButtonStatus(event.currentTarget, '削除中...', () => deleteRecordingGroup(dateGroup.pieces.flatMap((pieceGroup) => pieceGroup.files), `${formatDateWithWeekday(dateGroup.date, '未分類')} の録音`));
            });
        } else {
            dateDetails.querySelectorAll('.recording-bulk-download-btn').forEach((link) => {
                bindRecordingDownload(link, recordingZipTarget(dateGroup.date, '', formatDateWithWeekday(dateGroup.date, '未分類')));
            });
        }
        dateGroup.pieces.forEach((pieceGroup) => {
            const pieceDetails = document.createElement('details');
            pieceDetails.className = 'mb-2 ms-md-3 sheet-library-details recording-piece-group';
            pieceDetails.innerHTML = `
                <summary class="d-flex flex-wrap justify-content-between align-items-center gap-2 recording-piece-summary">
                    <span class="sheet-library-heading">${escapeHtml(pieceGroup.piece || '未分類')}</span>
                    ${canDelete ? '<button class="btn btn-sm btn-outline-danger recording-bulk-delete-btn" type="button">曲を一括削除</button>' : `<a class="btn btn-sm btn-outline-primary recording-bulk-download-btn" href="${escapeHtml(recordingZipUrl(dateGroup.date, pieceGroup.piece))}">曲一括DL</a>`}
                </summary>
            `;
            if (canDelete) {
                pieceDetails.querySelector('.recording-bulk-delete-btn').addEventListener('click', (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    withButtonStatus(event.currentTarget, '削除中...', () => deleteRecordingGroup(pieceGroup.files, `${formatDateWithWeekday(dateGroup.date, '未分類')} / ${pieceGroup.piece || '未分類'} の録音`));
                });
            }
            if (!canDelete) {
                pieceDetails.querySelectorAll('.recording-bulk-download-btn').forEach((link) => {
                    bindRecordingDownload(link, recordingZipTarget(dateGroup.date, pieceGroup.piece, `${formatDateWithWeekday(dateGroup.date, '未分類')} / ${pieceGroup.piece || '未分類'}`));
                });
            }
            const list = document.createElement('div');
            list.className = 'list-group mt-2';
            pieceGroup.files.forEach((file) => {
                list.appendChild(recordingFileItem(file, canDelete));
            });
            pieceDetails.appendChild(list);
            dateDetails.appendChild(pieceDetails);
        });
        container.appendChild(dateDetails);
    });
    if (!canDelete && typeof renderPortalNewRowBadges === 'function') renderPortalNewRowBadges(container);
}

function recordingZipUrl(date = '', piece = '', suffix = '') {
    const params = new URLSearchParams();
    if (date) params.set('date', date);
    if (piece) params.set('piece', piece);
    return `/api/recordings/download-zip${suffix}?${params.toString()}`;
}

function recordingZipTarget(date, piece, title) {
    return { kind: 'recording-zip', url: recordingZipUrl(date, piece), infoUrl: recordingZipUrl(date, piece, '/info'), title };
}

// DL / 一括DL follow the same rules as the sheet library
// (scores/save_dialog.js): a PC keeps the browser's own download for a single
// recording (the <a download> link), a ZIP first shows its size; a smartphone
// uses the save dialog so a home-screen app never loses the portal.
// Without the save dialog (older loader) the plain link is used.
function bindRecordingDownload(link, target) {
    const mode = window.portalSheetSave?.mode?.() || 'desktop';
    // The dialog replaces the portal's "ダウンロードしますか？" (a PC's single
    // recording keeps it, as before).
    if (typeof openSheetSave === 'function' && (target.kind !== 'url' || mode !== 'desktop')) link.dataset.downloadConfirm = 'off';
    link.addEventListener('click', (event) => {
        event.stopPropagation(); // inside <summary>: do not toggle the section
        if (typeof openSheetSave !== 'function') return;
        if (target.kind === 'url' && mode === 'desktop') return;
        event.preventDefault();
        openSheetSave(target, link);
    });
}

function recordingFilterHtml() {
    const filters = appState.recordingFilters || { query: '', date: '', piece: '' };
    const dateOptions = recordingFilterDateOptions(filters.date);
    const pieceOptions = recordingFilterPieceOptions(filters.piece, filters.date);
    return `
        <div class="row g-2 align-items-end recording-filter-row mb-2">
            <div class="col-md-4">
                <label class="form-label mb-1" for="memberRecordingQueryFilter">検索</label>
                <input class="form-control" id="memberRecordingQueryFilter" placeholder="曲名/ファイル名" value="${escapeHtml(filters.query || '')}">
            </div>
            <div class="col-md-3">
                <label class="form-label mb-1" for="memberRecordingDateFilter">練習日</label>
                <select class="form-select" id="memberRecordingDateFilter">${dateOptions}</select>
            </div>
            <div class="col-md-3">
                <label class="form-label mb-1" for="memberRecordingPieceFilter">曲名</label>
                <select class="form-select" id="memberRecordingPieceFilter">${pieceOptions}</select>
            </div>
            <div class="col-md-2">
                <button class="btn btn-outline-secondary w-100" id="memberRecordingFilterClearBtn" type="button">解除</button>
            </div>
        </div>
    `;
}

function recordingFilterDateOptions(selected = '') {
    const dates = [...new Set((appState.recordings || []).map((file) => String(file.date || '')).filter(Boolean))].sort((a, b) => b.localeCompare(a));
    const options = ['<option value="">すべて</option>'];
    dates.forEach((date) => {
        options.push(`<option value="${escapeHtml(date)}" ${String(selected) === date ? 'selected' : ''}>${escapeHtml(formatDateWithWeekday(date, date))}</option>`);
    });
    return options.join('');
}

function recordingFilterPieceOptions(selected = '', date = '') {
    const pieces = [...new Set((appState.recordings || [])
        .filter((file) => !date || String(file.date || '') === String(date))
        .map((file) => String(file.piece || '未分類'))
        .filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ja'));
    const options = ['<option value="">すべて</option>'];
    pieces.forEach((piece) => {
        options.push(`<option value="${escapeHtml(piece)}" ${String(selected) === piece ? 'selected' : ''}>${escapeHtml(piece)}</option>`);
    });
    return options.join('');
}

function bindRecordingFilters(root = document) {
    const query = root.querySelector('#memberRecordingQueryFilter') || document.querySelector('#memberRecordingQueryFilter');
    const date = root.querySelector('#memberRecordingDateFilter') || document.querySelector('#memberRecordingDateFilter');
    const piece = root.querySelector('#memberRecordingPieceFilter') || document.querySelector('#memberRecordingPieceFilter');
    const clear = root.querySelector('#memberRecordingFilterClearBtn') || document.querySelector('#memberRecordingFilterClearBtn');
    if (query) {
        query.addEventListener('input', () => {
            appState.recordingFilters.query = query.value;
            renderRecordings();
        });
    }
    if (date) {
        date.addEventListener('change', () => {
            appState.recordingFilters.date = date.value;
            appState.recordingFilters.piece = '';
            renderRecordings();
        });
    }
    if (piece) {
        piece.addEventListener('change', () => {
            appState.recordingFilters.piece = piece.value;
            renderRecordings();
        });
    }
    if (clear) {
        clear.addEventListener('click', () => {
            appState.recordingFilters = { query: '', date: '', piece: '' };
            renderRecordings();
        });
    }
}

function filteredMemberRecordings(recordings) {
    const filters = appState.recordingFilters || { query: '', date: '', piece: '' };
    const normalizedQuery = String(filters.query || '').trim().toLowerCase();
    return (recordings || []).filter((file) => {
        const dateOk = !filters.date || String(file.date || '') === String(filters.date);
        const pieceName = String(file.piece || '未分類');
        const pieceOk = !filters.piece || pieceName === String(filters.piece);
        if (!normalizedQuery) return dateOk && pieceOk;
        const fileName = String(displayNameWithoutExtension(file.name) || '').toLowerCase();
        const pieceLower = pieceName.toLowerCase();
        const queryOk = fileName.includes(normalizedQuery) || pieceLower.includes(normalizedQuery);
        return dateOk && pieceOk && queryOk;
    });
}

function groupRecordingsByDateAndPiece(recordings) {
    const dates = new Map();
    [...recordings]
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(a.piece || '').localeCompare(String(b.piece || '')) || String(a.name || '').localeCompare(String(b.name || '')))
        .forEach((file) => {
            const date = file.date || '未分類';
            const piece = file.piece || '未分類';
            if (!dates.has(date)) dates.set(date, new Map());
            if (!dates.get(date).has(piece)) dates.get(date).set(piece, []);
            dates.get(date).get(piece).push(file);
        });
    return Array.from(dates.entries()).map(([date, pieces]) => ({
        date,
        pieces: Array.from(pieces.entries()).map(([piece, files]) => ({ piece, files }))
    }));
}

function recordingFileItem(file, canDelete) {
    const item = document.createElement('div');
    item.className = 'list-group-item recording-list-item';
    const playUrl = file.play_url || file.download_url;
    const downloadUrl = file.download_url || playUrl;
    item.recordingPlayUrl = playUrl;
    item.recordingCanDelete = canDelete;
    const actionButton = canDelete
        ? '<button class="btn btn-sm btn-outline-danger delete-recording-btn" type="button">削除</button>'
        : `<a class="btn btn-sm btn-primary recording-download-btn" href="${escapeHtml(downloadUrl)}" download>DL</a>`;
    item.innerHTML = `
        <div class="recording-row">
            <span class="recording-meta">
                <strong class="recording-file-name"${canDelete === false ? ` data-portal-new-screen="member-recording" data-portal-new-row="${escapeHtml(String(file.id))}"` : ''}><span class="recording-file-name-text">${escapeHtml(displayNameWithoutExtension(file.name))}</span></strong>
                <span class="recording-duration">${formatDurationLabel(file)}</span>
            </span>
            <span class="recording-actions">
                <button class="btn btn-sm btn-outline-primary play-recording-btn" type="button">再生</button>
                ${actionButton}
            </span>
        </div>
        <div class="recording-player-area mt-2"></div>
    `;
    bindRecordingFileItem(item, file, playUrl, canDelete);
    if (!canDelete && downloadUrl) {
        bindRecordingDownload(item.querySelector('.recording-download-btn'), {
            kind: 'url', media: 'audio', url: downloadUrl, name: file.name || 'recording.mp3', size: Number(file.size || 0),
        });
    }
    if (canDelete) {
        item.querySelector('.delete-recording-btn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '削除中...', () => deleteRecording(file)));
    }
    return item;
}

function bindRecordingFileItem(item, file, playUrl, canDelete) {
    const playButton = item.querySelector('.play-recording-btn');
    playButton.disabled = !playUrl;
    if (!playUrl) return;
    playButton.addEventListener('click', () => toggleRecordingPlayback(item));
}

let evaRecordingBar;
let evaRecordingSession;

function removeEvaRecordingBar() {
    if (!evaRecordingBar) return;
    evaRecordingBar.events.abort();
    evaRecordingBar.audio.classList.remove('eva-native-audio-hidden');
    evaRecordingBar.element.remove();
    evaRecordingBar = null;
}

function evaRecordingTime(value) {
    const seconds = Math.floor(Math.max(0, value));
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function endEvaRecordingSession(audio) {
    stopCurrentRecording();
    // Loading the empty element cancels pending playback and releases the old source.
    audio.removeAttribute('src');
    audio.load();
}

function syncEvaRecordingAppearance(active, authReset = false) {
    const audio = appState.currentAudio;
    const item = appState.currentRecordingItem;
    if (authReset && evaRecordingSession === audio && audio) {
        endEvaRecordingSession(audio);
        return;
    }
    if (!active) {
        removeEvaRecordingBar();
        return;
    }
    if (!audio || !item?.closest?.('#songTreeMember')) return;
    evaRecordingSession = audio;
    if (evaRecordingBar?.audio === audio && evaRecordingBar.item === item) return;
    removeEvaRecordingBar();

    const element = document.createElement('div');
    element.className = 'eva-recording-bar';
    element.innerHTML = '<button type="button" class="btn eva-play"></button>'
        + '<input type="range" aria-label="再生位置" min="0" max="0" step="0.01" disabled>'
        + '<span class="eva-recording-time"></span>'
        + '<button type="button" class="btn eva-native-controls" aria-expanded="false">標準コントロール</button>';
    const play = element.querySelector('.eva-play');
    const slider = element.querySelector('input');
    const time = element.querySelector('.eva-recording-time');
    const native = element.querySelector('.eva-native-controls');
    const events = new AbortController();
    const { signal } = events;
    const canSeek = position => {
        for (let i = 0; i < audio.seekable.length; i += 1) {
            if (position >= audio.seekable.start(i) && position <= audio.seekable.end(i)) return true;
        }
        return false;
    };
    const sync = () => {
        const durationKnown = Number.isFinite(audio.duration) && audio.duration > 0;
        slider.disabled = !durationKnown || !audio.seekable?.length;
        slider.max = durationKnown ? audio.duration : 0;
        slider.value = audio.currentTime;
        const progress = durationKnown ? Math.min(100, audio.currentTime / audio.duration * 100) : 0;
        slider.style?.setProperty('--eva-recording-progress', progress + '%');
        const current = evaRecordingTime(audio.currentTime);
        time.textContent = current + ' / ' + (durationKnown ? evaRecordingTime(audio.duration) : '--:--');
        slider.setAttribute('aria-valuetext', current);
        play.textContent = audio.paused ? '再生' : '一時停止';
    };
    slider.addEventListener('input', () => {
        const position = Number(slider.value);
        if (!slider.disabled && canSeek(position)) audio.currentTime = position;
        sync();
    }, { signal });
    play.addEventListener('click', () => void toggleRecordingPlayback(item), { signal });
    native.addEventListener('click', () => {
        const hidden = audio.classList.toggle('eva-native-audio-hidden');
        native.setAttribute('aria-expanded', String(!hidden));
    }, { signal });
    for (const event of ['loadedmetadata', 'durationchange', 'progress', 'timeupdate', 'seeking', 'seeked', 'play', 'pause', 'emptied']) {
        audio.addEventListener(event, sync, { signal });
    }
    audio.classList.add('eva-native-audio-hidden');
    audio.parentElement.insertBefore(element, audio);
    evaRecordingBar = { element, audio, item, events };
    sync();
}

async function toggleRecordingPlayback(item) {
    const audio = appState.currentAudio;
    if (audio && appState.currentRecordingItem === item && !audio.paused) {
        audio.pause();
        return;
    }
    await startRecordingPlayback(item);
}

async function startRecordingPlayback(item) {
    const playUrl = item?.recordingPlayUrl;
    const playButton = item?.querySelector('.play-recording-btn');
    const playerArea = item?.querySelector('.recording-player-area');
    if (!playUrl || !playButton || !playerArea) return false;

    const audio = ensureRecordingAudio();
    const previousItem = appState.currentRecordingItem;
    if (previousItem && previousItem !== item) {
        resetRecordingItemPlaybackUi(previousItem);
        evaRecordingSession = null;
    }

    const attempt = {};
    audio.recordingAttempt = attempt;
    const isCurrent = () => appState.currentAudio === audio && audio.recordingAttempt === attempt;
    try {
        if (audio.parentElement !== playerArea) {
            playerArea.innerHTML = '';
            playerArea.appendChild(audio);
        }
        // 同じ録音の再開では、シークした位置と読み込み済みデータを保持する。
        if (previousItem !== item) {
            audio.hidden = true;
            audio.dataset.switchingTrack = '1';
            audio.src = withCacheBuster(playUrl);
            audio.load();
        }
        appState.currentAudio = audio;
        appState.currentPlayButton = playButton;
        appState.currentRecordingItem = item;
        if (typeof evaThemeActive === 'function' && evaThemeActive()) syncEvaRecordingAppearance(true);
        await audio.play();
        if (!isCurrent()) return false;
        audio.dataset.switchingTrack = '';
        audio.hidden = false;
        playButton.textContent = '一時停止';
        return true;
    } catch (error) {
        if (!isCurrent()) return false;
        audio.dataset.switchingTrack = '';
        clearCurrentRecordingAudio(audio);
        showAlert(`再生できませんでした: ${error.message}`, 'danger');
        return false;
    }
}

function ensureRecordingAudio() {
    if (appState.currentAudio) return appState.currentAudio;

    const audio = document.createElement('audio');
    audio.controls = true;
    audio.preload = 'auto';
    audio.playsInline = true;
    audio.className = 'w-100';
    audio.hidden = true;
    audio.addEventListener('pause', () => {
        if (audio.ended || audio.dataset.switchingTrack === '1') return;
        // 標準コントロールの一時停止・シークではプレーヤーを破棄しない。
        if (appState.currentAudio === audio && appState.currentPlayButton) {
            appState.currentPlayButton.textContent = '再生';
        }
    });
    audio.addEventListener('play', () => {
        if (appState.currentAudio === audio && appState.currentPlayButton) {
            appState.currentPlayButton.textContent = '一時停止';
        }
    });
    audio.addEventListener('ended', async () => {
        if (appState.currentAudio !== audio || audio.dataset.switchingTrack === '1') return;
        const finishedItem = appState.currentRecordingItem;
        resetRecordingItemPlaybackUi(finishedItem);
        if (finishedItem && !finishedItem.recordingCanDelete && appState.continuousPlayback) {
            const started = await playNextRecording(finishedItem);
            if (started || appState.currentAudio !== audio || appState.currentRecordingItem !== finishedItem) return;
        }
        clearCurrentRecordingAudio(audio);
    });
    audio.addEventListener('error', () => {
        if (appState.currentAudio !== audio) return;
        showAlert('音声ファイルを読み込めませんでした。再デプロイ後の場合は更新して再試行してください。', 'danger');
        clearCurrentRecordingAudio(audio);
    });
    appState.currentAudio = audio;
    return audio;
}

function resetRecordingItemPlaybackUi(item) {
    if (!item) return;
    if (evaRecordingBar?.item === item) removeEvaRecordingBar();
    const button = item.querySelector('.play-recording-btn');
    const area = item.querySelector('.recording-player-area');
    if (button) button.textContent = '再生';
    if (area) area.innerHTML = '';
}

function clearCurrentRecordingAudio(audio = appState.currentAudio) {
    resetRecordingItemPlaybackUi(appState.currentRecordingItem);
    if (audio?.parentElement) {
        audio.parentElement.innerHTML = '';
    }
    if (evaRecordingSession === audio) evaRecordingSession = null;
    appState.currentAudio = null;
    appState.currentPlayButton = null;
    appState.currentRecordingItem = null;
}

function stopCurrentRecording(exceptAudio = null) {
    const audio = appState.currentAudio;
    if (audio && audio !== exceptAudio) {
        audio.pause();
        try {
            audio.currentTime = 0;
        } catch {
            // Some streaming sources cannot seek until enough data has loaded.
        }
        resetRecordingItemPlaybackUi(appState.currentRecordingItem);
    }
    if (audio !== exceptAudio) {
        if (evaRecordingSession === audio) evaRecordingSession = null;
        appState.currentAudio = null;
        appState.currentPlayButton = null;
        appState.currentRecordingItem = null;
    }
}

async function playNextRecording(currentItem) {
    const items = Array.from(document.querySelectorAll('#songTreeMember .recording-list-item'));
    const currentIndex = items.indexOf(currentItem);
    for (let index = currentIndex + 1; index < items.length; index += 1) {
        const nextItem = items[index];
        const nextButton = nextItem?.querySelector('.play-recording-btn:not(:disabled)');
        if (nextButton) {
            return startRecordingPlayback(nextItem);
        }
    }
    return false;
}

function withCacheBuster(url) {
    if (!url) return url;
    const separator = url.includes('?') ? '&' : '?';
    return `${url}${separator}t=${Date.now()}`;
}

async function deleteRecording(file) {
    if (!confirmDelete()) return;

    await deleteRecordingFile(file);
    await loadRecordings();
    showAlert('録音ファイルを削除しました', 'success');
}

async function deleteRecordingGroup(files, label) {
    const targets = (files || []).filter(Boolean);
    if (!targets.length) return;
    if (!confirmDelete()) return;

    for (const file of targets) {
        await deleteRecordingFile(file);
    }
    await loadRecordings();
    showAlert(`${targets.length}件の録音ファイルを削除しました`, 'success');
}

async function deleteRecordingFile(file) {
    await request('/api/recordings', jsonOptions('DELETE', {
        source: file.source || 'local',
        object_name: file.object_name || file.id || '',
        path: file.path || ''
    }));
}
