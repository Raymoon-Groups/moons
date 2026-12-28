import { AppState } from 'react-native';
import { isExpoGo } from './expo-runtime';

let trackingAllowed: Promise<boolean> | null = null;

function whenActive(): Promise<void> {
  if (AppState.currentState === 'active') return Promise.resolve();
  return new Promise((resolve) => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        sub.remove();
        resolve();
      }
    });
  });
}

async function requestTracking(): Promise<boolean> {
  if (isExpoGo) return false;
  try {
    const { getTrackingPermissionsAsync, requestTrackingPermissionsAsync } = await import(
      'expo-tracking-transparency'
    );

    let permission = await getTrackingPermissionsAsync();
    if (!permission.granted && permission.canAskAgain) {
      // iOS silently drops the prompt if it is requested before the app is fully active.
      await whenActive();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await whenActive();
      permission = await requestTrackingPermissionsAsync();
    }
    if (!permission.granted) return false;

    const { AppEventsLogger, Settings } = await import('react-native-fbsdk-next');
    Settings.initializeSDK();
    await Settings.setAdvertiserTrackingEnabled(true).catch(() => undefined);
    Settings.setAdvertiserIDCollectionEnabled(true);
    Settings.setAutoLogAppEventsEnabled(true);
    AppEventsLogger.logEvent('fb_mobile_activate_app');
    AppEventsLogger.flush();
    return true;
  } catch {
    return false;
  }
}

function ensureTracking(): Promise<boolean> {
  trackingAllowed ??= requestTracking();
  return trackingAllowed;
}

/** Meta App Events on iOS — only after the user allows tracking. */
export async function initMetaAppEvents(): Promise<void> {
  await ensureTracking();
}

export async function logMetaEvent(
  name: string,
  params?: Record<string, string | number>,
): Promise<void> {
  if (!(await ensureTracking())) return;
  try {
    const { AppEventsLogger } = await import('react-native-fbsdk-next');
    if (params) AppEventsLogger.logEvent(name, params);
    else AppEventsLogger.logEvent(name);
    AppEventsLogger.flush();
  } catch {
    // ignore missing native module
  }
}

export function logCompleteRegistration(
  params?: Record<string, string | number>,
): Promise<void> {
  return logMetaEvent('fb_mobile_complete_registration', params);
}

export function logSubmitApplication(
  params?: Record<string, string | number>,
): Promise<void> {
  return logMetaEvent('fb_mobile_submit_application', params);
}

export function logLogin(params?: Record<string, string | number>): Promise<void> {
  return logMetaEvent('Login', params);
}
