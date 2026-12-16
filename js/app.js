// state mgmt, ui events, workflow
const App = {
    state: {
        eegData: null,
        filteredData: null,
        selectedChannels: [],
        badChannels: [],
        activeTab: 'viewer',
        amplitudeScale: 1,
        tracePalette: 'channel',
        viewerGrid: 'standard',
        viewerDensity: 'readable',
        viewerDensityBeforeFit: null,
        viewerViewportHeight: null,
        viewerFocusMode: false,
        invertPolarity: false,
        timeWindow: 10,
        timeOffset: 0,
        analysisResults: {},
        filterPreviewData: null,
        activeFilter: null,
        qualityTimelineBusy: false,
        analysisHistory: [],
        historyUndoing: false,
        currentMontage: 'monopolar',
        reviewPanel: 'quality',
        reviewDockExpanded: true,
        annotations: [],
        annotationFilter: 'all',
        editingAnnotationId: null,
        viewerCursorTime: null,
        viewerSelection: null,
        viewerHover: null,
        viewerDisplay: null,
        viewerDragStart: null,
        viewerContextPoint: null,
        exportBusy: false,
        isImporting: false,
        isLoaded: false
    },

    init() {
        this.bindInteractionCounter();
        this.bindEvents();
        this.bindSidebarControls();
        this.bindViewerDisplayControls();
        this.bindTabNavigation();
        this.bindReviewDock();
        this.bindAnalysisControls();
        this.bindExportControls();
        this.bindFilterControls();
        this.bindMobileControls();
        this.bindAnnotationControls();
        this.bindHistoryControls();
        this.bindViewerInteractions();
        this.bindKeyboardHelp();
        this.bindHFOControls();
        this.finishInitialLoad();
    },

    async finishInitialLoad() {
        this.setLoadingScreenProgress(62, 'Loading workspace controls');
        const fontReady = document.fonts?.ready || Promise.resolve();
        await Promise.race([
            fontReady.catch(() => undefined),
            new Promise(resolve => setTimeout(resolve, 400))
        ]);
        this.setLoadingScreenProgress(100, 'Workspace ready');
        await this.waitForPaint();
        if (!this.state.isImporting) this.hideLoadingScreen();
    },

    waitForPaint() {
        return new Promise(resolve => requestAnimationFrame(() => resolve()));
    },

    showLoadingScreen(title, subtitle) {
        const screen = document.getElementById('loading-screen');
        document.getElementById('loader-title').textContent = title;
        document.getElementById('loader-subtitle').textContent = subtitle;
        screen.classList.remove('hidden');
        screen.removeAttribute('aria-hidden');
        screen.setAttribute('aria-busy', 'true');
        document.body.setAttribute('aria-busy', 'true');
    },

    setLoadingScreenProgress(value, stage) {
        const clamped = Math.max(0, Math.min(100, Number(value) || 0));
        const progress = document.getElementById('loader-progress');
        document.getElementById('loader-stage').textContent = stage;
        document.getElementById('loader-progress-value').textContent = `${Math.round(clamped)}%`;
        document.getElementById('loader-bar-inner').style.setProperty('--loader-progress', `${clamped}%`);
        progress.setAttribute('aria-valuenow', String(Math.round(clamped)));
        progress.setAttribute('aria-valuetext', stage);
    },

    hideLoadingScreen() {
        const screen = document.getElementById('loading-screen');
        screen.classList.add('hidden');
        screen.setAttribute('aria-hidden', 'true');
        screen.setAttribute('aria-busy', 'false');
        document.body.removeAttribute('aria-busy');
    },

    createAnalysisActionId() {
        const cryptoApi = window.crypto;
        if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();

        const bytes = new Uint8Array(16);
        if (typeof cryptoApi?.getRandomValues === 'function') {
            cryptoApi.getRandomValues(bytes);
        } else {
            for (let index = 0; index < bytes.length; index++) {
                bytes[index] = Math.floor(Math.random() * 256);
            }
        }
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    },

    async reportCompletedAnalysis(actionId, count = 1) {
        if (!actionId || window.location.protocol === 'file:') return;
        const requestBody = JSON.stringify(count === 1 ? { actionId } : { actionId, count });

        for (let attempt = 0; attempt < 2; attempt++) {
            let shouldRetry = false;
            try {
                const response = await fetch('/api/analysis-complete', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: requestBody,
                    credentials: 'same-origin',
                    keepalive: true
                });
                if (response.ok || response.status < 500) return;
                shouldRetry = true;
            } catch {
                shouldRetry = true;
            }

            if (!shouldRetry || attempt === 1) return;
            await new Promise(resolve => setTimeout(resolve, 750));
        }
    },

    recordCompletedAnalysis() {
        void this.reportCompletedAnalysis(this.createAnalysisActionId());
    },

    // every real click also counts; clicks are batched so a busy session sends a few small requests
    clickBatchLimit: 100,
    clickFlushDelayMs: 4000,
    pendingClicks: 0,
    clickFlushTimer: null,

    bindInteractionCounter() {
        document.addEventListener('click', (event) => {
            if (event.isTrusted) this.recordClick();
        }, { capture: true, passive: true });
        const flushOnExit = () => this.flushClicks();
        window.addEventListener('pagehide', flushOnExit);
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') flushOnExit();
        });
    },

    recordClick() {
        this.pendingClicks++;
        if (this.pendingClicks >= this.clickBatchLimit) {
            this.flushClicks();
            return;
        }
        if (this.clickFlushTimer === null) {
            this.clickFlushTimer = setTimeout(() => this.flushClicks(), this.clickFlushDelayMs);
        }
    },

    flushClicks() {
        clearTimeout(this.clickFlushTimer);
        this.clickFlushTimer = null;
        while (this.pendingClicks > 0) {
            const count = Math.min(this.pendingClicks, this.clickBatchLimit);
            this.pendingClicks -= count;
            void this.reportCompletedAnalysis(this.createAnalysisActionId(), count);
        }
    },


    bindEvents() {
        const dropZone = document.getElementById('drop-zone');
        const fileInput = document.getElementById('file-input');
        const sampleBtn = document.getElementById('sample-data-btn');
        const newFileBtn = document.getElementById('new-file-btn');
        const logoBtn = document.getElementById('logo-btn');

        dropZone.addEventListener('click', () => fileInput.click());
        dropZone.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            fileInput.click();
        });

        fileInput.addEventListener('change', (e) => {
            if (e.target.files.length > 0) {
                this.loadFile(e.target.files[0]);
            }
        });


        dropZone.addEventListener('dragover', (e) => {
            e.preventDefault();
            dropZone.classList.add('drag-over');
        });

        dropZone.addEventListener('dragleave', () => {
            dropZone.classList.remove('drag-over');
        });

        dropZone.addEventListener('drop', (e) => {
            e.preventDefault();
            dropZone.classList.remove('drag-over');
            if (e.dataTransfer.files.length > 0) {
                this.loadFile(e.dataTransfer.files[0]);
            }
        });


        sampleBtn.addEventListener('click', () => this.loadSampleData());


        newFileBtn.addEventListener('click', () => this.resetToUpload());


        logoBtn.addEventListener('click', () => {
            if (this.state.isLoaded) {
                this.switchTab('viewer');
            }
        });


        window.addEventListener('resize', () => {
            if (this.state.isLoaded) {
                this.debounce('resize', () => this.refreshCurrentView(), 250);
            }
        });
    },

    bindSidebarControls() {
        document.getElementById('channel-search').addEventListener('input', (event) => {
            const query = event.target.value.trim().toLowerCase();
            document.querySelectorAll('#channel-list .channel-item').forEach(item => {
                item.hidden = query.length > 0 && !item.dataset.channelLabel.includes(query);
            });
        });
        
        document.getElementById('amplitude-scale').addEventListener('input', (e) => {
            this.state.amplitudeScale = parseFloat(e.target.value);
            document.getElementById('amplitude-value').textContent = this.state.amplitudeScale.toFixed(1) + '×';
            this.refreshSignalViewer();
            this.refreshFilterComparison();
        });


        document.getElementById('time-window').addEventListener('input', (e) => {
            this.state.timeWindow = parseFloat(e.target.value);
            document.getElementById('time-window-value').textContent = this.state.timeWindow + ' s';
            this.updateTimeOffsetRange();
            this.refreshSignalViewer();
            this.refreshFilterComparison();
        });


        document.getElementById('time-offset').addEventListener('input', (e) => {
            this.state.timeOffset = parseFloat(e.target.value);
            document.getElementById('time-offset-value').textContent = this.state.timeOffset.toFixed(1) + ' s';
            this.refreshSignalViewer();
            this.refreshFilterComparison();
        });


        document.getElementById('select-all-ch').addEventListener('click', () => {
            this.state.selectedChannels = Array.from({ length: this.state.eegData.channelLabels.length }, (_, i) => i);
            this.updateChannelCheckboxes();
            this.refreshSignalViewer();
        });

        document.getElementById('deselect-all-ch').addEventListener('click', () => {
            this.state.selectedChannels = [];
            this.updateChannelCheckboxes();
            this.refreshSignalViewer();
        });


        document.getElementById('jump-to-time-btn').addEventListener('click', () => {
            const targetTime = parseFloat(document.getElementById('jump-to-time').value);
            if (this.state.eegData && isFinite(targetTime)) {
                const maxOffset = Math.max(0, this.state.eegData.duration - this.state.timeWindow);
                const clamped = Math.max(0, Math.min(targetTime, maxOffset));
                this.state.timeOffset = clamped;
                document.getElementById('time-offset').value = clamped;
                document.getElementById('time-offset-value').textContent = clamped.toFixed(1) + ' s';
                this.refreshSignalViewer();
            }
        });


        document.getElementById('time-precision').addEventListener('change', () => {
            this.refreshSignalViewer();
        });

        document.getElementById('trace-palette').addEventListener('change', (event) => {
            this.state.tracePalette = event.target.value;
            this.refreshSignalViewer();
        });
        document.getElementById('viewer-grid').addEventListener('change', (event) => {
            this.state.viewerGrid = event.target.value;
            this.refreshSignalViewer();
        });
        document.getElementById('invert-polarity').addEventListener('change', (event) => {
            this.state.invertPolarity = event.target.checked;
            this.refreshSignalViewer();
        });
    },

    bindViewerDisplayControls() {
        const densitySelect = document.getElementById('viewer-density');
        const focusButton = document.getElementById('viewer-focus');

        densitySelect.addEventListener('change', (event) => {
            this.setViewerDensity(event.target.value);
        });

        document.getElementById('viewer-coverage-action').addEventListener('click', () => {
            this.toggleViewerChannelFit();
        });

        focusButton.addEventListener('click', () => {
            this.setViewerFocusMode(!this.state.viewerFocusMode);
        });

        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape' || !this.state.viewerFocusMode) return;
            this.setViewerFocusMode(false);
        });
    },

    setViewerFocusMode(enabled, options = {}) {
        this.state.viewerFocusMode = Boolean(enabled);
        const dashboard = document.getElementById('dashboard');
        const button = document.getElementById('viewer-focus');
        dashboard.classList.toggle('is-viewer-focus', this.state.viewerFocusMode);
        document.body.classList.toggle('viewer-focus-active', this.state.viewerFocusMode);
        button.setAttribute('aria-pressed', String(this.state.viewerFocusMode));
        button.querySelector('span').textContent = this.state.viewerFocusMode ? 'Exit focus' : 'Focus signal';
        button.title = this.state.viewerFocusMode ? 'Return to the complete workspace' : 'Give the signal viewer the full workspace';
        this.closeViewerContextMenu();

        if (options.refresh === false || !this.state.isLoaded) return;
        requestAnimationFrame(() => {
            requestAnimationFrame(() => this.refreshSignalViewer());
        });
    },

    setViewerDensity(density, options = {}) {
        if (!['readable', 'compact', 'fit'].includes(density)) return;
        this.state.viewerDensity = density;
        this.state.viewerDensityBeforeFit = density === 'fit' ? (options.returnTo || null) : null;
        document.getElementById('viewer-density').value = density;
        this.state.viewerHover = null;
        document.getElementById('viewer-hover-tooltip').hidden = true;
        this.closeViewerContextMenu();
        this.refreshSignalViewer();
    },

    toggleViewerChannelFit() {
        if (!this.state.eegData) return;
        if (this.state.viewerDensity === 'fit') {
            this.setViewerDensity(this.state.viewerDensityBeforeFit || 'readable');
        } else {
            this.setViewerDensity('fit', { returnTo: this.state.viewerDensity });
        }
    },

    updateViewerCoverage() {
        const strip = document.getElementById('viewer-coverage');
        const text = document.getElementById('viewer-coverage-text');
        const action = document.getElementById('viewer-coverage-action');
        const display = this.state.viewerDisplay;
        if (!strip || !display || !this.state.eegData) return;

        const total = display.channels.length;
        const recordedTotal = this.state.eegData.channelLabels.length;
        const deselected = this.state.currentMontage === 'bipolar' ? 0 : recordedTotal - this.state.selectedChannels.length;
        const densityNames = { readable: 'readable', compact: 'compact' };
        const parts = [];
        let state = 'complete';
        action.hidden = true;

        if (total === 0) {
            state = 'empty';
            parts.push(['strong', 'No channels displayed'], ['span', 'Select channels in the sidebar']);
        } else {
            const scroll = document.getElementById('viewer-canvas-scroll');
            const canvas = document.getElementById('viewer-canvas');
            const canvasHeight = parseFloat(canvas.style.height) || canvas.clientHeight;
            const geometry = EEGVisualization.getSignalPlotGeometry(1, canvasHeight);
            const rowHeight = geometry.height / total;
            const viewportHeight = Math.min(canvasHeight, this.state.viewerViewportHeight || scroll.clientHeight);
            const viewTop = Math.min(scroll.scrollTop, Math.max(0, canvasHeight - viewportHeight));
            const viewBottom = viewTop + viewportHeight;
            let first = -1;
            let last = -1;
            for (let row = 0; row < total; row++) {
                const top = geometry.top + row * rowHeight;
                const overlap = Math.min(top + rowHeight, viewBottom) - Math.max(top, viewTop);
                if (overlap >= rowHeight * 0.6) {
                    if (first < 0) first = row;
                    last = row;
                }
            }
            const shown = first < 0 ? 0 : last - first + 1;
            const label = row => display.labels[display.channels[row]];

            if (shown < total) {
                state = 'partial';
                const above = Math.max(0, first);
                const below = total - 1 - Math.max(last, first);
                const where = [above ? `${above} above` : '', below ? `${below} below` : ''].filter(Boolean).join(' · ');
                parts.push(
                    ['strong', shown ? `Channels ${first + 1}–${last + 1} of ${total} in view` : `0 of ${total} channels in view`],
                    ['span', shown ? `${label(first)} to ${label(last)} · ${where}` : where]
                );
                action.textContent = `Fit all ${total}`;
                action.setAttribute('aria-label', `Fit all ${total} channels in view`);
                action.hidden = false;
            } else {
                const scope = deselected > 0 ? `All ${total} selected channels in view` : `All ${total} channels in view`;
                parts.push(['strong', scope]);
                if (deselected > 0) parts.push(['span', `${deselected} deselected in the sidebar`]);
                if (this.state.viewerDensity === 'fit' && this.state.viewerDensityBeforeFit) {
                    state = 'fitted';
                    const previous = densityNames[this.state.viewerDensityBeforeFit] || 'readable';
                    action.textContent = `Return to ${previous} spacing`;
                    action.removeAttribute('aria-label');
                    action.hidden = false;
                }
            }
        }

        strip.dataset.state = state;
        text.replaceChildren(...parts.map(([tag, value]) => {
            const element = document.createElement(tag);
            element.textContent = value;
            return element;
        }));
    },

    getViewerCanvasSizing(channelCount) {
        const isMobile = window.innerWidth <= 768;
        let viewportHeight = isMobile ? 350 : 500;

        if (this.state.viewerFocusMode) {
            const main = document.getElementById('main-content');
            const toolbar = document.querySelector('#tab-viewer > .viewer-toolbar');
            const overview = document.querySelector('#tab-viewer > .viewer-overview');
            const coverage = document.getElementById('viewer-coverage');
            const selectionBar = document.getElementById('viewer-selection-bar');
            const selectionHeight = selectionBar.hidden ? 0 : selectionBar.offsetHeight + 10;
            const reservedHeight = (toolbar?.offsetHeight || 0)
                + (overview?.offsetHeight || 0)
                + (coverage?.offsetHeight || 0)
                + selectionHeight
                + 84;
            viewportHeight = Math.max(isMobile ? 280 : 340, Math.min(1000, (main?.clientHeight || window.innerHeight) - reservedHeight));
        }

        const rowHeight = this.state.viewerDensity === 'compact'
            ? (isMobile ? 25 : 27)
            : (isMobile ? 33 : 36);
        const axesHeight = 45;
        const contentHeight = axesHeight + Math.max(0, channelCount) * rowHeight;
        const canvasHeight = this.state.viewerDensity === 'fit'
            ? viewportHeight
            : Math.max(viewportHeight, contentHeight);

        return {
            canvasHeight: Math.round(canvasHeight),
            viewportHeight: Math.round(viewportHeight),
            scrollable: canvasHeight > viewportHeight + 1
        };
    },

    bindTabNavigation() {
        const navBtns = document.querySelectorAll('.nav-btn');
        navBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                const tab = btn.getAttribute('data-tab');
                this.switchTab(tab);
            });
        });
    },

    bindReviewDock() {
        const tabs = Array.from(document.querySelectorAll('.review-dock-tab'));
        tabs.forEach((tab, index) => {
            tab.addEventListener('click', () => {
                this.setReviewPanel(tab.dataset.reviewPanel, { expand: true });
            });
            tab.addEventListener('keydown', (event) => {
                let nextIndex = null;
                if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
                else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
                else if (event.key === 'Home') nextIndex = 0;
                else if (event.key === 'End') nextIndex = tabs.length - 1;
                if (nextIndex === null) return;
                event.preventDefault();
                this.setReviewPanel(tabs[nextIndex].dataset.reviewPanel, { expand: true, focus: true });
            });
        });
        document.getElementById('review-dock-toggle').addEventListener('click', () => {
            this.setReviewDockExpanded(!this.state.reviewDockExpanded);
        });
        this.setReviewPanel(this.state.reviewPanel, { expand: this.state.reviewDockExpanded });
        this.updateReviewDockSummaries();
    },

    setReviewPanel(panel, options = {}) {
        const allowed = ['quality', 'annotations', 'history'];
        if (!allowed.includes(panel)) return;
        this.state.reviewPanel = panel;
        document.querySelectorAll('.review-dock-tab').forEach(tab => {
            const active = tab.dataset.reviewPanel === panel;
            tab.classList.toggle('active', active);
            tab.setAttribute('aria-selected', String(active));
            tab.tabIndex = active ? 0 : -1;
            if (active && options.focus) tab.focus();
        });
        document.querySelectorAll('.review-dock-panel').forEach(reviewPanel => {
            reviewPanel.hidden = reviewPanel.id !== `review-panel-${panel}`;
        });
        this.setReviewDockExpanded(options.expand !== false);
    },

    setReviewDockExpanded(expanded) {
        this.state.reviewDockExpanded = Boolean(expanded);
        const dock = document.querySelector('.review-dock');
        const content = document.getElementById('review-dock-content');
        const toggle = document.getElementById('review-dock-toggle');
        dock.classList.toggle('is-collapsed', !this.state.reviewDockExpanded);
        content.hidden = !this.state.reviewDockExpanded;
        toggle.setAttribute('aria-expanded', String(this.state.reviewDockExpanded));
        document.getElementById('review-dock-toggle-label').textContent = this.state.reviewDockExpanded ? 'Hide' : 'Show';
    },

    updateReviewDockSummaries() {
        const timeline = this.state.analysisResults.qualityTimeline;
        const flagged = timeline?.segments?.filter(segment => Object.values(segment.channelsByFlag || {}).some(channels => channels.length)).length || 0;
        const qualitySummary = document.getElementById('review-quality-summary');
        const annotationSummary = document.getElementById('review-annotation-summary');
        const historySummary = document.getElementById('review-history-summary');
        if (qualitySummary) {
            qualitySummary.textContent = this.state.qualityTimelineBusy ? '…' : timeline ? String(flagged) : '—';
            qualitySummary.setAttribute('aria-label', this.state.qualityTimelineBusy ? 'Scanning recording' : timeline ? `${flagged} highlighted regions` : 'Not scanned');
        }
        if (annotationSummary) annotationSummary.textContent = String(this.state.annotations.length);
        if (historySummary) historySummary.textContent = String(this.state.analysisHistory.length);
    },

    bindAnalysisControls() {
        
        document.getElementById('spectrum-compute').addEventListener('click', () => this.computeSpectrum());


        document.getElementById('bands-compute').addEventListener('click', () => this.computeBandPowers());
        document.getElementById('bands-display').addEventListener('change', () => {
            if (this.state.analysisResults.bandPowers) {
                this.renderBandPowerCharts();
                this.renderBandPowerSummary();
            }
        });
        document.getElementById('bands-scope').addEventListener('change', () => this.resetBandPowerResults());
        document.getElementById('bands-export').addEventListener('click', () => this.exportBandPowerResults());


        document.getElementById('timefreq-compute').addEventListener('click', () => this.computeSpectrogram());


        document.getElementById('stats-compute').addEventListener('click', () => this.computeStatistics());
        document.getElementById('quality-scan').addEventListener('click', () => this.computeSignalQuality());
        document.getElementById('quality-timeline-scan').addEventListener('click', () => this.scanRecordingQuality());
        document.getElementById('quality-mark-flagged').addEventListener('click', () => {
            const flagged = this.state.analysisResults.quality?.filter(item => item.flags.length).map(item => item.index) || [];
            const before = this.state.badChannels.slice();
            this.state.badChannels = Array.from(new Set([...this.state.badChannels, ...flagged])).sort((a, b) => a - b);
            this.syncBadChannelUI();
            this.updateChannelSelectionCount();
            this.refreshSignalViewer();
            this.recordHistory('channel_status', `Marked ${flagged.length} quality-screened ${flagged.length === 1 ? 'channel' : 'channels'} bad`, before, this.state.badChannels.slice(), {
                type: 'bad_channel_batch',
                previous: before
            });
            this.showToast(`${flagged.length} flagged ${flagged.length === 1 ? 'channel was' : 'channels were'} marked as bad`, 'info');
        });
        document.getElementById('stats-download-csv').addEventListener('click', () => {
            if (this.state.analysisResults.statistics) {
                EEGExport.exportStatsCSV(this.state.eegData.channelLabels, this.state.analysisResults.statistics);
                this.showToast('Statistics CSV download started', 'success');
            }
        });


        document.getElementById('topo-compute').addEventListener('click', () => this.computeTopography());


        document.getElementById('viewer-zoom-in').addEventListener('click', () => {
            const tw = document.getElementById('time-window');
            tw.value = Math.max(0.5, parseFloat(tw.value) - 1);
            tw.dispatchEvent(new Event('input'));
        });

        document.getElementById('viewer-zoom-out').addEventListener('click', () => {
            const tw = document.getElementById('time-window');
            const max = parseFloat(tw.max) || 120;
            tw.value = Math.min(max, parseFloat(tw.value) + 1);
            tw.dispatchEvent(new Event('input'));
        });

        document.getElementById('viewer-fit').addEventListener('click', () => {
            if (this.state.eegData) {
                const tw = document.getElementById('time-window');
                tw.value = Math.max(0.5, this.state.eegData.duration);
                tw.dispatchEvent(new Event('input'));
                const to = document.getElementById('time-offset');
                to.value = 0;
                to.dispatchEvent(new Event('input'));
            }
        });


        document.getElementById('montage-select').addEventListener('change', (event) => {
            const before = this.state.currentMontage;
            const after = event.target.value;
            this.state.currentMontage = after;
            this.refreshSignalViewer();
            if (after === 'bipolar' && this.state.bipolarUnavailable) {
                this.showToast('No standard 10–20 referential channels (for example Fp1, F3, T3/T7) were found, so the double-banana chain cannot be built. Showing the recording as stored.', 'info');
            }
            if (before !== after) {
                const labels = { monopolar: 'Monopolar', average: 'Average reference', bipolar: 'Bipolar' };
                this.recordHistory('montage', `Changed montage to ${labels[after] || after}`, labels[before] || before, labels[after] || after, {
                    type: 'montage',
                    previous: before
                });
            }
        });
    },

    bindHistoryControls() {
        document.getElementById('history-undo').addEventListener('click', () => this.undoLatestHistoryStep());
        document.getElementById('history-restore-raw').addEventListener('click', () => this.resetFilter());
        document.getElementById('history-export').addEventListener('click', () => {
            if (!this.state.eegData || !this.state.analysisHistory.length) {
                this.showToast('Open a recording before downloading workflow history.', 'info');
                return;
            }
            const exported = EEGExport.exportWorkflowHistory(this.state.eegData, this.state.analysisHistory);
            this.showToast(exported ? 'Workflow JSON download started' : 'Workflow JSON could not be prepared', exported ? 'success' : 'error');
        });
    },

    recordHistory(action, summary, before, after, undoData = null) {
        if (this.state.historyUndoing || !this.state.eegData) return;
        this.state.analysisHistory.push({
            id: window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`,
            timestamp: new Date().toISOString(),
            action,
            summary,
            before,
            after,
            reversible: Boolean(undoData),
            undoData,
            undone: false
        });
        this.renderAnalysisHistory();
        if (action !== 'recording') this.recordCompletedAnalysis();
    },

    renderAnalysisHistory() {
        const list = document.getElementById('history-list');
        if (!list) return;
        list.replaceChildren();
        if (!this.state.analysisHistory.length) {
            const empty = document.createElement('li');
            empty.className = 'history-empty';
            empty.textContent = 'Workflow steps will appear here as you review the recording';
            list.appendChild(empty);
        } else {
            for (const entry of this.state.analysisHistory.slice().reverse()) {
                const item = document.createElement('li');
                item.className = `history-item${entry.undone ? ' is-undone' : ''}`;
                const time = document.createElement('time');
                time.className = 'history-time';
                time.dateTime = entry.timestamp;
                time.textContent = new Date(entry.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                const content = document.createElement('div');
                content.className = 'history-content';
                const title = document.createElement('strong');
                title.textContent = entry.summary;
                const comparison = document.createElement('span');
                comparison.textContent = `${this.formatHistoryValue(entry.before)} → ${this.formatHistoryValue(entry.after)}`;
                content.append(title, comparison);
                const state = document.createElement('span');
                state.className = 'history-state';
                state.textContent = entry.undone ? 'Undone' : entry.reversible ? 'Undo available' : 'Recorded';
                item.append(time, content, state);
                list.appendChild(item);
            }
        }

        const latest = this.state.analysisHistory[this.state.analysisHistory.length - 1];
        document.getElementById('history-comparison').textContent = latest
            ? `${latest.summary}: ${this.formatHistoryValue(latest.before)} → ${this.formatHistoryValue(latest.after)}`
            : 'No before-and-after comparison yet';
        document.getElementById('history-undo').disabled = !this.getLatestReversibleHistory();
        document.getElementById('history-restore-raw').disabled = !this.state.filteredData;
        this.updateReviewDockSummaries();
    },

    formatHistoryValue(value) {
        if (Array.isArray(value)) return value.length ? value.join(', ') : 'None';
        if (value === null || value === undefined || value === '') return 'None';
        if (typeof value === 'object') return JSON.stringify(value);
        return String(value);
    },

    getLatestReversibleHistory() {
        return this.state.analysisHistory.slice().reverse().find(entry => entry.reversible && !entry.undone) || null;
    },

    undoLatestHistoryStep() {
        const entry = this.getLatestReversibleHistory();
        if (!entry) return;
        this.state.historyUndoing = true;
        try {
            const undo = entry.undoData;
            if (undo.type === 'bad_channel') {
                this.state.badChannels = undo.wasBad
                    ? Array.from(new Set([...this.state.badChannels, undo.index])).sort((a, b) => a - b)
                    : this.state.badChannels.filter(index => index !== undo.index);
                this.syncBadChannelUI();
                this.updateChannelSelectionCount();
                this.refreshSignalViewer();
            } else if (undo.type === 'bad_channel_batch') {
                this.state.badChannels = undo.previous.slice();
                this.syncBadChannelUI();
                this.updateChannelSelectionCount();
                this.refreshSignalViewer();
            } else if (undo.type === 'montage') {
                document.getElementById('montage-select').value = undo.previous;
                this.state.currentMontage = undo.previous;
                this.refreshSignalViewer();
            } else if (undo.type === 'annotation_exclusion') {
                this.state.annotations = this.state.annotations.map(annotation => annotation.id === undo.annotationId
                    ? { ...annotation, excludeFromAnalysis: undo.previous }
                    : annotation);
                this.renderAnnotations();
            } else if (undo.type === 'filter_to_raw') {
                this.state.filteredData = null;
                this.state.filterPreviewData = null;
                this.state.activeFilter = null;
                this.updateFilterStatus(null);
                delete this.state.analysisResults.qualityTimeline;
                this.renderQualityTimeline();
                document.getElementById('quality-timeline-status').textContent = 'Signal state changed · scan the recording again';
                this.refreshSignalViewer();
            }
            entry.undone = true;
            this.showToast(`Undid: ${entry.summary}`, 'info');
        } finally {
            this.state.historyUndoing = false;
            this.renderAnalysisHistory();
        }
    },

    bindFilterControls() {
        
        document.querySelectorAll('.filter-type-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('.filter-type-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');

                const type = btn.getAttribute('data-filter');
                const showNotch = type === 'notch';
                const showLow = (type === 'bandpass' || type === 'highpass');
                const showHigh = (type === 'bandpass' || type === 'lowpass');

                document.getElementById('filter-low-group').style.display = showLow ? '' : 'none';
                document.getElementById('filter-high-group').style.display = showHigh ? '' : 'none';
                document.getElementById('filter-notch-group').style.display = showNotch ? '' : 'none';
            });
        });

        document.getElementById('filter-preview').addEventListener('click', () => this.previewFilter());
        document.getElementById('filter-apply').addEventListener('click', () => this.applyFilter());
        document.getElementById('filter-reset').addEventListener('click', () => this.resetFilter());
    },

    //  mobile Controls 

    _mobileMoreOpen: false,

    bindMobileControls() {
        const sidebarToggle = document.getElementById('mobile-sidebar-toggle');
        const sidebar = document.getElementById('sidebar');
        const overlay = document.getElementById('mobile-sidebar-overlay');

        // sidebar
        if (sidebarToggle) {
            sidebarToggle.addEventListener('click', () => {
                this.toggleMobileSidebar();
            });
        }

        if (overlay) {
            overlay.addEventListener('click', () => {
                this.closeMobileSidebar();
            });
        }
        document.querySelectorAll('.mobile-nav-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const tab = btn.getAttribute('data-tab');
                if (tab === 'more') {
                    this.toggleMobileMoreMenu();
                    return;
                }
                this.closeMobileMoreMenu();
                this.switchTab(tab);
            });
        });
        document.querySelectorAll('.mobile-more-item').forEach(btn => {
            btn.addEventListener('click', () => {
                const tab = btn.getAttribute('data-tab');
                this.closeMobileMoreMenu();
                this.switchTab(tab);
            });
        });
        document.addEventListener('click', (e) => {
            if (this._mobileMoreOpen) {
                const moreMenu = document.getElementById('mobile-more-menu');
                const moreBtn = document.getElementById('mobile-nav-more-btn');
                if (!moreMenu.contains(e.target) && !moreBtn.contains(e.target)) {
                    this.closeMobileMoreMenu();
                }
            }
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                this.closeMobileSidebar();
                this.closeMobileMoreMenu();
            }
        });
    },

    toggleMobileSidebar() {
        const sidebar = document.getElementById('sidebar');
        const overlay = document.getElementById('mobile-sidebar-overlay');
        if (sidebar.classList.contains('mobile-open')) {
            this.closeMobileSidebar();
        } else {
            sidebar.classList.add('mobile-open');
            overlay.classList.add('active');
            document.body.style.overflow = 'hidden';
        }
    },

    closeMobileSidebar() {
        const sidebar = document.getElementById('sidebar');
        const overlay = document.getElementById('mobile-sidebar-overlay');
        sidebar.classList.remove('mobile-open');
        overlay.classList.remove('active');
        document.body.style.overflow = '';
    },

    toggleMobileMoreMenu() {
        if (this._mobileMoreOpen) {
            this.closeMobileMoreMenu();
        } else {
            document.getElementById('mobile-more-menu').classList.add('visible');
            this._mobileMoreOpen = true;
        }
    },

    closeMobileMoreMenu() {
        document.getElementById('mobile-more-menu').classList.remove('visible');
        this._mobileMoreOpen = false;
    },

    updateMobileNav(tab) {
        const primaryTabs = ['viewer', 'spectrum', 'bands', 'filter'];
        const moreTabs = ['hfo', 'timefreq', 'stats', 'topo', 'export'];

        document.querySelectorAll('.mobile-nav-btn').forEach(btn => {
            const btnTab = btn.getAttribute('data-tab');
            if (btnTab === 'more') {
                btn.classList.toggle('active', moreTabs.includes(tab));
            } else {
                btn.classList.toggle('active', btnTab === tab);
            }
        });

        document.querySelectorAll('.mobile-more-item').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-tab') === tab);
        });
    },

    bindAnnotationControls() {
        const form = document.getElementById('annotation-form');
        const importInput = document.getElementById('annotation-import-input');
        const syncBundleAvailability = () => {
            const duration = Number(document.getElementById('annotation-duration').value);
            const bundle = document.getElementById('annotation-export-bundle');
            bundle.disabled = !Number.isFinite(duration) || duration <= 0;
            if (bundle.disabled) bundle.checked = false;
            bundle.closest('label')?.classList.toggle('is-disabled', bundle.disabled);
        };
        document.getElementById('annotation-duration').addEventListener('input', syncBundleAvailability);
        document.getElementById('annotation-import-btn').addEventListener('click', () => importInput.click());
        importInput.addEventListener('change', async () => {
            const file = importInput.files?.[0];
            if (file) await this.importAnnotations(file);
            importInput.value = '';
        });
        document.getElementById('add-annotation-btn').addEventListener('click', () => this.openAnnotationForm());
        document.getElementById('annotation-cancel').addEventListener('click', () => {
            form.hidden = true;
            form.reset();
            this.state.editingAnnotationId = null;
            document.getElementById('annotation-submit').textContent = 'Save annotation';
        });
        document.getElementById('annotation-filter').addEventListener('change', (event) => {
            this.state.annotationFilter = event.target.value;
            this.renderAnnotations();
        });
        form.addEventListener('submit', (event) => {
            event.preventDefault();
            if (!this.state.eegData) return;

            const onset = parseFloat(document.getElementById('annotation-onset').value);
            const duration = parseFloat(document.getElementById('annotation-duration').value);
            const note = document.getElementById('annotation-note').value.trim();
            if (!Number.isFinite(onset) || !Number.isFinite(duration) || onset < 0 || duration < 0 || onset + duration > this.state.eegData.duration || !note) {
                this.showToast('Enter a non-negative onset and duration, then add a note before saving.', 'error');
                return;
            }

            const channelMode = document.getElementById('annotation-channels').value;
            const channels = channelMode === 'selected'
                ? this.state.selectedChannels.map(index => this.state.eegData.channelLabels[index])
                : [];

            const existing = this.state.annotations.find(item => item.id === this.state.editingAnnotationId);
            const previousExclusion = Boolean(existing?.excludeFromAnalysis);
            const exportBundle = document.getElementById('annotation-export-bundle').checked;
            const annotation = {
                id: existing?.id || window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`,
                onset,
                duration,
                type: document.getElementById('annotation-type').value,
                channels,
                note,
                excludeFromAnalysis: document.getElementById('annotation-exclude').checked,
                workspaceSnapshot: this.getCurrentWorkspaceSnapshot(),
                createdAt: existing?.createdAt || new Date().toISOString(),
                updatedAt: existing ? new Date().toISOString() : undefined
            };
            if (existing) {
                this.state.annotations = this.state.annotations.map(item => item.id === existing.id ? annotation : item);
            } else {
                this.state.annotations.push(annotation);
            }
            this.state.annotations.sort((a, b) => a.onset - b.onset);
            const edited = Boolean(existing);
            this.state.editingAnnotationId = null;
            form.hidden = true;
            form.reset();
            document.getElementById('annotation-duration').value = '0';
            document.getElementById('annotation-submit').textContent = 'Save annotation';
            this.renderAnnotations();
            const rangeLabel = duration > 0
                ? `${onset.toFixed(2)}–${(onset + duration).toFixed(2)} seconds`
                : `${onset.toFixed(2)} seconds`;
            this.recordHistory(
                'annotation',
                annotation.excludeFromAnalysis
                    ? `Flagged ${rangeLabel} for analysis exclusion`
                    : `${edited ? 'Updated' : 'Added'} annotation at ${rangeLabel}`,
                previousExclusion ? 'Exclusion flagged' : edited ? 'Existing annotation' : 'No annotation',
                annotation.excludeFromAnalysis ? 'Exclusion flagged' : 'Annotation saved',
                previousExclusion !== annotation.excludeFromAnalysis
                    ? { type: 'annotation_exclusion', annotationId: annotation.id, previous: previousExclusion }
                    : null
            );
            if (exportBundle) {
                const exported = EEGExport.exportAnnotatedSignalBundle(this.state.eegData, this.state.filteredData, annotation, this.state.activeFilter);
                this.showToast(
                    exported
                        ? `${edited ? 'Annotation updated' : 'Annotation saved'} and signal bundle download started`
                        : `${edited ? 'Annotation updated' : 'Annotation saved'}, but the signal bundle needs a non-zero time range`,
                    exported ? 'success' : 'info'
                );
            } else {
                this.showToast(edited ? 'Annotation updated' : 'Annotation saved', 'success');
            }
        });
    },

    getCurrentWorkspaceSnapshot() {
        return {
            capturedAt: new Date().toISOString(),
            signalState: this.state.filteredData ? 'filtered' : 'raw',
            montage: document.getElementById('montage-select')?.value || 'monopolar',
            filter: this.state.activeFilter ? { ...this.state.activeFilter } : null
        };
    },

    formatWorkspaceSnapshot(snapshot = this.getCurrentWorkspaceSnapshot()) {
        const montageLabels = {
            monopolar: 'Monopolar',
            average: 'Average reference',
            bipolar: 'Bipolar'
        };
        const signal = snapshot.signalState === 'filtered' ? 'Filtered signal' : 'Raw signal';
        const montage = montageLabels[snapshot.montage] || snapshot.montage;
        const filter = snapshot.filter?.description || 'No applied filter';
        return `${signal} · ${montage} · ${filter}`;
    },

    updateAnnotationStatePreview() {
        const output = document.getElementById('annotation-state-preview');
        if (output) output.textContent = this.formatWorkspaceSnapshot();
    },

    openAnnotationForm(range = null, defaults = {}) {
        if (!this.state.eegData) return;
        this.setReviewPanel('annotations', { expand: true });
        const form = document.getElementById('annotation-form');
        form.reset();
        this.state.editingAnnotationId = null;
        document.getElementById('annotation-submit').textContent = 'Save annotation';
        const selectedRange = range || this.state.viewerSelection;
        const onset = selectedRange?.start ?? this.state.viewerCursorTime ?? this.state.timeOffset;
        const duration = selectedRange ? Math.max(0, selectedRange.end - selectedRange.start) : 0;
        document.getElementById('annotation-onset').value = onset.toFixed(3);
        document.getElementById('annotation-duration').value = duration.toFixed(3);
        document.getElementById('annotation-type').value = defaults.type || 'observation';
        document.getElementById('annotation-note').value = defaults.note || '';
        document.getElementById('annotation-exclude').checked = Boolean(defaults.excludeFromAnalysis);
        const bundle = document.getElementById('annotation-export-bundle');
        bundle.checked = false;
        bundle.disabled = duration <= 0;
        bundle.closest('label')?.classList.toggle('is-disabled', bundle.disabled);
        this.updateAnnotationStatePreview();
        form.hidden = false;
        document.getElementById('annotation-note').focus();
    },

    async importAnnotations(file) {
        if (!this.state.eegData) return;
        try {
            const text = await file.text();
            const delimiter = file.name.toLowerCase().endsWith('.tsv') || text.split(/\r?\n/, 1)[0].includes('\t') ? '\t' : ',';
            const rows = EEGParsers.parseDelimitedRows(text, delimiter);
            if (rows.length < 2) throw new Error('The file does not contain any annotation rows.');
            const headers = rows[0].map(value => value.trim().toLowerCase());
            const column = (...names) => names.map(name => headers.indexOf(name)).find(index => index >= 0) ?? -1;
            const onsetIndex = column('onset', 'onset_seconds', 'time', 'time_seconds');
            if (onsetIndex < 0) throw new Error('Add an onset column before importing this file.');
            const durationIndex = column('duration', 'duration_seconds');
            const typeIndex = column('trial_type', 'type', 'label');
            const channelsIndex = column('channel', 'channels');
            const noteIndex = column('description', 'note');
            const exclusionIndex = column('exclude_from_analysis');
            const signalStateIndex = column('signal_state');
            const montageIndex = column('montage');
            const filterIndex = column('filter');
            const createdIndex = column('created_at');
            const existing = new Set(this.state.annotations.map(item => `${item.onset}|${item.duration}|${item.type}|${item.note}`));
            let imported = 0;
            let skipped = 0;

            for (const row of rows.slice(1)) {
                const onset = Number(row[onsetIndex]);
                const duration = durationIndex >= 0 ? Number(row[durationIndex] || 0) : 0;
                const typeValue = typeIndex >= 0 ? row[typeIndex] : 'observation';
                const normalizedType = String(typeValue).trim().toLowerCase().replace(/[\s-]+/g, '_');
                const supportedTypes = ['eye_blink', 'muscle_artifact', 'bad_electrode', 'clinical_event', 'uncertain', 'observation', 'bad_artifact', 'signal_quality'];
                const type = supportedTypes.includes(normalizedType) ? normalizedType : 'observation';
                const note = noteIndex >= 0 ? row[noteIndex].trim() : typeValue.replace(/_/g, ' ');
                if (!Number.isFinite(onset) || !Number.isFinite(duration) || onset < 0 || duration < 0 || onset + duration > this.state.eegData.duration || !note) {
                    skipped++;
                    continue;
                }
                const channelsValue = channelsIndex >= 0 ? row[channelsIndex] : '';
                const channels = channelsValue && channelsValue.toLowerCase() !== 'n/a'
                    ? channelsValue.split('|').map(value => value.trim()).filter(Boolean)
                    : [];
                const signature = `${onset}|${duration}|${type}|${note}`;
                if (existing.has(signature)) {
                    skipped++;
                    continue;
                }
                existing.add(signature);
                const exclusionValue = exclusionIndex >= 0 ? String(row[exclusionIndex]).trim().toLowerCase() : '';
                const signalState = signalStateIndex >= 0 ? String(row[signalStateIndex]).trim().toLowerCase() : '';
                const montage = montageIndex >= 0 ? String(row[montageIndex]).trim().toLowerCase() : '';
                const filterDescription = filterIndex >= 0 ? String(row[filterIndex]).trim() : '';
                this.state.annotations.push({
                    id: window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`,
                    onset,
                    duration,
                    type,
                    channels,
                    note,
                    excludeFromAnalysis: ['true', '1', 'yes'].includes(exclusionValue),
                    workspaceSnapshot: signalState || montage || filterDescription ? {
                        capturedAt: new Date().toISOString(),
                        signalState: signalState === 'filtered' ? 'filtered' : 'raw',
                        montage: ['monopolar', 'average', 'bipolar'].includes(montage) ? montage : 'monopolar',
                        filter: filterDescription ? { description: filterDescription } : null
                    } : null,
                    createdAt: createdIndex >= 0 && row[createdIndex] ? row[createdIndex] : new Date().toISOString(),
                    importedFrom: file.name
                });
                imported++;
            }

            this.state.annotations.sort((a, b) => a.onset - b.onset);
            this.renderAnnotations();
            if (imported > 0) this.recordCompletedAnalysis();
            this.showToast(`Imported ${imported} ${imported === 1 ? 'annotation' : 'annotations'}${skipped ? ` · skipped ${skipped}` : ''}`, imported ? 'success' : 'info');
        } catch (error) {
            this.showToast(`Annotations could not be imported: ${error.message}`, 'error');
        }
    },

    editAnnotation(annotation) {
        this.setReviewPanel('annotations', { expand: true });
        const form = document.getElementById('annotation-form');
        this.state.editingAnnotationId = annotation.id;
        document.getElementById('annotation-onset').value = annotation.onset.toFixed(3);
        document.getElementById('annotation-duration').value = annotation.duration.toFixed(3);
        document.getElementById('annotation-type').value = annotation.type;
        document.getElementById('annotation-channels').value = annotation.channels?.length ? 'selected' : '';
        document.getElementById('annotation-note').value = annotation.note;
        document.getElementById('annotation-exclude').checked = Boolean(annotation.excludeFromAnalysis);
        const bundle = document.getElementById('annotation-export-bundle');
        bundle.checked = false;
        bundle.disabled = annotation.duration <= 0;
        bundle.closest('label')?.classList.toggle('is-disabled', bundle.disabled);
        this.updateAnnotationStatePreview();
        document.getElementById('annotation-submit').textContent = 'Update annotation';
        form.hidden = false;
        form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        document.getElementById('annotation-note').focus();
    },

    renderAnnotations() {
        const list = document.getElementById('annotation-list');
        const count = this.state.annotations.length;
        const visibleAnnotations = this.state.annotationFilter === 'all'
            ? this.state.annotations
            : this.state.annotations.filter(item => item.type === this.state.annotationFilter);
        document.getElementById('annotation-count').textContent = visibleAnnotations.length === count
            ? `${count} ${count === 1 ? 'annotation' : 'annotations'}`
            : `${visibleAnnotations.length} of ${count} annotations`;
        this.updateReviewDockSummaries();
        document.getElementById('previous-note').disabled = count === 0;
        document.getElementById('next-note').disabled = count === 0;
        list.replaceChildren();

        if (visibleAnnotations.length === 0) {
            const empty = document.createElement('p');
            empty.className = 'annotation-empty';
            empty.textContent = count
                ? 'No annotations match this filter.'
                : 'No annotations yet. Select a point or range, then choose Add annotation.';
            list.appendChild(empty);
            this.refreshSignalOverlay();
            this.renderQualityTimelineAnnotations();
            return;
        }

        const annotationTypeLabels = {
            eye_blink: 'Eye blink',
            muscle_artifact: 'Muscle artifact',
            bad_electrode: 'Bad electrode',
            clinical_event: 'Clinical event',
            uncertain: 'Uncertain',
            observation: 'General observation',
            bad_artifact: 'Other artifact / bad segment',
            signal_quality: 'Signal quality'
        };
        for (const annotation of visibleAnnotations) {
            const row = document.createElement('article');
            row.className = 'annotation-row';

            const jump = document.createElement('button');
            jump.type = 'button';
            jump.className = 'annotation-time';
            const end = annotation.onset + annotation.duration;
            jump.textContent = annotation.duration > 0
                ? `${annotation.onset.toFixed(2)}–${end.toFixed(2)} s`
                : `${annotation.onset.toFixed(2)} s`;
            jump.title = 'Move the signal viewer to this annotation';
            jump.addEventListener('click', () => {
                this.setTimeOffset(annotation.onset);
            });

            const content = document.createElement('div');
            content.className = 'annotation-content';
            const meta = document.createElement('strong');
            const channelText = annotation.channels?.length ? ` · ${annotation.channels.join(', ')}` : '';
            meta.textContent = (annotationTypeLabels[annotation.type] || annotation.type.replace(/_/g, ' ')) + channelText;
            const note = document.createElement('p');
            note.textContent = annotation.note;
            const badges = document.createElement('div');
            badges.className = 'annotation-badges';
            if (annotation.excludeFromAnalysis) {
                const exclusion = document.createElement('span');
                exclusion.className = 'annotation-badge annotation-badge-warning';
                exclusion.textContent = 'Exclusion flag';
                badges.appendChild(exclusion);
            }
            if (annotation.workspaceSnapshot) {
                const state = document.createElement('span');
                state.className = 'annotation-badge';
                state.textContent = this.formatWorkspaceSnapshot(annotation.workspaceSnapshot);
                badges.appendChild(state);
            }
            content.append(meta, note);
            if (badges.childElementCount) content.appendChild(badges);

            const actions = document.createElement('div');
            actions.className = 'annotation-row-actions';
            const edit = document.createElement('button');
            edit.type = 'button';
            edit.className = 'annotation-edit';
            edit.textContent = 'Edit';
            edit.setAttribute('aria-label', `Edit annotation at ${annotation.onset.toFixed(2)} seconds`);
            edit.addEventListener('click', () => this.editAnnotation(annotation));

            if (annotation.duration > 0) {
                const exportBundle = document.createElement('button');
                exportBundle.type = 'button';
                exportBundle.className = 'annotation-export';
                exportBundle.textContent = 'Export bundle';
                exportBundle.setAttribute('aria-label', `Export annotated signal from ${annotation.onset.toFixed(2)} seconds`);
                exportBundle.addEventListener('click', () => {
                    const exported = EEGExport.exportAnnotatedSignalBundle(this.state.eegData, this.state.filteredData, annotation, this.state.activeFilter);
                    this.showToast(exported ? 'Annotated signal bundle download started' : 'The annotated signal bundle could not be prepared', exported ? 'success' : 'error');
                });
                actions.appendChild(exportBundle);
            }

            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'annotation-remove';
            remove.textContent = 'Delete';
            remove.setAttribute('aria-label', `Delete annotation at ${annotation.onset.toFixed(2)} seconds`);
            remove.addEventListener('click', () => {
                this.state.annotations = this.state.annotations.filter(item => item.id !== annotation.id);
                this.renderAnnotations();
                this.recordHistory(
                    'annotation',
                    `Deleted annotation at ${annotation.onset.toFixed(2)} seconds`,
                    'Annotation saved',
                    'Annotation deleted',
                    null
                );
            });

            actions.append(edit, remove);
            row.append(jump, content, actions);
            list.appendChild(row);
        }
        this.refreshSignalOverlay();
        this.renderQualityTimelineAnnotations();
    },

    jumpToAnnotation(direction) {
        if (!this.state.annotations.length) return;
        const notes = this.state.annotations.slice().sort((a, b) => a.onset - b.onset);
        const anchor = this.state.viewerCursorTime ?? this.state.timeOffset;
        const target = direction > 0
            ? notes.find(note => note.onset > anchor + 0.001) || notes[0]
            : notes.slice().reverse().find(note => note.onset < anchor - 0.001) || notes[notes.length - 1];
        this.state.viewerCursorTime = target.onset;
        this.state.viewerSelection = target.duration > 0
            ? { start: target.onset, end: target.onset + target.duration }
            : null;
        this.setTimeOffset(Math.max(0, target.onset - this.state.timeWindow * 0.15));
        this.updateViewerSelectionBar();
        this.refreshSignalOverlay();
    },

    bindViewerInteractions() {
        const overlay = document.getElementById('viewer-interaction-canvas');
        const overview = document.getElementById('viewer-overview-canvas');
        const viewerScroll = document.getElementById('viewer-canvas-scroll');
        const tooltip = document.getElementById('viewer-hover-tooltip');
        const contextMenu = document.getElementById('viewer-context-menu');

        const clearViewerSelection = () => {
            this.state.viewerSelection = null;
            this.state.viewerCursorTime = null;
            this.updateViewerSelectionBar();
            this.refreshSignalOverlay();
        };

        const moveFromOverview = (event) => {
            if (!this.state.eegData) return;
            const rect = overview.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
            this.setTimeOffset(ratio * this.state.eegData.duration - this.state.timeWindow / 2);
        };
        overview.addEventListener('pointerdown', (event) => {
            overview.setPointerCapture?.(event.pointerId);
            moveFromOverview(event);
        });
        overview.addEventListener('pointermove', (event) => {
            if (event.buttons === 1) moveFromOverview(event);
        });
        overview.addEventListener('keydown', (event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const direction = event.key === 'ArrowLeft' ? -1 : 1;
            this.setTimeOffset(this.state.timeOffset + direction * this.state.timeWindow);
        });

        viewerScroll.addEventListener('scroll', () => {
            this.state.viewerHover = null;
            tooltip.hidden = true;
            this.closeViewerContextMenu();
            this.updateViewerCoverage();
            this.debounce('viewer-channel-scroll', () => this.refreshSignalOverlay(), 16);
        });

        overlay.addEventListener('pointerdown', (event) => {
            if (event.button !== 0 || !this.state.eegData) return;
            this.closeViewerContextMenu();
            const point = this.getViewerPoint(event);
            if (!point) return;
            overlay.setPointerCapture?.(event.pointerId);
            this.state.viewerDragStart = point.time;
            this.state.viewerSelection = null;
            this.state.viewerCursorTime = null;
            this.updateViewerSelectionBar();
            this.refreshSignalOverlay();
        });

        overlay.addEventListener('pointermove', (event) => {
            if (!this.state.eegData) return;
            const point = this.getViewerPoint(event);
            if (!point) {
                tooltip.hidden = true;
                return;
            }
            this.state.viewerHover = point;
            this.updateViewerTooltip(point, event);
            if (this.state.viewerDragStart !== null) {
                this.state.viewerSelection = {
                    start: Math.min(this.state.viewerDragStart, point.time),
                    end: Math.max(this.state.viewerDragStart, point.time)
                };
                this.updateViewerSelectionBar();
            }
            this.refreshSignalOverlay();
        });

        overlay.addEventListener('pointerup', (event) => {
            if (this.state.viewerDragStart === null) return;
            const point = this.getViewerPoint(event);
            if (point) {
                const distance = Math.abs(point.time - this.state.viewerDragStart);
                if (distance < Math.max(0.005, this.state.timeWindow / 500)) {
                    this.state.viewerCursorTime = point.time;
                    this.state.viewerSelection = null;
                }
            }
            this.state.viewerDragStart = null;
            this.updateViewerSelectionBar();
            this.refreshSignalOverlay();
        });

        overlay.addEventListener('pointerleave', () => {
            if (this.state.viewerDragStart === null) {
                this.state.viewerHover = null;
                tooltip.hidden = true;
                this.refreshSignalOverlay();
            }
        });

        overlay.addEventListener('contextmenu', (event) => {
            if (!this.state.eegData) return;
            event.preventDefault();
            const point = this.getViewerPoint(event);
            if (point) this.openViewerContextMenu(event, point);
        });

        overlay.addEventListener('wheel', (event) => {
            const horizontalIntent = event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY);
            if (!horizontalIntent || !this.state.eegData) return;
            event.preventDefault();
            const delta = Math.abs(event.deltaX) > 0 ? event.deltaX : event.deltaY;
            this.setTimeOffset(this.state.timeOffset + (delta / 500) * this.state.timeWindow);
        }, { passive: false });

        overlay.addEventListener('keydown', (event) => {
            if (!this.state.eegData) return;
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                event.preventDefault();
                const direction = event.key === 'ArrowLeft' ? -1 : 1;
                this.setTimeOffset(this.state.timeOffset + direction * this.state.timeWindow * 0.1);
            } else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && viewerScroll.dataset.scrollable === 'true') {
                event.preventDefault();
                const direction = event.key === 'ArrowUp' ? -1 : 1;
                const rowHeight = this.state.viewerDensity === 'compact' ? 27 : 36;
                viewerScroll.scrollBy({ top: direction * rowHeight, behavior: 'auto' });
            } else if ((event.key === 'PageUp' || event.key === 'PageDown') && viewerScroll.dataset.scrollable === 'true') {
                event.preventDefault();
                const direction = event.key === 'PageUp' ? -1 : 1;
                viewerScroll.scrollBy({ top: direction * viewerScroll.clientHeight * 0.8, behavior: 'auto' });
            } else if (event.key.toLowerCase() === 'a') {
                event.preventDefault();
                this.openAnnotationForm();
            } else if (event.key.toLowerCase() === 'n') {
                event.preventDefault();
                this.jumpToAnnotation(1);
            } else if (event.key.toLowerCase() === 'p') {
                event.preventDefault();
                this.jumpToAnnotation(-1);
            } else if (event.key.toLowerCase() === 'f' && !event.metaKey && !event.ctrlKey && !event.altKey) {
                event.preventDefault();
                this.toggleViewerChannelFit();
            } else if (event.key === '+' || event.key === '=') {
                event.preventDefault();
                document.getElementById('viewer-zoom-in').click();
            } else if (event.key === '-' || event.key === '_') {
                event.preventDefault();
                document.getElementById('viewer-zoom-out').click();
            } else if (event.key === 'Escape') {
                this.closeViewerContextMenu();
                clearViewerSelection();
            }
        });

        document.getElementById('selection-annotate').addEventListener('click', () => this.openAnnotationForm(this.state.viewerSelection));
        document.getElementById('selection-export').addEventListener('click', () => this.exportViewerSelection());
        document.getElementById('selection-clear').addEventListener('click', () => {
            clearViewerSelection();
        });
        document.getElementById('previous-note').addEventListener('click', () => this.jumpToAnnotation(-1));
        document.getElementById('next-note').addEventListener('click', () => this.jumpToAnnotation(1));

        document.getElementById('context-add-note').addEventListener('click', () => {
            this.closeViewerContextMenu();
            this.openAnnotationForm(this.state.viewerSelection);
        });
        document.getElementById('context-mark-artifact').addEventListener('click', () => {
            this.closeViewerContextMenu();
            this.openAnnotationForm(this.state.viewerSelection, { type: 'bad_artifact' });
        });
        document.getElementById('context-use-export').addEventListener('click', () => {
            this.closeViewerContextMenu();
            this.useViewerRangeForExport();
        });
        document.getElementById('context-export-csv').addEventListener('click', () => {
            this.closeViewerContextMenu();
            this.exportViewerSelection();
        });
        document.getElementById('context-clear-selection').addEventListener('click', () => {
            this.closeViewerContextMenu();
            clearViewerSelection();
        });
        contextMenu.addEventListener('keydown', (event) => {
            const items = Array.from(contextMenu.querySelectorAll('[role="menuitem"]:not(:disabled)'));
            const currentIndex = items.indexOf(document.activeElement);
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const direction = event.key === 'ArrowDown' ? 1 : -1;
                const nextIndex = (currentIndex + direction + items.length) % items.length;
                items[nextIndex]?.focus({ preventScroll: true });
            } else if (event.key === 'Home' || event.key === 'End') {
                event.preventDefault();
                items[event.key === 'Home' ? 0 : items.length - 1]?.focus({ preventScroll: true });
            } else if (event.key.toLowerCase() === 'a') {
                event.preventDefault();
                this.closeViewerContextMenu();
                this.openAnnotationForm(this.state.viewerSelection);
            } else if (event.key === 'Escape') {
                event.preventDefault();
                this.closeViewerContextMenu();
                clearViewerSelection();
                overlay.focus({ preventScroll: true });
            }
        });
        document.addEventListener('pointerdown', (event) => {
            if (!contextMenu.hidden && !contextMenu.contains(event.target) && event.target !== overlay) {
                this.closeViewerContextMenu();
            }
        });
        document.addEventListener('scroll', () => this.closeViewerContextMenu(), true);
    },

    bindKeyboardHelp() {
        const dialog = document.getElementById('keyboard-help-dialog');
        const open = () => {
            if (!dialog.open) dialog.showModal?.();
        };
        document.getElementById('keyboard-help-btn').addEventListener('click', open);
        document.getElementById('keyboard-help-close').addEventListener('click', () => dialog.close());
        dialog.addEventListener('click', (event) => {
            if (event.target === dialog) dialog.close();
        });
        document.addEventListener('keydown', (event) => {
            const target = event.target;
            const isTyping = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
            if (!isTyping && event.key === '?') {
                event.preventDefault();
                open();
            }
        });
    },

    getViewerPoint(event) {
        const overlay = document.getElementById('viewer-interaction-canvas');
        const display = this.state.viewerDisplay;
        if (!display || display.channels.length === 0) return null;
        const rect = overlay.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        const geometry = EEGVisualization.getSignalPlotGeometry(rect.width, rect.height);
        if (x < geometry.left || x > geometry.right || y < geometry.top || y > geometry.bottom) return null;

        const ratio = (x - geometry.left) / geometry.width;
        const time = Math.min(this.state.eegData.duration, this.state.timeOffset + ratio * this.state.timeWindow);
        const channelPosition = Math.min(display.channels.length - 1, Math.max(0, Math.floor((y - geometry.top) / geometry.height * display.channels.length)));
        const channelIndex = display.channels[channelPosition];
        const sample = Math.min(display.data[channelIndex].length - 1, Math.max(0, Math.round(time * this.state.eegData.sampleRate)));
        return {
            x,
            y,
            time,
            channel: display.labels[channelIndex],
            amplitude: display.data[channelIndex][sample]
        };
    },

    openViewerContextMenu(event, point) {
        const menu = document.getElementById('viewer-context-menu');
        const container = document.getElementById('viewer-canvas-container');
        const selection = this.state.viewerSelection;
        const isInsideSelection = Boolean(selection && point.time >= selection.start && point.time <= selection.end);

        if (!isInsideSelection) {
            this.state.viewerSelection = null;
            this.state.viewerCursorTime = point.time;
        }
        this.state.viewerContextPoint = point;
        this.updateViewerSelectionBar();
        this.refreshSignalOverlay();

        const activeSelection = this.state.viewerSelection;
        document.getElementById('viewer-context-time').textContent = activeSelection
            ? `${activeSelection.start.toFixed(3)}–${activeSelection.end.toFixed(3)} s`
            : `${point.time.toFixed(3)} s · ${point.channel}`;
        document.getElementById('viewer-context-detail').textContent = activeSelection
            ? `${(activeSelection.end - activeSelection.start).toFixed(3)} s selected`
            : `${point.amplitude.toFixed(2)} µV at the selected point`;
        document.getElementById('context-use-export').disabled = !activeSelection;
        document.getElementById('context-export-csv').disabled = !activeSelection;

        menu.hidden = false;
        const containerRect = container.getBoundingClientRect();
        const x = event.clientX - containerRect.left;
        const y = event.clientY - containerRect.top;
        const left = Math.max(8, Math.min(x, container.clientWidth - menu.offsetWidth - 8));
        const top = Math.max(8, Math.min(y, container.clientHeight - menu.offsetHeight - 8));
        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;
        document.getElementById('context-add-note').focus({ preventScroll: true });
    },

    closeViewerContextMenu() {
        const menu = document.getElementById('viewer-context-menu');
        if (menu) menu.hidden = true;
    },

    updateViewerTooltip(point, event) {
        const tooltip = document.getElementById('viewer-hover-tooltip');
        const container = document.getElementById('viewer-canvas-container').getBoundingClientRect();
        tooltip.textContent = `${point.time.toFixed(3)} s · ${point.channel} · ${point.amplitude.toFixed(2)} µV`;
        tooltip.style.left = `${Math.min(container.width - 210, Math.max(8, event.clientX - container.left + 12))}px`;
        tooltip.style.top = `${Math.max(8, event.clientY - container.top - 34)}px`;
        tooltip.hidden = false;
    },

    updateViewerSelectionBar() {
        const bar = document.getElementById('viewer-selection-bar');
        const selection = this.state.viewerSelection;
        const cursor = this.state.viewerCursorTime;
        bar.hidden = !selection && cursor === null;
        if (bar.hidden) return;
        const exportButton = document.getElementById('selection-export');
        const annotateButton = document.getElementById('selection-annotate');
        if (selection) {
            const duration = selection.end - selection.start;
            document.getElementById('viewer-selection-time').textContent = selection.start.toFixed(3) + '–' + selection.end.toFixed(3) + ' s';
            document.getElementById('viewer-selection-detail').textContent = duration.toFixed(3) + ' s · ' + this.state.selectedChannels.length + ' selected ' + (this.state.selectedChannels.length === 1 ? 'channel' : 'channels');
            exportButton.disabled = false;
            annotateButton.textContent = 'Annotate range';
        } else {
            document.getElementById('viewer-selection-time').textContent = 'Cursor at ' + cursor.toFixed(3) + ' s';
            document.getElementById('viewer-selection-detail').textContent = 'Pinned point · press A or choose Add annotation';
            exportButton.disabled = true;
            annotateButton.textContent = 'Add annotation';
        }
    },

    setTimeOffset(value) {
        if (!this.state.eegData) return;
        const maxOffset = Math.max(0, this.state.eegData.duration - this.state.timeWindow);
        this.state.timeOffset = Math.max(0, Math.min(value, maxOffset));
        document.getElementById('time-offset').value = this.state.timeOffset;
        document.getElementById('time-offset-value').textContent = this.state.timeOffset.toFixed(1) + ' s';
        this.refreshSignalViewer();
        this.refreshFilterComparison();
    },

    refreshSignalOverlay() {
        if (!this.state.eegData) return;
        EEGVisualization.drawSignalOverlay(document.getElementById('viewer-interaction-canvas'), {
            timeOffset: this.state.timeOffset,
            timeWindow: this.state.timeWindow,
            hover: this.state.viewerHover,
            cursorTime: this.state.viewerCursorTime,
            selection: this.state.viewerSelection,
            annotations: this.state.annotations
        });
    },

    exportViewerSelection() {
        if (!this.state.viewerSelection) return;
        const options = this.getExportOptions({
            startTime: this.state.viewerSelection.start,
            endTime: this.state.viewerSelection.end,
            channelScope: 'selected'
        });
        this.runExport(document.getElementById('selection-export'), () => EEGExport.exportCSV(this.state.eegData, options), 'Selected-range CSV download started');
    },

    useViewerRangeForExport() {
        if (!this.state.eegData) return;
        const selection = this.state.viewerSelection;
        const start = selection?.start ?? this.state.timeOffset;
        const end = selection?.end ?? Math.min(this.state.eegData.duration, this.state.timeOffset + this.state.timeWindow);
        document.getElementById('export-start-time').value = start.toFixed(3);
        document.getElementById('export-end-time').value = end.toFixed(3);
        this.updateExportEstimate();
        this.showToast(selection ? 'Selected range copied to the export time scope' : 'Visible window copied to the export time scope', 'success');
    },

    exportBandPowerResults() {
        const results = this.state.analysisResults;
        if (!results.bandPowers || !this.state.eegData) {
            this.showToast('Compute band power before downloading its CSV.', 'info');
            return;
        }
        const channels = results.bandPowerChannels || [];
        const labels = channels.map(index => this.state.eegData.channelLabels[index]);
        EEGExport.exportBandPowerCSV(labels, results.bandPowers, {
            sampleRate: this.state.eegData.sampleRate,
            scope: results.bandPowerScope
        });
        this.showToast('Band-power CSV download started', 'success');
    },

    bindExportControls() {
        ['export-channel-scope', 'export-signal-source', 'export-start-time', 'export-end-time', 'export-precision'].forEach(id => {
            document.getElementById(id).addEventListener('input', () => this.updateExportEstimate());
        });

        document.getElementById('export-csv').addEventListener('click', event => {
            if (!this.state.eegData) return;
            const options = this.getExportOptions();
            this.runExport(event.currentTarget, () => EEGExport.exportCSV(this.state.eegData, options), 'Signal CSV download started');
        });

        document.getElementById('export-json').addEventListener('click', event => {
            if (!this.state.eegData) return;
            const options = this.getExportOptions();
            this.runExport(event.currentTarget, () => EEGExport.exportJSON(this.state.eegData, this.state.analysisResults, options), 'Data JSON download started');
        });

        document.getElementById('export-png').addEventListener('click', event => {
            this.runExport(event.currentTarget, () => EEGExport.exportPNG('viewer-canvas', 'eeg_signals.png'), 'Signal-view PNG download started');
        });

        document.getElementById('export-pdf').addEventListener('click', event => {
            if (!this.state.eegData) return;
            this.runExport(
                event.currentTarget,
                () => EEGExport.exportPDF(this.state.eegData, this.state.analysisResults),
                'Analysis report PDF download started',
                'The PDF report is unavailable because its browser library did not load. Reload the page and try again.'
            );
        });

        document.getElementById('export-filtered-csv').addEventListener('click', event => {
            if (!this.state.eegData) return;
            if (!this.state.filteredData) {
                this.showToast('Apply a filter before downloading filtered signal data.', 'info');
                return;
            }
            const options = this.getExportOptions({ data: this.state.filteredData, sourceLabel: 'filtered' });
            this.runExport(event.currentTarget, () => EEGExport.exportFilteredCSV(this.state.eegData, this.state.filteredData, options), 'Filtered-signal CSV download started');
        });

        document.getElementById('export-spectrum-csv').addEventListener('click', () => {
            if (this.state.analysisResults.spectrumData) {
                const sd = this.state.analysisResults.spectrumData;
                EEGExport.exportSpectrumCSV(sd.freqs, sd.datasets, this.state.eegData.channelLabels);
                this.showToast('Spectrum CSV download started', 'success');
            } else {
                this.showToast('Compute a spectrum before downloading its CSV.', 'info');
            }
        });


        document.getElementById('export-svg').addEventListener('click', () => {
            if (this.state.eegData) {
                EEGExport.exportSVG('viewer-canvas', 'eeg_signals.svg');
                this.showToast('Signal-view SVG download started', 'success');
            }
        });


        document.getElementById('export-use-viewer-range').addEventListener('click', () => {
            this.useViewerRangeForExport();
        });


        document.getElementById('export-band-power-csv').addEventListener('click', () => {
            this.exportBandPowerResults();
        });


        document.getElementById('export-hires-png').addEventListener('click', event => {
            const dpiMultiplier = parseInt(document.getElementById('export-dpi').value) || 3;
            const canvas = this.getCurrentVisualizationCanvas();
            if (!canvas) {
                this.showToast('Compute or open a visualization before downloading the active plot.', 'info');
                return;
            }
            this.runExport(event.currentTarget, () => EEGExport.exportHighResPNG(canvas, `${canvas.id}_highres.png`, dpiMultiplier), 'Active-plot PNG download started');
        });


        document.getElementById('export-matlab-json').addEventListener('click', event => {
            if (!this.state.eegData) return;
            const options = this.getExportOptions();
            this.runExport(event.currentTarget, () => EEGExport.exportMATLABJSON(this.state.eegData, this.state.filteredData, this.state.analysisResults, options), 'MATLAB-compatible JSON download started');
        });

        document.getElementById('export-session-json').addEventListener('click', event => {
            if (!this.state.eegData) return;
            this.runExport(event.currentTarget, () => EEGExport.exportSessionManifest(this.state.eegData, this.state, { hfoReview: this.getHFOSessionData() }), 'Review session download started');
        });
        const sessionInput = document.getElementById('import-session-input');
        document.getElementById('import-session-json').addEventListener('click', () => sessionInput.click());
        sessionInput.addEventListener('change', async () => {
            const file = sessionInput.files?.[0];
            if (file) await this.importSessionManifest(file);
            sessionInput.value = '';
        });

        document.getElementById('export-annotations-csv').addEventListener('click', event => {
            if (!this.state.eegData) return;
            if (this.state.annotations.length === 0) {
                this.showToast('Add at least one annotation before downloading an annotations CSV.', 'info');
                return;
            }
            this.runExport(event.currentTarget, () => EEGExport.exportAnnotationsCSV(this.state.eegData, this.state.annotations), 'Annotations CSV download started');
        });

        document.getElementById('export-bids-events').addEventListener('click', event => {
            const hfoEvents = (this.state.hfo?.events || []).filter(item => item.source === 'reviewer' || item.status === 'accepted');
            if (!this.state.eegData || (this.state.annotations.length === 0 && hfoEvents.length === 0)) {
                this.showToast('Add an annotation or accept an HFO event before downloading BIDS events.', 'info');
                return;
            }
            this.runExport(event.currentTarget, () => EEGExport.exportBIDSEventsTSV(this.state.eegData, this.state.annotations, hfoEvents, this.state.hfo?.run), 'BIDS events TSV download started');
        });

        document.getElementById('export-hfo-csv').addEventListener('click', event => {
            if (!this.state.eegData || !this.state.hfo?.events.length) {
                this.showToast('Run HFO detection or mark an event before downloading HFO events.', 'info');
                return;
            }
            this.runExport(event.currentTarget, () => EEGExport.exportHFOEventsCSV(this.state.eegData, this.state.hfo.events, this.state.hfo.run), 'HFO events CSV download started');
        });

        document.getElementById('export-bids-channels').addEventListener('click', event => {
            if (!this.state.eegData) return;
            this.runExport(event.currentTarget, () => EEGExport.exportBIDSChannelsTSV(this.state.eegData, this.state.badChannels), 'BIDS channels TSV download started');
        });

        document.getElementById('export-quality-csv').addEventListener('click', event => {
            const quality = this.state.analysisResults.quality;
            if (!quality?.length) {
                this.showToast('Screen the visible window before downloading quality metrics.', 'info');
                return;
            }
            this.runExport(event.currentTarget, () => EEGExport.exportQualityCSV(this.state.eegData, quality), 'Quality review CSV download started');
        });

        document.getElementById('export-annotations-json').addEventListener('click', event => {
            if (!this.state.eegData || !this.state.annotations.length) {
                this.showToast('Add or import at least one annotation before downloading annotation JSON.', 'info');
                return;
            }
            this.runExport(event.currentTarget, () => EEGExport.exportAnnotationsJSON(this.state.eegData, this.state.annotations), 'Annotations JSON download started');
        });
    },



    setImportProgress(value, label) {
        const progress = document.getElementById('upload-progress');
        const progressBar = document.getElementById('upload-progress-bar');
        progress.classList.add('active');
        progressBar.classList.remove('indeterminate');
        progressBar.style.setProperty('--progress', `${Math.max(0, Math.min(100, value))}%`);
        progressBar.setAttribute('aria-valuenow', String(Math.round(value)));
        document.getElementById('upload-progress-text').textContent = label;
        this.setLoadingScreenProgress(value, label);
    },

    beginImport(title, subtitle) {
        if (this.state.isImporting) return false;
        this.state.isImporting = true;
        this.showLoadingScreen(title, subtitle);
        this.setImportProgress(6, 'Preparing the local file reader');
        return true;
    },

    async completeImport() {
        this.setImportProgress(100, 'Recording ready');
        await this.waitForPaint();
        await this.waitForPaint();
        await new Promise(resolve => setTimeout(resolve, 100));
        this.state.isImporting = false;
        this.hideLoadingScreen();
        this.resetImportProgress();
    },

    abortImport() {
        this.state.isImporting = false;
        this.hideLoadingScreen();
        this.resetImportProgress();
    },

    async importSessionManifest(file) {
        if (!this.state.eegData) return;
        try {
            const manifest = JSON.parse(await file.text());
            if (!manifest?.recording || !manifest?.workspace || !Array.isArray(manifest.annotations)) {
                throw new Error('This file is not a NeuroScope review session.');
            }
            const recording = manifest.recording;
            const current = this.state.eegData;
            const labelsMatch = Array.isArray(recording.channelLabels)
                && recording.channelLabels.length === current.channelLabels.length
                && recording.channelLabels.every((label, index) => label === current.channelLabels[index]);
            // the file did not state a rate, so the rate the user set in the saved session wins
            if (labelsMatch && current.metadata?.sampleRateAssumed && Number(recording.sampleRate) > 0
                && Number(recording.sampleRate) !== Number(current.sampleRate)) {
                this.setRecordingSampleRate(Number(recording.sampleRate), { silent: true });
            }
            const savedRate = Number(recording.sampleRate);
            // sessions saved before fractional EDF/BDF rates were kept stored the rounded rate
            const rateMatches = Math.abs(savedRate - current.sampleRate) <= 1e-6 * current.sampleRate
                || (!current.metadata?.sampleRateAssumed && Number.isInteger(savedRate)
                    && savedRate === Math.round(current.sampleRate));
            if (!labelsMatch || !rateMatches) {
                throw new Error('The channel labels or sampling rate do not match the open recording.');
            }
            if ((recording.filename && recording.filename !== current.filename)
                || (recording.numSamples !== undefined && Number(recording.numSamples) !== current.numSamples)
                || (recording.duration !== undefined && Math.abs(Number(recording.duration) - current.duration) > 1 / current.sampleRate)) {
                throw new Error('This review session belongs to a different recording. Open its original recording first.');
            }

            const workspace = manifest.workspace;
            const selected = (Array.isArray(workspace.selectedChannels) ? workspace.selectedChannels : []).map(item => Number(item?.index ?? NaN)).filter(index => Number.isInteger(index) && index >= 0 && index < current.channelLabels.length);
            const bad = (Array.isArray(workspace.badChannels) ? workspace.badChannels : []).map(item => Number(item?.index ?? NaN)).filter(index => Number.isInteger(index) && index >= 0 && index < current.channelLabels.length);
            this.state.selectedChannels = selected.length ? Array.from(new Set(selected)).sort((a, b) => a - b) : [];
            this.state.badChannels = Array.from(new Set(bad)).sort((a, b) => a - b);
            this.state.annotations = manifest.annotations.filter(annotation => {
                if (!annotation || typeof annotation !== 'object') return false;
                const onset = Number(annotation.onset);
                const duration = Number(annotation.duration || 0);
                return Number.isFinite(onset) && Number.isFinite(duration) && onset >= 0 && duration >= 0 && onset + duration <= current.duration;
            }).map(annotation => ({
                ...annotation,
                id: annotation.id || window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`,
                onset: Number(annotation.onset),
                duration: Number(annotation.duration || 0)
            })).sort((a, b) => a.onset - b.onset);

            this.state.filteredData = null;
            this.state.filterPreviewData = null;
            this.state.activeFilter = null;
            this.updateFilterStatus(null);
            delete this.state.analysisResults.qualityTimeline;

            const amplitude = Math.max(0.1, Math.min(10, Number(workspace.amplitudeScale) || 1));
            const windowSize = Math.max(0.5, Math.min(current.duration, Number(workspace.timeWindow) || 10));
            this.state.amplitudeScale = amplitude;
            this.state.timeWindow = windowSize;
            this.state.tracePalette = ['channel', 'blue', 'ink'].includes(workspace.tracePalette) ? workspace.tracePalette : 'channel';
            this.state.viewerGrid = ['standard', 'fine', 'off'].includes(workspace.viewerGrid) ? workspace.viewerGrid : 'standard';
            this.state.viewerDensity = ['readable', 'compact', 'fit'].includes(workspace.viewerDensity) ? workspace.viewerDensity : 'readable';
            this.state.viewerDensityBeforeFit = null;
            this.state.invertPolarity = Boolean(workspace.invertPolarity);
            document.getElementById('amplitude-scale').value = amplitude;
            document.getElementById('amplitude-value').textContent = `${amplitude.toFixed(1)}×`;
            document.getElementById('time-window').value = windowSize;
            document.getElementById('time-window-value').textContent = `${windowSize} s`;
            document.getElementById('trace-palette').value = this.state.tracePalette;
            document.getElementById('viewer-grid').value = this.state.viewerGrid;
            document.getElementById('viewer-density').value = this.state.viewerDensity;
            document.getElementById('invert-polarity').checked = this.state.invertPolarity;
            document.getElementById('montage-select').value = ['monopolar', 'bipolar', 'average'].includes(workspace.montage) ? workspace.montage : 'monopolar';
            this.state.currentMontage = document.getElementById('montage-select').value;
            if (Array.isArray(manifest.analysisHistory)) {
                this.state.analysisHistory = manifest.analysisHistory.filter(entry => entry && entry.timestamp && entry.summary);
            }
            this.updateTimeOffsetRange();
            this.setTimeOffset(Number(workspace.timeOffset) || 0);
            this.updateChannelCheckboxes();
            this.syncBadChannelUI();
            this.renderAnnotations();
            this.renderAnalysisHistory();
            const hfoEvents = this.restoreHFOSession(manifest.hfoReview);
            this.refreshSignalViewer();
            const filteredNotice = workspace.processingState === 'filtered'
                ? ' Filtered samples are not stored in review sessions, so the raw signal remains active.'
                : '';
            const hfoNotice = hfoEvents ? ` and ${hfoEvents} HFO ${hfoEvents === 1 ? 'event' : 'events'}` : '';
            this.showToast(`Review restored: ${this.state.annotations.length} ${this.state.annotations.length === 1 ? 'annotation' : 'annotations'}, ${this.state.badChannels.length} ${this.state.badChannels.length === 1 ? 'bad channel' : 'bad channels'}${hfoNotice}.${filteredNotice}`, 'success');
        } catch (error) {
            this.showToast(`Review session could not be restored: ${error.message}`, 'error');
        }
    },

    resetImportProgress() {
        const progress = document.getElementById('upload-progress');
        const progressBar = document.getElementById('upload-progress-bar');
        progress.classList.remove('active');
        progressBar.classList.remove('indeterminate');
        progressBar.style.setProperty('--progress', '0%');
        progressBar.setAttribute('aria-valuenow', '0');
        document.getElementById('upload-progress-text').textContent = 'Reading recording';
    },

    async loadFile(file) {
        if (!this.beginImport('Opening recording', `${file.name} · remains in this browser`)) return;
        this.setImportProgress(14, 'Reading the file and checking its format');
        await this.waitForPaint();

        try {
            const eegData = await EEGParsers.parseFile(file);
            this.setImportProgress(78, 'Validating channel labels and recording metadata');
            await this.waitForPaint();

            this.state.eegData = eegData;
            this.state.filteredData = null;
            this.state.activeFilter = null;
            this.state.analysisResults = {};
            this.state.annotations = [];
            this.state.badChannels = [];
            this.initializeDashboard();
            await this.completeImport();

            this.showToast(`Opened ${eegData.channelLabels.length} ${eegData.channelLabels.length === 1 ? 'channel' : 'channels'} from ${file.name}`, 'success');
            if (eegData.metadata?.sampleRateAssumed) {
                this.showToast(`${file.name} does not state its sampling rate, so ${eegData.sampleRate} Hz is assumed. Enter the real rate under Recording in the sidebar: every time and frequency result depends on it.`, 'error');
            }
            const skipped = eegData.metadata?.skippedChannels || [];
            if (skipped.length) {
                const names = skipped.slice(0, 4).map(s => `${s.label} (${Math.round(s.sampleRate)} Hz)`).join(', ');
                this.showToast(`Left out ${skipped.length} ${skipped.length === 1 ? 'channel' : 'channels'} recorded at a different rate from the ${EEGParsers.formatRate(eegData.sampleRate)} Hz EEG: ${names}${skipped.length > 4 ? ', …' : ''}`, 'info');
            }
        } catch (err) {
            this.abortImport();
            this.showToast(`${file.name} could not be opened: ${err.message}`, 'error');
        }
    },

    async loadSampleData() {
        if (!this.beginImport('Opening sample recording', 'chb02_16.edf · CHB-MIT · remains in this browser')) return;
        this.setImportProgress(12, 'Reading the bundled sample file');
        await this.waitForPaint();

        try {
            const response = await fetch('chb02_16.edf');
            if (!response.ok) throw new Error('The sample file could not be fetched. Run NeuroScope from a local web server or use the hosted app.');
            const buffer = await response.arrayBuffer();
            if (buffer.byteLength < 256 || String.fromCharCode(new Uint8Array(buffer)[0]) !== '0') {
                throw new Error('Sample file integrity check failed: unexpected file format.');
            }
            this.setImportProgress(64, 'Parsing EDF data records');
            await this.waitForPaint();

            const eegData = EEGParsers.parseEDF(buffer, 'chb02_16.edf');
            this.setImportProgress(88, 'Validating channel labels and recording metadata');
            await this.waitForPaint();
            this.state.eegData = eegData;
            this.state.filteredData = null;
            this.state.activeFilter = null;
            this.state.analysisResults = {};
            this.state.annotations = [];
            this.state.badChannels = [];
            this.initializeDashboard();
            await this.completeImport();

            this.showToast(`Opened the CHB-MIT sample with ${eegData.channelLabels.length} channels`, 'success');
        } catch (err) {
            this.abortImport();
            this.showToast(`The CHB-MIT sample could not be opened: ${err.message}`, 'error');
        }
    },



    // Files without a stated sampling rate open at an assumed rate. Every time and frequency
    // value depends on it, so show it as assumed and let the user enter the real rate.
    renderSampleRateInfo() {
        const data = this.state.eegData;
        const cell = document.getElementById('info-srate');
        cell.replaceChildren();
        if (!data.metadata?.sampleRateAssumed) {
            cell.textContent = `${EEGParsers.formatRate(data.sampleRate)} Hz`;
            return;
        }
        const input = document.createElement('input');
        input.type = 'number';
        input.min = '1';
        input.max = '100000';
        input.step = 'any';
        input.value = String(data.sampleRate);
        input.className = 'info-srate-input';
        input.setAttribute('aria-label', 'Sampling rate in hertz. Not stated in the file.');
        input.title = 'This file does not state its sampling rate. Enter the real rate; every time and frequency value depends on it.';
        input.addEventListener('change', () => {
            const value = Number(input.value);
            if (!(value >= 1 && value <= 100000)) {
                input.value = String(data.sampleRate);
                this.showToast('Enter a sampling rate between 1 and 100,000 Hz.', 'error');
                return;
            }
            this.setRecordingSampleRate(value);
        });
        const unit = document.createElement('span');
        unit.className = 'info-srate-note';
        unit.textContent = 'Hz · assumed';
        cell.append(input, unit);
    },

    setRecordingSampleRate(sampleRate, { silent = false } = {}) {
        const data = this.state.eegData;
        if (!data || !(sampleRate > 0) || sampleRate === data.sampleRate) return;
        // keep annotations on the same samples
        const scale = data.sampleRate / sampleRate;
        const annotations = this.state.annotations.map(annotation => ({
            ...annotation,
            onset: annotation.onset * scale,
            duration: annotation.duration * scale
        }));
        data.sampleRate = sampleRate;
        data.duration = data.numSamples / sampleRate;
        this.state.filteredData = null;
        this.state.activeFilter = null;
        this.state.analysisResults = {};
        this.state.timeOffset = 0;
        this.initializeDashboard();
        this.state.annotations = annotations;
        this.renderAnnotations();
        if (!silent) this.showToast(`Sampling rate set to ${sampleRate} Hz. Earlier results were cleared because they depended on the old rate.`, 'success');
    },

    initializeDashboard() {
        const data = this.state.eegData;
        this.state.isLoaded = true;
        this.state.viewerCursorTime = null;
        this.state.viewerSelection = null;
        this.state.viewerHover = null;
        this.state.viewerDragStart = null;
        this.state.viewerContextPoint = null;
        this.state.annotationFilter = 'all';
        this.state.editingAnnotationId = null;
        this.state.analysisHistory = [];
        this.state.historyUndoing = false;
        this.state.reviewPanel = 'quality';
        this.state.reviewDockExpanded = true;
        this.state.viewerDensity = 'readable';
        this.state.viewerDensityBeforeFit = null;
        document.getElementById('viewer-density').value = this.state.viewerDensity;
        this.setViewerFocusMode(false, { refresh: false });
        document.getElementById('montage-select').value = 'monopolar';
        this.state.currentMontage = 'monopolar';
        window.scrollTo(0, 0);

        // all channels default
        this.state.selectedChannels = Array.from({ length: data.channelLabels.length }, (_, i) => i);

        document.getElementById('file-name-display').textContent = data.filename;
        document.getElementById('file-badge').classList.add('visible');
        document.getElementById('new-file-btn').classList.add('visible');
        document.getElementById('main-nav').classList.add('visible');
        document.getElementById('workspace-status').classList.add('visible');

        document.getElementById('info-channels').textContent = data.channelLabels.length;
        this.renderSampleRateInfo();
        document.getElementById('info-duration').textContent = data.duration.toFixed(1) + ' s';
        document.getElementById('info-samples').textContent = data.numSamples.toLocaleString();
        document.getElementById('info-format').textContent = data.format;

        this.buildChannelList();
        document.getElementById('annotation-filter').value = 'all';
        this.renderAnnotations();

        this.populateChannelDropdown('timefreq-channel', data.channelLabels);

        this.populateChannelDropdown('filter-channel', data.channelLabels);
        this.resetHFOForRecording();

        // time controls
        const maxTime = Math.max(0, data.duration - 0.5);
        document.getElementById('time-offset').max = maxTime;
        this.state.timeWindow = Math.min(10, Math.ceil(data.duration));
        document.getElementById('time-window').value = this.state.timeWindow;
        document.getElementById('time-window-value').textContent = this.state.timeWindow + ' s';
        document.getElementById('time-window').max = Math.max(0.5, data.duration);
        this.state.timeOffset = 0;
        document.getElementById('time-offset').value = 0;
        document.getElementById('time-offset-value').textContent = '0.0 s';
        document.getElementById('jump-to-time').max = Math.max(0, data.duration);

        document.getElementById('export-end-time').max = data.duration;
        document.getElementById('export-end-time').value = Math.min(10, data.duration).toFixed(1);
        document.getElementById('export-start-time').max = data.duration;
        document.getElementById('export-start-time').value = '0';
        document.getElementById('export-channel-scope').value = 'selected';
        document.getElementById('export-signal-source').value = 'current';
        this.updateExportEstimate();
        document.getElementById('quality-table-wrap').hidden = true;
        document.getElementById('quality-tbody').replaceChildren();
        document.getElementById('quality-summary').textContent = 'Quality screen not run.';
        document.getElementById('quality-mark-flagged').disabled = true;
        document.getElementById('quality-timeline-status').textContent = 'Not scanned · annotations appear automatically';
        document.getElementById('bands-scope').value = 'visible';
        document.getElementById('bands-display').value = 'absolute';
        this.resetBandPowerResults();
        this.closeViewerContextMenu();
        this.renderQualityTimeline();
        this.setReviewPanel('quality', { expand: true });

        document.getElementById('upload-section').classList.add('hidden');
        document.getElementById('dashboard').classList.add('visible');
        document.body.classList.add('has-recording');

        document.getElementById('mobile-bottom-nav').classList.add('visible');

        this.switchTab('viewer');
        this.recordHistory('recording', `Opened raw recording ${data.filename}`, 'No recording', 'Raw recording', null);

        requestAnimationFrame(() => {
            this.refreshSignalViewer();
        });
    },

    buildChannelList() {
        const container = document.getElementById('channel-list');
        container.innerHTML = '';

        this.state.eegData.channelLabels.forEach((label, idx) => {
            const item = document.createElement('div');
            item.className = 'channel-item';
            item.dataset.channelLabel = label.toLowerCase();

            const selectionLabel = document.createElement('label');
            selectionLabel.className = 'channel-select-label';

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.checked = true;
            checkbox.dataset.channelIdx = idx;
            checkbox.addEventListener('change', () => {
                if (checkbox.checked) {
                    if (!this.state.selectedChannels.includes(idx)) {
                        this.state.selectedChannels.push(idx);
                        this.state.selectedChannels.sort((a, b) => a - b);
                    }
                } else {
                    this.state.selectedChannels = this.state.selectedChannels.filter(i => i !== idx);
                }
                this.updateChannelSelectionCount();
                this.refreshSignalViewer();
            });

            const colorDot = document.createElement('span');
            colorDot.className = 'ch-color';
            colorDot.style.backgroundColor = EEGVisualization.channelColors[idx % EEGVisualization.channelColors.length];

            const nameSpan = document.createElement('span');
            nameSpan.className = 'ch-name';
            nameSpan.textContent = label;

            selectionLabel.append(checkbox, colorDot, nameSpan);

            const badButton = document.createElement('button');
            badButton.type = 'button';
            badButton.className = 'channel-bad-toggle';
            badButton.textContent = '!';
            badButton.title = `Mark ${label} as bad`;
            badButton.setAttribute('aria-label', `Mark ${label} as bad`);
            badButton.setAttribute('aria-pressed', 'false');
            badButton.addEventListener('click', () => {
                const isBad = this.state.badChannels.includes(idx);
                this.state.badChannels = isBad
                    ? this.state.badChannels.filter(index => index !== idx)
                    : [...this.state.badChannels, idx].sort((a, b) => a - b);
                item.classList.toggle('is-bad', !isBad);
                badButton.setAttribute('aria-pressed', String(!isBad));
                const actionLabel = !isBad ? `Mark ${label} as good` : `Mark ${label} as bad`;
                badButton.title = actionLabel;
                badButton.setAttribute('aria-label', actionLabel);
                this.updateChannelSelectionCount();
                this.refreshSignalViewer();
                this.recordHistory(
                    'channel_status',
                    `${!isBad ? 'Marked' : 'Returned'} ${label} ${!isBad ? 'bad' : 'to good status'}`,
                    isBad ? 'Bad' : 'Good',
                    isBad ? 'Good' : 'Bad',
                    { type: 'bad_channel', index: idx, wasBad: isBad }
                );
            });

            item.append(selectionLabel, badButton);
            container.appendChild(item);
        });
        document.getElementById('channel-search').value = '';
        this.updateChannelSelectionCount();
    },

    updateChannelCheckboxes() {
        const checkboxes = document.querySelectorAll('#channel-list input[type="checkbox"]');
        checkboxes.forEach(cb => {
            const idx = parseInt(cb.dataset.channelIdx);
            cb.checked = this.state.selectedChannels.includes(idx);
        });
        this.updateChannelSelectionCount();
    },

    syncBadChannelUI() {
        document.querySelectorAll('#channel-list .channel-item').forEach((item, index) => {
            const isBad = this.state.badChannels.includes(index);
            item.classList.toggle('is-bad', isBad);
            const button = item.querySelector('.channel-bad-toggle');
            if (button) button.setAttribute('aria-pressed', String(isBad));
        });
    },

    updateChannelSelectionCount() {
        const total = this.state.eegData?.channelLabels.length || 0;
        const selected = this.state.selectedChannels.length;
        const count = document.getElementById('channel-selection-count');
        if (count) count.textContent = selected + ' / ' + total;
        const status = document.getElementById('status-channels');
        if (status) {
            const bad = this.state.badChannels.length;
            status.textContent = bad ? (selected + ' selected · ' + bad + ' marked bad') : (selected + ' selected');
        }
    },

    updateWorkspaceStatus() {
        if (!this.state.eegData) return;
        const montage = document.getElementById('montage-select').value;
        document.getElementById('status-source').textContent = this.state.eegData.filename;
        document.getElementById('status-processing').textContent = this.state.filteredData ? 'Filtered' : 'Raw';
        document.getElementById('status-montage').textContent = montage === 'average' ? 'Average reference' : montage[0].toUpperCase() + montage.slice(1);
        document.getElementById('status-time').textContent = `${this.state.timeOffset.toFixed(1)}–${Math.min(this.state.eegData.duration, this.state.timeOffset + this.state.timeWindow).toFixed(1)} s`;
        this.updateChannelSelectionCount();
    },

    reportExport(success, successMessage, errorMessage = 'The download could not be prepared. Check the export scope and try again.') {
        if (success) this.showToast(successMessage, 'success');
        else this.showToast(errorMessage, 'error');
    },

    getExportOptions(overrides = {}) {
        if (!this.state.eegData) return overrides;
        const channelScope = overrides.channelScope || document.getElementById('export-channel-scope').value;
        const source = document.getElementById('export-signal-source').value;
        const channelIndices = channelScope === 'all'
            ? Array.from({ length: this.state.eegData.channelLabels.length }, (_, index) => index)
            : this.state.selectedChannels.slice();
        let data = this.state.eegData.channelData;
        let sourceLabel = 'raw';
        if ((source === 'current' || source === 'filtered') && this.state.filteredData) {
            data = this.state.filteredData;
            sourceLabel = 'filtered';
        }
        return {
            channelIndices,
            data,
            sourceLabel,
            startTime: parseFloat(document.getElementById('export-start-time').value),
            endTime: parseFloat(document.getElementById('export-end-time').value),
            decimals: parseInt(document.getElementById('export-precision').value, 10),
            ...overrides
        };
    },

    updateExportEstimate() {
        if (!this.state.eegData) return;
        const options = this.getExportOptions();
        const output = document.getElementById('export-size-estimate');
        const duration = options.endTime - options.startTime;
        const filteredOption = document.querySelector('#export-signal-source option[value="filtered"]');
        filteredOption.disabled = !this.state.filteredData;
        document.getElementById('export-filtered-csv').disabled = !this.state.filteredData;

        if (!Number.isFinite(duration) || duration <= 0 || options.channelIndices.length === 0) {
            output.textContent = 'Select at least one channel and enter an end time after the start time.';
            output.classList.add('error');
            return;
        }

        output.classList.remove('error');
        const csvBytes = EEGExport.estimateSignalExport(this.state.eegData, options, 'csv');
        const jsonBytes = EEGExport.estimateSignalExport(this.state.eegData, options, 'json');
        output.textContent = `Estimated size: CSV ${this.formatBytes(csvBytes)} · JSON ${this.formatBytes(jsonBytes)} · ${options.channelIndices.length} ${options.channelIndices.length === 1 ? 'channel' : 'channels'} · ${duration.toFixed(2)} s`;
    },

    formatBytes(bytes) {
        if (bytes < 1024) return `${Math.round(bytes)} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    },

    async runExport(button, producer, successMessage, errorMessage = 'The download could not be prepared. Check the export scope and try again.') {
        if (this.state.exportBusy) {
            this.showToast('An export is already being prepared. Wait for it to finish before starting another.', 'info');
            return;
        }
        this.state.exportBusy = true;
        const originalText = button?.textContent || '';
        if (button) {
            button.disabled = true;
            button.textContent = 'Preparing…';
            button.setAttribute('aria-busy', 'true');
        }
        await new Promise(requestAnimationFrame);
        try {
            const success = await producer();
            this.reportExport(success, successMessage, errorMessage);
        } catch (error) {
            console.error('Export failed', error);
            this.showToast(errorMessage, 'error');
        } finally {
            this.state.exportBusy = false;
            if (button) {
                button.disabled = false;
                button.textContent = originalText;
                button.removeAttribute('aria-busy');
            }
            this.updateExportEstimate();
        }
    },

    getCurrentVisualizationCanvas() {
        const canvasByTab = {
            viewer: 'viewer-canvas',
            spectrum: 'spectrum-chart',
            bands: 'bands-bar-chart',
            filter: 'filter-canvas',
            timefreq: 'spectrogram-canvas',
            stats: 'stats-rms-chart',
            topo: 'topo-canvas'
        };
        const canvas = document.getElementById(canvasByTab[this.state.activeTab]);
        return canvas && canvas.width > 0 && canvas.height > 0 ? canvas : null;
    },

    populateChannelDropdown(selectId, labels) {
        const select = document.getElementById(selectId);
        select.innerHTML = '';
        labels.forEach((label, i) => {
            const opt = document.createElement('option');
            opt.value = i;
            opt.textContent = label;
            select.appendChild(opt);
        });
    },



    switchTab(tab) {
        this.state.activeTab = tab;

        document.querySelectorAll('.nav-btn').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-tab') === tab);
        });

        document.querySelectorAll('.tab-content').forEach(tc => {
            tc.classList.toggle('active', tc.id === `tab-${tab}`);
        });

        this.updateMobileNav(tab);

        this.closeMobileSidebar();
        if (tab === 'viewer' && this.state.isLoaded) {
            requestAnimationFrame(() => this.refreshSignalViewer());
        } else if (tab === 'hfo' && this.state.isLoaded) {
            requestAnimationFrame(() => this.refreshHFOView());
        }
    },



    refreshFilterComparison() {
        if (!this.state.filterPreviewData) return;
        const { originalClip, filteredClip, channelLabel, sampleRate } = this.state.filterPreviewData;
        const filterH = window.innerWidth <= 768 ? 220 : 320;
        EEGVisualization.drawFilterComparison(
            document.getElementById('filter-canvas'),
            originalClip,
            filteredClip,
            channelLabel,
            sampleRate,
            {
                height: filterH,
                timeWindow: this.state.timeWindow,
                timeOffset: this.state.timeOffset,
                amplitudeScale: this.state.amplitudeScale
            }
        );
    },



    refreshSignalViewer() {
        if (!this.state.eegData) return;

        const canvas = document.getElementById('viewer-canvas');
        const data = this.state.eegData;
        const montage = document.getElementById('montage-select').value;

        let displayData = data.channelData;
        let displayLabels = data.channelLabels;

        if (this.state.filteredData) {
            displayData = this.state.filteredData;
        }

        let bipolarMatched = true;
        if (montage === 'average') {
            displayData = EEGAnalysis.averageReference(displayData, displayLabels);
        } else if (montage === 'bipolar') {
            const bipolar = EEGAnalysis.bipolarMontage(displayData, displayLabels);
            displayData = bipolar.channelData;
            displayLabels = bipolar.channelLabels;
            bipolarMatched = bipolar.matched;
        }
        this.state.bipolarUnavailable = montage === 'bipolar' && !bipolarMatched;

        const displayChannels = montage === 'bipolar' && bipolarMatched
            ? Array.from({ length: displayData.length }, (_, i) => i)
            : this.state.selectedChannels;
        this.state.viewerDisplay = {
            data: displayData,
            labels: displayLabels,
            channels: displayChannels
        };
        const viewerSizing = this.getViewerCanvasSizing(displayChannels.length);
        const viewerScroll = document.getElementById('viewer-canvas-scroll');
        viewerScroll.style.maxHeight = `${viewerSizing.viewportHeight}px`;
        this.state.viewerViewportHeight = viewerSizing.viewportHeight;
        viewerScroll.dataset.scrollable = String(viewerSizing.scrollable);

        EEGVisualization.drawSignals(canvas, {
            channelData: displayData,
            channelLabels: displayLabels,
            sampleRate: data.sampleRate
        }, {
            selectedChannels: displayChannels,
            amplitudeScale: this.state.amplitudeScale,
            badChannels: montage === 'monopolar' ? this.state.badChannels : [],
            tracePalette: this.state.tracePalette,
            gridMode: this.state.viewerGrid,
            invertPolarity: this.state.invertPolarity,
            timeWindow: this.state.timeWindow,
            timeOffset: this.state.timeOffset,
            timePrecision: parseInt(document.getElementById('time-precision').value) || 1,
            height: viewerSizing.canvasHeight
        });
        if (this.state.viewerDensity === 'fit') viewerScroll.scrollTop = 0;
        this.updateViewerCoverage();
        const densityLabels = {
            readable: 'Readable trace spacing',
            compact: 'Compact trace spacing',
            fit: 'All selected channels fitted'
        };
        const densityStatus = document.getElementById('viewer-density-status');
        densityStatus.textContent = displayChannels.length === 0
            ? `${densityLabels[this.state.viewerDensity]}. No channels selected.`
            : `${densityLabels[this.state.viewerDensity]}. ${displayChannels.length} ${displayChannels.length === 1 ? 'channel' : 'channels'}${viewerSizing.scrollable ? '; scroll vertically to review every channel.' : ' visible together.'}`;
        const overviewChannel = displayChannels[0];
        EEGVisualization.drawSignalOverview(document.getElementById('viewer-overview-canvas'), {
            signal: overviewChannel === undefined ? null : displayData[overviewChannel],
            duration: data.duration,
            label: overviewChannel === undefined ? 'No channel selected' : displayLabels[overviewChannel]
        }, {
            timeOffset: this.state.timeOffset,
            timeWindow: this.state.timeWindow,
            annotations: this.state.annotations
        });
        document.getElementById('viewer-overview-channel').textContent = overviewChannel === undefined
            ? 'No channel selected'
            : displayLabels[overviewChannel];
        this.updateQualityTimelineViewport();

        // upd time display
        const precision = parseInt(document.getElementById('time-precision').value) || 1;
        const startT = this.state.timeOffset.toFixed(precision);
        const endT = Math.min(data.duration, this.state.timeOffset + this.state.timeWindow).toFixed(precision);
        const timeRangeEl = document.getElementById('viewer-time-range');
        if (timeRangeEl) {
            timeRangeEl.textContent = `${startT}–${endT} s`;
        }
        this.refreshSignalOverlay();
        this.updateWorkspaceStatus();
        this.updateExportEstimate();
        if (this.state.activeTab === 'hfo') this.refreshHFOView();
    },

    async scanRecordingQuality() {
        if (!this.state.eegData || this.state.qualityTimelineBusy) return;
        const button = document.getElementById('quality-timeline-scan');
        const status = document.getElementById('quality-timeline-status');
        const originalText = button.textContent;
        this.state.qualityTimelineBusy = true;
        button.disabled = true;
        button.textContent = 'Scanning…';
        status.textContent = 'Screening the complete recording across all channels';
        this.updateReviewDockSummaries();
        await this.waitForPaint();

        try {
            const data = this.state.filteredData || this.state.eegData.channelData;
            const segments = EEGAnalysis.computeTimelineQuality(
                data,
                this.state.eegData.sampleRate,
                this.state.eegData.duration
            );
            this.state.analysisResults.qualityTimeline = {
                segments,
                source: this.state.filteredData ? 'filtered' : 'raw',
                scannedAt: new Date().toISOString()
            };
            this.renderQualityTimeline();
            const flagged = segments.filter(segment => Object.values(segment.channelsByFlag).some(channels => channels.length)).length;
            status.textContent = `${segments.length} regions screened · ${flagged} highlighted · ${this.state.filteredData ? 'filtered' : 'raw'} signal`;
            this.recordHistory('quality_timeline', 'Screened complete recording for signal-quality regions', 'Not screened', `${flagged} highlighted regions`, null);
            this.showToast('Recording quality timeline updated', 'success');
        } catch (error) {
            console.error('Quality timeline scan failed', error);
            status.textContent = 'The recording scan could not be completed';
            this.showToast('The recording quality timeline could not be computed', 'error');
        } finally {
            this.state.qualityTimelineBusy = false;
            button.disabled = false;
            button.textContent = originalText;
            this.updateReviewDockSummaries();
        }
    },

    renderQualityTimeline() {
        this.updateReviewDockSummaries();
        if (!this.state.eegData) return;
        const laneMap = {
            flat: document.getElementById('quality-lane-flat'),
            amplitude: document.getElementById('quality-lane-amplitude'),
            clipping: document.getElementById('quality-lane-clipping'),
            line_noise: document.getElementById('quality-lane-line-noise'),
            muscle: document.getElementById('quality-lane-muscle')
        };
        Object.values(laneMap).forEach(track => track?.replaceChildren());
        const timeline = this.state.analysisResults.qualityTimeline;
        const duration = this.state.eegData.duration;

        for (const segment of timeline?.segments || []) {
            for (const [flag, channels] of Object.entries(segment.channelsByFlag)) {
                if (!channels.length || !laneMap[flag]) continue;
                const region = document.createElement('button');
                region.type = 'button';
                region.className = `quality-region quality-region-${flag.replace('_', '-')}`;
                region.style.left = `${segment.startTime / duration * 100}%`;
                region.style.width = `${Math.max(0.35, (segment.endTime - segment.startTime) / duration * 100)}%`;
                const labels = channels.slice(0, 4).map(index => this.state.eegData.channelLabels[index]);
                const remaining = channels.length - labels.length;
                const channelText = `${labels.join(', ')}${remaining > 0 ? ` +${remaining}` : ''}`;
                region.title = `${segment.startTime.toFixed(2)}–${segment.endTime.toFixed(2)} s · ${channelText}`;
                region.setAttribute('aria-label', region.title);
                region.addEventListener('click', () => this.focusTimelineRegion(segment.startTime, segment.endTime));
                laneMap[flag].appendChild(region);
            }
        }

        document.getElementById('quality-timeline-midpoint').textContent = `${(duration / 2).toFixed(1)} s`;
        document.getElementById('quality-timeline-end').textContent = `${duration.toFixed(1)} s`;
        this.renderQualityTimelineAnnotations();
        this.updateQualityTimelineViewport();
        this.updateReviewDockSummaries();
    },

    renderQualityTimelineAnnotations() {
        const track = document.getElementById('quality-lane-annotations');
        if (!track) return;
        track.replaceChildren();
        if (!this.state.eegData) return;
        const duration = this.state.eegData.duration;
        for (const annotation of this.state.annotations) {
            const region = document.createElement('button');
            region.type = 'button';
            region.className = `quality-region quality-region-annotation${annotation.excludeFromAnalysis ? ' is-excluded' : ''}`;
            region.style.left = `${annotation.onset / duration * 100}%`;
            region.style.width = `${Math.max(0.45, annotation.duration / duration * 100)}%`;
            const end = annotation.onset + annotation.duration;
            region.title = annotation.duration > 0
                ? `${annotation.onset.toFixed(2)}–${end.toFixed(2)} s · ${annotation.note}`
                : `${annotation.onset.toFixed(2)} s · ${annotation.note}`;
            region.setAttribute('aria-label', region.title);
            region.addEventListener('click', () => this.focusTimelineRegion(annotation.onset, end));
            track.appendChild(region);
        }
        this.updateQualityTimelineViewport();
    },

    updateQualityTimelineViewport() {
        if (!this.state.eegData) return;
        const duration = this.state.eegData.duration;
        document.querySelectorAll('.quality-lane-track').forEach(track => {
            let viewport = track.querySelector('.quality-timeline-viewport');
            if (!viewport) {
                viewport = document.createElement('span');
                viewport.className = 'quality-timeline-viewport';
                viewport.setAttribute('aria-hidden', 'true');
                track.appendChild(viewport);
            }
            viewport.style.left = `${this.state.timeOffset / duration * 100}%`;
            viewport.style.width = `${Math.min(100, this.state.timeWindow / duration * 100)}%`;
        });
    },

    focusTimelineRegion(startTime, endTime) {
        if (!this.state.eegData) return;
        this.state.viewerCursorTime = startTime;
        this.state.viewerSelection = endTime > startTime ? { start: startTime, end: endTime } : null;
        this.setTimeOffset(Math.max(0, startTime - this.state.timeWindow * 0.15));
        this.updateViewerSelectionBar();
        this.refreshSignalOverlay();
        document.getElementById('viewer-interaction-canvas').focus({ preventScroll: true });
    },

    updateTimeOffsetRange() {
        if (!this.state.eegData) return;
        const maxOffset = Math.max(0, this.state.eegData.duration - this.state.timeWindow);
        const slider = document.getElementById('time-offset');
        slider.max = maxOffset;
        if (this.state.timeOffset > maxOffset) {
            this.state.timeOffset = maxOffset;
            slider.value = maxOffset;
            document.getElementById('time-offset-value').textContent = maxOffset.toFixed(1) + ' s';
        }
    },



    computeSpectrum() {
        if (!this.state.eegData) return;

        const data = this.state.filteredData || this.state.eegData.channelData;
        const sampleRate = this.state.eegData.sampleRate;
        const method = document.getElementById('spectrum-method').value;
        const windowType = document.getElementById('spectrum-window').value;
        const maxFreq = parseInt(document.getElementById('spectrum-max-freq').value);
        const scale = document.getElementById('spectrum-scale').value;

        const channels = this.state.selectedChannels.length > 0
            ? this.state.selectedChannels.slice(0, 8) 
            : [0];

        const datasets = [];
        let freqs = null;

        for (const chIdx of channels) {
            const result = method === 'welch'
                ? EEGAnalysis.welchPSD(data[chIdx], sampleRate, null, 0.5, windowType)
                : EEGAnalysis.directPSD(data[chIdx], sampleRate, windowType);

            if (!freqs) freqs = result.freqs;

            datasets.push({
                label: this.state.eegData.channelLabels[chIdx],
                psd: result.psd
            });
        }

        this.state.analysisResults.spectrumData = { freqs, datasets };

        EEGVisualization.createSpectrumChart('spectrum-chart', freqs, datasets, {
            maxFreq,
            logScale: scale === 'log'
        });

        this.recordHistory(
            'spectrum',
            `Computed PSD for ${channels.length} ${channels.length === 1 ? 'channel' : 'channels'}`,
            'No current PSD',
            `${method === 'welch' ? 'Welch' : 'Direct FFT'} · ${this.state.filteredData ? 'filtered' : 'raw'} signal`,
            null
        );

        this.showToast('Power spectrum computed', 'success');
    },



    async computeBandPowers() {
        if (!this.state.eegData) return;

        const button = document.getElementById('bands-compute');
        const originalLabel = button.textContent;
        button.disabled = true;
        button.textContent = 'Computing…';
        document.getElementById('band-analysis-status').textContent = 'Computing band power locally with Welch PSD…';
        await this.waitForPaint();

        const sourceData = this.state.filteredData || this.state.eegData.channelData;
        const sampleRate = this.state.eegData.sampleRate;
        const channels = this.state.selectedChannels.length > 0 ? this.state.selectedChannels : [0];
        const scopeMode = document.getElementById('bands-scope').value;
        const startTime = scopeMode === 'visible' ? this.state.timeOffset : 0;
        const endTime = scopeMode === 'visible'
            ? Math.min(this.state.eegData.duration, this.state.timeOffset + this.state.timeWindow)
            : this.state.eegData.duration;
        const startSample = Math.max(0, Math.floor(startTime * sampleRate));
        const endSample = Math.min(this.state.eegData.numSamples, Math.ceil(endTime * sampleRate));

        try {
            if (endSample - startSample < 16) throw new Error('The selected time scope is too short. Choose a longer visible window.');

            const allBandPowers = [];
            let avgBands = null;

            for (const chIdx of channels) {
                const interval = sourceData[chIdx].slice(startSample, endSample);
                const psd = EEGAnalysis.welchPSD(interval, sampleRate);
                const bands = EEGAnalysis.computeBandPowers(psd.freqs, psd.psd);
                allBandPowers.push(bands);

                if (!avgBands) {
                    avgBands = JSON.parse(JSON.stringify(bands));
                } else {
                    for (const key of Object.keys(bands)) {
                        avgBands[key].power += bands[key].power;
                    }
                }
            }

            if (avgBands) {
                for (const key of Object.keys(avgBands)) {
                    avgBands[key].power /= channels.length;
                }
            }

            this.state.analysisResults.bandPowers = allBandPowers;
            this.state.analysisResults.avgBandPowers = avgBands;
            this.state.analysisResults.bandPowerChannels = channels.slice();
            this.state.analysisResults.bandPowerScope = {
                mode: scopeMode,
                startTime,
                endTime,
                source: this.state.filteredData ? 'Filtered' : 'Raw'
            };

            document.getElementById('band-empty-state').hidden = true;
            document.getElementById('band-results').hidden = false;
            document.getElementById('bands-export').disabled = false;
            this.renderBandPowerSummary();
            this.renderBandPowerCharts();
            this.recordCompletedAnalysis();
            this.showToast(`Band power computed for ${channels.length} ${channels.length === 1 ? 'channel' : 'channels'}`, 'success');
        } catch (error) {
            this.resetBandPowerResults();
            this.showToast(`Band power could not be computed: ${error.message}`, 'error');
        } finally {
            button.disabled = false;
            button.textContent = originalLabel;
        }
    },

    renderBandPowerCharts() {
        const displayType = document.getElementById('bands-display').value;
        const channels = this.state.analysisResults.bandPowerChannels || [];
        const labels = channels.map(i => this.state.eegData.channelLabels[i]);

        EEGVisualization.createBandPowerChart(
            'bands-bar-chart',
            labels,
            this.state.analysisResults.bandPowers,
            displayType
        );

        if (this.state.analysisResults.avgBandPowers) {
            EEGVisualization.createBandPieChart(
                'bands-pie-chart',
                this.state.analysisResults.avgBandPowers
            );
        }
    },

    renderBandPowerSummary() {
        const avgBands = this.state.analysisResults.avgBandPowers;
        const scope = this.state.analysisResults.bandPowerScope;
        const channels = this.state.analysisResults.bandPowerChannels || [];
        if (!avgBands || !scope) return;

        const displayType = document.getElementById('bands-display').value;
        const bandKeys = ['delta', 'theta', 'alpha', 'beta', 'gamma'];
        const totalPower = bandKeys.reduce((sum, key) => sum + avgBands[key].power, 0);
        for (const key of bandKeys) {
            const absolute = avgBands[key].power;
            const relative = totalPower > 0 ? absolute / totalPower * 100 : 0;
            document.getElementById(`band-${key}`).textContent = displayType === 'relative'
                ? `${relative.toFixed(1)}%`
                : `${absolute.toFixed(2)} µV²`;
        }

        const dominantKey = bandKeys.reduce((best, key) => avgBands[key].power > avgBands[best].power ? key : best, bandKeys[0]);
        const dominantRelative = totalPower > 0 ? avgBands[dominantKey].power / totalPower * 100 : 0;
        const intervalLabel = `${scope.startTime.toFixed(2)}–${scope.endTime.toFixed(2)} s`;
        document.getElementById('band-profile-unit').textContent = displayType === 'relative' ? '% of band total' : 'µV²';
        document.getElementById('band-dominant').textContent = `${dominantKey[0].toUpperCase()}${dominantKey.slice(1)} · ${dominantRelative.toFixed(1)}%`;
        document.getElementById('band-channel-scope').textContent = `${channels.length} ${channels.length === 1 ? 'channel' : 'channels'}`;
        document.getElementById('band-interval').textContent = intervalLabel;
        document.getElementById('band-source').textContent = scope.source;
        document.getElementById('band-analysis-status').textContent = `Latest run: ${intervalLabel} · ${channels.length} ${channels.length === 1 ? 'channel' : 'channels'} · ${scope.source.toLowerCase()} signal`;
    },

    resetBandPowerResults() {
        delete this.state.analysisResults.bandPowers;
        delete this.state.analysisResults.avgBandPowers;
        delete this.state.analysisResults.bandPowerChannels;
        delete this.state.analysisResults.bandPowerScope;
        EEGVisualization.destroyChart('bands-bar-chart');
        EEGVisualization.destroyChart('bands-pie-chart');
        document.getElementById('band-results').hidden = true;
        document.getElementById('band-empty-state').hidden = false;
        document.getElementById('bands-export').disabled = true;
        const scopeLabel = document.getElementById('bands-scope').value === 'visible' ? 'visible signal window' : 'complete recording';
        document.getElementById('band-analysis-status').textContent = `Ready to compute band power for the ${scopeLabel}.`;
    },



    previewFilter() {
        if (!this.state.eegData) return;

        const filterType = document.querySelector('.filter-type-btn.active').getAttribute('data-filter');
        const chIdx = parseInt(document.getElementById('filter-channel').value) || 0;
        const sampleRate = this.state.eegData.sampleRate;

        const params = this.getFilterParams(filterType);
        if (!this.validateFilterParams(params, filterType, sampleRate)) return;

        const originalClip = this.state.eegData.channelData[chIdx];
        const filteredClip = EEGAnalysis.butterworth(originalClip, sampleRate, params.low, params.high, params.order, filterType);

        let hasNaN = false;
        for (let i = 0; i < filteredClip.length; i++) {
            if (!isFinite(filteredClip[i])) { hasNaN = true; break; }
        }
        if (hasNaN) {
            this.showToast('This filter produced non-finite values. Lower the order or move the cutoff away from the Nyquist frequency.', 'error');
            return;
        }

        this.state.filterPreviewData = {
            originalClip,
            filteredClip,
            channelLabel: this.state.eegData.channelLabels[chIdx],
            sampleRate
        };

        const filterH = window.innerWidth <= 768 ? 220 : 320;
        EEGVisualization.drawFilterComparison(
            document.getElementById('filter-canvas'),
            originalClip,
            filteredClip,
            this.state.eegData.channelLabels[chIdx],
            sampleRate,
            {
                height: filterH,
                timeWindow: this.state.timeWindow,
                timeOffset: this.state.timeOffset,
                amplitudeScale: this.state.amplitudeScale
            }
        );

        this.drawFilterResponse(filterType, params, sampleRate);

        this.recordCompletedAnalysis();
        this.showToast('Filter preview updated for the selected channel', 'info');
    },

    applyFilter() {
        if (!this.state.eegData) return;

        const filterType = document.querySelector('.filter-type-btn.active').getAttribute('data-filter');
        const params = this.getFilterParams(filterType);
        const sampleRate = this.state.eegData.sampleRate;
        const hadFilteredSignal = Boolean(this.state.filteredData);
        const previousFilterLabel = this.state.activeFilter?.description || 'Raw signal';

        if (!this.validateFilterParams(params, filterType, sampleRate)) return;

        const overlay = document.getElementById('filter-processing');
        overlay.style.display = 'flex';

        setTimeout(() => {
            try {
                const sourceData = this.state.eegData.channelData;
                const filtered = sourceData.map(ch =>
                    EEGAnalysis.butterworth(ch, sampleRate, params.low, params.high, params.order, filterType)
                );
                let stable = true;
                for (let i = 0; i < Math.min(filtered[0].length, 1000); i++) {
                    if (!isFinite(filtered[0][i])) { stable = false; break; }
                }

                if (!stable) {
                    overlay.style.display = 'none';
                    this.showToast('This filter produced non-finite values. Lower the order or move the cutoff away from the Nyquist frequency.', 'error');
                    return;
                }

                this.state.filteredData = filtered;

                let desc = '';
                if (filterType === 'bandpass') desc = `Filtered · bandpass ${params.low}–${params.high} Hz · order ${params.order}`;
                else if (filterType === 'highpass') desc = `Filtered · highpass above ${params.low} Hz · order ${params.order}`;
                else if (filterType === 'lowpass') desc = `Filtered · lowpass below ${params.high} Hz · order ${params.order}`;
                else if (filterType === 'notch') desc = `Filtered · notch at ${params.low} Hz`;

                this.state.activeFilter = {
                    type: filterType,
                    low: params.low,
                    high: params.high,
                    order: params.order,
                    description: desc.replace(/^Filtered · /, '')
                };

                this.updateFilterStatus(desc);

                const chIdx = parseInt(document.getElementById('filter-channel').value) || 0;
                const originalClip = sourceData[chIdx];
                const filteredClip = filtered[chIdx];

                this.state.filterPreviewData = {
                    originalClip,
                    filteredClip,
                    channelLabel: this.state.eegData.channelLabels[chIdx],
                    sampleRate
                };

                EEGVisualization.drawFilterComparison(
                    document.getElementById('filter-canvas'),
                    originalClip,
                    filteredClip,
                    this.state.eegData.channelLabels[chIdx],
                    sampleRate,
                    {
                        height: window.innerWidth <= 768 ? 220 : 320,
                        timeWindow: this.state.timeWindow,
                        timeOffset: this.state.timeOffset,
                        amplitudeScale: this.state.amplitudeScale
                    }
                );

                this.drawFilterResponse(filterType, params, sampleRate);
                delete this.state.analysisResults.qualityTimeline;
                this.renderQualityTimeline();
                document.getElementById('quality-timeline-status').textContent = 'Signal state changed · scan the recording again';
                this.refreshSignalViewer();
                this.recordHistory(
                    'filter',
                    `Applied ${this.state.activeFilter.description}`,
                    previousFilterLabel,
                    this.state.activeFilter.description,
                    hadFilteredSignal ? null : { type: 'filter_to_raw' }
                );
                this.renderAnalysisHistory();
                this.showToast('Filter applied to all channels', 'success');
            } catch (err) {
                this.showToast('The filter could not be applied. Try a lower order or different cutoff.', 'error');
            } finally {
                overlay.style.display = 'none';
            }
        }, 50);
    },

    resetFilter() {
        const previousFilterLabel = this.state.activeFilter?.description || (this.state.filteredData ? 'Filtered signal' : null);
        this.state.filteredData = null;
        this.state.filterPreviewData = null;
        this.state.activeFilter = null;
        this.updateFilterStatus(null);
        this.refreshSignalViewer();

        const canvas = document.getElementById('filter-canvas');
        const ctx = canvas.getContext('2d');
        canvas.width = canvas.width; // clears
        const respCanvas = document.getElementById('filter-response-canvas');
        respCanvas.width = respCanvas.width;

        delete this.state.analysisResults.qualityTimeline;
        this.renderQualityTimeline();
        document.getElementById('quality-timeline-status').textContent = 'Signal state changed · scan the recording again';
        if (previousFilterLabel) {
            this.recordHistory('filter', 'Restored raw signal', previousFilterLabel, 'Raw signal', null);
        }
        this.renderAnalysisHistory();
        this.showToast('Raw signal restored', 'info');
    },

    updateFilterStatus(description) {
        const statusEl = document.getElementById('filter-status');
        const textEl = document.getElementById('filter-status-text');
        if (description) {
            statusEl.classList.add('active-filter');
            textEl.textContent = description;
        } else {
            statusEl.classList.remove('active-filter');
            textEl.textContent = 'Raw signal active';
        }
    },

    validateFilterParams(params, filterType, sampleRate) {
        const nyquist = sampleRate / 2;

        if (filterType === 'bandpass') {
            if (params.low >= params.high) {
                this.showToast('Low cutoff must be lower than high cutoff.', 'error');
                return false;
            }
            if (params.high >= nyquist) {
                this.showToast(`High cutoff must be below the Nyquist frequency (${nyquist.toFixed(0)} Hz).`, 'error');
                return false;
            }
            if (params.low < 0.05) {
                this.showToast('Low cutoff must be 0.05 Hz or higher.', 'error');
                return false;
            }
        } else if (filterType === 'highpass') {
            if (params.low >= nyquist) {
                this.showToast(`Highpass cutoff must be below the Nyquist frequency (${nyquist.toFixed(0)} Hz).`, 'error');
                return false;
            }
        } else if (filterType === 'lowpass') {
            if (params.high >= nyquist) {
                this.showToast(`Lowpass cutoff must be below the Nyquist frequency (${nyquist.toFixed(0)} Hz).`, 'error');
                return false;
            }
        } else if (filterType === 'notch') {
            if (params.low >= nyquist) {
                this.showToast(`Notch frequency must be below the Nyquist frequency (${nyquist.toFixed(0)} Hz).`, 'error');
                return false;
            }
        }

        return true;
    },

    drawFilterResponse(filterType, params, sampleRate) {
        const response = EEGAnalysis.computeFrequencyResponse(sampleRate, params.low, params.high, params.order, filterType);
        const filterH = window.innerWidth <= 768 ? 220 : 320;
        EEGVisualization.drawFrequencyResponse(
            document.getElementById('filter-response-canvas'),
            response.freqs,
            response.magnitude,
            { height: filterH, filterType, params }
        );
    },

    getFilterParams(filterType) {
        let low = parseFloat(document.getElementById('filter-low').value);
        let high = parseFloat(document.getElementById('filter-high').value);
        const order = parseInt(document.getElementById('filter-order').value);

        if (filterType === 'notch') {
            const notchFreq = parseFloat(document.getElementById('filter-notch-freq').value);
            low = notchFreq;
            high = notchFreq;
        }

        return { low, high, order };
    },



    computeSpectrogram() {
        if (!this.state.eegData) return;

        const chIdx = parseInt(document.getElementById('timefreq-channel').value);
        // window is chosen in seconds so frequency resolution does not depend on the sampling rate
        const windowSeconds = parseFloat(document.getElementById('timefreq-winsize').value) || 1;
        const windowSize = Math.max(16, Math.round(windowSeconds * this.state.eegData.sampleRate));
        const maxFreq = parseInt(document.getElementById('timefreq-max-freq').value);
        const colormap = document.getElementById('timefreq-colormap').value;

        const data = this.state.filteredData || this.state.eegData.channelData;
        const sampleRate = this.state.eegData.sampleRate;

        const result = EEGAnalysis.computeSpectrogram(data[chIdx], sampleRate, windowSize, 0.75, maxFreq);

        const range = EEGVisualization.drawSpectrogram(
            document.getElementById('spectrogram-canvas'),
            result,
            { colormap }
        ) || EEGVisualization.spectrogramRange(result.spectrogram);

        EEGVisualization.drawColorbar(
            document.getElementById('spectrogram-colorbar'),
            range.min, range.max, colormap
        );

        this.recordCompletedAnalysis();
        this.showToast('Spectrogram computed', 'success');
    },



    computeStatistics() {
        if (!this.state.eegData) return;

        const data = this.state.filteredData || this.state.eegData.channelData;
        const labels = this.state.eegData.channelLabels;
        const statsArray = [];

        const tbody = document.getElementById('stats-tbody');
        tbody.innerHTML = '';

        for (let i = 0; i < labels.length; i++) {
            const stats = EEGAnalysis.computeStatistics(data[i]);
            statsArray.push(stats);

            // labels come from the file, so they are set as text, never parsed as HTML
            const row = document.createElement('tr');
            const cells = [
                labels[i],
                ...['mean', 'std', 'variance', 'rms', 'min', 'max', 'peakToPeak', 'skewness', 'kurtosis'].map(key => stats[key].toFixed(3)),
                String(stats.zeroCrossings)
            ];
            for (const value of cells) {
                const cell = document.createElement('td');
                cell.textContent = value;
                row.appendChild(cell);
            }
            tbody.appendChild(row);
        }

        this.state.analysisResults.statistics = statsArray;

        EEGVisualization.createStatsChart(
            'stats-rms-chart',
            labels,
            statsArray.map(s => s.rms),
            'RMS amplitude by channel',
            '#4A90D9'
        );

        // variance chart
        EEGVisualization.createStatsChart(
            'stats-variance-chart',
            labels,
            statsArray.map(s => s.variance),
            'Variance by channel',
            '#10B981'
        );

        this.recordCompletedAnalysis();
        this.showToast('Channel statistics computed', 'success');
    },

    computeSignalQuality() {
        if (!this.state.eegData) return;
        const data = this.state.filteredData || this.state.eegData.channelData;
        const sampleRate = this.state.eegData.sampleRate;
        const start = Math.max(0, Math.floor(this.state.timeOffset * sampleRate));
        const end = Math.min(this.state.eegData.numSamples, Math.ceil((this.state.timeOffset + this.state.timeWindow) * sampleRate));
        const results = this.state.eegData.channelLabels.map((label, index) => ({
            index,
            label,
            startTime: this.state.timeOffset,
            endTime: Math.min(this.state.eegData.duration, this.state.timeOffset + this.state.timeWindow),
            ...EEGAnalysis.computeSignalQuality(data[index].subarray(start, end), sampleRate)
        }));
        this.state.analysisResults.quality = results;

        const tbody = document.getElementById('quality-tbody');
        tbody.replaceChildren();
        for (const result of results) {
            const row = document.createElement('tr');
            if (result.flags.length) row.className = 'quality-flagged';
            const values = [
                result.label,
                `${result.peakToPeak.toFixed(2)} µV`,
                `${(result.flatRatio * 100).toFixed(2)}%`,
                `${(result.repeatedExtremeRatio * 100).toFixed(2)}%`,
                result.flags.length ? result.flags.join(' · ') : 'No automatic flag'
            ];
            for (const value of values) {
                const cell = document.createElement('td');
                cell.textContent = value;
                row.appendChild(cell);
            }
            tbody.appendChild(row);
        }

        const flagged = results.filter(result => result.flags.length).length;
        document.getElementById('quality-table-wrap').hidden = false;
        document.getElementById('quality-summary').textContent = `${results.length} ${results.length === 1 ? 'channel' : 'channels'} screened from ${this.state.timeOffset.toFixed(2)}–${Math.min(this.state.eegData.duration, this.state.timeOffset + this.state.timeWindow).toFixed(2)} s · ${flagged} flagged for manual review`;
        document.getElementById('quality-mark-flagged').disabled = flagged === 0;
        this.recordCompletedAnalysis();
        this.showToast('Visible-window quality screen complete', 'success');
    },



    computeTopography() {
        if (!this.state.eegData) return;

        const metric = document.getElementById('topo-metric').value;
        const data = this.state.filteredData || this.state.eegData.channelData;
        const labels = this.state.eegData.channelLabels;
        const sampleRate = this.state.eegData.sampleRate;

        const values = [];

        // channels marked bad are left off the map rather than smeared into their neighbours
        const bad = new Set(this.state.badChannels);
        for (let i = 0; i < labels.length; i++) {
            if (bad.has(i) || EEGAnalysis.standardElectrodeName(labels[i]) === null) {
                values.push(NaN);
            } else if (metric === 'rms') {
                // RMS about the channel mean, so an amplifier DC offset is not mapped as amplitude
                const stats = EEGAnalysis.computeStatistics(data[i]);
                values.push(stats.std);
            } else {
                const psd = EEGAnalysis.welchPSD(data[i], sampleRate);
                const bands = EEGAnalysis.computeBandPowers(psd.freqs, psd.psd);

                if (metric === 'power') {
                    const total = Object.values(bands).reduce((s, b) => s + b.power, 0);
                    values.push(total);
                } else if (bands[metric]) {
                    values.push(bands[metric].power);
                } else {
                    values.push(0);
                }
            }
        }

        const map = EEGVisualization.drawTopoMap(
            document.getElementById('topo-canvas'),
            labels,
            values
        );

        if (!map || map.plotted < 3) {
            const colorbar = document.getElementById('topo-colorbar');
            colorbar.getContext('2d').clearRect(0, 0, colorbar.width, colorbar.height);
            this.showToast('A scalp map needs at least three good channels with standard 10–20 names such as Fp1, C3 or O2. Bipolar channels and channels marked bad are not mapped.', 'error');
            return;
        }

        // Use the range of the plotted electrodes so the colorbar matches the map colours.
        EEGVisualization.drawTopoColorbar(
            document.getElementById('topo-colorbar'),
            map.min,
            map.max,
            metric === 'rms' ? 'µV' : 'µV²'
        );

        this.recordCompletedAnalysis();
        this.showToast('Scalp map computed', 'success');
    },



    resetToUpload() {
        this.state.eegData = null;
        this.state.filteredData = null;
        this.state.activeFilter = null;
        this.state.analysisResults = {};
        this.state.analysisHistory = [];
        this.state.historyUndoing = false;
        this.state.reviewPanel = 'quality';
        this.state.reviewDockExpanded = true;
        this.state.viewerDensity = 'readable';
        this.state.viewerDensityBeforeFit = null;
        document.getElementById('viewer-density').value = this.state.viewerDensity;
        this.setViewerFocusMode(false, { refresh: false });
        this.state.annotations = [];
        this.state.annotationFilter = 'all';
        this.state.editingAnnotationId = null;
        this.state.viewerCursorTime = null;
        this.state.viewerSelection = null;
        this.state.viewerHover = null;
        this.state.viewerDisplay = null;
        this.state.viewerDragStart = null;
        this.state.viewerContextPoint = null;
        this.state.isImporting = false;
        this.state.isLoaded = false;
        this.state.selectedChannels = [];
        this.state.badChannels = [];
        this.resetHFOForRecording();
        window.scrollTo(0, 0);

        document.getElementById('upload-section').classList.remove('hidden');
        document.getElementById('dashboard').classList.remove('visible');
        document.body.classList.remove('has-recording');
        document.getElementById('main-nav').classList.remove('visible');
        document.getElementById('file-badge').classList.remove('visible');
        document.getElementById('new-file-btn').classList.remove('visible');
        document.getElementById('workspace-status').classList.remove('visible');
        document.getElementById('annotation-form').hidden = true;
        document.getElementById('viewer-selection-bar').hidden = true;
        document.getElementById('viewer-hover-tooltip').hidden = true;
        this.closeViewerContextMenu();
        this.resetBandPowerResults();
        this.resetImportProgress();
        this.renderAnnotations();
        this.renderAnalysisHistory();
        this.setReviewPanel('quality', { expand: true });

        // hide mobile elements
        document.getElementById('mobile-bottom-nav').classList.remove('visible');
        this.closeMobileSidebar();
        this.closeMobileMoreMenu();

        document.getElementById('file-input').value = '';
        const chartIds = ['spectrum-chart', 'bands-bar-chart', 'bands-pie-chart', 'stats-rms-chart', 'stats-variance-chart'];
        chartIds.forEach(id => EEGVisualization.destroyChart(id));
    },

    refreshCurrentView() {
        switch (this.state.activeTab) {
            case 'viewer': this.refreshSignalViewer(); break;
            case 'hfo': this.refreshHFOView(); break;
        }
    },


    _debounceTimers: {},
    debounce(key, fn, delay) {
        clearTimeout(this._debounceTimers[key]);
        this._debounceTimers[key] = setTimeout(fn, delay);
    },

    showToast(message, type = 'info') {
        const container = document.getElementById('toast-container');
        const toast = document.createElement('div');
        toast.className = `toast ${type}`;

        let icon = '';
        
        if (type === 'success') icon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>';
        else if (type === 'error') icon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>';
        else icon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>';

        const iconWrap = document.createElement('span');
        iconWrap.className = 'toast-icon';
        iconWrap.innerHTML = icon;
        const messageWrap = document.createElement('span');
        messageWrap.textContent = String(message);
        toast.append(iconWrap, messageWrap);
        container.appendChild(toast);

        setTimeout(() => {
            toast.classList.add('removing');
            setTimeout(() => toast.remove(), 300);
        }, 3500);
    }
};
document.addEventListener('DOMContentLoaded', () => App.init());
