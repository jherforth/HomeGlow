import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Typography,
  Button,
  Box,
  Avatar,
  Chip,
  IconButton,
  TextField,
  Select,
  MenuItem,
  FormControl,
  InputLabel,
  FormControlLabel,
  Checkbox,
  FormGroup,
  FormLabel,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  CircularProgress,
  Menu,
  ListItemText,
  ListItemIcon,
  List,
  ListItem,
  ListItemButton,
  ListItemAvatar,
  Radio,
  RadioGroup,
  Popover,
  Switch
} from '@mui/material';
import { Edit, Save, Cancel, Add, Delete, Check, Close, Undo, SwapHoriz, Snooze, History, Backspace, ChecklistOutlined, TollOutlined, VolumeUpOutlined, VolumeOffOutlined, Star, StarBorder, RedeemOutlined, SettingsOutlined, AccessTime, NotificationsNoneOutlined, ExpandMore, ExpandLess } from '@mui/icons-material';
import WidgetHeader, { headerIconButtonSx, headerMainButtonSx } from './WidgetHeader.jsx';
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import LoadingBackdrop from './LoadingBackdrop';
import PinModal from './PinModal';
import { API_BASE_URL } from '../utils/apiConfig.js';
import { pinErrorText } from '../utils/pinErrors.js';
import { getDeviceApiBase } from '../utils/deviceName.js';
import { fetchPinRemembered, setPinRemembered, shouldPromptForPin } from '../utils/adminPinDevice.js';
import { shouldShowChoreToday, getTodayDateString, getDueDateStatus, formatDueDate, hasOutstandingBonusChore, bonusRuleError, canClaimBonusChore, countsTowardDailyBonus, getTransferTargets, splitStars, splitShareFor, splitShareDoneFor, splitHasTickedShare, isSplitSchedule } from '../utils/choreHelpers.js';
import { createPressHold } from '../utils/pressHold.js';
import { filterVisibleUsers, toggleHiddenUserId, pruneHiddenUserIds } from '../utils/choreUserVisibility.js';
import { isControlHidden } from '../utils/displayControls.js';
import { subscribePluginEvents } from '../utils/pluginEventBridge.js';
import { subscribePluginDataChanged } from '../utils/pluginDataBridge.js';
import { subscribeHouseholdChanges } from '../utils/householdChanges.js';
import { playSound, soundUrl } from '../utils/choreSound.js';
import { useEdgeFade } from '../hooks/useEdgeFade.js';
import { formatTime } from '../utils/dateUtils.js';
import PrizeCelebration from './PrizeCelebration.jsx';
import { requestCelebration } from '../utils/celebrations.js';
import RoutineSteps, { routineCardView, tickRemainingSteps, tickRemainingStepsOrThrow } from './RoutineSteps.jsx';
import LateApprovalDialog from './LateApprovalDialog.jsx';
import { householdNow, isExpired } from '../utils/choreExpiry.js';
import useRoutinesToday from '../utils/useRoutinesToday.js';
import { shouldPersistSettings } from '../utils/widgetSettingsPersist';
import { parseVacationModeSetting } from '../utils/interfaceSettings.js';
import { addDays, choreDays } from '../utils/choreDays.js';
import { getServerTimezoneSync } from '../utils/timezone.js';
import ChoreDayMark from './ChoreDayMark.jsx';
import ChoreHistoryDialog from './ChoreHistoryDialog.jsx';
import ChoreFormDialog from './ChoreFormDialog.jsx';
import ScheduleChoreDialog from './ScheduleChoreDialog.jsx';

// Shared by the initial state and by the snapshot taken when a load returns no
// stored settings, so "never saved" and "saved the defaults" compare equal.
const DEFAULT_SHOW_BONUS_CHORES = true;
const DEFAULT_SOUND_ENABLED = true;
// Off by default: the 7-day row under each chore is opt-in per display.
const DEFAULT_SHOW_WEEK = false;
const WEEK_DAYS = 7;
// Frozen: it is shared by every instance's initial state and by the
// no-stored-settings snapshot, so an in-place mutation would corrupt both.
const DEFAULT_HIDDEN_USER_IDS = Object.freeze([]);

const USERS_UPDATED_EVENT = 'homeglow:users-updated';

// Format an 'HH:MM' 24h string for display. Goes through the date seam so a
// locale on a 24-hour clock renders '15:00' instead of '3:00 PM'.
const formatDueTime = (dueTime) => {
  if (typeof dueTime !== 'string') return '';
  const match = dueTime.match(/^(\d{2}):(\d{2})$/);
  if (!match) return dueTime;
  const date = new Date();
  date.setHours(parseInt(match[1], 10), parseInt(match[2], 10), 0, 0);
  return formatTime(date);
};

const ChoreWidget = ({ refreshNonce = 0, hiddenControls = [] }) => {
  const { t } = useTranslation(['chores', 'common']);
  const API_DEVICE_URL = getDeviceApiBase(API_BASE_URL);
  const [users, setUsers] = useState([]);
  const [chores, setChores] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [history, setHistory] = useState([]);
  // In-flight chore toggles, keyed by schedule id: the row flips the moment
  // it is tapped instead of waiting for the POST plus a full refetch (the
  // old path also flashed a full-screen spinner over the widget). The
  // override only changes what the row shows: celebrations still watch
  // server history, so nothing celebrates until the POST succeeds and the
  // full reload lands. Cleared once that reload finishes, or at once on
  // failure (the row snaps back).
  const [pendingToggles, setPendingToggles] = useState({});
  // Monotonic id of the latest fetchData run. A load that a newer one has
  // overtaken drops its results instead of overwriting fresher state —
  // without this, a slow reload landing after a newer one could settle a
  // row in the wrong state or flicker it through the pre-tap value.
  const loadSeqRef = useRef(0);
  // The newest load, for an overtaken one to wait on.
  const latestLoadRef = useRef(Promise.resolve());
  // The last WEEK_DAYS days of history, only while the 7-day row is on.
  const [weekHistory, setWeekHistory] = useState([]);
  const [vacation, setVacation] = useState(null);
  const [prizes, setPrizes] = useState([]);
  // Add Chore opens the same dialog as Admin → Chores' New Chore button
  // (ChoreFormDialog.jsx): identity and follow-ups, saved only with Schedule
  // here (scheduleOnly), since an unscheduled chore never shows on the wall.
  // Who it is for and when it happens are picked in ScheduleChoreDialog,
  // which opens once this is saved. The widget used to bake in one
  // fixed schedule here (one person, weekly days or one-time, no due date,
  // no duration), so it could not do every-N-days, monthly, any-day,
  // repeat-after-completion, keep-until-completed, several people, or
  // joining an existing schedule.
  const [showAddDialog, setShowAddDialog] = useState(false);
  // The chore just created, while its schedules are picked in
  // ScheduleChoreDialog; null when that flow is not open.
  const [scheduleChore, setScheduleChore] = useState(null);
  // The dialog's own schedules: the widget's list is usage=chart, which
  // leaves out the sticky durations, so "join one of their schedules" would
  // miss any-day / again-after-done / until-completed timings. This is the
  // full list, as Admin → Chores passes it.
  const [dialogSchedules, setDialogSchedules] = useState([]);
  const [showPrizesModal, setShowPrizesModal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showBonusChores, setShowBonusChores] = useState(DEFAULT_SHOW_BONUS_CHORES);
  // A routine's card (Admin → Family → Chores) shows its steps; keyed by schedule id.
  const { routines: routineDays, reload: reloadRoutines, toggleStep: toggleRoutineStep } = useRoutinesToday();
  // Finished routines whose steps a parent has opened to look over, keyed by
  // schedule id. A routine with steps still to do shows them regardless, and
  // forgets the flag, so finishing again collapses the card.
  const [expandedRoutines, setExpandedRoutines] = useState({});
  useEffect(() => {
    setExpandedRoutines((prev) => {
      const next = {};
      for (const id of Object.keys(prev)) if (routineDays[id]?.completed) next[id] = true;
      return Object.keys(next).length === Object.keys(prev).length ? prev : next;
    });
  }, [routineDays]);
  const toggleRoutineExpanded = (scheduleId) => setExpandedRoutines((prev) => {
    const next = { ...prev };
    if (next[scheduleId]) delete next[scheduleId]; else next[scheduleId] = true;
    return next;
  });
  const [soundEnabled, setSoundEnabled] = useState(DEFAULT_SOUND_ENABLED);
  const [showWeek, setShowWeek] = useState(DEFAULT_SHOW_WEEK);
  // Per-device: which real users this display hides. Bonus pseudo-user (id 0)
  // is not a real user and is not offered in the selector — the "Bonus Chores"
  // column already has its own toggle.
  const [hiddenUserIds, setHiddenUserIds] = useState(DEFAULT_HIDDEN_USER_IDS);
  const [settingsAnchor, setSettingsAnchor] = useState(null);
  const [deviceSettingsLoaded, setDeviceSettingsLoaded] = useState(false);
  // The settings as last known to agree with the server; null until a load
  // succeeds. Guards the persist effect below — see widgetSettingsPersist.
  const loadedSettingsRef = useRef(null);
  const [isLoading, setIsLoading] = useState(false);
  const [dailyClamReward, setDailyClamReward] = useState(2);
  // Household toggle for the all-chores-done celebration (issue #140).
  const [celebrationEnabled, setCelebrationEnabled] = useState(true);
  // Long-press / right-click chore menu and its follow-up dialogs (issue #122).
  const [choreMenu, setChoreMenu] = useState({ position: null, schedule: null });
  const [transferDialog, setTransferDialog] = useState({ open: false, schedule: null, targetUserId: null, mode: 'keep', bonus: 1 });
  // Splitting a bonus chore's Stars among several people: long-press a
  // bonus card to open the picker, pick at least two people, and each gets
  // their share. `result` holds the confirmed split to show in the dialog.
  const [splitDialog, setSplitDialog] = useState({ open: false, schedule: null, userIds: [], result: null });
  const splitPressHoldRef = useRef(null);
  const splitHoldFiredRef = useRef(false);
  const splitDialogOpenedAtRef = useRef(0);
  const [columnsRef, columnsFadeSx] = useEdgeFade();
  const [snoozeDialog, setSnoozeDialog] = useState({ open: false, schedule: null, until: '' });
  const [historyDialog, setHistoryDialog] = useState({ open: false, schedule: null });
  const [pinGate, setPinGate] = useState({ open: false, onSuccess: null });
  // A chore past its expiry was tapped (issue #279): { name, approve } while
  // the child is asked to fetch a parent.
  const [lateApproval, setLateApproval] = useState(null);
  // The household's clock, so cards expire while the board is on screen.
  const [now, setNow] = useState(() => householdNow());
  // Prize store (spending mechanism): one-time offers, request queue, and the
  // avatar quick-spend dialog for off-store purchases.
  const [prizeOffers, setPrizeOffers] = useState([]);
  const [quickSpend, setQuickSpend] = useState({ open: false, user: null, amount: '', note: '' });
  const [celebration, setCelebration] = useState(null); // { username, prizeName }
  // `${userId}:${date}` keys already celebrated, so the local and SSE triggers
  // cannot both fire for the same day. Cleared for a user when their day stops
  // being complete, so an undo/redo celebrates again.
  const celebratedDaysRef = useRef(new Set());
  const celebrationSeededRef = useRef(false);
  // Cost splitting: which offer is in split-select mode and which kids are in.
  const [splitDraft, setSplitDraft] = useState({ offerId: null, userIds: [] });
  const longPressTimerRef = useRef(null);
  const longPressFiredRef = useRef(false);
  const longPressStartRef = useRef(null);
  const choreMenuOpenedAtRef = useRef(0);

  // Control Limits (resolved once in app.jsx and handed down). Hidden means NOT
  // RENDERED — never a disabled button and never a PIN prompt offered in place of
  // the action, because the point is that this display does not carry the control
  // at all.
  const hideAddChore = isControlHidden(hiddenControls, 'core:addChore');
  const hideTransferChore = isControlHidden(hiddenControls, 'core:transferChore');
  const hideSplitChore = isControlHidden(hiddenControls, 'core:splitChore');
  const hideSnoozeChore = isControlHidden(hiddenControls, 'core:snoozeChore');
  const hidePrizeApproval = isControlHidden(hiddenControls, 'core:prizeApproval');
  const hideQuickSpend = isControlHidden(hiddenControls, 'core:quickSpend');

  // A control hidden while its dialog is already open would otherwise stay
  // completable — hiding the entry point is not enough once someone is past it.
  // Each updater returns the previous state unchanged when there is nothing to
  // close, so React bails out instead of re-rendering this effect's inputs.
  useEffect(() => {
    if (hideAddChore) {
      setShowAddDialog((prev) => (prev ? false : prev));
      // The schedule flow is the second half of Add, so it closes too.
      setScheduleChore((prev) => (prev ? null : prev));
    }
    if (hideTransferChore) {
      setTransferDialog((prev) => (prev.open ? { ...prev, open: false } : prev));
    }
    if (hideSplitChore) {
      setSplitDialog((prev) => (prev.open ? { ...prev, open: false } : prev));
    }
    if (hideSnoozeChore) {
      setSnoozeDialog((prev) => (prev.open ? { ...prev, open: false } : prev));
    }
    if (hideQuickSpend) {
      setQuickSpend((prev) => (prev.open ? { open: false, user: null, amount: '', note: '' } : prev));
    }
    // The menu holds only these two items, so it is empty exactly when both are
    // hidden — and an open empty menu is a dead backdrop the user has to dismiss.
    if (hideTransferChore && hideSnoozeChore) {
      setChoreMenu((prev) => (prev.position ? { position: null, schedule: null } : prev));
    }
  }, [hideAddChore, hideTransferChore, hideSplitChore, hideSnoozeChore, hideQuickSpend]);

  useEffect(() => {
    fetchData();
  }, []);

  useEffect(() => {
    const loadDeviceWidgetSettings = async () => {
      let adopted = null;
      try {
        const response = await axios.get(`${API_DEVICE_URL}/settings`);
        const choreSettings = response.data?.choreWidgetSettings;
        adopted = {
          showBonusChores: choreSettings && typeof choreSettings.showBonusChores === 'boolean'
            ? choreSettings.showBonusChores
            : DEFAULT_SHOW_BONUS_CHORES,
          soundEnabled: choreSettings && typeof choreSettings.soundEnabled === 'boolean'
            ? choreSettings.soundEnabled
            : DEFAULT_SOUND_ENABLED,
          // Coerce here so a JSON-round-tripped string id still matches later.
          hiddenUserIds: choreSettings && Array.isArray(choreSettings.hiddenUserIds)
            ? choreSettings.hiddenUserIds.map((id) => Number(id)).filter((id) => Number.isFinite(id))
            : DEFAULT_HIDDEN_USER_IDS,
          showWeek: choreSettings && typeof choreSettings.showWeek === 'boolean'
            ? choreSettings.showWeek
            : DEFAULT_SHOW_WEEK,
        };
        setShowBonusChores(adopted.showBonusChores);
        setSoundEnabled(adopted.soundEnabled);
        setHiddenUserIds(adopted.hiddenUserIds);
        setShowWeek(adopted.showWeek);
      } catch (error) {
        console.error('Error loading chore widget settings:', error);
      } finally {
        // Null on failure: the component is still holding its own defaults, and
        // persisting those would replace whatever the server has.
        loadedSettingsRef.current = adopted;
        // Set regardless, so a failed load renders the widget instead of hanging.
        setDeviceSettingsLoaded(true);
      }
    };

    void loadDeviceWidgetSettings();
  }, [API_DEVICE_URL]);

  // Auto/manual refresh: WidgetContainer's countdown ring owns the schedule
  // and bumps refreshNonce; refetch in place instead of remounting.
  const lastRefreshNonceRef = useRef(refreshNonce);
  useEffect(() => {
    if (refreshNonce === lastRefreshNonceRef.current) return;
    lastRefreshNonceRef.current = refreshNonce;
    fetchData();
  }, [refreshNonce]);

  useEffect(() => {
    if (!deviceSettingsLoaded) {
      return;
    }

    const current = { showBonusChores, soundEnabled, hiddenUserIds, showWeek };
    // The load itself is not an edit. Without this the effect writes back what
    // it just read on every mount — and on every tab change that remounts the
    // widget, which on a rotating display is a write a minute.
    if (!shouldPersistSettings(loadedSettingsRef.current, current)) {
      return undefined;
    }

    const timeoutId = setTimeout(async () => {
      try {
        await axios.patch(`${API_DEVICE_URL}/settings`, {
          choreWidgetSettings: current,
        });
        loadedSettingsRef.current = current;
      } catch (error) {
        console.error('Error saving chore widget settings:', error);
      }
    }, 250);

    return () => clearTimeout(timeoutId);
  }, [API_DEVICE_URL, deviceSettingsLoaded, showBonusChores, soundEnabled, hiddenUserIds, showWeek]);

  useEffect(() => {
    const onUsersUpdated = () => {
      fetchUsers();
    };

    window.addEventListener(USERS_UPDATED_EVENT, onUsersUpdated);
    return () => {
      window.removeEventListener(USERS_UPDATED_EVENT, onUsersUpdated);
    };
  }, []);

  // A plugin on this display wrote chore data through the API (a routine
  // checklist completing its chore, say). Refetch the same way the container's
  // refresh timer does, rather than leaving a completed chore looking undone
  // until that timer fires.
  useEffect(() => {
    return subscribePluginDataChanged('chores', () => {
      fetchData();
    });
  }, []);

  // Another display, a phone or the nightly job changed something this widget
  // shows (issue #325): reload all of it, one batched load. The guard in
  // fetchData keeps a reload that lands mid-tap from flickering the row.
  const fetchDataRef = useRef(null);
  fetchDataRef.current = () => fetchData();
  useEffect(() => subscribeHouseholdChanges(['chores', 'users', 'prizes', 'settings'], () => {
    fetchDataRef.current();
  }), []);

  // Prize redemptions celebrate on every display showing the chore widget:
  // the approval emits prize.redeemed on the server bus, delivered over the
  // same SSE stream the plugin platform uses. Confetti + a chime (chime only
  // when this device's chore sounds are on).
  useEffect(() => {
    return subscribePluginEvents((message) => {
      if (message.event !== 'prize.redeemed') return;
      // Split redemptions celebrate everyone who chipped in.
      const participantNames = (message.payload.participants || [])
        .map((p) => p.username)
        .filter(Boolean);
      const user = users.find((u) => u.id === message.payload.userId);
      setCelebration({
        username: participantNames.length > 1
          ? participantNames.join(' & ')
          : (participantNames[0] || user?.username || 'Someone'),
        prizeName: message.payload.prizeName,
      });
      if (soundEnabled) {
        try {
          playSound(soundUrl('chime.wav'), 0.8);
        } catch { /* sound is best-effort */ }
      }
      // Balances and the store changed server-side.
      void fetchUsers();
      void fetchPrizeOffers();
    });
  }, [users, soundEnabled]);

  const anyExpiring = schedules.some((s) => s.due_time && s.expire_minutes !== null && s.expire_minutes !== undefined);
  useEffect(() => {
    if (!anyExpiring) return undefined;
    const tick = () => {
      if (document.hidden) return;
      const next = householdNow();
      setNow((prev) => (prev.date === next.date && prev.minutes === next.minutes ? prev : next));
    };
    tick();
    const timer = setInterval(tick, 20 * 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [anyExpiring]);

  // Finishing every regular chore for the day sets off confetti (issue #140).
  //
  // Two things can trigger it, deduplicated by celebratedDaysRef:
  //
  //   1. Local state — the effect below watches for a user's day flipping to
  //      complete. This is what fires on the display that did the tapping, and
  //      it needs nothing from the network beyond the completion request that
  //      just succeeded.
  //   2. The chore.allCompleted SSE event, which is what lets *other* displays
  //      in the house join in.
  //
  // Originally only (2) existed, which made the whole feature dependent on the
  // event stream surviving the deployment's reverse proxy. Everything else the
  // widget shows on completion — the clam total, the panel turning green — is
  // computed locally, so when the stream was blocked the celebration was the
  // only thing that silently did nothing. Reacting locally to a local action is
  // both more robust and more direct.
  const celebrateDayComplete = useCallback((userId) => {
    const key = `${userId}:${getTodayDateString()}`;
    if (celebratedDaysRef.current.has(key)) return;
    celebratedDaysRef.current.add(key);

    // The confetti itself is the board's (CelebrationHost), shared with plugins.
    requestCelebration('chores');
    if (soundEnabled) {
      try {
        playSound(soundUrl('chime.wav'), 0.8);
      } catch { /* sound is best-effort */ }
    }
  }, [soundEnabled]);

  useEffect(() => {
    if (!celebrationEnabled) return undefined;

    return subscribePluginEvents((message) => {
      if (message.event !== 'chore.allCompleted') return;
      celebrateDayComplete(message.payload.userId);
      // The daily bonus landed, so balances moved.
      void fetchUsers();
    });
  }, [celebrationEnabled, celebrateDayComplete]);

  // Local trigger: watch for a day transitioning to complete.
  //
  // The first pass after data loads only seeds the ref, so a display opening on
  // an already-finished day does not throw confetti at nobody. Clearing the key
  // when a day stops being complete is what lets an undo/redo celebrate again,
  // matching the daily bonus being revoked and re-earned.
  useEffect(() => {
    if (!celebrationEnabled || loading || users.length === 0) return;

    const today = getTodayDateString();
    const seeding = !celebrationSeededRef.current;

    users.filter((user) => user.id !== 0).forEach((user) => {
      const key = `${user.id}:${today}`;
      if (!isUserDayComplete(user.id)) {
        celebratedDaysRef.current.delete(key);
        return;
      }
      if (seeding) {
        celebratedDaysRef.current.add(key);
        return;
      }
      celebrateDayComplete(user.id);
    });

    celebrationSeededRef.current = true;
  }, [users, schedules, history, celebrationEnabled, loading, celebrateDayComplete]);

  // One render for a full load: fetch every source in parallel, then set all
  // state in one block. The old version let each fetcher set its own state
  // as it resolved, re-rendering this large widget up to eight times per
  // load — and every tab switch remounts the widget, so every switch paid
  // it too. The individual fetchers stay for targeted callers (prize
  // redemptions, week toggles); this is only the full-load path. Sources
  // stay independent: one failing must not wipe out the rest.
  // Resolves once the newest load has applied, so a caller that awaits it
  // (a tap clearing its override) never sees state older than its own write.
  const fetchData = () => {
    const load = loadAll(++loadSeqRef.current);
    latestLoadRef.current = load;
    return load;
  };

  const loadAll = async (seq) => {
    const names = ['users', 'chores', 'schedules', 'history', 'prizes', 'prize offers', 'settings'];
    try {
      const today = getTodayDateString();
      const results = await Promise.allSettled([
        axios.get(`${API_BASE_URL}/api/users`),
        axios.get(`${API_BASE_URL}/api/chores`),
        axios.get(`${API_BASE_URL}/api/chore-schedules?usage=chart`),
        axios.get(`${API_BASE_URL}/api/chore-history?date=${today}`),
        axios.get(`${API_BASE_URL}/api/prizes`),
        axios.get(`${API_BASE_URL}/api/prize-offers`),
        axios.get(`${API_BASE_URL}/api/settings`),
      ]);
      // A newer load started while this one was in flight: its results are
      // at least as fresh, so this one's are dropped wholesale rather than
      // partially applied over them.
      if (seq !== loadSeqRef.current) return latestLoadRef.current;
      results.forEach((result, i) => {
        if (result.status === 'rejected') {
          console.error(`Error fetching ${names[i]}:`, result.reason);
          return;
        }
        const data = result.value.data;
        if (i === 0) setUsers(data.filter(user => user.id !== 0));
        else if (i === 1) setChores(data);
        else if (i === 2) setSchedules(data);
        else if (i === 3) setHistory(data);
        else if (i === 4) setPrizes(data);
        else if (i === 5) setPrizeOffers(Array.isArray(data) ? data : []);
        else if (i === 6) applySettings(data);
      });
      // Week history rides along with today's.
      fetchWeekHistory();
      try {
        await reloadRoutines();
      } catch (error) {
        console.error('Error reloading routines:', error);
      }
      setLoading(false);
    } catch (error) {
      console.error('Error fetching data:', error);
      setLoading(false);
    }
  };

  const applySettings = (data) => {
    if (data.daily_completion_clam_reward) {
      setDailyClamReward(parseInt(data.daily_completion_clam_reward, 10));
    }
    // Defaults on: the celebration is the point of the feature, and the
    // setting only exists once a parent has turned it off (issue #140).
    setCelebrationEnabled(data.CHORE_CELEBRATION_ENABLED !== 'false'
      && data.CHORE_CELEBRATION_ENABLED !== false);
    // Vacation days read as vacation, not as days left undone.
    setVacation(parseVacationModeSetting(data.vacation_mode));
  };

  const fetchSettings = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/api/settings`);
      applySettings(response.data);
    } catch (error) {
      console.error('Error fetching settings:', error);
    }
  };

  const fetchUsers = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/api/users`);
      setUsers(response.data.filter(user => user.id !== 0));
    } catch (error) {
      console.error('Error fetching users:', error);
    }
  };

  const fetchChores = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/api/chores`);
      setChores(response.data);
    } catch (error) {
      console.error('Error fetching chores:', error);
    }
  };

  // Read through a ref so fetchWeekHistory, called from long-lived handlers,
  // sees the current setting.
  const showWeekRef = useRef(showWeek);
  showWeekRef.current = showWeek;
  const fetchWeekHistory = async () => {
    if (!showWeekRef.current) return;
    try {
      const today = getTodayDateString();
      const response = await axios.get(`${API_BASE_URL}/api/chore-history`, {
        params: { date_from: addDays(today, -(WEEK_DAYS - 1)) },
      });
      setWeekHistory(response.data);
    } catch (error) {
      console.error('Error fetching week history:', error);
    }
  };

  useEffect(() => {
    if (showWeek) fetchWeekHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showWeek]);

  const fetchPrizes = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/api/prizes`);
      setPrizes(response.data);
    } catch (error) {
      console.error('Error fetching prizes:', error);
    }
  };

  const fetchPrizeOffers = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/api/prize-offers`);
      setPrizeOffers(Array.isArray(response.data) ? response.data : []);
    } catch (error) {
      console.error('Error fetching prize offers:', error);
      setPrizeOffers([]);
    }
  };

  // --- Prize store actions ---
  const requestPrizeOffer = async (offerId, userId, splitUserIds = []) => {
    try {
      const body = { user_id: userId };
      if (splitUserIds.length > 0) body.split_user_ids = splitUserIds;
      await axios.post(`${API_BASE_URL}/api/prize-offers/${offerId}/request`, body);
      setSplitDraft({ offerId: null, userIds: [] });
      await fetchPrizeOffers();
    } catch (error) {
      alert(error?.response?.data?.code === 'PRIZE_PAUSED' ? t('chores:prizeStore.paused') : (error?.response?.data?.error || 'Could not request this prize.'));
      await fetchPrizeOffers();
    }
  };

  const toggleSplitMode = (offerId) => {
    setSplitDraft((prev) => (prev.offerId === offerId ? { offerId: null, userIds: [] } : { offerId, userIds: [] }));
  };

  const toggleSplitUser = (userId) => {
    setSplitDraft((prev) => ({
      ...prev,
      userIds: prev.userIds.includes(userId)
        ? prev.userIds.filter((id) => id !== userId)
        : [...prev.userIds, userId],
    }));
  };

  const cancelPrizeRequest = async (offerId) => {
    try {
      await axios.post(`${API_BASE_URL}/api/prize-offers/${offerId}/cancel-request`);
    } catch (error) {
      console.error('Error cancelling prize request:', error);
    }
    await fetchPrizeOffers();
  };

  // Parent actions — PIN-gated like transfers when an admin PIN is set.
  const approvePrizeOffer = (offerId) => {
    requirePin(async () => {
      try {
        await axios.post(`${API_BASE_URL}/api/prize-offers/${offerId}/approve`);
        // Celebration + balances arrive via the prize.redeemed event.
        await Promise.all([fetchPrizeOffers(), fetchUsers()]);
      } catch (error) {
        alert(error?.response?.data?.error || 'Could not approve this prize.');
        await fetchPrizeOffers();
      }
    });
  };

  const declinePrizeOffer = (offerId) => {
    requirePin(async () => {
      try {
        await axios.post(`${API_BASE_URL}/api/prize-offers/${offerId}/decline`);
      } catch (error) {
        console.error('Error declining prize request:', error);
      }
      await fetchPrizeOffers();
    });
  };

  // Avatar quick-spend: parent records an off-store purchase ("toy from the
  // store") straight from the kid's profile picture.
  const confirmQuickSpend = () => {
    const { user, amount, note } = quickSpend;
    const parsed = parseInt(amount, 10);
    if (!user || !Number.isFinite(parsed) || parsed <= 0) return;
    requirePin(async () => {
      try {
        await axios.post(`${API_BASE_URL}/api/users/${user.id}/clams/reduce`, {
          amount: parsed,
          title: note.trim() || 'Spent',
        });
        setQuickSpend({ open: false, user: null, amount: '', note: '' });
        await fetchUsers();
      } catch (error) {
        alert(error?.response?.data?.error || t('chores:quickSpend.failed'));
      }
    });
  };

  // On-screen number pad for the quick-spend amount (kiosk touch screens).
  const quickSpendDigit = (digit) => {
    setQuickSpend((prev) => {
      const next = (prev.amount === '0' ? '' : prev.amount) + digit;
      if (next.length > 4) return prev;
      return { ...prev, amount: next };
    });
  };
  const quickSpendBackspace = () => {
    setQuickSpend((prev) => ({ ...prev, amount: prev.amount.slice(0, -1) }));
  };

  // Physical keyboard still works — but not while typing in the note field.
  useEffect(() => {
    if (!quickSpend.open) return;
    const handleKeyDown = (event) => {
      const tag = event.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (event.key >= '0' && event.key <= '9') {
        quickSpendDigit(event.key);
      } else if (event.key === 'Backspace') {
        quickSpendBackspace();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [quickSpend.open]);

  // Past its expiry a chore is done only with a parent's yes (and PIN, when
  // one is set); the server refuses it otherwise (issue #279).
  const askParent = (name, approve) => setLateApproval({ name, approve });
  const approveLate = () => {
    const { approve } = lateApproval;
    setLateApproval(null);
    requirePin(async () => {
      try {
        setIsLoading(true);
        await approve();
      } catch (error) {
        console.error('Error completing an expired chore:', error);
        alert(t('chores:expiry.approveFailed'));
      } finally {
        setIsLoading(false);
      }
      await fetchData();
    });
  };
  const askParentForChore = (schedule) => askParent(schedule.title, () => axios.post(`${API_BASE_URL}/api/chores/complete`, {
    chore_schedule_id: schedule.id,
    user_id: schedule.user_id,
    date: getTodayDateString(),
    parent_approved: true,
  }));

  const toggleChoreCompletion = async (schedule, isCompleted) => {
    if (!isCompleted && isExpired(schedule, getTodayDateString(), householdNow())) {
      askParentForChore(schedule);
      return;
    }
    // A tap already in flight for this chore: ignore the second one rather
    // than POSTing twice (the second would 409 and snap the row back).
    // A split schedule shows in several columns at once: one person's tap
    // must not block another's, so the in-flight tap is keyed by schedule
    // AND person.
    const pendingKey = `${schedule.id}:${schedule.user_id}`;
    if (pendingToggles[pendingKey] !== undefined) return;
    const today = getTodayDateString();
    // Flip the row now; the server round-trip happens behind it. No
    // full-screen spinner: a checkbox tap should never block the widget.
    setPendingToggles((prev) => ({ ...prev, [pendingKey]: !isCompleted }));
    const clearPending = () => setPendingToggles((prev) => {
      const next = { ...prev };
      delete next[pendingKey];
      return next;
    });
    try {
      if (isCompleted) {
        await axios.post(`${API_BASE_URL}/api/chores/uncomplete`, {
          chore_schedule_id: schedule.id,
          user_id: schedule.user_id,
          date: today
        });
      } else {
        await axios.post(`${API_BASE_URL}/api/chores/complete`, {
          chore_schedule_id: schedule.id,
          user_id: schedule.user_id,
          date: today
        });
      }

      // Server-confirmed, but the row stays optimistic until a full reload
      // lands: a hand-picked refresh can leave other sources stale, and
      // clearing the override before the reload returns flickers the row
      // through its pre-tap state. The reload is one render now that the
      // load is batched, so it costs no more than the selective refresh
      // did. If a newer load overtakes this one, fetchData waits for that
      // load to apply, which read server state from after this POST. The
      // celebration effect watches history, so it still fires only on
      // confirmed data.
      await fetchData();
      clearPending();
    } catch (error) {
      // Roll the row back to server truth.
      clearPending();
      // Expired since this screen last looked: ask for a parent after all.
      if (error?.response?.data?.code === 'CHORE_EXPIRED') askParentForChore(schedule);
      else console.error('Error toggling chore completion:', error);
    }
  };

  const assignBonusChore = async (scheduleId, userId) => {
    try {
      setIsLoading(true);

      const today = getTodayDateString();

      if (hasOutstandingBonusChore(schedules, history, userId, today)) {
        alert(t('chores:bonus.alreadyHasBonus'));
        return;
      }

      // Claiming is its own route, not an assignment: it records the claim
      // (pool_claimed_on) so the nightly cleanup knows this one came from
      // the pool — an admin assigning the same chore must not be returned.
      await axios.post(`${API_BASE_URL}/api/chore-schedules/${scheduleId}/claim`, {
        user_id: userId
      });

      await fetchData();
    } catch (error) {
      console.error('Error assigning bonus chore:', error);
      // A display that is behind can still show a button for someone the
      // chore is no longer offered to (issue #403).
      alert(error.response?.data?.code === 'CHORE_NOT_OFFERED'
        ? t('chores:bonus.notOffered')
        : (error.response?.data?.error || t('chores:bonus.assignFailed')));
    } finally {
      setIsLoading(false);
    }
  };

  // ---- Splitting a bonus chore's Stars ------------------------------------
  // Long-press a bonus card (or right-click it) to open the picker: tick
  // the people sharing the chore and each gets their share, the leftover
  // Stars going one each to the first people picked. Confirming posts to
  // the split route, which keeps the one pool schedule and records the
  // split on it — the card then shows in each person's column, and each
  // person ticks their own share. The result stays in the dialog — there
  // is no toast system on the dashboard — until Done closes it.
  const openSplitDialog = (schedule) => {
    if (!schedule || hideSplitChore) return;
    splitDialogOpenedAtRef.current = Date.now();
    setSplitDialog((prev) => (prev.open ? prev : { open: true, schedule, userIds: [], result: null }));
  };

  const closeSplitDialog = () => setSplitDialog({ open: false, schedule: null, userIds: [], result: null });

  const toggleBonusSplitUser = (userId) => {
    setSplitDialog((prev) => ({
      ...prev,
      userIds: prev.userIds.includes(userId)
        ? prev.userIds.filter((id) => id !== userId)
        : [...prev.userIds, userId],
    }));
  };

  const confirmSplit = async () => {
    const { schedule, userIds } = splitDialog;
    if (!schedule || userIds.length < 2) return;
    try {
      setIsLoading(true);
      const response = await axios.post(`${API_BASE_URL}/api/chore-schedules/${schedule.id}/split-assign`, { userIds });
      const updated = response.data?.schedule;
      await fetchData();
      // The split rides on the one schedule: read the shares back from it
      // rather than assuming the picker preview, so the dialog shows
      // exactly what the server recorded.
      const ids = updated?.split_user_ids || userIds;
      const shares = updated?.split_shares || splitStars(schedule.clam_value, userIds.length);
      const parts = ids.map((id, index) => ({
        username: users.find((u) => u.id === id)?.username || '?',
        stars: shares[index],
      }));
      setSplitDialog((prev) => ({ ...prev, result: { total: schedule.clam_value, parts } }));
    } catch (error) {
      console.error('Error splitting bonus chore:', error);
      alert(error.response?.data?.error || t('chores:bonus.splitFailed'));
    } finally {
      setIsLoading(false);
    }
  };

  const reassignChore = async (scheduleId, newUserId, extraFields = {}) => {
    const schedule = schedules.find(s => s.id === scheduleId);
    if (!schedule || schedule.user_id === newUserId) {
      return;
    }

    try {
      setIsLoading(true);
      await axios.patch(`${API_BASE_URL}/api/chore-schedules/${scheduleId}`, {
        user_id: newUserId,
        visible: 1,
        ...extraFields
      });
      await fetchData();
    } catch (error) {
      console.error('Error reassigning chore:', error);
      alert(error.response?.data?.code === 'CHORE_NOT_OFFERED'
        ? t('chores:bonus.notOffered')
        : (bonusRuleError(error, t) || error.response?.data?.error || 'Failed to reassign chore'));
    } finally {
      setIsLoading(false);
    }
  };

  // ---- Long-press / right-click chore menu (issue #122) -------------------
  // Desktop: right-click (native context menu suppressed). Android: long-press
  // fires `contextmenu` natively. iOS: no contextmenu event, so a pointer
  // timer provides the long-press.

  const openChoreMenu = (clientX, clientY, schedule) => {
    if (choreMenu.schedule) return; // already open (Android contextmenu + timer double-fire guard)
    // Control Limits fold in here rather than only at the MenuItem: hiding both
    // items but still opening the menu leaves an empty popover over the chore,
    // which reads as a bug and has to be dismissed before anything else works.
    // A split with a ticked share is locked (issue #407): moving it would
    // pay the ticked share plus the whole chore, so Transfer is hidden
    // here as well as at the MenuItem — the server refuses it either way.
    // The lock reads the server's split_done_user_ids, so a share ticked
    // yesterday still locks it today.
    const canTransfer = !hideTransferChore
      && schedule.transferable !== 0
      && !splitHasTickedShare(schedule, history)
      && getTransferTargets(users, schedule.user_id, '', schedule).length > 0;
    const canSnooze = !hideSnoozeChore && schedule.can_snooze !== 0;
    // History is one person's record, so an unassigned bonus chore has none.
    const canHistory = Boolean(schedule.user_id);
    if (!canTransfer && !canSnooze && !canHistory) return;
    choreMenuOpenedAtRef.current = Date.now();
    setChoreMenu({ position: { top: clientY, left: clientX }, schedule });
  };

  const closeChoreMenu = () => setChoreMenu({ position: null, schedule: null });

  // When a long-press opens the menu while the finger is still down, lifting
  // the finger fires a click that lands on the menu backdrop and would close
  // it instantly. Ignore backdrop clicks that arrive right after opening.
  const handleChoreMenuClose = (event, reason) => {
    if (reason === 'backdropClick' && Date.now() - choreMenuOpenedAtRef.current < 700) {
      return;
    }
    closeChoreMenu();
  };

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handleCardPointerDown = (event, schedule) => {
    longPressFiredRef.current = false;
    // Mouse users reach the menu via right-click; the timer is the touch/pen path.
    if (event.pointerType === 'mouse') return;
    longPressStartRef.current = { x: event.clientX, y: event.clientY };
    const { clientX, clientY } = event;
    clearLongPressTimer();
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      longPressFiredRef.current = true;
      openChoreMenu(clientX, clientY, schedule);
    }, 600);
  };

  const handleCardPointerMove = (event) => {
    if (!longPressTimerRef.current || !longPressStartRef.current) return;
    const dx = event.clientX - longPressStartRef.current.x;
    const dy = event.clientY - longPressStartRef.current.y;
    if (Math.hypot(dx, dy) > 10) clearLongPressTimer(); // treat as scroll/drag
  };

  const handleCardPointerEnd = () => clearLongPressTimer();

  const handleCardContextMenu = (event, schedule) => {
    // Always suppress the native browser menu on chore cards so right-click
    // (and Android long-press) opens the chore menu instead.
    event.preventDefault();
    // A long-press-generated contextmenu (button 0) is often followed by a
    // synthetic click; swallow it. Desktop right-click (button 2) produces no
    // click, so leave the ref alone there.
    if (event.button !== 2) {
      longPressFiredRef.current = true;
    }
    openChoreMenu(event.clientX, event.clientY, schedule);
  };

  const handleCardClickCapture = (event) => {
    if (longPressFiredRef.current) {
      event.preventDefault();
      event.stopPropagation();
      longPressFiredRef.current = false;
    }
  };

  // ---- Press-and-hold on a bonus card: the split picker -------------------
  // The chore menu's timer is touch-only (mouse users right-click); a
  // bonus card's hold works for touch and mouse alike, so a desktop hold
  // reaches the same picker. The pressHold util (utils/pressHold.js)
  // cancels on a slide, and the release after a hold is swallowed below
  // so it cannot also claim the chore.
  const getSplitPressHold = () => {
    if (!splitPressHoldRef.current) {
      splitPressHoldRef.current = createPressHold({
        onHold: (schedule) => {
          splitHoldFiredRef.current = true;
          openSplitDialog(schedule);
        },
      });
    }
    return splitPressHoldRef.current;
  };

  const handleBonusCardPointerDown = (event, schedule) => {
    if (hideSplitChore) return;
    splitHoldFiredRef.current = false;
    getSplitPressHold().down(event.clientX, event.clientY, schedule);
  };

  const handleBonusCardPointerMove = (event) => {
    getSplitPressHold().move(event.clientX, event.clientY);
  };

  const handleBonusCardPointerEnd = () => {
    getSplitPressHold().up();
  };

  const handleBonusCardPointerCancel = () => {
    getSplitPressHold().cancel();
  };

  const handleBonusCardContextMenu = (event, schedule) => {
    // Hidden means NOT RENDERED: the hold never starts, and right-click
    // falls through to the native menu instead of opening the picker.
    if (hideSplitChore) return;
    // Always suppress the native browser menu on bonus cards so right-click
    // (and Android long-press) opens the split picker instead. A
    // long-press-generated contextmenu (button 0) follows the hold that
    // already opened the picker; the open guard in openSplitDialog drops it.
    event.preventDefault();
    if (event.button !== 2) {
      splitHoldFiredRef.current = true;
    }
    openSplitDialog(schedule);
  };

  const handleBonusCardClickCapture = (event) => {
    if (splitHoldFiredRef.current) {
      event.preventDefault();
      event.stopPropagation();
      splitHoldFiredRef.current = false;
    }
  };

  // Mirrors the server's daily-bonus rule: a user's day is complete when they
  // have at least one regular (zero-clam) chore today and none are open. A
  // follow-up handed out today doesn't count yet (issue #241).
  const isUserDayComplete = (userId) => {
    const regular = getUserChoresForToday(userId).filter(c => countsTowardDailyBonus(c));
    return regular.length > 0 && regular.every(c => c.completed);
  };

  // Runs `action` immediately when no admin PIN is configured (incl. demo
  // mode), or when this device has been told to remember the PIN — a remembered
  // device behaves exactly as if no PIN were set. Otherwise opens the PIN modal
  // and runs the action after verification.
  const requirePin = async (action) => {
    try {
      const response = await axios.get(`${API_BASE_URL}/api/admin-pin/exists`);
      const pinExists = response.data?.exists === true;
      const remembered = pinExists ? await fetchPinRemembered(API_BASE_URL) : false;
      if (shouldPromptForPin({ pinExists, remembered })) {
        setPinGate({ open: true, onSuccess: action });
      } else {
        action();
      }
    } catch (error) {
      console.error('Error checking admin PIN:', error);
      alert(t('common:pin.statusCheckFailed'));
    }
  };

  const handlePinVerify = async (pin, remember) => {
    let response;
    try {
      response = await axios.post(`${API_BASE_URL}/api/admin-pin/verify`, { pin });
    } catch (error) {
      throw new Error(pinErrorText(error, t, 'Incorrect PIN. Please try again.'));
    }
    if (!response.data?.valid) {
      throw new Error('Incorrect PIN. Please try again.');
    }
    if (remember) {
      // Best effort: the PIN was correct, so the action must proceed even if
      // recording the preference fails.
      try {
        await setPinRemembered(API_BASE_URL, true);
      } catch (error) {
        console.error('Error remembering PIN on this device:', error);
      }
    }
    const action = pinGate.onSuccess;
    setPinGate({ open: false, onSuccess: null });
    if (action) action();
  };

  const openTransferDialog = () => {
    const schedule = choreMenu.schedule;
    closeChoreMenu();
    if (schedule) {
      setTransferDialog({ open: true, schedule, targetUserId: null, mode: 'keep', bonus: 1 });
    }
  };

  const confirmTransfer = () => {
    const { schedule, targetUserId, mode, bonus } = transferDialog;
    if (!schedule || targetUserId === null || targetUserId === undefined) return;
    // `transfer` tells the server this came from the dashboard, which holds
    // it to the chore's "who can take this" list; an admin's own assignment
    // sends the same PATCH without it (issue #403).
    const extras = { transfer: true };
    // The revoke/keep choice only applies when the receiver is a real user
    // whose day is already complete (and therefore rewarded). The bonus pool
    // has no day to complete, so transferring back to bonus never attaches a
    // new bonus — but it must clear one carried in: a chore moved to Henry
    // with "keep reward" carries transfer_bonus_clams, and a bare pool
    // transfer would leave it on the schedule for whoever claims it next.
    // Clearing it here keeps the fix client-side; the API already accepts
    // the field, and the completion route only pays it out while set.
    if (targetUserId === 0) {
      extras.transfer_bonus_clams = 0;
    } else if (isUserDayComplete(targetUserId)) {
      if (mode === 'revoke') {
        extras.revoke_daily_bonus = true;
      } else {
        extras.transfer_bonus_clams = Math.max(0, parseInt(bonus, 10) || 0);
      }
    }
    setTransferDialog(prev => ({ ...prev, open: false }));
    // Control Limits, decided not overlooked: if core:transferChore is hidden
    // while this PIN modal is up, the transfer still completes on verification.
    // The parent initiated it while the control was visible, and Control Limits
    // is visibility rather than a security boundary, so interrupting an action
    // already in flight buys nothing. Do not "fix" this with a ref.
    requirePin(() => reassignChore(schedule.id, targetUserId, extras));
  };

  const toDatetimeLocalString = (date) => {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  };

  const snoozePresetValue = (daysFromNow) => {
    const d = new Date();
    d.setDate(d.getDate() + daysFromNow);
    d.setHours(0, 0, 0, 0);
    return toDatetimeLocalString(d);
  };

  // Read-only, so no PIN.
  const openHistoryDialog = () => {
    const schedule = choreMenu.schedule;
    closeChoreMenu();
    if (schedule) setHistoryDialog({ open: true, schedule });
  };

  const openSnoozeDialog = () => {
    const schedule = choreMenu.schedule;
    closeChoreMenu();
    if (schedule) {
      setSnoozeDialog({ open: true, schedule, until: snoozePresetValue(1) });
    }
  };

  const confirmSnooze = () => {
    const { schedule, until } = snoozeDialog;
    if (!schedule) return;
    const parsed = new Date(until);
    if (!until || Number.isNaN(parsed.getTime())) {
      alert(t('chores:snooze.invalidDate'));
      return;
    }
    setSnoozeDialog(prev => ({ ...prev, open: false }));
    // Same decision as confirmTransfer: hiding core:snoozeChore while this PIN
    // modal is up does not cancel the snooze the parent already confirmed.
    requirePin(async () => {
      try {
        setIsLoading(true);
        await axios.patch(`${API_BASE_URL}/api/chore-schedules/${schedule.id}`, {
          snoozed_until: parsed.toISOString()
        });
        await fetchData();
      } catch (error) {
        console.error('Error snoozing chore:', error);
        alert(error.response?.data?.error || 'Failed to snooze chore');
      } finally {
        setIsLoading(false);
      }
    });
  };

  // The chore the form dialog just saved with Schedule, while its schedules
  // are picked in ScheduleChoreDialog — the same two-step flow as Admin →
  // Chores' Schedule button. Who it is for and when it happens are picked
  // there, with the same save path (one schedule per person, via
  // schedulePayload), so the widget can now do every-N-days, monthly,
  // any-day, repeat-after-completion, keep-until-completed, several people,
  // and joining an existing schedule. Cancelling the schedule step leaves
  // the chore unscheduled, as in Admin; it simply does not show on the wall
  // until it has a schedule.
  const openScheduleForChore = async (saved) => {
    // The full schedule list, for "join one of their schedules" (see the
    // dialogSchedules note above); a failed load only hides that section.
    try {
      const res = await axios.get(`${API_BASE_URL}/api/chore-schedules`);
      setDialogSchedules(Array.isArray(res.data) ? res.data : []);
    } catch (error) {
      console.error('Error fetching schedules for the schedule dialog:', error);
      setDialogSchedules([]);
    }
    setScheduleChore(saved);
  };

  const getUserChoresForToday = (userId) => {
    return schedules
      .filter(schedule => {
        // A split schedule shows in every selected person's column: the
        // card is the same chore, stamped below with this person's share.
        const splitShare = splitShareFor(schedule, userId);
        if (schedule.user_id !== userId && splitShare === null) return false;
        if (!schedule.visible) return false;
        return shouldShowChoreToday(schedule);
      })
      .map(schedule => {
        const today = getTodayDateString();
        const pending = pendingToggles[`${schedule.id}:${userId}`];
        // A split share is done once the member ticks it — on or after the
        // split's claim date, which the server attaches as
        // split_done_user_ids, so a share ticked yesterday still shows as
        // done today (issue #407). Today's history alone cannot see it.
        const completed = pending !== undefined
          ? pending
          : history.some(h =>
            h.chore_schedule_id === schedule.id &&
            h.user_id === userId &&
            h.date === today
          ) || splitShareDoneFor(schedule, userId, history, today);

        // A split card belongs to this column's person: ticking it is
        // theirs, and the Stars shown are their share — the chore's full
        // Stars stay on the pool card only.
        const splitShare = splitShareFor(schedule, userId);
        return {
          ...schedule,
          user_id: userId,
          ...(splitShare !== null ? { split_share: splitShare } : {}),
          completed,
          pending: pending !== undefined,
          id: schedule.id
        };
      });
  };

  const getBonusChores = () => {
    // The pool is the chores worth points: the server refuses a claim on a
    // schedule with no points ('Only bonus chores can be claimed from the
    // pool'), so a non-bonus unassigned chore must not show claim buttons here.
    return schedules.filter(schedule => schedule.visible && schedule.clam_value > 0);
  };

  const getAvailableBonusChores = () => {
    // A split chore is no longer in the pool: it is already claimed, one
    // share per person, and shows in each person's column instead.
    return getBonusChores().filter(schedule => (schedule.user_id === null || schedule.user_id === 0) && !isSplitSchedule(schedule));
  };

  // `size` and `badge`: the column header draws a smaller avatar and shows the
  // clam total beside the name instead of on the picture.
  const renderUserAvatar = (user, { size = 60, badge = true } = {}) => {
    const handleImageError = (e) => {
      e.target.style.display = 'none';
      e.target.nextSibling.style.display = 'flex';
    };

    let imageUrl = null;
    if (user.profile_picture) {
      if (user.profile_picture.startsWith('data:')) {
        imageUrl = user.profile_picture;
      } else {
        imageUrl = `${API_BASE_URL}/Uploads/users/${user.profile_picture}`;
      }
    }

    // The avatar itself is never hidden — it carries the clam balance, which is
    // how a child reads their own total. Quick-spend being hidden costs it only
    // the handler and the affordances that advertise one.
    return (
      <Box
        sx={{ position: 'relative', display: 'inline-block', cursor: hideQuickSpend ? 'default' : 'pointer' }}
        title={hideQuickSpend ? undefined : t('chores:widget.redeemClamsFor', { name: user.username })}
        onClick={hideQuickSpend ? undefined : () => setQuickSpend({ open: true, user, amount: '', note: '' })}
      >
        {imageUrl ? (
          <>
            <img
              src={imageUrl}
              alt={user.username}
              style={{
                width: size,
                height: size,
                borderRadius: '50%',
                objectFit: 'cover',
                border: '3px solid var(--accent)',
                display: 'block'
              }}
              onError={handleImageError}
            />
            <Avatar
              sx={{
                width: size,
                height: size,
                bgcolor: 'var(--accent)',
                border: '3px solid var(--accent)',
                fontSize: size / 40 + 'rem',
                fontWeight: 'bold',
                display: 'none'
              }}
            >
              {user.username.charAt(0).toUpperCase()}
            </Avatar>
          </>
        ) : (
          <Avatar
            sx={{
              width: size,
              height: size,
              bgcolor: 'var(--accent)',
              border: '3px solid var(--accent)',
              fontSize: size / 40 + 'rem',
              fontWeight: 'bold'
            }}
          >
            {user.username.charAt(0).toUpperCase()}
          </Avatar>
        )}

        {badge && <Chip
          label={t('common:points.amount', { amount: user.clam_total || 0 })}
          size="small"
          sx={{
            position: 'absolute',
            top: -8,
            right: -8,
            bgcolor: 'var(--accent)',
            color: 'white',
            fontSize: '0.7rem',
            height: 24,
            '& .MuiChip-label': {
              px: 1
            }
          }}
        />}
      </Box>
    );
  };

  // A step ticked in a routine's card; the last one completes its chore, so
  // the widget reads everything again. Finishing a routine celebrates, as the
  // Routines plugin did; the board's CelebrationHost applies the household
  // setting and plays one at a time, so finishing the day as well still
  // celebrates once.
  // Past its expiry, a step goes to a parent, whose yes completes the routine.
  const tickRoutineStep = async (day, stepId, done) => {
    const askForRoutine = () => askParent(day.name, async () => {
      const after = await toggleRoutineStep(day, stepId, true, { parentApproved: true });
      if (!after || after.expired) throw new Error('Not approved');
    });
    const schedule = schedules.find((s) => s.id === day.scheduleId);
    if (done && !day.completed && schedule && isExpired(schedule, getTodayDateString(), householdNow())) {
      askForRoutine();
      return;
    }
    const after = await toggleRoutineStep(day, stepId, done);
    if (after?.expired) {
      askForRoutine();
      return;
    }
    if (after?.completed && !day.completed) requestCelebration('chores');
    await fetchData();
  };

  // Complete a whole routine at once, from its card's button while steps
  // remain: tick each remaining step through the normal step path, so the
  // last tick completes the chore with the usual streak/on-time semantics —
  // never a separate force-complete. Past its expiry the parent's yes comes
  // first (issue #279), once, for all the remaining steps. A tap already in
  // flight for this routine is ignored, like an ordinary chore tap.
  const completingRoutinesRef = useRef(new Set());
  const completeRoutine = async (day, schedule, expired) => {
    if (completingRoutinesRef.current.has(schedule.id)) return;
    if (day.steps.every((step) => day.done.includes(step.id))) return;
    completingRoutinesRef.current.add(schedule.id);
    try {
      if (expired) {
        askParent(day.name, async () => {
          const done = await tickRemainingStepsOrThrow(day, toggleRoutineStep);
          if (done.completed) requestCelebration('chores');
        });
        return;
      }
      const done = await tickRemainingSteps(day, toggleRoutineStep);
      if (done === 'expired') {
        // Expired between the check and the tick: ask once, then finish the
        // rest with the parent's yes. Steps already ticked are re-ticked
        // with done=true, which is a no-op for them.
        askParent(day.name, async () => {
          const finished = await tickRemainingStepsOrThrow(day, toggleRoutineStep);
          if (finished.completed) requestCelebration('chores');
        });
        return;
      }
      if (done) {
        if (done.completed) requestCelebration('chores');
        await fetchData();
      }
    } finally {
      completingRoutinesRef.current.delete(schedule.id);
    }
  };

  const renderChoreItem = (schedule) => {
    const routineDay = routineDays[schedule.id];
    const routineView = routineDay ? routineCardView(routineDay, expandedRoutines[schedule.id]) : null;
    const dueStatus = getDueDateStatus(schedule.due_date, getTodayDateString(), schedule.completed);
    // Too late (issue #279): red, with a ✕ where the tick was.
    const expired = !schedule.completed && isExpired(schedule, getTodayDateString(), now);
    // A routine with an end time shows it, so a child knows the deadline:
    // "by 7:20", or "7:00–7:20" with a start time too.
    const endTime = routineDay?.endTime;
    const timeText = endTime
      ? (schedule.due_time
        ? t('chores:routines.timeRange', { start: formatDueTime(schedule.due_time), end: formatDueTime(endTime) })
        : t('chores:routines.byTime', { time: formatDueTime(endTime) }))
      : schedule.due_time ? formatDueTime(schedule.due_time) : '';
    const rowBgColor = schedule.completed
      ? 'rgba(0, 255, 0, 0.1)'
      : expired || dueStatus === 'overdue'
        ? 'var(--hg-error-surface)'
        : dueStatus === 'due'
          ? 'rgba(255, 193, 7, 0.20)'
          : 'transparent';

    return (
      <Box
        key={schedule.id}
        className="chore-card"
        data-schedule-id={schedule.id}
        onContextMenu={(e) => handleCardContextMenu(e, schedule)}
        onPointerDown={(e) => handleCardPointerDown(e, schedule)}
        onPointerMove={handleCardPointerMove}
        onPointerUp={handleCardPointerEnd}
        onPointerLeave={handleCardPointerEnd}
        onPointerCancel={handleCardPointerEnd}
        onClickCapture={handleCardClickCapture}
        sx={{
          // A row in the child's list: a rule above every row but the first,
          // and a red edge, not a red border, when it's too late.
          px: 1.5,
          py: 1.25,
          minHeight: 56,
          '& + .chore-card': { borderTop: '1px solid var(--card-border)' },
          boxShadow: expired ? 'inset 3px 0 0 var(--hg-error)' : 'none',
          bgcolor: rowBgColor,
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          // Keep long-press from triggering text selection / iOS callout.
          userSelect: 'none',
          WebkitUserSelect: 'none',
          WebkitTouchCallout: 'none'
        }}
      >
        <Box sx={{ flex: 1 }}>
          <Typography variant="subtitle2" sx={{ fontWeight: schedule.completed ? 'normal' : 600, fontSize: '0.95rem', lineHeight: 1.3 }}>
            {schedule.title}
            {/* The reward and the time read inline, as text, where they were
                chips: the title stays the loudest thing in the row. */}
            {schedule.clam_value > 0 && (
              <Box component="span" sx={{ ml: 0.75, fontSize: '0.8rem', fontWeight: 700, color: 'var(--accent)', whiteSpace: 'nowrap' }}>
                {t('common:points.gain', { amount: schedule.split_share ?? schedule.clam_value })}
              </Box>
            )}
            {timeText && (expired ? (
              <Chip label={t('chores:expiry.expired')} size="small" color="error" sx={{ ml: 1, fontSize: '0.7rem' }} />
            ) : (
              <Box
                component="span"
                sx={{ ml: 0.75, display: 'inline-flex', alignItems: 'center', gap: 0.25, verticalAlign: 'middle', fontSize: '0.78rem', fontWeight: 500, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}
              >
                {schedule.sound_enabled ? <NotificationsNoneOutlined sx={{ fontSize: 15 }} /> : <AccessTime sx={{ fontSize: 15 }} />}
                {timeText}
              </Box>
            ))}
            {schedule.due_date && (
              <Chip
                label={dueStatus === 'overdue'
                  ? t('chores:widget.overdue')
                  : t('chores:widget.dueOn', { date: formatDueDate(schedule.due_date) })}
                size="small"
                color={dueStatus === 'overdue' ? 'error' : dueStatus === 'due' ? 'warning' : 'default'}
                variant={dueStatus === 'upcoming' || dueStatus === 'none' ? 'outlined' : 'filled'}
                sx={{ ml: 1, fontSize: '0.7rem' }}
              />
            )}
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 0.5 }}>
          {/* The card's button always does something. While steps remain it
              completes the whole routine at once (each step ticked through
              the normal path, so the last one completes the chore); once
              finished it only folds the steps away and back. Unticking a step
              in the opened list reopens the routine with the other ticks
              kept, as it always has. */}
          {routineView ? (
            routineView.completeAll ? (
              <IconButton
                onClick={() => completeRoutine(routineDay, schedule, expired)}
                size="small"
                aria-label={t('chores:routines.completeAll', { name: schedule.title })}
                sx={{ minWidth: 'auto', width: 36, height: 36, color: 'var(--accent)' }}
              >
                <Check fontSize="small" />
              </IconButton>
            ) : (
              <IconButton
                onClick={() => toggleRoutineExpanded(schedule.id)}
                size="small"
                aria-expanded={routineView.stepsShown}
                aria-label={routineView.stepsShown
                  ? t('chores:routines.hideSteps', { name: schedule.title })
                  : t('chores:routines.showSteps', { name: schedule.title })}
                sx={{ minWidth: 'auto', width: 36, height: 36, color: 'var(--text-secondary)' }}
              >
                {routineView.stepsShown ? <ExpandLess fontSize="small" /> : <ExpandMore fontSize="small" />}
              </IconButton>
            )
          ) : (
            <IconButton
              color={schedule.completed ? "secondary" : "primary"}
              disabled={schedule.pending}
              onClick={() => toggleChoreCompletion(schedule, schedule.completed)}
              size="small"
              aria-label={schedule.completed
                ? t('chores:widget.uncompleteAria', { title: schedule.title })
                : expired
                  ? t('chores:expiry.markExpired', { name: schedule.title })
                  : t('chores:widget.completeAria', { title: schedule.title })}
              sx={{
                // Pending: a ring in the accent, or a tint behind the chore's own
                // icon. Too late: solid red. Done: the undo arrow alone.
                minWidth: 'auto',
                width: 36,
                height: 36,
                border: !schedule.completed && !expired && !schedule.icon ? '2px solid rgba(var(--accent-rgb), 0.6)' : '2px solid transparent',
                bgcolor: schedule.completed
                  ? 'transparent'
                  : expired ? 'var(--hg-error)' : schedule.icon ? 'rgba(var(--accent-rgb), 0.16)' : 'transparent',
                color: expired ? 'white' : 'var(--accent)',
                '&:hover': {
                  bgcolor: expired ? 'var(--hg-error)' : 'rgba(var(--accent-rgb), 0.22)',
                }
              }}
            >
              {schedule.completed
                ? <Undo fontSize="small" />
                : expired ? <Close fontSize="small" /> : (schedule.icon
                  ? (
                    <Box
                      component="span"
                      aria-hidden="true"
                      sx={{
                        // Matches the optical weight of the 20px checkmark this
                        // replaces; smaller leaves a conspicuous ring of accent
                        // colour around the glyph.
                        fontSize: '1.15rem',
                        lineHeight: 1,
                        // Emoji carry their own colour, so drop the white tint
                        // the checkmark relies on.
                        filter: 'none',
                      }}
                    >
                      {schedule.icon}
                    </Box>
                  )
                  : <Check fontSize="small" />)}
            </IconButton>
        )}
        </Box>
          {/* Everything under the title spans the whole card: beside the
              button, a description in a narrow column wrapped a word a line. */}
          {schedule.followup_of && (
            // Why it appeared: handed on when someone finished another chore (#241).
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', flexBasis: '100%', fontSize: '0.72rem' }}>
              {t('chores:widget.followupOf', { title: schedule.followup_of })}
            </Typography>
          )}
          {schedule.description && !routineDay && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', flexBasis: '100%', fontSize: '0.75rem' }}>
              {schedule.description}
            </Typography>
          )}
          {routineDay && (
            <Box sx={{ flexBasis: '100%' }}>
              <RoutineSteps day={routineDay} onToggle={tickRoutineStep} expired={expired} expanded={routineView.stepsShown} />
            </Box>
          )}
          {/* Its own line under the title and the button: beside the button,
              seven marks don't fit a narrow column and push the button out. */}
          {showWeek && schedule.user_id ? (
            <Box sx={{ flexBasis: '100%', display: 'flex', gap: '2px', mt: 0.5 }} aria-label={t('chores:history.weekAria', { title: schedule.title })}>
              {choreDays({ rows: weekHistory, schedule, userId: schedule.user_id, today: getTodayDateString(), count: WEEK_DAYS, vacation, timeZone: getServerTimezoneSync() })
                .map((day) => (
                  <ChoreDayMark key={day.date} state={day.state} size={14} label={`${day.date}: ${t(`chores:history.state.${day.state}`)}`} />
                ))}
            </Box>
          ) : null}
      </Box>
    );
  };

  if (loading) {
    return (
      <Box sx={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        p: 2
      }}>
        <Typography variant="h6">{t('chores:widget.loading')}</Typography>
      </Box>
    );
  }

  const availableBonusChores = getAvailableBonusChores();
  // Users the widget will render as columns on this device. Ordering carries
  // through from the server (admin sort_order); the filter only removes.
  const visibleUsers = filterVisibleUsers(users, hiddenUserIds);

  return (
    <>
      <Box sx={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        p: 2
      }}>
        <WidgetHeader icon={<ChecklistOutlined />} title={t('chores:widget.title')}>
          <IconButton
            onClick={() => setShowBonusChores(!showBonusChores)}
            size="small"
            sx={headerIconButtonSx}
            title={showBonusChores ? t('chores:bonus.hide') : t('chores:bonus.show')}
            aria-label={showBonusChores ? t('chores:bonus.hide') : t('chores:bonus.show')}
            aria-pressed={showBonusChores}
          >
            <TollOutlined fontSize="small" />
          </IconButton>
          <IconButton
            onClick={() => setSoundEnabled(!soundEnabled)}
            size="small"
            sx={headerIconButtonSx}
            title={soundEnabled ? t('chores:widget.muteSounds') : t('chores:widget.playSounds')}
            aria-label={soundEnabled ? t('chores:widget.muteSounds') : t('chores:widget.playSounds')}
          >
            {soundEnabled ? <VolumeUpOutlined fontSize="small" /> : <VolumeOffOutlined fontSize="small" />}
          </IconButton>
          <IconButton
            onClick={() => setShowWeek(!showWeek)}
            size="small"
            sx={headerIconButtonSx}
            title={showWeek ? t('chores:history.hideWeek') : t('chores:history.showWeek')}
            aria-label={showWeek ? t('chores:history.hideWeek') : t('chores:history.showWeek')}
            aria-pressed={showWeek}
          >
            {showWeek ? <Star fontSize="small" /> : <StarBorder fontSize="small" />}
          </IconButton>
          <IconButton
            onClick={() => setShowPrizesModal(true)}
            size="small"
            sx={headerIconButtonSx}
            title={t('chores:widget.openPrizes')}
            aria-label={t('chores:widget.openPrizes')}
          >
            <RedeemOutlined fontSize="small" />
          </IconButton>
          <IconButton
            onClick={(event) => setSettingsAnchor(event.currentTarget)}
            size="small"
            aria-label={t('chores:visibility.openSettings')}
            title={t('chores:visibility.openSettings')}
            sx={headerIconButtonSx}
          >
            <SettingsOutlined fontSize="small" />
          </IconButton>
          {!hideAddChore && (
            <Button
              startIcon={<Add />}
              onClick={() => setShowAddDialog(true)}
              size="small"
              sx={{ ...headerMainButtonSx, ml: 0.5 }}
            >
              {t('chores:widget.addChore')}
            </Button>
          )}
        </WidgetHeader>

        <Box ref={columnsRef} sx={{ display: 'flex', gap: 2, overflowX: 'auto', pb: 2, ...columnsFadeSx }}>
          <Box sx={{
            display: 'flex',
            gap: 2,
            pb: 2,
            justifyContent: 'space-evenly',
            alignItems: 'flex-start',
            width: '100%'
          }}>
            {visibleUsers.length === 0 && !showBonusChores && (
              // Wall display fallback — a blank widget looks like a crash. Tell
              // the user where to bring someone back.
              <Box sx={{
                flex: '1 1 0',
                minWidth: '180px',
                border: '2px dashed var(--card-border)',
                borderRadius: 'var(--hg-radius-md)',
                p: 3,
                textAlign: 'center'
              }}>
                <Typography variant="subtitle1" sx={{ fontWeight: 'bold', mb: 1 }}>
                  {t('chores:visibility.allHiddenTitle')}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {t('chores:visibility.allHiddenBody')}
                </Typography>
              </Box>
            )}
            {visibleUsers.map(user => {
              const userChores = getUserChoresForToday(user.id);
              const completedChores = userChores.filter(c => c.completed && countsTowardDailyBonus(c)).length;
              const totalRegularChores = userChores.filter(c => countsTowardDailyBonus(c)).length;
              const allRegularChoresCompleted = totalRegularChores > 0 && completedChores === totalRegularChores;

              return (
                <Box
                  key={user.id}
                  data-chore-user-id={user.id}
                  sx={{
                    // Columns share the widget's width, so titles fit on a line;
                    // past a readable width, extra room goes between them.
                    flex: '1 1 0',
                    minWidth: '200px',
                    maxWidth: '420px',
                    borderRadius: 'var(--hg-radius-md)',
                    p: 0.5,
                    bgcolor: allRegularChoresCompleted ? 'rgba(0, 255, 0, 0.05)' : 'transparent',
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  {/* One row: the picture, the name, and the clam total beside
                      it, where the column used to stack them. */}
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, px: 0.5, pb: 1.25 }}>
                    {renderUserAvatar(user, { size: 44, badge: false })}
                    <Typography variant="subtitle1" sx={{ fontSize: '1.0625rem', fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {user.username}
                    </Typography>
                    <Box
                      component="span"
                      sx={{
                        ml: 'auto',
                        flex: 'none',
                        fontSize: '0.85rem',
                        fontWeight: 600,
                        fontVariantNumeric: 'tabular-nums',
                        color: 'var(--text-secondary)',
                        bgcolor: 'rgba(var(--accent-rgb), 0.12)',
                        borderRadius: '999px',
                        px: 1.25,
                        py: 0.25,
                      }}
                    >
                      {t('common:points.amount', { amount: user.clam_total || 0 })}
                    </Box>
                  </Box>
                  {allRegularChoresCompleted && (
                    <Chip
                      label={t('chores:widget.allDone', { count: dailyClamReward })}
                      color="success"
                      size="small"
                      sx={{ alignSelf: 'flex-start', ml: 0.5, mb: 1 }}
                    />
                  )}

                  <Box sx={{ flex: 1, overflowY: 'auto', minHeight: 0, width: '100%' }}>
                    {userChores.length === 0 ? (
                      <Typography variant="body2" sx={{ textAlign: 'center', py: 1, color: 'var(--text)', opacity: 0.6 }}>
                        {t('chores:widget.noChoresToday')}
                      </Typography>
                    ) : (
                      // One list per child, rows split by a rule, where each
                      // chore used to be a card of its own.
                      <Box sx={{ border: '1px solid var(--card-border)', borderRadius: 'var(--hg-radius-md)', overflow: 'hidden' }}>
                        {userChores.map(schedule => renderChoreItem(schedule))}
                      </Box>
                    )}
                  </Box>
                </Box>
              );
            })}

            {showBonusChores && (
              <Box
                sx={{
                  flex: '1 1 0',
                  minWidth: '180px',
                  maxWidth: '250px',
                  border: '2px solid var(--accent)',
                  borderRadius: 'var(--hg-radius-md)',
                  p: 2,
                  bgcolor: 'rgba(var(--accent-rgb), 0.05)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center'
                }}
              >
                <Typography variant="subtitle1" sx={{ textAlign: 'center', mb: 2, color: 'var(--accent)', fontSize: '0.9rem', fontWeight: 'bold' }}>
                  {t('chores:bonus.heading')}
                </Typography>

                <Typography variant="subtitle2" sx={{ mb: 1, fontWeight: 'bold' }}>
                  {t('chores:bonus.available')}
                </Typography>
                <Box sx={{ flex: 1, overflowY: 'auto', mb: 2, minHeight: 0, width: '100%' }}>
                  {availableBonusChores.length === 0 ? (
                    <Typography variant="body2" color="text.secondary" sx={{ textAlign: 'center', py: 1 }}>
                      {t('chores:bonus.noneAvailable')}
                    </Typography>
                  ) : (
                    availableBonusChores.map(schedule => (
                      <Box
                        key={schedule.id}
                        onContextMenu={(e) => handleBonusCardContextMenu(e, schedule)}
                        onPointerDown={(e) => handleBonusCardPointerDown(e, schedule)}
                        onPointerMove={handleBonusCardPointerMove}
                        onPointerUp={handleBonusCardPointerEnd}
                        onPointerLeave={handleBonusCardPointerCancel}
                        onPointerCancel={handleBonusCardPointerCancel}
                        onClickCapture={handleBonusCardClickCapture}
                        sx={{
                          p: 1,
                          border: '1px solid var(--accent)',
                          borderRadius: 'var(--hg-radius-sm)',
                          mb: 1,
                          bgcolor: 'rgba(var(--accent-rgb), 0.1)',
                          // Keep a hold from triggering text selection / iOS callout.
                          userSelect: 'none',
                          WebkitUserSelect: 'none',
                          WebkitTouchCallout: 'none'
                        }}
                      >
                        <Typography variant="subtitle2">
                          {schedule.title}
                          <Chip
                            label={t('common:points.amount', { amount: schedule.clam_value })}
                            size="small"
                            sx={{ ml: 1, bgcolor: 'var(--accent)', color: 'white' }}
                          />
                        </Typography>
                        {schedule.description && (
                          <Typography variant="caption" color="text.secondary">
                            {schedule.description}
                          </Typography>
                        )}
                        {/* Only the people it is offered to (issue #403). */}
                        <Box sx={{ mt: 1, display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                          {users.filter(user => canClaimBonusChore(schedule, user.id)).map(user => (
                            <Button
                              key={user.id}
                              size="small"
                              variant="outlined"
                              onClick={() => assignBonusChore(schedule.id, user.id)}
                              sx={{ fontSize: '0.7rem', minWidth: 'auto', px: 1 }}
                            >
                              {user.username}
                            </Button>
                          ))}
                        </Box>
                      </Box>
                    ))
                  )}
                </Box>
              </Box>
            )}
          </Box>
        </Box>

        <Dialog
          open={showPrizesModal}
          onClose={() => {
            setShowPrizesModal(false);
            setSplitDraft({ offerId: null, userIds: [] });
          }}
          maxWidth="sm"
          fullWidth
        >
          <DialogTitle>
            {/* component="div" because DialogTitle already renders an <h2>;
                without it this nests an <h6> inside it, which React reports as
                a hydration error. ClamValueModal and TabIconModal already do
                this — this one was the odd one out. */}
            <Typography variant="h6" component="div" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              {t('chores:prizeStore.title')}
            </Typography>
          </DialogTitle>
          <DialogContent>
            {prizeOffers.filter((offer) => offer.status === 'requested' || !offer.paused).length === 0 ? (
              <Typography variant="body1" color="text.secondary" sx={{ py: 2, textAlign: 'center' }}>
                {t('chores:prizeStore.empty')}
              </Typography>
            ) : (
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 1 }}>
                {prizeOffers.filter((offer) => offer.status === 'requested').length > 0 && (
                  <Typography variant="subtitle2" sx={{ fontWeight: 'bold', opacity: 0.7 }}>
                    {t('chores:prizeStore.waitingForParent')}
                  </Typography>
                )}
                {prizeOffers.filter((offer) => offer.status === 'requested').map((offer) => (
                  <Box
                    key={offer.id}
                    sx={{
                      p: 2,
                      border: '1px solid var(--accent)',
                      borderRadius: 'var(--hg-radius-md)',
                      bgcolor: 'rgba(var(--accent-rgb), 0.1)'
                    }}
                  >
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
                      <Typography variant="h6" sx={{ fontWeight: 'bold' }}>{offer.name}</Typography>
                      <Chip label={t('common:points.amount', { amount: offer.clam_cost })} sx={{ bgcolor: 'var(--accent)', color: 'white', fontWeight: 'bold' }} />
                    </Box>
                    {offer.description && (
                      <Typography variant="body2" color="text.secondary" sx={{ mb: 1, whiteSpace: 'pre-line' }}>
                        {offer.description}
                      </Typography>
                    )}
                    <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                      {/* Composed from fragments rather than one interpolated
                          string so the names can stay bold. */}
                      {t('chores:prizeStore.requestedByLabel')} <strong>{offer.requested_by_name}</strong>
                      {(offer.split_user_ids || []).length > 0 && (() => {
                        const coNames = offer.split_user_ids
                          .map((id) => users.find((u) => u.id === id)?.username)
                          .filter(Boolean);
                        const share = Math.floor(offer.clam_cost / (offer.split_user_ids.length + 1));
                        return <> {t('chores:prizeStore.splittingWithLabel')} <strong>{coNames.join(', ')}</strong> {t('chores:prizeStore.eachShareSuffix', { share })}</>;
                      })()}
                    </Typography>
                    <Box sx={{ display: 'flex', gap: 1 }}>
                      {/* Parent verdict only. The child's own "cancel request"
                          below stays: it is how they take back a request on a
                          display that cannot approve it. */}
                      {!hidePrizeApproval && (
                        <>
                          <Button size="small" variant="contained" startIcon={<Check />} onClick={() => approvePrizeOffer(offer.id)}>
                            {t('chores:prizeStore.approve')}
                          </Button>
                          <Button size="small" variant="outlined" color="error" onClick={() => declinePrizeOffer(offer.id)}>
                            {t('chores:prizeStore.decline')}
                          </Button>
                        </>
                      )}
                      {/* Pushed right only while it shares the row with the
                          verdict buttons; alone it sits where any lone button
                          would. */}
                      <Button size="small" onClick={() => cancelPrizeRequest(offer.id)} sx={{ ml: hidePrizeApproval ? 0 : 'auto', opacity: 0.7 }}>
                        {t('chores:prizeStore.cancelRequest')}
                      </Button>
                    </Box>
                  </Box>
                ))}

                {prizeOffers.filter((offer) => offer.status === 'available' && !offer.paused).length > 0 && (
                  <Typography variant="subtitle2" sx={{ fontWeight: 'bold', opacity: 0.7 }}>
                    {t('chores:prizeStore.onTheShelf')}
                  </Typography>
                )}
                {prizeOffers.filter((offer) => offer.status === 'available' && !offer.paused).map((offer) => (
                  <Box
                    key={offer.id}
                    sx={{
                      p: 2,
                      border: '1px solid var(--card-border)',
                      borderRadius: 'var(--hg-radius-md)',
                      bgcolor: 'rgba(var(--accent-rgb), 0.05)'
                    }}
                  >
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
                      <Typography variant="h6" sx={{ fontWeight: 'bold' }}>
                        {offer.name}{offer.repeatable ? ' 🔁' : ''}
                      </Typography>
                      <Chip label={t('common:points.amount', { amount: offer.clam_cost })} sx={{ bgcolor: 'var(--accent)', color: 'white', fontWeight: 'bold' }} />
                    </Box>
                    {offer.description && (
                      <Typography variant="body2" color="text.secondary" sx={{ mb: 1, whiteSpace: 'pre-line' }}>
                        {offer.description}
                      </Typography>
                    )}
                    {splitDraft.offerId === offer.id ? (() => {
                      const count = splitDraft.userIds.length;
                      const share = count > 0 ? Math.floor(offer.clam_cost / count) : offer.clam_cost;
                      const discounted = count > 0 ? offer.clam_cost - share * count : 0;
                      return (
                        <>
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                            <Typography variant="body2" color="text.secondary">{t('chores:prizeStore.splittingBetween')}</Typography>
                            {users.map((user) => {
                              const selected = splitDraft.userIds.includes(user.id);
                              return (
                                <Chip
                                  key={user.id}
                                  label={`${user.username} (${user.clam_total || 0})`}
                                  size="small"
                                  color={selected ? 'primary' : 'default'}
                                  variant={selected ? 'filled' : 'outlined'}
                                  onClick={() => toggleSplitUser(user.id)}
                                  sx={{ cursor: 'pointer' }}
                                />
                              );
                            })}
                          </Box>
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1, flexWrap: 'wrap' }}>
                            <Button
                              size="small"
                              variant="contained"
                              disabled={count < 2}
                              onClick={() => requestPrizeOffer(offer.id, splitDraft.userIds[0], splitDraft.userIds.slice(1))}
                            >
                              {t('chores:prizeStore.requestSplit')}
                            </Button>
                            <Button size="small" onClick={() => toggleSplitMode(offer.id)} sx={{ opacity: 0.7 }}>
                              {t('common:actions.cancel')}
                            </Button>
                            <Typography variant="body2" color="text.secondary" sx={{ ml: 'auto' }}>
                              {count < 2
                                ? t('chores:prizeStore.pickTwoKids')
                                : (discounted > 0
                                  ? t('chores:prizeStore.eachShareDiscounted', { share, discounted })
                                  : t('chores:prizeStore.eachShare', { share }))}
                            </Typography>
                          </Box>
                        </>
                      );
                    })() : (
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                        <Typography variant="body2" color="text.secondary">{t('chores:prizeStore.requestFor')}</Typography>
                        {users.map((user) => (
                          <Chip
                            key={user.id}
                            label={`${user.username} (${user.clam_total || 0})`}
                            size="small"
                            variant={(user.clam_total || 0) >= offer.clam_cost ? 'filled' : 'outlined'}
                            onClick={() => requestPrizeOffer(offer.id, user.id)}
                            sx={{ cursor: 'pointer' }}
                          />
                        ))}
                        {users.length > 1 && (
                          <Button size="small" onClick={() => toggleSplitMode(offer.id)} sx={{ ml: 'auto', whiteSpace: 'nowrap' }}>
                            {t('chores:prizeStore.splitCost')}
                          </Button>
                        )}
                      </Box>
                    )}
                  </Box>
                ))}
              </Box>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setShowPrizesModal(false)} variant="contained">
              {t('common:actions.close')}
            </Button>
          </DialogActions>
        </Dialog>

        <Dialog open={quickSpend.open} onClose={() => setQuickSpend({ open: false, user: null, amount: '', note: '' })} maxWidth="xs" fullWidth>
          <DialogTitle>
            {t('chores:quickSpend.title', { name: quickSpend.user?.username || '' })}
          </DialogTitle>
          <DialogContent>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
              {t('chores:quickSpend.balanceLabel')} <strong>{t('chores:quickSpend.clamCount', { count: quickSpend.user?.clam_total || 0 })}</strong>{t('chores:quickSpend.balanceHint')}
            </Typography>

            {(() => {
              const parsed = parseInt(quickSpend.amount, 10) || 0;
              const overspent = parsed > (quickSpend.user?.clam_total || 0);
              return (
                <Typography
                  variant="h3"
                  sx={{
                    textAlign: 'center',
                    fontWeight: 'bold',
                    my: 1,
                    color: overspent ? 'error.main' : (parsed > 0 ? 'var(--accent)' : 'var(--text-secondary)'),
                    transition: 'color 0.2s ease',
                  }}
                >
                  {t('common:points.amount', { amount: parsed > 0 ? quickSpend.amount : 0 })}
                </Typography>
              );
            })()}

            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 1.5, mb: 2 }}>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((num) => (
                <Button
                  key={num}
                  variant="contained"
                  onClick={() => quickSpendDigit(num.toString())}
                  sx={{
                    height: 52,
                    fontSize: '1.4rem',
                    fontWeight: 'bold',
                    background: 'linear-gradient(135deg, var(--accent) 0%, var(--secondary) 100%)',
                  }}
                >
                  {num}
                </Button>
              ))}
              <Button
                variant="outlined"
                onClick={() => setQuickSpend((prev) => ({ ...prev, amount: '' }))}
                sx={{ height: 52, fontWeight: 'bold', borderColor: 'var(--accent)', color: 'var(--accent)' }}
              >
                {t('common:actions.clear')}
              </Button>
              <Button
                variant="contained"
                onClick={() => quickSpendDigit('0')}
                sx={{
                  height: 52,
                  fontSize: '1.4rem',
                  fontWeight: 'bold',
                  background: 'linear-gradient(135deg, var(--accent) 0%, var(--secondary) 100%)',
                }}
              >
                0
              </Button>
              <IconButton
                onClick={quickSpendBackspace}
                aria-label={t('common:actions.backspace')}
                sx={{
                  height: 52,
                  borderRadius: 'var(--hg-radius-sm)',
                  border: '2px solid var(--accent)',
                  color: 'var(--accent)',
                }}
              >
                <Backspace />
              </IconButton>
            </Box>

            <TextField
              fullWidth
              label={t('chores:quickSpend.whatFor')}
              placeholder={t('chores:quickSpend.whatForPlaceholder')}
              value={quickSpend.note}
              onChange={(e) => setQuickSpend((prev) => ({ ...prev, note: e.target.value }))}
            />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setQuickSpend({ open: false, user: null, amount: '', note: '' })}>{t('common:actions.cancel')}</Button>
            <Button
              variant="contained"
              disabled={
                !quickSpend.amount
                || parseInt(quickSpend.amount, 10) <= 0
                || parseInt(quickSpend.amount, 10) > (quickSpend.user?.clam_total || 0)
              }
              onClick={confirmQuickSpend}
            >
              {t('chores:quickSpend.confirm')}
            </Button>
          </DialogActions>
        </Dialog>

        {celebration && (
          <PrizeCelebration
            username={celebration.username}
            prizeName={celebration.prizeName}
            onDismiss={() => setCelebration(null)}
          />
        )}

        {/* Add Chore is the same dialog as Admin → Chores' New Chore button
            (ChoreFormDialog.jsx): identity and follow-ups, then Schedule,
            which Enter does too (scheduleOnly: a chore saved without a
            schedule would not show on the wall). There is no toast system on the dashboard, so only errors surface
            (as an alert, as the widget's other error paths do); a successful
            save simply closes the dialog and the chore appears. */}
        <ChoreFormDialog
          open={showAddDialog}
          chore={null}
          chores={chores.filter((c) => !c.routine_id)}
          users={users}
          scheduleOnly
          onClose={() => setShowAddDialog(false)}
          onSaved={() => fetchData()}
          onSchedule={openScheduleForChore}
          showMessage={(type, message) => { if (type === 'error') alert(message); }}
        />


        {/* Who it is for and when it happens: the Admin → Chores schedule
            flow, for the chore just created above. Its saves go through the
            same schedulePayload as Admin, and onChanged reloads the widget.
            There is no toast system on the dashboard, so only errors surface
            (as an alert, as the widget's other error paths do); a successful
            save simply closes the dialog and the chore appears. */}
        <ScheduleChoreDialog
          chore={scheduleChore}
          users={users}
          schedules={dialogSchedules}
          onClose={() => setScheduleChore(null)}
          onChanged={fetchData}
          showMessage={(type, message) => { if (type === 'error') alert(message); }}
        />

        {/* Long-press / right-click chore menu */}
        <Menu
          open={Boolean(choreMenu.position)}
          onClose={handleChoreMenuClose}
          anchorReference="anchorPosition"
          anchorPosition={choreMenu.position || undefined}
        >
          {!hideTransferChore && choreMenu.schedule?.transferable !== 0 && !splitHasTickedShare(choreMenu.schedule, history) && getTransferTargets(users, choreMenu.schedule?.user_id, '', choreMenu.schedule).length > 0 && (
            <MenuItem onClick={openTransferDialog}>
              <ListItemIcon><SwapHoriz fontSize="small" /></ListItemIcon>
              <ListItemText primary={t('chores:transfer.menuItem')} />
            </MenuItem>
          )}
          {!hideSnoozeChore && choreMenu.schedule?.can_snooze !== 0 && (
            <MenuItem onClick={openSnoozeDialog}>
              <ListItemIcon><Snooze fontSize="small" /></ListItemIcon>
              <ListItemText primary={t('chores:snooze.menuItem')} />
            </MenuItem>
          )}
          {Boolean(choreMenu.schedule?.user_id) && (
            <MenuItem onClick={openHistoryDialog}>
              <ListItemIcon><History fontSize="small" /></ListItemIcon>
              <ListItemText primary={t('chores:history.menuItem')} />
            </MenuItem>
          )}
        </Menu>

        <ChoreHistoryDialog
          open={historyDialog.open}
          onClose={() => setHistoryDialog({ open: false, schedule: null })}
          schedule={historyDialog.schedule}
          user={users.find((u) => u.id === historyDialog.schedule?.user_id)}
          vacation={vacation}
        />

        {/* Transfer chore dialog */}
        <Dialog
          open={transferDialog.open}
          onClose={() => setTransferDialog(prev => ({ ...prev, open: false }))}
          maxWidth="xs"
          fullWidth
        >
          <DialogTitle>{t('chores:transfer.title', { title: transferDialog.schedule?.title })}</DialogTitle>
          <DialogContent>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
              {t('chores:transfer.dialogTitle')}
            </Typography>
            <List dense>
              {getTransferTargets(users, transferDialog.schedule?.user_id, t('chores:schedules.unassignedBonusChore'), transferDialog.schedule)
                .map(user => (
                  <ListItemButton
                    key={user.id}
                    selected={transferDialog.targetUserId === user.id}
                    onClick={() => setTransferDialog(prev => ({ ...prev, targetUserId: user.id }))}
                  >
                    <ListItemAvatar>
                      <Avatar sx={{ width: 32, height: 32, bgcolor: 'var(--accent)' }}>
                        {user.isBonus ? '🧺' : user.username?.charAt(0).toUpperCase()}
                      </Avatar>
                    </ListItemAvatar>
                    <ListItemText
                      primary={user.username}
                      secondary={!user.isBonus && isUserDayComplete(user.id) ? 'All chores done today' : null}
                    />
                  </ListItemButton>
                ))}
            </List>
            {transferDialog.targetUserId !== null && transferDialog.targetUserId !== undefined && transferDialog.targetUserId !== 0 && isUserDayComplete(transferDialog.targetUserId) && (
              <Box sx={{ mt: 1, p: 1.5, border: '1px solid var(--card-border)', borderRadius: 'var(--hg-radius-md)' }}>
                <Typography variant="body2" sx={{ mb: 1 }}>
                  {t('chores:transfer.alreadyFinished')}
                </Typography>
                <RadioGroup
                  value={transferDialog.mode}
                  onChange={(e) => setTransferDialog(prev => ({ ...prev, mode: e.target.value }))}
                >
                  <FormControlLabel value="revoke" control={<Radio size="small" />} label={t('chores:transfer.revokeAndAssign')} />
                  <FormControlLabel value="keep" control={<Radio size="small" />} label={t('chores:transfer.keepAndAssign')} />
                </RadioGroup>
                {transferDialog.mode === 'keep' && (
                  <TextField
                    type="number"
                    size="small"
                    label={t('chores:transfer.bonusWhenCompleted')}
                    value={transferDialog.bonus}
                    onChange={(e) => setTransferDialog(prev => ({ ...prev, bonus: e.target.value }))}
                    slotProps={{ htmlInput: { min: 0 } }}
                    sx={{ mt: 1 }}
                  />
                )}
              </Box>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setTransferDialog(prev => ({ ...prev, open: false }))}>{t('common:actions.cancel')}</Button>
            <Button variant="contained" disabled={transferDialog.targetUserId === null || transferDialog.targetUserId === undefined} onClick={confirmTransfer}>
              {t('chores:transfer.confirm')}
            </Button>
          </DialogActions>
        </Dialog>

        {/* Split a bonus chore's Stars among several people */}
        <Dialog
          open={splitDialog.open}
          onClose={(event, reason) => {
            // A hold opens the picker while the finger is still down; the
            // release fires a click that lands on the backdrop and would
            // close it instantly. Ignore backdrop clicks right after opening.
            if (reason === 'backdropClick' && Date.now() - splitDialogOpenedAtRef.current < 700) {
              return;
            }
            closeSplitDialog();
          }}
          maxWidth="xs"
          fullWidth
        >
          <DialogTitle>
            {splitDialog.result
              ? t('chores:bonus.splitDone', { total: splitDialog.result.total })
              : t('chores:bonus.splitTitle', { title: splitDialog.schedule?.title })}
          </DialogTitle>
          <DialogContent>
            {splitDialog.result ? (
              <>
                <List dense>
                  {splitDialog.result.parts.map((part, index) => (
                    <ListItem key={index}>
                      <ListItemText
                        primary={part.username}
                        secondary={t('common:points.amount', { amount: part.stars })}
                      />
                    </ListItem>
                  ))}
                </List>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                  {t('chores:bonus.splitUndoHint')}
                </Typography>
              </>
            ) : (
              <>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                  {t('chores:bonus.splitHint')}
                </Typography>
                <List dense>
                  {/* Only the people it is offered to (issue #403): the
                      server refuses anyone else with CHORE_NOT_OFFERED, so
                      they are left out here rather than shown and refused. */}
                  {users.filter((user) => canClaimBonusChore(splitDialog.schedule, user.id)).map((user) => {
                    const selectedIndex = splitDialog.userIds.indexOf(user.id);
                    const selected = selectedIndex !== -1;
                    const shares = splitStars(splitDialog.schedule?.clam_value || 0, splitDialog.userIds.length);
                    const share = selected ? shares[selectedIndex] : null;
                    // A share of 0 Stars is not a bonus chore: no more picks
                    // once the people count reaches the Stars, so the
                    // server's 0-Star refusal is never the first thing a
                    // picker sees.
                    const atCap = !selected && splitDialog.userIds.length >= (splitDialog.schedule?.clam_value || 0);
                    // Someone holding an open bonus chore cannot take
                    // another one — the server refuses them the same way.
                    const alreadyHasBonus = !selected && hasOutstandingBonusChore(schedules, history, user.id, getTodayDateString());
                    const disabled = atCap || alreadyHasBonus;
                    return (
                      <ListItemButton key={user.id} selected={selected} disabled={disabled} onClick={() => toggleBonusSplitUser(user.id)}>
                        <ListItemAvatar>
                          <Avatar sx={{ width: 32, height: 32, bgcolor: 'var(--accent)' }}>
                            {user.username?.charAt(0).toUpperCase()}
                          </Avatar>
                        </ListItemAvatar>
                        <ListItemText
                          primary={user.username}
                          secondary={selected
                            ? t('common:points.amount', { amount: share })
                            : alreadyHasBonus ? t('chores:bonus.alreadyHasBonus') : null}
                        />
                        <Checkbox checked={selected} tabIndex={-1} disableRipple edge="end" inputProps={{ readOnly: true }} />
                      </ListItemButton>
                    );
                  })}
                </List>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                  {splitDialog.userIds.length < 2
                    ? t('chores:bonus.splitNeedTwo')
                    : t('chores:bonus.splitPreview', { total: splitDialog.schedule?.clam_value || 0, count: splitDialog.userIds.length })}
                </Typography>
              </>
            )}
          </DialogContent>
          <DialogActions>
            {splitDialog.result ? (
              <Button variant="contained" onClick={closeSplitDialog}>{t('common:actions.close')}</Button>
            ) : (
              <>
                <Button onClick={closeSplitDialog}>{t('common:actions.cancel')}</Button>
                <Button variant="contained" disabled={splitDialog.userIds.length < 2} onClick={confirmSplit}>
                  {t('chores:bonus.splitConfirm')}
                </Button>
              </>
            )}
          </DialogActions>
        </Dialog>

        {/* Snooze chore dialog */}
        <Dialog
          open={snoozeDialog.open}
          onClose={() => setSnoozeDialog(prev => ({ ...prev, open: false }))}
          maxWidth="xs"
          fullWidth
        >
          <DialogTitle>{t('chores:snooze.title', { title: snoozeDialog.schedule?.title })}</DialogTitle>
          <DialogContent>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              {t('chores:snooze.explanation')}
            </Typography>
            <Box sx={{ display: 'flex', gap: 1, mb: 2 }}>
              <Chip label={t('chores:snooze.tomorrow')} size="small" onClick={() => setSnoozeDialog(prev => ({ ...prev, until: snoozePresetValue(1) }))} />
              <Chip label={t('chores:snooze.inThreeDays')} size="small" onClick={() => setSnoozeDialog(prev => ({ ...prev, until: snoozePresetValue(3) }))} />
              <Chip label={t('chores:snooze.nextWeek')} size="small" onClick={() => setSnoozeDialog(prev => ({ ...prev, until: snoozePresetValue(7) }))} />
            </Box>
            <TextField
              fullWidth
              type="datetime-local"
              label={t('chores:snooze.until')}
              value={snoozeDialog.until}
              onChange={(e) => setSnoozeDialog(prev => ({ ...prev, until: e.target.value }))}
              slotProps={{ inputLabel: { shrink: true } }}
            />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setSnoozeDialog(prev => ({ ...prev, open: false }))}>{t('common:actions.cancel')}</Button>
            <Button variant="contained" onClick={confirmSnooze}>{t('chores:snooze.confirm')}</Button>
          </DialogActions>
        </Dialog>

        {/* Per-device settings: which users this display shows */}
        <Popover
          open={Boolean(settingsAnchor)}
          anchorEl={settingsAnchor}
          onClose={() => setSettingsAnchor(null)}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
          transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        >
          <Box sx={{ p: 2, minWidth: 260, maxHeight: '80vh', overflowY: 'auto' }}>
            <Typography variant="h6" sx={{ mb: 1 }}>
              {t('chores:visibility.heading')}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5 }}>
              {t('chores:visibility.helper')}
            </Typography>
            {users.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                {t('chores:visibility.noUsers')}
              </Typography>
            ) : (
              <FormGroup>
                {users.map((user) => {
                  const hidden = hiddenUserIds.map(Number).includes(Number(user.id));
                  return (
                    <FormControlLabel
                      key={user.id}
                      control={
                        <Switch
                          size="small"
                          checked={!hidden}
                          onChange={() => setHiddenUserIds((prev) =>
                            pruneHiddenUserIds(toggleHiddenUserId(prev, user.id), users)
                          )}
                        />
                      }
                      label={user.username}
                    />
                  );
                })}
              </FormGroup>
            )}
          </Box>
        </Popover>

        <LateApprovalDialog
          open={Boolean(lateApproval)}
          name={lateApproval?.name || ''}
          onNo={() => setLateApproval(null)}
          onYes={approveLate}
        />

        {/* Admin PIN confirmation for transfer/snooze */}
        <PinModal
          open={pinGate.open}
          onClose={() => setPinGate({ open: false, onSuccess: null })}
          onVerify={handlePinVerify}
          title={t('common:pin.confirmWithAdminPin')}
          allowRemember
        />
      </Box>

      <LoadingBackdrop open={isLoading} />
    </>
  );
};

export default ChoreWidget;
