// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Michal Marvan

/** Text in the current language; `params` fill its {placeholders}. */
export function tr(key, params) {
    return window.i18n?.t?.(key, params) ?? key;
}
