module.exports = {
  project: {
    ios: {},
    android: {},
  },
  assets: ["./assets/fonts"],
  // Local Android build: keep the crash reporter and the attribution SDK out of the APK.
  dependencies: {
    "rollbar-react-native": { platforms: { android: null } },
    "react-native-appsflyer": { platforms: { android: null } },
  },
};
