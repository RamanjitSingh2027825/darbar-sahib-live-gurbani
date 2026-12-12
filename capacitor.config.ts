import { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.darbarsahib.live',
  appName: 'Darbar Sahib Live',
  webDir: 'dist',
  android: {
    // Android 15+ forces edge-to-edge. Let Capacitor keep the WebView clear of the
    // status and navigation bars instead of guessing padding in CSS.
    adjustMarginsForEdgeToEdge: 'auto',
  },
  plugins: {
    CapacitorHttp: {
      enabled: true,
    },
    LocalNotifications: {
      smallIcon: 'ic_stat_notify',
      iconColor: '#F59E0B',
    },
  },
};

export default config;