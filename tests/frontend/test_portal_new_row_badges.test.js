const fs = require('node:fs');
const vm = require('node:vm');

const nothing = () => {};
const identity = value => value;
const empty = () => '';
const groupBy = (items, field) => items.reduce((groups, item) => {
    (groups[item[field]] ??= []).push(item);
    return groups;
}, {});
const withUnchangedRow = row => [row, { ...row, id: 'unchanged' }];

// Keep each renderer's own HTML and child tree. Unrelated controls have inert listeners.
function element() {
    const children = [];
    let html = '';
    return {
        children, dataset: {},
        get innerHTML() { return html + children.map(child => child.textContent || child.innerHTML).join(''); },
        set innerHTML(value) { html = value; children.length = 0; },
        appendChild(child) { children.push(child); },
        replaceChildren(...nodes) { children.splice(0, children.length, ...nodes); },
        querySelector: () => ({ addEventListener: nothing }),
        querySelectorAll: () => [],
        addEventListener: nothing,
        insertAdjacentHTML(_position, text) { html += text; },
        options: [], append: (...nodes) => children.push(...nodes),
    };
}

function setup(path) {
    const root = element();
    const screen = vi.fn();
    const appState = {
        performances: [{ id: 1, title: 'Concert', date: '2099-01-01' }],
        suppressDerivedRender: true,
        schedules: withUnchangedRow({ id: 11, date: '2099-01-01' }),
        practiceInstructions: withUnchangedRow({ id: 21, practice_notes: 'Notes' }),
        recordings: withUnchangedRow({ id: 'take&1', name: 'Take', date: '2099-01-01', piece: 'Piece' }),
        sheetLibrary: withUnchangedRow({ id: 41, name: 'Score', part: 'Violin', performance_id: 1 }),
        selectedSheetIds: [],
        memberIntroRecords: withUnchangedRow({ id: 51, name: 'Member', part: 'Violin', is_founder: true }),
        events: withUnchangedRow({ id: 61, title: 'Event' }), eventResponses: [],
        dateAdjustments: withUnchangedRow({ id: 71, title: 'Dates' }), dateAdjustmentResponses: [],
    };
    const sandbox = {
        window: { portalRuntimeContext: { appState, getById: () => root, today: () => '2099-01-01' } },
        document: { createElement: element }, renderPortalNewRowBadges: screen, URLSearchParams,
        escapeHtml: value => String(value).replaceAll('&', '&amp;'),
        groupBy, formatDateWithWeekday: identity, displayNameWithoutExtension: identity,
        pieceScopedRows: () => [{ performanceId: '1', title: 'Concert', date: '2099-01-01', pieces: ['Piece', 'Other', 'No notes'] }],
        performancePieceFormalLabel: identity,
        findPieceScopedItem: (rows, _, piece) => ({ Piece: rows[0], Other: rows[1] })[piece],
        sortedPerformanceDayInfoRows: () => withUnchangedRow({
            id: 31, performanceTitle: 'Concert', performanceDate: '2099-01-01',
        }),
        isUpcomingPerformanceDate: () => true,
        timelineRowsHtml: empty, normalizedPerformanceDayTimelineRows: empty,
        costumeDetailHtml: empty, normalizedCostumeDetail: empty,
        assignmentRowsHtml: empty, normalizedPerformanceDayAssignments: empty,
        sheetFilterPerformanceOptions: empty, sheetFilterPieceOptions: empty, sheetFilterPartOptions: empty,
        sortedSheetPerformanceIds: identity, sortedSheetsByPart: identity, bindSheetLibraryFilters: nothing,
        partOptionHtml: empty, resolvePerformanceSelection: empty, timelineRowsToLegacyText: empty,
        costumeDetailToLegacyText: empty, assignmentRowsToText: empty,
        sortedMembersByPartAndKana: identity, cssSafeId: identity, memberDisplayName: member => member.name,
        memberKanaName: empty, sortedEvents: identity, uniqueEventResponses: identity, eventDateTimeLabel: empty,
        sortedDateAdjustments: identity, dedupeDateAdjustmentResponses: identity, dateAdjustmentCandidates: () => [],
    };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync('src/static/js/' + path + '.js', 'utf8'), sandbox);
    if (path === 'modules/schedules') {
        Object.assign(sandbox, {
            groupSchedulesByPerformance: schedules => [{ title: 'Concert', schedules }],
            formatScheduleDate: identity, scheduleTimeLabel: empty, scheduleAvailableLabel: empty,
            schedulePerformanceLabel: () => 'Concert',
            scheduleIsMainPerformance: () => false, scheduleIsConductorTraining: () => true,
        });
    }
    if (path === 'recordings_feature') {
        Object.assign(sandbox, {
            filteredMemberRecordings: identity, recordingFilterHtml: empty, bindRecordingFilters: nothing,
            groupRecordingsByDateAndPiece: files => [{ date: files[0].date, pieces: [{ piece: 'Piece', files }] }],
            formatDurationLabel: empty,
        });
    }
    return { root, sandbox, screen };
}

test.each([
    ['modules/schedules', 'renderMemberSchedules', 'schedule', '11', 'span', 'schedule-conductor-training'],
    ['modules/date_piece_promotion/render_piece_practice', 'renderPracticeInstructionView', 'practice-instruction', '21', 'span', 'badge text-bg-success'],
    ['recordings_feature', 'renderRecordingList', 'recording', 'take&amp;1', 'strong', null, ['songTreeMember', false]],
    ['modules/performance_day/render', 'renderPerformanceDayInfoView', 'performance-day', '31', 'h5'],
    ['modules/scores/render', 'renderSheetLibraryView', 'sheet', '41', 'span', 'badge text-bg-secondary'],
    ['modules/members/render', 'renderMemberIntros', 'intro', '51', 'span', 'member-founder-badge'],
    ['modules/members/events', 'renderMemberEventList', 'event', '61', 'strong'],
    ['modules/date_piece_promotion', 'renderDateAdjustmentList', 'date-adjustment', '71', 'strong'],
])('%s marks only the member title with the row ID', (path, render, key, id, tag, sibling, args = []) => {
    const { root, sandbox, screen } = setup(path);
    sandbox[render](...args);
    const html = root.innerHTML;
    const attributes = 'data-portal-new-screen="member-' + key + '" data-portal-new-row="' + id + '"';
    expect(html).toContain(attributes);
    const markers = [...html.matchAll(/data-portal-new-screen="([^"]+)" data-portal-new-row="([^"]+)"/g)];
    expect(markers.map(([, screenKey, rowId]) => [screenKey, rowId])).toEqual([
        ['member-' + key, id], ['member-' + key, 'unchanged'],
    ]);
    expect(html.match(/data-portal-new-row=/g)).toHaveLength(2);
    expect(html.match(/<summary[^>]*>[\s\S]*?<\/summary>/g)?.join('') || '').not.toContain('data-portal-new-row');
    const start = html.indexOf(attributes);
    expect(html.slice(0, start).match(/<([a-z0-9]+)[^<>]*$/)[1]).toBe(tag);
    if (sibling) {
        expect(html.indexOf(sibling)).toBeGreaterThan(html.indexOf('</' + tag + '>', start));
    }
    expect(screen).toHaveBeenCalledWith(root);

    // Use the real badge writer on the title identified by the renderer's markup.
    const title = ([, screenKey, id]) => {
        const children = ['title'];
        return {
            children, dataset: { portalNewScreen: screenKey, portalNewRow: id.replace('&amp;', '&') },
            querySelector: () => children.find(child => child.className?.includes('portal-new-row-badge')),
            append: child => children.push(child),
        };
    };
    const [row, other] = markers.map(title);
    root.querySelectorAll = () => [row, other];
    sandbox.performance = { now: () => 0 };
    sandbox.titleId = row.dataset.portalNewRow;
    sandbox.screenKey = 'member-' + key;
    vm.runInContext(fs.readFileSync('src/static/js/modules/navigation/menu.js', 'utf8'), sandbox);
    vm.runInContext(`
        portalNewState.clock = { time: 0, received: 0 };
        portalNewState.visits.set(screenKey, { pending: false, rows: new Map([[titleId, 1000]]) });
    `, sandbox);
    sandbox.renderPortalNewRowBadges(root);
    sandbox.renderPortalNewRowBadges(root);
    expect(row.children).toHaveLength(2);
    expect(row.children.at(-1).className).toBe('portal-new-badge portal-new-row-badge');
    expect(row.children.at(-1).textContent).toBe('NEW');
    expect(other.children).toEqual(['title']);
});

test.each([
    ['recordings_feature', 'renderRecordingList', 'recording-file-name-text', ['songTreeAdmin', true]],
    ['modules/schedules', 'renderSchedules', '2099-01-01'],
    ['modules/scores/render', 'renderSheetAdminList', 'data-sheet-id="41"'],
    ['modules/performance_day/render', 'renderPerformanceDayInfoAdmin', 'data-performance-day-info-id="31"'],
])('%s keeps its admin list free of member row markers', (path, render, rowMarker, args = []) => {
    const admin = setup(path);
    if (render === 'renderSchedules') admin.root.querySelector = () => admin.root;
    admin.sandbox[render](...args);
    expect(admin.root.innerHTML).toContain(rowMarker);
    expect(admin.root.innerHTML).not.toContain('data-portal-new-row');
    expect(admin.screen).not.toHaveBeenCalled();
});

test('a newer sheet list re-renders the titles and reapplies row badges', async () => {
    const { root, sandbox, screen } = setup('modules/scores/render');
    const runtime = sandbox.window.portalRuntimeContext;
    runtime.getById = id => id === 'memberSheetInfo' ? root : null;
    runtime.appState.portalAuthVerified = true;
    const updatedSheets = [
        { ...runtime.appState.sheetLibrary[0], part: 'Viola' },
        runtime.appState.sheetLibrary[1],
    ];
    const call = vi.fn()
        .mockResolvedValueOnce({ status: 200, data: { list_version: 2 } })
        .mockResolvedValueOnce({ status: 200, data: { list_version: 2, files: updatedSheets } });
    sandbox.portalSheetApi = { deviceId: () => 'device', accountKey: () => 'member', call };
    vm.runInContext(fs.readFileSync('src/static/js/modules/scores/sync.js', 'utf8'), sandbox);
    sandbox.resetSheetLibrarySync();
    runtime.appState.sheetListVersion = 1;
    sandbox.renderSheetLibraryView();
    expect(root.innerHTML).toContain('>Violin</span>');
    screen.mockClear();

    expect(await sandbox.startSheetLibrarySync()).toEqual({ ok: true, changed: true });
    expect(call.mock.calls).toEqual([['/api/sheets/version'], ['/api/sheets']]);
    expect(root.innerHTML).toMatch(/data-portal-new-row="41">Score<\/span><span[^>]+>Viola<\/span>/);
    expect(root.innerHTML).toMatch(/data-portal-new-row="unchanged">Score<\/span><span[^>]+>Violin<\/span>/);
    expect(screen).toHaveBeenCalledExactlyOnceWith(root);
});

test('part info renders its bowing button without a row marker', () => {
    const part = setup('modules/navigation/menu');
    part.sandbox.$ = () => part.root;
    part.sandbox.renderPartInfoView();
    expect(part.root.children).toHaveLength(1);
    const [grid] = part.root.children;
    expect(grid.children).toHaveLength(1);
    const [bowing] = grid.children;
    expect(bowing.textContent).toBe('ボウイング');
    expect(bowing.dataset).not.toHaveProperty('portalNewRow');
    expect(bowing.children).toHaveLength(0);
    expect(part.screen).not.toHaveBeenCalled();
});
