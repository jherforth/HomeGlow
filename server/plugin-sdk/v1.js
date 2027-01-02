/**
 * HomeGlow Plugin SDK v1 (issue #105).
 *
 * Load from a plugin widget with:
 *   <script src="/plugin-sdk/v1.js"></script>
 *
 * Requires an embedded manifest (the server injects window.__HOMEGLOW_PLUGIN__
 * when serving manifest plugins). Plain HTML widgets can load this file too —
 * HomeGlow.pluginId is just null and storage calls reject.
 */
(function () {
  'use strict';

  var API_BASE = '/api/plugin/v1';
  // The dashboard passes the display's device name on the iframe URL so
  // device-scoped settings resolve correctly.
  var deviceName = new URLSearchParams(window.location.search).get('device');

  // Resolved lazily so the SDK works no matter where its <script> tag sits
  // relative to the server-injected identity script.
  function getPlugin() {
    return window.__HOMEGLOW_PLUGIN__ || null;
  }

  function requirePluginId() {
    var plugin = getPlugin();
    if (!plugin || !plugin.id) {
      throw new Error('HomeGlow SDK: this widget has no plugin manifest, so it has no platform namespace.');
    }
    return plugin.id;
  }

  function withDevice(path) {
    return deviceName ? path + '?device=' + encodeURIComponent(deviceName) : path;
  }

  // Core events (issue #105 Phase 3) arrive as postMessages from the dashboard
  // that embeds this widget. The dashboard and API may be different origins
  // (dev mode, split deployments), so the trust check is "sent by my embedding
  // parent", not an origin string comparison. Only events declared in the
  // plugin manifest are forwarded, so HomeGlow.on() never sees undeclared
  // events.
  var eventHandlers = {};

  // Theme (issue #179). The dashboard applies the picked interface colors to
  // its own root at runtime; this document only gets the static stylesheet.
  // The wrapper posts the current theme and colors on every load of the frame
  // and on every change, and they are written here under the same variable
  // names, so var(--accent) in plugin CSS follows the pick. Values are
  // validated before they touch the stylesheet: a color is a hex literal, the
  // triplet is three decimal bytes, the theme is one of the two names.
  var HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
  var RGB_TRIPLET = /^\d{1,3}, \d{1,3}, \d{1,3}$/;
  var THEME_VARIABLES = [['primary', '--primary'], ['secondary', '--secondary'], ['accent', '--accent']];
  // Version 2 adds the theme's role tokens: colors, radii, type and meters,
  // named for what a thing does, so plugin CSS written against them follows
  // every theme. The list matches the dashboard's (PLUGIN_ROLE_TOKENS in
  // client/src/utils/pluginThemeBridge.js); a server test holds them equal.
  // Values are checked as theme tokens are: no way out of a declaration,
  // nothing fetched.
  var ROLE_TOKENS = [
    '--background', '--surface', '--card-bg', '--text', '--text-secondary', '--border',
    '--success', '--warning', '--hg-error',
    '--hg-radius-sm', '--hg-radius-md', '--hg-radius-lg',
    '--hg-font-body', '--hg-font-heading', '--hg-heading-transform', '--hg-heading-letter-spacing',
    '--hg-meter-track', '--hg-meter-fill', '--hg-meter-thickness', '--hg-meter-cap',
    '--hg-button-bg', '--hg-button-text', '--hg-button-radius', '--hg-button-weight', '--hg-button-quiet-border',
  ];
  var UNSAFE_VALUE = /[;{}<>\\@]|url\s*\(|expression|javascript:/i;
  // A theme's font files come from its installed folder, which the API serves:
  // the same origin as this document.
  var FONT_URL = /^(?:https?:\/\/[^/?#]+)?\/api\/themes\/[a-z0-9][a-z0-9-]{0,63}\/fonts\/[A-Za-z0-9._-]+\.woff2(?:\?[A-Za-z0-9._%:-]*=?[A-Za-z0-9._%:-]*)?$/;
  var FONT_FAMILY = /^[A-Za-z0-9][A-Za-z0-9 -]{0,63}$/;
  var loadedFonts = {};
  var currentTheme = null;
  var themeHandlers = [];
  // How big the dashboard shows this plugin: 'normal', or 'half' / 'full'
  // while it is expanded (client/src/utils/widgetExpand.js).
  var expandSize = 'normal';
  var expandHandlers = [];
  function applyTheme(data) {
    var root = document.documentElement;
    var theme = data.theme === 'light' ? 'light' : (data.theme === 'dark' ? 'dark' : null);
    if (theme) root.setAttribute('data-theme', theme);
    var colors = data.colors && typeof data.colors === 'object' ? data.colors : {};
    THEME_VARIABLES.forEach(function (pair) {
      var value = colors[pair[0]];
      if (typeof value === 'string' && HEX_COLOR.test(value)) root.style.setProperty(pair[1], value);
    });
    if (typeof colors.accentRgb === 'string' && RGB_TRIPLET.test(colors.accentRgb)) {
      root.style.setProperty('--accent-rgb', colors.accentRgb);
    }
    var tokens = {};
    var sent = data.tokens && typeof data.tokens === 'object' ? data.tokens : {};
    ROLE_TOKENS.forEach(function (name) {
      var value = sent[name];
      if (typeof value === 'string' && value.length <= 300 && !UNSAFE_VALUE.test(value)) {
        root.style.setProperty(name, value);
        tokens[name] = value;
      }
    });
    loadFonts(data.fonts);
    currentTheme = { theme: theme, colors: colors, tokens: tokens };
    themeHandlers.slice().forEach(function (handler) {
      try {
        handler(currentTheme);
      } catch (error) {
        console.error('HomeGlow SDK: theme handler failed', error);
      }
    });
  }

  // Registered, not fetched: like an @font-face rule, a FontFace downloads its
  // file only when text uses the family.
  function loadFonts(fonts) {
    if (!Array.isArray(fonts) || typeof FontFace !== 'function' || !document.fonts) return;
    fonts.forEach(function (font) {
      if (!font || !FONT_FAMILY.test(font.family) || !FONT_URL.test(font.url)) return;
      var origin;
      try {
        origin = new URL(font.url, window.location.href).origin;
      } catch (error) {
        return;
      }
      // This page's address, not its origin: the frame is sandboxed with an
      // opaque origin, whose serialization is "null".
      if (origin !== new URL(window.location.href).origin) return;
      var weight = Number(font.weight);
      if (!(weight >= 100 && weight <= 900)) return;
      var style = font.style === 'italic' ? 'italic' : 'normal';
      var key = font.family + '|' + weight + '|' + style + '|' + font.url;
      if (loadedFonts[key]) return;
      loadedFonts[key] = true;
      try {
        document.fonts.add(new FontFace(font.family, 'url("' + font.url + '")', { weight: String(weight), style: style }));
      } catch (error) {
        console.error('HomeGlow SDK: could not register font ' + font.family, error);
      }
    });
  }

  window.addEventListener('message', function (messageEvent) {
    if (messageEvent.source !== window.parent) return;
    var data = messageEvent.data;
    if (data && data.type === 'homeglow:theme') {
      applyTheme(data);
      return;
    }
    if (data && data.type === 'homeglow:expand') {
      var size = data.size === 'half' || data.size === 'full' ? data.size : 'normal';
      if (size === expandSize) return;
      expandSize = size;
      expandHandlers.slice().forEach(function (handler) {
        try {
          handler(size);
        } catch (error) {
          console.error('HomeGlow SDK: expand handler failed', error);
        }
      });
      return;
    }
    if (!data || data.type !== 'homeglow:event' || typeof data.event !== 'string') return;
    var handlers = eventHandlers[data.event];
    if (!handlers) return;
    handlers.slice().forEach(function (handler) {
      try {
        handler(data.payload, { event: data.event, emittedAt: data.emittedAt });
      } catch (error) {
        console.error('HomeGlow SDK: event handler failed for ' + data.event, error);
      }
    });
  });

  function request(method, path, body) {
    var options = { method: method, headers: {} };
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    return fetch(API_BASE + path, options).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch (e) {
          data = text;
        }
        if (!response.ok) {
          var error = new Error((data && data.error) || ('HomeGlow SDK: HTTP ' + response.status));
          error.status = response.status;
          throw error;
        }
        return data;
      });
    });
  }

  function mediaPath(entityId, rest) {
    return '/ha/' + encodeURIComponent(requirePluginId()) + '/media/' + encodeURIComponent(entityId) + rest;
  }

  window.HomeGlow = {
    apiVersion: 'v1',
    get pluginId() {
      var plugin = getPlugin();
      return plugin ? plugin.id : null;
    },

    /**
     * The permissions an admin switched on for this plugin (issue #402),
     * e.g. ['microphone']. Empty until then, so a plugin can say "ask a
     * parent to allow the microphone in Admin → Plugins" instead of failing.
     * The browser may still ask on each display.
     */
    get permissions() {
      var plugin = getPlugin();
      return plugin && Array.isArray(plugin.permissions) ? plugin.permissions.slice() : [];
    },

    /**
     * Subscribe to a core event declared in the plugin manifest, e.g.
     * HomeGlow.on('clam.withdrawn', (payload) => { ... }).
     * Returns an unsubscribe function.
     */
    on: function (event, handler) {
      (eventHandlers[event] = eventHandlers[event] || []).push(handler);
      var self = this;
      return function () { self.off(event, handler); };
    },

    /**
     * The last theme the dashboard sent: { theme: 'dark'|'light', colors: {
     * primary, secondary, accent, accentRgb }, tokens: { '--text': ..., ... } },
     * or null before the first message. CSS that reads var(--accent) or
     * var(--text) needs none of this; it is for canvas drawing and the like.
     */
    get theme() {
      return currentTheme;
    },

    /**
     * Subscribe to theme changes. Called at once with the current theme if one
     * has arrived. Returns an unsubscribe function.
     */
    onTheme: function (handler) {
      themeHandlers.push(handler);
      if (currentTheme) handler(currentTheme);
      return function () {
        var index = themeHandlers.indexOf(handler);
        if (index !== -1) themeHandlers.splice(index, 1);
      };
    },

    /**
     * How big the dashboard shows this plugin right now: 'normal', 'half'
     * (the top half of the page) or 'full' (the whole page). Plugins grow and
     * shrink with their frame on their own; this is for showing more when
     * there is room, as the calendar switches to its month view.
     */
    get expandSize() {
      return expandSize;
    },

    /**
     * Subscribe to the plugin being expanded or put back: handler('normal' |
     * 'half' | 'full'). Called at once with the current size. Returns an
     * unsubscribe function. Older HomeGlows have no onExpand(); check for it
     * first. A plugin that must not expand sets "expand": false in its
     * manifest.
     */
    onExpand: function (handler) {
      expandHandlers.push(handler);
      handler(expandSize);
      return function () {
        var index = expandHandlers.indexOf(handler);
        if (index !== -1) expandHandlers.splice(index, 1);
      };
    },

    /**
     * Ask for the wall's attention. Declare "popover": {} in your
     * manifest and attention('normal') grows your widget in place —
     * same width, downward from its grid spot (upward near the dock),
     * the same frame, so nothing reloads — on displays you're assigned
     * to, quietly: no chime, no wake (a list tapped open). You hear
     * onExpand('half') while it's grown and onExpand('normal') when it
     * goes back, however it was closed (your attention(null), a tap
     * outside it, its shrink button, or the caps below). Declare
     * { "place": "bottom" } or { "place": "top" } instead for a
     * half-screen sheet; that shows a second copy of your plugin, so
     * hand state over through storage. 'high' buys a declared popover
     * nothing: it is clamped to 'normal' and to the declared place.
     * One declared popover shows at a time; it closes itself after
     * five minutes on screen, and past ten minutes on screen in any
     * rolling fifteen a stretch closes once it has had a minute
     * (closing and re-asking doesn't reset the count; waiting or
     * being preempted doesn't count). A fresh ask is never refused
     * for budget — a tap always opens something. After its ✕, asking
     * again reopens it — but reopening within two seconds of the ✕,
     * or a fifth open within fifteen seconds, pauses it briefly, so
     * don't ask on every update. 'urgent' fills the screen, wakes it
     * and chimes (food at target), but only where a takeover rule
     * names this plugin (Admin → Displays → Modes → Takeovers); a
     * declaration alone never grants loud or full. Where a rule also
     * names you, quiet asks ride this declaration and urgent asks
     * ride the rule. attention(null) closes it, as its ✕ does.
     * Options: { size: 'full' | 'half' }.
     * Older HomeGlows have no attention(); check for it first.
     */
    attention: function (level, options) {
      if (!window.parent || window.parent === window) return;
      var valid = level === null || level === 'normal' || level === 'high' || level === 'urgent';
      if (!valid) return;
      var size = options && (options.size === 'full' || options.size === 'half') ? options.size : null;
      window.parent.postMessage({ type: 'homeglow:attention', level: level, size: size }, '*');
    },

    /**
     * Ask the board for its celebration: the theme's confetti, and its cast if
     * it has one, across the whole screen. For a moment worth marking (a list
     * finished, a vote closed). HomeGlow plays at most one per plugin every 15
     * seconds, none while one is playing, and none when the household has
     * turned celebrations off, so this may do nothing. Older HomeGlows have no
     * celebrate(); check for it first.
     */
    celebrate: function () {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'homeglow:celebrate' }, '*');
      }
    },

    /**
     * Send a short notification to the household's phones: those that ticked
     * this plugin in Admin → System → Notifications (in a browser, through
     * ntfy or the Home Assistant app). Needs "notify": true in the manifest.
     * { message, title?, tag?, about?, urgent? }: title defaults to the
     * plugin's name, a tag replaces your last message with that tag, about
     * (a family member's id) lets a phone that hears only some people skip
     * it, and urgent: true rings through a silenced phone where it can (keep
     * it for what can't wait). Resolves { sent }, the number reached. A plugin may
     * send 5 a minute and 30 an hour. Older HomeGlows have no notify(); check
     * for it first.
     */
    notify: function (note) {
      return request('POST', '/notify/' + encodeURIComponent(requirePluginId()), note || {});
    },

    /** Remove a handler added with on(). */
    off: function (event, handler) {
      var handlers = eventHandlers[event];
      if (!handlers) return;
      var index = handlers.indexOf(handler);
      if (index !== -1) handlers.splice(index, 1);
      if (handlers.length === 0) delete eventHandlers[event];
    },

    storage: {
      /** All keys and values for this plugin: -> Promise<object> */
      list: function () {
        return request('GET', '/storage/' + requirePluginId());
      },
      /** One value, or null if the key does not exist. */
      get: function (key) {
        return request('GET', '/storage/' + requirePluginId() + '/' + encodeURIComponent(key))
          .catch(function (error) {
            if (error.status === 404) return null;
            throw error;
          });
      },
      /** Upsert a JSON value under a key. Resolves { success, revision }:
       * the revision is this write's new storage counter. Don't skip
       * plugin.storage.changed events carrying it: one event can stand for
       * several writes, so skipping your own can lose another display's. */
      set: function (key, value) {
        return request('PUT', '/storage/' + requirePluginId() + '/' + encodeURIComponent(key), value);
      },
      /** Delete a key. Resolves false if the key did not exist. */
      remove: function (key) {
        return request('DELETE', '/storage/' + requirePluginId() + '/' + encodeURIComponent(key))
          .then(function () { return true; })
          .catch(function (error) {
            if (error.status === 404) return false;
            throw error;
          });
      },
      /**
       * Atomically add `delta` to the number at dot-separated `path` inside the
       * document stored under `key` (created as {} if missing).
       * -> Promise<{ result, value, revision }> with the new leaf number,
       * full document, and this write's storage revision (see set).
       */
      increment: function (key, path, delta) {
        return request('POST', '/storage/' + requirePluginId() + '/' + encodeURIComponent(key) + '/increment', {
          path: path,
          delta: delta
        });
      }
    },

    /**
     * Home Assistant (issue #252), for a plugin whose manifest declares
     * "homeAssistant": { "entities": [...], "control": true }. HomeGlow keeps
     * the token and checks every call against that list, with the same rules
     * as a panel built in Admin → Dashboard → Home Assistant.
     */
    homeAssistant: {
      /**
       * -> Promise<{ entities: { id: { state, attributes, sensitive } | null },
       * control: [ids it may operate], unit, pinProtection, error? }>.
       * Answered from HomeGlow's live copy, so polling it every 2 seconds
       * costs Home Assistant nothing. Declare "events": ["ha.state"] to be
       * nudged when one of them changes.
       */
      state: function () {
        return request('GET', '/ha/' + encodeURIComponent(requirePluginId()) + '/state');
      },
      /**
       * Operate an entity: action(entityId, 'toggle'), action('light.desk',
       * 'brightness', 40), action('lock.front', 'unlock', undefined, { pin }).
       * Rejects with error.status 401 and error.needsPin when the household
       * PIN is needed. -> Promise<{ ok, entities }>
       */
      action: function (entityId, action, value, options) {
        var body = { entity: entityId, action: action, device: deviceName };
        if (value !== undefined) body.value = value;
        if (options && options.pin) body.pin = String(options.pin);
        return fetch(API_BASE + '/ha/' + encodeURIComponent(requirePluginId()) + '/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        }).then(function (response) {
          return response.json().catch(function () { return {}; }).then(function (data) {
            if (!response.ok) {
              var error = new Error((data && data.error) || ('HomeGlow SDK: HTTP ' + response.status));
              error.status = response.status;
              error.needsPin = !!(data && data.needsPin);
              throw error;
            }
            return data;
          });
        });
      },
      /** The address of a camera's latest snapshot, for an <img>. */
      cameraUrl: function (entityId) {
        return API_BASE + '/ha/' + encodeURIComponent(requirePluginId()) + '/camera/' + encodeURIComponent(entityId) + '?t=' + Date.now();
      },
      /**
       * A declared media player's library, through Home Assistant (whatever
       * the player offers: Music Assistant, Sonos, Spotify ...). Items carry
       * a `key`; play one with action(entityId, 'play_media', item.key).
       */
      media: {
        /** -> Promise<{ title, key, canPlay, items: [{ key, title, kind, canPlay, canOpen, thumb }], more }>. */
        browse: function (entityId, itemKey) {
          return request('GET', mediaPath(entityId, '/browse') + (itemKey ? '?item=' + encodeURIComponent(itemKey) : ''));
        },
        /** Search, and remember the search. -> Promise<{ query, items, more, recent }>. */
        search: function (entityId, query) {
          return request('GET', mediaPath(entityId, '/search') + '?q=' + encodeURIComponent(query));
        },
        /** -> Promise<{ recent: [query, ...] }>, newest first. */
        recent: function (entityId) {
          return request('GET', mediaPath(entityId, '/recent'));
        },
        clearRecent: function (entityId) {
          return request('DELETE', mediaPath(entityId, '/recent'));
        },
        /** The playing item's picture, for an <img>; pass attributes.media_art as `version`. */
        artUrl: function (entityId, version) {
          return API_BASE + mediaPath(entityId, '/art') + '?v=' + encodeURIComponent(version || '');
        }
      }
    },

    settings: {
      /**
       * Effective values for every setting declared in the manifest
       * (manifest default <- stored household value <- stored device value
       * for device-scoped settings). -> Promise<object>
       */
      get: function () {
        return request('GET', withDevice('/settings/' + requirePluginId()));
      },
      /**
       * Write one or more declared settings, e.g. { siphonAmount: 3 }.
       * Values are validated against the manifest schema server-side and
       * routed to their declared scope automatically.
       */
      set: function (values) {
        return request('PUT', withDevice('/settings/' + requirePluginId()), values);
      }
    }
  };
})();
