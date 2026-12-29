/** The label for every release before the first one that has a label of its own. */
export const OLDEST_QSEOW_SENSE_VERSION = 'pre-2022-Nov';

/**
 * The Qlik Sense releases BSI knows, oldest first, each with the last day it is supported (UTC).
 *
 * BSI supports a release for 24 months, as Qlik does (issue #1089). After that day a run against it
 * works as before, with a warning. **The date decides that warning and nothing else.** What
 * `--sense-version` accepts is the list of labels, whatever the clock says: a release stops being
 * accepted when its row is taken out, which is a breaking change.
 *
 * To add a release: a row here, with the end of support from Qlik's lifecycle table for "Qlik Sense
 * Enterprise on Windows" on community.qlik.com, or 24 months after the initial release when the
 * table doesn't have it yet. Then its selectors in the map below, and its build number in
 * `qseow-sense-release.js`, or the server's answer is not recognised.
 *
 * Rows without a remark have their date from Qlik's table.
 */
export const QSEOW_SENSE_SUPPORT_ENDS = Object.freeze({
    // The last of them, August 2022: 24 months after its release on 2022-08-23.
    [OLDEST_QSEOW_SENSE_VERSION]: '2024-08-23',
    '2022-Nov': '2024-11-08',
    '2023-Feb': '2025-02-16',
    '2023-May': '2025-05-16',
    '2023-Aug': '2025-08-29',
    '2023-Nov': '2025-11-14',
    '2024-Feb': '2026-02-13',
    '2024-May': '2026-05-14',
    '2024-Nov': '2026-11-26',
    '2025-May': '2027-05-07',
    '2025-Nov': '2027-11-05',
    '2026-May': '2028-05-19',
    // 24 months after its release on 2026-11-17. Not seen in Qlik's table yet.
    '2026-Nov': '2028-11-17',
});

/** Sense release labels accepted by the QSEoW thumbnail command, oldest first. */
export const QSEOW_SENSE_VERSIONS = Object.freeze(Object.keys(QSEOW_SENSE_SUPPORT_ENDS));

/**
 * The value of `--sense-version` that means "ask the server", and its default. Not in the list
 * above: it is no release and has no selectors. `qseow-sense-release.js` turns it into one.
 */
export const AUTO_QSEOW_SENSE_VERSION = 'auto';

/**
 * The release a run is made for when nobody named one and the server could not be asked: the newest
 * one in the list.
 */
export const DEFAULT_QSEOW_SENSE_VERSION = '2026-Nov';

const HUB_USER_PAGE_BUTTON_PRE_2022_NOV = 'xpath/.//*[@id="hub-sidebar"]/div[1]/div[1]/div/div/div';
const HUB_USER_PAGE_BUTTON_2022_NOV =
    'xpath/.//*[@id="q-hub-toolbar"]/header/div/div[5]/div/div/div/button';
const HUB_USER_PAGE_BUTTON_2023_FEB =
    'xpath/.//*[@id="q-hub-toolbar"]/header/div/div[5]/div/div/div/button/span/span';
const HUB_USER_PAGE_BUTTON_MODERN =
    'xpath/.//*[@id="q-hub-toolbar"]/div[2]/div[5]/div/div/div/button/span/span';

const HUB_LOGOUT_BUTTON_PRE_2022_NOV =
    'xpath/.//*[@id="q-hub-user-popover-override"]/ng-transclude/div[2]/button';
const HUB_LOGOUT_BUTTON_2022_NOV =
    'xpath/.//*[@id="q-hub-menu-override"]/ng-transclude/ul/li[6]/span[2]';
const HUB_LOGOUT_BUTTON_2023_FEB =
    'xpath/.//*[@id="q-hub-menu-override"]/ng-transclude/ul/li[5]/span[2]';
const HUB_LOGOUT_BUTTON_2023_MAY =
    'xpath/.//*[@id="q-hub-menu-override"]/ng-transclude/ul/li[6]/span[2]';
const HUB_LOGOUT_BUTTON_2025_MAY =
    'xpath/.//*[@id="q-hub-menu-override"]/ng-transclude/ul/li[4]/span[2]';
const HUB_LOGOUT_BUTTON_2025_NOV =
    'xpath/.//*[@id="q-hub-menu-override"]/ng-transclude/ul/li[5]/span[2]';

const HUB_SELECTORS_BY_SENSE_VERSION = Object.freeze({
    'pre-2022-Nov': {
        userMenuButton: HUB_USER_PAGE_BUTTON_PRE_2022_NOV,
        legacyLogoutButton: HUB_LOGOUT_BUTTON_PRE_2022_NOV,
    },
    '2022-Nov': {
        userMenuButton: HUB_USER_PAGE_BUTTON_2022_NOV,
        legacyLogoutButton: HUB_LOGOUT_BUTTON_2022_NOV,
    },
    '2023-Feb': {
        userMenuButton: HUB_USER_PAGE_BUTTON_2023_FEB,
        legacyLogoutButton: HUB_LOGOUT_BUTTON_2023_FEB,
    },
    '2023-May': {
        userMenuButton: HUB_USER_PAGE_BUTTON_MODERN,
        legacyLogoutButton: HUB_LOGOUT_BUTTON_2023_MAY,
    },
    '2023-Aug': {
        userMenuButton: HUB_USER_PAGE_BUTTON_MODERN,
        legacyLogoutButton: HUB_LOGOUT_BUTTON_2023_MAY,
    },
    '2023-Nov': {
        userMenuButton: HUB_USER_PAGE_BUTTON_MODERN,
        legacyLogoutButton: HUB_LOGOUT_BUTTON_2023_MAY,
    },
    '2024-Feb': {
        userMenuButton: HUB_USER_PAGE_BUTTON_MODERN,
        legacyLogoutButton: HUB_LOGOUT_BUTTON_2023_MAY,
    },
    '2024-May': {
        userMenuButton: HUB_USER_PAGE_BUTTON_MODERN,
        legacyLogoutButton: HUB_LOGOUT_BUTTON_2023_MAY,
    },
    '2024-Nov': {
        userMenuButton: HUB_USER_PAGE_BUTTON_MODERN,
        legacyLogoutButton: HUB_LOGOUT_BUTTON_2023_MAY,
    },
    '2025-May': {
        userMenuButton: HUB_USER_PAGE_BUTTON_MODERN,
        legacyLogoutButton: HUB_LOGOUT_BUTTON_2025_MAY,
    },
    '2025-Nov': {
        userMenuButton: HUB_USER_PAGE_BUTTON_MODERN,
        legacyLogoutButton: HUB_LOGOUT_BUTTON_2025_NOV,
    },
    '2026-May': {
        userMenuButton: HUB_USER_PAGE_BUTTON_MODERN,
        // The 2026-May server verified for #883 has the same four-item menu as 2025-May.
        legacyLogoutButton: HUB_LOGOUT_BUTTON_2025_MAY,
    },
    '2026-Nov': {
        userMenuButton: HUB_USER_PAGE_BUTTON_MODERN,
        // Read in the hub of a 2026-Nov server for #1088: the same four items as 2026-May.
        legacyLogoutButton: HUB_LOGOUT_BUTTON_2025_MAY,
    },
});

/**
 * Returns the hub selectors for a QSEoW Sense release.
 *
 * @param {string} senseVersion - Qlik Sense release label.
 *
 * @returns {{userMenuButton: string, legacyLogoutButton: string}|undefined} Hub selectors, or
 *     `undefined` for an unsupported release.
 */
export const getQseowHubSelectors = (senseVersion) => HUB_SELECTORS_BY_SENSE_VERSION[senseVersion];
