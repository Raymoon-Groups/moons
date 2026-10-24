const { withAndroidManifest, createRunOncePlugin } = require('expo/config-plugins');

/**
 * Android 11+ package visibility — required so the Facebook SDK can see the
 * Facebook app (needed for Events Manager Test Events device linking).
 */
function withFacebookQueries(config) {
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults.manifest;

    if (!manifest.queries) {
      manifest.queries = [{}];
    }

    const queries = manifest.queries[0];
    if (!queries.provider) {
      queries.provider = [];
    }
    if (!queries.package) {
      queries.package = [];
    }

    const providers = [
      'com.facebook.katana.provider.PlatformProvider',
      'com.facebook.orca.provider.PlatformProvider',
    ];
    for (const authority of providers) {
      const exists = queries.provider.some(
        (p) => p.$?.['android:authorities'] === authority,
      );
      if (!exists) {
        queries.provider.push({ $: { 'android:authorities': authority } });
      }
    }

    const packages = ['com.facebook.katana', 'com.facebook.orca'];
    for (const name of packages) {
      const exists = queries.package.some((p) => p.$?.['android:name'] === name);
      if (!exists) {
        queries.package.push({ $: { 'android:name': name } });
      }
    }

    return config;
  });
}

module.exports = createRunOncePlugin(
  withFacebookQueries,
  'with-facebook-queries',
  '1.0.0',
);
