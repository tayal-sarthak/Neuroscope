// export multiple formats
const EEGExport = {

    downloadFile(content, filename, mimeType) {
        try {
            const blob = new Blob(Array.isArray(content) ? content : [content], { type: mimeType });
            return this.downloadBlob(blob, filename);
        } catch (error) {
            console.error('Download preparation failed', error);
            return false;
        }
    },

    _csvCell(value) {
        let text = String(value ?? '');
        if (/^[=+\-@]/.test(text)) text = "'" + text;
        if (/[",\r\n]/.test(text)) text = '"' + text.replace(/"/g, '""') + '"';
        return text;
    },

    _tsvCell(value) {
        return String(value ?? 'n/a').replace(/[\t\r\n]+/g, ' ').trim() || 'n/a';
    },

    _buildSignalCSV(channelLabels, data, sampleRate, startSample = 0, endSample = data[0].length, decimals = 4) {
        const chunks = ['Time_seconds,' + channelLabels.map(label => this._csvCell(label)).join(',') + '\n'];
        const rowsPerChunk = 2000;
        for (let chunkStart = startSample; chunkStart < endSample; chunkStart += rowsPerChunk) {
            const chunkEnd = Math.min(endSample, chunkStart + rowsPerChunk);
            const rows = [];
            for (let i = chunkStart; i < chunkEnd; i++) {
                const values = data.map(ch => Number.isFinite(ch[i]) ? ch[i].toFixed(decimals) : '');
                rows.push((i / sampleRate).toFixed(6) + ',' + values.join(','));
            }
            chunks.push(rows.join('\n') + '\n');
        }
        return chunks;
    },

    // first and one-past-last sample for a time range; the small tolerance stops float noise
    // (0.7 * 1000 = 700.0000000000001) from adding or dropping a sample at either end
    _sampleBounds(startTime, endTime, sampleRate, numSamples) {
        const startSample = Math.max(0, Math.floor(startTime * sampleRate + 1e-6));
        const endSample = Math.min(numSamples, Math.ceil(endTime * sampleRate - 1e-6));
        return { startSample, endSample };
    },

    _resolveSignalScope(eegData, options = {}) {
        const allIndices = Array.from({ length: eegData.channelLabels.length }, (_, index) => index);
        const requestedIndices = Array.isArray(options.channelIndices) && options.channelIndices.length
            ? options.channelIndices
            : allIndices;
        const channelIndices = requestedIndices.filter(index => Number.isInteger(index) && index >= 0 && index < eegData.channelLabels.length);
        const sourceData = options.data || eegData.channelData;
        const startTime = Math.max(0, Number(options.startTime) || 0);
        const requestedEnd = Number(options.endTime);
        const endTime = Number.isFinite(requestedEnd) ? Math.min(eegData.duration, requestedEnd) : eegData.duration;
        const { startSample, endSample } = this._sampleBounds(startTime, endTime, eegData.sampleRate, eegData.numSamples);
        const decimals = Math.min(8, Math.max(0, parseInt(options.decimals, 10) || 4));
        return {
            channelIndices,
            channelLabels: channelIndices.map(index => eegData.channelLabels[index]),
            data: channelIndices.map(index => sourceData[index]),
            startTime,
            endTime,
            startSample,
            endSample,
            decimals,
            sourceLabel: options.sourceLabel || 'raw'
        };
    },

    estimateSignalExport(eegData, options = {}, format = 'csv') {
        const scope = this._resolveSignalScope(eegData, options);
        const rows = Math.max(0, scope.endSample - scope.startSample);
        const values = rows * scope.channelIndices.length;
        const bytesPerValue = format === 'json' ? scope.decimals + 10 : scope.decimals + 7;
        const timeBytes = rows * 11;
        return Math.max(0, values * bytesPerValue + timeBytes + scope.channelLabels.join(',').length + 128);
    },

    _safeBaseName(filename) {
        return String(filename || 'neuroscope').replace(/\.[^.]+$/, '').replace(/[^a-z0-9._-]+/gi, '_');
    },

    _triggerDownload(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        return true;
    },

    downloadBlob(blob, filename) {
        if (!(blob instanceof Blob) || blob.size === 0) return false;
        try {
            return this._triggerDownload(blob, filename);
        } catch (error) {
            console.error('Download failed', error);
            return false;
        }
    },

    exportCSV(eegData, options = {}) {
        const scope = this._resolveSignalScope(eegData, options);
        if (scope.endSample <= scope.startSample || scope.channelIndices.length === 0) return false;
        const csv = this._buildSignalCSV(scope.channelLabels, scope.data, eegData.sampleRate, scope.startSample, scope.endSample, scope.decimals);
        return this.downloadFile(csv, `${this._safeBaseName(eegData.filename)}_${scope.startTime.toFixed(2)}s-${scope.endTime.toFixed(2)}s.csv`, 'text/csv;charset=utf-8');
    },

    exportFilteredCSV(eegData, filteredData, options = {}) {
        if (!filteredData) return false;
        return this.exportCSV(eegData, { ...options, data: filteredData, sourceLabel: 'filtered' });
    },

    // Analysis results with the channel each value belongs to and the data it came from.
    // Statistics cover every channel in order; band power covers the channels selected when
    // it was computed, over the stored scope.
    _labelledResults(eegData, analysisResults = {}) {
        const labels = eegData.channelLabels;
        const results = {};
        if (Array.isArray(analysisResults.statistics)) {
            results.statistics = {
                units: { mean: 'uV', std: 'uV', variance: 'uV^2', rms: 'uV', min: 'uV', max: 'uV', peakToPeak: 'uV', kurtosis: 'excess (normal = 0)' },
                channels: analysisResults.statistics.map((stats, index) => ({ channel: labels[index], ...stats }))
            };
        }
        if (Array.isArray(analysisResults.bandPowers)) {
            const channels = analysisResults.bandPowerChannels || [];
            results.bandPowers = {
                units: 'uV^2',
                method: 'Welch PSD (Hann window, 2 s segments, 50% overlap) integrated over each band',
                scope: analysisResults.bandPowerScope || null,
                channels: analysisResults.bandPowers.map((bands, index) => ({
                    channel: labels[channels[index]] ?? null,
                    bands
                })),
                average: analysisResults.avgBandPowers || null
            };
        }
        if (analysisResults.spectrumData) {
            results.spectrum = {
                units: 'uV^2/Hz',
                frequencies: Array.from(analysisResults.spectrumData.freqs),
                channels: analysisResults.spectrumData.datasets.map(ds => ({ channel: ds.label, psd: Array.from(ds.psd) }))
            };
        }
        return results;
    },

    // export json
    exportJSON(eegData, analysisResults = {}, options = {}) {
        const scope = this._resolveSignalScope(eegData, options);
        if (scope.endSample <= scope.startSample || scope.channelIndices.length === 0) return false;
        const output = {
            metadata: {
                filename: eegData.filename,
                format: eegData.format,
                sampleRate: eegData.sampleRate,
                recordingDuration: eegData.duration,
                duration: scope.endTime - scope.startTime,
                numSamples: scope.endSample - scope.startSample,
                numChannels: scope.channelLabels.length,
                channelLabels: scope.channelLabels,
                startTime: scope.startTime,
                endTime: scope.endTime,
                signalSource: scope.sourceLabel,
                patient: eegData.metadata.patient,
                recording: eegData.metadata.recording,
                date: eegData.metadata.date,
                time: eegData.metadata.time,
                exportedAt: new Date().toISOString()
            },
            channels: scope.channelLabels.map((label, i) => ({
                label,
                data: Array.from(scope.data[i].slice(scope.startSample, scope.endSample))
            }))
        };

        const labelled = this._labelledResults(eegData, analysisResults);
        if (labelled.statistics) output.statistics = labelled.statistics;
        if (labelled.bandPowers) output.bandPowers = labelled.bandPowers;
        if (analysisResults.hfo) {
            output.hfo = analysisResults.hfo;
        }

        const jsonStr = JSON.stringify(output, null, 2);
        return this.downloadFile(jsonStr, `${this._safeBaseName(eegData.filename)}_export.json`, 'application/json');
    },

    // export canvas png
    exportPNG(canvasId, filename) {
        const canvas = document.getElementById(canvasId);
        if (!canvas || canvas.width === 0 || canvas.height === 0) return Promise.resolve(false);
        return new Promise(resolve => {
            canvas.toBlob(blob => resolve(blob ? this.downloadBlob(blob, filename) : false), 'image/png');
        });
    },

    // export spectrum csv
    exportSpectrumCSV(freqs, psdDatasets, channelLabels) {
        const header = ['Frequency_Hz'];
        for (let i = 0; i < psdDatasets.length; i++) {
            const label = psdDatasets[i].label || channelLabels[i] || `Ch${i + 1}`;
            header.push(this._csvCell(`${label}_PSD_uV2_per_Hz`));
        }
        const rows = [header.join(',')];
        // significant digits, not fixed decimals: high-frequency PSD values are often far below 1e-8
        for (let f = 0; f < freqs.length; f++) {
            const cells = [freqs[f].toFixed(4)];
            for (const ds of psdDatasets) {
                const value = ds.psd[f];
                cells.push(Number.isFinite(value) ? value.toPrecision(6) : '');
            }
            rows.push(cells.join(','));
        }

        return this.downloadFile(rows.join('\n') + '\n', 'spectrum_data.csv', 'text/csv;charset=utf-8');
    },

    // export stats csv
    exportStatsCSV(channelLabels, statsArray) {
        let csv = 'Channel,Mean_uV,Std_Dev_uV,Variance_uV2,RMS_uV,Min_uV,Max_uV,Peak_to_Peak_uV,Skewness,Excess_Kurtosis,Zero_Crossings\n';

        for (let i = 0; i < channelLabels.length; i++) {
            const s = statsArray[i];
            csv += `${this._csvCell(channelLabels[i])},${s.mean.toFixed(4)},${s.std.toFixed(4)},${s.variance.toFixed(4)},`;
            csv += `${s.rms.toFixed(4)},${s.min.toFixed(4)},${s.max.toFixed(4)},${s.peakToPeak.toFixed(4)},`;
            csv += `${s.skewness.toFixed(4)},${s.kurtosis.toFixed(4)},${s.zeroCrossings}\n`;
        }

        this.downloadFile(csv, 'statistics.csv', 'text/csv');
    },

    // export pdf
    exportPDF(eegData, analysisResults = {}) {
        const jsPDF = window.jspdf && window.jspdf.jsPDF;
        if (!jsPDF) {
            console.error('jspdf load failed');
            return false;
        }

        const doc = new jsPDF('p', 'mm', 'a4');
        const pageWidth = doc.internal.pageSize.getWidth();
        const margin = 15;
        let y = 20;

        // title
        doc.setFontSize(22);
        doc.setTextColor(74, 144, 217);
        doc.text('NeuroScope Analysis Report', margin, y);
        y += 12;

        // subtitle
        doc.setFontSize(10);
        doc.setTextColor(100, 116, 139);
        doc.text(`Generated on ${new Date().toLocaleDateString()} at ${new Date().toLocaleTimeString()}`, margin, y);
        y += 10;

        doc.setDrawColor(226, 232, 240);
        doc.line(margin, y, pageWidth - margin, y);
        y += 10;
        doc.setFontSize(14);
        doc.setTextColor(30, 41, 59);
        doc.text('Recording Information', margin, y);
        y += 8;

        doc.setFontSize(10);
        doc.setTextColor(71, 85, 105);
        const info = [
            ['File', eegData.filename],
            ['Format', eegData.format],
            ['Sample Rate', `${EEGParsers.formatRate(eegData.sampleRate)} Hz`],
            ['Duration', `${eegData.duration.toFixed(1)} seconds`],
            ['Channels', `${eegData.channelLabels.length}`],
            ['Total Samples', `${eegData.numSamples}`],
            ['Patient', eegData.metadata.patient || 'Unspecified'],
            ['Date', eegData.metadata.date || 'Unspecified']
        ];

        for (const [label, value] of info) {
            doc.setTextColor(100, 116, 139);
            doc.text(`${label}`, margin, y);
            doc.setTextColor(30, 41, 59);
            doc.text(value, margin + 40, y);
            y += 6;
        }

        y += 5;

        // channel list
        doc.setFontSize(14);
        doc.setTextColor(30, 41, 59);
        doc.text('Channels', margin, y);
        y += 7;

        doc.setFontSize(9);
        doc.setTextColor(71, 85, 105);
        const chList = eegData.channelLabels.join(', ');
        const lines = doc.splitTextToSize(chList, pageWidth - 2 * margin);
        doc.text(lines, margin, y);
        y += lines.length * 5 + 5;

        // stats
        if (analysisResults.statistics && analysisResults.statistics.length > 0) {
            if (y > 240) { doc.addPage(); y = 20; }

            doc.setFontSize(14);
            doc.setTextColor(30, 41, 59);
            doc.text('Statistical Summary', margin, y);
            y += 8;

            doc.setFontSize(8);
            doc.setFillColor(235, 243, 252);
            doc.rect(margin, y - 4, pageWidth - 2 * margin, 7, 'F');

            const cols = ['Channel', 'Mean', 'Std', 'RMS', 'Min', 'Max', 'P-P'];
            const colWidths = [25, 22, 22, 22, 22, 22, 22];
            let xPos = margin + 2;

            doc.setTextColor(46, 109, 180);
            for (let c = 0; c < cols.length; c++) {
                doc.text(cols[c], xPos, y);
                xPos += colWidths[c];
            }
            y += 6;

            doc.setTextColor(71, 85, 105);
            for (let i = 0; i < Math.min(analysisResults.statistics.length, 25); i++) {
                const s = analysisResults.statistics[i];
                xPos = margin + 2;

                if (y > 280) { doc.addPage(); y = 20; }

                const row = [
                    eegData.channelLabels[i],
                    s.mean.toFixed(2),
                    s.std.toFixed(2),
                    s.rms.toFixed(2),
                    s.min.toFixed(2),
                    s.max.toFixed(2),
                    s.peakToPeak.toFixed(2)
                ];

                for (let c = 0; c < row.length; c++) {
                    doc.text(row[c], xPos, y);
                    xPos += colWidths[c];
                }
                y += 5;
            }
        }

        const canvasIds = ['viewer-canvas', 'spectrum-chart', 'topo-canvas'];
        for (const cId of canvasIds) {
            const canvas = document.getElementById(cId);
            if (canvas && canvas.width > 0 && canvas.height > 0) {
                try {
                    if (y > 200) { doc.addPage(); y = 20; }
                    const imgData = canvas.toDataURL('image/png');
                    const imgW = pageWidth - 2 * margin;
                    const imgH = (canvas.height / canvas.width) * imgW;
                    doc.addImage(imgData, 'PNG', margin, y, imgW, Math.min(imgH, 100));
                    y += Math.min(imgH, 100) + 10;
                } catch (e) {
                    // canvas tainted skip
                }
            }
        }

        const totalPages = doc.getNumberOfPages();
        for (let i = 1; i <= totalPages; i++) {
            doc.setPage(i);
            doc.setFontSize(8);
            doc.setTextColor(148, 163, 184);
            doc.text(`NeuroScope EEG Analysis Report - Page ${i} of ${totalPages}`, pageWidth / 2, 290, { align: 'center' });
        }

        const baseName = eegData.filename.replace(/\.[^.]+$/, '');
        doc.save(`${baseName}_report.pdf`);
        return true;
    },

    exportSVG(canvasId, filename) {
        const canvas = document.getElementById(canvasId);
        if (!canvas) return;

        const width = canvas.width;
        const height = canvas.height;
        const dataUrl = canvas.toDataURL('image/png');

        const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
     width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <title>NeuroScope EEG Signal Visualization</title>
  <desc>Generated by NeuroScope EEG Data Analysis Platform</desc>
  <image width="${width}" height="${height}" xlink:href="${dataUrl}"/>
</svg>`;

        this.downloadFile(svg, filename, 'image/svg+xml');
    },

    exportTimeRangeCSV(eegData, filteredData, startTime, endTime) {
        const { channelLabels, sampleRate } = eegData;
        const data = filteredData || eegData.channelData;

        const { startSample, endSample } = this._sampleBounds(startTime, endTime, sampleRate, data[0].length);

        if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endSample <= startSample) return false;
        const csv = this._buildSignalCSV(channelLabels, data, sampleRate, startSample, endSample);

        const baseName = this._safeBaseName(eegData.filename);
        const startStr = startTime.toFixed(1).replace('.', '_');
        const endStr = endTime.toFixed(1).replace('.', '_');
        return this.downloadFile(csv, `${baseName}_${startStr}s_to_${endStr}s.csv`, 'text/csv;charset=utf-8');
    },

    // export band power CSV
    exportBandPowerCSV(channelLabels, bandPowers, meta = {}) {
        const bandNames = ['delta', 'theta', 'alpha', 'beta', 'gamma'];
        const nyquist = Number(meta.sampleRate) > 0 ? meta.sampleRate / 2 : Infinity;
        // the range actually integrated: a band above Nyquist is cut off there
        const rangeText = band => {
            const high = Math.min(band.high, nyquist);
            if (!(high > band.low)) return 'above Nyquist (not recorded)';
            return `${band.low} to ${Number(high.toFixed(2))} Hz`;
        };
        const scope = meta.scope || {};
        const scopeCells = [
            this._csvCell(scope.mode === 'visible' ? 'visible window' : scope.mode ? 'full recording' : ''),
            this._csvCell(scope.source || ''),
            Number.isFinite(scope.startTime) ? scope.startTime.toFixed(3) : '',
            Number.isFinite(scope.endTime) ? scope.endTime.toFixed(3) : ''
        ].join(',');

        let csv = 'Channel';
        for (const name of bandNames) {
            csv += `,${name}_power_uV2,${name}_range`;
        }
        csv += ',total_power_uV2,scope,signal_source,start_seconds,end_seconds';
        csv += '\n';

        for (let i = 0; i < channelLabels.length; i++) {
            csv += this._csvCell(channelLabels[i]);
            const bp = bandPowers[i];
            let total = 0;
            for (const name of bandNames) {
                const power = bp[name].power;
                total += power;
                csv += `,${power.toPrecision(6)},${rangeText(bp[name])}`;
            }
            csv += `,${total.toPrecision(6)},${scopeCells}`;
            csv += '\n';
        }

        csv += '\n';
        csv += 'Channel';
        for (const name of bandNames) {
            csv += `,${name}_relative_percent`;
        }
        csv += '\n';

        for (let i = 0; i < channelLabels.length; i++) {
            csv += this._csvCell(channelLabels[i]);
            const bp = bandPowers[i];
            const total = bandNames.reduce((s, k) => s + bp[k].power, 0);
            for (const name of bandNames) {
                const pct = total > 0 ? (bp[name].power / total * 100) : 0;
                csv += `,${pct.toFixed(4)}`;
            }
            csv += '\n';
        }

        return this.downloadFile(csv, 'band_power_analysis.csv', 'text/csv;charset=utf-8');
    },

    exportHighResPNG(canvas, filename, multiplier) {
        if (!canvas || canvas.width === 0 || canvas.height === 0) return Promise.resolve(false);
        const rect = canvas.getBoundingClientRect();
        const targetWidth = Math.max(1, Math.round(rect.width * multiplier));
        const targetHeight = Math.max(1, Math.round(rect.height * multiplier));
        const tempCanvas = document.createElement('canvas');
        const ctx = tempCanvas.getContext('2d');
        tempCanvas.width = targetWidth;
        tempCanvas.height = targetHeight;
        ctx.drawImage(canvas, 0, 0, targetWidth, targetHeight);

        return new Promise(resolve => {
            tempCanvas.toBlob(blob => resolve(blob ? this.downloadBlob(blob, filename) : false), 'image/png');
        });
    },

    // export MATLAB-compatible JSON
    exportMATLABJSON(eegData, filteredData, analysisResults, options = {}) {
        const scope = this._resolveSignalScope(eegData, options);
        if (scope.endSample <= scope.startSample || scope.channelIndices.length === 0) return false;
        const output = {
            version: '1.0',
            generator: 'NeuroScope EEG Analysis Platform',
            timestamp: new Date().toISOString(),
            recording: {
                filename: eegData.filename,
                format: eegData.format,
                sampleRate: eegData.sampleRate,
                duration: eegData.duration,
                numSamples: scope.endSample - scope.startSample,
                numChannels: scope.channelLabels.length,
                channelLabels: scope.channelLabels,
                startTime: scope.startTime,
                endTime: scope.endTime,
                signalSource: scope.sourceLabel,
                patient: eegData.metadata.patient,
                recording: eegData.metadata.recording,
                date: eegData.metadata.date,
                time: eegData.metadata.time
            },
            data: {
                signal: scope.channelLabels.map((label, i) => ({
                    channel: label,
                    samples: Array.from(scope.data[i].slice(scope.startSample, scope.endSample))
                }))
            }
        };

        const labelled = this._labelledResults(eegData, analysisResults);
        if (Object.keys(labelled).length) output.analysis = labelled;

        if (analysisResults.hfo) {
            output.analysis = output.analysis || {};
            output.analysis.hfo = analysisResults.hfo;
        }

        const jsonStr = JSON.stringify(output, null, 2);
        const baseName = this._safeBaseName(eegData.filename);
        return this.downloadFile(jsonStr, `${baseName}_matlab.json`, 'application/json');
    },

    exportSessionManifest(eegData, state, extras = {}) {
        const manifest = {
            schemaVersion: 1,
            exportedAt: new Date().toISOString(),
            application: 'NeuroScope',
            recording: {
                filename: eegData.filename,
                format: eegData.format,
                sampleRate: eegData.sampleRate,
                duration: eegData.duration,
                numSamples: eegData.numSamples,
                channelLabels: eegData.channelLabels,
                metadata: eegData.metadata
            },
            workspace: {
                processingState: state.filteredData ? 'filtered' : 'raw',
                selectedChannels: state.selectedChannels.map(index => ({ index, label: eegData.channelLabels[index] })),
                badChannels: (state.badChannels || []).map(index => ({ index, label: eegData.channelLabels[index] })),
                amplitudeScale: state.amplitudeScale,
                timeWindow: state.timeWindow,
                timeOffset: state.timeOffset,
                montage: document.getElementById('montage-select')?.value || 'monopolar',
                tracePalette: state.tracePalette || 'channel',
                viewerGrid: state.viewerGrid || 'standard',
                viewerDensity: state.viewerDensity || 'readable',
                invertPolarity: Boolean(state.invertPolarity)
            },
            annotations: state.annotations || [],
            hfoReview: extras.hfoReview || null,
            analysisHistory: state.analysisHistory || [],
            analysesAvailable: Object.keys(state.analysisResults || {})
        };
        return this.downloadFile(JSON.stringify(manifest, null, 2), `${this._safeBaseName(eegData.filename)}_session.json`, 'application/json');
    },

    exportAnnotationsCSV(eegData, annotations) {
        const rows = ['Onset_seconds,Duration_seconds,Label,Channels,Description,Exclude_from_analysis,Signal_state,Montage,Filter,Created_at'];
        for (const annotation of annotations) {
            rows.push([
                Number(annotation.onset ?? annotation.time ?? 0).toFixed(3),
                Number(annotation.duration || 0).toFixed(3),
                this._csvCell(annotation.type),
                this._csvCell(annotation.channels?.join('|') || ''),
                this._csvCell(annotation.note),
                annotation.excludeFromAnalysis ? 'true' : 'false',
                this._csvCell(annotation.workspaceSnapshot?.signalState || ''),
                this._csvCell(annotation.workspaceSnapshot?.montage || ''),
                this._csvCell(annotation.workspaceSnapshot?.filter?.description || ''),
                this._csvCell(annotation.createdAt)
            ].join(','));
        }
        return this.downloadFile(rows.join('\n') + '\n', `${this._safeBaseName(eegData.filename)}_annotations.csv`, 'text/csv;charset=utf-8');
    },

    exportBIDSEventsTSV(eegData, annotations, hfoEvents = [], hfoRun = null) {
        const header = 'onset\tduration\ttrial_type\tchannel\tdescription\texclude_from_analysis\tsignal_state\tmontage\tfilter';
        const rows = [];
        for (const annotation of annotations) {
            const onset = Number(annotation.onset ?? annotation.time ?? 0);
            rows.push([onset, [
                onset.toFixed(3),
                Number(annotation.duration || 0).toFixed(3),
                this._tsvCell(annotation.type),
                this._tsvCell(annotation.channels?.join('|') || 'n/a'),
                this._tsvCell(annotation.note),
                annotation.excludeFromAnalysis ? 'true' : 'false',
                this._tsvCell(annotation.workspaceSnapshot?.signalState),
                this._tsvCell(annotation.workspaceSnapshot?.montage),
                this._tsvCell(annotation.workspaceSnapshot?.filter?.description)
            ].join('\t')]);
        }
        for (const event of hfoEvents) {
            if (event.source !== 'reviewer' && event.status !== 'accepted') continue;
            rows.push([event.onset, [
                event.onset.toFixed(4),
                (event.offset - event.onset).toFixed(4),
                this._tsvCell(this.hfoTrialType(event, hfoRun)),
                this._tsvCell(event.channel),
                this._tsvCell(event.source === 'reviewer'
                    ? `Marked by hand during NeuroScope HFO review (${event.label})`
                    : `${hfoRun?.detectorLabel || 'Detector'} candidate accepted on review`),
                event.source === 'reviewer' && event.label === 'artifact' ? 'true' : 'false',
                'raw',
                'as recorded',
                this._tsvCell(`band-pass ${event.band.low}-${event.band.high} Hz`)
            ].join('\t')]);
        }
        rows.sort((a, b) => a[0] - b[0]);
        return this.downloadFile([header, ...rows.map(row => row[1])].join('\n') + '\n', `${this._safeBaseName(eegData.filename)}_events.tsv`, 'text/tab-separated-values;charset=utf-8');
    },

    hfoTrialType(event, run) {
        if (event.source === 'reviewer' && event.label === 'artifact') return 'artifact';
        if (event.source === 'reviewer' && event.label === 'uncertain') return 'hfo_uncertain';
        const fromRun = event.source === 'detector' && run && event.runId === run.id;
        const preset = event.band?.key === 'ripple' ? { low: 80, high: 250 }
            : event.band?.key === 'fast_ripple' ? { low: 250, high: 500 } : null;
        if (event.features?.flags?.includes('band-limited') || (fromRun && run.bandLimited)
            || (preset && (event.band.low > preset.low || event.band.high < preset.high))) return 'hfo_band_limited';
        if (event.features?.classification?.cooccurrence === 'ripple_and_fast_ripple') return event.band?.key === 'fast_ripple' ? 'fast_ripple_with_ripple' : 'ripple_with_fast_ripple';
        if (event.band?.key === 'ripple') return 'ripple';
        if (event.band?.key === 'fast_ripple') return 'fast_ripple';
        return 'hfo';
    },

    exportHFOEventsCSV(eegData, events, run) {
        const columns = [
            'event_id', 'channel', 'onset_s', 'offset_s', 'duration_ms', 'source', 'decision', 'label', 'trial_type',
            'band_low_hz', 'band_high_hz', 'peak_frequency_hz', 'cycles', 'peak_amplitude_uv', 'filtered_peak_to_peak_uv',
            'raw_peak_to_peak_uv', 'above_background_sd', 'snr', 'flags', 'detector', 'detector_settings',
            'electrodes', 'line_notches_hz', 'sample_rate_hz', 'reviewed_at',
            'found_by', 'agreement', 'checks', 'promoted_from', 'recording_state',
            'class', 'spike_associated', 'spike_lag_ms', 'cooccurrence', 'artifact_hints', 'spectral_entropy', 'cycle_fano'
        ];
        const number = (value, digits) => Number.isFinite(value) ? value.toFixed(digits) : '';
        const describeParams = params => Object.entries(params || {}).map(([key, value]) => `${key}=${value}`).join(';');
        let settings = run ? describeParams(run.params) : '';
        if (run?.consensus?.members?.length) {
            settings += `;${run.consensus.members.map(member => `${member.detector}:{${describeParams(member.params)}}`).join(';')}`;
        }
        const formatCheck = item => {
            const value = Number.isFinite(item.value) ? (Math.abs(item.value) >= 100 ? item.value.toFixed(0) : item.value.toFixed(2)) : 'n/a';
            return `${item.label}=${value}${item.unit ? ` ${item.unit}` : ''} [${item.pass ? 'pass' : 'fail'}]`;
        };
        const rows = [columns.join(',')];
        for (const event of events.slice().sort((a, b) => a.onset - b.onset)) {
            const features = event.features || {};
            const fromRun = event.source === 'detector' && run && event.runId === run.id;
            rows.push([
                this._csvCell(event.id),
                this._csvCell(event.channel),
                event.onset.toFixed(4),
                event.offset.toFixed(4),
                ((event.offset - event.onset) * 1000).toFixed(1),
                event.source,
                event.source === 'reviewer' ? 'marked' : event.status,
                event.label,
                this._csvCell(this.hfoTrialType(event, run)),
                event.band.low,
                event.band.high,
                number(features.peakFrequency, 1),
                number(features.cycles, 1),
                number(features.peakAmplitude, 3),
                number(features.peakToPeak, 3),
                number(features.rawPeakToPeak, 2),
                number(features.backgroundRatio, 2),
                number(features.snr, 2),
                this._csvCell((features.flags || []).join('|')),
                this._csvCell(fromRun ? run.detectorLabel : event.source === 'reviewer' ? 'manual' : ''),
                this._csvCell(fromRun ? settings : ''),
                this._csvCell(fromRun ? run.electrodes : ''),
                this._csvCell(fromRun ? (run.notches || []).join('|') : ''),
                eegData.sampleRate,
                this._csvCell(event.reviewedAt || ''),
                this._csvCell((features.foundBy || []).join('|')),
                Number.isFinite(features.agreement) ? features.agreement : '',
                this._csvCell((features.criteria || []).map(formatCheck).join(' | ')),
                this._csvCell(event.promotedFrom ? event.promotedFrom.reason : ''),
                this._csvCell(run?.recordingState || 'unknown'),
                this._csvCell(features.classification?.primary || ''),
                features.classification?.spike ? String(Boolean(features.classification.spike.associated)) : '',
                Number.isFinite(features.classification?.spike?.lagMs) ? features.classification.spike.lagMs : '',
                this._csvCell(features.classification?.cooccurrence || ''),
                this._csvCell((features.classification?.artifacts || []).map(item => `${item.kind}: ${item.reason}`).join('|')),
                number(features.spectralEntropy, 3),
                number(features.cycleFano, 3)
            ].join(','));
        }
        return this.downloadFile(rows.join('\n') + '\n', `${this._safeBaseName(eegData.filename)}_hfo_events.csv`, 'text/csv;charset=utf-8');
    },

    exportHFOChannelSummaryCSV(eegData, rows, run) {
        const header = [
            'channel', 'channel_index', 'analysed_min', 'candidates', 'accepted', 'rejected', 'to_review', 'hand_marked_hfo',
            'hand_marked_artifact', 'confirmed', 'confirmed_rate_per_min', 'confirmed_rate_low95', 'confirmed_rate_high95',
            'candidate_rate_per_min', 'reviewed_share', 'detector', 'band_low_hz', 'band_high_hz', 'band_limited', 'recording_state',
            'spike_rate_per_min', 'spike_hfo_candidates'
        ];
        const lines = [header.join(',')];
        for (const row of rows) {
            lines.push([
                this._csvCell(row.channel),
                row.channelIndex,
                row.minutes.toFixed(2),
                row.candidates,
                row.accepted,
                row.rejected,
                row.pending,
                row.marked,
                row.artifact,
                row.confirmed,
                row.confirmedRate.toFixed(4),
                row.confirmedLow.toFixed(4),
                row.confirmedHigh.toFixed(4),
                row.candidateRate.toFixed(4),
                row.reviewedShare === null ? '' : row.reviewedShare.toFixed(3),
                this._csvCell(run?.detectorLabel || ''),
                run?.band?.low ?? '',
                run?.band?.high ?? '',
                run?.bandLimited ? 'true' : 'false',
                this._csvCell(run?.recordingState || 'unknown'),
                Number.isFinite(row.spikeRate) ? row.spikeRate.toFixed(3) : '',
                row.spikeCandidates ?? ''
            ].join(','));
        }
        return this.downloadFile(lines.join('\n') + '\n', `${this._safeBaseName(eegData.filename)}_hfo_channel_rates.csv`, 'text/csv;charset=utf-8');
    },

    // BIDS channel type from the label (and EDF transducer field when there is one)
    bidsChannelType(label, transducer = '') {
        const text = `${label} ${transducer}`.toUpperCase();
        if (/\b(ECG|EKG)/.test(text)) return 'ECG';
        if (/\bEOG|\b(HEOG|VEOG|LOC|ROC)\b/.test(text)) return 'EOG';
        if (/\bEMG|\bCHIN\b/.test(text)) return 'EMG';
        if (/\b(RESP|THOR|ABD|AIRFLOW|NASAL)/.test(text)) return 'RESP';
        if (/\b(TRIG|STI\d*|EVENT|MARKER)\b/.test(text)) return 'TRIG';
        if (/\b(SPO2|SAO2|PULSE|PLETH|HR|BPM|TEMP|PHOTIC|LIGHT|POS|BODY)\b/.test(text)) return 'MISC';
        return 'EEG';
    },

    exportBIDSChannelsTSV(eegData, badChannels = []) {
        const bad = new Set(badChannels);
        const units = eegData.metadata?.channelUnits || [];
        const transducers = eegData.metadata?.channelTransducers || [];
        const rows = ['name\ttype\tunits\tsampling_frequency\tstatus\tstatus_description'];
        eegData.channelLabels.forEach((label, index) => {
            const isBad = bad.has(index);
            rows.push([
                this._tsvCell(label),
                this.bidsChannelType(label, transducers[index]),
                this._tsvCell(units[index] || 'uV'),
                this._tsvCell(EEGParsers.formatRate(eegData.sampleRate)),
                isBad ? 'bad' : 'good',
                isBad ? 'Marked bad during manual NeuroScope review' : 'n/a'
            ].join('\t'));
        });
        return this.downloadFile(rows.join('\n') + '\n', `${this._safeBaseName(eegData.filename)}_channels.tsv`, 'text/tab-separated-values;charset=utf-8');
    },

    exportQualityCSV(eegData, qualityResults) {
        const rows = ['Channel,Start_seconds,End_seconds,Peak_to_peak_uV,Flat_transition_percent,Repeated_extreme_percent,Review_flags'];
        for (const result of qualityResults) {
            rows.push([
                this._csvCell(result.label),
                Number(result.startTime || 0).toFixed(3),
                Number(result.endTime || 0).toFixed(3),
                Number(result.peakToPeak || 0).toFixed(4),
                (Number(result.flatRatio || 0) * 100).toFixed(4),
                (Number(result.repeatedExtremeRatio || 0) * 100).toFixed(4),
                this._csvCell(result.flags?.join('|') || '')
            ].join(','));
        }
        return this.downloadFile(rows.join('\n') + '\n', `${this._safeBaseName(eegData.filename)}_quality_review.csv`, 'text/csv;charset=utf-8');
    },

    exportAnnotationsJSON(eegData, annotations) {
        const output = {
            schemaVersion: 1,
            recording: eegData.filename,
            duration: eegData.duration,
            exportedAt: new Date().toISOString(),
            annotations
        };
        return this.downloadFile(JSON.stringify(output, null, 2), `${this._safeBaseName(eegData.filename)}_annotations.json`, 'application/json');
    },

    exportAnnotatedSignalBundle(eegData, filteredData, annotation, currentFilter = null) {
        if (!eegData || !annotation || Number(annotation.duration) <= 0) return false;
        const startTime = Math.max(0, Number(annotation.onset) || 0);
        const endTime = Math.min(eegData.duration, startTime + Number(annotation.duration));
        const { startSample, endSample } = this._sampleBounds(startTime, endTime, eegData.sampleRate, eegData.numSamples);
        if (endSample <= startSample) return false;

        const affectedLabels = Array.isArray(annotation.channels) && annotation.channels.length
            ? new Set(annotation.channels)
            : null;
        const channelIndices = eegData.channelLabels
            .map((label, index) => ({ label, index }))
            .filter(item => !affectedLabels || affectedLabels.has(item.label));
        if (!channelIndices.length) return false;

        // Export the filtered samples only if the filter in use now is the one the annotation was
        // made with; otherwise the bundle would label a different filter's output as its data.
        const snapshot = annotation.workspaceSnapshot || {};
        const wantedFilter = snapshot.filter?.description || null;
        const activeFilter = currentFilter?.description || null;
        const wantsFiltered = snapshot.signalState === 'filtered';
        const useFiltered = Boolean(wantsFiltered && filteredData && (!wantedFilter || wantedFilter === activeFilter));
        const sourceData = useFiltered ? filteredData : eegData.channelData;
        const output = {
            schemaVersion: 1,
            application: 'NeuroScope',
            exportedAt: new Date().toISOString(),
            recording: {
                filename: eegData.filename,
                format: eegData.format,
                sampleRate: eegData.sampleRate,
                duration: eegData.duration
            },
            annotation,
            exclusionPolicy: annotation.excludeFromAnalysis
                ? 'Flagged as metadata only; NeuroScope did not remove samples from analyses'
                : 'Not flagged for exclusion',
            signal: {
                source: useFiltered ? 'filtered' : 'raw',
                filter: useFiltered ? activeFilter : null,
                note: wantsFiltered && !useFiltered
                    ? `The annotation was made on filtered data (${wantedFilter || 'filter not recorded'}), which is not the filter applied now, so raw samples are exported.`
                    : null,
                units: 'uV',
                sampleRate: eegData.sampleRate,
                startTime,
                endTime,
                channels: channelIndices.map(({ label, index }) => ({
                    label,
                    data: Array.from(sourceData[index].slice(startSample, endSample))
                }))
            }
        };
        const range = `${startTime.toFixed(3)}s-${endTime.toFixed(3)}s`;
        return this.downloadFile(
            JSON.stringify(output, null, 2),
            `${this._safeBaseName(eegData.filename)}_${range}_annotated_signal.json`,
            'application/json'
        );
    },

    exportWorkflowHistory(eegData, history = []) {
        if (!eegData || !history.length) return false;
        const output = {
            schemaVersion: 1,
            application: 'NeuroScope',
            exportedAt: new Date().toISOString(),
            recording: {
                filename: eegData.filename,
                format: eegData.format,
                sampleRate: eegData.sampleRate,
                duration: eegData.duration,
                channelLabels: eegData.channelLabels
            },
            notes: {
                exclusionPolicy: 'Exclusion flags are provenance metadata and are not automatically removed from analyses',
                mnePython: 'Script generation is not implemented in this version'
            },
            steps: history.map(({ id, timestamp, action, summary, before, after, reversible, undone }) => ({
                id,
                timestamp,
                action,
                summary,
                before,
                after,
                reversible: Boolean(reversible),
                undone: Boolean(undone)
            }))
        };
        return this.downloadFile(
            JSON.stringify(output, null, 2),
            `${this._safeBaseName(eegData.filename)}_workflow.json`,
            'application/json'
        );
    }
};
