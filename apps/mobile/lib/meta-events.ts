import { Platform } from 'react-native';

/** Meta App Events — native Android/iOS only (never import FB SDK on web). */
export async function initMetaAppEvents(): Promise<void> {
  if (Platform.OS === 'web') return;

  try {
    const { AppEventsLogger, Settings } = await import('react-native-fbsdk-next');

    Settings.initializeSDK();
    Settings.setAutoLogAppEventsEnabled(true);
    Settings.setAdvertiserIDCollectionEnabled(true);
    if (Platform.OS === 'ios') {
      Settings.setAdvertiserTrackingEnabled(true);
    }

    // Activate + custom ping so Test Events has something to show.
    AppEventsLogger.logEvent('fb_mobile_activate_app');
    AppEventsLogger.logEvent('moonsjob_test_event');
    AppEventsLogger.flush();
  } catch {
    // Expo Go / missing native module — ignore
  }
}

export async function logMetaEvent(
  name: string,
  params?: Record<string, string | number>,
): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const { AppEventsLogger } = await import('react-native-fbsdk-next');
    if (params) AppEventsLogger.logEvent(name, params);
    else AppEventsLogger.logEvent(name);
    AppEventsLogger.flush();
  } catch {
    // ignore
  }
}

/** Standard Meta event — fire after onboarding succeeds (account is usable). */
export function logCompleteRegistration(
  params?: Record<string, string | number>,
): Promise<void> {
  return logMetaEvent('fb_mobile_complete_registration', params);
}

/** Standard Meta event — fire after a job application is submitted. */
export function logSubmitApplication(
  params?: Record<string, string | number>,
): Promise<void> {
  return logMetaEvent('fb_mobile_submit_application', params);
}

/** Custom Meta event — fire after a real sign-in (email or Google). */
export function logLogin(params?: Record<string, string | number>): Promise<void> {
  return logMetaEvent('Login', params);
}
