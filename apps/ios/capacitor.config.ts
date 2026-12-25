import type { CapacitorConfig } from "@capacitor/cli";

const serverUrl = process.env.CAPACITOR_SERVER_URL?.trim();
const server = serverUrl === undefined || serverUrl === ""
  ? { errorPath: "offline.html" }
  : (() => {
      const url = new URL(serverUrl);
      if (url.protocol !== "https:" && url.hostname !== "localhost") {
        throw new Error("CAPACITOR_SERVER_URL must use HTTPS, except for localhost development.");
      }
      return {
        url: url.toString(),
        // Compared without a port: with one, every link would open in Safari.
        allowNavigation: [url.hostname],
        errorPath: "offline.html",
      };
    })();

const config: CapacitorConfig = {
  appId: "org.onebighen.opengravel",
  appName: "OpenGravel",
  webDir: "www",
  server,
  ios: {
    contentInset: "never",
    limitsNavigationsToAppBoundDomains: server.url !== undefined,
    scheme: "OpenGravel",
  },
  plugins: {
    // MainViewController keeps the launch picture up until the page has painted; a second splash on top would blink.
    SplashScreen: {
      launchShowDuration: 0,
    },
    StatusBar: {
      overlaysWebView: true,
      style: "DARK",
    },
  },
};

export default config;
