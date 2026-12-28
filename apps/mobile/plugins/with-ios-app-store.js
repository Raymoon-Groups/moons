const { withInfoPlist, IOSConfig, createRunOncePlugin } = require('expo/config-plugins');

const GOOGLE_CLIENT_SUFFIX = '.apps.googleusercontent.com';

function googleIosScheme() {
  const clientId = (process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID || '').trim();
  if (!clientId.endsWith(GOOGLE_CLIENT_SUFFIX)) return null;
  return `com.googleusercontent.apps.${clientId.slice(0, -GOOGLE_CLIENT_SUFFIX.length)}`;
}

/**
 * iOS-only Info.plist overrides. Must be listed first in app.json so this mod
 * runs after the other plugins have written their values.
 */
function withIosAppStore(config) {
  return withInfoPlist(config, (config) => {
    let plist = config.modResults;

    // Audio is only a foreground notification sound.
    if (Array.isArray(plist.UIBackgroundModes)) {
      const modes = plist.UIBackgroundModes.filter((mode) => mode !== 'audio');
      if (modes.length) plist.UIBackgroundModes = modes;
      else delete plist.UIBackgroundModes;
    }

    // Meta SDK stays off until the user answers the App Tracking Transparency prompt.
    plist.FacebookAutoInitEnabled = false;
    plist.FacebookAutoLogAppEventsEnabled = false;
    plist.FacebookAdvertiserIDCollectionEnabled = false;

    const scheme = googleIosScheme();
    if (scheme && !IOSConfig.Scheme.hasScheme(scheme, plist)) {
      plist = IOSConfig.Scheme.appendScheme(scheme, plist);
    }

    config.modResults = plist;
    return config;
  });
}

module.exports = createRunOncePlugin(withIosAppStore, 'with-ios-app-store', '1.0.0');
