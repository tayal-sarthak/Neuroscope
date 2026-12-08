import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

async function load() {
    const files = ['parsers.js', 'analysis.js', 'visualization.js', 'export.js'];
    const sources = await Promise.all(files.map(file => readFile(new URL(`../js/${file}`, import.meta.url), 'utf8')));
    const downloads = [];
    const context = { console, downloads };
    context.globalThis = context;
    vm.runInNewContext(`${sources.join('\n;\n')}
        ;EEGExport.downloadFile = (content, filename) => { downloads.push({ content: [].concat(content).join(''), filename }); return true; };
        globalThis.P = EEGParsers; globalThis.A = EEGAnalysis; globalThis.V = EEGVisualization; globalThis.E = EEGExport;`,
    context, { filename: 'neuroscope.js' });
    return context;
}

function recordingPath() {
    const points = [];
    return {
        points,
        moveTo(x, y) { points.push([x, y]); },
        lineTo(x, y) { points.push([x, y]); }
    };
}

test('trace drawing keeps a one-sample spike that sample skipping would drop', async () => {
    const { V } = await load();
    const data = new Float64Array(20000);
    data[12345] = 500;
    const path = recordingPath();
    V._traceMinMax(path, data, 0, data.length, data.length / 800, s => s, v => v);
    assert.ok(path.points.some(([x, y]) => x === 12345 && y === 500), 'spike missing from the path');
    assert.ok(path.points.length <= 1600 + 2, `${path.points.length} points for 800 columns`);
    // points stay in time order
    for (let i = 1; i < path.points.length; i++) assert.ok(path.points[i][0] > path.points[i - 1][0]);

    const short = recordingPath();
    V._traceMinMax(short, new Float64Array([1, 2, 3]), 0, 3, 0.5, s => s, v => v);
    assert.deepEqual(short.points, [[0, 1], [1, 2], [2, 3]]);
});

test('spectrogram colour range ignores the numerical floor and single outliers', async () => {
    const { V } = await load();
    const frames = [];
    for (let f = 0; f < 50; f++) {
        const frame = new Float64Array(40);
        for (let b = 0; b < 40; b++) frame[b] = f === 0 ? -200 : 10 + (b % 10);
        frames.push(frame);
    }
    frames[10][5] = 90;
    const range = V.spectrogramRange(frames);
    assert.equal(range.min, 10);
    assert.equal(range.max, 19);
    assert.deepEqual({ ...V.spectrogramRange([]) }, { min: -200, max: -190 });
});

test('time ranges convert to sample bounds without float-noise extra samples', async () => {
    const { E } = await load();
    assert.deepEqual({ ...E._sampleBounds(0.3, 0.7, 1000, 10000) }, { startSample: 300, endSample: 700 });
    assert.deepEqual({ ...E._sampleBounds(0, 1.0005, 1000, 10000) }, { startSample: 0, endSample: 1001 });
    assert.deepEqual({ ...E._sampleBounds(0, 99, 1000, 10000) }, { startSample: 0, endSample: 10000 });
});

test('band-power CSV states the integrated range, scope and source, and quotes labels', async () => {
    const { E, downloads } = await load();
    const band = (low, high, power) => ({ low, high, power });
    const bands = { delta: band(0.5, 4, 1), theta: band(4, 8, 2), alpha: band(8, 13, 3), beta: band(13, 30, 4), gamma: band(30, 100, 0.000001234) };
    E.exportBandPowerCSV(['Fp1, left', 'C3'], [bands, bands], {
        sampleRate: 128,
        scope: { mode: 'visible', startTime: 10, endTime: 20, source: 'Filtered' }
    });
    const [header, first] = downloads[0].content.split('\n');
    assert.match(header, /total_power_uV2,scope,signal_source,start_seconds,end_seconds$/);
    assert.ok(first.startsWith('"Fp1, left",'), first);
    assert.match(first, /30 to 64 Hz/);
    assert.match(first, /,0\.00000123400,/);
    assert.match(first, /visible window,Filtered,10\.000,20\.000$/);
});

test('spectrum CSV keeps small PSD values and names the unit', async () => {
    const { E, downloads } = await load();
    E.exportSpectrumCSV(new Float64Array([0, 0.5]), [{ label: 'Cz', psd: new Float64Array([2.5e-11, 12.25]) }], ['Cz']);
    const lines = downloads[0].content.trim().split('\n');
    assert.equal(lines[0], 'Frequency_Hz,Cz_PSD_uV2_per_Hz');
    assert.equal(lines[1], '0.0000,2.50000e-11');
    assert.equal(lines[2], '0.5000,12.2500');
});

test('JSON results name the channel behind every statistic and band power', async () => {
    const { E } = await load();
    const eegData = { channelLabels: ['Fp1', 'C3', 'O2'] };
    const results = E._labelledResults(eegData, {
        statistics: [{ mean: 1 }, { mean: 2 }, { mean: 3 }],
        bandPowers: [{ alpha: { power: 5 } }, { alpha: { power: 7 } }],
        bandPowerChannels: [2, 0],
        bandPowerScope: { mode: 'full', startTime: 0, endTime: 60, source: 'Raw' }
    });
    assert.deepEqual(results.statistics.channels.map(row => row.channel), ['Fp1', 'C3', 'O2']);
    assert.deepEqual(results.bandPowers.channels.map(row => row.channel), ['O2', 'Fp1']);
    assert.equal(results.bandPowers.scope.mode, 'full');
});

test('BIDS channels.tsv gives each channel its own type and unit', async () => {
    const { E, downloads } = await load();
    E.exportBIDSChannelsTSV({
        filename: 'x.edf',
        sampleRate: 256,
        channelLabels: ['EEG Fp1-REF', 'ECG', 'EOG LOC', 'SpO2'],
        metadata: { channelUnits: ['uV', 'uV', 'uV', '%'] }
    }, [0]);
    const rows = downloads[0].content.trim().split('\n').map(line => line.split('\t'));
    assert.deepEqual(rows[0], ['name', 'type', 'units', 'sampling_frequency', 'status', 'status_description']);
    assert.deepEqual(rows.slice(1).map(row => row.slice(0, 5)), [
        ['EEG Fp1-REF', 'EEG', 'uV', '256', 'bad'],
        ['ECG', 'ECG', 'uV', '256', 'good'],
        ['EOG LOC', 'EOG', 'uV', '256', 'good'],
        ['SpO2', 'MISC', '%', '256', 'good']
    ]);
});

test('an annotation bundle does not pass off a different filter as the annotation\'s data', async () => {
    const { E, downloads } = await load();
    const eegData = {
        filename: 'x.edf', format: 'EDF', sampleRate: 100, duration: 2, numSamples: 200,
        channelLabels: ['Cz'], channelData: [new Float64Array(200).fill(1)]
    };
    const filtered = [new Float64Array(200).fill(2)];
    const annotation = {
        onset: 0.5, duration: 0.2,
        workspaceSnapshot: { signalState: 'filtered', filter: { description: 'highpass above 1 Hz · order 4' } }
    };
    E.exportAnnotatedSignalBundle(eegData, filtered, annotation, { description: 'lowpass below 40 Hz · order 4' });
    let bundle = JSON.parse(downloads[0].content);
    assert.equal(bundle.signal.source, 'raw');
    assert.equal(bundle.signal.channels[0].data.length, 20);
    assert.equal(bundle.signal.channels[0].data[0], 1);
    assert.match(bundle.signal.note, /highpass above 1 Hz/);

    E.exportAnnotatedSignalBundle(eegData, filtered, annotation, { description: 'highpass above 1 Hz · order 4' });
    bundle = JSON.parse(downloads[1].content);
    assert.equal(bundle.signal.source, 'filtered');
    assert.equal(bundle.signal.channels[0].data[0], 2);
});
