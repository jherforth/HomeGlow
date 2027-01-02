// client/src/app.jsx
import React, { useState, useEffect, useMemo, useCallback, useRef, lazy, Suspense } from 'react';
import { Box, Button, Dialog, DialogContent, Typography, ThemeProvider, createTheme } from '@mui/material';

import axios from 'axios';
import { useTranslation } from 'react-i18next';
import PluginWidgetWrapper from './components/PluginWidgetWrapper.jsx';
import WidgetContainer from './components/WidgetContainer.jsx';
import MirrorView from './components/MirrorView.jsx';
import MirrorBanner from './components/MirrorBanner.jsx';
import MobileDashboard from './components/MobileDashboard.jsx';
import TabBar from './components/TabBar.jsx';
import ScreensaverCountdown from './components/ScreensaverCountdown.jsx';
import UpdateIndicator from './components/UpdateIndicator.jsx';
import { API_BASE_URL } from './utils/apiConfig.js';
import { migrateLegacyPluginStorage } from './utils/pluginLocalStore.js';
import { pluginGridSize } from './utils/pluginGridSize.js';
import { getDeviceApiBase, getLocalDeviceName, setMirrorTarget as setSessionMirrorTarget, getMirrorTarget } from './utils/deviceName.js';
import { getMirrorAdminBannerTarget } from './utils/mirrorAdmin.js';
import { requestMirrorReload, checkMirrorReload } from './utils/mirrorReload.js';
import { parseMirrorHash, buildMirrorHash, createViewportReporter } from './utils/mirrorMode.js';
import { fetchPinRemembered, shouldPromptForPin } from './utils/adminPinDevice.js';
import { refreshSubscription } from './utils/pushNotifications.js';
import { syncCalendarsThenReload } from './utils/refreshPage.js';
import { unlockAudio } from './utils/choreSound.js';
import useChoreSoundScheduler from './hooks/useChoreSoundScheduler.js';
import useFetchTabs from './hooks/useFetchTabs.js';
import useIsMobile from './hooks/useIsMobile.js';
import useScreenActivity from './hooks/useScreenActivity.js';
import {
  ACTIVITY_EVENTS,
  createDockIdleTimer,
  dockHideTimeoutMs,
  wantsActivityListeners,
} from './utils/dockIdleHide.js';
import { createDialogWatcher } from './utils/dialogVisibility.js';
import {
  BLOCK_PINCH_TOUCH_ACTION,
  attachTwoFingerSwipe,
  swipeTargetTab,
} from './utils/twoFingerSwipe.js';
import {
  hexToRgbTriplet,
  readLocalScreensaverSettings,
  parseVacationModeSetting,
  isVacationModeActiveToday,
} from './utils/interfaceSettings.js';
import {
  APPEARANCE_SETTING_KEY,
  LEGACY_MIGRATED_KEY,
  activeTemporaryTheme,
  dockToggleAction,
  isAutoAvailable,
  legacyLocalAppearance,
  normalizeDeviceAppearance,
  overridesFrom,
  readAppearanceCache,
  resolveAppearance,
  writeAppearanceCache,
} from './utils/appearance.js';
import {
  applyThemeTokens,
  loadThemeFonts,
  muiThemeOptions,
  resolveTheme,
  themeDisplayMode,
  themeTokens,
} from './utils/themes.js';
import { personalizationTokens } from './utils/personalize.js';
import SaveLayoutButton from './components/SaveLayoutButton.jsx';
import { setHouseholdChangesMode, subscribeHouseholdChanges } from './utils/householdChanges.js';
import { updateDisplayDimming, setDimmingPaused, setDimmingHold } from './utils/displayDim.js';
import useDisplayModes from './hooks/useDisplayModes.js';
import ModeBadge from './components/ModeBadge.jsx';
import useCarryToTab, { dockTargetFrom } from './hooks/useCarryToTab.jsx';
import useTakeovers from './hooks/useTakeovers.js';
import { popoverPlace } from './utils/takeovers.js';
import TakeoverLayer from './components/TakeoverLayer.jsx';
import i18n from 'i18next';
import { applyHouseholdPoints, POINTS_NAME_SETTING, POINTS_ICON_SETTING } from './utils/points.js';
import StackWidget from './components/StackWidget.jsx';
import useStackStates from './hooks/useStackStates.js';
import { WIDGET_STACKS_KEY, attentionWidget, isStackName, normalizeStacks, stackIdOf, stackInMode, stackName, stackWith } from './utils/widgetStacks.js';
import { dropNotice, emptyNotices, pushUndo, showMessage, shownNotice } from './utils/undoNotices.js';
import { MODE_DIM_LEVEL } from './utils/displayModes.js';
import { firstOpenSpot, unstackSpots } from './utils/gridPlacement.js';
import { getServerTimezoneSync } from './utils/timezone.js';
import { THEME_TOKENS_APPLIED_EVENT } from './utils/pluginThemeBridge.js';
import { loadInstalledThemes, useThemeRegistry } from './utils/installedThemes.js';
import { useWeatherCondition, useWeatherScenePreview } from './utils/useWeatherCondition.js';
import { pickWeatherScene } from './utils/weatherScenes.js';
import { ThemeContext } from './themes/engine/ThemeContext.js';
import ThemeAmbience from './themes/engine/ThemeAmbience.jsx';
import CelebrationHost from './components/CelebrationHost.jsx';
import { normalizeWidgetSettings, BASE_WIDGET_SETTINGS } from './utils/widgetSettings.js';
import { buildMobileWidgetList } from './utils/mobileWidgets.js';
import { CORE_CONTROLS, resolveHiddenControls } from './utils/displayControls.js';
import { parseAdminHash, clearAdminHash, setAdminHash } from './utils/adminNavigation.js';
import WidgetRemoveUndo from './components/WidgetRemoveUndo.jsx';
import { EXPAND_PLUGIN_EVENT } from './utils/pluginAccordion.js';
import './index.css';

const loadPinModal = () => import('./components/PinModal.jsx');
const loadAdminPanel = () => import('./components/AdminPanel.jsx');
const loadCalendarWidget = () => import('./components/CalendarWidget.jsx');
const loadPhotoWidget = () => import('./components/PhotoWidget.jsx');
const loadWeatherWidget = () => import('./components/WeatherWidget.jsx');
const loadChoreWidget = () => import('./components/ChoreWidget.jsx');
const loadTabIconModal = () => import('./components/TabIconModal.jsx');
const loadScreenSaver = () => import('./components/ScreenSaver.jsx');
const loadVacationScreensaver = () => import('./components/VacationScreensaver.jsx');

const MAX_IDLE_WARM_IMPORTS = 3;
const WIDGETS_LOCKED_STORAGE_KEY = 'widgetsLocked';
// The displayed theme, cached so a reload paints it before the settings load.
const THEME_STORAGE_KEY = 'theme';

const shouldSkipWarmupForConnection = () => {
  if (typeof navigator === 'undefined') return false;
  const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (!connection) return false;

  if (connection.saveData) return true;

  const effectiveType = connection.effectiveType;
  if (effectiveType === 'slow-2g' || effectiveType === '2g') return true;

  if (typeof connection.downlink === 'number' && connection.downlink > 0 && connection.downlink < 1.2) {
    return true;
  }

  return false;
};

const scheduleIdleWarmup = (work) => {
  if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
    const idleId = window.requestIdleCallback(work, { timeout: 1500 });
    return () => window.cancelIdleCallback(idleId);
  }

  const timeoutId = setTimeout(work, 400);
  return () => clearTimeout(timeoutId);
};

const PinModal = lazy(loadPinModal);
const AdminPanel = lazy(loadAdminPanel);
const CalendarWidget = lazy(loadCalendarWidget);
const PhotoWidget = lazy(loadPhotoWidget);
const WeatherWidget = lazy(loadWeatherWidget);
const ChoreWidget = lazy(loadChoreWidget);
const TabIconModal = lazy(loadTabIconModal);
const ScreenSaver = lazy(loadScreenSaver);
const VacationScreensaver = lazy(loadVacationScreensaver);

// region #98 - expected to get removed in the future (localStorage migration bridge)
const DEVICE_SETTINGS_UPDATED_EVENT = 'homeglow:device-settings-updated';
const INTERFACE_SETTINGS_UPDATED_EVENT = 'homeglow:interface-settings-updated';
const DEVICE_SETTINGS_MIGRATION_KEY_PATTERN = /^(enabledWidgets|widgetSettings|pluginSettings|weatherZipCode|weatherTempUnit)$/;

const isAllowedDeviceSettingsMigrationKey = (key) => DEVICE_SETTINGS_MIGRATION_KEY_PATTERN.test(key);
// endRegion #98

const DEFAULT_WIDGET_SETTINGS = {
  ...BASE_WIDGET_SETTINGS,
  lightGradientStart: '#00ddeb',
  lightGradientEnd: '#ff6b6b',
  darkGradientStart: '#2e2767',
  darkGradientEnd: '#620808',
  lightButtonGradientStart: '#00ddeb',
  lightButtonGradientEnd: '#ff6b6b',
  darkButtonGradientStart: '#2e2767',
  darkButtonGradientEnd: '#620808',
};

const CORE_CONTROL_IDS = CORE_CONTROLS.map((control) => control.id);

// Backoff for the admin-PIN existence check. Four attempts over ~6s: long enough
// to ride out a server still coming up behind a kiosk that boots with it, short
// enough that nothing waits on it.
const ADMIN_PIN_EXISTS_RETRY_DELAYS_MS = [500, 1500, 4000];

// How long to wait before starting that ladder over, while the answer is still
// unknown. Minutes, not seconds: the ladder already covers the fast case, so
// anything still unresolved is an outage measured in minutes, and polling it
// quickly would only add load to a server that is evidently already struggling.
// The poll exists because the cost of an unresolved answer does not expire (see
// the recovery effect), and it stops the moment one lands.
const ADMIN_PIN_EXISTS_RECOVERY_INTERVAL_MS = 5 * 60 * 1000;

// How often every display rereads the household settings, so a change made on
// another display (vacation, appearance) arrives without a reload.
const HOUSEHOLD_SETTINGS_REFRESH_MS = 5 * 60 * 1000;
// Moving, removing and putting back widgets: a server that hangs gets a
// "didn't work" notice and a fresh look at the tabs, rather than nothing.
const WRITE_TIMEOUT_MS = 20 * 1000;
// Taps on Undo this soon after a notice comes up are ignored (a double tap).
const UNDO_TAP_GUARD_MS = 600;
// A Stack repair that failed is tried again after this long.
const STACK_REPAIR_RETRY_MS = 60 * 1000;

/**
 * Control Limits ids are namespaced in storage (`plugin:<pluginId>:<control>`)
 * so two plugins cannot collide. A plugin only ever knows its own unprefixed
 * ids, so the namespace is stripped here: it is core's storage concern and must
 * not leak into every plugin author's widget.
 */
const unprefixedHiddenControlsFor = (hiddenControls, pluginId) => {
  if (!pluginId || !Array.isArray(hiddenControls)) return [];
  const prefix = `plugin:${pluginId}:`;
  return hiddenControls
    .filter((id) => id.startsWith(prefix))
    .map((id) => id.slice(prefix.length));
};

const readLocalTheme = () => {
  const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
  return savedTheme === 'dark' ? 'dark' : 'light';
};

const readLocalWidgetsLocked = () => {
  const saved = localStorage.getItem(WIDGETS_LOCKED_STORAGE_KEY);
  if (saved === null) {
    return true;
  }

  try {
    const parsed = JSON.parse(saved);
    return typeof parsed === 'boolean' ? parsed : true;
  } catch {
    return true;
  }
};

const WidgetLoadingFallback = ({ label }) => (
  <Box
    sx={{
      height: '100%',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      p: 2,
    }}
  >
    <Typography variant="body2" sx={{ color: 'var(--text-secondary)' }}>
      Loading {label}...
    </Typography>
  </Box>
);

// Buttons in sentence case, like the rest of HomeGlow's text. A theme that
// sets headingTransform still gets its own: its button options win.
const withSentenceCaseButtons = (options) => ({
  ...options,
  typography: { ...options.typography, button: { textTransform: 'none', ...options.typography?.button } },
});

const App = () => {
  const { t } = useTranslation('common');
  // Remote-control mirror mode: the device being mirrored, or null. The
  // state setter is named ...State to avoid colliding with the session
  // override setter from deviceName.js.
  //
  // Mirror entry is gated (see requestMirrorEntry below), so the state
  // starts empty even for a mirror URL: the mount effect runs the gate,
  // and only a passing entry sets the target. Nothing mirror-scoped loads
  // before the gate passes, so a typed or bookmarked mirror URL can never
  // render — let alone edit — the target first and ask later.
  const [mirrorTarget, setMirrorTargetState] = useState(null);
  const [mirrorAdmin, setMirrorAdmin] = useState(false);
  // A mirror entry waiting on the PIN prompt (device name), or a mirror URL
  // naming a device that does not exist. Both render instead of entering
  // the mirror; neither ever sets mirrorTarget.
  const [mirrorPinPending, setMirrorPinPending] = useState(null);
  const [mirrorNotFound, setMirrorNotFound] = useState(null);
  // Ref mirror of mirrorTarget for the gate callback, which must stay
  // stable across renders (the mount/hashchange effect depends on it).
  const mirrorTargetRef = useRef(null);
  if (mirrorTargetRef.current !== mirrorTarget) mirrorTargetRef.current = mirrorTarget;
  // Sync the session device override BEFORE anything derives an API URL
  // from getDeviceApiBase: while mirroring, every device-scoped call in
  // this render (settings, tabs, assignments, layout saves) addresses the
  // target. Idempotent — the module var is only written when it differs.
  // It is never written to localStorage (see deviceName.js).
  if (getMirrorTarget() !== mirrorTarget) setSessionMirrorTarget(mirrorTarget);
  const API_DEVICE_URL = getDeviceApiBase(API_BASE_URL);
  // The device this session means at the moment of the call: mirror mode can
  // change it between a render and an awaited write (see fetchWidgetAssignments).
  const deviceApi = () => getDeviceApiBase(API_BASE_URL);
  const isMobile = useIsMobile();
  const [theme, setTheme] = useState(readLocalTheme);
  // Rendered until both the household and this display's settings have loaded.
  const [appearanceCache] = useState(() => readAppearanceCache(localStorage));
  const [householdSettingsLoaded, setHouseholdSettingsLoaded] = useState(false);
  const [widgetsLocked, setWidgetsLocked] = useState(readLocalWidgetsLocked);
  const [screensaverActive, setScreensaverActive] = useState(false);
  const [screensaverSettings, setScreensaverSettings] = useState(readLocalScreensaverSettings);
  const inactivityTimerRef = useRef(null);
  const lastActivityRef = useRef(Date.now());
  const [widgetSettings, setWidgetSettings] = useState({ ...DEFAULT_WIDGET_SETTINGS });
  const [pluginSettings, setPluginSettings] = useState({});
  const [showAdminPanel, setShowAdminPanel] = useState(false);
  // The banner above the Admin panel: the mirror target's name exactly
  // when Admin is open while mirroring, else null (see mirrorAdmin.js —
  // it must live outside AdminShell so it shows on the top-level list).
  const mirrorAdminBannerTarget = getMirrorAdminBannerTarget({ showAdminPanel, mirrorTarget });
  // Household settings the dashboard reads directly (chore sound preferences).
  // Credentials are no longer among them — GET /api/settings redacts secrets,
  // and weather is fetched server-side.
  const [householdSettings, setHouseholdSettings] = useState({});
  // What chore points are called (issue #392) follows the household, so a
  // rename in one display's Admin Panel reaches the others at their next poll.
  const householdPointsName = householdSettings[POINTS_NAME_SETTING];
  const householdPointsIcon = householdSettings[POINTS_ICON_SETTING];
  useEffect(() => {
    if (!householdSettingsLoaded) return;
    applyHouseholdPoints(i18n, {
      [POINTS_NAME_SETTING]: householdPointsName,
      [POINTS_ICON_SETTING]: householdPointsIcon,
    });
  }, [householdSettingsLoaded, householdPointsName, householdPointsIcon]);
  // Vacation is a household setting every display follows (issue #230): the
  // vacation screensaver and, with muteSounds, silent chore chimes.
  const vacationModeSettings = useMemo(
    () => parseVacationModeSetting(householdSettings.vacation_mode),
    [householdSettings.vacation_mode],
  );
  // Range-aware (issue #121 v2): with dates set, vacation activates/expires on
  // its own; recomputed each render, which the kiosk's periodic refreshes keep
  // current across midnight.
  const vacationActiveToday = isVacationModeActiveToday(vacationModeSettings);
  // The raw device settings blob, kept alongside the hydrated view above:
  // Control Limits reads keys this component does not otherwise model
  // (`controlLimits`, `adminPinRemembered`), and resolveHiddenControls wants the
  // blob as stored, not a projection of it.
  const [rawDeviceSettings, setRawDeviceSettings] = useState(null);
  // null = the PIN check has not landed. Passed into displayControls as
  // `undefined`, never `false`: `false` states that no PIN exists, which makes a
  // remembered display stop being exempt. See isDisplayUnlocked.
  const [adminPinExists, setAdminPinExists] = useState(null);
  // Serializes runs of the PIN check. It is started from bootstrap, from every
  // device-settings-updated event and from the recovery poll, so a run sitting
  // in its backoff and a freshly started one can be in flight together; without
  // a token the older one can land last and publish the staler answer. Matches
  // how ControlsOnDisplay's loadLimits guards the same pattern.
  const adminPinExistsTokenRef = useRef(0);
  const [installedPlugins, setInstalledPlugins] = useState([]);
  const [activeTab, setActiveTab] = useState(1);
  const { tabs, setTabs, fetchTabs } = useFetchTabs(API_DEVICE_URL);
  const [widgetAssignments, setWidgetAssignments] = useState({});
  const [showTabIconModal, setShowTabIconModal] = useState(false);
  const [deviceSettingsLoaded, setDeviceSettingsLoaded] = useState(false);
  const [isFirstRunClient, setIsFirstRunClient] = useState(false);
  const [choreSoundDeviceEnabled, setChoreSoundDeviceEnabled] = useState(true);
  const [demoStatus, setDemoStatus] = useState({ demo: false, resetHours: null });
  const [demoHintDismissed, setDemoHintDismissed] = useState(
    () => typeof localStorage !== 'undefined' && localStorage.getItem('homeglow_demo_hint_dismissed') === '1'
  );

  // Appearance: the household's default, then this display's overrides (see
  // utils/appearance.js). Keyed on the stored values so an unchanged setting
  // keeps its identity and the effects below do not re-run on every render.
  const householdAppearance = householdSettings[APPEARANCE_SETTING_KEY];
  const deviceAppearance = rawDeviceSettings?.appearance;
  const appearanceTemp = rawDeviceSettings?.appearanceTemp ?? null;
  const appearanceReady = householdSettingsLoaded && deviceSettingsLoaded;
  const householdAppearanceKey = JSON.stringify(householdAppearance ?? null);
  const deviceAppearanceKey = JSON.stringify(deviceAppearance ?? null);
  const appearance = useMemo(
    () => (appearanceReady ? resolveAppearance(householdAppearance, deviceAppearance) : appearanceCache),
    [appearanceReady, householdAppearanceKey, deviceAppearanceKey, appearanceCache],
  );
  const themeMode = appearance.mode;
  const interfaceColors = appearance.colors;
  const autoDarkModeSettings = appearance.autoDark;

  // The theme package. A theme that only supports some modes shows its own
  // (a dark-only one, say), and a theme with its own colors uses them in
  // place of the household's interface colors, including for plugins.
  const themeRegistry = useThemeRegistry();
  useEffect(() => { loadInstalledThemes(); }, []);

  // A phone's browser can replace its push subscription by itself; hand the
  // server the current one (utils/pushNotifications.js). Quiet: it never asks.
  // Always this browser's own name — a push subscription belongs to the
  // physical browser, and registering it under a mirror target would send
  // the wall's notifications to this phone (and vice versa).
  useEffect(() => {
    refreshSubscription(getLocalDeviceName()).catch(() => {});
  }, []);
  // Report this display's viewport size for mirror mode: a mirror renders
  // at the target's reported size. Always this browser's own name — a
  // mirror must never overwrite the target's record with the phone's size.
  // Debounced and on-change only, fire-and-forget, and the route never
  // bumps, so this cannot set off a refetch loop.
  const viewportReporterRef = useRef(null);
  if (viewportReporterRef.current === null) {
    viewportReporterRef.current = createViewportReporter((size) => {
      axios.post(`${API_BASE_URL}/api/devices/${encodeURIComponent(getLocalDeviceName())}/viewport`, size).catch(() => {});
    });
  }
  useEffect(() => {
    const reporter = viewportReporterRef.current;
    const report = () => reporter.report({
      width: window.innerWidth,
      height: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio || 1,
    });
    report();
    window.addEventListener('resize', report);
    return () => {
      window.removeEventListener('resize', report);
      reporter.cancel();
    };
  }, []);
  // A theme installed since this display loaded its list: read it again.
  const themeKnown = themeRegistry.themes.some((entry) => entry.id === appearance.theme);
  useEffect(() => {
    if (!themeKnown) loadInstalledThemes();
  }, [themeKnown, appearance.theme]);
  const baseTheme = useMemo(
    () => resolveTheme(appearance.theme, themeRegistry.themes, themeRegistry.assets),
    [appearance.theme, themeRegistry],
  );
  // A theme with weather scenes (#247) shows the scene for the weather
  // outside, or one previewed from Admin. Night is the scene's dark look.
  const weatherCondition = useWeatherCondition({
    enabled: !!baseTheme.weather,
    lat: appearance.autoDark?.lat,
    lon: appearance.autoDark?.lon,
  });
  const previewScene = useWeatherScenePreview();
  const weatherScene = baseTheme.weather ? (previewScene || pickWeatherScene(baseTheme.weather, weatherCondition)) : null;
  const activeTheme = useMemo(
    () => (weatherScene ? resolveTheme(appearance.theme, themeRegistry.themes, themeRegistry.assets, { scene: weatherScene }) : baseTheme),
    [baseTheme, weatherScene, appearance.theme, themeRegistry],
  );
  const displayTheme = themeDisplayMode(activeTheme, theme);
  const themeColors = useMemo(
    () => (activeTheme.colors ? { ...interfaceColors, ...activeTheme.colors } : interfaceColors),
    [activeTheme, interfaceColors],
  );
  // Always a provider, so switching between Classic and a themed look never
  // changes the tree's shape (which would remount everything, Admin included).
  // Classic gets MUI's default theme, which is what MUI uses with no provider.
  const muiTheme = useMemo(() => createTheme(withSentenceCaseButtons(muiThemeOptions(activeTheme, displayTheme) || {})), [activeTheme, displayTheme]);
  const themeTokenNamesRef = useRef([]);

  const fetchInstalledPlugins = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/api/widgets`);
      const plugins = Array.isArray(response.data) ? response.data : [];
      // Before any plugin frame is drawn: carry the plugins' old localStorage
      // into their own stores, once per display (utils/pluginLocalStore.js).
      migrateLegacyPluginStorage(plugins);
      setInstalledPlugins(plugins);
    } catch {
      setInstalledPlugins([]);
    }
  };

  const applyTheme = useCallback((nextTheme) => {
    setTheme(nextTheme);
    localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
  }, []);

  const hydrateFromDeviceSettings = useCallback((settings) => {
    setRawDeviceSettings(settings || {});

    const widgetSettingsFromServer = normalizeWidgetSettings(settings?.widgetSettings, DEFAULT_WIDGET_SETTINGS);
    const pluginSettingsFromServer = settings?.pluginSettings && typeof settings.pluginSettings === 'object'
      ? settings.pluginSettings
      : {};

    setWidgetSettings(widgetSettingsFromServer);
    setPluginSettings(pluginSettingsFromServer);
    setChoreSoundDeviceEnabled(settings?.choreWidgetSettings?.soundEnabled !== false);

    const hasKnownDeviceSettings = [
      'widgetSettings',
      'pluginSettings',
    ].some((key) => Object.prototype.hasOwnProperty.call(settings || {}, key));

    setIsFirstRunClient(!hasKnownDeviceSettings);
    setDeviceSettingsLoaded(true);
  }, []);

  const fetchDeviceSettings = useCallback(async () => {
    try {
      const response = await axios.get(`${API_DEVICE_URL}/settings`);
      hydrateFromDeviceSettings(response.data || {});
    } catch (error) {
      console.error('Error fetching device settings:', error);
    }
  }, [API_DEVICE_URL, hydrateFromDeviceSettings]);

  // This display's modes (utils/displayModes.js): on a wall display only,
  // once its settings have loaded.
  // This display's Stacks (utils/widgetStacks.js): several widgets in one
  // spot, swiped between.
  const widgetStacks = useMemo(
    () => normalizeStacks(rawDeviceSettings?.[WIDGET_STACKS_KEY]).stacks,
    [rawDeviceSettings]
  );
  const displayModes = useDisplayModes({
    deviceSettings: rawDeviceSettings,
    apiDeviceUrl: API_DEVICE_URL,
    onSaved: hydrateFromDeviceSettings,
    enabled: !isMobile && deviceSettingsLoaded,
  });
  const shownMode = displayModes.shownMode;
  // What the Stacks' "Bring to front when…" rules read in Home Assistant.
  const stackStates = useStackStates({
    apiDeviceUrl: API_DEVICE_URL,
    stacks: widgetStacks,
    enabled: !isMobile && deviceSettingsLoaded,
  });

  const fetchHouseholdSettings = useCallback(async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/api/settings`);
      const next = response.data || {};
      // Polled (below), so keep the same object when nothing changed rather
      // than re-rendering everything that reads it.
      setHouseholdSettings((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
      setHouseholdSettingsLoaded(true);
    } catch (error) {
      console.error('Error fetching household settings:', error);
    }
  }, []);

  // Whether a household admin PIN is configured. Only a clean read may report
  // `false` — claiming "no PIN exists" on the strength of a request that did not
  // answer would make every remembered display drop its exemption and strip a
  // parent's controls. Control Limits is visibility, not access control, so an
  // unreadable check resolves the generous way.
  //
  // Retried because the generous way is not free: while this stays unresolved,
  // every display that remembers the PIN is exempt, which is the household-wide
  // disable that displayControls' `pinExists !== false` guard exists to prevent.
  // displayControls time-boxes that cost by obliging the caller to resolve the
  // value; a single failed request would leave it unresolved forever, so one
  // flaky response must not be the end of it. The ladder is bounded and loud
  // when it runs out, but it is not the last word: the recovery effect below
  // starts it again for as long as the answer stays unknown.
  const fetchAdminPinExists = useCallback(async () => {
    adminPinExistsTokenRef.current += 1;
    const token = adminPinExistsTokenRef.current;
    // A superseded run abandons both its write and its remaining backoff: a
    // newer run owns the answer, and an older one waking up mid-ladder would
    // otherwise overwrite it with a staler read.
    const superseded = () => token !== adminPinExistsTokenRef.current;

    for (let attempt = 0; attempt <= ADMIN_PIN_EXISTS_RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        const response = await axios.get(`${API_BASE_URL}/api/admin-pin/exists`);
        if (superseded()) return;
        setAdminPinExists(response.data?.exists === true);
        return;
      } catch (error) {
        if (superseded()) return;
        const retryDelay = ADMIN_PIN_EXISTS_RETRY_DELAYS_MS[attempt];
        if (retryDelay === undefined) {
          console.error(
            'Admin PIN existence check failed after '
              + `${ADMIN_PIN_EXISTS_RETRY_DELAYS_MS.length + 1} attempts; Control Limits stay `
              + `disabled on displays that remember the PIN, retrying every ${
                ADMIN_PIN_EXISTS_RECOVERY_INTERVAL_MS / 60000} minutes:`,
            error,
          );
          return;
        }
        await new Promise((resolve) => { setTimeout(resolve, retryDelay); });
      }
    }
  }, []);

  // region #98 - expected to get removed in the future (one-time local-to-server settings migration)
  const migrateLocalDeviceSettingsToServer = useCallback(async () => {
    const localPayload = {};

    const parseJsonKey = (key) => {
      if (!isAllowedDeviceSettingsMigrationKey(key)) return null;
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {
        return null;
      }
    };

    const widgetSettingsRaw = parseJsonKey('widgetSettings');
    if (widgetSettingsRaw) {
      const sanitizedWidgetSettings = { ...widgetSettingsRaw };
      if (Object.prototype.hasOwnProperty.call(sanitizedWidgetSettings, 'widgetGallery')) {
        delete sanitizedWidgetSettings.widgetGallery;
      }
      localPayload.widgetSettings = normalizeWidgetSettings(sanitizedWidgetSettings, DEFAULT_WIDGET_SETTINGS);
    }

    const pluginSettingsRaw = parseJsonKey('pluginSettings');
    let mergedPluginSettings = pluginSettingsRaw && typeof pluginSettingsRaw === 'object'
      ? { ...pluginSettingsRaw }
      : null;

    if (isAllowedDeviceSettingsMigrationKey('enabledWidgets')) {
      const enabledWidgetsRaw = localStorage.getItem('enabledWidgets');
      if (enabledWidgetsRaw) {
        try {
          const parsedEnabledWidgets = JSON.parse(enabledWidgetsRaw);
          if (parsedEnabledWidgets && typeof parsedEnabledWidgets === 'object') {
            const nextPluginSettings = mergedPluginSettings ? { ...mergedPluginSettings } : {};
            Object.entries(parsedEnabledWidgets).forEach(([filename, isEnabled]) => {
              if (!nextPluginSettings[filename]) {
                nextPluginSettings[filename] = { enabled: !!isEnabled, transparent: false, refreshInterval: 0 };
              }
            });
            mergedPluginSettings = nextPluginSettings;
          }
        } catch {
          // Ignore malformed local value.
        }
      }
    }

    if (mergedPluginSettings && Object.keys(mergedPluginSettings).length > 0) {
      localPayload.pluginSettings = mergedPluginSettings;
    }

    if (isAllowedDeviceSettingsMigrationKey('weatherZipCode') || isAllowedDeviceSettingsMigrationKey('weatherTempUnit')) {
      const weatherLegacySettings = {};

      if (isAllowedDeviceSettingsMigrationKey('weatherZipCode')) {
        const weatherZipCode = (localStorage.getItem('weatherZipCode') || '').trim();
        if (weatherZipCode) {
          weatherLegacySettings.locationQuery = weatherZipCode;
          weatherLegacySettings.zipCode = weatherZipCode;
        }
      }

      if (isAllowedDeviceSettingsMigrationKey('weatherTempUnit')) {
        const weatherTempUnit = localStorage.getItem('weatherTempUnit');
        if (weatherTempUnit === 'C' || weatherTempUnit === 'F') {
          weatherLegacySettings.tempUnit = weatherTempUnit;
        }
      }

      if (Object.keys(weatherLegacySettings).length > 0) {
        localPayload.weatherLegacySettings = weatherLegacySettings;
      }
    }

    const keysToMigrate = Object.keys(localPayload);
    if (keysToMigrate.length === 0) {
      return;
    }

    try {
      await axios.put(`${API_DEVICE_URL}/settings`, localPayload);

      // Remove only known migrated keys.
      ['enabledWidgets', 'widgetSettings', 'pluginSettings', 'weatherZipCode', 'weatherTempUnit']
        .filter(isAllowedDeviceSettingsMigrationKey)
        .forEach((key) => {
          localStorage.removeItem(key);
        });
    } catch (error) {
      console.error('Error migrating local device settings to server:', error);
    }
  }, [API_DEVICE_URL]);
  // endRegion #98

  // region #98 - expected to get removed in the future (invoke migration bridge during bootstrap)
  // Mirror entry/exit changes the effective device (API_DEVICE_URL), but the
  // previous device's settings, tabs and assignments stay in state until the
  // refetch for the new device resolves. Rendering those stale widgets under
  // the new device's name is wrong on its own — and WidgetContainer's
  // mount-transition save can persist the stale layout onto the new device
  // (proven on :3001: the wall's calendar went 6x4 -> 8x5, the phone's
  // default, after a mirror entry). Clear device-scoped state the moment the
  // effective device changes, so the dashboard renders nothing stale while
  // the new device's data loads. Runs on mount too, where it clears defaults
  // to defaults (a no-op). Household settings are shared and untouched.
  useEffect(() => {
    setWidgetAssignments({});
    setTabs([]);
    setWidgetSettings({ ...DEFAULT_WIDGET_SETTINGS });
    setPluginSettings({});
    setRawDeviceSettings(null);
    setDeviceSettingsLoaded(false);
  }, [API_DEVICE_URL]);

  useEffect(() => {
    const fetchDemoStatus = async () => {
      try {
        const response = await axios.get(`${API_BASE_URL}/api/demo`);
        if (response.data?.demo) setDemoStatus(response.data);
      } catch {
        // Older servers have no /api/demo; treat as non-demo.
      }
    };

    const initialize = async () => {
      // Started, not awaited: it retries on its own schedule and nothing else
      // here depends on the answer, so a slow or failing PIN endpoint must not
      // delay the settings, tabs and plugins this dashboard renders from.
      void fetchAdminPinExists();

      // Never migrate while mirroring: the migration PUTs to the effective
      // device, so on mirror entry it would write this browser's legacy
      // local settings onto the target (and mint the target's row for a
      // bogus name). The effect re-runs on mirror entry/exit because its
      // callbacks change with the effective device, so the guard — not a
      // mount-only skip — is what keeps the target untouched.
      if (!mirrorTarget) await migrateLocalDeviceSettingsToServer();
      await fetchDemoStatus();
      await fetchDeviceSettings();
      await Promise.all([
        fetchTabs(),
        fetchWidgetAssignments(),
        fetchInstalledPlugins(),
      ]);
      await fetchHouseholdSettings();
    };

    void initialize();
  }, [
    fetchDeviceSettings,
    migrateLocalDeviceSettingsToServer,
    fetchHouseholdSettings,
    fetchAdminPinExists,
    mirrorTarget,
  ]);
  // endRegion #98

  // Demo mode: each visitor's browser is a fresh "device", which normally
  // lands on the empty first-run welcome screen. Seed this device with all
  // four core widgets on the Home tab, in a deliberate layout, so the demo
  // is instantly alive and shows what a real household display looks like:
  // calendar (week view — month looks barren without dozens of events)
  // top-left, weather and photos top-right, chores full-width below.
  // Never while mirroring: the seed writes to the effective device, so a
  // mirror of a display with no settings yet would stamp default widgets
  // onto the target.
  useEffect(() => {
    if (mirrorTarget || !demoStatus.demo || !isFirstRunClient || !deviceSettingsLoaded) return;

    const seedDemoDevice = async () => {
      try {
        await axios.patch(`${API_DEVICE_URL}/settings`, {
          widgetSettings: {
            chores: { enabled: true },
            calendar: { enabled: true },
            photos: { enabled: true },
            // The demo's weather is live from Open-Meteo for New York
            // City, chosen by the server — no key or location needed.
            weather: { enabled: true },
          },
        });
        for (const widgetName of ['calendar', 'weather', 'photos', 'chores']) {
          await axios.post(`${API_DEVICE_URL}/widget-assignments`, {
            widget_name: widgetName,
            tabNumber: 1,
          });
        }
        // 12-column layout preset (see comment above). Without saved
        // positions the grid defaults left the calendar half-empty and
        // cards clipped on phones.
        await axios.patch(`${API_DEVICE_URL}/widget-assignments/layout/bulk`, {
          layouts: [
            { widget_name: 'calendar', tabNumber: 1, layout_x: 0, layout_y: 0, layout_w: 8, layout_h: 6 },
            { widget_name: 'weather', tabNumber: 1, layout_x: 8, layout_y: 0, layout_w: 4, layout_h: 3 },
            { widget_name: 'photos', tabNumber: 1, layout_x: 8, layout_y: 3, layout_w: 4, layout_h: 3 },
            { widget_name: 'chores', tabNumber: 1, layout_x: 0, layout_y: 6, layout_w: 12, layout_h: 4 },
          ],
        });
        await axios.patch(`${API_DEVICE_URL}/widget-assignments/layout`, {
          widget_name: 'calendar',
          tabNumber: 1,
          settings: { viewMode: 'week' },
        });
        await fetchDeviceSettings();
        await fetchTabs();
        await fetchWidgetAssignments();
      } catch (error) {
        console.error('Error seeding demo device:', error);
      }
    };

    void seedDemoDevice();
  }, [demoStatus.demo, isFirstRunClient, deviceSettingsLoaded, mirrorTarget]);

  // Mobile first-run (issue #118): a phone's first visit is its own fresh
  // device and would land on the empty welcome screen. Seed it with chores +
  // calendar + weather on the Home tab so the phone is instantly useful; the
  // user can adjust everything in Settings afterward. Demo mode has its own
  // seeding above; the kiosk (≥600px) first-run flow is unchanged.
  // Never while mirroring, for the same reason as the demo seed above:
  // the seed writes to the effective device, which is the target.
  useEffect(() => {
    if (mirrorTarget || !isMobile || demoStatus.demo || !isFirstRunClient || !deviceSettingsLoaded) return;

    const seedMobileDevice = async () => {
      try {
        await axios.patch(`${API_DEVICE_URL}/settings`, {
          widgetSettings: {
            chores: { enabled: true },
            calendar: { enabled: true },
            weather: { enabled: true },
            photos: { enabled: false },
          },
        });
        for (const widgetName of ['chores', 'calendar', 'weather']) {
          await axios.post(`${API_DEVICE_URL}/widget-assignments`, {
            widget_name: widgetName,
            tabNumber: 1,
          });
        }
        await fetchDeviceSettings();
        await fetchTabs();
        await fetchWidgetAssignments();
      } catch (error) {
        console.error('Error seeding mobile device defaults:', error);
      }
    };

    void seedMobileDevice();
  }, [isMobile, demoStatus.demo, isFirstRunClient, deviceSettingsLoaded, mirrorTarget]);

  // Positions the grid just saved, put into the dashboard's copy right away:
  // the grid redraws a tab from this copy when it comes back to it.
  const applySavedLayouts = useCallback((rows) => {
    setWidgetAssignments((current) => {
      let changed = false;
      const next = { ...current };
      rows.forEach((row) => {
        const list = next[row.widget_name];
        if (!Array.isArray(list)) return;
        const index = list.findIndex((item) => item.tabNumber === row.tabNumber);
        if (index < 0) return;
        const item = list[index];
        if (item.layout_x === row.layout_x && item.layout_y === row.layout_y
          && item.layout_w === row.layout_w && item.layout_h === row.layout_h) return;
        const copy = [...list];
        copy[index] = { ...item, layout_x: row.layout_x, layout_y: row.layout_y, layout_w: row.layout_w, layout_h: row.layout_h };
        next[row.widget_name] = copy;
        changed = true;
      });
      return changed ? next : current;
    });
  }, []);

  // NOTE (mirror stale-closure trap): this fetch MUST resolve the device at
  // call time, not close over the render's API_DEVICE_URL. The household-
  // changes subscription below is created once — its effect depends only on
  // fetchHouseholdSettings, a useCallback with [] deps — so the handler it
  // captured on mount keeps calling the mount render's fetch. A browser that
  // mounts on its own device and then enters mirror mode would otherwise
  // refetch its OWN assignments on every bump while mirroring: widgets the
  // phone lacks vanish from the mirror grid, and widgets it shares snap to
  // the phone's saved positions — the mirror resize/move jitter. Reading the
  // session override here makes every refetch, however old the closure,
  // land on the device the session currently means.
  const fetchWidgetAssignments = async () => {
    try {
      const response = await axios.get(`${getDeviceApiBase(API_BASE_URL)}/widget-assignments`);
      const assignments = Array.isArray(response.data) ? response.data : [];

      const groupedAssignments = {};
      assignments.forEach(assignment => {
        if (!groupedAssignments[assignment.widget_name]) {
          groupedAssignments[assignment.widget_name] = [];
        }
        groupedAssignments[assignment.widget_name].push({
          tabNumber: assignment.tab_number,
          layout_x: assignment.layout_x,
          layout_y: assignment.layout_y,
          layout_w: assignment.layout_w,
          layout_h: assignment.layout_h,
          // Shown inside that Stack on this tab (utils/widgetStacks.js).
          inStack: assignment.in_stack || null,
        });
      });

      setWidgetAssignments(groupedAssignments);
    } catch (error) {
      console.error('Error fetching widget assignments:', error);
      setWidgetAssignments({});
    }
  };

  // Sunrise and sunset are computed from coordinates server-side, so auto dark
  // mode no longer needs an OpenWeatherMap key — it works with Home Assistant
  // or with no weather provider configured at all.
  const resolveAutoTheme = useCallback(async () => {
    if (!isAutoAvailable(autoDarkModeSettings)) {
      return null;
    }

    try {
      const response = await axios.get(`${API_BASE_URL}/api/sun`, {
        params: {
          lat: autoDarkModeSettings.lat,
          lon: autoDarkModeSettings.lon,
        },
      });

      const { sunrise, sunset, alwaysUp, alwaysDown } = response?.data || {};

      // Above the polar circles the sun may not cross the horizon at all.
      if (alwaysUp) return 'light';
      if (alwaysDown) return 'dark';

      if (typeof sunrise !== 'number' || typeof sunset !== 'number') {
        return null;
      }

      const nowUnix = Math.floor(Date.now() / 1000);
      return nowUnix >= sunrise && nowUnix < sunset ? 'light' : 'dark';
    } catch (error) {
      console.error('Error resolving auto theme:', error);
      return null;
    }
  }, [autoDarkModeSettings]);

  const applyAutoThemeNow = useCallback(async () => {
    const resolvedTheme = await resolveAutoTheme();
    if (resolvedTheme) {
      applyTheme(resolvedTheme);
    }
  }, [resolveAutoTheme, applyTheme]);

  // One ordered set of custom properties on the root: the interface colors,
  // then the theme's tokens, then personalization. Applying it clears
  // anything the previous set had that this one does not, so switching theme
  // or personalization never leaves a value behind.
  const backgroundKey = JSON.stringify(appearance.background ?? null);
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', displayTheme);

    const accentRgb = hexToRgbTriplet(themeColors.accent);
    const base = {
      '--primary': themeColors.primary,
      '--secondary': themeColors.secondary,
      '--accent': themeColors.accent,
      ...(accentRgb ? { '--accent-rgb': accentRgb } : {}),
      ...themeTokens(activeTheme, displayTheme),
      // Classic's light background is the household's primary color.
      ...(!activeTheme.colors && displayTheme === 'light' ? { '--background': interfaceColors.primary } : {}),
    };
    let names = applyThemeTokens(root, base, themeTokenNamesRef.current);
    // Card opacity scales the frame color the theme resolved to, so read it
    // back once the theme's own tokens are in place.
    const frameBg = getComputedStyle(root).getPropertyValue('--hg-frame-bg').trim();
    const personal = personalizationTokens(appearance, frameBg);
    if (Object.keys(personal).length > 0) {
      names = applyThemeTokens(root, { ...base, ...personal }, names);
    }
    themeTokenNamesRef.current = names;
    // Plugins are told the resolved role tokens, which only now hold.
    window.dispatchEvent(new Event(THEME_TOKENS_APPLIED_EVENT));
  }, [activeTheme, displayTheme, themeColors, interfaceColors.primary, backgroundKey, appearance.cardOpacity]);

  useEffect(() => {
    loadThemeFonts(activeTheme);
  }, [activeTheme]);

  useEffect(() => {
    const handleDeviceSettingsUpdated = () => {
      void fetchDeviceSettings();
      // Control Limits resolve from three inputs, and Admin can change any of
      // them: this display's own limits (device settings), the household default
      // (household settings) and whether a PIN exists at all — removing the PIN
      // re-applies limits to every remembered display. Refetching all three here
      // is what makes a change in Admin take effect on this screen without a
      // reload.
      void fetchHouseholdSettings();
      void fetchAdminPinExists();
    };

    const handleInterfaceSettingsUpdated = () => {
      setScreensaverSettings(readLocalScreensaverSettings());
      // Appearance and vacation are saved to the server by Admin; reload both levels.
      void fetchDeviceSettings();
      void fetchHouseholdSettings();
    };

    window.addEventListener(DEVICE_SETTINGS_UPDATED_EVENT, handleDeviceSettingsUpdated);
    window.addEventListener(INTERFACE_SETTINGS_UPDATED_EVENT, handleInterfaceSettingsUpdated);
    return () => {
      window.removeEventListener(DEVICE_SETTINGS_UPDATED_EVENT, handleDeviceSettingsUpdated);
      window.removeEventListener(INTERFACE_SETTINGS_UPDATED_EVENT, handleInterfaceSettingsUpdated);
    };
  }, [fetchDeviceSettings, fetchHouseholdSettings, fetchAdminPinExists]);

  // Household settings change on other displays too: vacation turned on in the
  // kitchen has to reach the hallway display without a reload (issue #230).
  // A slow poll, not the plugin event stream, which does not reliably reach
  // every install's browser.
  useEffect(() => {
    const intervalId = setInterval(() => {
      void fetchHouseholdSettings();
    }, HOUSEHOLD_SETTINGS_REFRESH_MS);
    return () => clearInterval(intervalId);
  }, [fetchHouseholdSettings]);

  // Within seconds, once the server says household settings changed (issue
  // #325, utils/householdChanges.js): appearance, vacation, control limits.
  // The slow poll above stays as a safety net.
  // Layouts too: a Home Assistant panel resized in the builder is resized on
  // every display (server/routes/haPanels.js).
  useEffect(() => subscribeHouseholdChanges(['settings'], () => {
    void fetchHouseholdSettings();
    void fetchWidgetAssignments();
    // A plugin's permissions switched on or off on another display (issue
    // #402): a microphone turned off must stop here too, not at the next
    // reload. A frame reloads only if its own `allow` changed.
    void fetchInstalledPlugins();
    // Remote refresh: a mirror session that just exited asked a device to
    // reload. The check reads only this browser's own device row, so a
    // mirror controller never reloads itself and a non-target never fires.
    void checkMirrorReload(fetch, API_BASE_URL, getLocalDeviceName()).then((result) => {
      if (result === 'reload') window.location.reload();
    });
  }), [fetchHouseholdSettings]);

  // Remote refresh, page-load seed: a reload command that predates this
  // page is already reflected in the fresh state this page loaded with,
  // so adopt (clear) it without reloading. The immediate second check
  // closes the gap between seeding and the subscription above: anything
  // written in between still fires, and anything written after subscribing
  // fires through the subscription itself.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await checkMirrorReload(fetch, API_BASE_URL, getLocalDeviceName(), { adopt: true });
      if (cancelled) return;
      const result = await checkMirrorReload(fetch, API_BASE_URL, getLocalDeviceName());
      if (!cancelled && result === 'reload') window.location.reload();
    })();
    return () => { cancelled = true; };
  }, []);

  // A wall display checks for changes every 15 seconds; a phone only when
  // it's opened, since nobody watches one sitting in a pocket.
  useEffect(() => {
    setHouseholdChangesMode(isMobile ? 'visible' : 'interval');
  }, [isMobile]);

  // Recovery for a PIN check that never landed.
  //
  // While adminPinExists is unresolved, every display that remembers the PIN is
  // exempt from Control Limits — the household-wide disable isDisplayUnlocked's
  // `pinExists !== false` guard exists to prevent, which is why its contract
  // puts the obligation to resolve the value on this caller. The ladder above
  // covers a server coming up a moment behind its kiosk; it does not cover an
  // API unreachable for the length of a migration after an LXC reboot. Past
  // that, the only other trigger is a device-settings-updated event from this
  // window's own Admin Panel, which nobody opens on a wall display — so the
  // exemption lasted until a human reloaded the page, i.e. indefinitely.
  //
  // A slow poll rather than re-attempting from the focus/visibilitychange
  // handlers the auto-theme effect uses: a kiosk is never backgrounded and
  // never blurred, so those are precisely the events the failing case does not
  // produce, and they are gated on `themeMode === 'auto'` besides. Keyed on
  // adminPinExists, so the first answer tears the interval down — unresolved is
  // the only state in which this polls at all, and nothing here ever asserts
  // `false` from a request that did not answer.
  useEffect(() => {
    if (adminPinExists !== null) {
      return undefined;
    }

    const intervalId = setInterval(() => {
      void fetchAdminPinExists();
    }, ADMIN_PIN_EXISTS_RECOVERY_INTERVAL_MS);

    return () => clearInterval(intervalId);
  }, [adminPinExists, fetchAdminPinExists]);

  useEffect(() => {
    if (themeMode !== 'auto') {
      return;
    }

    let isMounted = true;
    const refresh = async () => {
      const temporaryTheme = activeTemporaryTheme(appearanceTemp, Date.now());
      const resolvedTheme = temporaryTheme || await resolveAutoTheme();
      if (!isMounted || !resolvedTheme) {
        return;
      }
      applyTheme(resolvedTheme);
    };

    void refresh();
    const intervalId = setInterval(() => {
      void refresh();
    }, 15 * 60 * 1000);
    // A temporary theme from the dock ends at the next sunrise or sunset.
    const tempEndsInMs = activeTemporaryTheme(appearanceTemp, Date.now())
      ? appearanceTemp.until - Date.now() + 1000
      : null;
    const tempTimeoutId = tempEndsInMs !== null ? setTimeout(() => { void refresh(); }, tempEndsInMs) : null;

    const handleFocus = () => {
      void refresh();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refresh();
      }
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      isMounted = false;
      clearInterval(intervalId);
      if (tempTimeoutId) clearTimeout(tempTimeoutId);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [themeMode, resolveAutoTheme, applyTheme, appearanceTemp]);

  // A fixed mode is simply shown. Auto without a location keeps whatever is
  // on screen, as before.
  useEffect(() => {
    if (themeMode === 'light' || themeMode === 'dark') {
      applyTheme(themeMode);
    }
  }, [themeMode, applyTheme]);

  useEffect(() => {
    if (appearanceReady) {
      writeAppearanceCache(localStorage, appearance);
    }
  }, [appearanceReady, appearance]);

  // Dimming follows the resolved appearance live: saving in Admin refetches
  // both settings levels (see the interface-settings-updated listener), the
  // appearance memo recomputes, and this applies the new dimming without a
  // reload. The night window is read in the household timezone.
  useEffect(() => {
    if (appearanceReady) updateDisplayDimming(appearance.dimming, getServerTimezoneSync());
  }, [appearanceReady, appearance.dimming]);

  // One-time upload of this browser's pre-cascade appearance as the display's
  // overrides: only the fields that differ from the household, so the display
  // looks exactly as it did. A display that already has overrides keeps them.
  const appearanceUploadStartedRef = useRef(false);
  useEffect(() => {
    if (!appearanceReady || appearanceUploadStartedRef.current) return;
    const local = legacyLocalAppearance(localStorage);
    if (!local) return;
    appearanceUploadStartedRef.current = true;

    void (async () => {
      const existing = normalizeDeviceAppearance(deviceAppearance);
      const next = { ...overridesFrom(local, householdAppearance), ...existing };
      try {
        if (JSON.stringify(next) !== JSON.stringify(existing)) {
          const response = await axios.patch(`${API_DEVICE_URL}/settings`, { appearance: next });
          hydrateFromDeviceSettings(response.data || {});
        }
        // The old keys stay, so rolling back to a pre-cascade build still
        // finds this display's look; the theme marker is set once the
        // theme fields upload.
        if (local.mode !== undefined || local.colors !== undefined || local.autoDark !== undefined) {
          localStorage.setItem(LEGACY_MIGRATED_KEY, '1');
        }
      } catch (error) {
        // Left in place; the next load tries again.
        console.error('Error uploading appearance settings:', error);
      }
    })();
  }, [appearanceReady]);

  useEffect(() => {
    document.documentElement.style.setProperty('--light-gradient-start', widgetSettings.lightGradientStart);
    document.documentElement.style.setProperty('--light-gradient-end', widgetSettings.lightGradientEnd);
    document.documentElement.style.setProperty('--dark-gradient-start', widgetSettings.darkGradientStart);
    document.documentElement.style.setProperty('--dark-gradient-end', widgetSettings.darkGradientEnd);
    document.documentElement.style.setProperty('--light-button-gradient-start', widgetSettings.lightButtonGradientStart);
    document.documentElement.style.setProperty('--light-button-gradient-end', widgetSettings.lightButtonGradientEnd);
    document.documentElement.style.setProperty('--dark-button-gradient-start', widgetSettings.darkButtonGradientStart);
    document.documentElement.style.setProperty('--dark-button-gradient-end', widgetSettings.darkButtonGradientEnd);
    document.documentElement.style.setProperty('--bottom-bar-height', '60px');
  }, [widgetSettings]);

  useEffect(() => {
    if (shouldSkipWarmupForConnection()) return;

    const warmLoaders = [
      !!widgetSettings?.calendar?.enabled && loadCalendarWidget,
      !!widgetSettings?.chores?.enabled && loadChoreWidget,
      !!widgetSettings?.weather?.enabled && loadWeatherWidget,
      !!widgetSettings?.photos?.enabled && loadPhotoWidget,
      !!screensaverSettings?.enabled && (vacationModeSettings?.enabled ? loadVacationScreensaver : loadScreenSaver),
    ]
      .filter(Boolean)
      .slice(0, MAX_IDLE_WARM_IMPORTS);

    if (warmLoaders.length === 0) return;

    return scheduleIdleWarmup(() => {
      warmLoaders.forEach((loadWidget) => {
        void loadWidget();
      });
    });
  }, [
    widgetSettings?.calendar?.enabled,
    widgetSettings?.chores?.enabled,
    widgetSettings?.weather?.enabled,
    widgetSettings?.photos?.enabled,
    screensaverSettings?.enabled,
    vacationModeSettings?.enabled,
  ]);

  const screensaverActiveRef = useRef(false);
  const screensaverSettingsRef = useRef(screensaverSettings);
  const showAdminPanelRef = useRef(showAdminPanel);
  const tabsRef = useRef(tabs);

  useEffect(() => { screensaverSettingsRef.current = screensaverSettings; }, [screensaverSettings]);
  useEffect(() => { showAdminPanelRef.current = showAdminPanel; }, [showAdminPanel]);
  useEffect(() => { tabsRef.current = tabs; }, [tabs]);

  const startInactivityTimer = useCallback(() => {
    if (inactivityTimerRef.current) {
      clearTimeout(inactivityTimerRef.current);
    }

    const settings = screensaverSettingsRef.current;
    if (!settings.enabled || showAdminPanelRef.current) return;

    lastActivityRef.current = Date.now();

    inactivityTimerRef.current = setTimeout(() => {
      screensaverActiveRef.current = true;
      setScreensaverActive(true);
      if (settings.mode === 'tabs' && tabsRef.current.length > 0) {
        document.documentElement.requestFullscreen?.().catch(() => { });
      }
    }, settings.timeout * 60 * 1000);
  }, []);

  // The dock fades out after this display's idle time (issue #77). Never on a
  // phone, where the dock is the navigation, and never while Admin is open.
  const dockHideMs = isMobile ? null : dockHideTimeoutMs(screensaverSettings.dockHideMinutes);
  const [dockHidden, setDockHidden] = useState(false);
  // True from the moment Refresh is tapped until the page reloads, so the
  // dock can show a spinner instead of looking dead while the calendar
  // sync runs (up to 15s). Never reset: the reload always follows.
  const [isRefreshing, setIsRefreshing] = useState(false);
  // A dialog anywhere hides the dock too: the dock sits above MUI dialogs,
  // so a dialog opened from a widget would end up with its bottom buttons
  // under it. Any open dialog hides it, on any screen, and it returns when
  // the last dialog closes (stacked dialogs included — the watcher counts).
  const [dialogOpen, setDialogOpen] = useState(false);
  useEffect(() => {
    const watcher = createDialogWatcher({ onChange: setDialogOpen });
    return () => watcher.dispose();
  }, []);
  // How big the expanded widget is, if any (utils/widgetExpand.js).
  const [expandedWidgetSize, setExpandedWidgetSize] = useState('normal');
  const dockIdleRef = useRef(null);

  useEffect(() => {
    const timer = createDockIdleTimer({ timeoutMs: dockHideMs, onChange: setDockHidden });
    dockIdleRef.current = timer;
    timer.setSuspended(showAdminPanelRef.current);
    return () => {
      timer.dispose();
      dockIdleRef.current = null;
      setDockHidden(false);
    };
  }, [dockHideMs]);

  useEffect(() => {
    dockIdleRef.current?.setSuspended(showAdminPanel);
  }, [showAdminPanel]);

  // Dimming pauses while Admin is open, like the dock idle timer above:
  // Admin must stay readable, and the idle clock restarts from closing.
  useEffect(() => {
    setDimmingPaused(showAdminPanel);
  }, [showAdminPanel]);

  // ---- Display modes (utils/displayModes.js) ----
  const shownModeId = shownMode?.id ?? null;
  const shownModeRef = useRef(shownMode);
  shownModeRef.current = shownMode;
  const modeSettings = displayModes.settings;
  const lastShownModeIdRef = useRef(undefined);

  // When the mode changes: its starting tab (its dimming is below).
  useEffect(() => {
    const previous = lastShownModeIdRef.current;
    lastShownModeIdRef.current = shownModeId;
    if (previous === undefined && shownModeId === null) return;
    const mode = shownModeRef.current;
    if (mode?.startTab && tabsRef.current.some((tab) => tab.number === mode.startTab)) {
      setActiveTab(mode.startTab);
    }
  }, [shownModeId]);

  // A mode can hold the screen dimmed almost to black; a touch still wakes it.
  const modeDims = shownMode?.dim === true;
  useEffect(() => {
    setDimmingHold(modeDims ? MODE_DIM_LEVEL : null);
  }, [modeDims]);

  // Back to the mode's starting tab once nobody has touched the screen for a
  // while, so the wall comes back to what the mode is for.
  useEffect(() => {
    const minutes = modeSettings.returnMinutes;
    const startTab = shownMode?.startTab;
    if (!startTab || !minutes) return undefined;
    const timer = setInterval(() => {
      if (showAdminPanelRef.current || screensaverActiveRef.current) return;
      if (Date.now() - displayModes.lastActivityRef.current < minutes * 60 * 1000) return;
      if (!tabsRef.current.some((tab) => tab.number === startTab)) return;
      setActiveTab((current) => (current === startTab ? current : startTab));
    }, 15 * 1000);
    return () => clearInterval(timer);
  }, [shownMode?.startTab, modeSettings.returnMinutes, displayModes.lastActivityRef]);

  const showModeBadge = !isMobile
    && modeSettings.showLabel
    && modeSettings.modes.length > 0
    && !screensaverActive
    && !showAdminPanel
    && expandedWidgetSize !== 'full';

  // Two fingers swiped sideways change the tab, and pinch zoom can be blocked
  // (utils/twoFingerSwipe.js). This display's choice, never on a phone, which
  // has no tabs. Plugin frames get the same settings from their wrappers.
  const swipeBetweenTabs = !isMobile && screensaverSettings.twoFingerSwipe === true;
  const pinchZoomBlocked = !isMobile && screensaverSettings.blockPinchZoom === true;
  const frameTouch = useMemo(
    () => ({ swipe: swipeBetweenTabs, blockPinchZoom: pinchZoomBlocked }),
    [swipeBetweenTabs, pinchZoomBlocked]
  );

  useEffect(() => {
    if (!swipeBetweenTabs) return undefined;
    return attachTwoFingerSwipe({
      target: window,
      onSwipe: (direction) => {
        setActiveTab((current) => swipeTargetTab(tabsRef.current, current, direction) ?? current);
      },
      // Not while Admin or the screensaver is up, and not in a dialog: a swipe
      // there would change the tab behind it.
      ignore: (event) => showAdminPanelRef.current
        || screensaverActiveRef.current
        || !!event?.target?.closest?.('.MuiModal-root'),
    });
  }, [swipeBetweenTabs]);

  useEffect(() => {
    if (!pinchZoomBlocked) return undefined;
    const style = document.documentElement.style;
    const before = style.touchAction;
    style.touchAction = BLOCK_PINCH_TOUCH_ACTION;
    return () => {
      style.touchAction = before;
    };
  }, [pinchZoomBlocked]);

  // One set of window listeners serves every idle feature: the screensaver
  // and the dock. A kiosk should not carry two sets of mousemove handlers.
  const listenForActivity = wantsActivityListeners({
    isMobile,
    screensaverEnabled: screensaverSettings.enabled,
    dockHideMs,
  });

  useEffect(() => {
    if (!listenForActivity) return undefined;

    const handleActivity = () => {
      dockIdleRef.current?.poke();
      if (!screensaverSettingsRef.current.enabled || screensaverActiveRef.current) return;
      lastActivityRef.current = Date.now();
      startInactivityTimer();
    };

    ACTIVITY_EVENTS.forEach((event) => {
      window.addEventListener(event, handleActivity, { passive: true });
    });
    return () => {
      ACTIVITY_EVENTS.forEach((event) => {
        window.removeEventListener(event, handleActivity);
      });
    };
  }, [listenForActivity, startInactivityTimer]);

  useEffect(() => {
    // The screensaver is a kiosk ambient feature — phones lock themselves, so
    // on mobile the inactivity timers never start (issue #118). It also
    // never starts in mirror mode: the mirror is an active editing session
    // (the phone's own lock handles idle), and the target's screensaver
    // settings must not blank the editor.
    if (!screensaverSettings.enabled || isMobile || mirrorTarget) {
      if (inactivityTimerRef.current) {
        clearTimeout(inactivityTimerRef.current);
      }
      return undefined;
    }

    startInactivityTimer();

    return () => {
      if (inactivityTimerRef.current) {
        clearTimeout(inactivityTimerRef.current);
      }
    };
  }, [screensaverSettings.enabled, screensaverSettings.timeout, startInactivityTimer, isMobile, mirrorTarget]);

  const handleExitScreensaver = useCallback(() => {
    screensaverActiveRef.current = false;
    setScreensaverActive(false);
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => { });
    }
    setTimeout(() => startInactivityTimer(), 500);
  }, [startInactivityTimer]);

  const handleScreensaverTabChange = useCallback((tabNumber) => {
    setActiveTab(tabNumber);
  }, []);

  // "Could someone plausibly be looking at the widgets right now?" Combines
  // the Page Visibility API with app state the browser can't see on its own.
  // In photos-mode the screensaver fully covers the dashboard, so widget
  // refreshes are pure waste; tabs-mode displays the widgets, so they stay
  // active. Future signals (e.g. Home Assistant presence, issue #57) plug in
  // here as additional entries.
  const widgetsActive = useScreenActivity({
    widgetsVisible: !(screensaverActive && screensaverSettings.mode === 'photos'),
  });

  // The dock's mode button. On auto it shows the other theme until the next
  // sunrise or sunset; on a fixed mode it overrides this display, and switching
  // back to the household's mode removes the override (see dockToggleAction).
  const toggleTheme = async () => {
    if (!appearanceReady) return;

    let sun = null;
    if (themeMode === 'auto' && isAutoAvailable(autoDarkModeSettings)) {
      try {
        const response = await axios.get(`${API_BASE_URL}/api/sun`, {
          params: { lat: autoDarkModeSettings.lat, lon: autoDarkModeSettings.lon },
        });
        sun = response.data || null;
      } catch (error) {
        console.error('Error fetching sun times:', error);
      }
    }

    const action = dockToggleAction({
      household: householdAppearance,
      device: deviceAppearance,
      displayedTheme: theme,
      temp: appearanceTemp,
      sun,
      nowMs: Date.now(),
    });

    const overrides = normalizeDeviceAppearance(deviceAppearance);
    let patch = null;
    if (action.type === 'temp') {
      applyTheme(action.theme);
      patch = { appearanceTemp: { theme: action.theme, until: action.until } };
    } else if (action.type === 'clearTemp') {
      patch = { appearanceTemp: null };
      void applyAutoThemeNow();
    } else if (action.type === 'deviceMode') {
      applyTheme(action.mode);
      patch = { appearance: { ...overrides, mode: action.mode } };
    } else if (action.type === 'clearDeviceMode') {
      const { mode: _dropped, ...rest } = overrides;
      patch = { appearance: rest };
    }
    if (!patch) return;

    try {
      const response = await axios.patch(`${API_DEVICE_URL}/settings`, patch);
      hydrateFromDeviceSettings(response.data || {});
    } catch (error) {
      console.error('Error saving display mode:', error);
    }
  };

  const toggleWidgetsLock = () => {
    const newLockState = !widgetsLocked;
    setWidgetsLocked(newLockState);
    localStorage.setItem(WIDGETS_LOCKED_STORAGE_KEY, JSON.stringify(newLockState));
  };

  const toggleAdminPanel = () => {
    if (showAdminPanel) {
      // Closing Admin from mirror-Admin returns to the mirror, not to the
      // phone's dashboard: restore the mirror hash (the hashchange handler
      // below confirms the mirror state) instead of clearing it.
      if (mirrorAdmin && mirrorTarget) {
        setMirrorAdmin(false);
        setShowAdminPanel(false);
        window.location.hash = buildMirrorHash(mirrorTarget);
        return;
      }
      void fetchDeviceSettings();
      clearAdminHash();
    } else if (mirrorTarget) {
      // Opening Admin from the mirror keeps the mirror session alive: Admin
      // device-scoped writes route to the target until the mirror is exited.
      // (Reloading while in Admin-from-mirror loses this flag, and Admin
      // safely reverts to the local device — a documented limitation.)
      setMirrorAdmin(true);
    }
    setShowAdminPanel(!showAdminPanel);
  };

  // Mirror mode exit returns to Admin Devices, never to the phone's
  // dashboard: the mirror was entered from there, and the phone's own
  // dashboard is one more tap away (Admin's close button). Exiting also
  // asks the target to reload once (remote refresh): the command is
  // addressed to the captured target name, never the effective device, so
  // the exiting phone can never command itself, and it is fire-and-
  // forget — a failed request must never block the exit.
  // The exit REPLACES the mirror history entry instead of pushing a new
  // one: a push would leave #/mirror/<target> in the stack, so the browser
  // Back button would pop straight back into mirror mode. Replacing it
  // means Back from the post-exit Admin page goes to the pre-mirror page
  // (the phone's own dashboard), never back into the mirror. replaceState
  // fires no hashchange, which is fine here: the state above is already
  // set directly, and the freshly mounting Admin panel reads the hash.
  const exitMirror = () => {
    const target = mirrorTarget;
    if (target) {
      void requestMirrorReload(fetch, API_BASE_URL, target);
    }
    setMirrorTargetState(null);
    setMirrorAdmin(false);
    setShowAdminPanel(true);
    window.history.replaceState(null, '', '#/admin/displays');
  };

  // Open admin panel if URL hash indicates it (deep link / refresh restore).
  // The AdminPanel component syncs the specific tab/subtab from the hash.
  useEffect(() => {
    const parsed = parseAdminHash();
    if (parsed && !showAdminPanel) {
      setShowAdminPanel(true);
    }
    // Only run on mount — subsequent hash changes are handled by AdminPanel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Mirror mode entry gate: EVERY entry path runs through here — the
  // Devices-row button, a typed URL, a bookmark, a reload — so no path
  // can skip it. Two checks, in this order:
  //
  // 1. PIN, under exactly Admin's rule (shouldPromptForPin): prompt unless
  //    no PIN is configured or THIS browser remembered it (local device
  //    name, never the target's flag). Without this, a browser that never
  //    entered the PIN could open #/mirror/wall and unlock the wall's
  //    layout. Checking the PIN before existence also avoids leaking which
  //    device names exist to an unauthenticated prober.
  // 2. Existence: the named device must already be in GET /api/devices.
  //    Entering a mirror for a name with no row used to create that row
  //    the moment the dashboard wrote anything device-scoped.
  //
  // A failed check never sets mirrorTarget: a pending PIN shows the PIN
  // modal over this browser's own dashboard, and an unknown name shows the
  // not-found dialog. The token drops stale completions when a second
  // entry starts before the first finishes.
  const mirrorGateTokenRef = useRef(0);
  const confirmMirrorTargetExists = useCallback(async (name, token) => {
    try {
      const { data } = await axios.get(`${API_BASE_URL}/api/devices`);
      if (token !== mirrorGateTokenRef.current) return false;
      const names = Array.isArray(data) ? data.map((device) => device.name) : [];
      if (!names.includes(name)) {
        setMirrorPinPending(null);
        setMirrorNotFound(name);
        // The gate dialogs render at App level, so Admin must not stay
        // open above them when entry started from its Devices row.
        setMirrorAdmin(false);
        setShowAdminPanel(false);
        return false;
      }
      return true;
    } catch (error) {
      console.error('Error checking mirror target exists:', error);
      // Fail closed: a device list that cannot be read cannot vouch for
      // the target, so do not enter a mirror that might mint a bogus row.
      if (token !== mirrorGateTokenRef.current) return false;
      setMirrorPinPending(null);
      setMirrorNotFound(name);
      setMirrorAdmin(false);
      setShowAdminPanel(false);
      return false;
    }
  }, []);

  const enterMirrorTarget = useCallback((name) => {
    setMirrorPinPending(null);
    setMirrorNotFound(null);
    setMirrorTargetState(name);
    setMirrorAdmin(false);
    setShowAdminPanel(false);
  }, []);

  const requestMirrorEntry = useCallback(async (name) => {
    // Re-confirming the active mirror (e.g. closing mirror-Admin restores
    // the mirror hash) is not a new entry: it must not re-prompt.
    if (name === mirrorTargetRef.current) {
      setMirrorPinPending(null);
      setMirrorNotFound(null);
      return;
    }
    const token = ++mirrorGateTokenRef.current;
    let pinExists = false;
    try {
      const { data } = await axios.get(`${API_BASE_URL}/api/admin-pin/exists`);
      pinExists = data?.exists === true;
    } catch (error) {
      // Like Admin's gate, an unreachable PIN endpoint must not strand the
      // dashboard: fall through without a prompt.
      console.error('Error checking admin PIN status for mirror entry:', error);
      pinExists = false;
    }
    if (token !== mirrorGateTokenRef.current) return;
    const remembered = pinExists ? await fetchPinRemembered(API_BASE_URL) : false;
    if (token !== mirrorGateTokenRef.current) return;
    if (shouldPromptForPin({ pinExists, remembered })) {
      setMirrorNotFound(null);
      setMirrorPinPending(name);
      // See confirmMirrorTargetExists: the PIN modal renders at App level,
      // so Admin must not stay open above it.
      setMirrorAdmin(false);
      setShowAdminPanel(false);
      return;
    }
    if (!(await confirmMirrorTargetExists(name, token))) return;
    if (token !== mirrorGateTokenRef.current) return;
    enterMirrorTarget(name);
  }, [confirmMirrorTargetExists, enterMirrorTarget]);

  // The PIN modal verifies against the server; only then does the pending
  // entry continue to the existence check. A wrong PIN throws, which the
  // modal shows — it never enters the mirror.
  const handleMirrorPinVerify = async (pin) => {
    const name = mirrorPinPending;
    if (!name) throw new Error('Invalid PIN. Please try again.');
    try {
      const { data } = await axios.post(`${API_BASE_URL}/api/admin-pin/verify`, { pin });
      if (data?.valid !== true) throw new Error('Invalid PIN. Please try again.');
    } catch (error) {
      if (error?.message === 'Invalid PIN. Please try again.') throw error;
      console.error('Error verifying admin PIN for mirror entry:', error);
      throw new Error('Invalid PIN. Please try again.');
    }
    const token = ++mirrorGateTokenRef.current;
    if (await confirmMirrorTargetExists(name, token)) {
      if (token !== mirrorGateTokenRef.current) return;
      enterMirrorTarget(name);
    }
  };

  // Declining the PIN prompt leaves the mirror hash behind: a cancelled
  // entry must not re-prompt on reload, nor leave the URL claiming a
  // mirror that is not running. Drop the hash, stay on this dashboard.
  const cancelMirrorEntry = useCallback(() => {
    mirrorGateTokenRef.current += 1;
    setMirrorPinPending(null);
    setMirrorNotFound(null);
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }, []);

  // Mirror mode entry via the URL hash: the Devices-row button sets
  // #/mirror/<name>, and a typed, bookmarked or reloaded mirror URL lands
  // here on mount. Admin hashes are left alone — AdminPanel owns later
  // admin-hash edits itself — and a manually cleared hash never silently
  // exits a mirror (the banner on screen is the source of truth; exit is
  // explicit, via the banner button).
  useEffect(() => {
    const initial = parseMirrorHash(window.location.hash);
    if (initial !== null) void requestMirrorEntry(initial);
    const handleHashChange = () => {
      const target = parseMirrorHash(window.location.hash);
      if (target !== null) void requestMirrorEntry(target);
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, [requestMirrorEntry]);

  const handlePageRefresh = () => {
    // While the sync runs the dock shows a spinner (TabBar's `refreshing`
    // prop), so nobody taps again assuming the button is dead. The page
    // reloads at the end either way, so this state never needs resetting.
    setIsRefreshing(true);
    void syncCalendarsThenReload({
      post: (url, data, config) => axios.post(url, data, config),
      apiBaseUrl: API_BASE_URL,
      reload: () => window.location.reload(),
    });
  };

  const handleTabChange = (tabNumber) => {
    setActiveTab(tabNumber);
  };

  const handleAddTab = () => {
    setShowTabIconModal(true);
  };

  const handleSaveTab = async (tabData) => {
    try {
      const response = await axios.post(`${API_DEVICE_URL}/tabs`, tabData);
      await fetchTabs();
      setShowTabIconModal(false);
      // A widget dropped on the dock's + goes into the new tab.
      const pending = pendingTabMoveRef.current;
      pendingTabMoveRef.current = null;
      const newTab = Number(response.data?.number);
      if (pending && Number.isInteger(newTab)) {
        if (pending.copy) await duplicateWidgetToTab(pending.name, pending.fromTab, newTab);
        else await moveWidgetToTab(pending.name, pending.fromTab, newTab);
      }
    } catch (error) {
      console.error('Error creating tab:', error);
      alert('Failed to create tab. Please try again.');
    }
  };

  // ---- Moving a dragged widget to another tab (Move/Resize) ----
  // Let go over a tab in the dock and it moves there; hold it over a tab or
  // at the side of the screen and that tab opens with it in hand
  // (hooks/useCarryToTab.jsx). Over +: a new tab is made (the usual new-tab
  // dialog) and the widget moves into it.
  const pendingTabMoveRef = useRef(null);

  // Generous: anywhere near the dock picks the closest tab.
  const dockTargetAt = dockTargetFrom([
    { selector: '[data-dock-tab]', value: (el) => Number(el.getAttribute('data-dock-tab')) },
    { selector: '[data-dock-add]', value: () => 'add' },
  ]);

  // `cell` is where on the tab ({x,y,w,h}), or null for the first open spot.
  // Where `name` goes on `toTab`: `cell` ({x,y,w,h}) when it was let go
  // there, else the first open spot, at the size it had on `fromTab`.
  const spotOnTab = (name, fromTab, toTab, cell) => {
    if (cell) return cell;
    const size = getWidgetLayoutForTab(name, fromTab) || { w: 6, h: 4 };
    return firstOpenSpot({ w: size.w, h: size.h }, takenOnTab(toTab, [name]));
  };

  // A Stack going to another tab takes its widgets' entries along (moved, or
  // copied for a duplicate), still marked as in it: one write on the server,
  // so no display (this one included) ever sees the Stack without them.
  // `merge`: the Stack is already on that tab, so only this side goes.
  const stackTransfer = (name, fromTab, toTab, { copy = false, layout = null, merge = false } = {}) => axios.post(
    `${deviceApi()}/widget-assignments/transfer`,
    { widget_name: name, fromTab, toTab, copy, layout, merge, members: stackFor(name)?.widgets || [] },
    { timeout: WRITE_TIMEOUT_MS },
  );
  const layoutFields = (spot) => ({ layout_x: spot.x, layout_y: spot.y, layout_w: spot.w, layout_h: spot.h });

  // Move a widget to another tab (or within this one, to `cell`). Between tabs
  // it's one write on the server (widget-assignments/transfer): the widget is
  // never left on no tab, and keeps its per-tab settings.
  const moveWidgetToTab = async (name, fromTab, toTab, cell = null) => {
    if (!name || (fromTab === toTab && !cell)) return;
    // Shown in a Stack there already: nothing to move.
    if (fromTab !== toTab && hiddenInStack(name, toTab)) {
      setWidgetNotice({ message: i18n.t('common:widgetMenu.alreadyOn', { tab: tabLabelFor(toTab) }) });
      return;
    }
    try {
      const spot = spotOnTab(name, fromTab, toTab, cell);
      if (fromTab !== toTab && isStackName(name)) {
        await stackTransfer(name, fromTab, toTab, {
          layout: layoutFields(spot),
          merge: isWidgetAssignedToTab(name, toTab),
        });
      } else if (fromTab === toTab || isWidgetAssignedToTab(name, toTab)) {
        // Already there: place it, and take it off the tab it came from.
        await axios.patch(`${deviceApi()}/widget-assignments/layout/bulk`, {
          layouts: [{ widget_name: name, tabNumber: toTab, ...layoutFields(spot) }],
        }, { timeout: WRITE_TIMEOUT_MS });
        if (fromTab !== toTab) {
          await axios.delete(`${deviceApi()}/widget-assignments/${encodeURIComponent(`${fromTab}::${name}`)}`, { timeout: WRITE_TIMEOUT_MS });
        }
      } else {
        await axios.post(`${deviceApi()}/widget-assignments/transfer`, {
          widget_name: name, fromTab, toTab, layout: layoutFields(spot),
        }, { timeout: WRITE_TIMEOUT_MS });
      }
      await fetchWidgetAssignments();
      setActiveTab(toTab);
    } catch (error) {
      console.error('Error moving the widget to another tab:', error);
      setWidgetNotice({ message: i18n.t('common:widgetMenu.moveFailed') });
      await fetchWidgetAssignments();
    }
  };

  // ---- The long-press menu (Move/Resize; components/WidgetLongPressMenu.jsx) ----
  // Also on that tab, at the same size, in its first open spot.
  const duplicateWidgetToTab = async (name, fromTab, toTab) => {
    if (!name || fromTab === toTab || isWidgetAssignedToTab(name, toTab)) return;
    try {
      const layout = layoutFields(spotOnTab(name, fromTab, toTab, null));
      if (isStackName(name)) {
        await stackTransfer(name, fromTab, toTab, { copy: true, layout });
      } else {
        await axios.post(`${deviceApi()}/widget-assignments/transfer`, {
          widget_name: name, fromTab, toTab, copy: true, layout,
        }, { timeout: WRITE_TIMEOUT_MS });
      }
      await fetchWidgetAssignments();
      setActiveTab(toTab);
    } catch (error) {
      console.error('Error duplicating the widget:', error);
      setWidgetNotice({ message: i18n.t('common:widgetMenu.moveFailed') });
      await fetchWidgetAssignments();
    }
  };

  const tabLabelFor = (number) => tabs.find((tab) => tab.number === number)?.label || i18n.t('common:widgetMenu.tabNumber', { number });
  const stackFor = (name) => widgetStacks.find((stack) => stackName(stack.id) === name) || null;
  const menuTitleFor = (name) => {
    if (!name) return '';
    if (isStackName(name)) {
      const stack = stackFor(name);
      return stack?.name || (stack ? stack.widgets.map(stackMemberLabel).join(' · ') : i18n.t('common:widgetMenu.stack'));
    }
    return stackMemberLabel(name);
  };
  // In a Stack that's on some tab: shown there, so not "on no tab".
  const inPlacedStack = (name) => widgetStacks.some((stack) => stack.widgets.includes(name)
    && (widgetAssignments[stackName(stack.id)] || []).length > 0);

  const [removeRequest, setRemoveRequest] = useState(null);
  // Notices at the top (components/WidgetRemoveUndo.jsx): a plain message,
  // and the Undos still waiting (utils/undoNotices.js). Another notice never
  // takes an Undo away: it waits, and shows again once that one has gone.
  const [notices, setNotices] = useState(emptyNotices);
  const setWidgetNotice = useCallback((notice) => {
    setNotices((current) => (notice?.undo ? pushUndo(current, notice) : showMessage(current, notice?.message || null)));
  }, []);
  const widgetNotice = shownNotice(notices);
  // When the notice now showing came up, and whether an Undo is under way:
  // a quick double tap on Undo is one Undo, not that one and the next.
  const noticeShownAtRef = useRef(0);
  const undoBusyRef = useRef(false);
  useEffect(() => { noticeShownAtRef.current = Date.now(); }, [widgetNotice?.key]);

  const enabledSettingsFor = (name) => {
    const isPlugin = name.startsWith('plugin:');
    const key = isPlugin ? name.slice('plugin:'.length) : name;
    const field = isPlugin ? 'pluginSettings' : 'widgetSettings';
    const current = (rawDeviceSettings?.[field] && typeof rawDeviceSettings[field] === 'object')
      ? rawDeviceSettings[field]
      : (isPlugin ? pluginSettings : widgetSettings);
    return { key, field, current };
  };
  const isWidgetEnabled = (name) => {
    const { key, current } = enabledSettingsFor(name);
    return current?.[key]?.enabled !== false;
  };
  const setWidgetEnabled = async (name, enabled) => {
    const { key, field, current } = enabledSettingsFor(name);
    const saved = await axios.patch(`${deviceApi()}/settings`, { [field]: { ...current, [key]: { ...(current[key] || {}), enabled } } });
    hydrateFromDeviceSettings(saved.data || {});
  };

  // Off this tab only. A widget left on no tab (and in no Stack) is turned
  // off, the way Settings shows one that's on no tab. Undo puts it all back.
  const confirmRemoveWidget = async () => {
    const request = removeRequest;
    setRemoveRequest(null);
    if (!request) return;
    // The tab as saved now (settings and Stack marks since the last load), so
    // Undo puts back exactly what was there.
    let tab = tabsRef.current.find((item) => item.number === request.fromTab);
    try {
      const { data } = await axios.get(`${deviceApi()}/tabs`);
      tab = (Array.isArray(data) ? data : []).find((item) => item.number === request.fromTab) || tab;
    } catch { /* the copy loaded earlier */ }
    let map = {};
    try {
      map = (typeof tab?.config_json === 'string' ? JSON.parse(tab.config_json || '{}') : tab?.config_json) || {};
    } catch { /* no per-tab settings */ }
    const name = request.widgetName;
    const entry = { ...(map[name] || {}) };
    if (request.place) {
      Object.assign(entry, { layout_x: request.place.x, layout_y: request.place.y, layout_w: request.place.w, layout_h: request.place.h });
    }
    // A Stack takes the entries of the widgets shown in it here along, so
    // they don't pop back up on their own; Undo puts them all back.
    const stackId = stackIdOf(name);
    const members = stackId
      ? Object.entries(map).filter(([, value]) => value?.in_stack === stackId).map(([member, value]) => ({ name: member, entry: { ...value } }))
      : [];
    let turnOff = !isStackName(name) && (widgetAssignments[name] || []).length <= 1 && !inPlacedStack(name);
    // Off in Settings before this removal: Undo leaves it off.
    const wasOn = isStackName(name) || isWidgetEnabled(name);
    const localEntries = { ...Object.fromEntries(members.map((member) => [member.name, member.entry])), [name]: entry };
    let entries;
    try {
      // A Stack and the widgets in it go in one write (?members=1), and the
      // server hands back exactly what it took, for Undo.
      const { data } = await axios.delete(
        `${deviceApi()}/widget-assignments/${encodeURIComponent(`${request.fromTab}::${name}`)}${stackId ? '?members=1' : ''}`,
        { timeout: WRITE_TIMEOUT_MS },
      );
      const taken = data?.removed && typeof data.removed === 'object' ? data.removed : {};
      entries = { ...localEntries, ...taken, [name]: entry };
    } catch (error) {
      console.error('Error removing widget:', error);
      // No answer (timed out, connection dropped): the server may have done
      // it anyway. If it's gone from the tab, it was removed, and Undo still
      // has what was there.
      let gone = false;
      if (!error?.response) {
        try {
          const { data } = await axios.get(`${deviceApi()}/tabs`, { timeout: WRITE_TIMEOUT_MS });
          const now = (Array.isArray(data) ? data : []).find((item) => item.number === request.fromTab);
          const nowMap = typeof now?.config_json === 'string' ? JSON.parse(now.config_json || '{}') : (now?.config_json || {});
          gone = Boolean(now) && !(name in nowMap);
        } catch { /* can't tell: treated as not removed */ }
      }
      if (!gone) {
        setWidgetNotice({ message: i18n.t('common:widgetMenu.removeFailed') });
        await Promise.all([fetchTabs(), fetchWidgetAssignments()]);
        return;
      }
      entries = localEntries;
    }
    // Off the tab now; turning it off is extra. If that fails it's simply
    // left on (Settings shows it on no tab), and Undo still works.
    if (turnOff) {
      try {
        await setWidgetEnabled(name, false);
      } catch (error) {
        console.error('Error turning the removed widget off:', error);
        turnOff = false;
      }
    }
    await Promise.all([fetchTabs(), fetchWidgetAssignments()]);
    setWidgetNotice({
      message: i18n.t('common:widgetMenu.removed', { name: request.title, tab: tabLabelFor(request.fromTab) }),
      undo: { name, tab: request.fromTab, entries, turnOff, wasOn },
    });
  };
  // Whether every entry an Undo puts back is on its tab now.
  const entriesAreBack = async (undo) => {
    try {
      const { data } = await axios.get(`${deviceApi()}/tabs`, { timeout: WRITE_TIMEOUT_MS });
      const tab = (Array.isArray(data) ? data : []).find((item) => item.number === undo.tab);
      const map = typeof tab?.config_json === 'string' ? JSON.parse(tab.config_json || '{}') : (tab?.config_json || {});
      return Boolean(tab) && Object.keys(undo.entries || {}).every((name) => name in map);
    } catch {
      return false;
    }
  };
  const undoRemoveWidget = async () => {
    const shown = widgetNotice;
    const undo = shown?.undo;
    if (!undo) return;
    // One at a time, and not a tap meant for the notice that was just there.
    if (undoBusyRef.current || Date.now() - noticeShownAtRef.current < UNDO_TAP_GUARD_MS) return;
    undoBusyRef.current = true;
    setNotices((current) => dropNotice(current, shown.key));
    try {
      // Every entry back in one write: nothing half-restored. Only what isn't
      // on the tab again since (onlyMissing), so a late Undo never overwrites
      // a newer change.
      await axios.put(`${deviceApi()}/widget-assignments/entry`, {
        tabNumber: undo.tab, entries: undo.entries, onlyMissing: true,
      }, { timeout: WRITE_TIMEOUT_MS });
      // Back on a tab means shown: turned on if it's off now, whichever
      // removal turned it off (but not one that was off before this one).
      if (!isStackName(undo.name) && undo.wasOn !== false && !isWidgetEnabled(undo.name)) {
        await setWidgetEnabled(undo.name, true).catch((error) => {
          console.error('Error turning the widget back on:', error);
          setWidgetNotice({ message: i18n.t('common:widgetMenu.turnOnFailed') });
        });
      }
      await Promise.all([fetchTabs(), fetchWidgetAssignments()]);
      setActiveTab(undo.tab);
    } catch (error) {
      console.error('Error restoring widget:', error);
      // No answer (timed out, connection dropped): the server may have put it
      // all back anyway. If so, finish the job (turn it on, show the tab)
      // rather than saying it failed.
      if (!error?.response && await entriesAreBack(undo)) {
        if (!isStackName(undo.name) && undo.wasOn !== false && !isWidgetEnabled(undo.name)) {
          await setWidgetEnabled(undo.name, true).catch(() => setWidgetNotice({ message: i18n.t('common:widgetMenu.turnOnFailed') }));
        }
        await Promise.all([fetchTabs(), fetchWidgetAssignments()]);
        setActiveTab(undo.tab);
        return;
      }
      // Still there to try again.
      setNotices((current) => pushUndo(current, shown));
      setWidgetNotice({ message: i18n.t('common:widgetMenu.undoFailed') });
      await Promise.all([fetchTabs(), fetchWidgetAssignments()]);
    } finally {
      undoBusyRef.current = false;
    }
  };

  // Split a Stack on this tab back into its widgets: the first takes its
  // spot, the rest go in the first open spots. The Stack itself is kept only
  // while it's still on another tab.
  const unstackOnTab = async ({ widgetName: name, fromTab: tab, place }) => {
    const stack = stackFor(name);
    if (!stack) return;
    try {
      // Back on their own: the ones that showed in the Stack get placed; their
      // entries (and settings) were kept, so they're only unmarked. The Stack
      // leaving, the unmarking and the places are one write on the server.
      const back = stack.widgets.filter((widget) => !visibleOnTab(widget, tab));
      const spot = place || getWidgetLayoutForTab(name, tab);
      const layouts = unstackSpots(
        back.map((widget) => ({ name: widget, kept: getWidgetLayoutForTab(widget, tab) })),
        spot,
        takenOnTab(tab, [name, ...back]),
      ).map((item) => ({ widget_name: item.name, layout_x: item.x, layout_y: item.y, layout_w: item.w, layout_h: item.h }));
      await axios.post(`${deviceApi()}/widget-assignments/unstack`, {
        tabNumber: tab, stack: stack.id, members: stack.widgets, layouts,
      }, { timeout: WRITE_TIMEOUT_MS });
      if ((widgetAssignments[name] || []).length <= 1) {
        const saved = await axios.patch(`${deviceApi()}/settings`, {
          [WIDGET_STACKS_KEY]: { stacks: widgetStacks.filter((item) => item.id !== stack.id) },
        });
        hydrateFromDeviceSettings(saved.data || {});
      }
      await fetchWidgetAssignments();
    } catch (error) {
      console.error('Error unstacking:', error);
      setWidgetNotice({ message: i18n.t('common:widgetMenu.unstackFailed') });
      await fetchWidgetAssignments();
    }
  };

  // "Widget settings": Admin, at the widget (or the Stack) once it's there.
  const revealTimerRef = useRef(null);
  const openWidgetSettings = (name) => {
    if (!name) return;
    const isPlugin = name.startsWith('plugin:');
    setAdminHash({ tab: 'dashboard', section: isPlugin ? 'plugins' : 'widgets' });
    setShowAdminPanel(true);
    const selector = isStackName(name)
      ? `[data-stack-row="${CSS.escape(stackIdOf(name))}"]`
      : `[data-tab-picker="${CSS.escape(name)}"]`;
    clearInterval(revealTimerRef.current);
    const started = Date.now();
    revealTimerRef.current = setInterval(() => {
      const found = document.querySelector(selector);
      // A plugin's settings sit in its row of Admin → Plugins: open the row.
      if (!found && isPlugin) {
        window.dispatchEvent(new CustomEvent(EXPAND_PLUGIN_EVENT, { detail: { filename: name.slice('plugin:'.length) } }));
      }
      const group = isStackName(name) ? found : (found?.closest?.('section') || found);
      if (group) {
        group.scrollIntoView({ behavior: 'smooth', block: 'start' });
        group.animate?.([{ boxShadow: '0 0 0 3px var(--accent)' }, { boxShadow: '0 0 0 3px transparent' }], { duration: 1600, easing: 'ease-out' });
      }
      if (group || Date.now() - started > 60000) clearInterval(revealTimerRef.current);
    }, 250);
  };
  useEffect(() => () => clearInterval(revealTimerRef.current), []);

  const widgetMenu = {
    titleFor: menuTitleFor,
    isStack: isStackName,
    // A Stack's widgets for its menu, the one showing now first.
    membersOf: (name) => {
      const stack = stackFor(name);
      if (!stack) return [];
      const shown = document.querySelector(`[data-widget-name="${CSS.escape(name)}"] [data-stack-current]`)?.getAttribute('data-stack-current');
      const members = stackInMode(stack, shownMode?.id || null).widgets.filter((member) => enabledWidgetNames.includes(member));
      const ordered = shown && members.includes(shown) ? [shown, ...members.filter((member) => member !== shown)] : members;
      return ordered.map((member) => ({ name: member, label: stackMemberLabel(member) }));
    },
    tabChoices: (name) => tabs
      .filter((tab) => tab.number !== activeTab)
      .map((tab) => ({ number: tab.number, label: tabLabelFor(tab.number), alreadyThere: isWidgetAssignedToTab(name, tab.number) })),
    onMoveToTab: ({ widgetName, fromTab, toTab }) => { void moveWidgetToTab(widgetName, fromTab, toTab); },
    onDuplicateToTab: ({ widgetName, fromTab, toTab }) => { void duplicateWidgetToTab(widgetName, fromTab, toTab); },
    onNewTab: ({ widgetName, fromTab, mode }) => {
      pendingTabMoveRef.current = { name: widgetName, fromTab, copy: mode === 'duplicate' };
      setShowTabIconModal(true);
    },
    onOpenSettings: openWidgetSettings,
    onUnstack: (request) => { void unstackOnTab(request); },
    onRemove: (request) => setRemoveRequest({ ...request, tabLabel: tabLabelFor(request.fromTab) }),
  };

  const handleDeleteTab = async (tabNumber) => {
    if (!window.confirm('Are you sure you want to delete this tab? Widgets will be moved to the Home tab.')) {
      return;
    }

    try {
      await axios.delete(`${API_DEVICE_URL}/tabs/${tabNumber}`);
      await fetchTabs();
      await fetchWidgetAssignments();

      if (activeTab === tabNumber) {
        setActiveTab(1);
      }
    } catch (error) {
      console.error('Error deleting tab:', error);
      alert('Failed to delete tab. Please try again.');
    }
  };

  const isWidgetAssignedToTab = (widgetName, tabNumber) => {
    const assignments = widgetAssignments[widgetName];
    if (!assignments || assignments.length === 0) return false;
    return assignments.some(a => a.tabNumber === tabNumber);
  };

  // ---- Widgets in a Stack keep their tab entries ----
  // Stacking marks a widget's entry on the tab (in_stack: the Stack's id)
  // instead of deleting it: the entry holds the widget's per-tab settings
  // (Weather's location and units, the calendar's view), so they stay with
  // it inside the Stack and come back when it's unstacked, and a build
  // without Stacks still shows the widget.
  const entryOnTab = (name, tabNumber) => (widgetAssignments[name] || []).find((a) => a.tabNumber === tabNumber) || null;
  // Hidden on its own because it shows in that Stack, which is on this tab.
  const hiddenInStack = (name, tabNumber) => {
    const stackId = entryOnTab(name, tabNumber)?.inStack;
    if (!stackId) return false;
    return isWidgetAssignedToTab(stackName(stackId), tabNumber)
      && widgetStacks.some((stack) => stack.id === stackId && stack.widgets.includes(name));
  };
  const visibleOnTab = (name, tabNumber) => isWidgetAssignedToTab(name, tabNumber) && !hiddenInStack(name, tabNumber);
  // The spots taken on a tab by what shows there, past `except`.
  const takenOnTab = (tabNumber, except = []) => Object.keys(widgetAssignments)
    .filter((other) => !except.includes(other) && visibleOnTab(other, tabNumber))
    .map((other) => getWidgetLayoutForTab(other, tabNumber))
    .filter(Boolean);
  // Mark widgets' entries on a tab as in a Stack (or not: stack null). With
  // create, a widget not on that tab yet gets an entry there.
  const markInStack = (tabNumber, widgetNames, stackId, create = false) => (widgetNames.length
    ? axios.patch(`${deviceApi()}/widget-assignments/in-stack`, { tabNumber, stack: stackId, widgets: widgetNames, create })
    : Promise.resolve());
  // A Stack's widgets on a tab where it's placed should each have an entry
  // there marked as in it. Repaired, once: Stacks made before entries were
  // kept (no entry), and a widget on the tab on its own as well (a deleted
  // tab's Stack landing on Home where it already was, an Admin save that
  // didn't finish), which would otherwise show twice. Its entry is kept,
  // settings and all, just marked. One marked for another Stack is left be.
  const stackRepairRef = useRef(new Set());
  useEffect(() => {
    if (mirrorTarget || !Object.keys(widgetAssignments).length) return;
    const jobs = [];
    widgetStacks.forEach((stack) => {
      (widgetAssignments[stackName(stack.id)] || []).forEach(({ tabNumber }) => {
        // Marked for another Stack that's real and holds it: left be. A mark
        // for a Stack that's gone, or doesn't hold it, doesn't count.
        const markedElsewhere = (member) => {
          const other = entryOnTab(member, tabNumber)?.inStack;
          return Boolean(other) && widgetStacks.some((item) => item.id === other && item.widgets.includes(member));
        };
        const missing = stack.widgets.filter((member) => entryOnTab(member, tabNumber)?.inStack !== stack.id && !markedElsewhere(member));
        const key = `${tabNumber}:${stack.id}:${missing.join(',')}`;
        if (!missing.length || stackRepairRef.current.has(key)) return;
        stackRepairRef.current.add(key);
        // Failed (server away or refusing): tried again a while later, not on
        // every reload, so a server that keeps failing isn't hammered.
        jobs.push(markInStack(tabNumber, missing, stack.id, true).then(() => true, () => {
          setTimeout(() => {
            stackRepairRef.current.delete(key);
            void fetchWidgetAssignments();
          }, STACK_REPAIR_RETRY_MS);
          return false;
        }));
      });
    });
    if (jobs.length) {
      void Promise.all(jobs).then((done) => {
        if (done.some(Boolean)) void fetchWidgetAssignments();
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [widgetAssignments, widgetStacks, mirrorTarget]);

  const getWidgetLayoutForTab = (widgetName, tabNumber) => {
    const assignments = widgetAssignments[widgetName];
    if (!assignments) return null;
    const match = assignments.find(a => a.tabNumber === tabNumber);
    if (!match || match.layout_x == null) return null;
    return { x: match.layout_x, y: match.layout_y, w: match.layout_w, h: match.layout_h };
  };

  // Every control id this dashboard can name: the core catalog plus whatever the
  // installed plugins declare. Only a source of candidates — a stored id for a
  // plugin that is not installed here still applies, which is the module's job,
  // not this list's.
  const knownControlIds = useMemo(() => {
    const ids = [...CORE_CONTROL_IDS];

    installedPlugins.forEach((plugin) => {
      const pluginId = plugin?.manifest?.id;
      const declared = plugin?.manifest?.hideableControls;
      if (!pluginId || !Array.isArray(declared)) return;

      declared.forEach((control) => {
        if (control && typeof control.id === 'string') {
          ids.push(`plugin:${pluginId}:${control.id}`);
        }
      });
    });

    return ids;
  }, [installedPlugins]);

  // Resolved once here and passed down, so every widget on this display agrees
  // about what it may render. Until the PIN check lands, adminPinExists is null
  // and must reach the module as `undefined` — `false` would assert that no PIN
  // is configured.
  const hiddenControls = useMemo(() => resolveHiddenControls({
    deviceSettings: rawDeviceSettings,
    householdSettings,
    pinExists: adminPinExists === null ? undefined : adminPinExists,
    knownControlIds,
  }), [rawDeviceSettings, householdSettings, adminPinExists, knownControlIds]);

  // Every widget turned on here, and the Stacks holding any of them.
  const enabledWidgetNames = useMemo(() => {
    const names = [
      ...['calendar', 'weather', 'chores', 'photos'].filter((name) => widgetSettings[name]?.enabled),
      ...installedPlugins
        .filter((plugin) => pluginSettings[plugin.filename]?.enabled)
        .map((plugin) => `plugin:${plugin.filename}`),
    ];
    const on = new Set(names);
    // A Stack counts while any of its widgets is turned on.
    widgetStacks.forEach((stack) => {
      if (stack.widgets.some((name) => on.has(name))) names.push(stackName(stack.id));
    });
    return names;
  }, [widgetSettings, pluginSettings, installedPlugins, widgetStacks]);

  const widgetsOnActiveTab = useMemo(() => {
    return enabledWidgetNames
      .filter((name) => visibleOnTab(name, activeTab))
      .map((name) => ({ name, size: getWidgetLayoutForTab(name, activeTab) || { w: 4, h: 3 } }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabledWidgetNames, widgetAssignments, activeTab, widgetStacks]);

  const layoutOnActiveTab = (name) => getWidgetLayoutForTab(name, activeTab);

  // The widgets for one tab, as the grid takes them: `include(name)` says
  // which to show and `layoutOf(name)` where. A Stack builds its widgets'
  // content from this too.
  const makeWidgetList = (tabNumber, include, layoutOf) => {
    const result = [];

    if (widgetSettings.calendar.enabled && include('calendar')) {
      const dbLayout = layoutOf('calendar');
      result.push({
        id: 'calendar-widget',
        transparent: Boolean(widgetSettings.calendar.transparent),
        defaultPosition: { x: 0, y: 0 },
        defaultSize: { width: 8, height: 5 },
        minWidth: 2,
        minHeight: 2,
        savedLayout: dbLayout,
        content: (
          <Suspense fallback={<WidgetLoadingFallback label="calendar" />}>
            <CalendarWidget
              hiddenControls={hiddenControls}
              activeTab={tabNumber}
              activeTabConfigJson={tabs.find((tab) => tab.number === tabNumber)?.config_json || null}
            />
          </Suspense>
        ),
      });
    }

    if (widgetSettings.weather.enabled && include('weather')) {
      const dbLayout = layoutOf('weather');
      result.push({
        id: 'weather-widget',
        transparent: Boolean(widgetSettings.weather.transparent),
        defaultPosition: { x: 8, y: 0 },
        defaultSize: { width: 4, height: 3 },
        minWidth: 2,
        minHeight: 2,
        savedLayout: dbLayout,
        content: (
          <Suspense fallback={<WidgetLoadingFallback label="weather" />}>
            <WeatherWidget
              hiddenControls={hiddenControls}
              refreshInterval={widgetSettings.weather.refreshInterval || 0}
              activeTab={tabNumber}
              activeTabConfigJson={tabs.find((tab) => tab.number === tabNumber)?.config_json || null}
              allTabConfigs={tabs}
            />
          </Suspense>
        ),
      });
    }

    if (widgetSettings.chores.enabled && include('chores')) {
      const dbLayout = layoutOf('chores');
      result.push({
        id: 'chores-widget',
        transparent: Boolean(widgetSettings.chores.transparent),
        defaultPosition: { x: 0, y: 5 },
        defaultSize: { width: 6, height: 4 },
        minWidth: 2,
        minHeight: 2,
        savedLayout: dbLayout,
        content: (
          <Suspense fallback={<WidgetLoadingFallback label="chores" />}>
            <ChoreWidget hiddenControls={hiddenControls} />
          </Suspense>
        ),
      });
    }

    if (widgetSettings.photos.enabled && include('photos')) {
      const dbLayout = layoutOf('photos');
      result.push({
        id: 'photos-widget',
        transparent: Boolean(widgetSettings.photos.transparent),
        defaultPosition: { x: 6, y: 5 },
        defaultSize: { width: 6, height: 4 },
        minWidth: 2,
        minHeight: 2,
        savedLayout: dbLayout,
        content: (
          <Suspense fallback={<WidgetLoadingFallback label="photos" />}>
            <PhotoWidget hiddenControls={hiddenControls} />
          </Suspense>
        ),
      });
    }

    installedPlugins.forEach((plugin, index) => {
      const pSettings = pluginSettings[plugin.filename] || {};
      if (!pSettings.enabled) return;

      const pluginWidgetName = `plugin:${plugin.filename}`;
      if (!include(pluginWidgetName)) return;

      const dbLayout = layoutOf(pluginWidgetName);
      result.push({
        id: `plugin-${plugin.filename}`,
        transparent: Boolean(pSettings.transparent),
        // "expand": false in the manifest keeps it from being expanded.
        expandable: plugin.manifest?.expand !== false,
        defaultPosition: { x: 0, y: 0 },
        ...pluginGridSize(plugin),
        savedLayout: dbLayout,
        content: <PluginWidgetWrapper
          filename={plugin.filename}
          name={plugin.name}
          theme={displayTheme}
          colors={themeColors}
          transparentBackground={pSettings.transparent || false}
          events={plugin.manifest?.events || []}
          // The manifest id is the plugin id the server counts storage
          // under (issue #347); null for legacy widgets, which declare no
          // events and never get one.
          pluginId={plugin.pluginId || plugin.manifest?.id || null}
          hiddenControls={unprefixedHiddenControlsFor(hiddenControls, plugin.manifest?.id)}
          touch={frameTouch}
          // Switched on in Admin (issue #402): the frame's `allow` follows.
          permissions={plugin.permissions?.granted || []}
        />,
      });
    });

    // Stacks: their widgets, drawn as the grid would, in one spot.
    widgetStacks.forEach((saved) => {
      const name = stackName(saved.id);
      if (!include(name)) return;
      // As the mode on now has it (utils/widgetStacks.js stackInMode).
      const stack = stackInMode(saved, shownMode?.id || null);
      const items = stack.widgets
        .filter((member) => enabledWidgetNames.includes(member) && !takeoverShowing?.has(member))
        .map((member) => {
          const entry = makeWidgetList(tabNumber, (n) => n === member, () => null)[0];
          return {
            name: member,
            label: stackMemberLabel(member),
            content: entry?.content || null,
            // A plugin whose manifest says it never expands stays that way
            // in a Stack too.
            expandable: entry?.expandable !== false,
          };
        })
        .filter((item) => item.content);
      if (items.length === 0) return;
      result.push({
        id: `stack-${stack.id}`,
        transparent: false,
        defaultPosition: { x: 0, y: 0 },
        defaultSize: { width: 12, height: 4 },
        minWidth: 2,
        minHeight: 2,
        savedLayout: layoutOf(name),
        content: (
          <StackWidget
            items={items}
            home={stack.first}
            returnSeconds={stack.returnSeconds}
            rotateSeconds={stack.rotateSeconds}
            attention={attentionWidget(stack, stackStates)}
          />
        ),
      });
    });

    return result;
  };

  const stackMemberLabel = (name) => {
    if (name.startsWith('plugin:')) {
      const plugin = installedPlugins.find((item) => `plugin:${item.filename}` === name);
      return plugin?.name || name.slice('plugin:'.length).replace(/\.html?$/i, '');
    }
    return name.charAt(0).toUpperCase() + name.slice(1);
  };

  const widgetSizeOf = (name) => {
    const placed = (widgetAssignments[name] || []).find((item) => item.layout_w);
    if (placed) return { w: placed.layout_w, h: placed.layout_h };
    const plugin = installedPlugins.find((item) => `plugin:${item.filename}` === name);
    if (plugin) {
      const { defaultSize } = pluginGridSize(plugin);
      return { w: defaultSize.width, h: defaultSize.height };
    }
    return { w: 6, h: 4 };
  };
  const dashboardGridRef = useRef(null);
  const carry = useCarryToTab({
    tabs,
    activeTab,
    setTab: setActiveTab,
    dockTargetAt,
    sizeOf: (name) => getWidgetLayoutForTab(name, activeTab) || widgetSizeOf(name),
    placedOn: () => {
      const placed = {};
      widgetsOnActiveTab.forEach(({ name }) => {
        const item = getWidgetLayoutForTab(name, activeTab);
        if (item) placed[name] = item;
      });
      return placed;
    },
    gridRoot: () => dashboardGridRef.current,
    onDrop: ({ name, fromTab, toTab, cell }) => { void moveWidgetToTab(name, fromTab, toTab, cell); },
    onDropAdd: ({ name, fromTab }) => {
      pendingTabMoveRef.current = { name, fromTab };
      setShowTabIconModal(true);
    },
  });
  const carriedName = carry.carrying?.name || null;

  // ---- Stacking in Move/Resize: hold a widget over another to stack them ----
  const [stackDrop, setStackDrop] = useState(null); // { target, rect, adding }
  const stackDropRef = useRef(null);
  stackDropRef.current = stackDrop;
  const stackDwellRef = useRef({ target: null, timer: null });
  const clearStackDwell = () => {
    clearTimeout(stackDwellRef.current.timer);
    stackDwellRef.current = { target: null, timer: null };
    setStackDrop(null);
  };
  // Stacking takes a deliberate hold: the finger resting (within
  // STACK_STILL_PX) on the middle of another widget for STACK_HOLD_MS. Just
  // passing over one, or pausing near its edge, never stacks.
  const STACK_HOLD_MS = 700;
  const STACK_STILL_PX = 14;
  const STACK_MIDDLE = 0.5; // the middle half of the widget, each way
  const stackTargetAt = (dragged, x, y) => {
    // A Stack isn't put inside another, and over the dock the finger is on
    // the dock (a tab, or +), never on a widget underneath it.
    if (isStackName(dragged) || dockTargetAt(x, y) != null) return null;
    const draggedSelector = `[data-widget-name="${CSS.escape(dragged)}"]`;
    // The topmost thing under the finger, past the widget being dragged: it
    // has to be another widget, not the dock or anything else on top.
    for (const el of document.elementsFromPoint(x, y)) {
      // The dragged widget itself and the grid's drop shadow don't count.
      if (el.closest?.(draggedSelector) || el.classList?.contains('react-grid-placeholder')) continue;
      const holder = el.closest?.('[data-widget-name]');
      const name = holder?.getAttribute('data-widget-name');
      if (!name || name === dragged) return null;
      const rect = holder.getBoundingClientRect();
      const insetX = (rect.width * (1 - STACK_MIDDLE)) / 2;
      const insetY = (rect.height * (1 - STACK_MIDDLE)) / 2;
      const middle = x >= rect.left + insetX && x <= rect.right - insetX && y >= rect.top + insetY && y <= rect.bottom - insetY;
      return { name, el: holder, middle };
    }
    return null;
  };
  const handleWidgetDrag = (name, x, y) => {
    carry.onDrag(name, x, y);
    if (carry.carrying) {
      clearStackDwell();
      return;
    }
    const hit = stackTargetAt(name, x, y);
    const shown = stackDropRef.current;
    if (shown && hit?.name === shown.target) {
      // Shown: it stays while the finger is anywhere on the target. Keep the
      // outline on it.
      const rect = hit.el.getBoundingClientRect();
      if (rect.left !== shown.rect.left || rect.top !== shown.rect.top || rect.width !== shown.rect.width) setStackDrop({ ...shown, rect });
      return;
    }
    if (!hit?.middle) {
      if (shown || stackDwellRef.current.target) clearStackDwell();
      return;
    }
    const dwell = stackDwellRef.current;
    // Still resting on the same widget: let the hold run.
    if (dwell.target === hit.name && Math.hypot(x - dwell.x, y - dwell.y) <= STACK_STILL_PX) return;
    // Moved on, or started: the hold starts again from here.
    if (shown) setStackDrop(null);
    clearTimeout(dwell.timer);
    const target = hit.name;
    stackDwellRef.current = {
      target,
      x,
      y,
      timer: setTimeout(() => {
        const el = document.querySelector(`[data-widget-name="${CSS.escape(target)}"]`);
        if (!el) return;
        navigator.vibrate?.(10);
        setStackDrop({ target, rect: el.getBoundingClientRect(), adding: isStackName(target) });
      }, STACK_HOLD_MS),
    };
  };
  const handleWidgetDragStop = (name, x, y) => {
    const drop = stackDropRef.current;
    clearStackDwell();
    // Let go over the dock: that's a tab (or +), whatever was shown before.
    if (drop && name && dockTargetAt(x, y) == null) {
      void stackWidgets(name, drop.target);
      return true;
    }
    return carry.onDragStop(name, x, y);
  };

  // While "Stack with…" shows, the grid's own drop outline hides, so there's
  // one outline on screen, not two (index.css .hg-stacking).
  useEffect(() => {
    document.body.classList.toggle('hg-stacking', Boolean(stackDrop));
    return () => document.body.classList.remove('hg-stacking');
  }, [stackDrop]);

  // A widget carried off to another tab ends the grid's drag without a
  // drop: don't leave "Stack with…" on the screen.
  useEffect(() => {
    clearStackDwell();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [carriedName, activeTab]);

  // Put `dragged` with `target` on the open tab: a new Stack where the target
  // was, or one more widget in the target Stack.
  // Whether `widget` is on `tab` marked as in that Stack, and the Stack placed
  // there: a placing write that got no answer did go through.
  const stackPlaced = async (tab, stackId, widget) => {
    try {
      const { data } = await axios.get(`${deviceApi()}/tabs`, { timeout: WRITE_TIMEOUT_MS });
      const row = (Array.isArray(data) ? data : []).find((item) => item.number === tab);
      const map = typeof row?.config_json === 'string' ? JSON.parse(row.config_json || '{}') : (row?.config_json || {});
      return stackName(stackId) in map && map[widget]?.in_stack === stackId;
    } catch {
      return false;
    }
  };
  const stackWidgets = async (dragged, target) => {
    const tab = activeTab;
    const existing = isStackName(target) ? widgetStacks.find((stack) => stackName(stack.id) === target) : null;
    if (isStackName(target) && !existing) return;
    const stack = stackWith(target, dragged, existing);
    if (!stack) {
      // Full: say so, rather than marking the widget into a Stack it isn't in.
      setWidgetNotice({ message: i18n.t('common:widgetMenu.stackFull') });
      return;
    }
    const stacks = existing
      ? widgetStacks.map((item) => (item.id === existing.id ? stack : item))
      : [...widgetStacks, stack];
    let savedDefinition = false;
    try {
      const saved = await axios.patch(`${deviceApi()}/settings`, { [WIDGET_STACKS_KEY]: { stacks } }, { timeout: WRITE_TIMEOUT_MS });
      hydrateFromDeviceSettings(saved.data || {});
      savedDefinition = true;
      // Their entries stay, marked as in the Stack (settings and all); a new
      // Stack goes on the tab in the target's spot in the same write.
      const spot = existing ? null : (getWidgetLayoutForTab(target, tab) || { x: 0, y: 0, w: 12, h: 4 });
      await axios.patch(`${deviceApi()}/widget-assignments/in-stack`, {
        tabNumber: tab,
        stack: stack.id,
        widgets: existing ? [dragged] : [target, dragged],
        create: true,
        ...(spot ? { place: { layout_x: spot.x, layout_y: spot.y, layout_w: spot.w, layout_h: spot.h } } : {}),
      }, { timeout: WRITE_TIMEOUT_MS });
    } catch (error) {
      console.error('Error stacking widgets:', error);
      setWidgetNotice({ message: i18n.t('common:widgetMenu.stackFailed') });
      // The Stack was saved but couldn't be placed: undo just that, so no
      // empty Stack is left behind (and none piles up from trying again).
      // No answer may still mean it went through: then it's kept.
      if (savedDefinition && !(!error?.response && await stackPlaced(tab, stack.id, dragged))) {
        try {
          // From the Stacks as saved now, so a change made meanwhile isn't
          // lost: the new Stack taken out, or the one added to as it was.
          const { data: current } = await axios.get(`${deviceApi()}/settings`, { timeout: WRITE_TIMEOUT_MS });
          const now = normalizeStacks(current?.[WIDGET_STACKS_KEY]).stacks;
          const back = existing
            ? now.map((item) => (item.id === existing.id ? existing : item))
            : now.filter((item) => item.id !== stack.id);
          const saved = await axios.patch(`${deviceApi()}/settings`, { [WIDGET_STACKS_KEY]: { stacks: back } }, { timeout: WRITE_TIMEOUT_MS });
          hydrateFromDeviceSettings(saved.data || {});
        } catch (rollbackError) {
          console.error('Error putting the Stacks back:', rollbackError);
        }
      }
    }
    await fetchWidgetAssignments();
  };

  // Takeovers (hooks/useTakeovers.js): widgets taking over part of the wall.
  // One showing there is left out of the grid, so it never runs twice.
  // Plugins that declare a manifest popover and are on this display may
  // open a quiet sheet themselves (hooks/useTakeovers.js).
  const popovers = useMemo(() => {
    const out = {};
    for (const plugin of installedPlugins) {
      const place = popoverPlace(plugin?.manifest);
      if (!place || !pluginSettings[plugin.filename]?.enabled) continue;
      const name = `plugin:${plugin.filename}`;
      // Assigned on some tab, directly or inside a placed Stack
      // (inPlacedStack, inlined so this memo's deps are exact).
      const inStack = widgetStacks.some((stack) => stack.widgets.includes(name)
        && (widgetAssignments[stackName(stack.id)] || []).length > 0);
      if ((widgetAssignments[name] || []).length > 0 || inStack) out[name] = place;
    }
    return out;
  }, [installedPlugins, pluginSettings, widgetAssignments, widgetStacks]);
  const takeovers = useTakeovers({
    rules: displayModes.settings.takeovers,
    popovers,
    haStates: displayModes.haStates,
    pinned: displayModes.pinned,
    enabled: !isMobile && deviceSettingsLoaded,
  });
  const takeoverShowing = takeovers.showing;
  const takeoverNameFor = (name) => {
    if (name.startsWith('plugin:')) {
      const plugin = installedPlugins.find((item) => `plugin:${item.filename}` === name);
      return plugin?.name || name.slice('plugin:'.length).replace(/\.html?$/i, '');
    }
    return name.charAt(0).toUpperCase() + name.slice(1);
  };

  const widgets = useMemo(
    () => makeWidgetList(
      activeTab,
      (name) => name !== carriedName
        && !takeoverShowing.has(name)
        // A widget shown in a Stack here isn't shown on its own as well.
        && visibleOnTab(name, activeTab),
      layoutOnActiveTab
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [widgetSettings, pluginSettings, activeTab, widgetAssignments, installedPlugins, displayTheme, themeColors, demoStatus.demo, hiddenControls, frameTouch, carriedName, takeoverShowing, widgetStacks, stackStates, shownMode?.id]
  );

  // An anchored popover grows in place in the grid when its widget is
  // on this tab; assigned elsewhere (another tab, inside a Stack) it
  // falls back to the bottom sheet, so a tap never does nothing.
  const anchoredInGrid = Boolean(takeovers.anchored)
    && widgets.some((widget) => widget.id === `plugin-${takeovers.anchored.widget.slice('plugin:'.length)}`);
  const anchoredPopover = anchoredInGrid && !screensaverActive ? takeovers.anchored : null;
  // Fall back to the bottom sheet whenever the anchored grow can't
  // show (off-tab, in a Stack, screensaver up) — an ask that renders
  // nowhere is a dead button, and its visible-time ledger would burn
  // budget for a sheet nobody saw.
  const takeoverSlots = takeovers.anchored && !anchoredPopover && !takeovers.slots.bottom && !takeovers.slots.full
    ? { ...takeovers.slots, bottom: takeovers.anchored }
    : takeovers.slots;

  // Mobile stack (issue #118): same widget content nodes, fixed order, photos
  // excluded, grid metadata ignored.
  const mobileWidgets = useMemo(
    () => (isMobile ? buildMobileWidgetList(widgets) : []),
    [isMobile, widgets]
  );

  const activeTabId = useMemo(() => {
    const active = tabs.find(tab => tab.number === activeTab);
    return active?.id ?? 1;
  }, [tabs, activeTab]);

  // The tab the mirror is editing, for the mirror banner (tab sync is out
  // of scope: switching tabs in the mirror never moves the target's tab, so
  // the banner must say which tab an edit will land on).
  const activeTabLabel = useMemo(() => {
    const active = tabs.find(tab => tab.number === activeTab);
    return active?.label || `Tab ${activeTab}`;
  }, [tabs, activeTab]);

  const shouldRunWeatherBackgroundPrefetch =
    widgetSettings.weather.enabled &&
    !isWidgetAssignedToTab('weather', activeTab);

  // Unlock audio on the first user interaction (kiosk autoplay policy).
  useEffect(() => {
    unlockAudio();
  }, []);

  // Chore due-time notification sounds: fire regardless of the active tab.
  // Gated by the global master switch AND this device not being muted AND the
  // chores feature being enabled.
  const choreSoundGlobalEnabled =
    householdSettings.CHORE_SOUND_ENABLED === 'true' || householdSettings.CHORE_SOUND_ENABLED === true;
  const parsedSoundVolume = Number(householdSettings.CHORE_SOUND_VOLUME);
  useChoreSoundScheduler({
    enabled:
      widgetSettings.chores.enabled &&
      choreSoundGlobalEnabled &&
      choreSoundDeviceEnabled &&
      // Vacation mode (issue #121) mutes chore due-time sounds while active.
      !(vacationActiveToday && vacationModeSettings.muteSounds),
    defaultSound: householdSettings.CHORE_SOUND_DEFAULT || null,
    volume: Number.isFinite(parsedSoundVolume) ? parsedSoundVolume / 100 : 1,
  });

  const tree = (
    <>
      <Box sx={{ width: '100%', minHeight: '100vh', position: 'relative', pb: '80px', ...(demoStatus.demo ? { pt: { xs: '84px', sm: '44px' } } : {}) }}>
        {/* The theme's scene. The widget grid and the phone layout each
            draw it over their own page background; a tab with no widgets
            mounts neither, so it is drawn here instead. */}
        {(isMobile ? mobileWidgets.length === 0 : widgets.length === 0) && <ThemeAmbience />}
        {demoStatus.demo && (
          <Box
            sx={{
              position: 'fixed',
              top: 0,
              left: 0,
              right: 0,
              zIndex: 1200,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 2,
              px: 2,
              py: 1,
              backgroundColor: 'var(--accent)',
              color: '#fff',
              fontSize: '0.85rem',
              fontWeight: 600,
              boxShadow: '0 2px 8px var(--hg-black-30)',
            }}
          >
            <span>
              {isMobile
                ? `Demo Mode · resets every ${demoStatus.resetHours || 6} hours`
                : `Demo Mode — sample data resets every ${demoStatus.resetHours || 6} hours`}
              {!demoHintDismissed && (
                <span style={{ fontWeight: 400 }}>
                  {' · '}
                  {isMobile
                    ? 'Tap a chore to earn a star ⭐ · rotate for the wall view'
                    : 'Tap a chore to earn a star ⭐, or tap the HomeGlow logo to explore Settings.'}
                </span>
              )}
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: 12, whiteSpace: 'nowrap' }}>
              <a
                href="https://github.com/jherforth/HomeGlow/blob/main/docs/guides/first-time-setup.md"
                target="_blank"
                rel="noreferrer"
                style={{ color: '#fff', fontWeight: 700 }}
              >
                Setup Guide →
              </a>
              {!demoHintDismissed && (
                <button
                  type="button"
                  aria-label="Dismiss demo hint"
                  onClick={() => {
                    localStorage.setItem('homeglow_demo_hint_dismissed', '1');
                    setDemoHintDismissed(true);
                  }}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#fff',
                    cursor: 'pointer',
                    fontSize: '1rem',
                    lineHeight: 1,
                    padding: 4,
                  }}
                >
                  ✕
                </button>
              )}
            </span>
          </Box>
        )}
        {vacationActiveToday && (
          <Box
            aria-label="Vacation mode active"
            sx={{
              position: 'fixed',
              top: 8,
              right: 8,
              zIndex: 1200,
              px: 1.5,
              py: 0.5,
              borderRadius: 'var(--hg-radius-xl)',
              backgroundColor: 'var(--card-bg)',
              border: '1px solid var(--card-border)',
              color: 'var(--text)',
              fontSize: '0.8rem',
              fontWeight: 600,
              boxShadow: 'var(--shadow)',
              pointerEvents: 'none',
              display: 'flex',
              alignItems: 'center',
              gap: 0.5,
            }}
          >
            🏖️ Vacation Mode
          </Box>
        )}
        {/* The mode label and its menu (utils/displayModes.js). */}
        {showModeBadge && (
          <ModeBadge
            modes={displayModes.settings.modes}
            shownMode={shownMode}
            pinned={displayModes.pinned}
            onPin={displayModes.pinMode}
            onUnpin={displayModes.unpin}
          />
        )}
        {/* Its corner is the Save Layout button's while the layout is
            unlocked, which is never for long. */}
        {widgetsLocked && <UpdateIndicator />}
        {/* Move/Resize ends here, not back in the dock (issue #333). The
            mirror banner carries its own lock toggle, so this stays hidden
            while mirroring. */}
        {!isMobile && !widgetsLocked && !showAdminPanel && !screensaverActive && !mirrorTarget && (
          <SaveLayoutButton onSave={toggleWidgetsLock} />
        )}
        {/* Mirror mode bypasses the mobile/kiosk fork below: it always
            renders the target's grid path, scaled to fit this browser
            (issue: remote-control mirror mode). The widgets/settings/tabs
            here are already the target's — API_DEVICE_URL derives from the
            session override while mirroring, so the existing fetches load
            the target's data and its writes land on the target. */}
        {mirrorTarget && (
          <MirrorView
            targetName={mirrorTarget}
            widgets={widgets}
            locked={widgetsLocked}
            activeTab={activeTab}
            activeTabId={activeTabId}
            activeTabLabel={activeTabLabel}
            deviceWidgetSettings={widgetSettings}
            devicePluginSettings={pluginSettings}
            isActive={widgetsActive}
            expandSettings={screensaverSettings}
            onExpandedSizeChange={setExpandedWidgetSize}
            anchoredPopover={anchoredPopover}
            onAnchoredDismiss={takeovers.dismiss}
            onToggleLock={toggleWidgetsLock}
            onExit={exitMirror}
          />
        )}
        {/* The one mobile/kiosk fork (issue #118): below 600px the grid —
            react-grid-layout, drag/resize, lock — never mounts. */}
        {!mirrorTarget && isMobile && mobileWidgets.length > 0 && (
          <MobileDashboard widgets={mobileWidgets} />
        )}
        {carry.overlay}
        <WidgetRemoveUndo
          confirm={removeRequest}
          onConfirm={confirmRemoveWidget}
          onCancel={() => setRemoveRequest(null)}
          undo={widgetNotice ? { key: widgetNotice.key, message: widgetNotice.message, canUndo: Boolean(widgetNotice.undo) } : null}
          onUndo={undoRemoveWidget}
          onUndoClose={(key) => setNotices((current) => dropNotice(current, key))}
        />
        {stackDrop && (
          <Box
            aria-hidden="true"
            sx={{
              position: 'fixed',
              left: stackDrop.rect.left,
              top: stackDrop.rect.top,
              width: stackDrop.rect.width,
              height: stackDrop.rect.height,
              zIndex: 1100,
              pointerEvents: 'none',
              borderRadius: 'var(--hg-frame-radius, 12px)',
              border: '3px dashed var(--accent)',
              backgroundColor: 'rgba(var(--accent-rgb), 0.12)',
              transition: 'left 160ms cubic-bezier(0.2, 0.8, 0.2, 1), top 160ms cubic-bezier(0.2, 0.8, 0.2, 1), width 160ms ease, height 160ms ease',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              animation: 'hg-stack-in 160ms ease-out',
              '@keyframes hg-stack-in': { from: { transform: 'scale(0.97)', opacity: 0 }, to: { transform: 'scale(1)', opacity: 1 } },
            }}
          >
            <Box
              sx={{
                px: 2,
                py: 1,
                borderRadius: 999,
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-contrast, #fff)',
                fontWeight: 700,
                boxShadow: 'var(--shadow)',
              }}
            >
              {stackDrop.adding ? i18n.t('common:stacks.addTo') : i18n.t('common:stacks.stackWith', { name: stackMemberLabel(stackDrop.target) })}
            </Box>
          </Box>
        )}
        {!screensaverActive && (
          <TakeoverLayer
            slots={takeoverSlots}
            contentFor={(name) => makeWidgetList(activeTab, (n) => n === name, () => ({ x: 0, y: 0, w: 12, h: 6 }))[0]?.content || null}
            nameFor={takeoverNameFor}
            onDismiss={takeovers.dismiss}
          />
        )}
        {!mirrorTarget && !isMobile && widgets.length > 0 && (
          <Box ref={dashboardGridRef}>
          <WidgetContainer
            // A widget carried to another tab ends the drag it began in.
            key={`grid-${carry.carryKey}`}
            widgets={widgets}
            locked={widgetsLocked}
            activeTab={activeTab}
            activeTabId={activeTabId}
            deviceWidgetSettings={widgetSettings}
            devicePluginSettings={pluginSettings}
            isActive={widgetsActive}
            expandSettings={screensaverSettings}
            onExpandedSizeChange={setExpandedWidgetSize}
            onWidgetDrag={handleWidgetDrag}
            onWidgetDragStop={handleWidgetDragStop}
            widgetMenu={widgetMenu}
            onLayoutsSaved={applySavedLayouts}
          />
          </Box>
        )}
        {shouldRunWeatherBackgroundPrefetch && (
          <Box sx={{ display: 'none' }}>
            <Suspense fallback={null}>
              <WeatherWidget
                hiddenControls={hiddenControls}
                refreshInterval={widgetSettings.weather.refreshInterval || 0}
                activeTab={activeTab}
                activeTabConfigJson={tabs.find((tab) => tab.number === activeTab)?.config_json || null}
                allTabConfigs={tabs}
                prefetchOnly
                isActive={widgetsActive}
              />
            </Suspense>
          </Box>
        )}
        {!mirrorTarget && deviceSettingsLoaded && widgets.length === 0 && isFirstRunClient && (
          <Box
            sx={{
              minHeight: 'calc(100vh - 80px)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              px: 3,
              background: 'radial-gradient(circle at 50% 20%, rgba(var(--accent-rgb), 0.16), transparent 55%)',
            }}
          >
            <Box
              sx={{
                width: '100%',
                maxWidth: 620,
                borderRadius: 'var(--hg-radius-lg)',
                border: '1px solid var(--card-border)',
                backgroundColor: 'var(--card-bg)',
                boxShadow: 'var(--shadow)',
                backdropFilter: 'var(--backdrop-blur)',
                textAlign: 'center',
                px: { xs: 3, sm: 5 },
                py: { xs: 3, sm: 4 },
              }}
            >
              <Typography variant="h5" sx={{ color: 'var(--text)', fontWeight: 700, mb: 1 }}>
                Welcome to HomeGlow
              </Typography>
              <Typography variant="body1" sx={{ color: 'var(--text-secondary)', mb: 1 }}>
                Click the HomeGlow logo in the dock below and open Settings to choose which widgets you want to see.
              </Typography>
              <Typography variant="body2" sx={{ color: 'var(--text-secondary)' }}>
                Once you enable widgets, this dashboard will fill in automatically.
              </Typography>
            </Box>
          </Box>
        )}
      </Box>

      <Dialog
        open={showAdminPanel}
        onClose={toggleAdminPanel}
        maxWidth={false}
        fullScreen={isMobile}
        // An edge for the floating panel, which can sink into a page background
        // of a similar solid color (#230). Full screen on a phone needs none.
        // The panel sets its own size (AdminShell), so it doesn't change from
        // section to section. Its corners stay MUI's own, like the fields in it.
        // With the mirror banner above the panel, the paper grows by the
        // strip height so the fixed-size panel is never clipped by it.
        slotProps={{ paper: { sx: isMobile ? {} : { border: '1px solid var(--card-border)', ...(mirrorAdminBannerTarget ? { maxHeight: 'calc(100% - 12px)' } : {}) } } }}
      >
        <DialogContent sx={{ p: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {/* Mirror-Admin banner: the SAME banner as the mirror view
              but label + Exit only — no layout toggle above a settings
              panel (the view banner keeps Unlock + Exit) — rendered
              ABOVE the panel so it shows on every Admin page including
              the top-level list. Exit here is the mirror exit: it lands
              on Admin Devices, local, like the mirror view's Exit. */}
          {mirrorAdminBannerTarget && (
            <MirrorBanner
              targetName={mirrorAdminBannerTarget}
              locked={widgetsLocked}
              onToggleLock={toggleWidgetsLock}
              onExit={exitMirror}
              showLock={false}
              sx={{ marginBottom: 0, flexShrink: 0 }}
            />
          )}
          <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <Suspense fallback={<Typography sx={{ p: 3 }}>Loading settings...</Typography>}>
            <AdminPanel
              setWidgetSettings={setWidgetSettings}
              onRequestClose={toggleAdminPanel}
              onPluginsChanged={fetchInstalledPlugins}
              viewedTab={activeTab}
              onTabsChanged={async () => {
                await fetchTabs();
                await fetchWidgetAssignments();
              }}
            />
          </Suspense>
          </Box>
        </DialogContent>
      </Dialog>

      {/* Floating Dock TabBar. The dock renders above MUI dialogs, so it
          hides whenever one is open (any dialog, any screen — dialogOpen
          above), and while the Admin Panel is open full-screen on mobile it
          is not rendered at all — otherwise it covers the bottom action
          buttons of the dialogs. */}
      {!(isMobile && showAdminPanel) && (
      <TabBar
        dropTarget={carry.hoverTarget}
        pendingTab={carry.pending}
        dragging={carry.dragging}
        tabs={tabs}
        activeTab={activeTab}
        onTabChange={handleTabChange}
        widgetsLocked={widgetsLocked}
        onAddTab={handleAddTab}
        onDeleteTab={handleDeleteTab}
        onToggleTheme={toggleTheme}
        onToggleLock={toggleWidgetsLock}
        onOpenSettings={toggleAdminPanel}
        onRefresh={handlePageRefresh}
        refreshing={isRefreshing}
        // A widget filling the whole page covers the dock too.
        hidden={!carry.dragging && (dockHidden || expandedWidgetSize === 'full' || dialogOpen)}
        underDialogs={showAdminPanel}
        theme={displayTheme}
        themeMode={themeMode}
        screensaverCountdown={
          // No screensaver on mobile — don't show a countdown that never fires.
          isMobile ? null : (
            <ScreensaverCountdown
              enabled={screensaverSettings.enabled}
              timeoutMinutes={screensaverSettings.timeout}
              lastActivityRef={lastActivityRef}
              screensaverActive={screensaverActive}
            />
          )
        }
      />
      )}

      <Suspense fallback={null}>
        <TabIconModal
          open={showTabIconModal}
          onClose={() => {
            pendingTabMoveRef.current = null;
            setShowTabIconModal(false);
          }}
          onSave={handleSaveTab}
        />
      </Suspense>

      {/* Mirror-entry PIN gate: a mirror URL never enters the mirror
          before this modal's verification succeeds. It renders over this
          browser's own dashboard, never over the target's data. */}
      <Suspense fallback={null}>
        <PinModal
          open={mirrorPinPending !== null}
          mode="verify"
          title={t('mirror.pinTitle')}
          onClose={cancelMirrorEntry}
          onVerify={handleMirrorPinVerify}
        />
      </Suspense>

      {/* Mirror-entry unknown device: the URL named a display that does
          not exist, so there is no mirror to enter and no row to create.
          The way back is explicit — this dialog blocks the dashboard
          until it is taken. */}
      <Dialog open={mirrorNotFound !== null} onClose={cancelMirrorEntry}>
        <DialogContent sx={{ p: 3, textAlign: 'center' }}>
          <Typography variant="h6" sx={{ mb: 1 }}>{t('mirror.notFoundTitle')}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {t('mirror.notFoundMessage', { name: mirrorNotFound })}
          </Typography>
          <Button variant="contained" onClick={cancelMirrorEntry}>{t('mirror.backToDashboard')}</Button>
        </DialogContent>
      </Dialog>

      <CelebrationHost
        enabled={householdSettings.CHORE_CELEBRATION_ENABLED !== 'false' && householdSettings.CHORE_CELEBRATION_ENABLED !== false}
      />

      {!isMobile && screensaverActive && screensaverSettings.enabled && (
        <Suspense fallback={null}>
          {vacationActiveToday ? (
            // Vacation mode (issue #121) replaces the standard screensaver
            // with the popcorn vacation-emoji one.
            <VacationScreensaver onExit={handleExitScreensaver} keepScreenAwake={screensaverSettings.keepScreenAwake} />
          ) : (
            <ScreenSaver
              mode={screensaverSettings.mode}
              slideshowInterval={screensaverSettings.slideshowInterval}
              tabs={tabs}
              onExit={handleExitScreensaver}
              onTabChange={handleScreensaverTabChange}
              keepScreenAwake={screensaverSettings.keepScreenAwake}
              photoLayout={screensaverSettings.photoLayout}
              coffeeTableSeconds={screensaverSettings.coffeeTableSeconds}
              photoDetails={screensaverSettings.photoDetails}
              overlay={{
                calendar: screensaverSettings.overlayCalendar,
                calendarDays: screensaverSettings.overlayCalendarDays,
                weather: screensaverSettings.overlayWeather,
              }}
            />
          )}
        </Suspense>
      )}
    </>
  );

  // Ambience runs only while someone could be looking at the widgets.
  const themed = (
    <ThemeContext.Provider value={{ theme: activeTheme, mode: displayTheme, active: widgetsActive }}>
      {tree}
    </ThemeContext.Provider>
  );
  return <ThemeProvider theme={muiTheme}>{themed}</ThemeProvider>;
};

export default App;
