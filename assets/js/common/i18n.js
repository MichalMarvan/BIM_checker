/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Copyright (C) 2025 Michal Marvan */
/**
 * BIM Checker - Internationalization (i18n)
 * Language switching and translation management
 */

class I18n {
    constructor() {
    // Load saved preference or detect system language
        this.currentLang = this.detectLanguage();
        this.translations = window.translations || {};

        // Initialize when page is ready
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => this.init());
        } else {
            this.init();
        }
    }

    /**
   * Detect language (localStorage > browser > default)
   */
    detectLanguage() {
    // 1. Try localStorage
        const saved = localStorage.getItem('bim_checker_language');
        if (saved && (saved === 'cs' || saved === 'en')) {
            return saved;
        }

        // 2. Detect from browser
        const browserLang = navigator.language || navigator.userLanguage;
        if (browserLang && browserLang.startsWith('cs')) {
            return 'cs';
        }

        // 3. Default to Czech
        return 'cs';
    }

    /**
   * Initialize - set language and attach event listeners
   */
    init() {
        this.updatePage();
        this.attachListeners();
        this.updateActiveButton();
    }

    /**
   * Get translation by key with optional interpolation
   * @param {string} key - Translation key (e.g., 'app.title')
   * @param {Object} params - Optional parameters for interpolation (e.g., {current: 1, total: 5})
   * @returns {string} Translated text
   */
    t(key, params = null) {
    // Handle undefined, null, or non-string keys
        if (key === undefined || key === null || typeof key !== 'string') {
            console.warn(`Translation missing for key: ${key} (${this.currentLang})`);
            return String(key || '');
        }

        // Always read from window.translations to get latest
        const translations = window.translations || this.translations;
        let translation = translations[this.currentLang]?.[key];
        if (!translation) {
            // Don't warn for wizard keys during initial load - they may not be ready yet
            if (!key.startsWith('wizard.')) {
                console.warn(`Translation missing for key: ${key} (${this.currentLang})`);
            }
            return key;
        }

        // Interpolate parameters if provided
        if (params && typeof params === 'object') {
            Object.keys(params).forEach(param => {
                translation = translation.replace(new RegExp(`\\{${param}\\}`, 'g'), () => params[param]);
            });
        }

        return translation;
    }

    /**
     * Translate all data-i18n elements within a container
     * @param {HTMLElement} container - Container element to translate
     */
    translateElement(container) {
        if (!container) { return; }

        container.querySelectorAll('[data-i18n]').forEach(el => {
            const key = el.getAttribute('data-i18n');
            const translation = this.t(key);

            // Skip elements with SVG or special content
            if (el.querySelector('svg') || el.classList.contains('gradient-text')) {
                // Find text node and update only that
                const textNodes = Array.from(el.childNodes).filter(n => n.nodeType === Node.TEXT_NODE);
                if (textNodes.length > 0) {
                    textNodes[0].textContent = translation;
                }
            } else {
                el.textContent = translation;
            }
        });

        container.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
            const key = el.getAttribute('data-i18n-placeholder');
            el.placeholder = this.t(key);
        });

        container.querySelectorAll('[data-i18n-title]').forEach(el => {
            const key = el.getAttribute('data-i18n-title');
            el.title = this.t(key);
        });
    }

    /**
   * Change language
   * @param {string} lang - 'cs' or 'en'
   */
    setLanguage(lang) {
        if (lang !== 'cs' && lang !== 'en') {
            console.error('Invalid language:', lang);
            return;
        }

        this.currentLang = lang;
        localStorage.setItem('bim_checker_language', lang);
        this.updatePage();
        this.updateActiveButton();

        // Trigger custom event so pages can update dynamic content
        window.dispatchEvent(new CustomEvent('languageChanged', { detail: { language: lang } }));
    }

    /**
   * Update all texts on the page
   */
    updatePage() {
    // 1. Elements with data-i18n attribute
        document.querySelectorAll('[data-i18n]').forEach(el => {
            const key = el.getAttribute('data-i18n');
            const translation = this.t(key);

            // Special handling for elements with icons
            if (el.innerHTML.includes('🇨🇿') || el.innerHTML.includes('🇬🇧') ||
          el.innerHTML.includes('📦') || el.innerHTML.includes('📁') ||
          el.innerHTML.includes('📋') || el.innerHTML.includes('🔍') ||
          el.innerHTML.includes('✏️') || el.innerHTML.includes('⬆️') ||
          el.innerHTML.includes('⬇️') || el.innerHTML.includes('☑️') ||
          el.innerHTML.includes('☐') || el.innerHTML.includes('🌳') ||
          el.innerHTML.includes('⚙️') || el.innerHTML.includes('✓') ||
          el.innerHTML.includes('➕') || el.innerHTML.includes('🔄') ||
          el.innerHTML.includes('💾')) {
                // Keep the icon, replace only text
                const iconMatch = el.innerHTML.match(/^([^\w\s]+)\s*/);
                if (iconMatch) {
                    el.innerHTML = iconMatch[1] + ' ' + translation;
                } else {
                    el.textContent = translation;
                }
            } else {
                el.textContent = translation;
            }
        });

        // 2. Placeholders (input fields)
        document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
            const key = el.getAttribute('data-i18n-placeholder');
            el.placeholder = this.t(key);
        });

        // 3. Title attributes (tooltips)
        document.querySelectorAll('[data-i18n-title]').forEach(el => {
            const key = el.getAttribute('data-i18n-title');
            el.title = this.t(key);
        });

        // 3b. aria-label attributes (e.g., <button data-i18n-aria-label="update.close" aria-label="Close">)
        document.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
            const key = el.getAttribute('data-i18n-aria-label');
            el.setAttribute('aria-label', this.t(key));
        });

        // 4. Row selector options (e.g., "500 rows")
        document.querySelectorAll('[data-i18n-rows]').forEach(el => {
            const key = el.getAttribute('data-i18n-rows');
            const value = el.value || el.getAttribute('value');
            el.textContent = `${value} ${this.t(key)}`;
        });

        // 5b. Content attributes (e.g., <meta name="description" data-i18n-content="page.meta.description.x" content="...">)
        document.querySelectorAll('[data-i18n-content]').forEach(el => {
            const key = el.getAttribute('data-i18n-content');
            el.setAttribute('content', this.t(key));
        });

        // 5. HTML lang attribute
        document.documentElement.lang = this.currentLang;
        document.documentElement.setAttribute('data-lang', this.currentLang);

        // 6. Mark as ready (prevents language flash)
        document.documentElement.classList.add('i18n-ready');
    }

    /**
   * Highlight active button
   */
    updateActiveButton() {
        document.querySelectorAll('.lang-btn').forEach(btn => {
            const btnLang = btn.getAttribute('data-lang');
            if (btnLang === this.currentLang) {
                btn.classList.add('active');
            } else {
                btn.classList.remove('active');
            }
        });
    }

    /**
   * Attach event listeners to buttons
   */
    attachListeners() {
        document.querySelectorAll('.lang-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const lang = btn.getAttribute('data-lang');
                this.setLanguage(lang);
            });
        });
    }

    /**
   * Get current language
   */
    getCurrentLanguage() {
        return this.currentLang;
    }
}

// Create global instance
const i18n = new I18n();

// Make globally accessible
if (typeof window !== 'undefined') {
    window.i18n = i18n;

    // Also expose a simple t() function for easier use
    window.t = function(key, params) {
        return i18n.t(key, params);
    };
}
