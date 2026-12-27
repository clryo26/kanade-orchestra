// Member API actions split from modules/members.js.
// Keep global names for compatibility with legacy non-module loading.

var appState = window.portalRuntimeContext.appState;
var $ = window.portalRuntimeContext.getById;

async function saveMember() {
    const current = appState.members.find((member) => String(member.id) === String($('memberId').value));
    const photoFile = $('memberPhotoFile')?.files?.[0];
    const photoUrl = current?.photo_url || '';
    const lastName = $('memberLastName') ? $('memberLastName').value.trim() : '';
    const firstName = $('memberFirstName') ? $('memberFirstName').value.trim() : '';
    const payload = {
        expected_updated_at: current?.updated_at || '',
        name: `${lastName}${firstName}`,
        last_name: lastName,
        first_name: firstName,
        maiden_name: $('memberMaidenName') ? $('memberMaidenName').value.trim() : '',
        last_name_kana: $('memberLastNameKana') ? $('memberLastNameKana').value.trim() : '',
        first_name_kana: $('memberFirstNameKana') ? $('memberFirstNameKana').value.trim() : '',
        maiden_name_kana: $('memberMaidenNameKana') ? $('memberMaidenNameKana').value.trim() : '',
        part: $('memberPart').value,
        photo_url: photoUrl,
        is_founder: $('memberIsFounder') ? $('memberIsFounder').checked : false,
        is_recording_manager: $('memberIsRecordingManager') ? $('memberIsRecordingManager').checked : false,
        is_sheet_manager: $('memberIsSheetManager') ? $('memberIsSheetManager').checked : false,
        password: '',
        permission: $('memberPermission') ? $('memberPermission').value : '一般',
        joined_at: $('memberJoinedAt') ? $('memberJoinedAt').value : '',
        system_access_until: $('memberSystemAccessUntil') ? $('memberSystemAccessUntil').value : '',
        introducer: $('memberIntroducer') ? $('memberIntroducer').value.trim() : '',
        role: $('memberRole') ? $('memberRole').value.trim() : '',
        instrument_history: $('memberInstrumentHistory') ? $('memberInstrumentHistory').value.trim() : '',
        past_orchestras: $('memberPastOrchestras') ? $('memberPastOrchestras').value.trim() : '',
        comment: $('memberComment').value.trim(),
    };
    if (!payload.last_name || !payload.first_name) {
        showAlert('姓と名を入力してください', 'warning');
        return;
    }
    if (!payload.part) {
        showAlert('パートを選択してください', 'warning');
        return;
    }
    if (payload.permission === 'エキストラ' && !payload.system_access_until) {
        showAlert('エキストラの場合はシステム利用期限を入力してください', 'warning');
        return;
    }
    if (payload.permission !== 'エキストラ') {
        payload.system_access_until = '';
    }
    const id = $('memberId').value;
    const formData = new FormData();
    Object.entries(payload).forEach(([key, value]) => {
        formData.append(key, typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value ?? ''));
    });
    if (photoFile) {
        formData.append('photo_file', photoFile);
    }
    const savedMember = await request(id ? `/api/members/${id}` : '/api/members', {
        _portalFileOperation: true,
        method: id ? 'PUT' : 'POST',
        body: formData,
    });
    if (savedMember) {
        upsertMemberSummary(savedMember);
        storeMemberDetailRecord(savedMember.id, savedMember, 'loaded');
    }
    clearMemberForm();
    renderMembers();
    renderPaymentAdmin();
    showAlert('団員情報を保存しました', 'success');
    clearMemberIntroCache();
}

let adminPasswordResetRequests = null;

function adminPasswordResetOwner() {
    return { transition: appState.portalAuthTransition, generation: appState.portalAuthGeneration };
}

function ownsAdminPasswordResetRequests(owner) {
    return owner && owner.transition === appState.portalAuthTransition &&
        owner.generation === appState.portalAuthGeneration &&
        ['管理者', 'システム管理者'].includes(appState.currentUserPermission);
}

function clearAdminPasswordResetRequests() {
    adminPasswordResetRequests = null;
    document.querySelectorAll('.member-reset-badge').forEach(badge => badge.remove());
    for (const id of ['memberResetRequestStatus', 'memberResetRequestDetail', 'memberResetSuccess']) {
        const element = $(id);
        if (element) {
            element.hidden = true;
            element.replaceChildren();
        }
    }
    $('resetMemberPasswordBtn')?.removeAttribute('aria-disabled');
}

function currentAdminPasswordResetRequests() {
    if (!adminPasswordResetRequests) return [];
    if (!ownsAdminPasswordResetRequests(adminPasswordResetRequests.owner)) {
        clearAdminPasswordResetRequests();
        return [];
    }
    return adminPasswordResetRequests.rows;
}

async function loadAdminPasswordResetRequests() {
    clearAdminPasswordResetRequests();
    const owner = adminPasswordResetOwner();
    if (!ownsAdminPasswordResetRequests(owner)) return;
    const record = { owner, rows: [] };
    adminPasswordResetRequests = record;
    const status = $('memberResetRequestStatus');
    const isCurrent = () => adminPasswordResetRequests === record && ownsAdminPasswordResetRequests(owner);
    try {
        const response = await fetchWithTimeout('/api/auth/password-reset/requests', {
            headers: { 'X-Device-Id': portalDeviceId() }, cache: 'no-store',
        }, PORTAL_TIMEOUT_MUTATION);
        if (!isCurrent()) return;
        if ([401, 403].includes(response.status)) {
            clearAdminPasswordResetRequests();
            return;
        }
        if (!response.ok) throw new Error('Password reset requests unavailable');
        const data = await response.json();
        if (!isCurrent()) return;
        if (!data.available && status) {
            status.textContent = 'パスワードリセットの依頼は、まだ使えません。';
            status.hidden = false;
        }
        record.rows = Array.isArray(data.requests) ? data.requests : [];
        renderMembers({ includeDerived: false });
        renderAdminPasswordResetDetail();
    } catch {
        if (isCurrent() && status) {
            status.textContent = '依頼を確認できませんでした。';
            status.hidden = false;
        }
    }
}

async function resetMemberPassword() {
    const id = $('memberId').value;
    if (!id) {
        showAlert('パスワードをリセットする団員を一覧から選択してください', 'warning');
        return;
    }

    const member = appState.members.find((item) => String(item.id) === String(id));
    const name = member ? memberDisplayName(member) : '';
    if (adminPasswordResetRequests && !ownsAdminPasswordResetRequests(adminPasswordResetRequests.owner)) {
        clearAdminPasswordResetRequests();
        return;
    }
    const rows = currentAdminPasswordResetRequests().filter(row => String(row.member_id) === id);
    const picked = $('memberResetRequestDetail')?.querySelector('input:checked')?.value;
    const selected = rows.length === 1 ? rows[0] : rows.find(row => String(row.id) === picked);
    if (rows.length > 1 && !selected) return;
    if (!window.confirm(`${name}さんのパスワードをリセットしますか？`)) return;

    const owner = adminPasswordResetOwner();
    const url = `/api/members/${encodeURIComponent(id)}/reset-password`;
    const options = selected
        ? jsonOptions('POST', { request_id: selected.id, requested_at: selected.requested_at })
        : { method: 'POST' };
    const deviceId = localStorage.getItem(window.portalRuntimeContext.PORTAL_DEVICE_ID_KEY) || '';
    const headers = { ...options.headers };
    if (deviceId) headers['X-Device-Id'] = deviceId;
    // request() turns a failed POST into an Error without the HTTP status.
    const send = () => fetchWithTimeout(url, { ...options, headers, cache: 'no-store' }, PORTAL_TIMEOUT_MUTATION);
    let response;
    try {
        response = await send();
    } catch (error) {
        const message = error instanceof PortalTimeoutError
            ? `${apiTargetLabel(url)}の${apiActionLabel('POST')}がタイムアウトしました。再試行してください。`
            : buildApiFailureMessage(url, 'POST', 0, error instanceof Error ? error.message : 'network error');
        showAlert(message, 'danger');
        if (error instanceof PortalTimeoutError) throw error;
        throw new Error(message);
    }
    if (response.status === 401 && await tryRecoverPortalSession(deviceId)) response = await send();

    const contentType = response.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await response.json() : await response.text();
    if (!response.ok) {
        const message = buildApiFailureMessage(url, 'POST', response.status, data?.detail || data);
        if (response.status === 401 && typeof showPortalLogin === 'function') showPortalLogin();
        showAlert(message, 'danger');
        if (response.status !== 409) throw new Error(message);
        if (ownsAdminPasswordResetRequests(owner)) await loadAdminPasswordResetRequests();
        return;
    }
    await invalidateCacheForMutation(url);
    if (!ownsAdminPasswordResetRequests(owner)) return;
    if (adminPasswordResetRequests) {
        adminPasswordResetRequests.rows = adminPasswordResetRequests.rows.filter(row => String(row.member_id) !== id);
    }
    if (data) {
        upsertMemberSummary(data);
        storeMemberDetailRecord(data.id, data, 'loaded');
    }
    renderMembers();
    renderPaymentAdmin();
    renderAdminPasswordResetDetail();
    const success = $('memberResetSuccess');
    if (success && $('memberId')?.value === id) {
        success.textContent = selected
            ? 'リセットしました。依頼した端末で、新しいパスワードを決められます。'
            : `${name}さんのパスワードをリセットしました。`;
        success.hidden = false;
    }
}

async function deleteMember() {
    const id = $('memberId').value;
    if (!id) {
        showAlert('削除する団員を一覧から選択してください', 'warning');
        return;
    }
    if (!confirmDelete()) return;
    await request(`/api/members/${id}`, { method: 'DELETE', _portalFileOperation: true });
    clearMemberForm();
    if (adminPasswordResetRequests) {
        adminPasswordResetRequests.rows = adminPasswordResetRequests.rows.filter(row => String(row.member_id) !== id);
    }
    clearMemberSummaryAndDetail(id);
    clearMemberIntroCache();
    renderMembers();
    renderPaymentAdmin();
    showAlert('団員情報を削除しました', 'success');
}
