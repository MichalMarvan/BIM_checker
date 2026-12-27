/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2025 Michal Marvan */

describe('i18n-completeness — no hardcoded Czech outside allowlist', () => {
    const CS_CHARS_REGEX = /[áčďéěíňóřšťúůýžÁČĎÉĚÍŇÓŘŠŤÚŮÝŽ]/;

    const FILES_TO_SCAN = [
        '../index.html',
        '../pages/ids-ifc-validator.html',
        '../pages/ids-parser-visualizer.html',
        '../pages/ifc-viewer-multi-file.html',
        '../assets/js/index.js',
        '../assets/js/parser.js',
        '../assets/js/validator.js',
        '../assets/js/common/update-checker.js',
        '../assets/js/common/wizard.js',
        '../assets/js/common/progress-panel.js',
        '../assets/js/ifc/viewer-parser.js',
        '../assets/js/ai/tools/tool-validator.js',
        '../assets/js/ai/tools/tool-agents.js',
        '../assets/js/ai/tools/tool-storage.js',
        '../assets/js/ai/tools/tool-settings.js',
        '../assets/js/ai/tools/tool-ids.js',
        '../assets/js/ai/tools/tool-ui.js',
        '../assets/js/ai/tools/tool-bsdd.js',
        '../assets/js/ai/tools/tool-presets.js',
        '../assets/js/ai/tools/tool-ifc.js',
        '../assets/js/ai/chat-storage.js',
        '../assets/js/ai/tool-defs.js',
        '../assets/js/ai-ui/settings-modal.js',
        '../assets/js/ai-ui/chat-panel.js',
        '../assets/js/ids/ids-editor-modals.js',
        // Visible parts of the 3D viewer
        '../assets/js/3d/viewer-page.js',
        '../assets/js/3d/viewer-link-receiver.js',
        '../assets/js/3d/ui/left-rail.js',
        '../assets/js/3d/ui/panel-manager.js',
        '../assets/js/3d/panels/alignment-panel.js',
        '../assets/js/3d/panels/entity-detail-panel.js',
        '../assets/js/3d/panels/measure-panel.js',
        '../assets/js/3d/panels/section-panel.js',
        '../assets/js/3d/panels/viewpoints-panel.js',
        '../assets/js/3d/panels/panel-kit.js',
        '../assets/js/3d/panels/search-panel.js',
        '../assets/js/3d/panels/spatial-panel.js',
        '../assets/js/3d/panels/color-panel.js',
        '../assets/js/3d/panels/display-panel.js',
        '../assets/js/3d/panels/selection-sets-panel.js',
        '../assets/js/3d/panels/schedule-panel.js',
        '../assets/js/3d/panels/issues-panel.js',
        '../assets/js/3d/panels/screenshot-panel.js',
        '../assets/js/3d/panels/pdf-panel.js',
        '../assets/js/3d/panels/share-panel.js',
        '../assets/js/3d/panels/walk-panel.js',
        '../assets/js/3d/panels/georef-panel.js',
        '../assets/js/3d/panels/three-tiles-panel.js',
        '../assets/js/3d/ifc-engine/viewer/walk-mode.js',
        '../assets/js/3d/ifc-engine/coords/map-position.js',
        '../assets/js/3d/ifc-engine/export/tileset-builder.js',
        '../assets/js/3d/ifc-engine/rag/rag-index.js',
        '../assets/js/3d/ifc-engine/rag/rag-embedder.js',
        '../assets/js/3d/panels/clash-panel.js',
        '../assets/js/3d/panels/diff-panel.js',
        '../assets/js/3d/panels/timeline-panel.js',
        '../assets/js/3d/ifc-engine/viewer/clash-detector.js',
        '../assets/js/3d/ifc-engine/diff/diff-engine.js',
        '../assets/js/3d/ifc-engine/schedule/timeline-engine.js',
        '../assets/js/3d/issues.js',
        '../assets/js/3d/shared-view.js',
        '../assets/js/3d/pdf-report.js',
        '../assets/js/3d/ifc-engine/viewer/measure-visuals.js',
        '../assets/js/3d/ifc-engine/alignment/landxml-parser.js',
        '../assets/js/3d/ifc-engine/alignment/vertical-profile.js'
    ];

    function stripComments(text) {
        return text
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/(^|[^:])\/\/.*$/gm, '$1');
    }

    function stripDataI18nFallbackText(text) {
        // Match opening tag with data-i18n through the next opening of any tag (multi-line OK via [\s\S])
        return text.replace(/<([a-z][a-z0-9]*)\b[^>]*\bdata-i18n[^>]*>([\s\S]*?)</gi, '<$1>__I18N_FALLBACK__<');
    }

    it('all scanned files are reachable', async () => {
        let allOk = true;
        for (const path of FILES_TO_SCAN) {
            const res = await fetch(path);
            if (!res.ok) {
                console.warn('Not found:', path);
                allOk = false;
            }
        }
        expect(allOk).toBe(true);
    });

    it('no CS diacritics in JS files outside comments', async () => {
        const findings = [];
        for (const path of FILES_TO_SCAN) {
            if (!path.endsWith('.js')) continue;
            const res = await fetch(path);
            if (!res.ok) continue;
            const text = stripComments(await res.text());
            const lines = text.split('\n');
            lines.forEach((line, i) => {
                if (CS_CHARS_REGEX.test(line)) {
                    findings.push(`${path}:${i + 1}: ${line.trim().slice(0, 100)}`);
                }
            });
        }
        if (findings.length > 0) {
            console.error('CS diacritics found in JS files:\n' + findings.join('\n'));
        }
        expect(findings.length).toBe(0);
    });

    it('no CS diacritics in HTML files outside data-i18n fallback', async () => {
        const findings = [];
        for (const path of FILES_TO_SCAN) {
            if (!path.endsWith('.html')) continue;
            const res = await fetch(path);
            if (!res.ok) continue;
            let text = stripComments(await res.text());
            text = stripDataI18nFallbackText(text);
            const lines = text.split('\n');
            lines.forEach((line, i) => {
                if (CS_CHARS_REGEX.test(line)) {
                    findings.push(`${path}:${i + 1}: ${line.trim().slice(0, 100)}`);
                }
            });
        }
        if (findings.length > 0) {
            console.error('CS diacritics found in HTML files:\n' + findings.join('\n'));
        }
        expect(findings.length).toBe(0);
    });

    it('every text key of the 3D viewer exists in both languages', async () => {
        const missing = [];
        for (const path of FILES_TO_SCAN.filter(f => f.includes('/3d/'))) {
            const text = await (await fetch(path)).text();
            for (const [, key] of text.matchAll(/'(viewer3d\.[\w.]+\w)'/g)) {
                for (const language of ['cs', 'en']) {
                    if (!window.translations[language][key]) missing.push(`${language} ${key} (${path})`);
                }
            }
        }
        expect(missing.join('\n')).toBe('');
    });
});
