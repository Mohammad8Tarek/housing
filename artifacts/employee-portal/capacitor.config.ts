import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.sunrisehousing.portal",
  appName: "SUNRISE Resident Portal",
  webDir: "dist",
  server: {
    androidScheme: "https",
    // Production talks to the API over HTTPS only. Local cleartext hosts for
    // development are allowed in android/.../xml/network_security_config.xml.
    cleartext: false,
    // Only our own hosts may load inside the app's WebView; any other link
    // (WhatsApp, maps, mobile-key passes) opens in the system browser/app.
    allowNavigation: [
      "resident.sunrise-resorts.com",
      "sunrise-api-production-098dcd85.up.railway.app",
      "housing-employee-portal.vercel.app",
    ],
  },
  plugins: {
    LocalNotifications: {
      smallIcon: "ic_launcher_foreground",
      iconColor: "#18B0BB",
    },
    SplashScreen: {
      launchAutoHide: false,
      launchShowDuration: 3000,
      backgroundColor: "#0c0e14",
      androidScaleType: "CENTER_CROP",
      showSpinner: true,
      spinnerColor: "#18B0BB",
      splashFullScreen: true,
      splashImmersive: true,
    },
    Biometric: {
      allowDeviceCredentials: true,
    },
    Camera: {
      permissions: ["camera", "photos"],
    },
    Keyboard: {
      resize: "none",
      style: "dark",
      resizeOnFullScreen: false,
    },
  },
  android: {
    allowMixedContent: true,
  },
};

export default config;
