import globals from 'globals';

export default [
    {
        ignores: [
            'node_modules/**',
            'tests/**',
            'build/**',
            '**/*.min.js',
            'assets/js/vendor/**',
            'assets/js/3d/ifc-engine/parser/ifc-root-types.js'
        ]
    },
    {
        files: ['assets/js/**/*.js'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: {
                ...globals.browser,
                // External libraries
                THREE: 'readonly',
                IFCLoader: 'readonly',
                XLSX: 'readonly',
                // Project globals
                BIMStorage: 'readonly',
                i18n: 'readonly',
                t: 'readonly',
                ErrorHandler: 'readonly',
                translations: 'readonly',
                escapeHtml: 'readonly',
                showError: 'readonly',
                hideError: 'readonly',
                ThemeManager: 'readonly',
                DragDropHandler: 'readonly',
                PerformanceMonitor: 'readonly',
                IFCStreamParser: 'readonly',
                // IDS Editor modules
                idsEditorCore: 'readonly',
                idsEditorModals: 'readonly',
                IDSXMLGenerator: 'readonly',
                IDSExcelParser: 'readonly',
                IDSExcelGenerator: 'readonly',
                IDSExcelTemplate: 'readonly',
                IDSExcelFormat: 'readonly',
                BsddApi: 'readonly',
                BsddAutocomplete: 'readonly',
                // Storage functions
                initStorageDB: 'readonly',
                // Worker globals
                importScripts: 'readonly',
                // CommonJS (for compatibility checks)
                module: 'readonly',
                // HTML Components
                HTMLComponents: 'readonly',
                // Parallel validation modules
                RegexCache: 'readonly',
                PropertySetIndex: 'readonly',
                ValidationEngine: 'readonly',
                ValidationOrchestrator: 'readonly',
                WorkerPool: 'readonly',
                ProgressPanel: 'readonly',
                parseIFCFileAsync: 'readonly',
                // Phase 1: unified IDS parser + IFC hierarchy + XSD validator
                IDSParser: 'readonly',
                IFCHierarchy: 'readonly',
                IfcParams: 'readonly',
                IDSXSDValidator: 'readonly',
                IDSAutoFix: 'readonly',
                IDSAutoFixModal: 'readonly',
                // Phase 2: IFC viewer editing correctness
                IfcExport: 'readonly',
                IfcEditStore: 'readonly',
                IfcEditDrafts: 'readonly',
                IfcCellEditor: 'readonly',
                IfcPropertyPanel: 'readonly',
                IfcTableSave: 'readonly',
                IfcTableEditing: 'readonly',
                // Phase 5: in-app bug report
                BugReport: 'readonly',
                // Phase 3a: gzip compression
                Compression: 'readonly',
                IFCText: 'readonly',
                BIMPreparedFiles: 'readonly',
                IfcTableValues: 'readonly',
                IfcTableColumns: 'readonly',
                IfcTableRows: 'readonly',
                IfcTableGrid: 'readonly',
                IfcTableCompare: 'readonly',
                IfcTableCompareView: 'readonly',
                // Phase 4: IFC parser worker
                IFCParserCore: 'readonly',
                // Phase 6: validation presets
                ValidationPresets: 'readonly',
                // Phase 7: AI chat
                AIClient: 'readonly',
                ChatStorage: 'readonly',
                AgentManager: 'readonly',
                ChatLauncher: 'readonly',
                ChatPanel: 'readonly',
                SettingsModal: 'readonly'
            }
        },
        rules: {
            'eqeqeq': ['error', 'always'],
            'no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
            'no-console': 'off',
            'no-debugger': 'warn',
            'no-var': 'error',
            'prefer-const': 'warn',
            'no-multiple-empty-lines': ['warn', { max: 2 }],
            'no-trailing-spaces': 'warn',
            'semi': ['warn', 'always'],
            'quotes': ['warn', 'single', { avoidEscape: true }],
            'indent': ['warn', 4, { SwitchCase: 1 }],
            'curly': ['warn', 'all'],
            'brace-style': ['warn', '1tbs'],
            'no-undef': 'error',
            'no-redeclare': 'error'
        }
    },
    {
        // IFC engine is written with 2-space indentation throughout.
        files: ['assets/js/3d/ifc-engine/**/*.js'],
        rules: {
            'indent': ['warn', 2, { SwitchCase: 1 }]
        }
    }
];
