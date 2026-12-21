// 本番共有状態を main.js から切り離した互換ストア。新規状態追加はこのファイルへ寄せる。
window.CONCERT_PERFORMANCE_RECORDING_PIECE = 'コンサート本番';
window.WHOLE_PRACTICE_RECORDING_PIECE = '練習全体の通し';
const initialPortalAppState = {
    selectedFiles: [],
    performancePieces: [],
    performancePieceEditIndex: null,
    performances: [],
    schedules: [],
    scheduleAdminPeriod: 'future',
    announcements: [],
    events: [],
    members: [],
    memberDetailRecords: {},
    memberDetailLoadStates: {},
    memberDetailLoadPromises: {},
    memberIntroRecords: [],
    memberIntroLoadPromise: null,
    memberIntroIdentity: '',
    memberIntroGeneration: 0,
    recordings: [],
    absences: [],
    eventResponses: [],
    dateAdjustments: [],
    dateAdjustmentResponses: [],
    sheetLibrary: [],
    payments: [],
    castings: [],
    pieceInfos: [],
    practiceInstructions: [],
    desiredPieces: [],
    desiredPieceFilters: {
        genre: '',
    },
    promotions: [],
    performanceDayInfos: [],
    albums: [],
    partSettings: [],
    venueSettings: [],
    flyerDistributions: [],
    flyerDistributionAssignments: [],
    concertRecordVideos: [],
    orgSettings: [],
    snsSettings: [],
    connectionSettings: [],
    menuVisibility: {},
    currentAudio: null,
    currentPlayButton: null,
    currentRecordingItem: null,
    continuousPlayback: false,
    currentMemberTab: '',
    previousMemberTab: '',
    dataLoaded: false,
    recordingsLoaded: false,
    sheetsLoaded: false,
    essentialDataLoaded: false,
    fullDataLoading: false,
    backgroundLoadScheduled: false,
    bootstrapDataVersion: 0,
    lastInitialRenderVersionKey: '',
    lastBackgroundRenderVersionKey: '',
    authDevices: [],
    accessLogs: [],
    suppressDerivedRender: false,
    portalAuthVerified: false,
    portalAuthTransition: 0,
    lastPortalSessionVerifiedAt: 0,
    lastEssentialDataLoadedAt: 0,
    currentUserMemberId: null,
    currentUserName: '',
    currentUserPermission: '',
    currentUserPart: '',
    currentUserHiddenUser: false,
    currentUserIsRecordingManager: false,
    currentUserIsSheetManager: false,
    systemEnvironmentStatus: null,
    appEnv: '',
    otherEnvironmentUrl: '',
    sheetPdfScale: 1,
    sheetPdfUrl: '',
    sheetPdfRendering: false,
    manifestObjectUrl: '',
    portalSelectedAnnouncementId: null,
    selectedPieceInfoContext: null,
    pieceInfoEditing: false,
    portalHomeMemo: {
        announcementsRef: null,
        performancesRef: null,
        today: '',
        topAnnouncements: [],
        nextPerformance: null,
    },
    selectedPracticeInstructionContext: null,
    practiceInstructionEditing: false,
    selectedSheetIds: [],
    castingEditingId: null,
    castingEditingPerformanceId: null,
    castingEditingPiece: '',
    // 乗り番フォームで編集中の団員配列。
    castingEditingMembers: [],
    // 乗り番フォームで編集中のエキストラ配列。
    castingEditingExtras: [],
    // システム管理のDB閲覧: 取得済みテーブル一覧。
    databaseTables: [],
    // システム管理のDB閲覧: 選択中テーブル。
    databaseSelectedTable: '',
    // システム管理のDB閲覧: 取得開始オフセット。
    databaseOffset: 0,
    // システム管理のDB閲覧: 1ページあたり件数。
    databaseLimit: 50,
    // システム管理のDB閲覧: 現在テーブルの総件数。
    databaseTotal: 0,
    // 画面を開いている間の演奏会選択。端末には保存しない。
    performanceSelections: { fields: {}, openings: {}, pdfReturnTab: null },
    // 団員向け楽譜一覧の絞り込み条件。
    sheetFilters: {
        // 絞り込み対象の演奏会 ID。
        performanceId: '',
        // 絞り込み対象の曲名。
        piece: '',
        // 絞り込み対象のパート。
        part: ''
    },
    // 団員向け録音一覧の絞り込み条件。
    recordingFilters: {
        // キーワード（曲名・ファイル名）
        query: '',
        // 練習日
        date: '',
        // 曲名
        piece: ''
    },
};

if (!window.portalAppState) {
    window.portalAppState = initialPortalAppState;
}

window.getAppState = function getAppState() {
    return window.portalAppState;
};

Object.defineProperty(window, 'appState', {
    configurable: true,
    get() {
        return window.portalAppState;
    },
    set(value) {
        window.portalAppState = value;
    }
});
