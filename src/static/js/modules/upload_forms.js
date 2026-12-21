// Frontend split: extracted from main.js.
// Loaded after main.js; functions intentionally remain global for legacy handlers.

var appState = window.portalRuntimeContext.appState;
var $ = window.portalRuntimeContext.getById;

function bindUpload() {
    const fileInput = $('fileInput');

    $('selectFileBtn').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (event) => handleFiles(event.target.files));
    if ($('memberIntroTopBtn')) $('memberIntroTopBtn').addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
    $('uploadDate').addEventListener('input', updateSavePath);
    if ($('uploadPerformance')) $('uploadPerformance').addEventListener('change', (event) => {
        storePerformanceSelection('upload', 'uploadPerformance', 'user', event.currentTarget.value);
        renderUploadPieceOptions();
    });
    $('uploadPiece').addEventListener('change', updateSavePath);
    $('uploadBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => uploadToLocalStore()));
    $('clearBtn').addEventListener('click', clearUploadForm);
}

// 管理画面の各フォーム操作イベントをまとめて設定する。

function bindForms() {
    $('addPerfBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => savePerformance()));
    $('editPerfBtn').addEventListener('click', clearPerformanceForm);
    $('deletePerfBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '削除中...', () => deletePerformance()));
    $('addPieceBtn').addEventListener('click', addPerformancePiece);
    if ($('perfFlyerFile')) $('perfFlyerFile').addEventListener('change', previewPerformanceFlyer);
    if ($('savePerformanceDayInfoBtn')) $('savePerformanceDayInfoBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => savePerformanceDayInfo()));
    if ($('exportPerformanceDayInfoExcelBtn')) $('exportPerformanceDayInfoExcelBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '出力中...', () => exportPerformanceDayInfoExcel()));
    if ($('clearPerformanceDayInfoBtn')) $('clearPerformanceDayInfoBtn').addEventListener('click', () => clearPerformanceDayInfoForm());
    if ($('deletePerformanceDayInfoBtn')) $('deletePerformanceDayInfoBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '削除中...', () => deletePerformanceDayInfo()));
    if ($('addPerformanceDayAssignmentRowBtn')) $('addPerformanceDayAssignmentRowBtn').addEventListener('click', () => addPerformanceDayAssignmentRow());
    if ($('performanceDayInfoPerformance')) $('performanceDayInfoPerformance').addEventListener('change', () => {
        $('performanceDayInfoId').value = '';
        storePerformanceSelection('performance-day-admin', 'performanceDayInfoPerformance', 'user', $('performanceDayInfoPerformance').value);
        if (typeof renderPerformanceDayPartRehearsalRows === 'function') renderPerformanceDayPartRehearsalRows();
    });
    if ($('performanceDayAssignmentRows') && typeof renderPerformanceDayAssignmentRows === 'function') renderPerformanceDayAssignmentRows([]);
    if ($('savePracticeInstructionBtn')) $('savePracticeInstructionBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => savePracticeInstructionAdmin()));
    if ($('clearPracticeInstructionBtn')) $('clearPracticeInstructionBtn').addEventListener('click', () => clearPracticeInstructionForm());
    if ($('deletePracticeInstructionBtn')) $('deletePracticeInstructionBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '削除中...', () => deletePracticeInstructionAdmin()));
    if ($('practiceInstructionPerformance')) $('practiceInstructionPerformance').addEventListener('change', () => updatePracticeInstructionPieceOptions());

    $('addSchedBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => saveSchedule()));
    $('editSchedBtn').addEventListener('click', clearScheduleForm);
    $('deleteSchedBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '削除中...', () => deleteSchedule()));
    $('schedPerformance').addEventListener('change', (event) => {
        if (!$('schedId')?.value) storePerformanceSelection('schedule', 'schedPerformance', 'user', event.currentTarget.value);
        updateSchedulePieceOptions();
    });

    $('addAnnBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => saveAnnouncement()));
    $('editAnnBtn').addEventListener('click', clearAnnouncementForm);
    $('deleteAnnBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '削除中...', () => deleteAnnouncement()));

    $('addEventBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => saveEvent()));
    $('clearEventBtn').addEventListener('click', clearEventForm);
    $('deleteEventBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '削除中...', () => deleteEvent()));

    $('addMemberBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => saveMember()));
    $('resetMemberPasswordBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, 'リセット中...', () => resetMemberPassword()));
    $('clearMemberBtn').addEventListener('click', clearMemberForm);
    $('deleteMemberBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '削除中...', () => deleteMember()));
    if ($('memberPermission')) $('memberPermission').addEventListener('change', syncMemberPermissionFields);
    syncMemberPermissionFields();

    if ($('paymentMemberId')) $('paymentMemberId').addEventListener('change', () => selectPaymentByMember($('paymentMemberId').value));
    if ($('savePaymentBtn')) $('savePaymentBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => savePaymentStatus()));
    if ($('clearPaymentBtn')) $('clearPaymentBtn').addEventListener('click', clearPaymentForm);

    if ($('savePartSettingBtn')) $('savePartSettingBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => savePartSetting()));
    if ($('clearPartSettingBtn')) $('clearPartSettingBtn').addEventListener('click', clearPartSettingForm);
    document.querySelectorAll('.venue-save-by-type-btn').forEach((button) => button.addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => saveVenueSetting(button.dataset.venueType || 'practice'))));
    document.querySelectorAll('.venue-clear-by-type-btn').forEach((button) => button.addEventListener('click', () => clearVenueSettingForm(button.dataset.venueType || 'practice')));
    if ($('saveFlyerDistributionBtn')) $('saveFlyerDistributionBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => saveFlyerDistributionSetting()));
    if ($('deleteFlyerDistributionBtn')) $('deleteFlyerDistributionBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '削除中...', () => deleteSelectedFlyerDistributionSetting()));
    if ($('clearFlyerDistributionBtn')) $('clearFlyerDistributionBtn').addEventListener('click', clearFlyerDistributionForm);
    if ($('saveVenueSettingBtn')) $('saveVenueSettingBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => saveVenueSetting($('venueUsageType')?.value || 'practice')));
    if ($('clearVenueSettingBtn')) $('clearVenueSettingBtn').addEventListener('click', () => clearVenueSettingForm());
    if ($('saveOrgSettingBtn')) $('saveOrgSettingBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => saveOrgSetting()));
    if ($('clearOrgSettingBtn')) $('clearOrgSettingBtn').addEventListener('click', clearOrgSettingForm);
    if ($('orgIconFile')) $('orgIconFile').addEventListener('change', previewOrgIcon);
    if ($('saveSnsSettingBtn')) $('saveSnsSettingBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => saveSnsSetting()));
    if ($('clearSnsSettingBtn')) $('clearSnsSettingBtn').addEventListener('click', clearSnsSettingForm);
    if ($('saveConnectionSettingBtn')) $('saveConnectionSettingBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '保存中...', () => saveConnectionSetting()));
    if ($('clearConnectionSettingBtn')) $('clearConnectionSettingBtn').addEventListener('click', clearConnectionSettingForm);
    if ($('accessLogReloadBtn')) $('accessLogReloadBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '読込中...', () => renderAccessLogView()));

    if ($('sheetPerformanceSelect')) $('sheetPerformanceSelect').addEventListener('change', (event) => {
        storePerformanceSelection('sheet-admin', 'sheetPerformanceSelect', 'user', event.currentTarget.value);
        updateSheetPieceOptions();
    });
    if ($('uploadSheetBtn')) $('uploadSheetBtn').addEventListener('click', (event) => withButtonStatus(event.currentTarget, '登録中...', () => uploadSheets()));

    if (typeof bindCastingAdminEvents === 'function') bindCastingAdminEvents();
}

// 管理者パネル表示要求のガード処理。
// 認証状態と権限を確認してからパネルを開く。

function handleFiles(files) {
    const selected = Array.from(files || []);
    if (!selected.length) return;

    const validFiles = selected.filter((file) => {
        const extension = file.name.split('.').pop().toLowerCase();
        return ['mp3', 'm4a'].includes(extension);
    });
    if (validFiles.length !== selected.length) {
        showAlert('MP3 または M4A ファイルを選択してください', 'warning');
    }
    if (!validFiles.length) return;

    appState.selectedFiles = validFiles;
    $('selectedFileName').textContent = selectedFileSummary(validFiles);
    showAlert(`${validFiles.length} 件のファイルを選択しました`, 'success');
}

// 選択済み録音ファイルを順次アップロードする。
// 進捗表示を更新しながら失敗時は途中件数を通知する。

async function uploadToLocalStore() {
    if (!appState.selectedFiles.length) {
        showAlert('先にファイルを選択してください', 'warning');
        return;
    }
    const piece = $('uploadPiece')?.value.trim();
    if (!$('uploadPerformance')?.value || !piece) {
        showAlert('演奏会と曲名を選択してください', 'warning');
        return;
    }

    // Every file in this batch uses the destination selected before sending.
    const date = $('uploadDate').value;
    const files = [...appState.selectedFiles];
    setOperationStatus('uploadProgress', `録音ファイルを保存しています。0 / ${files.length} 件`);
    let completed = 0;
    try {
        for (const file of files) {
            setOperationStatus('uploadProgress', `保存中: ${file.name}（${completed + 1} / ${files.length} 件）`);
            await uploadRecordingFile(file, date, piece);
            completed += 1;
            setOperationStatus('uploadProgress', `保存完了: ${completed} / ${files.length} 件`);
        }
        showAlert(`${completed} 件の録音ファイルを保存しました`, 'info');
        await loadRecordings();
        setOperationStatus('uploadProgress', `保存が完了しました。${completed} 件の録音ファイルを一覧に反映しました。`);
    } catch (error) {
        setOperationStatus('uploadProgress', `保存に失敗しました。${completed} / ${files.length} 件まで完了しています。`, 'danger');
        throw error;
    }
}

const RECORDING_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const RECORDING_UPLOAD_RETRIES = 3;

async function uploadRecordingFile(file, date, piece) {
    const session = await request('/api/drive/upload/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            filename: file.name,
            date,
            piece,
            size: file.size,
            content_type: file.type || 'application/octet-stream',
        }),
    });
    if (session.mode === 'local') {
        return request('/api/drive/upload', { method: 'POST', body: audioFormData(file, date, piece) });
    }

    await uploadResumableChunks(session.upload_url, file);
    return request('/api/drive/upload/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            object_name: session.object_name,
            filename: session.filename,
            date: session.date,
            piece: session.piece,
            size: file.size,
        }),
    });
}

async function uploadResumableChunks(uploadUrl, file) {
    let offset = 0;
    while (offset < file.size) {
        const end = Math.min(offset + RECORDING_UPLOAD_CHUNK_BYTES, file.size);
        const chunk = file.slice(offset, end);
        let response = null;
        for (let attempt = 0; attempt < RECORDING_UPLOAD_RETRIES; attempt += 1) {
            try {
                response = await fetch(uploadUrl, {
                    method: 'PUT',
                    headers: {
                        'Content-Range': `bytes ${offset}-${end - 1}/${file.size}`,
                        'Content-Type': file.type || 'application/octet-stream',
                    },
                    body: chunk,
                });
                if (response.ok || response.status === 308) break;
                throw new Error(`GCS upload failed (${response.status})`);
            } catch (error) {
                if (attempt === RECORDING_UPLOAD_RETRIES - 1) throw error;
                offset = await queryResumableOffset(uploadUrl, file.size);
                if (offset >= file.size) return;
                if (offset !== end && offset !== end - chunk.size) break;
                await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
            }
        }
        if (!response) continue;
        if (response.status === 308) {
            const range = response.headers.get('Range') || '';
            const match = range.match(/bytes=0-(\d+)/);
            offset = match ? Number(match[1]) + 1 : end;
        } else {
            offset = file.size;
        }
    }
}

async function queryResumableOffset(uploadUrl, size) {
    const response = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Range': `bytes */${size}` },
    });
    if (response.status !== 308) {
        throw new Error(`GCS upload status query failed (${response.status})`);
    }
    const range = response.headers.get('Range') || '';
    const match = range.match(/bytes=0-(\d+)/);
    return match ? Number(match[1]) + 1 : 0;
}

// 録音アップロード API 用 FormData を組み立てる。

function audioFormData(file, date, piece) {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('date', date);
    formData.append('piece', piece);
    return formData;
}

function selectedFileSummary(files) {
    if (files.length === 1) {
        const file = files[0];
        return `${file.name} (${formatBytes(file.size)})`;
    }
    const totalSize = files.reduce((sum, file) => sum + file.size, 0);
    return `${files.length} 件選択 (${formatBytes(totalSize)})`;
}

function clearUploadForm() {
    appState.selectedFiles = [];
    $('fileInput').value = '';
    $('selectedFileName').textContent = '未選択';
    $('uploadDate').value = window.portalRuntimeContext.today();
    $('uploadPiece').value = '';
    renderUploadPerformanceOptions();
    const progress = $('uploadProgress');
    if (progress) progress.hidden = true;
    updateSavePath();
}

// 初回表示に必要な最小データだけを先に取得する。
// 演奏会・練習予定・お知らせなど、ホーム表示に直結する内容を優先する。
