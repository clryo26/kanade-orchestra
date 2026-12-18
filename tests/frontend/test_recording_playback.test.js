const fs = require('fs');
const path = require('path');
const vm = require('vm');

function setup() {
    const state = {};
    const audio = Object.assign(new EventTarget(), {
        dataset: {}, paused: true, currentTime: 0,
        load: vi.fn(function () { this.currentTime = 0; }),
        play: vi.fn(async function () {
            this.paused = false;
            this.dispatchEvent(new Event('play'));
        }),
        pause() {
            this.paused = true;
            this.dispatchEvent(new Event('pause'));
        },
    });
    const context = vm.createContext({
        window: { portalRuntimeContext: { appState: state } },
        document: { createElement: () => audio },
        showAlert: vi.fn(),
    });
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../../src/static/js/recordings_feature.js'), 'utf8'), context);
    function item(url) {
        const button = {};
        const area = { innerHTML: '', appendChild(node) { node.parentElement = this; } };
        return {
            recordingPlayUrl: url,
            querySelector: (selector) => selector === '.play-recording-btn' ? button : area,
        };
    }
    return { context, state, audio, item };
}

describe('recording playback position', () => {
    test('native pause keeps the player and resumes from a selected position', async () => {
        const { context, state, audio, item } = setup();
        const track = item('/recording.mp3');
        await context.startRecordingPlayback(track);
        audio.pause();
        audio.currentTime = 75;
        expect(state.currentAudio).toBe(audio);
        expect(state.currentRecordingItem).toBe(track);
        expect(audio.hidden).toBe(false);
        await context.toggleRecordingPlayback(track);
        expect(audio.currentTime).toBe(75);
        expect(audio.load).toHaveBeenCalledTimes(1);
        expect(state.currentPlayButton.textContent).toBe('一時停止');
    });

    test('row button pauses without resetting position and native play updates the label', async () => {
        const { context, state, audio, item } = setup();
        const track = item('/recording.mp3');
        await context.startRecordingPlayback(track);
        audio.currentTime = 42;
        await context.toggleRecordingPlayback(track);
        expect(audio.paused).toBe(true);
        expect(audio.currentTime).toBe(42);
        expect(state.currentPlayButton.textContent).toBe('再生');
        await audio.play();
        expect(state.currentPlayButton.textContent).toBe('一時停止');
    });

    test('switching tracks loads the new recording from the beginning', async () => {
        const { context, state, audio, item } = setup();
        await context.startRecordingPlayback(item('/first.mp3'));
        audio.currentTime = 42;
        const next = item('/second.mp3');
        await context.startRecordingPlayback(next);
        expect(audio.currentTime).toBe(0);
        expect(audio.load).toHaveBeenCalledTimes(2);
        expect(state.currentRecordingItem).toBe(next);
        expect(audio.src).toMatch(/^\/second.mp3\?/);
    });

    test('normal theme cleanup preserves playback started in the standard player', async () => {
        const { context, state, audio, item } = setup();
        const track = item('/recording.mp3');
        await context.startRecordingPlayback(track);
        audio.pause();
        audio.currentTime = 12;
        await audio.play();
        const source = audio.src;

        context.syncEvaRecordingAppearance(false, true);

        expect(state.currentAudio).toBe(audio);
        expect(state.currentRecordingItem).toBe(track);
        expect(audio.controls).toBe(true);
        expect(audio.hidden).toBe(false);
        expect(audio.src).toBe(source);
        expect(audio.currentTime).toBe(12);
        expect(audio.paused).toBe(false);
        expect(audio.load).toHaveBeenCalledOnce();
        expect(state.currentPlayButton.textContent).toBe('一時停止');
    });
});

describe('EVA recording controls', () => {
    function evaSetup() {
        const { context, state, audio, item } = setup();
        const controls = new Map();
        for (const selector of ['.eva-play', 'input', '.eva-recording-time', '.eva-native-controls']) {
            const control = new EventTarget();
            control.setAttribute = (key, value) => { control[key] = value; };
            controls.set(selector, control);
        }
        const classes = new Set();
        const bar = { querySelector: selector => controls.get(selector), remove: vi.fn() };
        context.AbortController = AbortController;
        context.evaThemeActive = () => true;
        context.document.createElement = tag => tag === 'audio' ? audio : bar;
        audio.classList = { add: name => classes.add(name), remove: name => classes.delete(name), has: name => classes.has(name) };
        audio.duration = NaN;
        audio.seekable = { length: 0, start: () => 5, end: () => 50 };
        audio.removeAttribute = vi.fn();
        const track = item('/fixture.wav');
        track.closest = () => true;
        track.querySelector('.recording-player-area').insertBefore = vi.fn();
        return { context, state, audio, track, controls, bar, item };
    }

    test('metadata enables seeking, playback controls stay in sync, and normal preserves playback', async () => {
        const { context, state, audio, track, controls, bar } = evaSetup();
        await context.startRecordingPlayback(track);
        const slider = controls.get('input');
        const time = controls.get('.eva-recording-time');
        const play = controls.get('.eva-play');
        const rowButton = track.querySelector('.play-recording-btn');
        const source = audio.src;
        expect(slider.disabled).toBe(true);
        expect(time.textContent).toBe('0:00 / --:--');
        expect(play.textContent).toBe('一時停止');
        expect(rowButton.textContent).toBe('一時停止');
        audio.duration = 60;
        audio.dispatchEvent(new Event('loadedmetadata'));
        expect(time.textContent).toBe('0:00 / 1:00');
        expect(slider.disabled).toBe(true);
        audio.seekable.length = 1;
        audio.dispatchEvent(new Event('progress'));
        expect(slider.disabled).toBe(false);
        slider.value = 30;
        slider.dispatchEvent(new Event('input'));
        expect(audio.currentTime).toBe(30);
        expect(time.textContent).toBe('0:30 / 1:00');
        expect(slider['aria-valuetext']).toBe('0:30');
        slider.value = 55;
        slider.dispatchEvent(new Event('input'));
        expect(audio.currentTime).toBe(30);
        expect(slider.value).toBe(30);
        play.dispatchEvent(new Event('click'));
        expect(audio.paused).toBe(true);
        expect(play.textContent).toBe('再生');
        expect(rowButton.textContent).toBe('再生');
        play.dispatchEvent(new Event('click'));
        expect(play.textContent).toBe('一時停止');
        expect(rowButton.textContent).toBe('一時停止');
        expect(audio.currentTime).toBe(30);
        expect(audio.load).toHaveBeenCalledOnce();
        await Promise.resolve();
        context.syncEvaRecordingAppearance(false);
        expect(bar.remove).toHaveBeenCalledOnce();
        expect(audio.classList.has('eva-native-audio-hidden')).toBe(false);
        expect(state.currentAudio).toBe(audio);
        expect(audio.src).toBe(source);
        expect(audio.currentTime).toBe(30);
        expect(audio.paused).toBe(false);
        audio.currentTime = 32;
        audio.dispatchEvent(new Event('timeupdate'));
        expect(time.textContent).toBe('0:30 / 1:00');
        slider.value = 40;
        slider.dispatchEvent(new Event('input'));
        expect(audio.currentTime).toBe(32);
        audio.pause();
        expect(rowButton.textContent).toBe('再生');
        expect(play.textContent).toBe('一時停止');
    });

    test('continuous playback replaces the active bar and an audio error clears it', async () => {
        const { context, state, audio, track, bar, item } = evaSetup();
        const next = item('/next.wav');
        next.closest = () => true;
        next.querySelector('.recording-player-area').insertBefore = vi.fn();
        context.document.querySelectorAll = () => [track, next];
        state.continuousPlayback = true;
        await context.startRecordingPlayback(track);
        audio.dispatchEvent(new Event('ended'));
        await vi.waitFor(() => expect(audio.dataset.switchingTrack).toBe(''));
        expect(state.currentRecordingItem).toBe(next);
        expect(audio.src).toMatch(/^\/next\.wav\?/);
        expect(bar.remove).toHaveBeenCalledTimes(1);
        audio.dispatchEvent(new Event('error'));
        expect(state.currentAudio).toBeNull();
        expect(bar.remove).toHaveBeenCalledTimes(2);
        expect(context.showAlert).toHaveBeenCalledOnce();
    });

    test('a rejected play clears the EVA controls and restores the row button', async () => {
        const { context, state, audio, track, controls, bar } = evaSetup();
        audio.play.mockRejectedValueOnce(new Error('fixture playback failure'));

        await expect(context.startRecordingPlayback(track)).resolves.toBe(false);

        expect(audio.paused).toBe(true);
        expect(bar.remove).toHaveBeenCalledOnce();
        expect(track.querySelector('.play-recording-btn').textContent).toBe('再生');
        expect(state.currentAudio).toBeNull();
        expect(state.currentRecordingItem).toBeNull();
        expect(context.showAlert.mock.calls).toEqual([['再生できませんでした: fixture playback failure', 'danger']]);

        controls.get('.eva-play').dispatchEvent(new Event('click'));
        expect(audio.play).toHaveBeenCalledOnce();
    });

    test('auth reset invalidates pending playback and old audio events', async () => {
        const { context, state, audio, track, bar } = evaSetup();
        let resolvePlay;
        audio.play.mockImplementationOnce(() => new Promise(resolve => { resolvePlay = resolve; }));
        const playing = context.startRecordingPlayback(track);
        context.syncEvaRecordingAppearance(false, true);
        expect(audio.paused).toBe(true);
        expect(audio.removeAttribute).toHaveBeenCalledWith('src');
        expect(bar.remove).toHaveBeenCalledOnce();
        resolvePlay();
        await expect(playing).resolves.toBe(false);
        audio.dispatchEvent(new Event('error'));
        audio.dispatchEvent(new Event('ended'));
        expect(context.showAlert).not.toHaveBeenCalled();
        expect(state.currentAudio).toBeNull();
    });

    test('auth reset after returning to normal still ends the former EVA session', async () => {
        const { context, state, audio, track, bar } = evaSetup();
        await context.startRecordingPlayback(track);
        context.syncEvaRecordingAppearance(false);
        expect(audio.paused).toBe(false);
        context.syncEvaRecordingAppearance(false, true);
        expect(audio.paused).toBe(true);
        expect(audio.removeAttribute).toHaveBeenCalledWith('src');
        expect(bar.remove).toHaveBeenCalledOnce();
        expect(state.currentAudio).toBeNull();
    });
});
