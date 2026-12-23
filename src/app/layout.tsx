import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { Fraunces, Outfit, Plus_Jakarta_Sans, Source_Sans_3 } from "next/font/google";
import "./tokens.css";
import "./controls.css";
import "./app.css";
import "@/ui/nav/nav.css";
import "@/ui/place/top-search.css";
import "@/ui/planner/route-context.css";
import "@/ui/map/map.css";
import "@/ui/planner/planner-shell.css";
import "@/ui/sheet/sheet.css";
import "@/ui/planner/plan-sheet.css";
import "@/ui/planner/ride-style.css";
import "@/ui/planner/composer.css";
import "@/ui/planner/itinerary.css";
import "@/ui/planner/route-results.css";
import "@/ui/planner/ride-prep.css";
import "@/ui/settings/settings.css";
import "@/ui/explore/explore.css";
import "@/ui/explore/routes.css";
import "@/ui/explore/routes-find.css";
import "@/ui/explore/hike-explore.css";
import "@/ui/explore/route-detail.css";
import "@/ui/explore/library-ride.css";
import "@/ui/rides/rides.css";
import "@/ui/ride/ride.css";
import "@/ui/ride/ride-card.css";
import "@/ui/ride/ride-next.css";
import "@/ui/layers/layers.css";
import "@/ui/safety/emergency.css";
import "@/ui/places/places.css";
import "@/ui/weather/route-weather.css";
import "@/ui/weather/dirt-after-rain.css";
import "@/ui/planner/gmaps-layout.css";
import "@/ui/planner/map-first.css";
import "@/ui/planner/surprise.css";
import "@/ui/planner/peek-sheet.css";
import "@/ui/place/stop-cards.css";
import "@/ui/next/next.css";
import "@/ui/next/library.css";
import { version as appVersion } from "../../package.json";
import { PA_NJ_ROUTE_POLICY_VNEXT_1 } from "@/domain/route/policy";
import { resolveTelemetryConfig } from "@/infrastructure/telemetry/config";
import { TelemetryClient } from "./TelemetryClient";
import { NativeShell } from "./NativeShell";
import { OfflineShell } from "./OfflineShell";
import { assetBasePathFromEnv } from "./asset-base-path";
import { OfflineNavGuard } from "@/ui/nav/OfflineNavGuard";
import { SkipLink } from "@/ui/nav/SkipLink";
import { AppearanceSun } from "@/ui/appearance/AppearanceSun";
import { APPEARANCE_BOOT_SCRIPT, THEME_COLOR } from "@/ui/appearance/appearance";
import { UI_LAYOUT_BOOT_SCRIPT } from "@/ui/next/boot-script";

/** Interface text uses Plus Jakarta Sans; headings use Outfit. */
const body = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--og-font-body",
  display: "swap",
});

const display = Outfit({
  subsets: ["latin"],
  variable: "--og-font-display",
  display: "swap",
});

/** The redesign's two faces (DESIGN.md, County Atlas). Not preloaded: a phone on today's home never fetches them. */
const atlasTitle = Fraunces({ subsets: ["latin"], weight: "900", variable: "--og-font-atlas-title", display: "swap", preload: false });
const atlasText = Source_Sans_3({ subsets: ["latin"], variable: "--og-font-atlas-text", display: "swap", preload: false });

/** Link previews use the app's own desktop screenshot. */
const SHARE_IMAGE = {
  url: "/screenshots/social-preview.png",
  width: 1200,
  height: 630,
  alt: "OpenGravel route planner with a sample motorcycle ride",
};

export const metadata: Metadata = {
  metadataBase: new URL(process.env.OGV_PUBLIC_ORIGIN ?? "http://localhost:3000"),
  title: "OpenGravel",
  description: "Find the ride worth taking.",
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon-180.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    title: "OpenGravel",
    statusBarStyle: "black-translucent",
    startupImage: [
      { url: "/splash/iphone-1170x2532.png", media: "(device-width: 390px) and (device-height: 844px) and (-webkit-device-pixel-ratio: 3)" },
      { url: "/splash/iphone-1290x2796.png", media: "(device-width: 430px) and (device-height: 932px) and (-webkit-device-pixel-ratio: 3)" },
      { url: "/splash/iphone-1320x2868.png", media: "(device-width: 440px) and (device-height: 956px) and (-webkit-device-pixel-ratio: 3)" },
      { url: "/splash/ipad-1640x2360.png", media: "(device-width: 820px) and (device-height: 1180px) and (-webkit-device-pixel-ratio: 2)" },
      { url: "/splash/ipad-1668x2388.png", media: "(device-width: 834px) and (device-height: 1194px) and (-webkit-device-pixel-ratio: 2)" },
      { url: "/splash/ipad-2048x2732.png", media: "(device-width: 1024px) and (device-height: 1366px) and (-webkit-device-pixel-ratio: 2)" },
    ],
  },
  openGraph: {
    title: "OpenGravel",
    description: "Find the ride worth taking.",
    siteName: "OpenGravel",
    type: "website",
    images: [SHARE_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: "OpenGravel",
    description: "Find the ride worth taking.",
    images: [SHARE_IMAGE.url],
  },
};

/**
 * `viewportFit: "cover"` is what makes the safe-area insets real (12 §12): the
 * compact bottom sheet pads itself with `env(safe-area-inset-bottom)`, and an
 * inset that is always `0` would put the commitment button under the home
 * indicator on a notched phone.
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // Day or Night follows the phone until the rider picks one in Settings; the
  // boot script then rewrites this to the chosen theme (appearance.ts).
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: THEME_COLOR.day },
    { media: "(prefers-color-scheme: dark)", color: THEME_COLOR.night },
  ],
};

const STYLE_RECOVERY_SCRIPT = `(function(){
var KEY="og-style-reload";
function recover(){try{var last=Number(sessionStorage.getItem(KEY)||0);if(Date.now()-last<30000)return;sessionStorage.setItem(KEY,String(Date.now()));}catch(e){return}location.reload();}
function isSheet(n){return n&&n.tagName==="LINK"&&/stylesheet/i.test(n.rel||"");}
window.addEventListener("error",function(e){if(isSheet(e.target))recover();},true);
window.addEventListener("load",function(){var links=document.querySelectorAll('link[rel="stylesheet"]');for(var i=0;i<links.length;i++){if(!links[i].sheet){recover();return;}}});
})();`;

/**
 * iOS Home Screen app height. In standalone mode some iOS versions size `100vh`
 * and `100dvh` short of the screen (WebKit 316008), leaving an empty strip under
 * the map. When the app runs standalone and fills the screen's width, measure the
 * screen itself and publish it as `--og-app-h`; layouts read
 * `var(--og-app-h, 100dvh)`. `--og-app-gap` is how far the map now runs past the
 * short layout viewport, so a control that clears a fixed bottom sheet can add it
 * back (the radar bar). A gap bigger than any status-bar bug (Stage Manager,
 * split view) is left alone, and the keyboard never shrinks the map.
 */
const STANDALONE_HEIGHT_SCRIPT = `(function(){
try{if(!navigator.standalone)return;}catch(e){return}
var d=document.documentElement;
function set(){var portrait=innerHeight>=innerWidth,long=Math.max(screen.width,screen.height),short=Math.min(screen.width,screen.height);
var w=portrait?short:long,h=portrait?long:short;
if(Math.abs(innerWidth-w)>2||h<innerHeight||h-innerHeight>120){d.style.removeProperty("--og-app-h");d.style.removeProperty("--og-app-gap");return;}
d.style.setProperty("--og-app-h",h+"px");d.style.setProperty("--og-app-gap",(h-innerHeight)+"px");}
set();addEventListener("resize",set);addEventListener("orientationchange",function(){setTimeout(set,250);});
})();`;

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const assetBasePath = assetBasePathFromEnv(process.env);
  return (
    <html lang="en" data-theme="night" suppressHydrationWarning>
      <head>
        {/* Day or Night before first paint, so a Day rider never sees a dark flash. */}
        <script dangerouslySetInnerHTML={{ __html: APPEARANCE_BOOT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: UI_LAYOUT_BOOT_SCRIPT }} />
        {/* Marks the iOS app before first paint, so its native styling never flashes in. */}
        <script
          dangerouslySetInnerHTML={{
            __html: "try{if(window.Capacitor&&window.Capacitor.isNativePlatform&&window.Capacitor.isNativePlatform())document.documentElement.dataset.native='1'}catch(e){}",
          }}
        />
        {/* An installed iPhone app fills the whole screen, not iOS's short 100dvh. */}
        <script dangerouslySetInnerHTML={{ __html: STANDALONE_HEIGHT_SCRIPT }} />
        {/* A stylesheet that fails to load (a restart mid-request, a dropped
            connection) would leave the page in browser-default styling (AQ-03).
            Reload once to fetch it again; the stamp stops a reload loop. */}
        <script
          dangerouslySetInnerHTML={{
            __html: STYLE_RECOVERY_SCRIPT,
          }}
        />
      </head>
      <body className={`${body.variable} ${display.variable} ${atlasTitle.variable} ${atlasText.variable}`}>
        <Suspense fallback={null}><TelemetryClient
          mode={resolveTelemetryConfig({ NEXT_PUBLIC_TELEMETRY_MODE: process.env.NEXT_PUBLIC_TELEMETRY_MODE ?? (process.env.TELEMETRY_ENABLED === "true" ? "hosted-beta" : "self-host") }).mode}
          build={{ appVersion, buildId: process.env.OGV_BUILD_ID ?? "dev", routePolicyVersion: PA_NJ_ROUTE_POLICY_VNEXT_1.version, graphVersionBand: process.env.OGV_GRAPH_VERSION ?? "unknown" }}
        /></Suspense>
        <SkipLink />
        <AppearanceSun />
        <NativeShell />
        <OfflineShell assetBasePath={assetBasePath} />
        {children}
        <OfflineNavGuard assetBasePath={assetBasePath} />
      </body>
    </html>
  );
}
