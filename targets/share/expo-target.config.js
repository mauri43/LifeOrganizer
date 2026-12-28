/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: 'share',
  name: 'ShareExtension',
  displayName: 'Save Recipe',
  bundleIdentifier: '.ShareExtension',
  deploymentTarget: '16.4',
  icon: '../../assets/icon.png',
  entitlements: {
    'com.apple.security.application-groups':
      config.ios.entitlements['com.apple.security.application-groups'],
  },
});
