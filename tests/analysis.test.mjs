import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

async function load() {
    const parsers = await readFile(new URL('../js/parsers.js', import.meta.url), 'utf8');
    const analysis = await readFile(new URL('../js/analysis.js', import.meta.url), 'utf8');
    const context = { console };
    context.globalThis = context;
    vm.runInNewContext(`${parsers}\n${analysis}\n;globalThis.EEGParsers = EEGParsers; globalThis.EEGAnalysis = EEGAnalysis;`, context, { filename: 'js/analysis.js' });
    return { P: context.EEGParsers, A: context.EEGAnalysis };
}

// 2 Hz (20 µV), 6 Hz (10 µV), 10 Hz (30 µV), 20 Hz (5 µV) sines: band power = amplitude² / 2
const EXPECTED = { delta: 200, theta: 50, alpha: 450, beta: 12.5 };
function rhythms(sampleRate, seconds, dc = 0) {
    const n = Math.round(sampleRate * seconds);
    const x = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const t = i / sampleRate;
        x[i] = dc + 20 * Math.sin(2 * Math.PI * 2 * t) + 10 * Math.sin(2 * Math.PI * 6 * t)
            + 30 * Math.sin(2 * Math.PI * 10 * t) + 5 * Math.sin(2 * Math.PI * 20 * t);
    }
    return x;
}

function assertBands(bands, label) {
    for (const [key, value] of Object.entries(EXPECTED)) {
        assert.ok(Math.abs(bands[key].power - value) / value < 0.01, `${label}: ${key} ${bands[key].power.toFixed(2)} vs ${value}`);
    }
}

test('band power does not depend on the sampling rate (issue #2: 2 kHz gave zero delta and alpha)', async () => {
    const { A } = await load();
    for (const sampleRate of [200, 256, 500, 1000, 2000, 16000]) {
        const { freqs, psd } = A.welchPSD(rhythms(sampleRate, 30), sampleRate);
        assertBands(A.computeBandPowers(freqs, psd), `${sampleRate} Hz`);
    }
});

test('a DC offset does not leak into delta power', async () => {
    const { A } = await load();
    for (const sampleRate of [256, 2000]) {
        const { freqs, psd } = A.welchPSD(rhythms(sampleRate, 30, 500), sampleRate);
        assertBands(A.computeBandPowers(freqs, psd), `${sampleRate} Hz with 500 µV offset`);
    }
});

test('direct FFT and Welch PSD agree for every window type', async () => {
    const { A } = await load();
    const sampleRate = 256;
    const sine = new Float64Array(sampleRate * 60);
    for (let i = 0; i < sine.length; i++) sine[i] = 10 * Math.sin(2 * Math.PI * 10 * i / sampleRate);
    for (const windowType of ['hanning', 'hamming', 'blackman', 'rectangular']) {
        for (const result of [A.directPSD(sine, sampleRate, windowType), A.welchPSD(sine, sampleRate, null, 0.5, windowType)]) {
            const alpha = A.computeBandPowers(result.freqs, result.psd).alpha.power;
            assert.ok(Math.abs(alpha - 50) < 0.5, `${windowType}: ${alpha}`);
        }
    }
});

test('Butterworth sections are -3 dB at the cutoff for even and odd orders', async () => {
    const { A } = await load();
    const sampleRate = 1000;
    const cutoff = 40;
    const magnitude = (sections, f) => {
        const w = 2 * Math.PI * f / sampleRate;
        return sections.reduce((m, c) => m * Math.hypot(c.b0 + c.b1 * Math.cos(w) + c.b2 * Math.cos(2 * w), c.b1 * Math.sin(w) + c.b2 * Math.sin(2 * w))
            / Math.hypot(1 + c.a1 * Math.cos(w) + c.a2 * Math.cos(2 * w), c.a1 * Math.sin(w) + c.a2 * Math.sin(2 * w)), 1);
    };
    for (const type of ['lowpass', 'highpass']) {
        for (const order of [1, 2, 3, 4, 5, 6, 8]) {
            const db = 20 * Math.log10(magnitude(A._butterworthSections(sampleRate, cutoff, type, order), cutoff));
            assert.ok(Math.abs(db + 3.01) < 0.05, `${type} order ${order}: ${db.toFixed(2)} dB`);
        }
    }
});

test('zero-phase filtering does not ring at the edges of a recording with a DC offset', async () => {
    const { A } = await load();
    const sampleRate = 256;
    const filtered = A.butterworth(rhythms(sampleRate, 30, 500), sampleRate, 0.5, 40, 4, 'bandpass');
    let edge = 0;
    let middle = 0;
    for (let i = 0; i < filtered.length; i++) {
        const value = Math.abs(filtered[i]);
        if (i < 2 * sampleRate || i >= filtered.length - 2 * sampleRate) edge = Math.max(edge, value);
        else middle = Math.max(middle, value);
    }
    assert.ok(edge < middle * 1.25, `edge ${edge.toFixed(1)} vs middle ${middle.toFixed(1)}`);
});

test('standard electrode names are recognised and bipolar or non-EEG labels are not', async () => {
    const { A } = await load();
    const cases = {
        'EEG Fp1-REF': 'FP1', 'Fp1-A1': 'FP1', FP1: 'FP1', 'EEG T7-LE': 'T7', 'EEG C3-M2': 'C3', 'O2 - AVG': 'O2', Pz: 'PZ',
        'FP1-F7': null, ECG: null, 'EKG1-REF': null, 'C3-CZ': null
    };
    for (const [label, expected] of Object.entries(cases)) assert.equal(A.standardElectrodeName(label), expected, label);
});

test('bipolar montage matches referential labels and refuses to re-difference bipolar recordings', async () => {
    const { A } = await load();
    const labels = ['EEG Fp1-REF', 'EEG F7-REF', 'EEG T7-REF', 'EEG P7-REF', 'EEG O1-REF'];
    const data = labels.map((_, i) => new Float64Array(8).fill(i));
    const montage = A.bipolarMontage(data, labels);
    assert.equal(montage.matched, true);
    assert.deepEqual([...montage.channelLabels], ['Fp1-F7', 'F7-T3', 'T3-T5', 'T5-O1']);
    const already = A.bipolarMontage(data, ['FP1-F7', 'F7-T7', 'T7-P7', 'P7-O1', 'FP1-F3']);
    assert.equal(already.matched, false);
});

test('average reference leaves non-EEG channels out of the average', async () => {
    const { A } = await load();
    const labels = ['Fp1', 'C3', 'O1', 'ECG'];
    const data = [new Float64Array([1]), new Float64Array([2]), new Float64Array([3]), new Float64Array([1000])];
    const result = A.averageReference(data, labels);
    assert.deepEqual([...result].map(channel => channel[0]), [-1, 0, 1, 1000]);
});

function buildEDF(signals, records, headerRecords = records, recordDuration = 1) {
    const ns = signals.length;
    const headerBytes = 256 + ns * 256;
    const field = (value, width) => String(value).padEnd(width, ' ').slice(0, width);
    let header = field('0', 8) + field('X', 80) + field('X', 80) + field('01.01.26', 8) + field('00.00.00', 8)
        + field(headerBytes, 8) + field('', 44) + field(headerRecords, 8) + field(recordDuration, 8) + field(ns, 4);
    const each = (key, width) => signals.map(s => field(s[key] ?? '', width)).join('');
    header += each('label', 16) + each('transducer', 80) + each('dim', 8) + each('pmin', 8) + each('pmax', 8)
        + each('dmin', 8) + each('dmax', 8) + each('prefilter', 80) + each('spr', 8) + each('reserved', 32);
    const recordBytes = signals.reduce((sum, s) => sum + s.spr * 2, 0);
    const bytes = new Uint8Array(headerBytes + recordBytes * records);
    for (let i = 0; i < header.length; i++) bytes[i] = header.charCodeAt(i);
    const view = new DataView(bytes.buffer);
    let position = headerBytes;
    for (let r = 0; r < records; r++) {
        for (const s of signals) {
            for (let i = 0; i < s.spr; i++) {
                view.setInt16(position, s.value, true);
                position += 2;
            }
        }
    }
    return bytes.buffer;
}

test('EDF parser converts mV to µV, drops channels at other rates, and handles an unknown record count', async () => {
    const { P } = await load();
    const scale = { pmin: -3.2768, pmax: 3.2767, dmin: -32768, dmax: 32767, value: 100 };
    const buffer = buildEDF([
        { ...scale, label: 'EEG Fp1-REF', dim: 'mV', spr: 512 },
        { ...scale, label: 'EEG C3-REF', dim: 'mV', spr: 512 },
        { ...scale, label: 'ECG', dim: 'mV', spr: 256 },
        { ...scale, label: 'EDF Annotations', dim: '', spr: 30, value: 0 }
    ], 4, -1);
    const data = P.parseEDF(buffer, 'mixed.edf');
    assert.equal(data.sampleRate, 512);
    assert.deepEqual([...data.channelLabels], ['EEG Fp1-REF', 'EEG C3-REF']);
    assert.equal(data.duration, 4);
    assert.equal(data.channelData[0].length, 2048);
    assert.ok(Math.abs(data.channelData[0][0] - 10) < 0.01, `value ${data.channelData[0][0]} µV`);
    assert.equal(data.metadata.skippedChannels.length, 1);
    assert.equal(data.metadata.skippedChannels[0].label, 'ECG');
});

function csv(header, rows, timeOf) {
    const lines = [header.join(',')];
    for (let i = 0; i < rows; i++) lines.push(header.map((name, c) => (c === 0 && timeOf ? timeOf(i) : Math.sin(i / 7) * 10 + c)).join(','));
    return lines.join('\n');
}

test('CSV sampling rate comes from the time column, honours ms, and is never read from a sample counter', async () => {
    const { P } = await load();
    assert.equal(P.parseCSV(csv(['time', 'Fp1', 'Fp2'], 600, i => (i / 500).toFixed(4)), 'a.csv').sampleRate, 500);
    assert.equal(P.parseCSV(csv(['time_ms', 'Fp1'], 600, i => (i * 4).toString()), 'b.csv').sampleRate, 250);
    assert.equal(P.parseCSV(csv(['timestamp', 'Fp1'], 600, i => (1.7e12 + i * 2).toString()), 'c.csv').sampleRate, 500);
    // a sample index steps by 1: it must not become a 1 Hz recording or a channel
    const counted = P.parseCSV(csv(['sample', 'Fp1', 'Fp2'], 600, i => String(i)), 'd.csv');
    assert.deepEqual([...counted.channelLabels], ['Fp1', 'Fp2']);
    assert.equal(counted.metadata.sampleRateAssumed, true);
    assert.equal(P.parseCSV(csv(['time', 'Fp1'], 600, i => (i / 500).toFixed(4)), 'e.csv').metadata.sampleRateAssumed, false);
});

test('JSON reads common sampling-rate keys, flags a missing rate, and rejects uneven channels', async () => {
    const { P } = await load();
    const data = { channels: [{ label: 'Fp1', data: [1, 2, 3, 4] }, { label: 'Fp2', data: [1, 2, 3, 4] }] };
    assert.equal(P.parseJSON(JSON.stringify({ ...data, sfreq: 1000 }), 'a.json').sampleRate, 1000);
    assert.equal(P.parseJSON(JSON.stringify({ ...data, srate: 512 }), 'b.json').sampleRate, 512);
    assert.equal(P.parseJSON(JSON.stringify(data), 'c.json').metadata.sampleRateAssumed, true);
    const uneven = { sampleRate: 256, channels: [{ label: 'Fp1', data: [1, 2, 3] }, { label: 'ECG', data: [1] }] };
    assert.throws(() => P.parseJSON(JSON.stringify(uneven), 'd.json'), /ECG/);
});

test('muscle artifact is flagged the same way at 256 Hz and at 2 kHz', async () => {
    const { A } = await load();
    let seed = 11;
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const gauss = () => Math.sqrt(-2 * Math.log(random() + 1e-12)) * Math.cos(2 * Math.PI * random());
    for (const sampleRate of [256, 2000]) {
        const n = sampleRate * 12;
        const clean = new Float64Array(n);
        for (let i = 0; i < n; i++) clean[i] = 15 * Math.sin(2 * Math.PI * 10 * i / sampleRate) + gauss();
        const noise = new Float64Array(n).map(() => gauss());
        const emg = A.butterworth(noise, sampleRate, 30, Math.min(150, sampleRate * 0.45), 4, 'bandpass');
        let energy = 0;
        for (const value of emg) energy += value * value;
        const scale = 20 / Math.sqrt(energy / n);
        const noisy = clean.map((value, i) => value + emg[i] * scale);
        const flagged = signal => A.computeTimelineQuality([signal], sampleRate, 12, 1)[0].channelsByFlag.muscle.length > 0;
        assert.equal(flagged(clean), false, `${sampleRate} Hz clean`);
        assert.equal(flagged(noisy), true, `${sampleRate} Hz with 20 µV EMG`);
    }
});

test('zero crossings are counted around the mean, so a DC offset does not hide them', async () => {
    const { A } = await load();
    const signal = new Float64Array(1000).map((_, i) => 500 + 10 * Math.sin(2 * Math.PI * 5 * i / 1000 + 0.3));
    assert.equal(A.computeStatistics(signal).zeroCrossings, 10);
});

test('EDF keeps a fractional sampling rate and records each channel\'s unit', async () => {
    const { P } = await load();
    const scale = { pmin: -3276.8, pmax: 3276.7, dmin: -32768, dmax: 32767, value: 100 };
    const buffer = buildEDF([
        { ...scale, label: 'EEG Cz-REF', dim: 'uV', spr: 1000 },
        { ...scale, label: 'Temp', dim: 'degC', spr: 1000 }
    ], 2, 2, 3);
    const data = P.parseEDF(buffer, 'fractional.edf');
    assert.ok(Math.abs(data.sampleRate - 1000 / 3) < 1e-9, `rate ${data.sampleRate}`);
    assert.equal(data.duration, 6);
    assert.ok(Math.abs(data.numSamples / data.sampleRate - data.duration) < 1e-9);
    assert.deepEqual([...data.metadata.channelUnits], ['uV', 'degC']);
    assert.equal(P.headerSampleRate(1, 0.004), 250);
    assert.equal(P.formatRate(1000 / 3), '333.333');
    assert.equal(P.storedUnit('mV'), 'uV');
    assert.equal(P.storedUnit(''), 'n/a');
});

test('spectrogram is a calibrated PSD: a 10 µV sine integrates to 50 µV²', async () => {
    const { A } = await load();
    const fs = 1000;
    const x = new Float64Array(fs * 8);
    for (let i = 0; i < x.length; i++) x[i] = 300 + 10 * Math.sin(2 * Math.PI * 10 * i / fs);
    const result = A.computeSpectrogram(x, fs, fs, 0.75, 40);
    assert.ok(Math.abs(result.timeStep - 0.25) < 1e-12);
    assert.ok(Math.abs(result.freqStep - fs / 1024) < 1e-12);
    for (const frame of result.spectrogram) {
        let power = 0;
        for (const db of frame) power += 10 ** (db / 10) * result.freqStep;
        assert.ok(Math.abs(power - 50) / 50 < 0.02, `frame power ${power.toFixed(2)} µV²`);
    }
});

test('scalp positions cover every recognised 10-10 name, mirror left to right, and keep 10-20 aliases', async () => {
    const { A } = await load();
    const positions = A.electrodePositions2D();
    for (const name of A.STANDARD_ELECTRODES) assert.ok(positions[name], `${name} has no position`);
    const near = (a, b) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
    assert.ok(near(positions.CZ, [0, 0]));
    assert.ok(near(positions.FPZ, [0, -1]));
    assert.ok(near(positions.OZ, [0, 1]));
    assert.ok(near(positions.T3, positions.T7) && near(positions.T6, positions.P8));
    assert.ok(near(positions.C3, [-0.5, 0]));
    for (const [left, right] of [['F3', 'F4'], ['FC5', 'FC6'], ['CP1', 'CP2'], ['PO7', 'PO8'], ['TP9', 'TP10']]) {
        assert.ok(near(positions[left], [-positions[right][0], positions[right][1]]), `${left}/${right}`);
    }
    // along a row each step moves further from the midline
    const row = ['FZ', 'F2', 'F4', 'F6', 'F8'].map(name => positions[name][0]);
    for (let i = 1; i < row.length; i++) assert.ok(row[i] > row[i - 1], `F row x ${row}`);
    // apart from the aliases, no two sites share a position
    const aliases = new Set(['T3', 'T4', 'T5', 'T6']);
    const keys = [...A.STANDARD_ELECTRODES].filter(name => !aliases.has(name)).map(name => positions[name].map(v => v.toFixed(6)).join(','));
    assert.equal(new Set(keys).size, keys.length);
});
