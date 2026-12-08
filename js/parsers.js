//  edf bdf csv tsv json txt gdf vhdr
const EEGParsers = {
    parseDelimitedRows(text, delimiter = ',') {
        const rows = [];
        let row = [];
        let cell = '';
        let quoted = false;
        const source = String(text || '').replace(/^\uFEFF/, '');
        for (let i = 0; i < source.length; i++) {
            const char = source[i];
            if (char === '"') {
                if (quoted && source[i + 1] === '"') {
                    cell += '"';
                    i++;
                } else {
                    quoted = !quoted;
                }
            } else if (char === delimiter && !quoted) {
                row.push(cell.trim());
                cell = '';
            } else if ((char === '\n' || char === '\r') && !quoted) {
                if (char === '\r' && source[i + 1] === '\n') i++;
                row.push(cell.trim());
                if (row.some(value => value !== '')) rows.push(row);
                row = [];
                cell = '';
            } else {
                cell += char;
            }
        }
        row.push(cell.trim());
        if (row.some(value => value !== '')) rows.push(row);
        return rows;
    },


    // detect file type dispatch parser
    async parseFile(file) {
        const ext = file.name.split('.').pop().toLowerCase();
        const buffer = await file.arrayBuffer();

        switch (ext) {
            case 'edf':
                return this.parseEDF(buffer, file.name);
            case 'bdf':
                return this.parseBDF(buffer, file.name);
            case 'gdf':
                throw new Error('GDF import is not verified. Convert the recording to EDF, BDF, CSV, TSV, or JSON, then try again.');
            case 'csv':
                return this.parseCSV(await file.text(), file.name, ',');
            case 'tsv':
                return this.parseCSV(await file.text(), file.name, '\t');
            case 'txt':
                return this.parseTXT(await file.text(), file.name);
            case 'json':
                return this.parseJSON(await file.text(), file.name);
            case 'vhdr':
                throw new Error('BrainVision import is not supported because it requires companion EEG and marker files. Convert the recording to EDF, CSV, TSV, or JSON.');
            case 'set':
                throw new Error('EEGLAB SET import is not verified. Export the dataset as EDF, CSV, TSV, or JSON, then try again.');
            case 'cnt':
                throw new Error('CNT import is not verified. Convert the recording to EDF, CSV, TSV, or JSON, then try again.');
            default:
                return this.tryAutoDetect(buffer, await file.text(), file.name);
        }
    },

    readStr(buffer, offset, length) {
        const bytes = new Uint8Array(buffer, offset, length);
        let str = '';
        for (let i = 0; i < length; i++) {
            str += String.fromCharCode(bytes[i]);
        }
        return str.trim();
    },

    // Analysis thresholds and labels assume µV, so convert voltage channels to µV.
    // Non-voltage units (%, bpm, degC, ...) and blank units are left unchanged.
    unitScaleToMicrovolts(physicalDim) {
        const unit = String(physicalDim || '').trim().replace(/[µμ]/g, 'u').toLowerCase();
        if (unit === 'uv') return 1;
        if (unit === 'mv') return 1e3;
        if (unit === 'v') return 1e6;
        if (unit === 'nv') return 1e-3;
        return 1;
    },

    // Unit of a channel after parsing: voltage channels are stored in µV; other units are kept.
    storedUnit(physicalDim) {
        const raw = String(physicalDim || '').trim();
        const unit = raw.replace(/[µμ]/g, 'u').toLowerCase();
        if (['uv', 'mv', 'v', 'nv'].includes(unit)) return 'uV';
        return raw || 'n/a';
    },

    // 256 -> '256', 333.3333333 -> '333.333'
    formatRate(rate) {
        const value = Number(rate);
        if (!Number.isFinite(value)) return String(rate);
        return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(3)));
    },

    // samplesPerRecord / recordDuration, e.g. 256 / 1 or 1 / 0.004. Keep genuinely fractional
    // rates (some systems record 512.5 or 1000/3 Hz) and snap only floating-point noise.
    headerSampleRate(samplesPerRecord, recordDuration) {
        const rate = samplesPerRecord / recordDuration;
        if (!Number.isFinite(rate) || rate <= 0) return 0;
        const nearest = Math.round(rate);
        return Math.abs(rate - nearest) < 1e-6 * rate ? nearest : rate;
    },

    // Every analysis assumes one shared sample rate, so keep the channels recorded at the
    // most common rate (ties go to the higher rate) and report the rest instead of mixing them.
    selectUniformRateSignals(signals, candidateIndices, recordDuration) {
        const counts = new Map();
        for (const idx of candidateIndices) {
            const spr = signals[idx].samplesPerRecord;
            if (spr > 0) counts.set(spr, (counts.get(spr) || 0) + 1);
        }
        let chosen = 0;
        let chosenCount = 0;
        for (const [spr, count] of counts) {
            if (count > chosenCount || (count === chosenCount && spr > chosen)) {
                chosen = spr;
                chosenCount = count;
            }
        }
        const kept = candidateIndices.filter(idx => signals[idx].samplesPerRecord === chosen);
        const skipped = candidateIndices
            .filter(idx => signals[idx].samplesPerRecord !== chosen)
            .map(idx => ({
                label: signals[idx].label,
                sampleRate: recordDuration > 0 ? signals[idx].samplesPerRecord / recordDuration : 0
            }));
        return { kept, skipped };
    },

    // Header record count may be -1 (unknown) or larger than the file actually holds.
    countDataRecords(header, signals, bytesPerSample, byteLength) {
        const recordBytes = signals.reduce((sum, s) => sum + Math.max(0, s.samplesPerRecord || 0), 0) * bytesPerSample;
        if (recordBytes <= 0) return 0;
        const available = Math.floor(Math.max(0, byteLength - header.headerBytes) / recordBytes);
        return header.numRecords > 0 ? Math.min(header.numRecords, available) : available;
    },

    // parse edf+
    parseEDF(buffer, filename) {
        const header = {};

        header.version = this.readStr(buffer, 0, 8);
        header.patientId = this.readStr(buffer, 8, 80);
        header.recordingId = this.readStr(buffer, 88, 80);
        header.startDate = this.readStr(buffer, 168, 8);
        header.startTime = this.readStr(buffer, 176, 8);
        header.headerBytes = parseInt(this.readStr(buffer, 184, 8));
        header.reserved = this.readStr(buffer, 192, 44);
        header.numRecords = parseInt(this.readStr(buffer, 236, 8));
        header.recordDuration = parseFloat(this.readStr(buffer, 244, 8));
        header.numSignals = parseInt(this.readStr(buffer, 252, 4));

        const ns = header.numSignals;
        let offset = 256;

        const signals = [];
        for (let i = 0; i < ns; i++) {
            signals.push({ label: this.readStr(buffer, offset + i * 16, 16) });
        }
        offset += ns * 16;

        for (let i = 0; i < ns; i++) {
            signals[i].transducer = this.readStr(buffer, offset + i * 80, 80);
        }
        offset += ns * 80;

        for (let i = 0; i < ns; i++) {
            signals[i].physicalDim = this.readStr(buffer, offset + i * 8, 8);
        }
        offset += ns * 8;

        for (let i = 0; i < ns; i++) {
            signals[i].physicalMin = parseFloat(this.readStr(buffer, offset + i * 8, 8));
        }
        offset += ns * 8;

        for (let i = 0; i < ns; i++) {
            signals[i].physicalMax = parseFloat(this.readStr(buffer, offset + i * 8, 8));
        }
        offset += ns * 8;

        for (let i = 0; i < ns; i++) {
            signals[i].digitalMin = parseInt(this.readStr(buffer, offset + i * 8, 8));
        }
        offset += ns * 8;

        for (let i = 0; i < ns; i++) {
            signals[i].digitalMax = parseInt(this.readStr(buffer, offset + i * 8, 8));
        }
        offset += ns * 8;

        for (let i = 0; i < ns; i++) {
            signals[i].prefiltering = this.readStr(buffer, offset + i * 80, 80);
        }
        offset += ns * 80;

        for (let i = 0; i < ns; i++) {
            signals[i].samplesPerRecord = parseInt(this.readStr(buffer, offset + i * 8, 8));
        }
        offset += ns * 8;

        offset += ns * 32;
        for (let i = 0; i < ns; i++) {
            const s = signals[i];
            const scale = this.unitScaleToMicrovolts(s.physicalDim);
            s.gain = scale * (s.physicalMax - s.physicalMin) / (s.digitalMax - s.digitalMin);
            s.offset = scale * s.physicalMin - s.gain * s.digitalMin;
        }

        const dataView = new DataView(buffer);
        const dataOffset = header.headerBytes;
        const numRecords = this.countDataRecords(header, signals, 2, buffer.byteLength);
        if (numRecords < 1) throw new Error('The EDF file contains no complete data records.');
        const channelData = [];
        const channelLabels = [];
        let sampleRate = 0;
        const eegSignals = [];
        for (let i = 0; i < ns; i++) {
            const label = signals[i].label.toUpperCase();
            if (label.indexOf('ANNOTATION') === -1 && label.indexOf('STATUS') === -1) {
                eegSignals.push(i);
            }
        }

        const candidates = eegSignals.length > 0 ? eegSignals : Array.from({ length: ns }, (_, i) => i);
        const { kept: signalIndices, skipped: skippedChannels } = this.selectUniformRateSignals(signals, candidates, header.recordDuration);

        for (const idx of signalIndices) {
            const totalSamples = signals[idx].samplesPerRecord * numRecords;
            channelData.push(new Float64Array(totalSamples));
            channelLabels.push(signals[idx].label);
        }

        if (signalIndices.length > 0) {
            sampleRate = this.headerSampleRate(signals[signalIndices[0]].samplesPerRecord, header.recordDuration);
        }

        let bytePos = dataOffset;
        for (let rec = 0; rec < numRecords; rec++) {
            for (let sigIdx = 0; sigIdx < ns; sigIdx++) {
                const nSamples = signals[sigIdx].samplesPerRecord;
                const channelIdx = signalIndices.indexOf(sigIdx);

                for (let s = 0; s < nSamples; s++) {
                    if (bytePos + 1 < buffer.byteLength) {
                        const digitalVal = dataView.getInt16(bytePos, true);
                        if (channelIdx >= 0) {
                            const sampleOffset = rec * signals[sigIdx].samplesPerRecord + s;
                            channelData[channelIdx][sampleOffset] = digitalVal * signals[sigIdx].gain + signals[sigIdx].offset;
                        }
                        bytePos += 2;
                    } else {
                        bytePos += 2;
                    }
                }
            }
        }

        return {
            filename,
            format: 'EDF',
            sampleRate,
            channelLabels,
            channelData,
            duration: numRecords * header.recordDuration,
            numSamples: channelData[0] ? channelData[0].length : 0,
            metadata: {
                patient: header.patientId,
                recording: header.recordingId,
                date: header.startDate,
                time: header.startTime,
                prefiltering: Array.from(new Set(signalIndices.map(idx => signals[idx].prefiltering).filter(Boolean))),
                channelUnits: signalIndices.map(idx => this.storedUnit(signals[idx].physicalDim)),
                channelTransducers: signalIndices.map(idx => signals[idx].transducer || ''),
                skippedChannels
            }
        };
    },

    // parse bdf 24bit
    parseBDF(buffer, filename) {
        const header = {};
        const firstByte = new Uint8Array(buffer, 0, 1)[0];

        header.version = firstByte === 0xFF ? 'BDF' : this.readStr(buffer, 0, 8);
        header.patientId = this.readStr(buffer, 8, 80);
        header.recordingId = this.readStr(buffer, 88, 80);
        header.startDate = this.readStr(buffer, 168, 8);
        header.startTime = this.readStr(buffer, 176, 8);
        header.headerBytes = parseInt(this.readStr(buffer, 184, 8));
        header.reserved = this.readStr(buffer, 192, 44);
        header.numRecords = parseInt(this.readStr(buffer, 236, 8));
        header.recordDuration = parseFloat(this.readStr(buffer, 244, 8));
        header.numSignals = parseInt(this.readStr(buffer, 252, 4));

        const ns = header.numSignals;
        let offset = 256;

        const signals = [];
        for (let i = 0; i < ns; i++) {
            signals.push({ label: this.readStr(buffer, offset + i * 16, 16) });
        }
        offset += ns * 16;
        offset += ns * 80;
        for (let i = 0; i < ns; i++) {
            signals[i].physicalDim = this.readStr(buffer, offset + i * 8, 8);
        }
        offset += ns * 8;
        for (let i = 0; i < ns; i++) {
            signals[i].physicalMin = parseFloat(this.readStr(buffer, offset + i * 8, 8));
        }
        offset += ns * 8;
        for (let i = 0; i < ns; i++) {
            signals[i].physicalMax = parseFloat(this.readStr(buffer, offset + i * 8, 8));
        }
        offset += ns * 8;
        for (let i = 0; i < ns; i++) {
            signals[i].digitalMin = parseInt(this.readStr(buffer, offset + i * 8, 8));
        }
        offset += ns * 8;
        for (let i = 0; i < ns; i++) {
            signals[i].digitalMax = parseInt(this.readStr(buffer, offset + i * 8, 8));
        }
        offset += ns * 8;
        offset += ns * 80;
        for (let i = 0; i < ns; i++) {
            signals[i].samplesPerRecord = parseInt(this.readStr(buffer, offset + i * 8, 8));
        }
        offset += ns * 8;
        offset += ns * 32;
        for (let i = 0; i < ns; i++) {
            const s = signals[i];
            const scale = this.unitScaleToMicrovolts(s.physicalDim);
            s.gain = scale * (s.physicalMax - s.physicalMin) / (s.digitalMax - s.digitalMin);
            s.offset = scale * s.physicalMin - s.gain * s.digitalMin;
        }

        const candidates = [];
        for (let i = 0; i < ns; i++) {
            const label = signals[i].label.toUpperCase();
            if (label.indexOf('STATUS') === -1 && label.indexOf('TRIGGER') === -1 && label.indexOf('ANNOTATION') === -1) {
                candidates.push(i);
            }
        }
        const { kept: signalIndices, skipped: skippedChannels } = this.selectUniformRateSignals(signals, candidates, header.recordDuration);

        const numRecords = this.countDataRecords(header, signals, 3, buffer.byteLength);
        if (numRecords < 1) throw new Error('The BDF file contains no complete data records.');
        const channelData = [];
        const channelLabels = [];

        for (const idx of signalIndices) {
            const totalSamples = signals[idx].samplesPerRecord * numRecords;
            channelData.push(new Float64Array(totalSamples));
            channelLabels.push(signals[idx].label);
        }

        const sampleRate = signalIndices.length > 0
            ? this.headerSampleRate(signals[signalIndices[0]].samplesPerRecord, header.recordDuration)
            : 256;

        const bytes = new Uint8Array(buffer);
        let bytePos = header.headerBytes;

        for (let rec = 0; rec < numRecords; rec++) {
            for (let sigIdx = 0; sigIdx < ns; sigIdx++) {
                const nSamples = signals[sigIdx].samplesPerRecord;
                const channelIdx = signalIndices.indexOf(sigIdx);

                for (let s = 0; s < nSamples; s++) {
                    if (bytePos + 2 < buffer.byteLength) {
                        let val = bytes[bytePos] | (bytes[bytePos + 1] << 8) | (bytes[bytePos + 2] << 16);
                        if (val >= 0x800000) val -= 0x1000000; // sign extend
                        if (channelIdx >= 0) {
                            const sampleOffset = rec * signals[sigIdx].samplesPerRecord + s;
                            channelData[channelIdx][sampleOffset] = val * signals[sigIdx].gain + signals[sigIdx].offset;
                        }
                    }
                    bytePos += 3;
                }
            }
        }

        return {
            filename,
            format: 'BDF',
            sampleRate,
            channelLabels,
            channelData,
            duration: numRecords * header.recordDuration,
            numSamples: channelData[0] ? channelData[0].length : 0,
            metadata: {
                patient: header.patientId,
                recording: header.recordingId,
                date: header.startDate,
                time: header.startTime,
                channelUnits: signalIndices.map(idx => this.storedUnit(signals[idx].physicalDim)),
                skippedChannels
            }
        };
    },

    // parse gdf
    parseGDF(buffer, filename) {
        throw new Error('GDF import is not implemented. Convert the recording to a supported format; NeuroScope will not substitute generated data.');
    },

    // Used only when a file does not state its sampling rate; the app flags it and lets the user correct it.
    ASSUMED_SAMPLE_RATE: 256,

    // Sampling rate from a time column. Uses the mean step over the whole column (not just the
    // first two rows, which may be rounded or jittered) and honours ms/µs units in the header.
    // Returns null when the column cannot give a plausible rate.
    sampleRateFromTimes(timeValues, header = '') {
        const times = timeValues.filter(Number.isFinite);
        if (times.length < 3) return null;
        const step = (times[times.length - 1] - times[0]) / (times.length - 1);
        if (!(step > 0)) return null;
        const name = String(header).toLowerCase();
        let seconds = step;
        if (/(^|[^a-z])(ms|msec|millisec)/.test(name)) seconds = step / 1e3;
        else if (/(^|[^a-z])(us|µs|usec|microsec)/.test(name)) seconds = step / 1e6;
        else if (1 / step < 10 && 1e3 / step >= 10 && 1e3 / step <= 1e5) seconds = step / 1e3; // unlabelled milliseconds
        const rate = 1 / seconds;
        if (!Number.isFinite(rate) || rate < 1 || rate > 1e6) return null;
        // keep fractional rates such as 512.5 Hz; snap only float noise from printed timestamps
        return Math.abs(rate - Math.round(rate)) < 1e-3 * rate ? Math.round(rate) : rate;
    },

    // parse csv tsv
    parseCSV(text, filename, delimiter) {
        const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
        if (lines.length < 2) throw new Error('This file needs a header and at least one data row.');
        if (!delimiter) {
            const firstLine = lines[0];
            const commas = (firstLine.match(/,/g) || []).length;
            const tabs = (firstLine.match(/\t/g) || []).length;
            const semis = (firstLine.match(/;/g) || []).length;
            if (tabs >= commas && tabs >= semis) delimiter = '\t';
            else if (semis > commas) delimiter = ';';
            else delimiter = ',';
        }

        const headerFields = lines[0].split(delimiter).map(h => h.trim().replace(/^["']|["']$/g, ''));
        let hasHeader = false;
        let channelLabels = [];
        let startRow = 0;

        for (const field of headerFields) {
            if (isNaN(parseFloat(field)) && field.length > 0) {
                hasHeader = true;
                break;
            }
        }

        let dataColumns = [];
        let timeColumn = -1;

        if (hasHeader) {
            startRow = 1;
            for (let i = 0; i < headerFields.length; i++) {
                const h = headerFields[i].toLowerCase().trim();
                // a sample counter steps by 1, so it is skipped as a channel but never read as seconds
                const isCounter = /^(index|idx|sample|samples|sample[ _-]?(index|number|no)|n)$/.test(h);
                const isTime = /^(time|timestamp|timestamps|t|seconds|secs?|time[ _-]?\(?(s|sec|seconds|ms|msec|us|µs)\)?|time[ _-]?(s|sec|ms|us))$/.test(h);
                if (isTime && timeColumn < 0) {
                    timeColumn = i;
                } else if (isCounter) {
                    continue;
                } else {
                    dataColumns.push(i);
                    channelLabels.push(headerFields[i] || `Ch${dataColumns.length}`);
                }
            }
        } else {
            startRow = 0;
            const numCols = headerFields.length;
            for (let i = 0; i < numCols; i++) {
                dataColumns.push(i);
                channelLabels.push(`Ch${i + 1}`);
            }
        }

        const numSamples = lines.length - startRow;
        const channelData = dataColumns.map(() => new Float64Array(numSamples));

        const timeValues = [];

        for (let i = startRow; i < lines.length; i++) {
            const fields = lines[i].split(delimiter);
            const rowIdx = i - startRow;

            if (timeColumn >= 0 && fields[timeColumn]) {
                timeValues.push(parseFloat(fields[timeColumn]));
            }

            for (let c = 0; c < dataColumns.length; c++) {
                const val = parseFloat(fields[dataColumns[c]]);
                channelData[c][rowIdx] = isNaN(val) ? 0 : val;
            }
        }

        const derivedRate = timeColumn >= 0 ? this.sampleRateFromTimes(timeValues, headerFields[timeColumn]) : null;
        const sampleRate = derivedRate || this.ASSUMED_SAMPLE_RATE;
        const duration = numSamples / sampleRate;

        return {
            filename,
            format: 'CSV',
            sampleRate,
            channelLabels,
            channelData,
            duration,
            numSamples,
            metadata: {
                patient: '',
                recording: '',
                date: '',
                time: '',
                sampleRateAssumed: !derivedRate
            }
        };
    },

    // parse txt auto detect
    parseTXT(text, filename) {
        const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);

        if (lines.length < 2) throw new Error('This file needs at least two lines of numeric signal data.');

        const sampleLine = lines[Math.min(1, lines.length - 1)];

        if (sampleLine.includes('\t')) {
            return this.parseCSV(text, filename, '\t');
        } else if (sampleLine.includes(',')) {
            return this.parseCSV(text, filename, ',');
        } else if (sampleLine.includes(';')) {
            return this.parseCSV(text, filename, ';');
        } else {
            return this.parseWhitespaceSeparated(text, filename);
        }
    },

    parseWhitespaceSeparated(text, filename) {
        const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
        const numericLines = lines.filter(l => {
            const nums = l.trim().split(/\s+/);
            return nums.every(n => !isNaN(parseFloat(n)));
        });

        if (numericLines.length < 2) {
            throw new Error('NeuroScope could not find enough numeric signal data in this file. Check its delimiter and column layout.');
        }

        const numCols = numericLines[0].trim().split(/\s+/).length;
        const channelLabels = Array.from({ length: numCols }, (_, i) => `Ch${i + 1}`);
        const channelData = channelLabels.map(() => new Float64Array(numericLines.length));

        for (let i = 0; i < numericLines.length; i++) {
            const values = numericLines[i].trim().split(/\s+/).map(parseFloat);
            for (let c = 0; c < numCols; c++) {
                channelData[c][i] = values[c] || 0;
            }
        }

        return {
            filename,
            format: 'TXT',
            sampleRate: this.ASSUMED_SAMPLE_RATE,
            channelLabels,
            channelData,
            duration: numericLines.length / this.ASSUMED_SAMPLE_RATE,
            numSamples: numericLines.length,
            metadata: { patient: '', recording: '', date: '', time: '', sampleRateAssumed: true }
        };
    },

    // parse json
    parseJSON(text, filename) {
        const data = JSON.parse(text);
        let channelLabels = [];
        let channelData = [];
        // common names: NeuroScope, MNE (sfreq), EEGLAB (srate), BIDS (SamplingFrequency), MATLAB (Fs)
        const rateKeys = ['sampleRate', 'sample_rate', 'samplingRate', 'sampling_rate', 'samplingFrequency',
            'sampling_frequency', 'SamplingFrequency', 'sfreq', 'srate', 'fs', 'Fs'];
        const statedRate = rateKeys.map(key => Number(data?.[key])).find(value => Number.isFinite(value) && value > 0);
        const sampleRate = statedRate || this.ASSUMED_SAMPLE_RATE;

        if (data.channels && Array.isArray(data.channels)) {
            for (const ch of data.channels) {
                channelLabels.push(ch.label || ch.name || `Ch${channelLabels.length + 1}`);
                channelData.push(new Float64Array(ch.data || ch.values || ch.samples || []));
            }
        } else if (data.data && Array.isArray(data.data)) {
            if (Array.isArray(data.data[0])) {
                channelLabels = data.labels || data.channelLabels || data.data.map((_, i) => `Ch${i + 1}`);
                channelData = data.data.map(d => new Float64Array(d));
            } else {
                channelLabels = ['Ch1'];
                channelData = [new Float64Array(data.data)];
            }
        } else if (Array.isArray(data)) {
            if (Array.isArray(data[0])) {
                const numCh = data[0].length;
                channelLabels = Array.from({ length: numCh }, (_, i) => `Ch${i + 1}`);
                channelData = Array.from({ length: numCh }, () => new Float64Array(data.length));
                for (let i = 0; i < data.length; i++) {
                    for (let c = 0; c < numCh; c++) {
                        channelData[c][i] = data[i][c] || 0;
                    }
                }
            } else {
                channelLabels = ['Ch1'];
                channelData = [new Float64Array(data)];
            }
        } else {
            const keys = Object.keys(data).filter(k => Array.isArray(data[k]));
            for (const k of keys) {
                if (typeof data[k][0] === 'number') {
                    channelLabels.push(k);
                    channelData.push(new Float64Array(data[k]));
                }
            }
        }

        if (channelData.length === 0) {
            throw new Error('The JSON file does not contain recognizable channel data. Add channel arrays and try again.');
        }

        const numSamples = channelData[0].length;
        const uneven = channelData.findIndex(channel => channel.length !== numSamples);
        if (uneven >= 0) {
            throw new Error(`Channel ${channelLabels[uneven]} has ${channelData[uneven].length} samples but ${channelLabels[0]} has ${numSamples}. All channels must share one sampling rate and length.`);
        }
        const duration = numSamples / sampleRate;

        return {
            filename,
            format: 'JSON',
            sampleRate,
            channelLabels,
            channelData,
            duration,
            numSamples,
            metadata: {
                patient: data.patient || data.subject || '',
                recording: data.recording || data.session || '',
                date: data.date || '',
                time: data.time || '',
                sampleRateAssumed: !statedRate
            }
        };
    },

    // parse vhdr braivision header
    parseVHDR(text, filename) {
        throw new Error('BrainVision import is not implemented. Convert the recording to a supported format; NeuroScope will not substitute generated data.');
    },

    parseSET(buffer, filename) {
        throw new Error('EEGLAB SET import is not implemented. Convert the recording to a supported format; NeuroScope will not substitute generated data.');
    },

    parseCNT(buffer, filename) {
        throw new Error('CNT import is not implemented. Convert the recording to a supported format; NeuroScope will not substitute generated data.');
    },

    // auto detect
    tryAutoDetect(buffer, text, filename) {
        const firstByte = new Uint8Array(buffer, 0, 1)[0];
        if (firstByte === 0x30 || (firstByte >= 0x20 && firstByte <= 0x7E)) {
            const version = this.readStr(buffer, 0, 8);
            if (version === '0' || version.startsWith('0')) {
                try { return this.parseEDF(buffer, filename); } catch (e) { /* continue */ }
            }
        }
        if (firstByte === 0xFF) {
            try { return this.parseBDF(buffer, filename); } catch (e) { /* continue */ }
        }
        try {
            JSON.parse(text);
            return this.parseJSON(text, filename);
        } catch (e) { /* continue */ }
        try {
            return this.parseTXT(text, filename);
        } catch (e) { /* continue */ }

        throw new Error('The file format was not recognized. Use one of the formats listed on the start screen.');
    },
    _createBasicResult(filename, format, labels, sampleRate, buffer) {
        throw new Error(`${format} import is not implemented. Convert the recording to a supported format; NeuroScope will not substitute generated data.`);
    },

    // generate synthetic eeg test
    generateSampleData() {
        const sampleRate = 256;
        const duration = 30;
        const numSamples = sampleRate * duration;
        const channelLabels = [
            'Fp1', 'Fp2', 'F3', 'F4', 'C3', 'C4', 'P3', 'P4',
            'O1', 'O2', 'F7', 'F8', 'T3', 'T4', 'T5', 'T6',
            'Fz', 'Cz', 'Pz'
        ];

        const channelData = [];
        const profiles = {
            'Fp1': { delta: 15, theta: 8, alpha: 5, beta: 3, gamma: 1 },
            'Fp2': { delta: 14, theta: 9, alpha: 5, beta: 3, gamma: 1 },
            'F3':  { delta: 10, theta: 6, alpha: 8, beta: 5, gamma: 2 },
            'F4':  { delta: 10, theta: 6, alpha: 8, beta: 5, gamma: 2 },
            'C3':  { delta: 8, theta: 5, alpha: 10, beta: 6, gamma: 2 },
            'C4':  { delta: 8, theta: 5, alpha: 10, beta: 6, gamma: 2 },
            'P3':  { delta: 7, theta: 5, alpha: 15, beta: 4, gamma: 1 },
            'P4':  { delta: 7, theta: 5, alpha: 15, beta: 4, gamma: 1 },
            'O1':  { delta: 5, theta: 4, alpha: 25, beta: 3, gamma: 1 },
            'O2':  { delta: 5, theta: 4, alpha: 25, beta: 3, gamma: 1 },
            'F7':  { delta: 12, theta: 7, alpha: 6, beta: 4, gamma: 2 },
            'F8':  { delta: 12, theta: 7, alpha: 6, beta: 4, gamma: 2 },
            'T3':  { delta: 9, theta: 6, alpha: 7, beta: 5, gamma: 3 },
            'T4':  { delta: 9, theta: 6, alpha: 7, beta: 5, gamma: 3 },
            'T5':  { delta: 7, theta: 5, alpha: 12, beta: 4, gamma: 2 },
            'T6':  { delta: 7, theta: 5, alpha: 12, beta: 4, gamma: 2 },
            'Fz':  { delta: 10, theta: 6, alpha: 9, beta: 5, gamma: 2 },
            'Cz':  { delta: 8, theta: 5, alpha: 11, beta: 6, gamma: 2 },
            'Pz':  { delta: 7, theta: 5, alpha: 18, beta: 4, gamma: 1 }
        };

        for (const label of channelLabels) {
            const data = new Float64Array(numSamples);
            const p = profiles[label] || { delta: 10, theta: 6, alpha: 10, beta: 4, gamma: 2 };

            for (let i = 0; i < numSamples; i++) {
                const t = i / sampleRate;
                const delta = p.delta * (
                    Math.sin(2 * Math.PI * 1.5 * t + Math.random() * 0.1) * 0.6 +
                    Math.sin(2 * Math.PI * 2.5 * t + Math.random() * 0.1) * 0.4
                );
                const theta = p.theta * (
                    Math.sin(2 * Math.PI * 5 * t + Math.random() * 0.15) * 0.5 +
                    Math.sin(2 * Math.PI * 6.5 * t + Math.random() * 0.1) * 0.5
                );
                const alpha = p.alpha * (
                    Math.sin(2 * Math.PI * 10 * t + Math.random() * 0.2) * 0.7 +
                    Math.sin(2 * Math.PI * 11 * t + Math.random() * 0.15) * 0.3
                );
                const beta = p.beta * (
                    Math.sin(2 * Math.PI * 18 * t + Math.random() * 0.3) * 0.5 +
                    Math.sin(2 * Math.PI * 22 * t + Math.random() * 0.2) * 0.3 +
                    Math.sin(2 * Math.PI * 26 * t + Math.random() * 0.2) * 0.2
                );
                const gamma = p.gamma * (
                    Math.sin(2 * Math.PI * 40 * t + Math.random() * 0.4) * 0.5 +
                    Math.sin(2 * Math.PI * 55 * t + Math.random() * 0.3) * 0.3 +
                    Math.sin(2 * Math.PI * 70 * t + Math.random() * 0.3) * 0.2
                );
                const noise = (Math.random() - 0.5) * 4;
                data[i] = delta + theta + alpha + beta + gamma + noise;
                if ((label.startsWith('Fp') || label === 'F3' || label === 'F4') && Math.random() < 0.0003) {
                    const blinkLen = Math.min(80, numSamples - i);
                    for (let b = 0; b < blinkLen; b++) {
                        const env = Math.sin(Math.PI * b / blinkLen);
                        data[Math.min(i + b, numSamples - 1)] += env * 80 * (Math.random() * 0.3 + 0.7);
                    }
                }
            }

            channelData.push(data);
        }

        return {
            filename: 'sample_eeg.edf',
            format: 'Generated',
            sampleRate,
            channelLabels,
            channelData,
            duration,
            numSamples,
            metadata: {
                patient: 'Sample Subject',
                recording: 'Eyes-closed resting state',
                date: '14.02.2026',
                time: '10.30.00'
            }
        };
    }
};
