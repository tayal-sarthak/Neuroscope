// neuroScope: signals spectrum topo spectrogram
const EEGVisualization = {
    channelColors: [
        '#315AEF', '#D1495B', '#14866D', '#D97706', '#7C4DCE',
        '#008C95', '#D65A31', '#2878B5', '#B83280', '#0E7490',
        '#6B8E23', '#C2410C', '#475569', '#8B5E3C', '#65A30D',
        '#B45309', '#5B5FC7', '#0F766E', '#B4233C'
    ],

    bandColors: {
        delta: '#8B5CF6',
        theta: '#06B6D4',
        alpha: '#10B981',
        beta: '#F59E0B',
        gamma: '#EF4444'
    },

    annotationColors: {
        eye_blink: '#2878B5',
        muscle_artifact: '#7657A8',
        bad_electrode: '#C73E4D',
        clinical_event: '#7C3AED',
        uncertain: '#B36A00',
        bad_artifact: '#C73E4D',
        signal_quality: '#B36A00',
        observation: '#315AEF'
    },

    _annotationColor(type) {
        return this.annotationColors[type] || this.annotationColors.observation;
    },

    // draw signals canvas
    drawSignals(canvas, eegData, options = {}) {
        const ctx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        const container = canvas.parentElement;
        const containerStyle = window.getComputedStyle(container);
        const width = Math.max(1, container.clientWidth
            - parseFloat(containerStyle.paddingLeft || 0)
            - parseFloat(containerStyle.paddingRight || 0));

        canvas.width = width * dpr;
        canvas.height = (options.height || 500) * dpr;
        canvas.style.width = width + 'px';
        canvas.style.height = (options.height || 500) + 'px';
        ctx.scale(dpr, dpr);

        const height = options.height || 500;

        const {
            channelData, channelLabels, sampleRate,
            selectedChannels = null,
            amplitudeScale = 1,
            badChannels = [],
            tracePalette = 'channel',
            gridMode = 'standard',
            invertPolarity = false,
            timeWindow = 10,
            timeOffset = 0,
            montage = 'monopolar'
        } = { ...eegData, ...options };

        const channels = selectedChannels || Array.from({ length: channelLabels.length }, (_, i) => i);
        const numChannels = channels.length;
        if (numChannels === 0) return;

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);

        const leftMargin = 70;
        const rightMargin = 50;
        const topMargin = 10;
        const bottomMargin = 35;

        const plotWidth = width - leftMargin - rightMargin;
        const plotHeight = height - topMargin - bottomMargin;
        const channelHeight = plotHeight / numChannels;

        const startSample = Math.floor(timeOffset * sampleRate);
        const samplesInView = Math.floor(timeWindow * sampleRate);
        const endSample = Math.min(startSample + samplesInView, channelData[0].length);

        const samplesPerPixel = samplesInView / Math.max(1, plotWidth);

        if (gridMode !== 'off') {
            ctx.strokeStyle = gridMode === 'fine' ? '#E8EEF5' : '#F0F3F7';
            ctx.lineWidth = 1;
            const subdivisions = gridMode === 'fine' ? 2 : 1;
            for (let i = 0; i <= numChannels * subdivisions; i++) {
                const y = topMargin + i * channelHeight / subdivisions;
                ctx.beginPath();
                ctx.moveTo(leftMargin, y);
                ctx.lineTo(width - rightMargin, y);
                ctx.stroke();
            }
        }

        const timeGridStep = this._niceTimeStep(timeWindow) / (gridMode === 'fine' ? 2 : 1);
        const startTime = Math.ceil(timeOffset / timeGridStep) * timeGridStep;
        const timePrecision = options.timePrecision !== undefined ? options.timePrecision : 1;

        ctx.strokeStyle = '#E8EDF3';
        ctx.fillStyle = '#687A8F';
        ctx.font = '10px Inter, sans-serif';
        ctx.textAlign = 'center';

        for (let t = startTime; t <= timeOffset + timeWindow + timeGridStep * 0.01; t += timeGridStep) {
            const x = leftMargin + ((t - timeOffset) / timeWindow) * plotWidth;
            if (x < leftMargin - 5 || x > width - rightMargin + 5) continue;
            if (gridMode !== 'off') {
                ctx.beginPath();
                ctx.moveTo(x, topMargin);
                ctx.lineTo(x, height - bottomMargin);
                ctx.stroke();
            }

            const labelText = this._formatTime(t, timePrecision);
            const textW = ctx.measureText(labelText).width;
            if (x - textW / 2 >= leftMargin - 10 && x + textW / 2 <= width - 5) {
                ctx.fillText(labelText, x, height - bottomMargin + 14);
            }
        }

        for (let ch = 0; ch < numChannels; ch++) {
            const chIdx = channels[ch];
            const data = channelData[chIdx];
            const centerY = topMargin + (ch + 0.5) * channelHeight;
            const color = tracePalette === 'blue'
                ? '#315AEF'
                : tracePalette === 'ink'
                    ? '#14233A'
                    : this.channelColors[chIdx % this.channelColors.length];
            const isBad = badChannels.includes(chIdx);

            ctx.fillStyle = isBad ? '#B4233C' : '#64748B';
            ctx.font = '11px Inter, sans-serif';
            ctx.textAlign = 'right';
            ctx.fillText(channelLabels[chIdx], leftMargin - 8, centerY + 4);

            ctx.strokeStyle = isBad ? '#C73E4D' : color;
            ctx.lineWidth = 1;
            ctx.setLineDash(isBad ? [4, 3] : []);
            ctx.beginPath();

            // centre on the visible-window mean so DC offsets do not pin the trace to the clamp
            const offset = this._windowMean(data, startSample, endSample);
            const gain = (invertPolarity ? -1 : 1) * amplitudeScale * channelHeight * 0.003;
            const laneTop = topMargin + ch * channelHeight + 2;
            const laneBottom = topMargin + (ch + 1) * channelHeight - 2;
            this._traceMinMax(ctx, data, startSample, endSample, samplesPerPixel,
                s => leftMargin + ((s - startSample) / samplesInView) * plotWidth,
                v => Math.max(laneTop, Math.min(laneBottom, centerY - (v - offset) * gain)));
            ctx.stroke();
            ctx.setLineDash([]);
        }

        ctx.strokeStyle = '#E2E8F0';
        ctx.lineWidth = 1;
        ctx.strokeRect(leftMargin, topMargin, plotWidth, plotHeight);

        const scaleBarHeight = 50;
        const scaleBarAmplitude = (scaleBarHeight / (channelHeight * 0.003 * amplitudeScale));
        ctx.strokeStyle = '#687A8F';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(width - rightMargin + 5, topMargin + 10);
        ctx.lineTo(width - rightMargin + 5, topMargin + 10 + scaleBarHeight);
        ctx.stroke();

        ctx.fillStyle = '#687A8F';
        ctx.font = '9px Inter, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(this._formatAmplitude(scaleBarAmplitude), width - rightMargin + 8, topMargin + 10 + scaleBarHeight / 2 + 3);

        this._updateChannelLabels(channels, channelLabels, channelHeight, topMargin);
    },

    drawSignalOverview(canvas, overview, options = {}) {
        const ctx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        const width = Math.max(1, canvas.parentElement.clientWidth - 24);
        const height = 54;
        canvas.width = width * dpr;
        canvas.height = height * dpr;
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
        ctx.scale(dpr, dpr);
        ctx.fillStyle = '#F8FAFC';
        ctx.fillRect(0, 0, width, height);

        const signal = overview.signal;
        if (signal?.length) {
            let peak = 0;
            const peakStep = Math.max(1, Math.floor(signal.length / 4000));
            for (let i = 0; i < signal.length; i += peakStep) peak = Math.max(peak, Math.abs(signal[i]));
            peak = peak || 1;
            ctx.strokeStyle = '#6A7F9B';
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let x = 0; x < width; x++) {
                const start = Math.floor(x / width * signal.length);
                const end = Math.max(start + 1, Math.floor((x + 1) / width * signal.length));
                let min = Infinity;
                let max = -Infinity;
                for (let i = start; i < end; i++) {
                    min = Math.min(min, signal[i]);
                    max = Math.max(max, signal[i]);
                }
                const y1 = height / 2 - max / peak * (height * 0.34);
                const y2 = height / 2 - min / peak * (height * 0.34);
                ctx.moveTo(x + 0.5, y1);
                ctx.lineTo(x + 0.5, y2);
            }
            ctx.stroke();
        }

        for (const annotation of options.annotations || []) {
            const x = annotation.onset / overview.duration * width;
            const annotationWidth = Math.max(2, annotation.duration / overview.duration * width);
            ctx.fillStyle = `${this._annotationColor(annotation.type)}78`;
            ctx.fillRect(x, 5, annotationWidth, height - 10);
        }

        const viewportX = options.timeOffset / overview.duration * width;
        const viewportWidth = Math.max(3, Math.min(width, options.timeWindow / overview.duration * width));
        ctx.fillStyle = 'rgba(49, 90, 239, 0.12)';
        ctx.fillRect(viewportX, 0, viewportWidth, height);
        ctx.strokeStyle = '#315AEF';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(viewportX + 0.75, 0.75, Math.max(1, viewportWidth - 1.5), height - 1.5);
    },

    getSignalPlotGeometry(width, height) {
        const left = 70;
        const rightMargin = 50;
        const top = 10;
        const bottomMargin = 35;
        return {
            left,
            right: width - rightMargin,
            top,
            bottom: height - bottomMargin,
            width: Math.max(1, width - left - rightMargin),
            height: Math.max(1, height - top - bottomMargin)
        };
    },

    drawSignalOverlay(canvas, options = {}) {
        if (!canvas?.parentElement) return;
        const baseCanvas = document.getElementById('viewer-canvas');
        const rect = baseCanvas.getBoundingClientRect();
        const width = rect.width;
        const height = rect.height;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.max(1, Math.round(width * dpr));
        canvas.height = Math.max(1, Math.round(height * dpr));
        canvas.style.width = width + 'px';
        canvas.style.height = height + 'px';
        canvas.style.left = baseCanvas.offsetLeft + 'px';
        canvas.style.top = baseCanvas.offsetTop + 'px';

        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, width, height);

        const geometry = this.getSignalPlotGeometry(width, height);
        const { timeOffset = 0, timeWindow = 10, hover, cursorTime, selection, annotations = [] } = options;
        const toX = time => geometry.left + ((time - timeOffset) / timeWindow) * geometry.width;
        const visibleEnd = timeOffset + timeWindow;

        ctx.save();
        ctx.beginPath();
        ctx.rect(geometry.left, geometry.top, geometry.width, geometry.height);
        ctx.clip();

        for (const annotation of annotations) {
            const onset = Number(annotation.onset ?? annotation.time ?? 0);
            const duration = Math.max(0, Number(annotation.duration || 0));
            const end = onset + duration;
            if (end < timeOffset || onset > visibleEnd) continue;
            const color = this._annotationColor(annotation.type);
            const x1 = toX(Math.max(timeOffset, onset));
            const x2 = duration > 0 ? toX(Math.min(visibleEnd, end)) : x1;
            ctx.fillStyle = color + '20';
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.5;
            if (duration > 0) {
                ctx.fillRect(x1, geometry.top, Math.max(2, x2 - x1), geometry.height);
                ctx.strokeRect(x1, geometry.top, Math.max(2, x2 - x1), geometry.height);
            } else {
                ctx.beginPath();
                ctx.moveTo(x1, geometry.top);
                ctx.lineTo(x1, geometry.bottom);
                ctx.stroke();
            }
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.moveTo(x1 - 5, geometry.top);
            ctx.lineTo(x1 + 5, geometry.top);
            ctx.lineTo(x1, geometry.top + 7);
            ctx.closePath();
            ctx.fill();
        }

        if (selection) {
            const x1 = toX(selection.start);
            const x2 = toX(selection.end);
            ctx.fillStyle = 'rgba(37, 99, 235, 0.12)';
            ctx.fillRect(x1, geometry.top, Math.max(1, x2 - x1), geometry.height);
            ctx.strokeStyle = '#2563EB';
            ctx.lineWidth = 1.5;
            ctx.strokeRect(x1, geometry.top, Math.max(1, x2 - x1), geometry.height);
        }

        if (cursorTime !== null && cursorTime >= timeOffset && cursorTime <= visibleEnd) {
            const x = toX(cursorTime);
            ctx.strokeStyle = '#10243E';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(x, geometry.top);
            ctx.lineTo(x, geometry.bottom);
            ctx.stroke();
        }

        if (hover && hover.time >= timeOffset && hover.time <= visibleEnd) {
            const x = toX(hover.time);
            ctx.strokeStyle = 'rgba(37, 99, 235, 0.7)';
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(x, geometry.top);
            ctx.lineTo(x, geometry.bottom);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.fillStyle = '#FFFFFF';
            ctx.strokeStyle = '#2563EB';
            ctx.beginPath();
            ctx.arc(hover.x, hover.y, 3.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        }

        ctx.restore();
    },

    _updateChannelLabels(channels, labels, channelHeight, topMargin) {
        const container = document.getElementById('viewer-labels');
        if (!container) return;
        container.innerHTML = '';
    },

    _formatTime(seconds, precision) {
        if (precision === undefined) precision = 1;
        if (precision === 0) return Math.round(seconds) + 's';
        return seconds.toFixed(precision) + 's';
    },

    _niceTimeStep(timeWindow) {
        const approxSteps = 8;
        const rough = timeWindow / approxSteps;
        const mag = Math.pow(10, Math.floor(Math.log10(rough)));
        const normalized = rough / mag;

        let step;
        if (normalized < 1.5) step = 1;
        else if (normalized < 3.5) step = 2;
        else if (normalized < 7.5) step = 5;
        else step = 10;

        return step * mag;
    },

    // draw filtered original comparison
    drawFilterComparison(canvas, originalData, filteredData, channelLabel, sampleRate, options = {}) {
        const ctx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.parentElement.getBoundingClientRect();

        canvas.width = rect.width * dpr;
        canvas.height = (options.height || 400) * dpr;
        canvas.style.width = rect.width + 'px';
        canvas.style.height = (options.height || 400) + 'px';
        ctx.scale(dpr, dpr);

        const width = rect.width;
        const height = options.height || 400;
        const margin = { left: 60, right: 20, top: 30, bottom: 40 };

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);

        const plotW = width - margin.left - margin.right;
        const plotH = height - margin.top - margin.bottom;
        const halfH = plotH / 2;

        const totalDuration = originalData.length / sampleRate;
        const timeWindow = Math.min(options.timeWindow || totalDuration, totalDuration);
        const timeOffset = Math.min(options.timeOffset || 0, Math.max(0, totalDuration - timeWindow));
        const ampScale = options.amplitudeScale || 1;

        const startSample = Math.floor(timeOffset * sampleRate);
        const endSample = Math.min(originalData.length, Math.floor((timeOffset + timeWindow) * sampleRate));
        const showSamples = endSample - startSample;
        const samplesPerPixel = showSamples / Math.max(1, plotW);
        // each trace is centred on its own window mean, as in the signal viewer
        const originalMean = this._windowMean(originalData, startSample, endSample);
        const filteredMean = this._windowMean(filteredData, startSample, endSample);

        let maxAmp = 0;
        for (let i = startSample; i < endSample; i++) {
            const a = Math.abs(originalData[i] - originalMean);
            const b = Math.abs(filteredData[i] - filteredMean);
            if (a > maxAmp) maxAmp = a;
            if (b > maxAmp) maxAmp = b;
        }
        maxAmp = maxAmp || 1;
        maxAmp = maxAmp / ampScale;
        const xOf = s => margin.left + ((s - startSample) / showSamples) * plotW;
        const yOf = (v, mean) => Math.max(margin.top, Math.min(margin.top + plotH,
            margin.top + halfH - ((v - mean) / maxAmp) * halfH * 0.8));

        ctx.fillStyle = '#64748B';
        ctx.font = '11px Inter, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(`Channel · ${channelLabel}`, margin.left, 18);

        ctx.fillStyle = '#8A99AA';
        ctx.fillRect(width - 180, 8, 10, 10);
        ctx.fillStyle = '#64748B';
        ctx.fillText('Raw', width - 165, 17);

        ctx.fillStyle = '#315AEF';
        ctx.fillRect(width - 90, 8, 10, 10);
        ctx.fillStyle = '#64748B';
        ctx.fillText('Filtered', width - 75, 17);

        ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        this._traceMinMax(ctx, originalData, startSample, endSample, samplesPerPixel,
            xOf, v => yOf(v, originalMean));
        ctx.stroke();

        ctx.strokeStyle = '#315AEF';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        this._traceMinMax(ctx, filteredData, startSample, endSample, samplesPerPixel,
            xOf, v => yOf(v, filteredMean));
        ctx.stroke();

        ctx.strokeStyle = '#E2E8F0';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(margin.left, margin.top + halfH);
        ctx.lineTo(width - margin.right, margin.top + halfH);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.strokeStyle = '#E2E8F0';
        ctx.lineWidth = 1;
        ctx.strokeRect(margin.left, margin.top, plotW, plotH);

        ctx.fillStyle = '#687A8F';
        ctx.font = '10px Inter, sans-serif';
        const timeLen = showSamples / sampleRate;
        const numTimeLabels = Math.min(8, Math.max(3, Math.ceil(timeLen)));
        for (let i = 0; i <= numTimeLabels; i++) {
            const t = timeOffset + (i / numTimeLabels) * timeLen;
            const x = margin.left + (i / numTimeLabels) * plotW;
            const labelText = this._formatTime(t, 1);
            if (i === 0) {
                ctx.textAlign = 'left';
            } else if (i === numTimeLabels) {
                ctx.textAlign = 'right';
            } else {
                ctx.textAlign = 'center';
            }
            ctx.fillText(labelText, x, height - margin.bottom + 16);
        }

        // ±maxAmp sits at 80% of the half height, where the traces put it
        const ampText = this._formatAmplitude(maxAmp);
        ctx.textAlign = 'right';
        ctx.fillText('+' + ampText, margin.left - 6, margin.top + halfH * 0.2 + 4);
        ctx.fillText('0', margin.left - 6, margin.top + halfH + 4);
        ctx.fillText('-' + ampText, margin.left - 6, margin.top + halfH * 1.8 + 4);
    },

    _windowMean(data, start, end) {
        let sum = 0;
        let count = 0;
        for (let i = start; i < end; i++) {
            const v = data[i];
            if (Number.isFinite(v)) { sum += v; count++; }
        }
        return count ? sum / count : 0;
    },

    // add a trace to the current path, keeping each pixel column's min and max so
    // spikes narrower than a column are never dropped
    _traceMinMax(ctx, data, start, end, samplesPerPixel, xOf, yOf) {
        if (end <= start) return;
        if (!(samplesPerPixel > 2)) {
            ctx.moveTo(xOf(start), yOf(data[start]));
            for (let s = start + 1; s < end; s++) ctx.lineTo(xOf(s), yOf(data[s]));
            return;
        }
        let first = true;
        let colStart = start;
        for (let column = 1; colStart < end; column++) {
            const colEnd = Math.min(end, start + Math.round(column * samplesPerPixel));
            if (colEnd <= colStart) continue;
            let minS = colStart;
            let maxS = colStart;
            for (let s = colStart + 1; s < colEnd; s++) {
                const v = data[s];
                if (v < data[minS]) minS = s;
                if (v > data[maxS]) maxS = s;
            }
            const a = Math.min(minS, maxS);
            const b = Math.max(minS, maxS);
            if (first) {
                ctx.moveTo(xOf(a), yOf(data[a]));
                first = false;
            } else {
                ctx.lineTo(xOf(a), yOf(data[a]));
            }
            if (b !== a) ctx.lineTo(xOf(b), yOf(data[b]));
            colStart = colEnd;
        }
    },

    _formatAmplitude(value) {
        const abs = Math.abs(value);
        const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : abs >= 1 ? 2 : 3;
        return `${value.toFixed(digits)} µV`;
    },

    // draw freq response mag db
    drawFrequencyResponse(canvas, freqs, magnitude, options = {}) {
        const ctx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.parentElement.getBoundingClientRect();

        const width = rect.width;
        const height = options.height || 320;

        canvas.width = width * dpr;
        canvas.height = height * dpr;
        canvas.style.width = width + 'px';
        canvas.style.height = height + 'px';
        ctx.scale(dpr, dpr);

        const margin = { left: 55, right: 20, top: 20, bottom: 45 };
        const plotW = width - margin.left - margin.right;
        const plotH = height - margin.top - margin.bottom;

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);

        const fMin = freqs[0];
        const fMax = freqs[freqs.length - 1];
        const logMin = Math.log10(Math.max(fMin, 0.1));
        const logMax = Math.log10(fMax);

        const dbMin = -80;
        const dbMax = 5;

        ctx.strokeStyle = '#E8EDF3';
        ctx.lineWidth = 1;

        ctx.fillStyle = '#687A8F';
        ctx.font = '9px Inter, sans-serif';
        ctx.textAlign = 'right';
        for (let db = dbMin; db <= dbMax; db += 10) {
            const yy = margin.top + plotH - ((db - dbMin) / (dbMax - dbMin)) * plotH;
            ctx.beginPath();
            ctx.moveTo(margin.left, yy);
            ctx.lineTo(margin.left + plotW, yy);
            ctx.stroke();
            ctx.fillText(db + ' dB', margin.left - 5, yy + 3);
        }

        ctx.textAlign = 'center';
        const freqTicks = [0.1, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500];
        for (const ft of freqTicks) {
            if (ft < fMin || ft > fMax) continue;
            const xx = margin.left + ((Math.log10(ft) - logMin) / (logMax - logMin)) * plotW;
            ctx.beginPath();
            ctx.moveTo(xx, margin.top);
            ctx.lineTo(xx, margin.top + plotH);
            ctx.stroke();
            ctx.fillText(ft >= 1 ? ft.toFixed(0) : ft.toFixed(1), xx, height - margin.bottom + 14);
        }

        ctx.fillStyle = '#64748B';
        ctx.font = '10px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Frequency (Hz)', margin.left + plotW / 2, height - 5);

        ctx.save();
        ctx.translate(12, margin.top + plotH / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText('Magnitude (dB)', 0, 0);
        ctx.restore();

        const y3db = margin.top + plotH - ((-3 - dbMin) / (dbMax - dbMin)) * plotH;
        ctx.strokeStyle = '#F59E0B';
        ctx.lineWidth = 1;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(margin.left, y3db);
        ctx.lineTo(margin.left + plotW, y3db);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#F59E0B';
        ctx.font = '9px Inter, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText('-3 dB', margin.left + plotW + 2, y3db + 3);

        if (options.filterType && options.params) {
            ctx.fillStyle = 'rgba(49, 90, 239, 0.08)';
            const p = options.params;
            let shadeLeft = margin.left;
            let shadeRight = margin.left + plotW;

            if (options.filterType === 'bandpass') {
                shadeLeft = margin.left + ((Math.log10(Math.max(p.low, fMin)) - logMin) / (logMax - logMin)) * plotW;
                shadeRight = margin.left + ((Math.log10(Math.min(p.high, fMax)) - logMin) / (logMax - logMin)) * plotW;
            } else if (options.filterType === 'highpass') {
                shadeLeft = margin.left + ((Math.log10(Math.max(p.low, fMin)) - logMin) / (logMax - logMin)) * plotW;
            } else if (options.filterType === 'lowpass') {
                shadeRight = margin.left + ((Math.log10(Math.min(p.high, fMax)) - logMin) / (logMax - logMin)) * plotW;
            }

            ctx.fillRect(shadeLeft, margin.top, shadeRight - shadeLeft, plotH);
        }

        ctx.strokeStyle = '#315AEF';
        ctx.lineWidth = 2;
        ctx.beginPath();
        let first = true;
        for (let i = 0; i < freqs.length; i++) {
            const f = freqs[i];
            if (f <= 0) continue;
            const xx = margin.left + ((Math.log10(f) - logMin) / (logMax - logMin)) * plotW;
            const db = Math.max(dbMin, Math.min(dbMax, magnitude[i]));
            const yy = margin.top + plotH - ((db - dbMin) / (dbMax - dbMin)) * plotH;

            if (first) { ctx.moveTo(xx, yy); first = false; }
            else ctx.lineTo(xx, yy);
        }
        ctx.stroke();

        const y0db = margin.top + plotH - ((0 - dbMin) / (dbMax - dbMin)) * plotH;
        ctx.strokeStyle = '#CBD5E1';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(margin.left, y0db);
        ctx.lineTo(margin.left + plotW, y0db);
        ctx.stroke();

        ctx.strokeStyle = '#E2E8F0';
        ctx.lineWidth = 1;
        ctx.strokeRect(margin.left, margin.top, plotW, plotH);
    },

    // draw spectrogram
    drawSpectrogram(canvas, spectrogramData, options = {}) {
        const { spectrogram, times, freqs } = spectrogramData;
        const colormap = options.colormap || 'viridis';

        const ctx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.parentElement.getBoundingClientRect();

        const canvasW = (rect.width - 80);
        const canvasH = 300;

        canvas.width = canvasW * dpr;
        canvas.height = canvasH * dpr;
        canvas.style.width = canvasW + 'px';
        canvas.style.height = canvasH + 'px';
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const margin = { left: 50, right: 10, top: 10, bottom: 30 };
        const plotW = canvasW - margin.left - margin.right;
        const plotH = canvasH - margin.top - margin.bottom;

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvasW, canvasH);

        if (!spectrogram || spectrogram.length === 0 || !spectrogram[0] || spectrogram[0].length === 0) {
            ctx.strokeStyle = '#64748B';
            ctx.lineWidth = 1;
            ctx.strokeRect(margin.left, margin.top, plotW, plotH);
            return;
        }

        const { min: minVal, max: maxVal } = this.spectrogramRange(spectrogram);

        const numFrames = spectrogram.length;
        const numBins = spectrogram[0].length;

        const off = document.createElement('canvas');
        off.width = Math.max(1, Math.ceil(plotW));
        off.height = Math.max(1, Math.ceil(plotH));
        const offCtx = off.getContext('2d');
        const imgData = offCtx.createImageData(off.width, off.height);

        // every frame and bin gets an equal-sized cell; the top row is the highest bin
        for (let y = 0; y < off.height; y++) {
            const b = Math.min(numBins - 1, Math.max(0, Math.floor((1 - (y + 0.5) / off.height) * numBins)));
            for (let x = 0; x < off.width; x++) {
                const f = Math.min(numFrames - 1, Math.max(0, Math.floor(((x + 0.5) / off.width) * numFrames)));
                const val = spectrogram[f][b];
                const norm = isFinite(val) ? (val - minVal) / (maxVal - minVal + 1e-10) : 0;
                const color = this._colormap(norm, colormap);
                const idx = (y * off.width + x) * 4;
                imgData.data[idx] = color[0];
                imgData.data[idx + 1] = color[1];
                imgData.data[idx + 2] = color[2];
                imgData.data[idx + 3] = 255;
            }
        }

        offCtx.putImageData(imgData, 0, 0);
        ctx.drawImage(off, margin.left, margin.top, plotW, plotH);
        ctx.strokeStyle = '#64748B';
        ctx.lineWidth = 1;
        ctx.strokeRect(margin.left, margin.top, plotW, plotH);

        // cells are centred on their frame time and bin frequency, so the axes run edge to edge
        const timeStep = spectrogramData.timeStep
            ?? (times.length > 1 ? (times[times.length - 1] - times[0]) / (times.length - 1) : 0);
        const freqStep = spectrogramData.freqStep
            ?? (freqs.length > 1 ? (freqs[freqs.length - 1] - freqs[0]) / (freqs.length - 1) : 0);
        const tStart = times[0] - timeStep / 2;
        const tEnd = times[times.length - 1] + timeStep / 2;
        const fStart = Math.max(0, freqs[0] - freqStep / 2);
        const fEnd = freqs[freqs.length - 1] + freqStep / 2;

        ctx.fillStyle = '#64748B';
        ctx.font = '10px Inter, sans-serif';
        ctx.textAlign = 'center';
        const numTLabels = 6;
        for (let i = 0; i <= numTLabels; i++) {
            const t = tStart + (i / numTLabels) * (tEnd - tStart);
            const x = margin.left + (i / numTLabels) * plotW;
            const labelText = this._formatTime(t, 1);
            const textW = ctx.measureText(labelText).width;
            if (x - textW / 2 >= margin.left - 10 && x + textW / 2 <= canvasW - 5) {
                ctx.fillText(labelText, x, canvasH - margin.bottom + 16);
            }
        }

        ctx.textAlign = 'right';
        const numFreqLabels = 5;
        const freqDigits = fEnd - fStart < 10 ? 1 : 0;
        for (let i = 0; i <= numFreqLabels; i++) {
            const f = fStart + (i / numFreqLabels) * (fEnd - fStart);
            const y = margin.top + plotH - (i / numFreqLabels) * plotH;
            ctx.fillText(f.toFixed(freqDigits) + ' Hz', margin.left - 4, y + 3);
        }

        ctx.save();
        ctx.translate(12, margin.top + plotH / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = 'center';
        ctx.fillText('Frequency (Hz)', 0, 0);
        ctx.restore();
        return { min: minVal, max: maxVal };
    },

    // Colour limits for a spectrogram in dB: the 1st to 99.5th percentile of the real values.
    // Bins at the numerical floor (exactly flat stretches) are left out, so a single dropout
    // or a single artifact cannot squeeze everything else into a few colours.
    spectrogramRange(spectrogram) {
        const values = [];
        for (const frame of spectrogram || []) {
            for (const v of frame) {
                if (Number.isFinite(v) && v > -190) values.push(v);
            }
        }
        if (!values.length) return { min: -200, max: -190 };
        values.sort((a, b) => a - b);
        const at = q => values[Math.min(values.length - 1, Math.max(0, Math.round(q * (values.length - 1))))];
        let min = at(0.01);
        let max = at(0.995);
        if (!(max > min)) {
            min = values[0];
            max = values[values.length - 1];
        }
        if (!(max > min)) {
            min -= 1;
            max += 1;
        }
        return { min, max };
    },

    // draw colorbar spectrogram
    drawColorbar(canvas, minVal, maxVal, colormap = 'viridis') {
        const ctx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;

        canvas.width = 40 * dpr;
        canvas.height = 300 * dpr;
        canvas.style.width = '40px';
        canvas.style.height = '300px';
        ctx.scale(dpr, dpr);

        const barW = 15;
        const barH = 260;
        const barX = 2;
        const barY = 20;

        for (let i = 0; i < barH; i++) {
            const norm = 1 - i / barH;
            const color = this._colormap(norm, colormap);
            ctx.fillStyle = `rgb(${color[0]},${color[1]},${color[2]})`;
            ctx.fillRect(barX, barY + i, barW, 1);
        }

        ctx.strokeStyle = '#64748B';
        ctx.strokeRect(barX, barY, barW, barH);

        ctx.fillStyle = '#64748B';
        ctx.font = '9px Inter, sans-serif';
        ctx.textAlign = 'left';
        const digits = maxVal - minVal < 5 ? 1 : 0;
        ctx.fillText(maxVal.toFixed(digits), barX + barW + 3, barY + 8);
        ctx.fillText(((maxVal + minVal) / 2).toFixed(digits), barX + barW + 3, barY + barH / 2 + 3);
        ctx.fillText(minVal.toFixed(digits), barX + barW + 3, barY + barH);
        ctx.fillText('dB', barX + barW + 3, barY - 6);
    },

    // draw topo head map
    drawTopoMap(canvas, channelLabels, values, options = {}) {
        const ctx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        const size = 500;

        canvas.width = size * dpr;
        canvas.height = size * dpr;
        canvas.style.width = size + 'px';
        canvas.style.height = size + 'px';
        ctx.scale(dpr, dpr);

        const cx = size / 2;
        const cy = size / 2;
        const headRadius = size * 0.38;

        const electrodePositions = EEGAnalysis.electrodePositions2D();

        const electrodes = [];
        const placed = new Set();
        for (let i = 0; i < channelLabels.length; i++) {
            const name = EEGAnalysis.standardElectrodeName(channelLabels[i]);
            const pos = name ? electrodePositions[name] : null;
            // T3/T7 etc. share a position; plot the first channel found for each site
            const key = pos ? pos.join(',') : null;
            if (pos && Number.isFinite(values[i]) && !placed.has(key)) {
                placed.add(key);
                electrodes.push({
                    x: cx + pos[0] * headRadius,
                    y: cy + pos[1] * headRadius,
                    value: values[i],
                    label: channelLabels[i]
                });
            }
        }

        // A scalp map needs real electrode positions. Spreading unrecognised or bipolar
        // channels around a ring would look like a topography without being one.
        if (electrodes.length < 3) {
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, size, size);
            ctx.fillStyle = '#64748B';
            ctx.font = '14px Inter, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText('Not enough channels with standard 10–20 names', cx, cy - 10);
            ctx.font = '12px Inter, sans-serif';
            ctx.fillText('Bipolar (e.g. FP1-F7) or unlabeled channels cannot be placed on the scalp.', cx, cy + 14);
            return { plotted: electrodes.length, min: NaN, max: NaN };
        }

        let minVal = Infinity, maxVal = -Infinity;
        for (const e of electrodes) {
            if (e.value < minVal) minVal = e.value;
            if (e.value > maxVal) maxVal = e.value;
        }
        const range = maxVal - minVal || 1;

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, size, size);

        const resolution = 2;
        for (let px = cx - headRadius; px <= cx + headRadius; px += resolution) {
            for (let py = cy - headRadius; py <= cy + headRadius; py += resolution) {
                const dx = px - cx;
                const dy = py - cy;
                const dist = Math.sqrt(dx * dx + dy * dy);

                if (dist <= headRadius) {
                    let weightSum = 0;
                    let valueSum = 0;

                    for (const e of electrodes) {
                        const d = Math.sqrt((px - e.x) ** 2 + (py - e.y) ** 2);
                        const w = 1 / (d * d + 1);
                        weightSum += w;
                        valueSum += w * e.value;
                    }

                    const interpolated = valueSum / weightSum;
                    const norm = (interpolated - minVal) / range;
                    const color = this._topoColormap(norm);

                    ctx.fillStyle = `rgba(${color[0]},${color[1]},${color[2]},0.85)`;
                    ctx.fillRect(px, py, resolution, resolution);
                }
            }
        }

        ctx.strokeStyle = '#2C3E50';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(cx, cy, headRadius, 0, 2 * Math.PI);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(cx - 12, cy - headRadius);
        ctx.lineTo(cx, cy - headRadius - 16);
        ctx.lineTo(cx + 12, cy - headRadius);
        ctx.stroke();

        ctx.beginPath();
        ctx.ellipse(cx - headRadius - 6, cy, 6, 16, 0, 0, 2 * Math.PI);
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(cx + headRadius + 6, cy, 6, 16, 0, 0, 2 * Math.PI);
        ctx.stroke();

        for (const e of electrodes) {
            ctx.fillStyle = '#14233A';
            ctx.beginPath();
            ctx.arc(e.x, e.y, 4, 0, 2 * Math.PI);
            ctx.fill();

            ctx.fillStyle = '#14233A';
            ctx.font = 'bold 9px Inter, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(e.label, e.x, e.y - 8);
        }

        return { plotted: electrodes.length, min: minVal, max: maxVal };
    },

    // draw topo colorbar
    drawTopoColorbar(canvas, minVal, maxVal, unit = '') {
        const ctx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;

        canvas.width = 40 * dpr;
        canvas.height = 300 * dpr;
        canvas.style.width = '40px';
        canvas.style.height = '300px';
        ctx.scale(dpr, dpr);

        const barW = 15;
        const barH = 260;
        const barX = 2;
        const barY = 20;

        for (let i = 0; i < barH; i++) {
            const norm = 1 - i / barH;
            const color = this._topoColormap(norm);
            ctx.fillStyle = `rgb(${color[0]},${color[1]},${color[2]})`;
            ctx.fillRect(barX, barY + i, barW, 1);
        }

        ctx.strokeStyle = '#64748B';
        ctx.strokeRect(barX, barY, barW, barH);

        ctx.fillStyle = '#64748B';
        ctx.font = '9px Inter, sans-serif';
        ctx.textAlign = 'left';
        const format = value => this._formatCompact(value, maxVal - minVal);
        ctx.fillText(format(maxVal), barX + barW + 3, barY + 8);
        ctx.fillText(format((maxVal + minVal) / 2), barX + barW + 3, barY + barH / 2 + 3);
        ctx.fillText(format(minVal), barX + barW + 3, barY + barH);
        if (unit) ctx.fillText(unit, barX, barY - 6);
    },

    // short colorbar tick text: enough digits to tell the ticks apart, k/M for large values
    _formatCompact(value, span = Math.abs(value)) {
        if (!Number.isFinite(value)) return '';
        const abs = Math.abs(value);
        if (abs >= 1e6) return `${(value / 1e6).toPrecision(3)}M`;
        if (abs >= 1e4) return `${(value / 1e3).toPrecision(3)}k`;
        const step = Math.abs(span) / 2;
        const digits = step > 0 ? Math.max(0, Math.min(4, Math.ceil(-Math.log10(step)) + 1)) : 2;
        return value.toFixed(digits);
    },

    // ========== Color Maps ==========

    _colormap(t, name) {
        t = Math.max(0, Math.min(1, t));

        switch (name) {
            case 'viridis':
                return this._viridis(t);
            case 'plasma':
                return this._plasma(t);
            case 'hot':
                return this._hot(t);
            case 'cool':
                return this._cool(t);
            default:
                return this._viridis(t);
        }
    },

    _viridis(t) {
        const r = Math.round(Math.max(0, Math.min(255, (68 + t * (253 - 68)) * (t < 0.5 ? 0.5 + t : 1))));
        const g = Math.round(Math.max(0, Math.min(255, 1 + t * 254 * (0.3 + 0.7 * Math.sin(t * Math.PI)))));
        const b = Math.round(Math.max(0, Math.min(255, 84 + (1 - t) * 171 * (1 - t * 0.5))));

        const r2 = Math.round(68 + t * t * 187);
        const g2 = Math.round(2 + t * 220 * Math.sin(t * 1.2 + 0.2));
        const b2 = Math.round(85 + (0.5 - Math.abs(t - 0.5)) * 170);

        return [
            Math.max(0, Math.min(255, r2)),
            Math.max(0, Math.min(255, g2)),
            Math.max(0, Math.min(255, b2))
        ];
    },

    _plasma(t) {
        const r = Math.round(Math.max(0, Math.min(255, 13 + t * 242)));
        const g = Math.round(Math.max(0, Math.min(255, 8 + Math.sin(t * Math.PI) * 200)));
        const b = Math.round(Math.max(0, Math.min(255, 135 + (0.3 - Math.abs(t - 0.3)) * 400)));
        return [r, g, b];
    },

    _hot(t) {
        const r = Math.round(Math.min(255, t * 3 * 255));
        const g = Math.round(Math.max(0, Math.min(255, (t - 0.33) * 3 * 255)));
        const b = Math.round(Math.max(0, Math.min(255, (t - 0.67) * 3 * 255)));
        return [r, g, b];
    },

    _cool(t) {
        return [
            Math.round(t * 255),
            Math.round((1 - t) * 255),
            255
        ];
    },

    _topoColormap(t) {
        t = Math.max(0, Math.min(1, t));
        let r, g, b;

        if (t < 0.25) {
            const s = t / 0.25;
            r = 0; g = Math.round(s * 150); b = Math.round(180 + s * 75);
        } else if (t < 0.5) {
            const s = (t - 0.25) / 0.25;
            r = 0; g = Math.round(150 + s * 105); b = Math.round(255 - s * 155);
        } else if (t < 0.75) {
            const s = (t - 0.5) / 0.25;
            r = Math.round(s * 255); g = 255; b = Math.round(100 - s * 100);
        } else {
            const s = (t - 0.75) / 0.25;
            r = 255; g = Math.round(255 - s * 200); b = 0;
        }

        return [r, g, b];
    },

    // Chart wrappers
    _chartInstances: {},

    destroyChart(id) {
        if (this._chartInstances[id]) {
            this._chartInstances[id].destroy();
            delete this._chartInstances[id];
        }
    },

    createSpectrumChart(canvasId, freqs, psdDatasets, options = {}) {
        this.destroyChart(canvasId);
        const canvas = document.getElementById(canvasId);
        if (!canvas) return;

        const datasets = psdDatasets.map((ds, i) => ({
            label: ds.label,
            // The 0 Hz bin is ~0 once each segment's mean is removed; on a dB axis it would sit
            // near -200 dB and flatten the rest of the spectrum, so it is not plotted.
            data: Array.from(ds.psd)
                .map((v, idx) => ({ x: freqs[idx], y: options.logScale ? 10 * Math.log10(v + 1e-20) : v }))
                .filter(point => point.x > 0),
            borderColor: this.channelColors[i % this.channelColors.length],
            borderWidth: 1.5,
            pointRadius: 0,
            tension: 0.2,
            fill: false
        }));

        const maxFreq = options.maxFreq || 60;

        this._chartInstances[canvasId] = new Chart(canvas, {
            type: 'line',
            data: { datasets },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: { duration: 500 },
                plugins: {
                    title: {
                        display: true,
                        text: 'Power spectral density',
                        font: { family: 'Inter', size: 14, weight: '600' },
                        color: '#14233A'
                    },
                    legend: {
                        position: 'top',
                        labels: { font: { family: 'Inter', size: 11 }, usePointStyle: true, boxWidth: 6 }
                    }
                },
                scales: {
                    x: {
                        type: 'linear',
                        title: { display: true, text: 'Frequency (Hz)', font: { family: 'Inter' } },
                        min: 0,
                        max: maxFreq,
                        grid: { color: '#E8EDF3' }
                    },
                    y: {
                        title: { display: true, text: options.logScale ? 'Power (dB)' : 'Power (µV²/Hz)', font: { family: 'Inter' } },
                        grid: { color: '#E8EDF3' }
                    }
                }
            }
        });
    },

    createBandPowerChart(canvasId, channelLabels, bandData, displayType = 'absolute') {
        this.destroyChart(canvasId);
        const canvas = document.getElementById(canvasId);
        if (!canvas) return;

        const bandNames = ['Delta', 'Theta', 'Alpha', 'Beta', 'Gamma'];
        const bandKeys = ['delta', 'theta', 'alpha', 'beta', 'gamma'];
        const colors = [this.bandColors.delta, this.bandColors.theta, this.bandColors.alpha, this.bandColors.beta, this.bandColors.gamma];

        const datasets = bandKeys.map((key, bi) => ({
            label: bandNames[bi],
            data: bandData.map(bd => {
                if (displayType === 'relative') {
                    const total = bandKeys.reduce((s, k) => s + bd[k].power, 0);
                    return total > 0 ? (bd[key].power / total) * 100 : 0;
                }
                return bd[key].power;
            }),
            backgroundColor: colors[bi] + '99',
            borderColor: colors[bi],
            borderWidth: 1
        }));

        this._chartInstances[canvasId] = new Chart(canvas, {
            type: 'bar',
            data: {
                labels: channelLabels,
                datasets
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: { duration: 500 },
                plugins: {
                    title: {
                        display: true,
                        text: displayType === 'relative' ? 'Relative band power by channel' : 'Absolute band power by channel',
                        font: { family: 'Inter', size: 14, weight: '600' },
                        color: '#14233A'
                    },
                    legend: {
                        position: 'top',
                        labels: { font: { family: 'Inter', size: 11 }, usePointStyle: true, boxWidth: 8 }
                    }
                },
                scales: {
                    x: { grid: { color: '#E8EDF3' }, ticks: { font: { family: 'Inter', size: 10 } } },
                    y: {
                        title: { display: true, text: displayType === 'relative' ? 'Share of band total (%)' : 'Power (µV²)', font: { family: 'Inter' } },
                        grid: { color: '#E8EDF3' }
                    }
                }
            }
        });
    },

    createBandPieChart(canvasId, bandPowers) {
        this.destroyChart(canvasId);
        const canvas = document.getElementById(canvasId);
        if (!canvas) return;

        const bandNames = ['Delta', 'Theta', 'Alpha', 'Beta', 'Gamma'];
        const bandKeys = ['delta', 'theta', 'alpha', 'beta', 'gamma'];
        const colors = [this.bandColors.delta, this.bandColors.theta, this.bandColors.alpha, this.bandColors.beta, this.bandColors.gamma];

        const total = bandKeys.reduce((s, k) => s + bandPowers[k].power, 0);
        const data = bandKeys.map(k => total > 0 ? (bandPowers[k].power / total * 100) : 0);

        this._chartInstances[canvasId] = new Chart(canvas, {
            type: 'doughnut',
            data: {
                labels: bandNames,
                datasets: [{
                    data,
                    backgroundColor: colors.map(c => c + 'CC'),
                    borderColor: colors,
                    borderWidth: 2
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: { duration: 500 },
                plugins: {
                    title: {
                        display: true,
                        text: 'Mean band distribution',
                        font: { family: 'Inter', size: 14, weight: '600' },
                        color: '#14233A'
                    },
                    legend: {
                        position: 'right',
                        labels: { font: { family: 'Inter', size: 12 }, padding: 16 }
                    }
                }
            }
        });
    },

    createStatsChart(canvasId, labels, values, title, color = '#315AEF') {
        this.destroyChart(canvasId);
        const canvas = document.getElementById(canvasId);
        if (!canvas) return;

        this._chartInstances[canvasId] = new Chart(canvas, {
            type: 'bar',
            data: {
                labels,
                datasets: [{
                    label: title,
                    data: values,
                    backgroundColor: color + '66',
                    borderColor: color,
                    borderWidth: 1.5,
                    borderRadius: 4
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: { duration: 500 },
                plugins: {
                    title: {
                        display: true,
                        text: title,
                        font: { family: 'Inter', size: 14, weight: '600' },
                        color: '#14233A'
                    },
                    legend: { display: false }
                },
                scales: {
                    x: { grid: { color: '#E8EDF3' }, ticks: { font: { family: 'Inter', size: 10 } } },
                    y: { grid: { color: '#E8EDF3' }, beginAtZero: true }
                }
            }
        });
    }
};
