// fft, filter, band power, stats, spectrogram
const EEGAnalysis = {

    fft(signal) {
        const n = signal.length;
        const N = this.nextPow2(n);

        const re = new Float64Array(N);
        const im = new Float64Array(N);
        for (let i = 0; i < n; i++) re[i] = signal[i];

        this._fftRecursive(re, im, N);
        return { re, im, N };
    },

    _fftRecursive(re, im, N) {
        let j = 0;
        for (let i = 0; i < N; i++) {
            if (j > i) {
                [re[i], re[j]] = [re[j], re[i]];
                [im[i], im[j]] = [im[j], im[i]];
            }
            let m = N >> 1;
            while (m >= 1 && j >= m) {
                j -= m;
                m >>= 1;
            }
            j += m;
        }

        for (let len = 2; len <= N; len *= 2) {
            const halfLen = len / 2;
            const angle = -2 * Math.PI / len;
            const wRe = Math.cos(angle);
            const wIm = Math.sin(angle);

            for (let i = 0; i < N; i += len) {
                let curRe = 1, curIm = 0;
                for (let k = 0; k < halfLen; k++) {
                    const idx1 = i + k;
                    const idx2 = i + k + halfLen;

                    const tRe = curRe * re[idx2] - curIm * im[idx2];
                    const tIm = curRe * im[idx2] + curIm * re[idx2];

                    re[idx2] = re[idx1] - tRe;
                    im[idx2] = im[idx1] - tIm;
                    re[idx1] += tRe;
                    im[idx1] += tIm;

                    const newRe = curRe * wRe - curIm * wIm;
                    curIm = curRe * wIm + curIm * wRe;
                    curRe = newRe;
                }
            }
        }
    },

    // Default analysis window: 2 s gives 0.5 Hz resolution at any sampling rate. A fixed
    // sample count (e.g. 256) would be 7.8 Hz wide at 2 kHz and leave delta/alpha with no bins.
    defaultSpectralWindow(sampleRate) {
        return Math.max(16, Math.round(2 * sampleRate));
    },

    // welch psd: one-sided density (units²/Hz), each segment mean-removed like scipy.signal.welch
    welchPSD(signal, sampleRate, windowSize = null, overlap = 0.5, windowType = 'hanning') {
        const n = signal.length;
        if (!windowSize) windowSize = this.defaultSpectralWindow(sampleRate);
        const step = Math.max(1, Math.floor(windowSize * (1 - overlap)));
        const numSegments = Math.floor((n - windowSize) / step) + 1;

        if (numSegments < 1) {
            return this.directPSD(signal, sampleRate, windowType);
        }

        const N = this.nextPow2(windowSize);
        const window = this.getWindow(windowSize, windowType);

        let windowPower = 0;
        for (let i = 0; i < windowSize; i++) windowPower += window[i] * window[i];
        windowPower /= windowSize;

        const psd = new Float64Array(N / 2 + 1);

        for (let seg = 0; seg < numSegments; seg++) {
            const start = seg * step;
            const segData = new Float64Array(N);

            // remove the segment mean so a DC offset does not leak into the lowest (delta) bins
            let mean = 0;
            for (let i = 0; i < windowSize; i++) mean += signal[start + i];
            mean /= windowSize;

            for (let i = 0; i < windowSize; i++) {
                segData[i] = (signal[start + i] - mean) * window[i];
            }

            const { re, im } = this.fft(segData);

            for (let i = 0; i <= N / 2; i++) {
                const mag2 = re[i] * re[i] + im[i] * im[i];
                psd[i] += mag2;
            }
        }

        const freqRes = sampleRate / N;
        for (let i = 0; i <= N / 2; i++) {
            psd[i] = (2 * psd[i]) / (numSegments * sampleRate * windowPower * windowSize);
        }
        psd[0] /= 2;
        if (N / 2 < psd.length) psd[N / 2] /= 2;

        const freqs = new Float64Array(N / 2 + 1);
        for (let i = 0; i <= N / 2; i++) {
            freqs[i] = i * freqRes;
        }

        return { freqs, psd };
    },

    // single windowed periodogram, scaled like welchPSD so both methods agree
    directPSD(signal, sampleRate, windowType = 'hanning') {
        const n = signal.length;
        const N = this.nextPow2(n);
        const window = this.getWindow(n, windowType);
        const windowed = new Float64Array(N);

        let mean = 0;
        for (let i = 0; i < n; i++) mean += signal[i];
        mean /= n || 1;

        // normalise by window energy, not n: a Hann window otherwise reads 2.7× too low
        let windowEnergy = 0;
        for (let i = 0; i < n; i++) {
            windowed[i] = (signal[i] - mean) * window[i];
            windowEnergy += window[i] * window[i];
        }

        const { re, im } = this.fft(windowed);

        const psd = new Float64Array(N / 2 + 1);
        const freqs = new Float64Array(N / 2 + 1);
        const freqRes = sampleRate / N;

        for (let i = 0; i <= N / 2; i++) {
            psd[i] = (2 * (re[i] * re[i] + im[i] * im[i])) / (sampleRate * (windowEnergy || 1));
            freqs[i] = i * freqRes;
        }
        // DC and Nyquist have no mirrored negative-frequency half
        psd[0] /= 2;
        if (N > 1) psd[N / 2] /= 2;

        return { freqs, psd };
    },

    // band powers
    computeBandPowers(freqs, psd) {
        const bands = {
            delta: { low: 0.5, high: 4, power: 0 },
            theta: { low: 4, high: 8, power: 0 },
            alpha: { low: 8, high: 13, power: 0 },
            beta:  { low: 13, high: 30, power: 0 },
            gamma: { low: 30, high: 100, power: 0 }
        };

        const freqRes = freqs.length > 1 ? freqs[1] - freqs[0] : 1;

        for (let i = 0; i < freqs.length; i++) {
            const f = freqs[i];
            for (const band of Object.values(bands)) {
                if (f >= band.low && f < band.high) {
                    band.power += psd[i] * freqRes;
                }
            }
        }

        return bands;
    },

    // stft spectrogram
    computeSpectrogram(signal, sampleRate, windowSize = 256, overlap = 0.75, maxFreq = 50) {
        const step = Math.max(1, Math.floor(windowSize * (1 - overlap)));
        const n = signal.length;
        if (!signal || n < windowSize) {
            return { spectrogram: [], times: [], freqs: [] };
        }

        const numFrames = Math.max(0, Math.floor((n - windowSize) / step) + 1);
        const N = this.nextPow2(windowSize);
        const window = this.getWindow(windowSize, 'hanning');
        let windowEnergy = 0;
        for (let i = 0; i < windowSize; i++) windowEnergy += window[i] * window[i];
        const psdNorm = sampleRate * windowEnergy;

        const freqRes = sampleRate / N;
        const maxBin = Math.min(Math.floor(maxFreq / freqRes), N / 2);
        const numFreqBins = maxBin + 1;

        const spectrogram = [];
        const times = [];
        const freqs = [];

        // Bin 0 is left out: once each frame's mean is removed it holds no information, and a
        // DC offset there would otherwise be the brightest row and compress the colour scale.
        const firstBin = Math.min(1, maxBin);
        for (let i = firstBin; i < numFreqBins; i++) {
            freqs.push(i * freqRes);
        }

        for (let frame = 0; frame < numFrames; frame++) {
            const start = frame * step;
            // each column describes its whole window, so time it at the window centre
            times.push((start + windowSize / 2) / sampleRate);

            let mean = 0;
            for (let i = 0; i < windowSize; i++) mean += signal[start + i];
            mean /= windowSize;

            const segData = new Float64Array(N);
            for (let i = 0; i < windowSize; i++) {
                segData[i] = (signal[start + i] - mean) * window[i];
            }

            const { re, im } = this.fft(segData);
            const power = new Float64Array(numFreqBins - firstBin);

            // one-sided PSD in dB re 1 µV²/Hz, scaled the same way as welchPSD
            for (let i = firstBin; i < numFreqBins; i++) {
                const sides = (i === 0 || i === N / 2) ? 1 : 2;
                const density = sides * (re[i] * re[i] + im[i] * im[i]) / psdNorm;
                power[i - firstBin] = 10 * Math.log10(density + 1e-20);
            }

            spectrogram.push(power);
        }

        return {
            spectrogram,
            times,
            freqs,
            timeStep: step / sampleRate,
            freqStep: freqRes,
            windowSeconds: windowSize / sampleRate
        };
    },

    // butterworth iir filter
    butterworth(signal, sampleRate, lowCut, highCut, order = 4, type = 'bandpass') {
        let filtered = new Float64Array(signal);

        const nyquist = sampleRate / 2;
        const clampFreq = (f) => {
            if (!isFinite(f)) return Math.min(1, nyquist * 0.25);
            return Math.min(Math.max(f, 1e-6), nyquist * 0.999);
        };

        let low = clampFreq(lowCut);
        let high = clampFreq(highCut);
        if (type === 'bandpass' && low > high) {
            const tmp = low;
            low = high;
            high = tmp;
        }

        if (type === 'bandpass') {
            filtered = this._biquadCascade(filtered, sampleRate, low, 'highpass', order);
            filtered = this._biquadCascade(filtered, sampleRate, high, 'lowpass', order);
        } else if (type === 'highpass') {
            filtered = this._biquadCascade(filtered, sampleRate, low, 'highpass', order);
        } else if (type === 'lowpass') {
            filtered = this._biquadCascade(filtered, sampleRate, high, 'lowpass', order);
        } else if (type === 'notch') {
            filtered = this._notchFilter(filtered, sampleRate, low, 2);
        }

        return filtered;
    },

    // Butterworth prototype as second-order sections (plus one first-order section for odd orders).
    // Even orders: pole angles π(2k+1)/(2n); odd orders: kπ/n plus a real pole.
    _butterworthSections(sampleRate, freq, type, order) {
        const sections = [];
        const n = Math.max(1, Math.round(order));
        const pairs = Math.floor(n / 2);
        for (let k = 0; k < pairs; k++) {
            const theta = n % 2 === 0 ? Math.PI * (2 * k + 1) / (2 * n) : Math.PI * (k + 1) / n;
            sections.push(this._biquadCoeffs(sampleRate, freq, type, 1 / (2 * Math.cos(theta))));
        }
        if (n % 2 === 1) {
            const K = Math.tan(Math.PI * freq / sampleRate);
            const norm = 1 / (1 + K);
            sections.push(type === 'lowpass'
                ? { b0: K * norm, b1: K * norm, b2: 0, a1: (K - 1) * norm, a2: 0 }
                : { b0: norm, b1: -norm, b2: 0, a1: (K - 1) * norm, a2: 0 });
        }
        return sections;
    },

    // Zero-phase filtering as scipy.signal.filtfilt: odd-reflected padding at both ends and
    // steady-state initial conditions, so a DC offset or a non-zero first sample does not
    // produce a large transient at the start and end of the recording.
    _filtfilt(signal, sections, padLength) {
        const n = signal.length;
        if (n === 0) return new Float64Array(0);
        const pad = Math.max(0, Math.min(n - 1, Math.round(padLength)));
        const extended = new Float64Array(n + 2 * pad);
        for (let i = 0; i < pad; i++) {
            extended[i] = 2 * signal[0] - signal[pad - i];
            extended[n + pad + i] = 2 * signal[n - 1] - signal[n - 2 - i];
        }
        extended.set(signal, pad);

        let data = extended;
        for (const c of sections) data = this._applyBiquad(data, c, true);
        data.reverse();
        for (const c of sections) data = this._applyBiquad(data, c, true);
        data.reverse();
        return data.slice(pad, pad + n);
    },

    _biquadCascade(signal, sampleRate, freq, type, order) {
        const sections = this._butterworthSections(sampleRate, freq, type, order);
        // about three cutoff periods covers the filter's settling time
        return this._filtfilt(signal, sections, 3 * sampleRate / Math.max(freq, 0.05));
    },

    _biquadCoeffs(sampleRate, freq, type, Q) {
        const w0 = 2 * Math.PI * freq / sampleRate;
        const alpha = Math.sin(w0) / (2 * Q);
        const cosW0 = Math.cos(w0);

        let b0, b1, b2, a0, a1, a2;

        if (type === 'lowpass') {
            b0 = (1 - cosW0) / 2;
            b1 = 1 - cosW0;
            b2 = (1 - cosW0) / 2;
            a0 = 1 + alpha;
            a1 = -2 * cosW0;
            a2 = 1 - alpha;
        } else if (type === 'highpass') {
            b0 = (1 + cosW0) / 2;
            b1 = -(1 + cosW0);
            b2 = (1 + cosW0) / 2;
            a0 = 1 + alpha;
            a1 = -2 * cosW0;
            a2 = 1 - alpha;
        }

        return {
            b0: b0 / a0, b1: b1 / a0, b2: b2 / a0,
            a1: a1 / a0, a2: a2 / a0
        };
    },

    _applyBiquad(signal, c, steadyStart = false) {
        const n = signal.length;
        const out = new Float64Array(n);
        let x1 = 0, x2 = 0, y1 = 0, y2 = 0;

        // start as if the first sample had been constant forever (scipy lfilter_zi)
        if (steadyStart && n > 0) {
            const denominator = 1 + c.a1 + c.a2;
            const dcGain = Math.abs(denominator) > 1e-12 ? (c.b0 + c.b1 + c.b2) / denominator : 0;
            x1 = x2 = signal[0];
            y1 = y2 = dcGain * signal[0];
        }

        for (let i = 0; i < n; i++) {
            const x0 = signal[i];
            out[i] = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
            x2 = x1; x1 = x0;
            y2 = y1; y1 = out[i];
        }

        return out;
    },

    _notchFilter(signal, sampleRate, freq, bandwidth) {
        const w0 = 2 * Math.PI * freq / sampleRate;
        const Q = freq / bandwidth;
        const alpha = Math.sin(w0) / (2 * Q);
        const cosW0 = Math.cos(w0);

        const a0 = 1 + alpha;
        const coeffs = {
            b0: 1 / a0,
            b1: -2 * cosW0 / a0,
            b2: 1 / a0,
            a1: -2 * cosW0 / a0,
            a2: (1 - alpha) / a0
        };

        // ring-down time of a notch is about 1/(π·bandwidth); pad a few of those
        return this._filtfilt(signal, [coeffs], 3 * sampleRate / Math.max(bandwidth, 0.1));
    },
// freq response magnitude db
    
    computeFrequencyResponse(sampleRate, lowCut, highCut, order, type) {
        const nyquist = sampleRate / 2;
        const numPoints = 512;
        const freqs = new Float64Array(numPoints);
        const magnitude = new Float64Array(numPoints);

        for (let i = 0; i < numPoints; i++) {
            const frac = i / (numPoints - 1);
            freqs[i] = 0.1 * Math.pow(nyquist / 0.1, frac);

            const w = 2 * Math.PI * freqs[i] / sampleRate;
            let totalMag = 1;

            if (type === 'bandpass') {
                totalMag *= this._cascadeResponse(w, sampleRate, lowCut, 'highpass', order);
                totalMag *= this._cascadeResponse(w, sampleRate, highCut, 'lowpass', order);
            } else if (type === 'highpass') {
                totalMag *= this._cascadeResponse(w, sampleRate, lowCut, 'highpass', order);
            } else if (type === 'lowpass') {
                totalMag *= this._cascadeResponse(w, sampleRate, highCut, 'lowpass', order);
            } else if (type === 'notch') {
                totalMag *= this._notchResponse(w, sampleRate, lowCut, 2);
            }

            magnitude[i] = 20 * Math.log10(Math.max(totalMag * totalMag, 1e-10));
        }

        return { freqs, magnitude };
    },

    _cascadeResponse(w, sampleRate, freq, type, order) {
        let totalMag = 1;

        for (const coeffs of this._butterworthSections(sampleRate, freq, type, order)) {
            const cosw = Math.cos(w);
            const sinw = Math.sin(w);
            const cos2w = Math.cos(2 * w);
            const sin2w = Math.sin(2 * w);

            const numRe = coeffs.b0 + coeffs.b1 * cosw + coeffs.b2 * cos2w;
            const numIm = -(coeffs.b1 * sinw + coeffs.b2 * sin2w);
            const denRe = 1 + coeffs.a1 * cosw + coeffs.a2 * cos2w;
            const denIm = -(coeffs.a1 * sinw + coeffs.a2 * sin2w);

            const numMag = Math.sqrt(numRe * numRe + numIm * numIm);
            const denMag = Math.sqrt(denRe * denRe + denIm * denIm);

            totalMag *= denMag > 0 ? numMag / denMag : 0;
        }

        return totalMag;
    },

    _notchResponse(w, sampleRate, freq, bandwidth) {
        const w0 = 2 * Math.PI * freq / sampleRate;
        const Q = freq / bandwidth;
        const alpha = Math.sin(w0) / (2 * Q);
        const cosW0 = Math.cos(w0);
        const a0 = 1 + alpha;

        const b0 = 1 / a0;
        const b1 = -2 * cosW0 / a0;
        const b2 = 1 / a0;
        const a1 = -2 * cosW0 / a0;
        const a2 = (1 - alpha) / a0;

        const cosw = Math.cos(w);
        const sinw = Math.sin(w);
        const cos2w = Math.cos(2 * w);
        const sin2w = Math.sin(2 * w);

        const numRe = b0 + b1 * cosw + b2 * cos2w;
        const numIm = -(b1 * sinw + b2 * sin2w);
        const denRe = 1 + a1 * cosw + a2 * cos2w;
        const denIm = -(a1 * sinw + a2 * sin2w);

        const numMag = Math.sqrt(numRe * numRe + numIm * numIm);
        const denMag = Math.sqrt(denRe * denRe + denIm * denIm);

        return denMag > 0 ? numMag / denMag : 0;
    },

    // channel statistics
    computeStatistics(signal) {
        const n = signal.length;
        if (n === 0) return {};

        let sum = 0, sumSq = 0;
        let min = Infinity, max = -Infinity;

        for (let i = 0; i < n; i++) {
            sum += signal[i];
            sumSq += signal[i] * signal[i];
            if (signal[i] < min) min = signal[i];
            if (signal[i] > max) max = signal[i];
        }

        const mean = sum / n;
        const rms = Math.sqrt(sumSq / n);

        // central moments from deviations (E[x²]−mean² cancels badly with large DC offsets);
        // zero crossings are counted on the mean-removed signal so a DC offset does not hide them
        let m2 = 0, m3 = 0, m4 = 0;
        let zeroCrossings = 0;
        for (let i = 0; i < n; i++) {
            const d = signal[i] - mean;
            if (i > 0 && (d >= 0) !== (signal[i - 1] - mean >= 0)) zeroCrossings++;
            const d2 = d * d;
            m2 += d2;
            m3 += d2 * d;
            m4 += d2 * d2;
        }
        const variance = m2 / n;
        const std = Math.sqrt(variance);
        const skewness = std > 0 ? (m3 / n) / (std * std * std) : 0;
        const kurtosis = std > 0 ? (m4 / n) / (std * std * std * std) - 3 : 0;

        return {
            mean,
            std,
            variance,
            rms,
            min,
            max,
            peakToPeak: max - min,
            skewness,
            kurtosis,
            zeroCrossings
        };
    },

    computeSignalQuality(signal, sampleRate = 256) {
        const stats = this.computeStatistics(signal);
        if (!signal.length) {
            return { ...stats, flatRatio: 1, repeatedExtremeRatio: 0, flags: ['Empty signal'] };
        }

        const transitionThreshold = Math.max(0.01, (stats.std || 0) * 0.0001);
        const extremeThreshold = Math.max(0.001, (stats.peakToPeak || 0) * 0.000001);
        // compare samples ~1/256 s apart so oversampled, quantised recordings are not read as flat
        const lag = Math.max(1, Math.round(sampleRate / 256));
        let flatTransitions = 0;
        let repeatedExtremes = 0;
        for (let i = 1; i < signal.length; i++) {
            if (i >= lag && Math.abs(signal[i] - signal[i - lag]) <= transitionThreshold) flatTransitions++;
            if (Math.abs(signal[i] - stats.min) <= extremeThreshold || Math.abs(signal[i] - stats.max) <= extremeThreshold) {
                repeatedExtremes++;
            }
        }

        const flatRatio = flatTransitions / Math.max(1, signal.length - lag);
        const repeatedExtremeRatio = repeatedExtremes / Math.max(1, signal.length - 1);
        const flags = [];
        if (stats.peakToPeak < 1 || flatRatio > 0.98) flags.push('Possible flat signal');
        if (repeatedExtremeRatio > 0.01) flags.push('Possible clipping');
        if (stats.peakToPeak > 1000) flags.push('Large amplitude range');

        return { ...stats, flatRatio, repeatedExtremeRatio, flags };
    },

    computeTimelineQuality(channelData, sampleRate, duration, maxSegments = 120) {
        if (!Array.isArray(channelData) || channelData.length === 0 || !channelData[0]?.length) return [];
        const totalSamples = channelData[0].length;
        const segmentCount = Math.min(maxSegments, Math.max(1, Math.ceil(duration / 6)));
        const samplesPerSegment = Math.max(1, Math.ceil(totalSamples / segmentCount));
        const segments = [];

        for (let segmentIndex = 0; segmentIndex < segmentCount; segmentIndex++) {
            const startSample = segmentIndex * samplesPerSegment;
            const endSample = Math.min(totalSamples, startSample + samplesPerSegment);
            if (endSample <= startSample) break;
            const channelsByFlag = {
                flat: [],
                amplitude: [],
                clipping: [],
                line_noise: [],
                muscle: []
            };

            channelData.forEach((signal, channelIndex) => {
                const interval = signal.subarray(startSample, endSample);
                const quality = this.computeSignalQuality(interval, sampleRate);
                if (quality.flags.includes('Possible flat signal')) channelsByFlag.flat.push(channelIndex);
                if (quality.flags.includes('Large amplitude range')) channelsByFlag.amplitude.push(channelIndex);
                if (quality.flags.includes('Possible clipping')) channelsByFlag.clipping.push(channelIndex);

                const lineNoiseRatio = Math.max(
                    sampleRate > 102 ? this._toneToSignalRatio(interval, sampleRate, 50) : 0,
                    sampleRate > 122 ? this._toneToSignalRatio(interval, sampleRate, 60) : 0
                );
                if (lineNoiseRatio > 0.22) channelsByFlag.line_noise.push(channelIndex);

                // Differences are taken ~1/256 s apart at any sampling rate. Neighbouring samples at
                // 2 kHz differ far less than at 256 Hz, which hid muscle artifact above 256 Hz.
                const lag = Math.max(1, Math.round(sampleRate / 256));
                let differenceEnergy = 0;
                for (let i = lag; i < interval.length; i++) {
                    const difference = interval[i] - interval[i - lag];
                    differenceEnergy += difference * difference;
                }
                const differenceRms = Math.sqrt(differenceEnergy / Math.max(1, interval.length - lag));
                const highFrequencyRatio = quality.std > 0 ? differenceRms / (quality.std * Math.SQRT2) : 0;
                if (quality.peakToPeak > 20 && highFrequencyRatio > 0.68) channelsByFlag.muscle.push(channelIndex);
            });

            segments.push({
                startTime: startSample / sampleRate,
                endTime: Math.min(duration, endSample / sampleRate),
                channelsByFlag
            });
        }
        return segments;
    },

    _toneToSignalRatio(signal, sampleRate, frequency) {
        if (!signal.length || frequency <= 0 || frequency >= sampleRate / 2) return 0;
        let mean = 0;
        for (let i = 0; i < signal.length; i++) mean += signal[i];
        mean /= signal.length;

        let re = 0;
        let im = 0;
        let energy = 0;
        const omega = 2 * Math.PI * frequency / sampleRate;
        for (let i = 0; i < signal.length; i++) {
            const centered = signal[i] - mean;
            re += centered * Math.cos(omega * i);
            im -= centered * Math.sin(omega * i);
            energy += centered * centered;
        }
        const signalRms = Math.sqrt(energy / signal.length);
        if (signalRms === 0) return 0;
        const toneAmplitude = 2 * Math.sqrt(re * re + im * im) / signal.length;
        return toneAmplitude / Math.SQRT2 / signalRms;
    },

    // hjorth params activity mobility complexity
    hjorthParameters(signal) {
        const n = signal.length;
        if (n < 3) return { activity: 0, mobility: 0, complexity: 0 };

        const d1 = new Float64Array(n - 1);
        for (let i = 0; i < n - 1; i++) d1[i] = signal[i + 1] - signal[i];

        const d2 = new Float64Array(n - 2);
        for (let i = 0; i < n - 2; i++) d2[i] = d1[i + 1] - d1[i];

        const var0 = this._variance(signal);
        const var1 = this._variance(d1);
        const var2 = this._variance(d2);

        const activity = var0;
        const mobility = var1 > 0 ? Math.sqrt(var1 / var0) : 0;
        const complexity = var1 > 0 ? Math.sqrt(var2 / var1) / mobility : 0;

        return { activity, mobility, complexity };
    },

    _variance(arr) {
        let sum = 0;
        for (let i = 0; i < arr.length; i++) sum += arr[i];
        const mean = sum / arr.length;
        let m2 = 0;
        for (let i = 0; i < arr.length; i++) {
            const d = arr[i] - mean;
            m2 += d * d;
        }
        return m2 / arr.length;
    },

    // coherence two channels
    coherence(signal1, signal2, sampleRate, windowSize = null) {
        if (!windowSize) windowSize = this.defaultSpectralWindow(sampleRate);
        const n = Math.min(signal1.length, signal2.length);
        const step = Math.max(1, Math.floor(windowSize * 0.5));
        const numSegments = Math.floor((n - windowSize) / step) + 1;
        const N = this.nextPow2(windowSize);
        const window = this.getWindow(windowSize, 'hanning');

        // with a single segment magnitude-squared coherence is identically 1 at every frequency
        if (numSegments < 2) {
            return { freqs: new Float64Array(0), coherence: new Float64Array(0) };
        }

        const csdRe = new Float64Array(N / 2 + 1);
        const csdIm = new Float64Array(N / 2 + 1);
        const auto1 = new Float64Array(N / 2 + 1);
        const auto2 = new Float64Array(N / 2 + 1);

        for (let seg = 0; seg < numSegments; seg++) {
            const start = seg * step;

            const seg1 = new Float64Array(N);
            const seg2 = new Float64Array(N);

            for (let i = 0; i < windowSize; i++) {
                seg1[i] = signal1[start + i] * window[i];
                seg2[i] = signal2[start + i] * window[i];
            }

            const fft1 = this.fft(seg1);
            const fft2 = this.fft(seg2);

            for (let i = 0; i <= N / 2; i++) {
                csdRe[i] += fft1.re[i] * fft2.re[i] + fft1.im[i] * fft2.im[i];
                csdIm[i] += -fft1.im[i] * fft2.re[i] + fft1.re[i] * fft2.im[i];
                auto1[i] += fft1.re[i] * fft1.re[i] + fft1.im[i] * fft1.im[i];
                auto2[i] += fft2.re[i] * fft2.re[i] + fft2.im[i] * fft2.im[i];
            }
        }

        const coh = new Float64Array(N / 2 + 1);
        const freqs = new Float64Array(N / 2 + 1);
        for (let i = 0; i < coh.length; i++) {
            const csdMag2 = csdRe[i] * csdRe[i] + csdIm[i] * csdIm[i];
            const denom = auto1[i] * auto2[i];
            coh[i] = denom > 0 ? Math.min(1, csdMag2 / denom) : 0;
            freqs[i] = i * sampleRate / N;
        }

        return { freqs, coherence: coh };
    },

    // Common average over scalp electrodes only. ECG/EMG/EOG/photic and other non-EEG
    // channels would contaminate the average, so they are neither averaged nor re-referenced.
    // Falls back to all channels when fewer than three labels are recognisable.
    averageReference(channelData, channelLabels = []) {
        const numSamples = channelData[0].length;
        const result = channelData.map(ch => new Float64Array(ch));
        const scalp = channelData
            .map((_, c) => c)
            .filter(c => this.standardElectrodeName(channelLabels[c]) !== null);
        const members = scalp.length >= 3 ? scalp : channelData.map((_, c) => c);

        for (let s = 0; s < numSamples; s++) {
            let avg = 0;
            for (const c of members) {
                avg += channelData[c][s];
            }
            avg /= members.length;
            for (const c of members) {
                result[c][s] -= avg;
            }
        }

        return result;
    },

    bipolarMontage(channelData, channelLabels) {
        const pairs = [];
        const newData = [];
        const newLabels = [];

        const bipolarChains = [
            ['Fp1', 'F3'], ['F3', 'C3'], ['C3', 'P3'], ['P3', 'O1'],
            ['Fp2', 'F4'], ['F4', 'C4'], ['C4', 'P4'], ['P4', 'O2'],
            ['Fp1', 'F7'], ['F7', 'T3'], ['T3', 'T5'], ['T5', 'O1'],
            ['Fp2', 'F8'], ['F8', 'T4'], ['T4', 'T6'], ['T6', 'O2'],
            ['Fz', 'Cz'], ['Cz', 'Pz']
        ];

        // 10-10 names for the same temporal/parietal sites
        const alias = { T7: 'T3', T8: 'T4', P7: 'T5', P8: 'T6' };
        const labelMap = {};
        channelLabels.forEach((label, idx) => {
            const name = this.standardElectrodeName(label);
            if (name && labelMap[alias[name] || name] === undefined) labelMap[alias[name] || name] = idx;
        });

        for (const [ch1, ch2] of bipolarChains) {
            const idx1 = labelMap[ch1.toUpperCase()];
            const idx2 = labelMap[ch2.toUpperCase()];
            if (idx1 !== undefined && idx2 !== undefined) {
                const diff = new Float64Array(channelData[idx1].length);
                for (let i = 0; i < diff.length; i++) {
                    diff[i] = channelData[idx1][i] - channelData[idx2][i];
                }
                newData.push(diff);
                newLabels.push(`${ch1}-${ch2}`);
            }
        }

        // Subtracting arbitrary neighbouring channels is not a montage (and double-differences
        // recordings that are already bipolar), so report that no chain could be built instead.
        if (newData.length === 0) {
            return { channelData, channelLabels, matched: false };
        }

        return { channelData: newData, channelLabels: newLabels, matched: true };
    },

    // Utils

    // 2-D scalp positions for every name in STANDARD_ELECTRODES, nose up, left on the left.
    // Built on a unit sphere with Fpz, T7, Oz and T8 on the equator and Cz at the pole:
    // each row (AF, F, FC, C, CP, P, PO) runs along the circle through its two lateral
    // ends and its midline electrode, divided into equal steps as in the 10-10 system
    // (Oostenveld & Praamstra 2001). The sphere is then drawn with an azimuthal-equidistant
    // projection from Cz, so the equator lands on the head outline (radius 1) and the
    // inferior ring (F9, T9, P9 ...) just outside it.
    electrodePositions2D() {
        if (this._electrodePositionCache) return this._electrodePositionCache;
        const deg = Math.PI / 180;
        const onSphere = (latitude, azimuth) => [
            Math.sin(azimuth * deg) * Math.cos(latitude * deg),
            Math.cos(azimuth * deg) * Math.cos(latitude * deg),
            Math.sin(latitude * deg)
        ];
        // midline: Fpz (0) to Oz (180) over the vertex in 10% steps of the nasion–inion arc
        const midline = travel => [0, Math.cos(travel * deg), Math.sin(travel * deg)];
        const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
        const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        const arcPoint = (end, mid, other, t) => {
            let n = cross(sub(other, end), sub(mid, end));
            const len = Math.hypot(n[0], n[1], n[2]);
            n = n.map(v => v / len);
            const offset = dot(n, end);
            const c = n.map(v => v * offset);
            const u = sub(mid, c);
            const v = sub(end, c);
            const phi = Math.acos(Math.max(-1, Math.min(1, dot(u, v) / (dot(u, u) || 1))));
            if (phi < 1e-9) return mid;
            const a = Math.sin((1 - t) * phi) / Math.sin(phi);
            const b = Math.sin(t * phi) / Math.sin(phi);
            return [0, 1, 2].map(i => c[i] + a * u[i] + b * v[i]);
        };
        const project = point => {
            const polar = Math.acos(Math.max(-1, Math.min(1, point[2])));
            const horizontal = Math.hypot(point[0], point[1]);
            const r = polar / (Math.PI / 2);
            if (horizontal < 1e-12) return [0, 0];
            return [r * point[0] / horizontal, -r * point[1] / horizontal];
        };

        const sites = {};
        const put = (name, point) => { sites[name] = project(point); };
        put('FPZ', midline(0));
        put('OZ', midline(180));
        put('FP1', onSphere(0, -18));
        put('FP2', onSphere(0, 18));
        put('O1', onSphere(0, -162));
        put('O2', onSphere(0, 162));
        put('IZ', onSphere(-22.5, 180));
        const rows = [
            { prefix: 'AF', travel: 22.5, azimuth: 36, end: 'AF' },
            { prefix: 'F', travel: 45, azimuth: 54, end: 'F' },
            { prefix: 'FC', travel: 67.5, azimuth: 72, end: 'FT' },
            { prefix: 'C', travel: 90, azimuth: 90, end: 'T' },
            { prefix: 'CP', travel: 112.5, azimuth: 108, end: 'TP' },
            { prefix: 'P', travel: 135, azimuth: 126, end: 'P' },
            { prefix: 'PO', travel: 157.5, azimuth: 144, end: 'PO' }
        ];
        for (const row of rows) {
            const mid = midline(row.travel);
            const left = onSphere(0, -row.azimuth);
            const right = onSphere(0, row.azimuth);
            put(`${row.prefix}Z`, mid);
            for (let k = 1; k <= 4; k++) {
                const leftName = k === 4 ? `${row.end}7` : `${row.prefix}${2 * k - 1}`;
                const rightName = k === 4 ? `${row.end}8` : `${row.prefix}${2 * k}`;
                put(leftName, arcPoint(left, mid, right, k / 4));
                put(rightName, arcPoint(right, mid, left, k / 4));
            }
            // inferior ring, 10% below the equator
            put(`${row.end}9`, onSphere(-22.5, -row.azimuth));
            put(`${row.end}10`, onSphere(-22.5, row.azimuth));
        }
        // 10-20 names for the temporal sites
        sites.T3 = sites.T7;
        sites.T4 = sites.T8;
        sites.T5 = sites.P7;
        sites.T6 = sites.P8;

        const positions = {};
        for (const name of this.STANDARD_ELECTRODES) {
            if (sites[name]) positions[name] = sites[name];
        }
        this._electrodePositionCache = positions;
        return positions;
    },

    STANDARD_ELECTRODES: new Set([
        'FP1', 'FPZ', 'FP2', 'AF7', 'AF3', 'AFZ', 'AF4', 'AF8',
        'F9', 'F7', 'F5', 'F3', 'F1', 'FZ', 'F2', 'F4', 'F6', 'F8', 'F10',
        'FT9', 'FT7', 'FC5', 'FC3', 'FC1', 'FCZ', 'FC2', 'FC4', 'FC6', 'FT8', 'FT10',
        'T9', 'T7', 'T3', 'C5', 'C3', 'C1', 'CZ', 'C2', 'C4', 'C6', 'T8', 'T4', 'T10',
        'TP9', 'TP7', 'CP5', 'CP3', 'CP1', 'CPZ', 'CP2', 'CP4', 'CP6', 'TP8', 'TP10',
        'P9', 'P7', 'T5', 'P5', 'P3', 'P1', 'PZ', 'P2', 'P4', 'P6', 'P8', 'T6', 'P10',
        'PO7', 'PO3', 'POZ', 'PO4', 'PO8', 'O1', 'OZ', 'O2', 'IZ'
    ]),

    REFERENCE_SUFFIXES: new Set([
        'REF', 'AVG', 'AV', 'AVE', 'AR', 'CAR', 'LE', 'RE', 'LR',
        'A1', 'A2', 'M1', 'M2', 'A1A2', 'M1M2', 'A12', 'LINKED', 'ORG'
    ]),

    // 'EEG Fp1-REF', 'Fp1-A1', 'FP1' -> 'FP1'. Bipolar ('FP1-F7') and non-EEG labels -> null,
    // because those cannot be placed at a single electrode position.
    standardElectrodeName(label) {
        const text = String(label || '').toUpperCase().trim().replace(/^(EEG|EXG)[\s_:]*/, '');
        const parts = text.split(/\s*[-–]\s*/).map(part => part.replace(/\s+/g, '')).filter(Boolean);
        if (!parts.length || !this.STANDARD_ELECTRODES.has(parts[0])) return null;
        if (parts.length === 1) return parts[0];
        if (parts.length === 2 && this.REFERENCE_SUFFIXES.has(parts[1])) return parts[0];
        return null;
    },

    nextPow2(n) {
        let p = 1;
        while (p < n) p *= 2;
        return p;
    },

    getWindow(size, type) {
        const w = new Float64Array(size);
        switch (type) {
            case 'hanning':
                for (let i = 0; i < size; i++) w[i] = 0.5 * (1 - Math.cos(2 * Math.PI * i / (size - 1)));
                break;
            case 'hamming':
                for (let i = 0; i < size; i++) w[i] = 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (size - 1));
                break;
            case 'blackman':
                for (let i = 0; i < size; i++) {
                    w[i] = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / (size - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (size - 1));
                }
                break;
            case 'rectangular':
            default:
                w.fill(1);
                break;
        }
        return w;
    },

    downsample(signal, factor) {
        if (factor <= 1) return signal;
        const n = Math.ceil(signal.length / factor);
        const out = new Float64Array(n);
        for (let i = 0; i < n; i++) {
            const start = Math.floor(i * factor);
            const end = Math.min(Math.floor((i + 1) * factor), signal.length);
            let min = Infinity, max = -Infinity;
            for (let j = start; j < end; j++) {
                if (signal[j] < min) min = signal[j];
                if (signal[j] > max) max = signal[j];
            }
            out[i] = i % 2 === 0 ? max : min;
        }
        return out;
    }
};
